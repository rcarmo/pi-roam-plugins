"""Run as Termux, from the installer's private staging directory."""

import filecmp
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from termux_hydra import (BASE, ENV, HOME, RELEASE, STATE, STOP, UID, HydraError, account,
                          acquire, directory, identity, link, private_file,
                          regular, require, verify)

FILES = ('pi-env', 'pi-roam-hydra', 'RELEASE.json', 'termux_hydra.py')
RECEIPT = BASE / '.managed'
INVITE = STATE / 'invite'
PARENT = STATE / 'parent'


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


def store(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(content)
        out.flush()
        os.fsync(out)
    os.replace(out.name, path)


def version(release):
    manifest = verify(release)
    value = manifest['version']
    require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', value))
    require(manifest['piEnv']['version'] == '1.12.0', 'Unsupported pi-env version.')
    for cmd, expected in ((link(release), f'pi-roam-hydra {value}'),
                          ([release / 'pi-env'], 'pi-env 1.12.0')):
        output = subprocess.check_output([*cmd, '--version'], env=ENV, stdin=subprocess.DEVNULL,
                                         stderr=subprocess.DEVNULL, text=True, timeout=10)
        require(output == expected + '\n')
    return tuple(map(int, value.split('.')))


def stop(lease):
    # Never signal a PID from a file. Ask the holder to release its flock.
    if not acquire(lease):
        with private_file(STOP):
            pass
        for _ in range(150):
            if acquire(lease):
                break
            time.sleep(0.1)
        else:
            raise HydraError('Close active sessions and retry.')
    STOP.unlink(missing_ok=True)


def active():
    try:
        pid = BASE / 'agent.pid'
        regular(pid)
        os.kill(int(pid.read_text()), 0)
        return True
    except (FileNotFoundError, ProcessLookupError, ValueError):
        return False


def start():
    with private_file(BASE / 'boot.log') as log:
        proc = subprocess.Popen([sys.executable, '-IB', RELEASE / 'termux_hydra.py'], env=ENV,
                                cwd=HOME, start_new_session=True, stdin=subprocess.DEVNULL,
                                stdout=log, stderr=log)
    for _ in range(100):
        time.sleep(0.1)
        require(proc.poll() is None, 'Cannot start Hydra. Check boot.log and service.log.')
        if active():
            return
    raise HydraError('Hydra did not start.')


def install(action):
    account()
    stage = Path.cwd()
    directory(stage)
    if action == 'pair':
        parent, ticket = pairing(sys.stdin.readline(1024))
        fingerprint = hashlib.sha256(ticket).hexdigest()
    if action != 'uninstall':
        for name in FILES:
            path = stage / name
            require(not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1)
            path.chmod(0o700 if name.startswith('pi-') else 0o600)
        offered = version(stage)
    for path in (BASE.parent.parent, BASE.parent):
        path.mkdir(exist_ok=True)
        directory(path, private=False)
    receipt = {}
    fresh = not os.path.lexists(BASE)
    installed = False
    if fresh:
        require(action == 'pair', 'No Hydra installation.')
        BASE.mkdir()
        STATE.mkdir()
    else:
        directory(BASE)
        regular(RECEIPT)
        receipt = json.loads(RECEIPT.read_bytes())
        require(receipt['termux-v1'] == UID and re.fullmatch('[0-9a-f]{64}', receipt['submitted']))
        identity()
        require(PARENT.read_text() == receipt['parent'])
        if action == 'pair':
            peer, _, slot = receipt['parent'].split()
            require(parent.startswith(peer + ' ') and parent.endswith(' ' + slot + '\n'), 'Different parent or slot.')
            require(parent == receipt['parent'] or receipt['submitted'] != fingerprint)
        installed = os.path.lexists(RELEASE)
        if installed:
            directory(RELEASE)
            require({p.name for p in RELEASE.iterdir()} == set(FILES))
            for name in FILES:
                regular(RELEASE / name, 0o700 if name.startswith('pi-') else 0o600)
            if action == 'pair':
                require(all(filecmp.cmp(stage / f, RELEASE / f, shallow=False) for f in FILES),
                        'Different release. Run upgrade first.')
            elif action == 'upgrade':
                require(offered >= version(RELEASE), 'Refusing a downgrade.')
        else:
            require(action != 'upgrade', 'Pair from this bundle first.')
    previous = stage / 'previous'
    with private_file(BASE / 'supervisor.lock') as lease:
        if (action == 'pair' and installed and receipt['submitted'] == fingerprint
                and not os.path.lexists(INVITE) and not acquire(lease) and active()):
            print('Hydra is installed. This command was already used. Check Link status in Pi.')
            return 0
        stop(lease)
        if not fresh:
            identity()
            if os.path.lexists(INVITE):
                require(regular(INVITE).st_size == 64)
        if action == 'uninstall':
            if installed:
                for name in FILES:
                    (RELEASE / name).unlink()
                RELEASE.rmdir()
            print('Hydra stopped. Identity and work retained.')
            return 0
        if action == 'pair':
            submitted = fresh or INVITE.exists() or receipt['submitted'] != fingerprint
            if submitted:
                store(PARENT, parent.encode())
                store(INVITE, ticket)
                store(RECEIPT, json.dumps({'termux-v1': UID, 'parent': parent,
                                           'submitted': fingerprint}).encode())
        if not installed or action == 'upgrade':
            new = stage / 'release'
            new.mkdir()
            for name in FILES:
                (stage / name).rename(new / name)
            if installed:
                RELEASE.rename(previous)
            try:
                new.rename(RELEASE)
            except OSError:
                if installed:
                    previous.rename(RELEASE)
                raise
    try:
        start()
    except Exception:
        if previous.exists():
            with private_file(BASE / 'supervisor.lock') as lease:
                stop(lease)
                RELEASE.rename(stage / 'failed')
                previous.rename(RELEASE)
            start()
        raise
    if action == 'upgrade':
        print('Hydra upgrade complete. Check Link status in Pi.')
        return 0
    for _ in range(45):
        if not os.path.lexists(INVITE) and active():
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
