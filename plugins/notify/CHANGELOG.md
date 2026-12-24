# Changelog

## [0.1.1] - 2026-12-24

- Separated browser-safe URL policy and quiet-hour helpers (`policy.ts`) from the server SQLite dispatcher so the web bundle contains zero Node built-in imports, and normalized side-part route formatting for `rcarmo__notify__pane__open`.

## [0.1.0] - 2026-12-24

- Added `rcarmo.notify` (#4) delivering Pushover and HMAC-signed HTTPS Web Push / webhook notifications with credentials sealed exclusively in `pi.secrets` (`Secrets.seal` / `Secrets.unseal`).
- Enforced strict outbound HTTPS destination bounds (rejecting cleartext HTTP, loopback, and private/link-local addresses), per-trigger toggles (`failed`, `needs_you`, `completed`), and quiet-hour suppression (`low` / `normal` suppressed; `high` priority and test deliveries bypass).
- Exposed `rcarmo__notify__push__send`, `rcarmo__notify__status`, and `rcarmo__notify__pane__open` in Code Mode via a worker-scoped gateway that never exposes secret material.
- Added **Your preferences -> Notify** and the splittable **Notify** side-pane (`~side/rcarmo.notify.pane`) with **Send test notification** and delivery history.
