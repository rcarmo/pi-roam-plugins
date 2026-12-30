# Run Hydra on Android with Termux

Use the separate Android installer on a rooted development device. It runs the Hydra link and `pi-env` as the **same Termux app user**. Anyone with Work on the machine can access that user’s files, including the link identity. Installation also runs Termux download tools as root. Use a dedicated device and trust everyone who can change Termux or its packages. Do not grant the Termux app root access for Hydra.

Use a matching Hydra release with `install-android.sh` (1.1.0 or later). Both Linux archives contain the Android files. The ordinary `install.sh` still requires systemd. The [parent setup](README.md#set-up-the-parent-once) is unchanged.

## Check the device

Use an authorised ADB connection from the Pi server as the Pi OS user. For an existing network connection, run `adb connect SERIAL` first, using the endpoint agreed with the owner. For USB, check the device authorisation prompt. Replace `SERIAL` with the exact identifier from `adb devices -l`. Verify the physical device as well as the identifier, especially if a network address can change.

```sh
adb devices -l
adb -s SERIAL features
adb -s SERIAL shell getprop ro.product.cpu.abi
adb -s SERIAL shell getprop sys.boot_completed
adb -s SERIAL shell 'su -c id'
```

Require `shell_v2`, a 64-bit ARM or x86 device, completed boot (`1`) and root (`uid=0`). Use Magisk or a compatible KernelSU setup with `/data/adb/service.d` and `su -g` plus repeated `-G` options. Approve root for the authorised ADB shell before sending any installation input. ARM64 is the reference platform. The x86-64 loader and KernelSU have not been tested on hardware.

Install Termux from F-Droid or the Termux GitHub releases, not Google Play. Use the primary Android user. Open Termux once, then run in Termux:

```sh
pkg update
pkg install bash python curl coreutils util-linux tar glibc-repo
pkg update
pkg install glibc-runner
id
command -v python curl timeout prlimit sha256sum tar mktemp
ls "$PREFIX"/glibc/lib/ld-linux-*.so.*
```

Use Python 3.11 or later. Compare the Termux UID with the directory owner:

```sh
adb -s SERIAL shell "su -c 'stat -c \"%u %U\" /data/data/com.termux'"
```

The account name (`%U`) is the only supported `--user` value. Leave the account blank to select it automatically, or specify the exact name so the Inbox review shows it. There is no separate `pi-hydra` account on Android.

## Deliver the installation through ADB

Use the Pi server’s `/usr/bin/adb` and an already authorised ADB server. Check stdin and exit status from the Pi account before you create the profile:

```sh
printf 'echo stdin-ok; id -u; exit 37\n' | /usr/bin/adb -s SERIAL shell -T \
  "su -c 'export PATH=/data/data/com.termux/files/usr/bin:\$PATH TMPDIR=/data/adb; exec /system/bin/sh -s'"
echo "$?"
```

Expect `stdin-ok`, `0` and `37`. Stop if any differ. `shell -T` disables the terminal and preserves the remote exit status with shell v2. Do not use `-x` or `exec-in`. The root shell needs Termux tools first on `PATH` and a private extraction directory directly under `/data/adb`.

1. Create a named **Hydra machine** in the intended Pi Roam session or project. Check who inherits Use and Work. Leave the default connection settings unless the parent needs another route.
2. Follow [Configure Hydra delivery profiles](../../plugins/hydra/docs/hydra-handoffs.md). Put the following profile in the Pi’s private `handoffs` directory as `android.json` (mode 0600). Replace the session ID, both occurrences of `SERIAL` and the absolute paths. Use the matching tagged checkout for `handoff-adb.ts` and its sibling `handoff-ssh.ts`. Keep the script and target fixed.

```json
{
  "workspace": "SESSION_ID",
  "label": "Android development device",
  "destination": "ADB SERIAL, Termux app account",
  "delivery": "private-stdin",
  "script": "exec /absolute/path/to/node /absolute/path/to/tools/hydra/handoff-adb.ts --serial SERIAL"
}
```

3. Ask the agent to use the `android` handoff with [Hydra provisioning](../../plugins/hydra/docs/hydra-provision.md). Check the destination and account in **Inbox**, then approve once. Check **Link status** before retrying any failed or interrupted delivery.

The helper changes only `sh ./install.sh` to `sh ./install-android.sh` in the generated block. It forwards the block once over the tested stdin route. The device downloads and verifies the pinned archive before the installer reads the record. The helper discards output. Never send the block or record through chat, shell arguments, tracing or a recorded console. Disable the profile when you no longer need it.

## Private owner installation

Use this path if the owner chooses manual installation. Start a private `adb -s SERIAL shell`, run `su`, disable history and tracing and prepare a root-only directory:

```sh
unset HISTFILE
set +x +v
umask 077
export PATH=/data/data/com.termux/files/usr/bin:$PATH TMPDIR=/data/adb
work=$(mktemp -d) && cd "$work"
```

Confirm the directory is under `/data/adb`. Put the matching archive and `SHA256SUMS` there. Follow [manual verification and extraction](installation.md#manual-installation) for the device architecture. Do not use a shared or app-writable extraction directory.

In machine settings, choose **Manual installation**, **Create pairing record**, then **Copy pairing record**. Run `sh ./install-android.sh` from the extracted directory instead of the Linux command. Paste the record only at `Enter pairing record:` with echo off. It expires after ten minutes. Remove the private extraction directory after checking the result.

## Check the link and maintain the device

- **Link status** should show **Connected · Relay** or **Connected · Direct**. Open a native terminal in the Termux home. Run `id`, `pwd` and `python -c 'import socket; print(bool(socket.getaddrinfo("example.org", 443)))'`. Expect the Termux UID, its home and `True` on a network with public DNS.
- The root hook `/data/adb/service.d/pi-hydra-boot.sh` waits for boot completion and access to the Termux home. Unlock the device after reboot if needed. The supervisor uses the glibc loader for Hydra and runs static `pi-env` directly. A link process restart leaves the socket and existing `pi-env` processes alone. A reboot ends running work. ADB and a foreground Termux session are not required after installation.
- Inspect `boot.log` and `service.log` locally under `$HOME/.local/share/pi-hydra` in Termux. If pairing times out after 45 seconds, the link keeps retrying. Check the route and invitation before requesting a fresh one for the same parent and slot. The installer refuses unmanaged state, including a hand-installed adapter. Back it up privately and plan a migration. Never delete the key to fix a mismatch.
- Drain sessions and kept terminals before maintenance or re-enrolment. In a verified private extraction as root, run `sh ./install-android.sh upgrade` to replace the release and restart the supervisor. It refuses older versions. Android has no `rollback` or `rebind` command. Run `sh ./install-android.sh uninstall` to stop the service and remove the hook and release. It retains `state/`, the installation receipt, logs and work. Revoke the pairing separately in Pi to remove access.

## Troubleshooting

- If DNS fails, check `id -G` in the Hydra terminal. Bare `su UID` can drop the `inet` group (3003) needed for `/dev/socket/dnsproxyd`. The hook also sets `everybody`, cache and shared app groups. Check the root manager’s group support.
- If a Termux update breaks startup, check Python and the glibc loader again. Repair the packages before running `upgrade` from a verified bundle. Check file ownership and SELinux contexts with `ls -lZ` and inspect denials locally. Do not disable SELinux.
- If the link drops on idle, check battery optimisation, Doze and vendor background process limits. If debugging is disabled after reboot, reauthorise ADB locally for maintenance. An IP KVM can provide a screen and keyboard for console diagnostics.
