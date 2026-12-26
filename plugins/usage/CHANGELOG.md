# Changelog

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
