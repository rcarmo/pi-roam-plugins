# pi-roam-hydra

The parent accepts outbound Iroh connections from machines. Run one parent beside Pi Roam, as the same unprivileged user. Use a separate private state directory for each Pi. With a relay, both sides can sit behind NAT. Neither needs a published port, SSH, a VPN or Radius.

## What you install

- On the Pi server, install the plugin and one matching parent. Either Pi or an external service manager can supervise the parent. Pi does not download the executable for you.
- On each systemd host, run the private command from machine settings as root. The command installs the Hydra link and upstream `pi-env` under separate unprivileged accounts. For rooted Android, use the separate [Termux installer and ADB handoff](ANDROID.md).
- In Pi Roam, use the native machine, project and terminal controls. The Hydra pane reports link health without starting a shell. Agents can read the provisioning skill through `rcarmo.hydra:hydra-provision` in Pi Docs.

## Choose how the machine finds the parent

The first field of `distribution` selects the route. Hydra copies it into the one-use command. Restart the parent after changing it. The installer stores the route with the pinned parent key. Plan for existing hosts before changing the parent route. Revoke and issue a new invitation per host to switch routes without changing its identity. See [change the route](installation.md#change-the-route).

- `public`: use n0’s built-in Iroh relay map without publishing or looking up rendezvous records. This is the setup example’s default. The agent tries the parent’s pinned identity through the built-in relays.
- `https://relay.example.org`: replace this with the HTTPS origin of a compatible Iroh relay both sides can reach. An optional port is fine. Use a valid TLS certificate. A reverse proxy must support the Iroh relay protocol and long-lived WebSocket connections. There is no public discovery or second relay if this one fails.
- `auto`: explicitly use n0’s public Iroh relay network and discovery. Iroh selects a home relay. The parent publishes a signed record with its public endpoint ID and relay location, not its direct addresses. Agents look up the pinned ID via DNS and pkarr without publishing their own discovery records. Do not select this mode if public discovery is unacceptable.
- `auto+https://relay.example.org`: use your relay with the same signed public rendezvous as `auto`. This publishes your private relay’s location. Do not select it for a confidential relay.
- `192.0.2.10:42860`: replace this example with a reachable IPv4 address and UDP port. Only this legacy, direct-only mode needs a reachable parent port. Bind the parent to `0.0.0.0:42860` instead of `0.0.0.0:0`. No route is automatically upgraded to public infrastructure.

The parent decides whether to publish a rendezvous record. Machine settings can disable lookup independently or select a different client home relay. The installer stores that override as a comma and an HTTPS origin after the parent route. Never put a client override in `distribution`. Changing a machine’s lookup setting does not stop parent publication. Relay operators can observe endpoint IDs, client addresses, timing and traffic volume even without discovery.

### Bonjour (mDNS) on the local network

Bonjour is a LAN bootstrap beside the route, not a route of its own. It is off unless the parent opts in: append `bonjour` as a fifth field of `distribution` (`route base x64 arm64 bonjour`), or use the owner-only **Bonjour** toggle in machine settings, which writes that field for this instance. Restart the parent after changing it. The parent then advertises its endpoint ID and direct LAN addresses as a standard DNS-SD service (`_irohv1._udp`), visible to Bonjour browsers, Finder and `dns-sd -B` on the segment. That presence disclosure is why advertise is opt-in per instance and defaults off.

The agent only ever looks up; it never announces itself. Lookup is on by default and can be turned off per namespace on the machine with `sh install.sh bonjour --name LABEL off` (see [installation](installation.md#pair-one-machine-to-several-masters)); each master's setting is independent. Lookup queries are themselves a presence signal on every network the machine joins, which is what the opt-out is for. Allow UDP 5353 multicast at both ends — that firewall step is the operator's, at the parent and on the machine. If mDNS finds nothing, is blocked, or cannot start, the link falls back to the configured relay or direct route exactly as before; a blocked 5353 degrades to today's behaviour, never to a broken link. Spoofed advertisements are denial-of-service at worst: the pinned endpoint key still decides who the agent talks to. A parent or agent running `relay-only` neither advertises nor looks up. Advertisement and lookup use IPv4 mDNS.

With any relay option Iroh can bootstrap over HTTPS, try IPv4 and IPv6 direct paths, punch through NAT and move the same encrypted QUIC connection between paths. The endpoint key, not the route, authenticates the parent. Allow outbound HTTPS and DNS. Allow outbound UDP where possible for faster direct paths. Use `relay-only` instead of the bind address to disable the parent’s IP transports explicitly. The relay cannot read the pairing ticket or the command stream.

## Set up the parent once

For a first installation, use the [GitHub release](https://github.com/rcarmo/pi-roam-plugins/releases) matching the plugin version. Release tags use `pi-roam-hydra-v` followed by the plugin version. If the release is unavailable, wait for it or use a verified build and distribution mirror you operate. The release workflow builds both Linux archives on native runners. Each includes the link executable and that architecture’s unmodified `pi-env` from the repository lockfile. The two archives share one `SHA256SUMS` file. No archive contains an identity or an invitation.

Do not overwrite a running installation. Download both archives, both `.spdx.json` files and `SHA256SUMS` from the official release. Run the following in that directory on a Linux parent with GNU coreutils and util-linux (`/usr/bin/flock`). Set `route` to override the `public` default. Persist the directory if Pi runs in a container. Give Pi and the parent the same local directory inode, owned by the unprivileged Pi account, mode 0700, with Linux file locking. Do not mount it into remote machines.

Set `PI_HYDRA_DIR` in the Pi server’s service environment and in the shell below. If you cannot change the service environment, use the `hydra` subdirectory of this Pi’s data directory as the shell variable. That is where the plugin looks when the variable is absent. Run as the Pi service user.

```sh
set -eu
umask 077
: "${route:=public}" "${tag:?Set the verified release tag}"
: "${PI_HYDRA_DIR:?Set the absolute path for this Pi}"
mkdir -m 700 "$PI_HYDRA_DIR"
base=https://github.com/rcarmo/pi-roam-plugins/releases/download/$tag
case $(uname -m) in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; *) exit 1;; esac
sha256sum --strict -c SHA256SUMS
archive=pi-roam-hydra-linux-$arch.tar.gz
tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$PI_HYDRA_DIR" pi-roam-hydra
printf '%s %s %s %s\n' "$route" "$base" "$(awk '$2 == "pi-roam-hydra-linux-x64.tar.gz" {print $1}' SHA256SUMS)" "$(awk '$2 == "pi-roam-hydra-linux-arm64.tar.gz" {print $1}' SHA256SUMS)" > "$PI_HYDRA_DIR/distribution"
```

If you mirror the release, use its HTTPS base URL in `distribution` with the same filenames and checksums. Leave credentials, queries and fragments out of the base URL. GitHub’s HTTPS redirects to release assets work without changing the configured base. Pick one of the following ways to run the parent.

### Let Pi supervise the parent

On Linux with `/proc` available, create the opt-in checksum file **after** verifying and extracting the release. Then enable Hydra. If it was already enabled, disable and re-enable it during a maintenance window.

```sh
cd "$PI_HYDRA_DIR"
sha256sum pi-roam-hydra | cut -d' ' -f1 > supervise.sha256
```

Pi checks the locally installed binary against this checksum before each start. The checksum pins the file, not its publisher. It cannot replace release verification. Pi binds an ephemeral UDP port, retries a failed process with backoff and stops its child on unload. If Pi dies, the child exits. This mode is for relay routes. Use external supervision if you need a fixed bind address or `relay-only`.

### Use your own service manager

Leave `supervise.sha256` absent. Run this command as the Pi service user with a restart policy:

```sh
"$PI_HYDRA_DIR/pi-roam-hydra" parent "$PI_HYDRA_DIR" 0.0.0.0:0
```

### Check and maintain the installation

Check for the private `connect` socket (mode 0700) and `public` file. [Pair a machine](../../plugins/hydra/README.md) and check **Link status**. For remote prerequisites, retries, updates and removal, see [remote installation and maintenance](installation.md).

Before upgrading, drain active sessions and stop the supervisor. Back up the private directory with permissions intact. Replace the executable and release URL and checksums together. For managed supervision, refresh `supervise.sha256` from the verified replacement before enabling the plugin. To roll back, restore the previous executable and distribution settings together, not a stale set of pairings. Never run two copies with the same parent identity. If the parent key is compromised, stop it, retire the identity and re-enrol hosts against a new trusted parent. Do not restore revoked grants or old invitations from a backup.

## Access and failure behaviour

- The command includes a parent public key, a slot derived from the Pi machine ID, and a ten-minute invitation. Do not log it or save it in shell history. Only the archive name goes to the download server. The remote generates its own key and pins the parent. The first valid claim pins the machine key. A restart uses that key, never a new invitation.
- Treat the state directory and the local Pi service account as trusted. The Unix socket is not a security boundary between programs running as this account. Keep agents that are not trusted on separate hosts. The plugin checks Work for each worker connection and closes its channels on loss of Work or owner revocation.
- Each stream starts a separate `pi-env serve` via a private systemd socket. A lost stream fails outstanding work. Reconnecting does not repeat it. Check `journalctl -u pi-hydra` for connection problems. A machine can pair to several masters, one namespace per master, all sharing one execution account and home with no isolation between masters; see [pair one machine to several masters](installation.md#pair-one-machine-to-several-masters).

### Admission under load

The parent handles up to 32 simultaneous QUIC handshakes. After Iroh authenticates the connection, 16 slots are available to pinned identities and 16 to other identities, with one pending admission per key. A cached pin only selects a queue; the parent still checks the current slot on disk. A saturated handshake stage can delay any connection because the parent does not yet know the peer's identity. First-time pairing also shares the newcomer slots, even with a valid invitation.

Newcomers have up to three seconds after the handshake to send the pairing frame. Admission and acknowledgement must fit within ten seconds of accepting the handshake, with up to one second for the final state check, claim and acknowledgement. These limits release stalled slots without changing the 0.3.0 wire format. A cancelled request cannot claim later from the queue. An already-issued disk commit can finish; if the acknowledgement is lost, the same key can reconnect.

The parent checks up to 128 active pins every 250 milliseconds when the state filesystem is responsive. This check uses a separate worker and does not wait for admission, diagnostic jobs or the writer lock.

## Check the selected path

The private parent socket accepts `?` followed by the 32 hexadecimal characters of a slot name. It returns `direct`, `relay`, `connecting` or `offline`, then closes. The query checks the live pin but neither starts `pi-env` nor returns peer IDs, URLs or addresses. It reports the selected Iroh path, not whether a command will succeed. With `socat` installed, run this as the parent user:

```sh
: "${slot:?Set the machine slot name}"
printf '?%s' "$slot" | socat -t 2 - "UNIX-CONNECT:$PI_HYDRA_DIR/connect"
```

## Diagnose enrolment

On the guest, inspect the latest enrolment lines from `journalctl -u pi-hydra@LABEL.service` (or `pi-hydra.service` for a legacy namespace). They identify the stage that failed or timed out: reading the local offer, connecting to the parent, sending the hello, reading the acknowledgement or persisting it locally. `stage=persist outcome=paired` means the guest received the acknowledgement and finished updating its local state. A stalled journal can drop diagnostic lines; it does not hold up the link.

The parent’s private `connect` socket accepts a single `!` as a read-only query. Run this as the parent user:

```sh
printf '!' | socat -t 2 - "UNIX-CONNECT:$PI_HYDRA_DIR/connect"
```

Compare snapshots before and after a guest attempt. Counters cover the whole parent since it started; they do not identify a guest or slot. Increases in `handshake_complete`, `hello_failed`, `claim_failed` and `ack_sent` distinguish an authenticated connection, an invalid or incomplete hello, a failed claim and an acknowledgement queued by the parent. Check the guest’s journal to confirm receipt. The query opens no remote stream and reads no pairing files.

On either end `relay=ready` means the endpoint is registered with at least one configured home relay. It does not show whether that relay can reach the peer. `pending` means no home relay was connected at the time of the snapshot; `disabled` means the route uses direct addresses only. The diagnostics emit no addresses, relay origins, peer IDs, slots or invitation contents.

## Link history

Every 15 seconds the parent samples active connections independently of the revocation check. Only the previous counters and monotonic timestamp remain in memory per link. The slot’s private `history.v1` file uses 36,288 bytes: 60 one-minute, 96 quarter-hour and 168 hourly records. Records roll over in place. Queries ignore expired records even while the machine is offline. Reconnecting starts a fresh rate baseline. An abrupt shutdown can lose recent writes. History is diagnostic data, not an audit log or an input to admission.

The private socket also accepts `H`, `T` or `W` followed by a slot for the hour, day or week. Each reply starts with the current path, then at most 168 lines of interval averages. Pi polls only while a viewer holds that window and checks the viewer’s native read access. Deleting the machine removes the slot. A new pairing cannot inherit the previous history.

## Test a native package

From the repository root with Node, Bun and stable Rust installed:

```sh
bun install --ignore-scripts --frozen-lockfile
cargo test --locked --manifest-path tools/hydra/Cargo.toml
cargo build --locked --manifest-path tools/hydra/Cargo.toml --example fixture-relay
cargo build --locked --manifest-path tools/hydra/Cargo.toml
arch=$(node -p process.arch)
tools/hydra/pack.sh /tmp/packages "$arch" tools/hydra/target/debug/pi-roam-hydra
node tools/hydra/smoke.mjs "/tmp/packages/pi-roam-hydra-linux-$arch.tar.gz"
node tools/hydra/smoke.mjs "/tmp/packages/pi-roam-hydra-linux-$arch.tar.gz" tools/hydra/target/debug/examples/fixture-relay
```

The fixture uses loopback, disposable keys and a Unix socket in place of systemd. It tests expiry, wrong tickets, replay and restart, then runs Pi Roam’s connector contract against the packaged daemon and reattaches a kept terminal on a fresh connection. The second run removes both IP transports and uses a loopback Iroh relay. The Rust suite checks signed parent publication, DNS discovery by ID when HTTP lookup fails, and a relay bootstrap followed by a direct path that survives relay shutdown. These tests use neither the production Pi nor public relays.
