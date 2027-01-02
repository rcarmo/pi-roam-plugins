#!/bin/sh
# pack.sh OUTPUT_DIR x64|arm64 BINARY (run natively after the locked Cargo build)
set -eu
if [ "$#" -ne 3 ]; then
    echo 'Usage: pack.sh OUTPUT_DIR x64|arm64 BINARY' >&2
    exit 2
fi
case $2 in x64|arm64) ;; *) echo 'Unsupported architecture' >&2; exit 2;; esac
mkdir -p -- "$1"
out=$(realpath -- "$1")
src=$(realpath -- "$(dirname -- "$0")")
tmp=$(mktemp -d "$out/.hydra-pack.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
umask 022
mkdir "$tmp/bundle"
bun "$src/release.mjs" stage "$2" "$3" "$tmp/bundle"
archive=pi-roam-hydra-linux-$2.tar.gz
# Flat members are part of the installer and parent extraction contract.
tar --format=ustar --mtime=@0 --owner=0 --group=0 --numeric-owner -czf "$tmp/$archive" \
    -C "$tmp/bundle" pi-env pi-roam-hydra LICENSE LICENSE.pi-env SKILL.md install.sh run-env \
    install-android.sh install-android.py pi-hydra-boot.sh termux_hydra.py \
    pi-hydra.service pi-hydra@.service pi-hydra-env.socket pi-hydra-env@.service RELEASE.json THIRD_PARTY_NOTICES RUST-COPYRIGHT.html
mv -fT -- "$tmp/$archive" "$out/$archive"
