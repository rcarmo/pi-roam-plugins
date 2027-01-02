## [1.3.0] - 2027-01-02

- Bonjour (mDNS) LAN bootstrap: the parent can opt in per instance to advertise its endpoint ID and LAN addresses (owner-only toggle in machine settings, off by default, suppressed under `relay-only`), and agents look up their pinned parent by default without ever announcing, with a per-namespace opt-out (`sh install.sh bonjour --name LABEL off`). Relay fallback is unchanged when UDP 5353 is blocked.
- Pair one machine to several Pi instances at once. The generated installation command and provisioning transports carry a namespace label (`--name`), machine settings gain an owner-only **Masters** section with add-another-master guidance, and revoking shows the exact `unpair --name` cleanup command for the orphaned namespace. All masters share one execution account and home.
## [1.2.4] - 2027-01-01

- Place Refresh before machine settings and show progress on that card during the read.

## [1.2.3] - 2027-01-01

- Put installation and account first in pairing. Optional relay settings show the selected route and discovery state while collapsed.

## [1.2.2] - 2027-01-01

- Read the current Hydra transport and bounded link history from Code Mode with Work on the machine.

## [1.2.1] - 2026-12-31

- Show readable machines that live in descendant sessions on the folder dashboard. Existing machine permissions still apply.

## [1.2.0] - 2026-12-31

- Add a Hydra dashboard Thing with a live, searchable list of readable machines that live in its home folder or below it. The session pane stays scoped to its session. Session-local machines stay in their session.

## [1.1.1] - 2026-12-30

- Fix a false “Another installer is running” error that blocked installation, upgrades and removal on Android.

## [1.1.0] - 2026-12-30

- Pair a rooted Android development device through ADB. The separate Termux installer runs the link and terminals as the app user and starts them at boot without systemd.

## [1.0.0] - 2026-12-29

- Release the plugin and matching Linux x64 and arm64 packages as 1.0. The pairing protocol and upgrade procedure are unchanged.

## [0.3.5] - 2026-12-27

- Change a paired host’s existing Linux execution account with `rebind --user NAME`. Hydra keeps the pairing, both homes and the retained release for binary rollback, and refuses while Work sessions are running.

## [0.3.4] - 2026-12-27

- Fix enrolment on Fedora with SELinux enforcing. The installer corrects the library label on Hydra’s two systemd executables before starting them.

## [0.3.3] - 2026-12-27

- Diagnose enrolment with stage labels in the guest journal and aggregate counters on the private parent socket. Neither includes addresses, peer IDs, slots or invitations.

## [0.3.2] - 2026-12-27

- Install and maintain Hydra on immutable Linux hosts with the standard root-owned `/usr/local` link to `/var/usrlocal`. Other redirected or writable system paths remain refused.

## [0.3.1] - 2026-12-27

- Request installation over a trusted native Machine connection. A Pi owner approves it in Inbox; the pairing record stays on the installer’s private input.
- Bound worker channels and pairing work, reserve capacity for authenticated reconnects and check revocation independently of admission.
- Recheck pairing authority when state changes, keep invitation rotations durable and allow owners to revoke unusable pins.
- Bound automatic archive downloads and require HTTPS. Refuse accidental downgrades during an upgrade; verified rollback still works.

## [0.3.0] - 2026-12-27

- Choose an existing non-root Linux account for commands, Files and terminals, or keep the managed `pi-hydra` account.
- Use a shorter automatic setup block, or install a verified archive and paste the pairing record at the installer’s private prompt.

## [0.2.0] - 2026-12-26

- Connect without publishing a UDP port. Choose public or private relays independently of rendezvous discovery, or keep a direct IPv4 route.
- Inspect accessible machines, connection paths and persistent Hour, Day and Week charts in the Hydra session pane.
- Check the live link path and revoke pairing in machine settings without deleting the machine.
- Guide an agent through setup and recovery with the bundled hydra-provision skill.
- Close active channels when a machine loses its pairing. Reconnecting never repeats input from an earlier connection.
- Change routes with a fresh invitation for the same parent and machine. Upgrade, roll back or remove services without deleting the machine identity or remote files.
- Let Pi supervise a locally verified parent on Linux without systemd.
- Use the Pi data directory when the server has no explicit parent path.

## [0.1.1] - 2026-12-26

- Add an agent guide for `rcarmo.hydra:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.0] - 2026-12-26

- Pair Linux x64 and ARM64 machines with a single-use command in machine settings.
- Connect Pi Roam’s machine and worker interfaces to the upstream pi-env daemon over Iroh.
