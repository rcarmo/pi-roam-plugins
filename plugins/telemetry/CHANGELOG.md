# Changelog

## [0.2.1] - 2026-12-23

- Added **Enable telemetry pane** (default on) under **Your preferences -> Telemetry** to hide or show the Telemetry split pane in the session `+` menu and command palette without disabling Carbon export.

## [0.2.0] - 2026-12-23

- Added a **Telemetry** session split pane (`SessionParts`) with theme-adaptive 7-day token and prompt-cache reuse charts queried from VictoriaMetrics (`/api/v1/export`) or Graphite Web (`/render?format=json`), deriving series palettes from active `--semantic-color-*` theme tokens with perceptual OKLCH colour extrapolation.
- Added a **Query HTTP port** setting (default `8086`) and a **This instance** / **All instances** scope switcher in the pane with shared-scale per-instance small-multiple panels and `?` gap markers on unobserved days.
- Switched `TokenTelemetryStore` (`usage.sqlite`) to WAL mode with a unified 7-day retention window, covering indexes, and `auto_vacuum = INCREMENTAL` page reclamation.

## [0.1.0] - 2026-12-23

- Initial release of `rcarmo.telemetry`: owner-configured Graphite Carbon TCP exporter for session, subagent, compaction, and model-tool token, cache, and API-equivalent cost metrics with a local SQLite retry spool.
