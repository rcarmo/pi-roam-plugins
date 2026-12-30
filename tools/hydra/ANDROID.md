# Run Hydra on Android with Termux

Use the separate Android installer on a rooted development device. It runs the Hydra link and `pi-env` as the **same Termux app user**. Anyone with Work on the machine can access that user’s files, including the link identity. Use a dedicated device and give Work only to people you trust with this identity. The root installer uses Android system tools. It switches to the app UID before running Termux programs. Do not grant the Termux app root access for Hydra.

Use matching Hydra packages from 1.1.1 or later. On Android, the 1.1.0 installer can report `Another installer is running` even when no other installer is active. Both Linux archives contain the Android files. The ordinary `install.sh` still requires systemd. The [parent setup](README.md#set-up-the-parent-once) is unchanged.

## Check the device

Use an authorised ADB connection from the Pi server as the Pi OS user. For an existing network connection, run `adb connect SERIAL` first, using the endpoint agreed with the owner. For USB, check the device authorisation prompt. Replace `SERIAL` with the exact identifier from `adb devices -l`. Verify the physical device as well as the identifier, especially if a network address can change.

```sh
adb devices -l
adb -s SERIAL features
adb -s SERIAL shell getprop ro.product.cpu.abi
adb -s SERIAL shell getprop sys.boot_completed
adb -s SERIAL shell 'PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk exec su -c id'
```

Require `shell_v2`, a 64-bit ARM or x86 device, completed boot (`1`) and root (`uid=0`). Use Magisk or a compatible KernelSU setup with `/data/adb/service.d` and `su -g` plus repeated `-G` options. Approve root for the authorised ADB shell before sending any installation input. ARM64 is the reference platform. The x86-64 loader and KernelSU have not been tested on hardware.

Install Termux from F-Droid or the Termux GitHub releases, not Google Play. Use the primary Android user. Open Termux once, then run in Termux:

```sh
pkg update
pkg install bash python coreutils tar glibc-repo
pkg update
pkg install glibc-runner
id
command -v python tar mktemp
ls "$PREFIX"/glibc/lib/ld-linux-*.so.*
```

Use Python 3.11 or later. Compare the Termux UID with the directory owner:

```sh
adb -s SERIAL shell "PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk exec su -c 'stat -c \"%u %U\" /data/data/com.termux'"
```

The account name (`%U`) is the only supported `--user` value. Leave the account blank to select it automatically, or specify the exact name so the Inbox review shows it. There is no separate `pi-hydra` account on Android.

## Deliver the installation through ADB

The Pi server needs `/usr/bin/adb`, `/usr/bin/curl` and an already authorised ADB server. Android needs system `sha256sum`, `tar` with gzip support, `dd`, `mktemp`, `flock` and `su` in one of the trusted directories below. Check stdin and exit status from the Pi account before you create the profile:

```sh
android_path=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk
printf 'echo stdin-ok; id -u; exit 37\n' | /usr/bin/adb -s SERIAL shell -T \
  "PATH=$android_path exec su -c 'exec /system/bin/env -i PATH=$android_path TMPDIR=/data/adb /system/bin/sh -s'"
echo "$?"
```

Expect `stdin-ok`, `0` and `37`. Stop if any differ. `shell -T` disables the terminal and preserves the remote exit status with shell v2. Do not use `-x` or `exec-in`. Never put Termux programs or libraries on the root search path.

1. Create a named **Hydra machine** in the intended Pi Roam session or project. Check who inherits Use and Work. Leave the default connection settings unless the parent needs another route.
2. Follow [Configure Hydra delivery profiles](../../plugins/hydra/docs/hydra-handoffs.md). Put the following profile in the Pi’s private `handoffs` directory as `android.json` (mode 0600). Replace the session ID, both occurrences of `SERIAL` and the absolute paths. Keep the matching tagged checkout intact: `handoff-adb.ts` imports the bootstrap generator and delivery utilities. Keep the script and target fixed.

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

The helper checks the generated block against its template without executing it. It probes the device architecture, then downloads the archive on the Pi over HTTPS (128 MiB, 120 seconds, up to five redirects). It checks the pinned SHA-256 digest and sends the record and archive once on private stdin. Android reads the record separately, verifies the archive again with system `sha256sum`, then extracts it in a private root directory and runs `install-android.sh`. The ADB transfer and installation have six minutes within the nine-minute profile deadline.

The helper discards installer output. Never send the block or record through chat, shell arguments, tracing or a recorded console. Disable the profile when you no longer need it.

## Private owner installation

Use this path if the owner chooses manual installation. Start a private `adb -s SERIAL shell` and run this command on its own to switch to root:

```sh
PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk exec su -c 'exec /system/bin/env -i PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk TMPDIR=/data/adb /system/bin/sh'
```

Wait for the root prompt before continuing. Then prepare a private directory:

```sh
unset HISTFILE
set +x +v
umask 077
work=$(mktemp -d /data/adb/.hydra.XXXXXXXXXX) && cd "$work"
```

Confirm the directory is under `/data/adb`. Obtain the archive for the device architecture from the matching release and the expected SHA-256 digest from the Pi operator. Copy the archive into this directory as `bundle` before checking it. Do not verify or extract from a shared or app-writable location.

```sh
/system/bin/sha256sum bundle
```

Compare all 64 hexadecimal digits with the pinned value. Only if they match, run `/system/bin/tar -xzf bundle`. Use the same procedure for maintenance.

In machine settings, choose **Manual installation**, **Create pairing record**, then **Copy pairing record**. Run `/system/bin/sh ./install-android.sh` from the extracted directory instead of the Linux command. Paste the record only at `Enter pairing record:` with echo off. It expires after ten minutes. Remove the private extraction directory after checking the result.

## Check the link and maintain the device

- **Link status** should show **Connected · Relay** or **Connected · Direct**. Open a native terminal in the Termux home. Run `id`, `pwd` and `python -c 'import socket; print(bool(socket.getaddrinfo("example.org", 443)))'`. Expect the Termux UID, its home and `True` on a network with public DNS.
- The root hook `/data/adb/service.d/pi-hydra-boot.sh` waits for boot completion and access to the Termux home. Unlock the device after reboot if needed. The supervisor uses the glibc loader for Hydra and runs static `pi-env` directly. A link process restart leaves the socket and existing `pi-env` processes alone. If the socket supervisor crashes, its link process dies with it. The watchdog starts a new supervisor after three seconds. If the watchdog dies, the supervisor closes its sessions, takes over the watchdog role and starts a replacement after the same delay. A reboot ends running work. ADB and a foreground Termux session are not required after installation.
- Inspect `boot.log` and `service.log` locally under `$HOME/.local/share/pi-hydra` in Termux. If pairing times out after 45 seconds, the link keeps retrying. Check the route and invitation before requesting a fresh one for the same parent and slot.
- Drain sessions and kept terminals before maintenance or re-enrolment. In a verified private extraction as root, run `/system/bin/sh ./install-android.sh upgrade` to replace the release and restart the supervisor. It refuses older Hydra versions. Only the incoming bundle must match the new `pi-env` pin. A new process must keep its socket and agent alive for two seconds before the installer commits an upgrade. If activation fails, the installer tries to restore and start the previous release. Android has no `rollback` or `rebind` command. Run `/system/bin/sh ./install-android.sh uninstall` to stop the service and remove the hook and release. It retains `state/`, the installation receipt, logs and work. Revoke the pairing separately in Pi to remove access.

If maintenance stops unexpectedly, repeat the same command from a verified extraction. The installer restores an uncommitted upgrade, completes pending enrolment writes and clears partially removed releases before retrying. During uninstall it reconciles the files without starting the agent or submitting a pending invitation. Do not edit the recovery files or the root-owned hook receipt at `/data/adb/.pi-hydra-hooks`. If the hook no longer matches a recorded digest, inspect the change before proceeding.

## Migrating a hand-installed adapter

The installer does not adopt an unmanaged adapter. Drain sessions, stop the old supervisor and disable its boot hook. Back up `state/` and the old hook privately, preserving ownership and permissions. If you need to keep the pairing, arrange a manual migration before running the installer. Never delete `state/key` to resolve a conflict or run two adapters with the same identity.

## Troubleshooting

If both processes have stopped, check the logs first. From a private Android root shell, restart the installed service without pairing again:

```sh
(trap '' HUP; exec /system/bin/sh /data/adb/service.d/pi-hydra-boot.sh) </dev/null >/dev/null 2>&1 &
```

Check **Link status**. The hook does not replace a running instance. If maintenance was interrupted, repeat the maintenance command instead.

- If DNS fails, check `id -G` in the Hydra terminal. Bare `su UID` can drop the `inet` group (3003) needed for `/dev/socket/dnsproxyd`. The hook also sets `everybody`, cache and shared app groups. Check the root manager’s group support.
- If a Termux update breaks startup, check Python and the glibc loader again. Repair the packages before running `upgrade` from a verified bundle. Check file ownership and SELinux contexts with `ls -lZ` and inspect denials locally. Do not disable SELinux.
- If the link drops on idle, check battery optimisation, Doze and vendor background process limits. If debugging is disabled after reboot, reauthorise ADB locally for maintenance. An IP KVM can provide a screen and keyboard for console diagnostics.
