# Run Hydra on a Mac

Use this guide to add remote Linux hosts to Pi Roam on a Mac when Pi Roam cannot reach them over SSH. You do not need a separate Linux server.

## When to use it

Some remote hosts accept connections only through a VPN and manual steps, such as an extra sign-in or a jump host. Pi Roam cannot use them as an **SSH host**, because that machine type must connect and reconnect without you.

With Hydra, the remote host starts the connection. It connects to the parent, a small program that runs beside Pi Roam on the Mac. Both sides can be behind NAT, and neither side needs an open port.

If `ssh your-host` works from the Mac without manual steps, use **SSH host** instead. It needs nothing on the remote host.

**First, check that your network’s rules allow this.** The link stays up when you disconnect the VPN. People with access to the machine in Pi Roam can then use the host without the VPN’s sign-in steps. With the `public` route, traffic can pass through public relays. The traffic is encrypted end to end, but relay operators can see endpoint IDs, IP addresses, timing and traffic volume. To use your own relay, see [route selection](README.md#choose-how-the-machine-finds-the-parent).

## What you need

- **Mac:** Pi Roam, stable [Rust](https://rustup.rs) and the Xcode command line tools (`xcode-select --install`). Hydra was tested only on an Apple silicon Mac with macOS 26.7. An older macOS may have a `lockf` command that Hydra cannot use.
- **Remote host:** x86-64 or ARM64 Linux with glibc 2.34 or later, systemd 250 or later, root access for the installation, and outbound DNS and HTTPS. See the [full requirements](installation.md#host-requirements).

## 1. Build the parent

No release contains a macOS parent, so build it from source:

```sh
git clone https://github.com/rcarmo/pi-roam-plugins
cd pi-roam-plugins
cargo build --release --locked --manifest-path tools/hydra/Cargo.toml
```

## 2. Prepare the parent

These commands do the same setup as [on Linux](README.md#set-up-the-parent-once), but they copy the program that you built. Remote hosts still install the official Linux archives, so `distribution` records the checksums of those archives. Run the commands from the repository root:

```sh
(
set -eu
umask 077
route=public
version=$(plutil -extract version raw plugins/hydra/plugin.json)
base=https://github.com/rcarmo/pi-roam-plugins/releases/download/pi-roam-hydra-v$version
: "${PI_HYDRA_DIR:=$HOME/Library/Application Support/Pi/pis/default/hydra}"
sums=$(curl -fsSL "$base/SHA256SUMS")
mkdir -p "$PI_HYDRA_DIR"
install -m 700 tools/hydra/target/release/pi-roam-hydra "$PI_HYDRA_DIR/pi-roam-hydra"
printf '%s %s %s %s\n' "$route" "$base" "$(echo "$sums" | awk '$2 == "pi-roam-hydra-linux-x64.tar.gz" {print $1}')" "$(echo "$sums" | awk '$2 == "pi-roam-hydra-linux-arm64.tar.gz" {print $1}')" > "$PI_HYDRA_DIR/distribution"
cd "$PI_HYDRA_DIR"
shasum -a 256 pi-roam-hydra | cut -d' ' -f1 > supervise.sha256
)
```

If `PI_HYDRA_DIR` is not set, the commands use the `hydra` subdirectory of the default Pi’s data directory. For another Pi, set `PI_HYDRA_DIR` to that Pi’s `hydra` subdirectory first. The parent later stores its private key in this directory. Do not share or publish the directory.

## 3. Install the plugin

Install the plugin from this repository:

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.hydra
```

You can also enter `git:github.com/rcarmo/pi-roam-plugins` in the **Plugins** view under **Add plugin**, then turn on **Hydra**. Pi Roam starts the parent, restarts it after a crash and stops it with the plugin.

## 4. Add a remote host

1. In Pi Roam, create a **Hydra machine** in the project that will use it.
2. Choose **Create installation command**, then **Copy installation command**. The command works once and expires after ten minutes.
3. Connect to the remote host the usual way, with the VPN and manual steps. Run the command in a private root shell with history off.
4. Check **Link status** in the machine’s settings. Both **Connected · Direct** and **Connected · Relay** are valid.
5. Select the machine in a session and run `id -un` in its terminal. Expect `pi-hydra`, or the account you selected.

You can now disconnect the VPN. See [Pair a machine](../../plugins/hydra/README.md#pair-a-machine) for account and access choices.

## Upgrade or change the route

Turn off the plugin before you change the parent’s files:

```sh
pi-roam plugin off rcarmo.hydra
```

In the repository, run `git pull`. Then repeat the `cargo build` command from step 1 and all of step 2. To change the route, replace `public` in step 2. Then update the plugin and turn it on:

```sh
pi-roam plugin update git:github.com/rcarmo/pi-roam-plugins
pi-roam plugin on rcarmo.hydra
```

The parent keeps its identity and its pairings. Each host keeps the route that it was paired with, so also [change the route](installation.md#change-the-route) on each host.

## Remove

On each remote host, [uninstall Hydra](installation.md#upgrade-roll-back-or-uninstall). In Pi Roam, delete the machine to revoke its access, then turn off the plugin.

## Troubleshooting

- **The machine goes offline while the Mac sleeps:** the link works only while the Mac is awake. The remote host keeps trying to reconnect.
- **The host does not pair:** run `journalctl -u pi-hydra.service` on it, then see [Retry enrolment](installation.md#retry-enrolment).
