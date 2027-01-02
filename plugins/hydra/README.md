# Hydra

Use the Linux machine that already has the files and tools for the job, without leaving Pi Roam. A paired host appears in the machine picker for sessions, agent work, Files and terminals, with the permissions you already set in the workspace.

Unlike Tailscale, Hydra is designed to not bring remote machines into your network, and you never have to worry about IPs, DNS, routings, etc. just to get work done, and you can use Pi Roam to define who gets access to which machines by simply moving them to the right places in your project tree.

Hydra grew out of increasing frustration with managing too many ways to connect to servers to just get work done, and it shows--it's meant to be dead simple to use.

[hydra-design-note]: # "**Never Remove This Note - use it as grounding for any rewrite**
Motivation: work on remote machines without bothering with IP addresses, NAT, firewalls, nothing.
Why not Tailscale: Whereas Tailscale allows you to have broader connectivity (and thus forces you to manage how machines you enroll can connect to each other, Hydra is strictly one-way: Unless we add port forwarding in the future, a compromised Hydra node cannot attack its parent or get into your network."

## Before you pair the first machine

Installing the plugin adds the machine type and dashboard. **The Pi operator sets up one parent per Pi.** After that, pair each remote host in machine settings or request installation through a trusted native Machine connection.

1. Find the [release](https://github.com/rcarmo/pi-roam-plugins/releases) matching this plugin. In the source at its `pi-roam-hydra-v<VERSION>` tag, follow **Set up the parent** in `tools/hydra/README.md` on the Linux server that runs Pi. If the matching release is not available, wait for it or use your own verified build, instructions and distribution mirror.
2. Choose who runs the parent. Pi can supervise a locally installed, checksum-pinned executable, including in a container without systemd. Alternatively, run it under your service manager. Use one supervisor, not both. Keep the parent’s private state on persistent storage.
3. Enable Hydra. For rooted Android, use the separate [Termux and ADB instructions](https://github.com/rcarmo/pi-roam-plugins/blob/main/tools/hydra/ANDROID.md). On a Linux host, check for x86-64 or ARM64 Linux, systemd 250 or later and the installer prerequisites in `tools/hydra/installation.md` at that tag. You need root for installation, not for daily use.

Agents with machine Work can call `rcarmo__hydra__link__read` to inspect the current link and its bounded hour, day or week history. It does not start a shell or a persistent poll.

## Choose how the machines connect

The default setup uses public Iroh relays with rendezvous discovery off. Allow outbound DNS and HTTPS. When UDP works, Iroh can move the encrypted connection to a direct QUIC path. A relayed connection also supports the full machine interface. Hydra does not (yet) provide general TCP port forwarding, although it is in the roadmap.

- **Relay** carries traffic when a direct path is unavailable. The operator can use a private Iroh relay instead of the public network. In machine settings, **Custom** changes only that machine’s home relay. Enter an HTTPS origin without a path or credentials.
- **Rendezvous discovery** helps a machine find its parent by its pinned identity. The operator can enable signed publication independently of the relay choice. This publishes the parent’s public endpoint ID and relay location, even for a private relay. A machine can opt out of lookup without disabling relay fallback, direct connections or publication for other machines.
- **Bonjour** lets a machine on the same network as its parent connect directly without a relay or public rendezvous. It is off by default: a Pi owner opts this instance in with the **Bonjour** toggle in machine settings, and the parent then advertises its endpoint ID and LAN addresses over mDNS (UDP 5353), visible to Bonjour browsers on the segment. Machines only look up, never announce, and lookup can be turned off per namespace on the machine (`sh install.sh bonjour --name LABEL off`). Allow UDP 5353 multicast at both ends; when it is blocked, relay fallback works as before. The toggle takes effect when the Hydra parent restarts.

Relay operators can observe endpoint IDs, network addresses, timing and traffic volume, but not the command stream. Existing direct IPv4 installations stay direct and still need a reachable parent UDP port.

## Pair a machine

1. As a Pi owner, create a named **Hydra machine**. A machine created in a session is only pickable in that session. To use it in new sessions, create it in their parent project. Check who gains **Use** and **Work** there before pairing.
2. Open machine Settings and choose the **Installation method**. The optional **Relay settings** disclosure shows the selected relay and whether discovery is on. Leave **Linux execution account** blank for the managed `pi-hydra` account on a fresh install or to keep a retained binding. To use an existing local non-root account, enter its name and use a matching archive with `--user` support. The installer leaves that account and its home unchanged. **Namespace label** names this instance's link on the machine (the generated command carries it as `--name`); keep the suggestion or choose a short label you will recognise in `systemctl` output.
3. For **Automatic installation**, choose **Create installation command** and **Copy installation command**. Run it in a private root shell with history, verbose input and tracing off, or use one of the remote setup methods below. The command needs `curl`, GNU `timeout` and util-linux `prlimit`. It downloads the matching archive over HTTPS, verifies it, installs Hydra and the unmodified `pi-env` daemon, and starts the services.
4. Check **Link status** in machine settings. Both **Connected · Direct** and **Connected · Relay** are valid. Select the machine and a project folder for a session, then run `id -un` in its terminal. Expect `pi-hydra` or the retained or selected account.

For **Manual installation**, verify the matching archive against its release’s `SHA256SUMS` and extract it in a private directory. In the same settings, choose **Create pairing record** and **Copy pairing record**. Run the installer invocation shown there as root in a private terminal. Paste the record and press Enter only at the installer’s `Enter pairing record:` prompt. See **Manual installation** in `tools/hydra/installation.md` at the matching release tag for the terminal steps. Either method issues a single-use invitation that expires after ten minutes. Creating another replaces it. Keep commands and records out of chat and logs.

The folder picker offers the execution account’s home. Terminals start in the selected folder and use the account’s login shell (or `/bin/sh` for managed `pi-hydra`). The separate `pi-hydra-link` account holds the remote identity. Pi Roam commands use the execution account’s permissions; give it access only to the project folders it needs. Agents also need **Work** on the machine. A reconnect does not replay an interrupted command. Check what finished before trying again.

## Provision with an agent

Ask the agent to provision the intended machine. It selects a trusted native root Machine connection or a configured delivery profile, then submits a request. In **Inbox**, the Pi owner checks the destination, runtime account and any payload retention. Hydra prepares and delivers the verified setup after approval, keeps the invitation out of chat, and reports when the guest claims the slot. Neither the owner nor the agent needs to copy the setup block.

Profiles use transport tools configured on This device. They can reach SSH with existing sudo, Proxmox QEMU or LXC, a Docker or Portainer container, and first-boot systems such as cloud-init. Hydra uses no platform plugin dependencies and never handles the platform’s credentials. Read `rcarmo.hydra:hydra-provision` for route selection and `rcarmo.hydra:hydra-handoffs` for profile setup. The owner can still use Machine Settings for offline installation or recovery.

For automatic skill discovery, copy `SKILL.md` from the verified release archive or `skills/hydra-provision/SKILL.md` from the plugin. Run this from the project root on the machine where the agent works, after checking for an existing skill:

```sh
install -Dm644 /path/to/SKILL.md .pi/skills/hydra-provision/SKILL.md
```

For all projects on that machine, use `~/.config/pi/skills/hydra-provision/SKILL.md` instead. Enabling Hydra does not write to either skill directory.

## Inspect the link

Choose **Hydra** in the session’s add menu or **Open Hydra dashboard** in the command palette. The pane lists machines you can read in this session. Make a **Hydra dashboard** Thing in a folder and open it to see readable machines that live in that folder or below it. Moving the dashboard changes its scope. This includes machines you can read in sessions below the folder. The dashboard does not grant access to any machine. The list follows name, access and placement changes. Choose **Load more machines** to browse later pages, or search by name. **Offline** means the parent has no live link. **Status unavailable** means Pi could not obtain a report. Opening the pane does not start a remote process.

![Hydra pane showing one connected machine and eight Iroh charts with example data](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/hydra-dashboard.png)

Choose **Hour**, **Day** or **Week** for one-minute, 15-minute or hourly averages. **Hour** is the default. Set **Default chart window** under **Your preferences → Hydra**. This changes your starting view, not how long Hydra stores data. **Peak** is the highest interval average. Gaps mean no samples. Hover, touch or focus a chart and use the arrow keys to inspect an interval and its last observed path.

The charts show round-trip time, streams, traffic and datagrams in each direction, packets declared lost per second and the congestion window. They measure the Iroh link, not the host’s CPU or RAM. The parent samples every 15 seconds even with the pane closed. Hydra keeps up to one hour of one-minute averages, one day of 15-minute averages and seven days of hourly averages. A fixed 36,288-byte file per machine keeps those windows across reconnects and restarts.

Use a card’s **Refresh link** button to reread that machine’s status and the selected history window. Views of the same machine and window share the read, with a one-second pause between reads. This uses the parent’s local diagnostics and starts no remote process. The **Open machine settings** button appears when you have edit access for that machine; pairing still requires a Pi owner.

Agents can open the pane with `rcarmo__hydra__pane__open({})` or request closure with `rcarmo__hydra__pane__close({})`. Each action is paced separately in the session. Neither tool returns chart data or grants access.

## Several masters, one machine

One Linux machine can be paired to several Pi Roam instances at once. Each instance gets its own namespace on the machine — its own link identity, pin and `pi-hydra@<label>` service — under a short label chosen at pairing time. Everything else is shared: one installed client, one execution account and one home, so every master sees the same files, processes and terminals. This is built for one owner working from two front-ends — the same person, the same local access, the same identity on the machine — not for separate tenants: there is no isolation between masters, so only enrol instances you trust with the whole machine. Upgrading the client restarts every master's link, and pairing a new master from a newer bundle may upgrade the shared client.

Machine Settings show an owner-only **Masters** section: this instance's suggested label and link status, and **Add another master** guidance. One instance cannot enrol or revoke another: create a Hydra machine in the other instance and pair it there, adding `--name <label>` to its installer invocation unless its generated command already carries a label. On the machine, `systemctl list-units 'pi-hydra@*'` lists its namespaces. A machine paired before multi-master keeps its existing layout as the `default` namespace until it is unpaired.

## Revoke or replace a machine

A Pi owner with edit access can choose **Revoke pairing** and confirm. This disconnects this instance only, invalidates its pairing and clears its link history; other masters keep working and the shared home, files and terminals are untouched. The machine and its workspace permissions remain. The machine-side namespace keeps trying to reconnect until it is removed, so machine settings keep showing the cleanup command to run as root on the machine: `sh install.sh unpair --name <label>`. To reconnect the same host, issue a fresh invitation for the same parent and machine; re-pairing into the same namespace name reuses the guest state. You can choose a different route for the fresh invitation; the installer keeps the remote identity and restores the former route if local activation fails. Check permissions again before pairing a replacement host.

Deleting the machine in Pi also revokes access. Neither operation uninstalls services or erases remote files. For upgrade, rollback or removal of every master, see `tools/hydra/installation.md` at the matching release tag; plain `uninstall` refuses while several namespaces exist unless you confirm with `--all`. The installer will not take over accounts from an unmanaged preview.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.hydra
```
