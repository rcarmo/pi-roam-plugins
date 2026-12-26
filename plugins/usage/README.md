# Usage

Open **Usage** in a session to compare token counts, estimated costs and prompt caching by provider and model. The local charts cover all sessions on this Pi.

[![Seven days of token usage across eight models. The table shows cache hits and estimated costs for each model.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/usage-tokens.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/usage-tokens.png)

## Compare models

Choose **+ → Usage** in a session or run **Open usage pane** from `Cmd+K` / `Ctrl+K`. Select **7d** or **30d**. Each bar covers one UTC day. An asterisk marks today’s incomplete total.

Providers use different theme colours. Shades of the same colour distinguish models from one provider by varying OKLCH lightness. Expand **Provider / model** for token counts, cache hit rates and estimated costs in US dollars. For account limits and prepaid balances, use **Subscriptions**.

To hide the pane (`~side/rcarmo.usage.pane`) from session menus, clear **Enable usage pane** in **Your preferences → Usage**. This leaves local collection running.

## Check prompt caching

**Prompt caching** separates cache reads, cache writes and uncached input. The hit rate is the percentage of prompt tokens read from cache. The local report shows **N/A** when cache counts are incomplete or there are no prompt tokens.

The **Prompt-cache re-bill diagnostics** table lists possible cache misses. Usage compares consecutive requests to the same provider and model in a conversation, up to five minutes apart. It flags `Cache re-billed` if the previous prompt had at least 4,096 tokens and the next prompt meets all three thresholds relative to that size:

- Total prompt tokens reach at least 60%.
- Uncached input and cache writes together reach at least 50%.
- Cache reads fall below 25%.

The extra cost estimate assumes a 90% cache discount. Only the provider can confirm the actual charge.

## Choose which instances to compare

Usage works on its own. Enabling **Telemetry** (`rcarmo.telemetry`) adds a server label and a scope switch. **This instance** reads the local ledger. Once a Pi owner configures a remote host, **All instances** queries that host for aggregate figures and per-instance charts. Cache re-bill events always come from this Pi.

Signed-in readers can see both sets of aggregate charts. Only Pi owners can see re-bill events across sessions. A report for one session requires **Read** access to that session or Pi ownership.

In a session, **Send to Agent** previews the displayed report’s time window, instance scope, token and batch totals, estimated cost and cache hit rate when available. It leaves out instance names, model routes and re-bill events.

## Read a session report in Code Mode

Use `rcarmo__usage__ledger__read` in the `rcarmo__usage` namespace for local totals and a breakdown by provider and model. Set `windowDays` to `7` or `30`. Pass `sessionOnly: true` for the calling session’s totals and re-bill events. Agents cannot request another session’s details.

Agents can also open and close the pane with `rcarmo__usage__pane__open` and `rcarmo__usage__pane__close`.

## What Pi Roam records

The server keeps 30 days of daily totals in `usage/ledger.sqlite`. It records `input`, `output`, `cache_read`, `cache_write`, `reasoning` and estimated cost in US dollars across sessions, forks, subagents and model tool calls. On upgrade, it imports existing counter baselines from `telemetry/usage.sqlite` to avoid counting earlier turns again.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Worker["`**Session worker**
Turns and model tools`"]
  Store["`**LocalUsageStore**
30-day SQLite ledger`"]
  Pane["`**Usage pane**
7 or 30 days`"]
  Exporter["`**UsageExporters**
Optional Telemetry`"]
  Worker --> Store
  Store --> Pane
  Store --> Exporter
  Exporter --> Pane
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.usage
```
