"""Private pi-env socket and link supervisor for the Termux app account."""

from contextlib import contextmanager
import ctypes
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
ENV = dict(HOME=str(HOME), PREFIX=str(PREFIX), PATH=f'{PREFIX}/bin:/system/bin',
           SHELL=f'{PREFIX}/bin/bash', TMPDIR=str(PREFIX / 'tmp'), TERM='xterm-256color',
           PYTHONDONTWRITEBYTECODE='1', SSL_CERT_FILE=str(PREFIX / 'etc/tls/cert.pem'))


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


@contextmanager
def folder(path):
    # Walk without following links, including intermediate components. Keep
    # the parent descriptor pinned while opening or replacing a child.
    flags = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
    # /data and /data/data permit traversal but not listing by the app.
    fd = os.open('/', flags | os.O_PATH)
    try:
        parts = path.absolute().parts[1:]
        for index, part in enumerate(parts):
            child = os.open(part, flags if index == len(parts) - 1 else flags | os.O_PATH, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def directory(path, private=True):
    with folder(path) as fd:
        info = os.fstat(fd)
        require(info.st_uid == UID and
                (stat.S_IMODE(info.st_mode) == 0o700 if private else not info.st_mode & 0o022))


def opened(path, mode=0o600, *, append=False, exclusive=False, staged=False):
    flags = os.O_NOFOLLOW | os.O_NONBLOCK
    flags |= os.O_WRONLY | os.O_APPEND if append or exclusive else os.O_RDONLY
    with folder(path.parent) as parent:
        if append or exclusive:
            try:
                fd = os.open(path.name, flags | os.O_CREAT | os.O_EXCL, mode, dir_fd=parent)
            except FileExistsError:
                if exclusive:
                    raise
                fd = os.open(path.name, flags, dir_fd=parent)
        else:
            fd = os.open(path.name, flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_nlink == 1)
        if staged:
            os.fchmod(fd, mode)
            os.fsync(fd)
        else:
            require(stat.S_IMODE(info.st_mode) == mode)
        return os.fdopen(fd, 'ab' if append or exclusive else 'rb', buffering=0)
    except Exception:
        os.close(fd)
        raise


def regular(path, mode=0o600):
    with opened(path, mode) as file:
        return os.fstat(file.fileno())


def read(path):
    with opened(path) as file:
        data = file.read(4097)
        require(len(data) <= 4096)
        return data


def private_file(path):
    return opened(path, append=True)


def acquire(lease):
    try:
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def write_pid(path, pid):
    with opened(path, exclusive=True) as out:
        out.write(f'{pid}\n'.encode())


def identity():
    directory(STATE)
    regular(STATE / 'parent')
    try:
        key = regular(STATE / 'key')
    except FileNotFoundError:
        require(regular(STATE / 'invite').st_size == 64)
    else:
        require(key.st_size == 32)


def digest(path, mode=0o700):
    with opened(path, mode) as binary:
        return hashlib.file_digest(binary, 'sha256').hexdigest()


def verify(release):
    directory(release)
    manifest = json.loads(read(release / 'RELEASE.json'))
    require(digest(release / 'pi-roam-hydra') == manifest['sha256'] and
            digest(release / 'pi-env') == manifest['piEnv']['sha256'], 'Release checksum mismatch.')
    return manifest


@contextmanager
def executable(release, name, checksum):
    # The loader/exec must use the inode we hashed, not a second path lookup.
    with opened(release / name, 0o700) as file:
        require(hashlib.file_digest(file, 'sha256').hexdigest() == checksum)
        fd = file.fileno()
        loader = [LOADER, '--library-path', LIB] if name == 'pi-roam-hydra' else []
        yield [*loader, f'/proc/self/fd/{fd}'], (fd,)


def follow_parent():
    # Set this in a fresh interpreter, never in preexec_fn in a threaded process.
    # Recheck the parent in case it died between fork and prctl.
    require(ctypes.CDLL(None).prctl(1, signal.SIGKILL, 0, 0, 0) == 0)  # PR_SET_PDEATHSIG
    require(os.getppid() == int(sys.argv[2]))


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


def serve(listener, log, stop, ready, watchdog):
    slots = threading.BoundedSemaphore(32)
    children = set()
    lock = threading.Lock()
    manifest = verify(RELEASE)

    def session(conn):
        proc = None
        try:
            token = read_token(conn)
            if not token:
                return
            with executable(RELEASE, 'pi-env', manifest['piEnv']['sha256']) as (cmd, fds), lock:
                if stop.is_set():
                    return
                proc = subprocess.Popen([*cmd, 'serve', '--token', token], pass_fds=fds,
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
        while not stop.is_set():
            if os.getppid() != watchdog:
                # The worker kept the lease. Retire this agent and socket
                # before taking over as watchdog. Never promote mid-activation.
                return ready is None
            if agent and agent.poll() is not None:
                require(ready is None, 'Agent exited before activation.')
                agent = None
                (BASE / 'agent.pid').unlink()
                restart = time.monotonic() + 3
            if not agent and time.monotonic() >= restart:
                identity()
                require(digest(RELEASE / 'pi-env') == manifest['piEnv']['sha256'])
                with executable(RELEASE, 'pi-roam-hydra', manifest['sha256']) as (cmd, fds):
                    agent = subprocess.Popen([sys.executable, '-IB', __file__, 'agent', str(os.getpid()),
                                              *cmd, 'agent', STATE, '0.0.0.0:0', SOCKET],
                                             pass_fds=fds, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                             stderr=log, cwd=HOME, env=ENV)
                write_pid(BASE / 'agent.pid', agent.pid)
                stable = time.monotonic() + 2
            if ready is not None and time.monotonic() >= stable:
                require(agent.poll() is None and stat.S_ISSOCK(SOCKET.lstat().st_mode))
                os.write(ready, b'1')
                os.close(ready)
                ready = None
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


def supervise(ready, watchdog):
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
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
        # No worker threads exist yet. Set the socket mode at bind, without
        # a second path lookup for chmod.
        previous = os.umask(0o177)
        try:
            listener.bind(str(SOCKET))
        finally:
            os.umask(previous)
        try:
            listener.listen(32)
            listener.settimeout(0.5)
            write_pid(pid, os.getpid())
            return serve(listener, log, stop, ready, watchdog)
        finally:
            SOCKET.unlink(missing_ok=True)
            pid.unlink(missing_ok=True)
            agent_pid.unlink(missing_ok=True)


def watch(ready):
    # Hold the single-instance lock through crash backoff and maintenance.
    with private_file(BASE / 'supervisor.lock') as lease:
        if not acquire(lease):
            return
        # A boot during recovery must not consume a half-written offer or
        # activate an upgrade that has not passed the installer's checks.
        require(not os.path.lexists(BASE / '.enrolling'))
        require(ready is not None or not os.path.lexists(BASE / '.previous'))
        STOP.unlink(missing_ok=True)  # request belonged to a previous holder
        watch_workers(lease.fileno(), ready)


def watch_workers(lease, ready):
    # Both processes hold the same flock. If the watchdog dies, the worker can
    # take over without releasing the supervisor lock. The agent and pi-env
    # never inherit it.
    while not os.path.lexists(STOP):
        verify(RELEASE)
        fds = (lease,) if ready is None else (lease, ready)
        worker = subprocess.Popen([sys.executable, '-IB', __file__, 'serve', str(os.getpid()),
                                   *map(str, fds)], env=ENV, pass_fds=fds)
        if ready is not None:
            os.close(ready)
            ready = None
        while worker.poll() is None:
            if os.path.lexists(STOP):
                terminate(worker)
                return
            time.sleep(0.2)
        if worker.returncode == 0 or os.path.lexists(STOP):
            return
        time.sleep(3)


if __name__ == '__main__':
    os.umask(0o077)
    op = sys.argv[1] if len(sys.argv) > 1 else 'watch'
    if op == 'agent':
        follow_parent()
        os.execve(sys.argv[3], sys.argv[3:], ENV)
    account()
    for path in (BASE.parent.parent, BASE.parent):
        directory(path, private=False)
    directory(BASE)
    try:
        if op == 'serve':
            watchdog, lease = map(int, sys.argv[2:4])
            ready = int(sys.argv[4]) if len(sys.argv) > 4 else None
            if supervise(ready, watchdog):
                for sig in (signal.SIGINT, signal.SIGTERM):
                    signal.signal(sig, signal.SIG_DFL)
                time.sleep(3)
                watch_workers(lease, None)
        else:
            watch(int(sys.argv[2]) if len(sys.argv) > 2 else None)
    except Exception:
        with private_file(BASE / 'boot.log') as log:
            log.write(b'Hydra start failed. Check state, release checksums and Termux dependencies.\n')
        sys.exit(1)
