# Changelog

## [0.4.2] - 2027-01-01

- List snapshots and preview retention in repositories with more than a few hundred snapshots. Both failed once Restic’s reply passed 256 KiB. Whole JSON responses are now bounded at 16 MiB and refused when incomplete.

## [0.4.1] - 2027-01-01

- Bind automated rotation to a person-reviewed repository, machine, host, path and tag scope, and a fixed 32-snapshot cap. Verify complete lossless snapshot evidence, journal exact intended IDs before `forget --prune`, disarm after refusals or uncertain apply and never replay interrupted deletion. Existing schedules remain backup-only until rotation is reviewed again.

## [0.4.0] - 2026-12-31

- Add opt-in automated snapshot rotation after scheduled backups. It is a separate toggle in the schedule Settings, off by default, and requires a retention policy. After a successful scheduled backup it applies the retention policy (`forget` keep counts, then `prune`) only to this repository Thing's own snapshots — same host, exactly the configured backup paths and tags — removing by exact ID after a scoped dry run and audit-logging the removed IDs and the person who opted in. Failed, missed or skipped backups never rotate, missed rotations are not replayed, and manual exact-ID pruning is unchanged.
- Add bounded browse and compare tools for agents with a separate Snapshot inspector grant and machine Work.

## [0.3.1] - 2026-12-29

- Mark the plugin experimental and say so at the top of its README. No behaviour change.

## [0.3.0] - 2026-12-29

- Add opt-in scheduled backups to the repository Thing’s Settings. Choose a cron expression and time zone, see the next firing, and pause the schedule. Runs recheck access in the repository’s home workspace and do not replay missed firings. Run history identifies manual and scheduled runs; editors can see who authorized each scheduled attempt. Pruning remains manual and requires the exact snapshot review.

## [0.2.0] - 2026-12-29

- Browse snapshot folders and compare two snapshots with bounded, redacted results and a partial-result notice.
- Review exact selected paths before restoring to a new private folder. The short-lived review is single-use and bound to the person, repository settings and snapshot.
- Set exclude patterns and tags per repository. Existing repositories keep their settings and credentials and start with empty lists. An open 0.1.0 view can still read and edit the repository without changing the new options.

## [0.1.0] - 2026-12-28

- Add the Restic repository Thing (`rcarmo.restic.repository`): repository URI, target machine, backup paths, and retention policy, with the password and cloud credentials staged by a person and sealed in pi.secrets.
- Browse snapshots and run backups and integrity checks from the repository view or the `rcarmo__restic__repository__snapshots`, `backup`, and `check` agent tools; runs execute on the target machine with the password in a private temporary directory and are recorded in a structured run history.
- Add people-only, revision-checked settings and destructive actions: show the exact IDs in a repository-wide retention dry run, apply only the reviewed IDs, and restore only to a new directory.
- Show expandable cached snapshots and progress for normal runs. This plugin handles manual file backups separately from Pi Roam’s built-in Backup service.
