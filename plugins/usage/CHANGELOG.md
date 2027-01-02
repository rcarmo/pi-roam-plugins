# Changelog

## [0.1.14] - 2027-01-01

- Place Refresh usage charts before Telemetry settings. Refresh keeps keyboard focus and chart positions while the report loads.

## [0.1.13] - 2027-01-01

- Add a fleet aggregate tool for configured remote usage, without instance identifiers, routes or individual events.

## [0.1.12] - 2026-12-28

- Instances of the Usage pane now share reads for the same scope, window and ledger revision.

## [0.1.11] - 2026-12-27

- Share the Usage feed contract with Dream so it can report consolidation tokens. Existing Usage worker messages are unchanged.

## [0.1.10] - 2026-12-27

- Keep charts in place while the Usage pane refreshes. The refresh indicator stays in the toolbar once a report is visible.

## [0.1.9] - 2026-12-26

- Add an agent guide for `rcarmo.usage:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.8] - 2026-12-26

- Use the same loading indicator as Pi Roam’s chat and sidebar.

## [0.1.7] - 2026-12-26

- Show a spinner during report loads and refreshes without hiding the previous charts.
- Reuse recent reports when switching scope or time window. Hover changes no longer rebuild the chart.
- Hover over a bar segment to highlight its model in the legend.
- Send only the aggregate from one Usage card, or send the whole report from the toolbar.

## [0.1.6] - 2026-12-26

- Share the displayed Usage report’s aggregate readings from a session without including re-bill events or instance names.

## [0.1.5] - 2026-12-25

- Keep aggregate charts available to signed-in readers. Require session Read access or Pi ownership for session details.
- Show session cache re-bill events only to authorised readers and the session’s worker. Owners keep local diagnostics; remote reports contribute aggregates only.

## [0.1.4] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.1.3] - 2026-12-25

- Use standard keyboard-operable selectors for the time window and instance scope. The session tab supplies the pane title.

## [0.1.2] - 2026-12-24

- Added `rcarmo__usage__pane__close` so agents can close the **Usage** pane in the current session.

## [0.1.1] - 2026-12-24

- Added `rcarmo__usage__pane__open` so agents can open the **Usage** charts side-pane beside the conversation.

## [0.1.0] - 2026-12-24

- Extracted local token/cost collection and the **Usage** charts pane (`~side/rcarmo.usage.pane`) into `rcarmo.usage` (#5) with 30-day SQLite retention and automatic migration of existing counter baselines from `telemetry/usage.sqlite`.
- Revised chart colours to group models by provider hue family and separate sibling models by stepped OKLCH luminance.
- Added consecutive assistant prompt-cache miss detection (`Cache re-billed`) and `rcarmo__usage__ledger__read` Code Mode inspection.
- Added the `UsageExporters` server registry so `This instance | All instances` and remote server details appear only when `rcarmo.telemetry` is installed.
