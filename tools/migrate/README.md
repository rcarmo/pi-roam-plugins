# Pi Roam instance migration — phase 0

Manifest + snapshot/restore scripts proving state capture, per the
migration spec (§12.0): on-demand migration with downtime between hosts
(Docker, Podman, pve-microvm, APE bundle), data via local bundle now and
restic/OCI behind the same manifest semantics. Decisions in spec §11
(accepted 2026-12-30) are implemented as written: portable P4SK secrets
key transferred separately, container-stop freeze, systemd + virtio-blk
for microVM guests, self-hosted tailnet registry, one snapshot code path
for backup and migration.

## What phase 0 does

- `pi-roam-migrate.ts snapshot` — captures **state** volumes as
  `tar.zst` archives (xattrs, ACLs, sparse files, numeric owners),
  records toolchain volumes without shipping them (discarded/rebuilt on
  arch change), declares cache volumes so exclusion is explicit, and
  writes a schema-1 `manifest.json` (`manifest.schema.json`): volumes
  with checksums and uid/gid, identity block, encryption flag, fencing
  epoch, Pi Roam version + state-schema range, public-URL inventory
  (capture only, spec §6A), and the secrets-key **fingerprint only** —
  key bytes never enter a snapshot.
- `verify` — validates the manifest and every state-volume checksum.
- `restore` — verifies manifest, checksums, state-schema ceiling and
  secrets-key fingerprint **before writing anything**; refuses newer
  schema, fingerprint mismatch, non-empty targets (without `--force`)
  and arch-incompatible native modules found by ELF scan (spec §7.2);
  `--dry-run` prints the plan and writes nothing. Source is never
  touched: rollback is restarting the source.

Transports: `local` (offline one-file bundle) is fully implemented.
`restic` and `oci` share the manifest interface and fail closed with an
explicit not-implemented refusal until their tooling lands — they never
silently fall back to an unencrypted local copy. `--age-recipient`
encrypts the bundle with age when the binary is present and refuses
otherwise, so an `encrypted: true` manifest never lies.

Quiesce assumption (spec §5.2/§11): the instance is **stopped**
(container/guest stop) before snapshot. The tool refuses without the
operator's `--quiesced` acknowledgement and never copies live databases.

## Runbook: MS-R1 → fresh host (manual, phase 0)

Current source layout: Debian 12 ARM64 container on the MS-R1, Pi Roam
1.10.0 on Node v26.15.1 (Bun is tooling only), persistent `/home/pi`,
`/opt/pi`, `/opt/bun`, linuxbrew; instance state under
`~/.local/share/pi/pis/default` (`server/store.sqlite`,
`server/search.sqlite`), P4SK vault key outside the instance dir.

1. **Pre-copy.** Prepare the target host (Docker/Podman/microVM per spec
   §4), pull the runtime image by digest, create empty volumes.
2. **Freeze.** Announce downtime; stop the Pi Roam container on the
   MS-R1. Disable source auto-restart so a reboot cannot resurrect it
   (spec §9).
3. **Snapshot** on the source, with the instance stopped:

   ```sh
   node tools/migrate/pi-roam-migrate.ts snapshot --quiesced \
     --out pi-roam-bundle-pi-roam-ms-r1-$(date -u +%Y%m%dT%H%M%SZ).tar.zst \
     --instance-id pi-roam-ms-r1 --epoch <next-epoch> \
     --origin https://<canonical-origin> --turnstile-rp-id <rp-id> \
     --secrets-key ~/.local/share/pi/pis/.default.secrets-key-*/key \
     --volume home:state:/home/pi \
     --volume opt-pi:state:/opt/pi \
     --volume bun:toolchain:/opt/bun \
     --volume linuxbrew:toolchain:/home/linuxbrew/.linuxbrew
   ```

   Add `--age-recipient <operator-key>` for anything leaving the
   tailnet; snapshots are full-compromise material (spec §9).
4. **Transfer** the bundle plus, **separately and encrypted**, the P4SK
   vault key file. The key is never inside the bundle; the manifest
   carries only its fingerprint.
5. **Verify + dry-run** on the target:
   `verify --bundle …`, then
   `restore --bundle … --target-root / --secrets-key <key> --dry-run`.
6. **Restore** (drop `--dry-run`). Toolchain volumes are skipped and
   rebuilt from the image; arch-incompatible native modules in state
   refuse the restore with a list — rebuild those packages, do not
   boot past them.
7. **Identity checklist** (spec §6): origin/rpId unchanged or passkey
   re-enrolment planned with TOTP verified first; secrets vault unlocks
   with the transferred key; machine enrolments (SSH/Radius/Hydra)
   present, peer-side pins updated; Tailscale joins as a **new node**,
   name transferred only at cutover; TLS certificate migrated or
   re-issued after DNS moves.
8. **Start + verify.** Healthcheck, sign-in, one agent run, plugins
   load, machine connectivity. Only then mark the target authoritative
   and move DNS/Tailscale name.
9. **Retire source.** Keep it stopped, not deleted, until confirmed.
   Rollback at any point before step 8 completes: restart the source,
   discard the target.

## Tests

```sh
node --test tools/migrate/tests/migrate.test.ts
```

Synthetic instance only (tmp dirs): round-trip with sqlite stores,
symlinks and permissions; toolchain/cache exclusion; key bytes absent
from the bundle; live-instance, corrupted-checksum, fingerprint,
newer-schema and non-empty-target refusals; dry-run writes nothing;
restic/OCI interface fails closed.
