# Changelog

## [1.3.3] - 2027-01-01

- Show first-load and refresh progress while retaining the Activity display hint and rate-limit guard.

## [1.3.2] - 2027-01-01

- Label the owner Preferences control **Trust this certificate** and keep the local-network guidance with the checkbox.

## [1.3.1] - 2026-12-31

- Remove the private read grant panel and its scoped private-read service, restoring the previous overview. Browsing older items and reviewed comment posting are unchanged; the agent has no private read access.

## [1.2.0] - 2026-12-31

- Review and post an individual issue or pull request comment proposed by an agent in the same session. Only an owner with session Read and Send access can post, after checking the exact text. Proposals expire after ten minutes and can be used once.

## [1.1.0] - 2026-12-30

- Browse older issues and pull requests in a tracked repository one bounded page at a time, with repository metadata, and inspect a browsed item's details or pull request diff. Browsing is explicit and owner-only: it is not polled, cached or shared with the agent.

## [1.0.0] - 2026-12-29

- Mark the self-hosted repository tracker and reviewed repository actions as the 1.0 release.

## [0.2.11] - 2026-12-28

- Hide repositories without reported activity in **Last 24 hours**. Tracking, display preferences and refresh warnings stay unchanged.
- Render Markdown in expanded issue and pull request descriptions and comments. Images appear as links.

## [0.2.10] - 2026-12-28

- Lay out issues and pull requests in GitHub Tracker's table, so titles, ages and **Send to Agent** line up with its columns at every pane width. State and comment count take a column after the title and join the number line in narrow panes. **Show details** is an arrow in its own column.
- Show **Send to Agent** on row hover or keyboard focus, as GitHub Tracker does. It stays visible on touch screens.
- Show both issue and PR totals in the toolbar, including zero, when both are displayed.
- Put recent commits and releases in compact tables like branch pushes. Commit messages stay beside their hashes, with the diff icon level with the row.
- Keep the four 30-day charts level when a count wraps, and keep their readings above the sparklines in wide panes so each chart stays at least as wide as GitHub Tracker's.

## [0.2.9] - 2026-12-28

- Let the Pi server operator trust a private CA for one HTTPS origin. Gitea can renew its certificate without interrupting tracking or requiring owners to reconnect. The tracker still verifies the hostname and certificate chain.

## [0.2.8] - 2026-12-28

- Show each branch once in a compact push table. Each push keeps its own actor, reported commit count and age.

## [0.2.7] - 2026-12-28

- Add a 30-day default-branch commit chart beside stars, issues and PRs, with its own **Commit chart** option in **Activity display**. The chart shows gaps when a refresh cannot complete the read within 10 pages.

## [0.2.6] - 2026-12-28

- Match GitHub Tracker's pane header: the toolbar shows the title, totals, refresh status, **Refresh now** and the preferences gear in the same order and type. The status reads **Refreshing…** during a check instead of a separate row.
- Lay out the 30-day charts side by side as in GitHub Tracker, and use its heading and row type sizes.
- Move the connection note and **Repository actions** (create, fork and edit, with the same review and confirmation) into Gitea Tracker preferences.

## [0.2.5] - 2026-12-27

- Keep the commit diff icon in its own column beside the hash instead of wrapping it below the commit in narrow panes.

## [0.2.4] - 2026-12-27

- Fix the tracker pane failing to build when loading the commit diff icon.

## [0.2.3] - 2026-12-27

- Keep wrapped commit messages aligned beside their hashes and use an icon for the commit diff action.

## [0.2.2] - 2026-12-27

- Highlight source syntax in read-only diffs by old and new file, with explicit change signs and plain text for unsupported languages.
- Use smaller type, aligned issue and PR numbers, and compact activity lists. Titles and changed filenames wrap in narrow panes.
- Open **Activity display** from the tracker’s preferences gear to choose stars, issues, pull requests and the default-branch commit feed. Branch pushes and shared tracking stay unchanged.

## [0.2.1] - 2026-12-27

- Show recent branch pushes from Gitea's repository activity feed, with branch and event time separate from default-branch commit time.
- Keep commit and push sections visible when the feeds are empty, stale or unavailable. Refresh pre-push caches once within the existing schedule.

## [0.2.0] - 2026-12-27

- Show issue and pull request state and comment counts, plus recent default-branch commits and published releases where Gitea supplies them.
- Read selected descriptions, comments, reviews, changed files and pull request base and head in the owner pane. Open bounded, read-only commit and pull request diffs on demand.
- Group create, fork and edit under **Repository actions**. The pane retains its review and confirmation checks. Sharing still sends only a reviewed public URL after an anonymous check.

## [0.1.0] - 2026-12-27

- Add an owner-only session pane and repository picker for a configured Gitea instance. Store its access token using Pi Secrets and offer optional certificate pinning through **Allow self-signed TLS**.
- Show recent issues and pull requests with links to Gitea. Refresh manually or on an hourly schedule and leave gaps in daily charts where no sample exists.
- Create private repositories, fork repositories and edit descriptions or websites after reviewing the target and confirming the change.
- Let agents request pane open or close without access to tracker data. Share a reviewed issue or pull request URL only after a public visibility check.
