#!/usr/bin/env python3
"""Run the Android bundle in a disposable Termux tree without root, ADB or a network."""

from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parent / 'android'
TICKET = 'd' * 64
TOKEN = b'ab' * 16


def executable(file, source):
    file.write_text(source)
    file.chmod(0o700)


def wait_for(test):
    for _ in range(150):
        if test():
            return
        time.sleep(0.05)
    raise AssertionError('Timed out waiting for fixture')


class Android(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.bundle = self.root / 'adb/bundle'
        self.hook = self.root / 'adb/service.d/pi-hydra-boot.sh'
        self.app = self.root / 'app'
        self.home = self.app / 'files/home'
        self.prefix = self.app / 'files/usr'
        self.base = self.home / '.local/share/pi-hydra'
        self.key = self.base / 'state/key'
        self.pid = self.base / 'supervisor.pid'
        self.agent = self.base / 'agent.pid'
        self.socket = self.base / 'env.sock'
        self.bin = self.prefix / 'bin'
        self.system = self.root / 'system'
        self.system.mkdir()
        self.vendor = self.root / 'vendor/bin'
        self.product = self.root / 'product/bin'
        for path in (self.vendor, self.product):
            path.mkdir(parents=True)
        for path in (self.bundle, self.hook.parent, self.home, self.bin, self.prefix / 'glibc/lib'):
            path.mkdir(mode=0o700, parents=True)
        (self.bin / 'python').symlink_to(sys.executable)
        for name in ('ld-linux-aarch64.so.1', 'ld-linux-x86-64.so.2'):
            executable(self.prefix / 'glibc/lib' / name, '#!/bin/sh\n[ "$1" = --library-path ] || exit 1\nshift 2\nexec "$@"\n')
        for name in ('getprop', 'id', 'sha256sum'):
            executable(self.bin / name, '#!/bin/sh\nexit 99\n')  # root must not search Termux
        executable(self.system / 'sync', '#!/bin/sh\nexit 0\n')
        executable(self.system / 'getprop', '#!/bin/sh\necho 1\n')
        executable(self.system / 'su', f'''#!{sys.executable}
import os, sys
assert 'record' not in os.environ and 'TEST_LEAK' not in os.environ
assert '{self.prefix}' not in os.environ['PATH']
args = sys.argv[1:]
assert args[:-1] == ['-g', '10000', '-G', '3003', '-G', '9997', '-G', '20000', '-G', '50000', '10000', '-c']
assert '{TICKET}' not in args[-1]
os.execl('/bin/sh', 'sh', '-c', args[-1])
''')
        for source in SOURCE.iterdir():
            if not source.is_file():
                continue
            code = source.read_text()
            for old, new in {
                '/data/data/com.termux': str(self.app), '/data/adb': str(self.root / 'adb'),
                '/system/bin/sh': '/bin/sh', '/system/bin/env': '/usr/bin/env',
                'PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk':
                    f'PATH={self.system}:{self.vendor}:{self.product}:/usr/bin:/bin',
                'PATH=$prefix/bin:/system/bin': 'PATH=$prefix/bin:/usr/bin:/bin',
                '[ "$(id -u)" = 0 ]': f'[ "$(id -u)" = {os.getuid()} ]',
                '= 0:600:1': f'= {os.getuid()}:600:1',
                '0:7': f'{os.getuid()}:7', "= 0:1": f"= {os.getuid()}:1",
                r'\$(id -u) = $uid': r'\$(id -u) = ' + str(os.getuid()),
                'uid=$(stat -c %u "$app")': 'uid=10000',
                '3003 in os.getgroups()': 'True', 'range(45)': 'range(2)',
                'time.monotonic() + 3': 'time.monotonic() + 0.1',
                'time.monotonic() + 2': 'time.monotonic() + 0.75', 'time.sleep(3)': 'time.sleep(0.3)',
            }.items():
                code = code.replace(old, new)
            (self.bundle / source.name).write_text(code)
        self.release('1.0.0')
        self.addCleanup(self.halt)

    def release(self, version, fail=False, env_version='1.12.0'):
        executable(self.bundle / 'pi-roam-hydra', f'''#!{sys.executable}
from pathlib import Path
import os, sys, time
assert 'record' not in os.environ and 'TEST_LEAK' not in os.environ
if sys.argv[1:] == ['--version']:
    print('pi-roam-hydra {version}')
    sys.exit()
if {fail}:
    sys.exit(1)
with Path('launches').open('a') as log:
    log.write('agent\\n')
_, cmd, state, bind, sock = sys.argv
assert cmd == 'agent' and bind == '0.0.0.0:0' and Path(sock).is_socket()
state = Path(state)
if not (state / 'key').exists():
    (state / 'key').write_bytes(b'k' * 32)
if not Path('offline').exists():
    (state / 'invite').unlink(missing_ok=True)
time.sleep(90)
''')
        executable(self.bundle / 'pi-env', f'''#!{sys.executable}
import os, sys
if sys.argv[1:] == ['--version']:
    with open(os.path.join(os.environ['HOME'], 'env-probes'), 'a') as log:
        log.write('{env_version}\\n')
    print('pi-env {env_version}')
    sys.exit()
assert sys.argv[1:] == ['serve', '--token', '{TOKEN.decode()}']
assert 'record' not in os.environ and 'TEST_LEAK' not in os.environ
assert os.getcwd() == os.environ['HOME'] == '{self.home}'
assert os.environ['PATH'] == '{self.prefix}/bin:/system/bin'
assert os.environ['SHELL'] == '{self.prefix}/bin/bash'
assert os.environ['TMPDIR'] == '{self.prefix}/tmp'
assert os.environ['SSL_CERT_FILE'] == '{self.prefix}/etc/tls/cert.pem'
assert os.environ['PYTHONDONTWRITEBYTECODE'] == '1'
assert 'LD_PRELOAD' not in os.environ and 'LD_LIBRARY_PATH' not in os.environ
while data := os.read(0, 100):
    os.write(1, data)
''')
        def digest(name):
            return hashlib.sha256((self.bundle / name).read_bytes()).hexdigest()
        (self.bundle / 'RELEASE.json').write_text(json.dumps({
            'version': version, 'sha256': digest('pi-roam-hydra'),
            'piEnv': {'version': env_version, 'sha256': digest('pi-env')},
        }))

    def halt(self):
        if self.pid.is_file():
            os.kill(int(self.pid.read_text()), signal.SIGTERM)
            wait_for(lambda: not self.pid.exists())
            time.sleep(0.3)

    def run_install(self, *args, route='public', ticket=TICKET, peer='a' * 64, code=0):
        record = f"{peer} {route} {'b' * 32} {ticket}\n"
        result = subprocess.run(['/bin/sh', 'install-android.sh', *args], input=record,
                                capture_output=True, text=True, timeout=45, cwd=self.bundle,
                                env=dict(os.environ, record='exported', TEST_LEAK='no',
                                         PATH=f'{self.bin}:/usr/bin:/bin'))
        self.assertNotIn(ticket, result.stderr + result.stdout)
        self.assertEqual(result.returncode, code, result.stderr)
        return result.stdout

    def test_mksh_installer_lock(self):
        # Emulate mksh on /bin/sh: keep the shell's open description on fd 8.
        # Only an explicit 9<&9 on the command makes fd 9 visible to flock.
        installer = self.bundle / 'install-android.sh'
        script = installer.read_text().replace('exec 9<"$hooks"', 'exec 8<"$hooks"')
        script = script.replace('9<&9', '9<&8').replace('9<&-', '8<&-')
        installer.write_text(script)
        # A separate open must still conflict after the external flock exits.
        su = self.system / 'su'
        su.rename(self.system / 'switch-uid')
        executable(su, f'''#!/bin/sh
flock -n -E 42 7 7<"{self.hook.parent}"
[ "$?" -eq 42 ] || exit 1
exec switch-uid "$@"
''')
        self.run_install()

    def test_preflight(self):
        self.run_install('--user', 'root', code=1)
        for label in ('-lab', 'lab-', 'Lab', 'current', 'previous', 'x' * 33):
            self.run_install('--name', label, code=1)
        for route in ['public ', 'http://relay.test', 'auto,', 'https://user@relay.test',
                      'https://relay.test/path', 'https://relay.test:65536', '00.1.1.1:1', '0.0.0.0:1']:
            self.run_install(route=route, code=1)
        self.run_install(ticket='F' * 64, code=1)
        self.assertFalse(self.base.exists())
        self.base.mkdir(parents=True, mode=0o700)
        self.run_install(code=1)
        self.assertFalse(self.hook.exists())
        self.base.rmdir()
        self.hook.symlink_to(self.home / 'unknown')
        self.run_install(code=1)
        self.hook.unlink()
        (self.bundle / 'pi-env').write_text('tampered')
        self.run_install(code=1)
        self.assertFalse(self.base.exists())

    def test_install_upgrade_uninstall(self):
        result = self.run_install('--user', self.app.owner(), '--name', 'lab-pi', route='auto+https://relay.test,https://other.test')
        self.assertIn('accepted the pairing', result)
        self.assertEqual(stat.S_IMODE(self.hook.stat().st_mode), 0o700)
        for path in (self.key, self.base / 'state/parent', self.base / 'boot.log',
                     self.base / 'service.log', self.pid, self.socket):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        key = self.key.stat().st_ino
        self.run_install(peer='e' * 64, code=1)
        self.run_install(route='public', code=1)
        self.run_install(route='public', ticket='c' * 64)
        pid = self.pid.read_text()
        self.assertIn('already used', self.run_install(ticket='c' * 64))
        self.assertEqual(self.pid.read_text(), pid)
        self.release('1.1.0')
        self.run_install(code=1)
        self.run_install('upgrade')
        self.release('1.0.0')
        self.run_install('upgrade', code=1)
        self.run_install('uninstall')
        for path in (self.hook, self.pid, self.base / 'release', self.socket):
            self.assertFalse(path.exists())
        self.assertEqual(self.key.stat().st_ino, key)
        self.run_install()
        self.halt()
        self.key.unlink()
        self.run_install(code=1)
        self.assertFalse(self.key.exists())

    def test_not_confirmed(self):
        (self.home / 'offline').touch()
        self.run_install(code=1)
        self.assertTrue(self.hook.exists())
        self.assertEqual((self.base / 'state/invite').stat().st_size, 64)
        (self.home / 'offline').unlink()
        self.run_install()

    def test_private_socket_and_restart(self):
        self.run_install()
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(4)
            conn.connect(str(self.socket))
            conn.sendall(TOKEN + b'\nfirst')
            self.assertEqual(conn.recv(5), b'first')
            pid = int(self.agent.read_text())
            os.kill(pid, signal.SIGTERM)
            wait_for(lambda: self.agent.exists() and self.agent.read_text().strip() not in ('', str(pid)))
            conn.sendall(b'second')
            self.assertEqual(conn.recv(6), b'second')
        # A concurrent boot must not unlink the running socket.
        previous = self.socket.stat().st_ino
        subprocess.run(['/bin/sh', self.hook], check=True, timeout=5)
        self.assertEqual(self.socket.stat().st_ino, previous)
        self.halt()
        boot = subprocess.Popen(['/bin/sh', self.hook])
        self.addCleanup(boot.wait, timeout=5)
        self.addCleanup(self.halt)
        wait_for(self.agent.exists)
        # Leave 32 peers mid-token. The next connection must close immediately.
        with ExitStack() as stack:
            for _ in range(32):
                peer = stack.enter_context(socket.socket(socket.AF_UNIX))
                peer.connect(str(self.socket))
            with socket.socket(socket.AF_UNIX) as excess:
                excess.settimeout(3)
                excess.connect(str(self.socket))
                self.assertEqual(excess.recv(1), b'')
        (self.base / 'release/pi-env').write_bytes(b'changed')
        os.kill(int(self.agent.read_text()), signal.SIGTERM)
        wait_for(lambda: not self.pid.exists())
        self.assertFalse(self.socket.exists())
        self.assertNotEqual(boot.wait(timeout=5), 0)
        self.assertNotEqual(subprocess.run(['/bin/sh', self.hook], timeout=5).returncode, 0)

    def test_uninstall_reconciles_without_launching(self):
        self.run_install()
        self.halt()
        launches = (self.home / 'launches').read_bytes()
        key = self.key.stat().st_ino
        # Interrupt after staging a new offer but before publishing its files.
        pending = self.base / '.enrolling'
        pending.write_text(f"{'a' * 64} auto {'b' * 32} {'c' * 64}\n")
        pending.chmod(0o600)
        (self.base / 'release').rename(self.base / '.previous')
        self.run_install('uninstall')
        self.assertFalse(pending.exists())
        self.assertFalse(self.socket.exists())
        self.assertFalse(self.hook.exists())
        self.assertEqual(self.key.stat().st_ino, key)
        self.assertEqual((self.home / 'launches').read_bytes(), launches)
        self.assertTrue((self.base / 'state/invite').read_bytes() == b'c' * 64)
        self.assertEqual((self.base / 'state/parent').read_text().split()[1], 'auto')

    def test_upgrade_with_new_env_pin(self):
        self.run_install()
        installer = self.bundle / 'install-android.py'
        installer.write_text(installer.read_text().replace('1.12.0', '1.13.0'))
        # Reject the old pin in an incoming bundle, not in the live deployment.
        self.release('1.1.0')
        self.run_install('upgrade', code=1)
        self.release('1.1.0', env_version='1.13.0')
        self.run_install('upgrade')
        installed = json.loads((self.base / 'release/RELEASE.json').read_bytes())
        self.assertEqual(installed['piEnv']['version'], '1.13.0')
        self.assertEqual((self.home / 'env-probes').read_text().splitlines(), ['1.12.0', '1.13.0'])

    def test_partition_su_lookup(self):
        # No su in the system or app directory. Install via vendor, boot via product.
        (self.system / 'su').rename(self.vendor / 'su')
        self.run_install()
        self.halt()
        (self.vendor / 'su').rename(self.product / 'su')
        boot = subprocess.Popen(['/bin/sh', self.hook])
        self.addCleanup(boot.wait, timeout=6)
        self.addCleanup(self.halt)
        wait_for(self.agent.exists)
        self.run_install('uninstall')
        self.assertEqual(boot.wait(timeout=5), 0)

    def test_watchdog_failover_and_maintenance(self):
        self.run_install()
        self.halt()
        boot = subprocess.Popen(['/bin/sh', self.hook])
        self.addCleanup(boot.wait, timeout=6)
        self.addCleanup(self.halt)
        wait_for(self.agent.exists)
        worker = int(self.pid.read_text())
        agent = self.agent.read_text()

        def recovered():
            try:
                return (self.pid.read_text().strip() not in ('', str(worker)) and
                        self.agent.read_text() not in ('', agent))
            except FileNotFoundError:
                return False  # retiring the first worker

        # The fixture execs the watchdog directly. Its worker inherits the lock.
        os.kill(boot.pid, signal.SIGKILL)
        boot.wait(timeout=5)
        wait_for(recovered)
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(4)
            conn.connect(str(self.socket))
            conn.sendall(TOKEN + b'\nrecovered')
            self.assertEqual(conn.recv(9), b'recovered')
        replacement = int(self.pid.read_text())
        self.assertEqual(int(Path(f'/proc/{replacement}/stat').read_text().split()[3]), worker)
        self.run_install('uninstall')
        time.sleep(0.5)
        self.assertFalse(self.socket.exists())
        self.assertFalse(self.pid.exists())

    def test_interrupted_maintenance(self):
        self.run_install()
        self.halt()
        release = self.base / 'release'
        previous = self.base / '.previous'
        key = self.key.stat().st_ino
        # Power loss after moving the live release, before activating the next.
        release.rename(previous)
        self.release('1.1.0')
        self.run_install('upgrade')
        self.assertFalse(previous.exists())
        self.halt()
        # A partial uninstall (including the old installer layout) is retryable.
        (release / 'pi-env').unlink()
        self.run_install('uninstall')
        self.run_install('uninstall')
        self.assertFalse(release.exists())
        self.run_install()
        self.halt()
        release.rename(self.base / '.discard')
        (self.base / '.discard/termux_hydra.py').unlink()
        self.run_install('uninstall')
        self.assertFalse((self.base / '.discard').exists())
        self.assertEqual(self.key.stat().st_ino, key)

    def test_enrolment_recovery(self):
        installer = self.bundle / 'install-android.py'
        original = installer.read_text()
        installer.write_text(original.replace("    store(base / 'state/invite'",
                                              "    os._exit(1)\n    store(base / 'state/invite'"))
        self.run_install(code=1)
        self.assertFalse(self.base.exists())
        installer.write_text(original)
        self.run_install()
        key = self.key.stat().st_ino
        self.halt()
        installer.write_text(original.replace("    store(base / 'state/invite'",
                                              "    os._exit(1)\n    store(base / 'state/invite'"))
        self.run_install(route='auto', ticket='c' * 64, code=1)
        self.assertTrue((self.base / '.enrolling').exists())
        installer.write_text(original)
        self.run_install(route='auto', ticket='c' * 64)
        self.assertFalse((self.base / '.enrolling').exists())
        self.assertEqual(self.key.stat().st_ino, key)

    def test_activation_failure_and_hook_update(self):
        self.run_install()
        release = self.base / 'release'
        old = (release / 'RELEASE.json').read_bytes()
        self.release('1.1.0', fail=True)
        self.run_install('upgrade', code=1)
        self.assertEqual((release / 'RELEASE.json').read_bytes(), old)
        self.assertTrue(self.socket.is_socket())
        self.release('1.1.0')
        template = self.bundle / self.hook.name
        template.write_text(template.read_text() + '# new hook\n')
        self.run_install('upgrade')
        self.assertEqual(self.hook.read_bytes(), template.read_bytes())
        self.hook.write_text('unknown')
        self.run_install('uninstall', code=1)
        self.assertTrue(self.pid.exists())

    def test_crash_restarts_and_does_not_orphan_agent(self):
        self.run_install()
        self.halt()
        (self.base / 'stop').touch(mode=0o600)
        boot = subprocess.Popen(['/bin/sh', self.hook])
        self.addCleanup(boot.wait, timeout=6)
        self.addCleanup(self.halt)
        wait_for(self.agent.exists)
        old_worker = self.pid.read_text()
        old_agent = self.agent.read_text()
        os.kill(int(old_worker), signal.SIGKILL)
        wait_for(lambda: self.agent.exists() and self.agent.read_text() not in ('', old_agent))
        self.assertNotEqual(self.pid.read_text(), old_worker)
        self.assertFalse((self.base / 'stop').exists())
        proc = Path('/proc') / old_agent.strip() / 'stat'
        wait_for(lambda: not proc.exists() or proc.read_text().split()[2] == 'Z')

    def test_file_boundaries(self):
        self.run_install()
        self.halt()
        sentinel = self.home / 'untouched'
        sentinel.write_bytes(b'unchanged')
        sentinel.chmod(0o600)
        for path in (self.base / 'state/parent', self.base / 'supervisor.lock',
                     self.base / 'release/RELEASE.json', self.base / 'release/pi-env'):
            backup = path.with_suffix('.save')
            path.rename(backup)
            path.symlink_to(sentinel)
            self.run_install('upgrade', code=1)
            self.assertEqual(sentinel.read_bytes(), b'unchanged')
            path.unlink()
            backup.rename(path)
        (self.base / 'state').rename(self.base / 'unsafe')
        (self.base / 'state').symlink_to('unsafe')
        self.run_install('upgrade', code=1)

    def test_peer_and_framing(self):
        with patch.dict(os.environ, HOME=str(self.home), PREFIX=str(self.prefix)):
            sys.path.insert(0, str(self.bundle))
            try:
                import termux_hydra as adapter
            finally:
                sys.path.pop(0)
        peer = Mock()
        peer.getsockopt.return_value = struct.pack('3i', 1, os.getuid() + 1, 0)
        self.assertIsNone(adapter.read_token(peer))
        peer.recv.assert_not_called()
        for invalid in [TOKEN, b'\n', TOKEN + b'x\n', b'G' * 32 + b'\n']:
            a, b = socket.socketpair()
            with a, b:
                a.sendall(invalid)
                a.shutdown(socket.SHUT_WR)
                self.assertIsNone(adapter.read_token(b))


if __name__ == '__main__':
    unittest.main()
