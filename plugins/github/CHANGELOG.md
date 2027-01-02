# Changelog

## [1.1.1] - 2027-01-01

- Use the host loading mark for the first tracker read and show refresh progress in the existing button.

## [1.1.0] - 2027-01-01

- Choose a personal activity window from one hour to seven days. The default remains 24 hours. Changing it uses cached activity and leaves the shared schedule and 30-day charts unchanged.

## [1.0.0] - 2026-12-29

- Mark the repository activity, issue and pull request dashboard as the 1.0 release.

## [0.1.7] - 2026-12-28

- Recover from an invalid local cache and preserve the original file for inspection.
- Cancel a stopped refresh without publishing partial results. The five-second manual refresh limit also applies to failed or cancelled checks.

## [0.1.6] - 2026-12-26

- Add an agent guide for `rcarmo.github:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.5] - 2026-12-26

- Show each repository’s history charts above its issue and pull request list.

## [0.1.4] - 2026-12-26

- Send a public issue or pull request URL from the bubble at the right of its row. Hover or use the keyboard to reveal it; on touch screens it stays visible.
- Close the send preview when the item is no longer visible or eligible for sharing.

## [0.1.3] - 2026-12-26

- Refresh up to five repositories per GitHub request. Adding repositories no longer repeats the current hour’s checks.
- Share repository list requests across owners, limit repeated reloads and pause requests when GitHub reports a rate limit.
- Keep unchanged charts in place while you expand a list or choose a public reference.

## [0.1.2] - 2026-12-26

- Agents can open and close GitHub Tracker tabs in their session. The tracker data stays owner-only.
- Share a selected public issue or pull request URL from the tracker after previewing it.

## [0.1.1] - 2026-12-26

- Search repositories by owner or name. Double-click one to move it, or use **Select visible** and the arrow to move several, as in PowerToys.

## [0.1.0] - 2026-12-26

- Select GitHub repositories and set hourly checks in **Your preferences**.
- Scan the last 24 hours of changes by repository. Inspect daily values on the charts.
- Cache up to 30 days of issue and pull request history and star counts on the Pi.
