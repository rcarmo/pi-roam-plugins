# Changelog

## [0.4.14] - 2027-01-01

- Place Refresh before settings and let the toolbar controls wrap at narrow pane widths.

## [0.4.13] - 2027-01-01

- Alert once when a run ends. A model error that Pi Roam retries no longer sends a failure alert. Internal run failures use fixed safe summaries, and automatic hooks remain best effort across process stops.

## [0.4.12] - 2026-12-28

- Notify panes share delivery log reads for the same scope and revision.

## [0.4.11] - 2026-12-26

- Add an agent guide for `rcarmo.notify:agent-guide` in Pi Roam’s built-in Docs.

## [0.4.10] - 2026-12-26

- Show progress while loading the Notify pane, history or settings.

## [0.4.9] - 2026-12-26

- Filter the owner’s log to **This session** to select a delivery for **Send to Agent**. The preview contains delivery metadata only, without titles, message bodies, channel settings or error details.

## [0.4.8] - 2026-12-25

- Workers now see only their own session’s deliveries. Owners retain the full log, including older entries without a session.
- Webhooks require public HTTPS destinations and do not follow redirects. Pushover and webhook requests each have a ten-second deadline.

## [0.4.7] - 2026-12-25

- Use Select All in the Notify pane to copy delivery messages and their metadata. The empty log message appears only after a successful read.

## [0.4.6] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.4.5] - 2026-12-25

- Use labelled channel, summarizer, and quiet-hours fields while preserving password masking and existing saved secrets.

## [0.4.4] - 2026-12-25

- Ask for confirmation before clearing local delivery records. Cancelling leaves the log and notification settings unchanged.

## [0.4.3] - 2026-12-25

- Switch delivery message formats with the standard keyboard-operable Markdown and Plaintext selector.

## [0.4.2] - 2026-12-25

- Share compact Markdown rendering with Dream. Delivery messages retain compact headings, image links, and copy support.

## [0.4.1] - 2026-12-24

- Added `rcarmo__notify__pane__close` so agents can close the **Notify** pane in the current session.

## [0.4.0] - 2026-12-24

- Added an optional **Notification summarizer** in **Your preferences → Notify** (`rcarmo.notify.summarizer`, defaulting to **off**) with Pi Roam's native provider/model picker (`ModelPicker`) and an editable synthesis prompt (`DEFAULT_NOTIFY_SUMMARIZER_PROMPT` + **Reset default prompt**).
- Tracked summarizer token and cost spend per provider/model in `notify_summarizer_usage` (surfaced in Preferences, `rcarmo__notify__status`, and per-delivery viewer badges) and forwarded cumulative counters into `rcarmo.usage` (`SessionUsageFeed`) so summarizer spend appears in **Usage** and **Telemetry** charts.
- Skipped LLM synthesis whenever triggers are disabled, quiet hours suppress an alert, or no outbound channel is configured so zero tokens are wasted.

## [0.3.0] - 2026-12-24

- Added compact Markdown preview with downsized headings (`h4`–`h6`) and a small **Markdown** / **Plaintext** toggle (`rcarmo.notify.log-format`) in the **Notify** viewer pane (`~side/rcarmo.notify.pane`).
- Capped local notification log retention at **30 days** (`pruneExpired` on startup, dispatch, and status reads) and added **Clear local log** in **Your preferences → Notify**.

## [0.2.0] - 2026-12-24

- Moved all channel credential forms, session trigger toggles, quiet-hour controls (`start`, `end`, `timezone`), and **Send test notification** exclusively into **Your preferences → Notify**, turning the session **Notify** side-pane (`~side/rcarmo.notify.pane`) into a pure read-only notification viewer.
- Added **Strip Markdown from notifications** (`stripMarkdown`), converting CommonMark and GFM headings, emphasis, links, lists, tables, and code fences into clean plain text while preserving `snake_case` identifiers and literal code spans.
- Registered `strip-markdown`, `triggers`, and `quiet-hours` in `pi.preferences` (`MyPreferences`) with live synchronization to the server dispatcher mirror.

## [0.1.1] - 2026-12-24

- Separated browser-safe URL policy and quiet-hour helpers (`policy.ts`) from the server SQLite dispatcher so the web bundle contains zero Node built-in imports, and normalized side-part route formatting for `rcarmo__notify__pane__open`.

## [0.1.0] - 2026-12-24

- Added `rcarmo.notify` (#4) delivering Pushover and HMAC-signed HTTPS Web Push / webhook notifications with credentials sealed exclusively in `pi.secrets` (`Secrets.seal` / `Secrets.unseal`).
- Enforced strict outbound HTTPS destination bounds (rejecting cleartext HTTP, loopback, and private/link-local addresses), per-trigger toggles (`failed`, `needs_you`, `completed`), and quiet-hour suppression (`low` / `normal` suppressed; `high` priority and test deliveries bypass).
- Exposed `rcarmo__notify__push__send`, `rcarmo__notify__status`, and `rcarmo__notify__pane__open` in Code Mode via a worker-scoped gateway that never exposes secret material.
- Added **Your preferences -> Notify** and the splittable **Notify** side-pane (`~side/rcarmo.notify.pane`) with **Send test notification** and delivery history.
