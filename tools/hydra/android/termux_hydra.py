"""Private pi-env socket and link supervisor for the Termux app account."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import time

PREFIX = Path(os.environ['PREFIX'])
HOME = Path(os.environ['HOME'])
BASE = HOME / '.local/share/pi-hydra'
STATE = BASE / 'state'
RELEASE = BASE / 'release'
SOCKET = BASE / 'env.sock'
STOP = BASE / 'stop'
UID = os.getuid()
LIB = PREFIX / 'glibc/lib'
LOADER = LIB / ('ld-linux-x86-64.so.2' if os.uname().machine == 'x86_64' else 'ld-linux-aarch64.so.1')
ENV = os.environ.copy()
ENV.update(PATH=f'{PREFIX}/bin:/system/bin', SHELL=f'{PREFIX}/bin/bash',
           TMPDIR=str(PREFIX / 'tmp'), TERM='xterm-256color', PYTHONDONTWRITEBYTECODE='1',
           SSL_CERT_FILE=str(PREFIX / 'etc/tls/cert.pem'))
ENV.pop('LD_PRELOAD', None)
ENV.pop('LD_LIBRARY_PATH', None)


class HydraError(Exception):
    """Fixed diagnostics only. Never include bytes from a pairing record."""


def require(ok, message='Unsafe or inconsistent Hydra files. Preserve the installation and check ownership.'):
    if not ok:
        raise HydraError(message)


def account():
    require(UID != 0 and UID == os.getgid() == HOME.parents[1].lstat().st_uid and 3003 in os.getgroups(),
            'Check the Termux UID and the inet group.')
    for path in (HOME.parent, HOME, PREFIX):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == UID)


def directory(path, private=True):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == UID and
            (stat.S_IMODE(info.st_mode) == 0o700 if private else not info.st_mode & 0o022))


def regular(path, mode=0o600):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_nlink == 1
            and stat.S_IMODE(info.st_mode) == mode)
    return info


def private_file(path):
    fd = os.open(path, os.O_APPEND | os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        regular(path)
        return os.fdopen(fd, 'ab', buffering=0)
    except Exception:
        os.close(fd)
        raise


def acquire(lease):
    try:
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def write_pid(path, pid):
    with path.open('x') as out:
        out.write(f'{pid}\n')


def identity():
    directory(STATE)
    regular(STATE / 'parent')
    try:
        key = regular(STATE / 'key')
    except FileNotFoundError:
        require(regular(STATE / 'invite').st_size == 64)
    else:
        require(key.st_size == 32)


def digest(path):
    regular(path, 0o700)
    with path.open('rb') as binary:
        return hashlib.file_digest(binary, 'sha256').hexdigest()


def verify(release):
    directory(release)
    regular(release / 'RELEASE.json')
    manifest = json.loads((release / 'RELEASE.json').read_bytes())
    require(digest(release / 'pi-roam-hydra') == manifest['sha256'] and
            digest(release / 'pi-env') == manifest['piEnv']['sha256'], 'Release checksum mismatch.')
    return manifest


def link(release):
    return [LOADER, '--library-path', LIB, release / 'pi-roam-hydra']


def read_token(conn):
    _, uid, _ = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != UID:
        return None
    # Do not buffer past the newline: pi-env owns the next byte.
    data = bytearray()
    deadline = time.monotonic() + 10
    while len(data) < 33:
        conn.settimeout(max(0, deadline - time.monotonic()))
        chunk = conn.recv(33 - len(data))
        if not chunk:
            return None
        data.extend(chunk)
    conn.settimeout(None)
    if re.fullmatch(rb'[0-9a-f]{32}\n', data):
        return data[:-1].decode('ascii')


def terminate(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def serve(listener, log, stop):
    slots = threading.BoundedSemaphore(32)
    children = set()
    lock = threading.Lock()
    checksum = verify(RELEASE)['piEnv']['sha256']

    def session(conn):
        proc = None
        try:
            token = read_token(conn)
            if not token or digest(RELEASE / 'pi-env') != checksum:
                return
            with lock:
                if stop.is_set():
                    return
                proc = subprocess.Popen([RELEASE / 'pi-env', 'serve', '--token', token],
                                        stdin=conn, stdout=conn, stderr=log, cwd=HOME, env=ENV)
                children.add(proc)
            proc.wait()
        except (OSError, HydraError):
            pass
        finally:
            with lock:
                children.discard(proc)
            conn.close()
            slots.release()

    agent = None
    restart = 0
    try:
        while not stop.is_set() and not os.path.lexists(STOP):
            if agent and agent.poll() is not None:
                agent = None
                (BASE / 'agent.pid').unlink()
                restart = time.monotonic() + 3
            if not agent and time.monotonic() >= restart:
                identity()
                verify(RELEASE)
                agent = subprocess.Popen([*link(RELEASE), 'agent', STATE, '0.0.0.0:0', SOCKET],
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                         stderr=log, cwd=HOME, env=ENV)
                write_pid(BASE / 'agent.pid', agent.pid)
            try:
                conn, _ = listener.accept()
            except socket.timeout:
                continue
            if not slots.acquire(False):
                conn.close()
                continue
            threading.Thread(target=session, args=(conn,), daemon=True).start()
    finally:
        stop.set()
        if agent:
            terminate(agent)
        with lock:
            running = list(children)
        for child in running:
            terminate(child)


def supervise():
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    with private_file(BASE / 'supervisor.lock') as lease:
        if not acquire(lease):
            return
        pid = BASE / 'supervisor.pid'
        agent_pid = BASE / 'agent.pid'
        for stale in (pid, agent_pid):
            if os.path.lexists(stale):
                regular(stale)
                stale.unlink()
        if os.path.lexists(SOCKET):
            require(stat.S_ISSOCK(SOCKET.lstat().st_mode))
            SOCKET.unlink()
        with socket.socket(socket.AF_UNIX) as listener, private_file(BASE / 'service.log') as log:
            listener.bind(str(SOCKET))
            try:
                SOCKET.chmod(0o600)
                listener.listen(32)
                listener.settimeout(0.5)
                write_pid(pid, os.getpid())
                serve(listener, log, stop)
            finally:
                SOCKET.unlink(missing_ok=True)
                pid.unlink(missing_ok=True)
                agent_pid.unlink(missing_ok=True)


if __name__ == '__main__':
    os.umask(0o077)
    account()
    for path in (BASE.parent.parent, BASE.parent):
        directory(path, private=False)
    directory(BASE)
    try:
        supervise()
    except Exception:
        with private_file(BASE / 'boot.log') as log:
            log.write(b'Hydra start failed. Check state, release checksums and Termux dependencies.\n')
        sys.exit(1)
