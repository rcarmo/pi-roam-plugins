# Notify

Get a Pushover or webhook alert when an agent finishes a turn or encounters an error. Set up delivery in **Your preferences → Notify** and open **+ → Notify** in a session to check the log.

[![Notify delivery log showing three alerts sent through Pushover and a webhook, and one backup alert suppressed during quiet hours.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/notify-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/notify-pane.png)

## Connect and test a channel

Channel settings and the delivery log require Pi owner access. Open **Your settings → Your preferences → Notify** or run **Open notify settings…** from the command palette. Configure either or both channels:

- **Pushover**: Enter the **App token** and **User key**, optionally name a device, then select **Seal Pushover**.
- **HTTPS Web Push / webhook**: Enter the final public HTTPS URL and select **Seal endpoint**. The endpoint must accept a JSON POST with `trigger`, `priority`, `title`, `message` and `timestamp`. If you supply an **HMAC signing secret**, Notify signs the body with HMAC-SHA256 and sends the signature in `x-notify-signature`.

Choose **Send test notification**. Notify gives each channel ten seconds to respond, refuses redirects and requires every address returned for the webhook host to be public. To stop sending to a channel, select **Clear Pushover** or **Clear Web Push / webhook**.

## Choose when to send alerts

- **Alert when a session fails** is on by default. A generation error produces a high-priority alert with up to 300 characters of the error message.
- **Alert when a background run completes** is off by default. The built-in worker reports every normally completed turn, including interactive replies. The alert includes up to 240 characters of the reply.
- **Alert when a session needs input** is on by default, but requires another source to report `needs_you`. The built-in worker reports only errors and completions.

Agents can also send alerts directly with `rcarmo__notify__push__send`, independently of the automatic triggers.

Quiet hours are off by default. Enable **Suppress low and normal alerts during quiet hours** and save an `HH:MM` interval and IANA time zone (initially 23:00–07:00 UTC). Notify logs suppressed alerts without sending them later. High-priority alerts (`high`), tests and agent requests with `force: true` bypass quiet hours.

## Control what leaves the server

**Summarize notifications before sending** is off by default. To use it, enable the option, choose a model and edit or reset the **Summarizer prompt**. Notify sends the original title, message, trigger and priority to the selected provider through `pi.providers`. It skips the model call for disabled triggers, suppressed alerts and alerts with no configured channel.

**Strip Markdown from notifications** is also off by default. It converts headings, emphasis, links, lists, tables and code fences to plain text after any summary and before delivery.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Worker["Session alert"] --> Check
  Test["Test alert"] --> Check
  subgraph Server["Pi Roam server"]
    Check["Check rules"] --> Send["Send alert"]
    Check -->|Skipped| Log["Local log"]
    Vault["pi.secrets"] --> Send
    Send --> Log
  end
  Send <--> Model["Optional summary"]
  Send --> Out["Pushover or webhook"]
```

The server uses the active `pi.secrets` vault key to encrypt credentials (`Secrets.seal`, AES-256-GCM) and decrypts them in memory for delivery (`Secrets.unseal`). After saving, the form and workers receive only hints such as `user ••••1234` or `https://host`. Notify keeps credentials out of browser storage, transcripts and `pi.preferences`.

The server keeps a copy of the delivery rules so they apply with the browser closed. `pi.preferences` stores `pane`, `log-format`, `summarizer`, `strip-markdown`, `triggers` and `quiet-hours`.

## Check the delivery log

The read-only pane shows up to 200 recent entries across sessions, including tests and older entries without a session. `sent` means at least one channel returned an HTTP 2xx response. Check the channel names and any errors for partial failures. Use the header controls to refresh the list, open preferences or switch between **Markdown** and **Plaintext**.

Switch to **This session** to choose a delivery and use **Send to Agent**. The preview contains the time, status, trigger, priority and delivery channel names for that entry. Titles, message bodies, error details and settings stay out of the conversation. **All notifications** still opens by default.

The pane shows token counts for summaries when available. Notify displays total tokens and estimated API costs in preferences and reports them to Usage (`rcarmo.usage`) when enabled. Telemetry can export these metrics.

Notify keeps up to 500 records for 30 days in local SQLite storage, including message text for skipped alerts. **Clear local log** permanently deletes the records and leaves channels and settings intact.

**Enable notify pane** controls visibility in the session menu and command palette. Hiding the pane does not stop alerts. In Code Mode, `rcarmo__notify__pane__open` and `rcarmo__notify__pane__close` control the pane. `rcarmo__notify__status` returns recent deliveries only for the agent’s own session.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.notify
```
