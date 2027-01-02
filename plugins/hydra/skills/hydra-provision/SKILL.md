---
name: hydra-provision
description: Pair, verify, upgrade or recover a Pi Roam Hydra Linux machine. Use for Inbox-approved installation, cloud-init, trusted remote exec or systemd recovery.
---

# Provision a Hydra machine

Use this skill to pair, verify or recover a Linux machine without exposing its invitation. Identify the target Pi, workspace, Linux host and intended project folder. Confirm who owns the Pi and which operations the person authorised. Do not start a second parent, change network policy, publish a release or grant Work just to test a connection.

For a new Proxmox guest, read the `hydra-sandbox` skill or `rcarmo.hydra:hydra-sandbox` in Pi Docs.

## Check the two ends

1. On the Pi, check that `rcarmo.hydra` is enabled and that its matching parent is running as the same unprivileged user. The private directory is `PI_HYDRA_DIR` or `hydra` under that Pi’s data directory. It must be local, mode 0700, and shared with the parent. Check for the `connect` socket without dumping the directory or its contents.
2. If the parent is missing, follow `tools/hydra/README.md` in the matching tagged source. Verify both archives against `SHA256SUMS` from the official release before configuring the parent. Stop if no verified release is available. Do not substitute a development build. Choose either external supervision or the local `supervise.sha256` opt-in file for Pi supervision, never both. The latter requires a verified executable and an ephemeral bind address.
3. For rooted Android, use the [Termux prerequisites and ADB handoff](https://github.com/rcarmo/pi-roam-plugins/blob/main/tools/hydra/ANDROID.md) instead of the systemd checks and maintenance commands. On other authorised remote hosts, run the following read-only checks. Expect Linux `x86_64`, `aarch64` or `arm64`, systemd 250 or later and standard GNU utilities. Installation needs a private root shell. An existing `pi-hydra` or `pi-hydra-link` account is not proof of a managed installation. Never take over an unrelated or legacy account.

```sh
uname -sm
systemctl show --property=Version --value
command -v curl prlimit  # Automatic installation only.
command -v tar sha256sum timeout flock runuser getent systemctl awk groupadd useradd
```

## Choose the connection

Use Iroh public relays unless the owner specifies a private HTTPS relay. Ordinary Hydra access requires no published UDP port, SSH login, VPN or Radius account. An existing SSH login can be used for installation. Allow outbound HTTPS and DNS. Outbound UDP lets Iroh try a direct path. A relay path is a valid connection.

Bonjour advertise is a separate owner-only, per-instance opt-in in machine settings: it announces the parent endpoint ID and LAN addresses over mDNS (UDP 5353) so same-network machines can connect without a relay. Never enable it on someone else's behalf without approval; provisioning neither enables it nor needs it. Agent lookup is on by default, never announces, and root can turn it off per namespace on the machine (`sh install.sh bonjour --name LABEL off`). Relay fallback works either way.

Relay choice and rendezvous are independent. `auto` selects public relays and signed discovery; `public` skips discovery. A private HTTPS origin alone skips discovery; `auto+` before that origin enables it. Explain that publication advertises the parent endpoint ID and relay location, including a private relay’s name, to n0. Never enable publication on someone else’s behalf without approval. Turning off a machine’s lookup does not stop publication by its parent. A custom client relay does not change the parent relay. Refuse credentials, paths, query strings and fragments in origins.

## Let the owner enrol the machine

Start with `rcarmo__hydra__provision__request`. Find the intended unpaired Hydra Machine Thing in the session. If it does not exist, use the workspace’s normal request to make a Hydra Machine; do not broaden workspace access to make it visible.

Select one delivery route:

- **Native Machine**: pass its Thing ID as `transport` if it is an already trusted remote Linux Machine with root and private stdin. The agent needs **Work** on both Things. Hydra may open the existing connection to bind the review. The installer receives the record only after the bootstrap confirms root and verifies the archive.
- **Configured handoff**: call `rcarmo__hydra__provision__handoffs({})` and pass the chosen profile ID as `handoff`. A profile binds a server-side command to the intended session, destination and payload handling. The agent needs **Work** on the Hydra Thing; the profile grants no access to a general-purpose shell. Profiles cover SSH, shell, Proxmox, Portainer and first-boot tools without adding a Hydra dependency to any of them. See `rcarmo.hydra:hydra-handoffs` for setup and route recipes.

Supply `execution_user` only when the owner wants an existing local non-root account. Omit it for `pi-hydra` on a fresh install or the retained account. The selected account does not provide installer root access. Supply `namespace_label` only when the owner wants a specific namespace name for this instance on the machine; omit it for the suggested label. A machine can master several Pi instances at once, one namespace each, but all masters share one execution account and home with no isolation between them — one owner, two front-ends, same identity on the machine — so confirm the owner trusts every master with the whole machine before adding one. The owner review names the namespace label. The owner reviews the target, account and any payload retention in **Inbox**, then approves once. Hydra generates and delivers the private bootstrap; a changed transport or profile needs a new review. The invitation, credentials and installer output are never returned to the agent. Rendezvous lookup stays off.

Watch `rcarmo__hydra__provision__status({ operation })` in the same session and verify **Link status** when paired. If no suitable route is available, check existing authorised connections and prepare or request a handoff profile with the operator. Do not ask the owner to open SSH, copy an install block or paste a pairing record as the default. Device credentials belong in the transport’s private configuration. Use the private owner path below only if the owner chooses it for recovery or an offline install.

### Private owner fallback

Ask the Pi owner to create a named **Hydra machine** in the agreed workspace. A machine created in a session is only pickable there. To make it available in new sessions, create it in their parent project and check who gains Use and Work. Keep the default relay unless a custom relay is required. Leave **Rendezvous discovery** off unless the parent uses `auto` or `auto+` and the owner approves lookup. Leave **Linux execution account** blank for `pi-hydra` on a new install or the retained binding. To choose an existing local non-root account, use the matching archive with `--user` support and confirm the account has only the required access. Keep or edit the suggested **Namespace label**; the generated command carries it as `--name`, and it is the operator's handle for this instance on the machine (`systemctl status pi-hydra@<label>`).

- **Automatic installation**: the owner chooses **Create installation command** and **Copy installation command**. Run the entire block as root on the intended host through one of the approved methods below, or in a private root shell with history, verbose input and tracing disabled. The block detects the architecture, downloads over HTTPS and verifies the archive before extraction. Use manual installation if the host lacks the download tools or exceeds the 128 MiB or 120-second download limit.
- **Manual installation**: you may help verify and extract the matching archive. Follow `tools/hydra/installation.md` at the matching [release](https://github.com/rcarmo/pi-roam-plugins/releases) tag. The owner uses **Create pairing record** and **Copy pairing record**. The owner starts the installer invocation shown in settings (for example `sh ./install.sh --name LABEL`, plus `--user USER` when an account was chosen) as root in a private terminal. The owner pastes the record and presses Enter only at the installer’s `Enter pairing record:` prompt, which reads stdin with echo off. If the prompt does not appear, do not paste.

## Deliver through the selected channel

The same channel rules apply to a handoff profile and to the private owner fallback. Create the Hydra Machine Thing before generating the command: it provides the pairing slot. Confirm the exact target and the owner’s approval for the connection and the session or user-data store that will carry the full block. Keep its original line breaks. The block supplies the pairing record to the installer itself. Do not ask the owner to send it in chat or echo it in results. If the owner has not approved the channel or how it handles payloads, stop before dispatch.

An unused invitation expires ten minutes after generation. Generate it only when the target is about to boot or ready to execute. Creating another in settings replaces the earlier private invitation. An Inbox-approved install cannot replace a live private invitation. If Pi stops during installation, that attempt can hold the slot until its invitation expires. On timeout, check **Link status** and the guest before trying again. A successful connection pairs the existing Thing; no separate registration is needed.

### ADB to rooted Android

Use the [fixed ADB handoff](https://github.com/rcarmo/pi-roam-plugins/blob/main/tools/hydra/ANDROID.md) for the authorised serial. Specify the Termux account name for review or omit `execution_user` to use the app UID. The link identity and all work share that account. The profile selects `install-android.sh`; do not run the Linux installer on Android. The handoff forwards the namespace label like the execution account, but Android keeps a single link namespace, so a second master cannot be added there.

### Cloud-init on Proxmox or a cloud provider

Use a Linux image with cloud-init and systemd. In Proxmox, attach custom cloud-init user data to this VM before first boot. Put the generated block in `runcmd` so it runs as root at cloud-init’s final stage. Replace the comment below with the complete block, keeping it indented under `- |`.

```yaml
#cloud-config
runcmd:
  - - /bin/sh
    - -c
    - |
      # Replace this comment with the generated Hydra installation command.
```

The same approach works on cloud-init-compatible images on AWS, Azure, Google Cloud (GCP), Oracle Cloud Infrastructure (OCI) and other providers. Use the provider’s per-instance user-data mechanism for that image.

Generate the command just before first boot, allowing time for startup, networking and the download. User data can remain in the provider, on the guest or in backups. Keep the command in per-instance user data and leave it out of reusable snippets and templates. Do not put an already paired Hydra identity in a template.

### Proxmox QEMU guest-agent exec

Confirm the cluster, node and VM ID. The guest must already have the QEMU guest agent running. Use a profile that forwards private stdin through `qm guest exec` or an authorised server-side guest-agent client. The equivalent Proxmox `vm.agent.exec` workflow uses `input_data`, `/bin/sh`, `command_args: ["-s"]` and `shell_family: "direct"`; never pass the invitation as a model-facing tool argument. Preserve the transport’s execution policy. Check the returned guest exit status and Hydra Link status.

### Proxmox LXC exec

Confirm the node, container ID and the systemd instance inside the target container. Use an already authorised node shell or container exec primitive. For a Proxmox node shell that forwards stdin, `pct exec CTID -- /bin/sh -s` runs a supplied script inside the container. Check stdin with harmless input before issuing the invitation. The catalogue’s `vm.agent.exec` only applies to QEMU. Do not run Hydra’s install block on the Proxmox node itself when enrolling a container.

### Portainer Docker exec

Confirm the Portainer endpoint, Docker environment ID and full container ID. Use an authorised private Portainer exec profile. Preserve the connection’s execution policy. Only use this for a container that already runs systemd, can execute as root and keeps its installed units, binaries and Hydra identity across restarts. The Portainer catalogue tool does not attach stdin. Do not pass an invitation through its model-facing `container.exec` arguments. If the owner approves carrying the full block as an exec argument, use `/bin/sh` with `command_args: ["-c", block]` and `shell_family: "direct"`, where `block` is the generated command. The per-argument limit is 2,048 characters; switch methods if the block does not fit. Docker may retain the exec arguments. This installs inside the container; use a different approved channel to enrol the Docker host.

### SSH to a Linux machine

Select a native SSH Machine with root or a handoff profile for the existing verified SSH login. A profile can authenticate to existing sudo before forwarding the block; see `rcarmo.hydra:hydra-handoffs`. Do not enable a new root login, add a sudo rule, or request a password in chat. For the private fallback, verify the host key and confirm existing root access. An owner can keep the generated block in a temporary private file (mode 0600) and send it as stdin: `ssh -T ROOT_LOGIN@HOST 'sh -s' < hydra-install.sh`. Remove the file after the attempt and check **Link status**. If the owner logs in as a non-root user with existing sudo access, they can open a private root shell on the verified host, disable history, verbose input and tracing, then run the block there. Authenticate to sudo separately before supplying any installer input. Do not enable a new root login or add a sudo rule for Hydra. If the connection is already a native Pi Roam SSH Machine with root access, the Inbox-approved provisioning tool can do the handoff without exposing the block to the agent; the tool does not handle sudo.

## Verify and recover

- Ask the owner to open **Hydra** in the session menu. If available, `rcarmo__hydra__pane__open({})` opens it without starting a shell. Confirm the intended machine is connected. Graphs show Iroh transport measurements, not command success.
- If authorised on the remote host, run `systemctl is-active 'pi-hydra@<label>.service'` for this instance's namespace, or `systemctl list-units 'pi-hydra@*'` to list every master namespace on the machine. A pre-multi-master install keeps the legacy `pi-hydra.service` and `pi-hydra-env.socket` unit names as the `default` namespace. In a Pi Roam session explicitly placed on that machine with Work access, run `id -un` and `pwd`. Expect `pi-hydra` or the selected or retained account, and the agreed folder. Never use root for project work. Report the machine name, path type, checks and any remaining permission issue, not credentials or raw logs.
- For a failed first connection, check the system clock, outbound access, relay TLS and the parent service. Check the service journal locally and report only a redacted diagnosis. Retry a fresh invitation only for the same unpaired machine and parent. A fresh command can change its route without replacing the host key. If the units start but the new route fails, use another fresh command to return to the former route; binary rollback does not change it. Never delete or replace a key to fix an identity mismatch. After a disconnect, inspect the outcome before repeating any command.
- With explicit maintenance approval, use a verified extracted bundle on the remote host. Run `sh install.sh upgrade` or `sh install.sh rollback` as appropriate; both are machine-wide and restart every master's link. Drain work and kept terminals first. To remove one master, run `sh install.sh unpair --name <label>` as root; it deletes that namespace's identity and leaves the shared home and other masters untouched (`--keep-state` retains the identity for a later re-pair). Plain `sh install.sh uninstall` removes everything and refuses while several namespaces exist unless confirmed with `--all`; it retains accounts and files. In machine settings, **Revoke pairing** disconnects this instance only and removes its link history but keeps its permissions; the orphaned namespace keeps redialling until `unpair` runs on the machine, and settings keep showing that cleanup command. Deleting the machine also revokes access. Confirm the intended action and its scope before either operation.

If a damaged local pin makes the link unavailable, the owner can still use **Revoke pairing** in machine settings. Reopen settings and confirm again if the pin changed while the confirmation was open. Revocation does not read the damaged entry or follow links. If a pairing filename was occupied by a directory, Pi moves it out of use inside the private slot without clearing its contents. Do not copy or print local state to diagnose this.
