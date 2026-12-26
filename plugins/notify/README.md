# Notify

Send Pushover and HTTPS Web Push or webhook alerts when sessions finish or fail. Configure channels, optional model-backed notification synthesis, trigger rules, Markdown stripping, and quiet hours in **Your preferences → Notify**, and open **Notify** from a session's **+** menu to inspect recent deliveries.

[![Notify delivery log showing three alerts sent through Pushover and a webhook, and one backup alert suppressed during quiet hours.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/notify-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/notify-pane.png)

## Configure in preferences

Open **Your settings → Your preferences → Notify** (or run **Open notify settings…** from the command palette):

- **Enable notify pane:** Shows or hides **Notify** in session **+** menus and the command palette.
- **Pushover (`pi.secrets`) & HTTPS Web Push / webhook (`pi.secrets`):** Seals credentials on the server with Pi Roam's active vault key (`Secrets.seal` / `Secrets.unseal`). Plaintext tokens, keys, and ciphertexts never enter `pi.preferences`, browser storage, worker processes, or transcripts; only masked hints (`user ••••1234` or `https://host`) return to the form. Use the final public HTTPS URL for a webhook. All resolved addresses must be public. The dispatcher refuses redirects and sets a ten-second request deadline per channel.
- **Notification summarizer (off by default):** Toggle **Summarize notifications before sending**, choose any configured provider and model with Pi Roam's model picker, and edit or reset the synthesis prompt. Enabling this sends notification content to the selected model provider. Disabled triggers, quiet-hour suppressions, and unconfigured channels skip synthesis so no tokens are wasted. Tokens and API-equivalent costs spent in summarizer calls are tracked both in **Notify** preferences and in **Usage** / **Telemetry** (`rcarmo.usage`).
- **Triggers & Markdown stripping:** Choose which automatic session transitions dispatch alerts (**Alert when a session fails**, **Alert when a session needs input**, **Alert when a background run completes**) and toggle **Strip Markdown from notifications** to convert headings, emphasis, links, lists, tables, and code fences into clean plain text before delivery. The built-in worker currently reports completion and failure only. The needs-input setting requires a separate event source.
- **Quiet hours, test delivery & 30-day log control:** Enable **Suppress low and normal alerts during quiet hours** with an `HH:MM` window and IANA timezone (`high`-priority alerts and **Send test notification** still deliver), or click **Clear local log** to purge stored entries immediately (older entries prune automatically after 30 days).

## View recent notifications

Choose **+ → Notify** in a session (or call `rcarmo__notify__pane__open` and `rcarmo__notify__pane__close` from Code Mode) to open or close the read-only **Notify** viewer pane beside the conversation. It lists recent deliveries from the last 30 days (including summarized token counts when synthesized) with a compact **Markdown** / **Plaintext** preview toggle, plus buttons to refresh or jump to **Your preferences → Notify**.

Workers can read only the recent deliveries recorded for their own session. The owner can still inspect the full log, including test deliveries and older entries without a session.

## How it works

Non-secret rules (`pane`, `log-format`, `summarizer`, `strip-markdown`, `triggers`, and `quiet-hours`) are registered in `pi.preferences` and mirrored on the server so background workers can evaluate transitions when no browser tab is open. When the summarizer is enabled and at least one channel is active, the server synthesizes the alert through `pi.providers`, reports cumulative token deltas to `rcarmo.usage`, and unseals channel credentials from `pi.secrets` in memory only during outbound HTTPS dispatch.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Prefs["`**Your preferences**
Rules, summarizer, test`"]
  Worker["`**Session worker**
push__send and transitions`"]
  subgraph Server["Pi Roam server"]
    Gate["`**Notify gateway**
Triggers, quiet hours, Markdown`"]
    LLM["`**Summarizer**
Provider model call`"]
    Vault["`**pi.secrets**
AES-256-GCM seal and unseal`"]
  end
  Usage["`**Usage ledger**
Tracked token spend`"]
  Viewer["`**Notify pane**
Read-only delivery viewer`"]
  Out["`**HTTPS channels**
Pushover and Web Push`"]
  Prefs --> Gate
  Worker --> Gate
  Gate <--> LLM
  LLM --> Usage
  Vault <--> Gate
  Gate --> Viewer
  Gate --> Out
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.notify
```
