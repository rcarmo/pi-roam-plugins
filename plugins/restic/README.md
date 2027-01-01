# Restic

Keep encrypted backups of folders on your machines, and find or restore a file from an earlier snapshot without leaving Pi Roam. It does not configure Pi Roam’s built-in Backup service or replace its recovery workflow.

**Experimental.** Marked experimental on 2026-12-29. Backups, pruning and restores touch data you may not have elsewhere. Verify a repository with a test folder, and keep a second copy of anything you cannot lose.

![The Restic Snapshots view with comparison controls, Browse files buttons and expanded snapshot details.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/restic-snapshots.png)

## Set up a repository

Each Restic repository is a Thing connected to a local path or cloud backend on a machine you choose. Back up its paths on demand or on a schedule, and compare or browse its snapshots.

Install Restic 0.17 or later on a POSIX target machine and make it available on `PATH`. Pi Roam does not install it. Windows runs are not supported. Creating or editing a repository needs **Use** on its target machine. In workspace **Settings → Things**, add a **Restic repository**. Enter an absolute repository path on the machine or a backend address (`s3:`, `b2:`, `azure:`, `gs:`, `sftp:`, `rest:` or `rclone:`), and list the absolute paths to back up. Enter repository addresses without URL credentials, query strings or fragments.

Set **Exclude patterns** and **Backup tags** when adding a repository or in its **Settings**. Enter one value per line, up to 32 of each. Excludes support `*`, `**`, `?` and simple character classes such as `[a-z]`. Tags cannot contain commas. These settings apply to future backups only.

Enter the repository password and any needed cloud environment variables, then select **Stage credential** and create the Thing. The draft handle is single-use and expires after 15 minutes. Pi seals the credential in `pi.secrets`. When a run starts, Pi writes the password in a private temporary directory on the target machine and removes it after the run. Use a target machine you trust. Cloud credentials go in the process environment. The pane and agent tools return structured results, without raw process output.

If the repository does not exist yet, open the repository Thing’s **Settings** and choose **Initialise repository…**. Changing the repository address or target machine clears the sealed credential, cached snapshots and history. Add a new credential for the new target.

## Run and verify backups

For a first try, use a new local repository and a disposable folder. Choose **Initialise repository…** in the Thing’s **Settings**. In **Snapshots**, choose **Run backup**, then **Refresh snapshots**. Choose **Browse files** on the new snapshot to check that it contains the expected files. You need repository **Run backups** to run the backup and **Inspect snapshots** to browse the result, as well as **Use** on the target machine.

Open the Thing’s **Snapshots** pane. It shows the last 200 cached snapshots, when they were refreshed, and the most recent 20 runs. **Details** shows a snapshot’s full ID, timestamp, source host, paths and tags. Viewers can inspect the cache and history without starting a run.

**Run backup**, **Check repository** and **Refresh snapshots** require **Run backups** on the repository and **Use** on the target machine (**Work** for agents). One operation runs at a time per repository. The pane shows which operation is running and shows progress when Restic reports it. Run **Refresh snapshots** after a backup, initialisation or prune; these operations clear the cache before running, even if they fail.

## Schedule backups

In **Settings** in the repository Thing’s home workspace, enter a five-field cron expression and an IANA time zone such as `Europe/Lisbon`, then choose **Enable backup schedule**. Only a person with repository **Edit** and machine **Use** can enable it. Backups use the saved paths, exclude patterns, tags and credential configuration. The server checks that the same person still has both permissions in the original workspace before it runs a backup. Moving the repository out of that workspace, changing its settings or losing access stops scheduled backups until someone reviews and enables the schedule again.

Settings show the next firing and latest scheduled outcome. Editors can also see up to 20 scheduled attempts with the person ID that authorized each one. The Snapshots run history labels new runs as manual or scheduled. Missed backups are not replayed after downtime or restart. A firing is skipped rather than queued if another operation holds that repository or another scheduled Restic backup is in progress. For multiple repositories, choose different backup times. **Pause backup schedule** stops future firings and requests cancellation of its active run; cancellation cannot undo a backup that already finished on the machine. Scheduling does not initialise, check or restore repositories, and it does not prune unless automated rotation is enabled.

**Automated rotation after scheduled backups** is a separate opt-in in schedule Settings, off by default. Enabling it requires the editor to review the exact repository, target machine, host, backup paths, tags and retention, then approve a fixed maximum of 32 deletions per firing. The approval covers every snapshot in that exact group in the repository; it is not limited to snapshots known to this Thing. The host is never selected silently from a prior snapshot.

After a successful scheduled backup, never after a failed, missed or skipped one, Pi verifies the complete snapshot listing without display truncation or redaction. A changed host, incomplete evidence, out-of-scope dry-run result or proposed count above 32 disarms rotation without starting `forget --prune`. The intended full IDs and authorizer are durably recorded immediately before apply. A failed or interrupted apply is shown as uncertain because Restic may already have removed some snapshots; it is never replayed. Rotation needs a fresh review before it runs again. Successful scheduled backups remain successful, and backup-only schedules can continue. Manual pruning below remains independent.

## Browse files and compare snapshots

Choose **Browse files** on a snapshot to open its root, then open a folder to see its files and subfolders. To compare snapshots, set **From snapshot** and **To snapshot**, then choose **Compare snapshots**. The comparison lists additions, removals and changes in that direction.

Both actions need **Inspect snapshots** on the repository and **Use** on the machine. They do not change snapshots or save file listings in run history. The view shows up to 200 rows per folder or comparison and marks results as partial if limits or redaction hide rows. Browse a subfolder to narrow a listing.

Agents with the separate **Snapshot inspector** role and machine **Work** can browse or compare saved snapshots in Code Mode. The tools return bounded path metadata and cannot restore or delete anything.

## Prune and restore

Prune and restore are for people with **Prune and restore** permission. They apply only to the reviewed repository configuration; if another person changes its settings, review again.

- In the Thing’s **Settings**, choose **Review pruning…**. This runs a dry run for the whole repository, not just the configured backup paths. Review the saved retention counts and exact snapshot IDs, then type `prune`. The five-minute review is single-use and only the person who requested it can apply it. Restic removes only those IDs. Saving retention settings alone does not remove snapshots.
- To restore everything, choose **Restore snapshot…** on the snapshot row. To restore part of a snapshot, choose **Browse files**, select up to 32 files or folders from the current folder and choose **Review selected paths…**. A selected folder includes its contents. Links, special files and paths containing glob characters or backslashes cannot be selected directly, and the five-minute review is single-use.
- To confirm either restore, enter an absolute path for a new private folder under an existing, canonical parent on the target machine and type the displayed short snapshot ID. Existing folders, aliases and protected paths are refused. Check the restored files before moving them into place.

A local repository path must be canonical, not a symbolic alias. Backup sources cannot overlap that repository or contain the temporary password directory. Choose narrower source folders if either overlaps.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.restic
```
