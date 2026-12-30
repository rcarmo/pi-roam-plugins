"""Run as Termux, from the installer's private staging directory."""

import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import select
import subprocess
import sys
import time

from termux_hydra import (BASE, ENV, HOME, RELEASE, STATE, STOP, UID, HydraError, account,
                          acquire, digest, directory, executable, folder, identity, opened, private_file, read,
                          regular, require, verify)

FILES = ('pi-env', 'pi-roam-hydra', 'RELEASE.json', 'termux_hydra.py')
RECEIPT = BASE / '.managed'
INVITE = STATE / 'invite'
PARENT = STATE / 'parent'
PREVIOUS = BASE / '.previous'
DISCARD = BASE / '.discard'
PENDING = BASE / '.enrolling'
exists = os.path.lexists


def origin(value):
    match = re.fullmatch(r'https://([a-zA-Z0-9.-]{1,253})(?::([0-9]{1,5}))?', value)
    if not match or not 1 <= int(match[2] or 443) <= 65535:
        return False
    labels = match[1].split('.')
    if re.fullmatch(r'[0-9]+|0[xX][0-9a-fA-F]*', labels[-1]):
        return bool(ipaddress.IPv4Address(match[1]))
    return all(re.fullmatch(r'[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', label) for label in labels)


def pairing(record):
    match = re.fullmatch(r'([0-9a-f]{64}) ([!-~]+) ([0-9a-f]{32}) ([0-9a-f]{64})\n', record)
    require(match, 'Invalid pairing record.')
    peer, route, slot, ticket = match.groups()
    relay, comma, override = route.partition(',')
    direct = re.fullmatch(r'([0-9.]+):([0-9]{1,5})', route)
    if direct:
        require(int(ipaddress.IPv4Address(direct[1])) and 1 <= int(direct[2]) <= 65535)
    else:
        require((relay in ('auto', 'public') or origin(relay.removeprefix('auto+'))) and
                (not comma or origin(override)), 'Invalid Hydra route.')
    return f'{peer} {route} {slot}\n', ticket.encode()


def sync(path):
    with folder(path) as fd:
        os.fsync(fd)


def move(source, target):
    with folder(source.parent) as src, folder(target.parent) as dst:
        os.replace(source.name, target.name, src_dir_fd=src, dst_dir_fd=dst)
        os.fsync(dst)
        os.fsync(src)


def store(path, content):
    temp = path.with_name('.write-' + secrets.token_hex(8))
    with opened(temp, exclusive=True) as out:
        require(out.write(content) == len(content))
        os.fsync(out.fileno())
    move(temp, path)


def version(manifest):
    value = manifest['version']
    require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', value))
    return tuple(map(int, value.split('.')))


def probe_bundle(release):
    manifest = verify(release)
    offered = version(manifest)
    value = manifest['version']
    require(manifest['piEnv']['version'] == '1.12.0', 'Unsupported pi-env version.')
    for name, checksum, expected in (
        ('pi-roam-hydra', manifest['sha256'], f'pi-roam-hydra {value}'),
        ('pi-env', manifest['piEnv']['sha256'], 'pi-env 1.12.0'),
    ):
        with executable(release, name, checksum) as (cmd, fds):
            output = subprocess.check_output([*cmd, '--version'], env=ENV, pass_fds=fds,
                                             stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                             text=True, timeout=10)
        require(output == expected + '\n')
    return offered


def stop(lease):
    # Never signal a PID from a file. Ask the holder to release its flock.
    for _ in range(150):
        if acquire(lease):
            STOP.unlink(missing_ok=True)
            return
        with private_file(STOP):
            pass
        time.sleep(0.1)
    raise HydraError('Close active sessions and retry.')


def active():
    try:
        pid = int(read(BASE / 'agent.pid'))
        require(pid > 1)
        os.kill(pid, 0)
        return True
    except (FileNotFoundError, ProcessLookupError, ValueError):
        return False


def start():
    # Only the new worker can acknowledge this activation. A stale PID or a
    # restart loop cannot satisfy the continuous two-second readiness check.
    reader, writer = os.pipe()
    try:
        with private_file(BASE / 'boot.log') as log:
            proc = subprocess.Popen([sys.executable, '-IB', RELEASE / 'termux_hydra.py', 'watch', str(writer)],
                                    env=ENV, pass_fds=(writer,), cwd=HOME, start_new_session=True,
                                    stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        os.close(writer)
        writer = None
        require(select.select([reader], [], [], 15)[0] and os.read(reader, 1) == b'1' and proc.poll() is None,
                'Cannot activate Hydra. Check boot.log and service.log.')
    finally:
        os.close(reader)
        if writer is not None:
            os.close(writer)


def mode(name):
    return 0o700 if name.startswith('pi-') else 0o600


def clean_discard():
    if not exists(DISCARD):
        return
    directory(DISCARD)
    with folder(DISCARD) as fd:
        names = set(os.listdir(fd))
        require(names <= set(FILES))
        for name in names:
            regular(DISCARD / name, mode(name))
            os.unlink(name, dir_fd=fd)
    DISCARD.rmdir()
    sync(BASE)


def release_from(stage, target):
    new = stage / 'new'
    new.mkdir()
    for name in FILES:
        move(stage / name, new / name)
    sync(new)
    if exists(target):
        require(target == RELEASE)
        move(target, PREVIOUS)
    move(new, target)


def enrol(base, record):
    parent, ticket = pairing(record)
    receipt = {'termux-v1': UID, 'parent': parent, 'submitted': hashlib.sha256(ticket).hexdigest()}
    store(base / 'state/parent', parent.encode())
    store(base / 'state/invite', ticket)
    store(base / '.managed', json.dumps(receipt).encode())


def restore_previous():
    verify(PREVIOUS)
    if exists(RELEASE):
        move(RELEASE, DISCARD)
    move(PREVIOUS, RELEASE)
    clean_discard()


def reconcile(receipt):
    # File-only, under the supervisor lease. Restore an uncommitted upgrade
    # and finish enrolment writes, but never submit the invitation here.
    clean_discard()
    if exists(PREVIOUS):
        restore_previous()
    if exists(PENDING):
        directory(STATE)
        record = read(PENDING).decode('ascii')
        same_machine(receipt, pairing(record)[0])
        enrol(BASE, record)
        PENDING.unlink()
        sync(BASE)


def retained_state():
    receipt = json.loads(read(RECEIPT))
    identity()
    require(read(PARENT).decode('ascii') == receipt['parent'])
    return receipt


def check_release(*, partial=False):
    directory(RELEASE)
    with folder(RELEASE) as fd:
        names = set(os.listdir(fd))
    require(names <= set(FILES) if partial else names == set(FILES))
    for name in names:
        regular(RELEASE / name, mode(name))


def uninstall(receipt):
    # Keep admission closed from journal replay through release removal, even
    # if a boot hook is racing this request. No probes or starts on this path.
    with private_file(BASE / 'supervisor.lock') as lease:
        stop(lease)
        reconcile(receipt)
        retained_state()
        if exists(INVITE):
            require(regular(INVITE).st_size == 64)
        if exists(RELEASE):
            check_release(partial=True)
            move(RELEASE, DISCARD)
            clean_discard()
    print('Hydra stopped. Identity and work retained.')
    return 0


def same_machine(receipt, parent):
    peer, _, slot = receipt['parent'].split()
    require(parent.startswith(peer + ' ') and parent.endswith(' ' + slot + '\n'), 'Different parent or slot.')


def install(action):
    account()
    stage = Path.cwd()
    directory(stage)
    for path in (BASE.parent.parent, BASE.parent):
        path.mkdir(exist_ok=True)
        directory(path, private=False)
    fresh = not exists(BASE)
    receipt = {}
    if fresh:
        require(action == 'pair', 'No Hydra installation.')
    else:
        directory(BASE)
        receipt = json.loads(read(RECEIPT))
        require(receipt['termux-v1'] == UID and re.fullmatch('[0-9a-f]{64}', receipt['submitted']))
        if action == 'uninstall':
            return uninstall(receipt)
        if exists(PREVIOUS) or exists(PENDING):
            with private_file(BASE / 'supervisor.lock') as lease:
                stop(lease)
                reconcile(receipt)
            if exists(RELEASE):
                start()
        else:
            clean_discard()
        receipt = retained_state()
    installed = exists(RELEASE)
    if action == 'pair':
        record = sys.stdin.readline(1024)
        parent, ticket = pairing(record)
        fingerprint = hashlib.sha256(ticket).hexdigest()
        if not fresh:
            same_machine(receipt, parent)
            require(parent == receipt['parent'] or receipt['submitted'] != fingerprint)
    for name in FILES:
        with opened(stage / name, mode(name), staged=True):
            pass
    offered = probe_bundle(stage)
    if installed:
        check_release()
        if action == 'pair':
            require(all(digest(stage / f, mode(f)) == digest(RELEASE / f, mode(f)) for f in FILES),
                    'Different release. Run upgrade first.')
        elif action == 'upgrade':
            # The installed daemon may legitimately predate the incoming pin.
            require(offered >= version(verify(RELEASE)), 'Refusing a downgrade.')
    else:
        require(action != 'upgrade', 'Pair from this bundle first.')
    if fresh:
        # Publish state, receipt and release together, never a partial home.
        initial = stage / 'initial'
        initial.mkdir()
        (initial / 'state').mkdir()
        enrol(initial, record)
        release_from(stage, initial / 'release')
        move(initial, BASE)
        submitted = True
    else:
        with private_file(BASE / 'supervisor.lock') as lease:
            if (action == 'pair' and installed and receipt['submitted'] == fingerprint
                    and not exists(INVITE) and not acquire(lease) and active()):
                print('Hydra is installed. This command was already used. Check Link status in Pi.')
                return 0
            stop(lease)
            identity()
            if exists(INVITE):
                require(regular(INVITE).st_size == 64)
            if action == 'pair':
                submitted = exists(INVITE) or receipt['submitted'] != fingerprint
                if submitted:
                    store(PENDING, record.encode())
                    enrol(BASE, record)
                    PENDING.unlink()
                    sync(BASE)
            if not installed or action == 'upgrade':
                release_from(stage, RELEASE)
    try:
        start()
    except Exception:
        with private_file(BASE / 'supervisor.lock') as lease:
            stop(lease)
            if exists(PREVIOUS):
                restore_previous()
            else:
                raise
        start()
        raise
    if action == 'upgrade':
        move(PREVIOUS, DISCARD)
        clean_discard()
        print('Hydra upgrade complete. Check Link status in Pi.')
        return 0
    for _ in range(45):
        if not exists(INVITE) and active():
            identity()
            print('Hydra is installed and the parent has accepted the pairing.' if submitted else
                  'Hydra is installed. This command was already used. Check Link status in Pi.')
            return 0
        time.sleep(1)
    print('Installed, but pairing was not confirmed. Check the invitation, route and service.log.', file=sys.stderr)
    return 3


if __name__ == '__main__':
    os.umask(0o077)
    try:
        sys.exit(install(sys.argv[1]))
    except HydraError as error:
        sys.exit(f'Hydra: {error}')
    except Exception:
        # Never echo record fragments, even on a decoding or parser error.
        sys.exit('Hydra: check the pairing input, Termux dependencies, release and retained state.')
