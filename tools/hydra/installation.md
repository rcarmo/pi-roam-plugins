# Install and maintain a Hydra machine

For rooted Android, follow [Run Hydra on Android with Termux](ANDROID.md). Its ADB handoff selects `install-android.sh` from the verified archive. The systemd instructions below apply to `install.sh`.

Use the native archive for the plugin version and the remote architecture. Wait for the matching release or use a verified build mirrored by your Pi operator. For automatic installation, use **Create installation command** and **Copy installation command** in the machine’s settings. Run it as root on the remote Linux host. Before pasting in a terminal, turn off shell history, verbose input and tracing. Keep the command out of chat and logs.

The command follows up to five HTTPS redirects, including those used by GitHub release assets. It allows up to 128 MiB of archive data and times out after 120 seconds across the entire download, with two seconds for forced termination. It checks the archive against the hash pinned by your Pi operator before extracting into a private temporary directory. Only `install.sh` receives the pairing record, on stdin. Use manual installation if the host lacks the download tools or exceeds a download limit.

The same generated block can run at first boot with cloud-init on Proxmox or on cloud-init-compatible images on AWS, Azure, GCP, OCI and other providers. You can also use an approved Proxmox QEMU guest-agent call, LXC exec, Portainer Docker exec or ordinary SSH. Follow [the Hydra provisioning skill](../../plugins/hydra/skills/hydra-provision/SKILL.md#deliver-through-the-selected-channel), also available as `rcarmo.hydra:hydra-provision` in Pi Docs. Create the Hydra Machine Thing first and generate its command when the target is ready; the invitation expires after ten minutes.

## Host requirements

- Linux x86-64 or ARM64, a running systemd system manager version 250 or later, and executable storage for the temporary bundle.
- Standard GNU/Linux utilities: coreutils, `awk`, glibc `getent`, util-linux `flock` and `runuser`, and shadow-utils `groupadd` and `useradd`. Archive verification and extraction use `sha256sum` and `tar`. Automatic downloads also need `curl`, GNU `timeout` and util-linux `prlimit`.
- Root-owned system directories at `/usr/local/lib`, `/var/lib`, `/etc/systemd/system` and `/run`. On immutable distributions, `/usr/local` may be a root-owned link directly to `/var/usrlocal`. The installer verifies the canonical `/var/usrlocal/lib` tree, refuses other symlinks and group- or world-writable ancestors, and stores the unit files under `/etc/systemd/system` so systemd can read them before `/var` mounts. The services wait for their required mounts. It does not install missing dependencies or change the firewall.
- Outbound connectivity for the selected route. The agent uses an ephemeral UDP port. The installer does not require opening an inbound firewall port on the remote.

The bundle installer checks the native executable headers, runs version probes, and requires the packaged `pi-env` version 1.12.0. Its input is one line containing the parent key, route, machine slot and invitation. Use `public` or `auto` for public relays, an HTTPS relay origin with or without the `auto+` prefix for private relays, or a reachable IPv4 address and port for direct mode. A relay route can end with a comma and an alternative client HTTPS origin. See [route selection](README.md#choose-how-the-machine-finds-the-parent). Loopback HTTP relay origins are for local tests. Relay origins cannot contain credentials, paths, queries or fragments.

## Choose the execution account

Leave **Linux execution account** blank for a new locked `pi-hydra` account, or to reuse a managed installation’s retained account. Enter the name of an existing local non-root account to use it for pi-env commands. Use 1–32 lowercase letters, digits, underscores or hyphens, starting with a letter or underscore. A matching archive with `--user` support is required for a custom account. Older archives still accept `sh ./install.sh` for the default account. Typing `pi-hydra` in Pi uses the same invocation as leaving the field blank.

Enrolment retries, upgrades and binary rollbacks keep the bound account. To change it, use the separate `rebind` maintenance command below. Hydra offers that account’s home in Pi’s folder picker. Terminals use its configured login shell and start in the selected folder. Use an account with a working login shell if you need interactive terminals. Agent work can access resources that account already has permission to use; check its access before you choose it.

The separate locked `pi-hydra-link` account holds each namespace's link identity and invitation under `/var/lib/pi-hydra-link` (the legacy namespace at its root, named namespaces in 0700 subdirectories). The pi-env listener is a local Unix socket accessible to the link account. The broker supplies a separate per-process token to `run-env` on stdin. The unchanged upstream `pi-env` daemon takes that token via `serve --token`, so it appears in the daemon’s process arguments. Removing that last hop requires a supported private input such as stdin or a file descriptor in upstream `pi-env`.

## Pair one machine to several masters

One machine can serve several Pi Roam instances at once. Each master gets a
namespace: a short label (`[a-z0-9][a-z0-9-]{0,31}`, no trailing hyphen;
`current` and `previous` are reserved) with its own identity key, parent
record, link unit (`pi-hydra@LABEL.service`), env socket
(`/run/pi-hydra-env-LABEL.sock`) and state directory
(`/var/lib/pi-hydra-link/LABEL`, mode 0700). Pair each additional master from
that instance's pairing command, adding `--name LABEL` to choose the label;
without it, the installer derives one from the parent ID. Re-running a
pairing command for an already-paired parent and slot reuses its namespace.

All namespaces share the installed client binary, the execution account and
its home. The model is one owner with two front-ends: both masters get the
same local access and run as the same identity on the machine, by design.
There is **no isolation between masters**: every master sees the same
files, processes and terminals, and compromising one instance compromises
the machine for all of them. Only enrol masters you trust with the whole
machine; do not use this to share a machine between different owners. What stays separate is identity: each namespace has its
own key and pin, so revoking or unpairing one master does not disturb the
others. The same parent may pair a second machine slot on one host under a
different label; the installer warns loudly because both namespaces share
one home. A different `--user` for a second namespace is refused — the
execution account is machine-global; change it with `rebind`, which applies
to every namespace at once. Renaming a namespace is not supported: unpair
and pair again under the new label (new identity key, fresh pin).

An existing single-master install becomes namespace `default` and nothing
moves: its state stays in `/var/lib/pi-hydra-link`, its units stay
`pi-hydra.service` and `pi-hydra-env.socket`, and its socket path is
unchanged. The first maintenance action with a multi-master installer
records the namespace list in a v4 receipt; older installers refuse that
receipt cleanly, so use a current bundle for maintenance afterwards. A
fresh install pairs directly into a named namespace (`--name default` on a
fresh machine creates `/var/lib/pi-hydra-link/default/` with templated
units). Pairing a new namespace from a newer bundle may upgrade the shared
client and restart the other masters' links; the installer says so before
doing it. `upgrade` and `rollback` are machine-wide: one client version
serves every master, all links stop and restart, and in-flight channels may
fail. Upgrade to the newest master's version; older masters must tolerate
the newer client.

To remove one master, revoke it in its own instance and then, as root on
the machine, run:

```sh
sh install.sh unpair --name LABEL
```

This stops and disables that namespace's units, removes its generated
units and deletes its state directory (identity key and parent record)
after printing what it will delete. The shared home and other namespaces
are untouched. Add `--keep-state` to retain the state directory for a later
re-pair with the same identity. `uninstall --name LABEL` is an alias for
`unpair`. Plain `uninstall` removes every namespace's units and the shared
binary (retaining accounts, homes and identities as before); with more
than one namespace it refuses unless you pass `uninstall --all`, so it
cannot be run by single-master muscle memory.

Bonjour (mDNS) lookup is per namespace: `sh install.sh bonjour --name
LABEL on|off` records the setting in the namespace state directory (a
`bonjour` file holding `on` or `off`; absence means on, and the legacy
namespace's state directory is `/var/lib/pi-hydra-link` itself) and
restarts that namespace's link. Lookup is on by default and the agent
never announces itself; it only resolves its pinned parent when that
parent has opted in to advertising (the owner-only **Bonjour** toggle in
machine settings, or a trailing `bonjour` field in the parent's
`distribution` config, taking effect when the parent restarts). One
master's Bonjour setting does not affect another's link. Allow UDP 5353
multicast at both ends; if it is blocked, or the parent does not
advertise, the link uses its relay or direct route as before. Lookup
queries disclose that the machine is looking for its parent on each
network it joins, so turn it off for namespaces where that matters. A
link running `relay-only` does not look up.

There are no per-namespace CPU, memory or task limits. Each link allows up
to 32 pi-env streams in the shared home, so one master's runaway agent can
starve the others. Operators who want limits can add a systemd drop-in for
`pi-hydra-env-LABEL@.service` (for example
`/etc/systemd/system/pi-hydra-env-LABEL@.service.d/limits.conf` with a
`[Service]` section setting `CPUQuota=`, `CPUWeight=`, `MemoryMax=`,
`MemoryHigh=` or `TasksMax=`). The installer accepts only those resource
directives in env-service drop-ins and refuses any other drop-in content.

## Change a paired host’s execution account

Use a verified Hydra 0.3.5 or later bundle. If the host has an older release, run `sh install.sh upgrade` from that bundle first. Close the host’s Hydra Work sessions and kept terminals. As root, run:

```sh
sh install.sh rebind --user NAME
```

Both the old and new accounts must be existing local non-root accounts. The installer does not create an account or move, copy or change ownership of either home. The new account applies to everyone with Work or Use on that Machine, including places that inherit it. Check the account’s permissions first.

The command keeps the parent, slot and link identity. It blocks new Hydra work during the switch and refuses if accepted work is still running or queued. Binary rollback keeps the new account. Use only a 0.3.5 or later installer for maintenance after a rebind.

After an interruption, repeat the same `rebind` command. It either restores the old account and asks you to retry the change, or finishes starting the already-committed new account. No new pairing invitation is needed. Verify Link status and a terminal in the new account’s home before resuming work.

## Manual installation

1. Download `pi-roam-hydra-linux-x64.tar.gz` or `pi-roam-hydra-linux-arm64.tar.gz` and `SHA256SUMS` from the exact [release](https://github.com/rcarmo/pi-roam-plugins/releases) configured by your Pi operator. For a build mirror, get the expected archive hash from the operator over a trusted channel. On the remote host, put the downloads in a new private root-owned directory. Verify the selected archive before extraction. For example, from that directory for x64:

   ```sh
   archive=pi-roam-hydra-linux-x64.tar.gz
   awk -v file="$archive" '$2 == file' SHA256SUMS | sha256sum -c - &&
     tar --no-same-owner --no-same-permissions -xzf "$archive"
   ```

2. In the Hydra machine’s settings, select **Manual installation** under **Installation method**. Set the account and connection options. As a Pi owner with edit access, choose **Create pairing record**, then **Copy pairing record**. The record is single-use, expires after ten minutes and replaces any unused installation command or record.
3. In a private root terminal, run the invocation shown in the settings from the extracted bundle: `sh ./install.sh` for the default or `sh ./install.sh --user USER` with the selected account. Wait for `Enter pairing record:`. The installer turns terminal echo off and reads the record from stdin. Paste at that prompt and press Enter. If preflight fails, or if you do not see the prompt, do not paste. Use automatic installation for an older archive without the interactive prompt.

Keep the record out of terminal input logs, command arguments, chat and agent tools. An agent can help prepare and check the archive but the owner supplies the record directly. Remove the extracted temporary directory when finished and check **Link status** back in Pi.

## Retry enrolment

If the installer says pairing was not confirmed, inspect `journalctl -u pi-hydra@LABEL.service` (or `pi-hydra.service` for a legacy namespace) and check the route. An activated service stays installed and retries. Use a fresh pairing invitation from Pi Roam for the same parent and slot if the invitation has expired or been replaced, or after the owner revokes the pairing. A new invitation restarts the link and requires a new acknowledgement. Rerunning an acknowledged command does not test the current link. The installer refuses a label already paired to a different parent or slot and will not replace a retained key it finds missing or inconsistent after enrolment.

## Change the route

Choose the new route when generating a fresh invitation for the same parent and machine. To change the route of a paired host, first revoke its pairing in Pi. If the command uses a new release, upgrade from the verified bundle before running the command. The installer keeps the remote identity and work. Pi's pin and the parent's acknowledgement decide whether pairing succeeds; the local receipt only recognises a command used before.

If local service activation fails, the installer tries to restore the previous route, receipt and any pending invitation. After an interruption, the next invocation with a verified installer tries the same recovery before proceeding. A restored invitation can have expired or been replaced at the parent. If the units start but the new link cannot reach the parent, the installer leaves the new route installed and the link retries. Check **Link status**. To return to the former route after activation, use another fresh invitation. The binary `rollback` command does not change the route.

## Upgrade, roll back or uninstall

Get the intended archive from the official release or a mirror you trust. Check it against the expected SHA-256 digest before running its installer. A checksum downloaded from the same source checks the file’s integrity; it does not independently authenticate the publisher. Extract the archive in a trusted root-owned directory with `tar --no-same-owner --no-same-permissions -xzf`. From that directory, run one of these commands as root; none takes an invitation:

```sh
sh install.sh upgrade
sh install.sh rollback
sh install.sh uninstall
sh install.sh unpair --name LABEL
```

- `upgrade` replaces the selected release and retains the former release. It is machine-wide: every namespace's link restarts on the new client. It refuses an archive older than the installed release. Use `rollback` to swap the current and retained releases deliberately. Pairing an already-active namespace never replaces an installed release; pairing a new namespace from a newer bundle may upgrade the shared client, with a warning. Upgrade and rollback preserve the boot enablement and running state of the link and socket. The link reconnects, and in-flight channels may fail. Neither command stops accepted pi-env service instances.
- If activation fails, the installer tries to restore the previous release and unit state. If interrupted, the next invocation with a verified installer tries to restore that state before continuing. Activation checks local systemd state; a running service does not establish that the parent is reachable. Check the machine in Pi Roam after maintenance.
- `uninstall` removes the managed units and binaries. Close active pi-env sessions and kept terminals first. It retains the execution and link accounts, their homes, and the ownership and enrolment records under `/usr/local/lib/pi-hydra`. A later install for the same parent and slot uses the retained key. To revoke access, remove the machine pairing at the parent as a separate step.

On SELinux hosts, the installer corrects `lib_t` on the selected release’s `pi-roam-hydra` and `run-env` executables to `bin_t`. It does not change system policy, SELinux enforcement or other file types. A full SELinux relabel can restore the library label. If that happens, run `upgrade` again from the current verified bundle to repair the labels and restart the link.

The installer refuses pre-existing Hydra services or managed accounts it cannot identify as its own, including installs from the earlier preview. It does not adopt them. Back up `/var/lib/pi-hydra-link` and `/var/lib/pi-hydra` with their owners and modes, then arrange a manual migration or enrol a clean host. Do not remove the accounts or homes in response to a conflict message. Restrict access to backups of the link home: it contains the private machine key and may contain a current invitation.

## Share the download check with native provisioning

When integrating [native provisioning](https://github.com/rcarmo/pi-roam-plugins/pull/255), use `parseReleaseBase` and `verifiedBundleCommand` from `plugins/hydra/release-download.ts`. Validate the release base with the HTTPS-only default before review and include it and both checksums in the existing distribution recheck. Pass those public values as arguments to the fixed remote shell script. Set `base`, `a` and `h`, then run the shared download block with `set -e` in the private temporary directory. It leaves stdin untouched for `install.sh`. Keep the pairing record on the transport’s private stdin, outside the script, arguments and environment. The transport’s outer deadline still covers both download and installation.

## Validate installer changes

Run `node --test plugins/hydra/test/invite.test.ts plugins/hydra/test/release-download.test.ts` to check the generated download with synthetic archives and loopback HTTP and TLS fixtures. This needs the automatic download tools and OpenSSL. No test contacts GitHub or runs the real installer.

Run `python3 tools/hydra/test-install.py` from an unprivileged checkout. Its fixtures replace account and systemd commands, cover x86-64 and ARM64 preflight and exercise activation failure, interrupted upgrade, route recovery, rollback and uninstall. They do not start a system manager, contact a parent or test terminal survival on a real host.
