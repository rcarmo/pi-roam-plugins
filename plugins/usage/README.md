# Usage

Local 30-day token and cost ledger, prompt-cache re-bill diagnostics, and **Usage** charts pane (`~side/rcarmo.usage.pane`) for Pi Roam.

## Usage charts & provider luminance scale

Open **Usage** from a session's `+` menu (or run **Open usage pane** in `Cmd+K` / `Ctrl+K`) to inspect 7-day or 30-day token burn, prompt-cache hit rates, and `Cache re-billed` events. Each provider is assigned a distinct hue from the active Pi Roam theme, while multiple models from the same provider step across an OKLCH luminance ladder so sibling models remain distinct in stacked bars and legends.

[![Usage pane showing 7-day token burn across multiple models per provider separated by OKLCH luminance.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/usage-tokens.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/usage-tokens.png)

## Features

- **30-day local SQLite ledger:** Aggregates `input`, `output`, `cache_read`, `cache_write`, `reasoning`, and estimated USD cost across sessions, forks, subagents, and model-tool calls, migrating existing counter baselines from `telemetry/usage.sqlite` automatically.
- **Provider-hue & model-luminance charts:** Assigns each provider its own theme hue family and steps sibling models across perceptual OKLCH lightness (`l`), with `7d` and `30d` window toggles.
- **Prompt-cache re-bill diagnostics:** Flags consecutive assistant requests within the active cache TTL where a warm prompt (`>= 4,096` tokens) was re-billed uncached (`Cache re-billed`).
- **Code Mode inspection (`rcarmo__usage`):** Lets agents inspect 7-day or 30-day totals, per-route breakdowns, and cache-miss events (`rcarmo__usage__ledger__read`), and open or close the **Usage** pane (`rcarmo__usage__pane__open`, `rcarmo__usage__pane__close`).
- **Loose coupling with `rcarmo.telemetry`:** Works standalone out of the box; when `rcarmo.telemetry` is also installed, enables the **`This instance | All instances`** switch and remote server status badge in the Usage header. Uncheck **Enable usage pane** in **Your preferences -> Usage** to hide it from session menus.

## How usage collection works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Worker["`**Session worker**
Turns · tools · cache misses`"]
  Store["`**LocalUsageStore**
30-day SQLite ledger`"]
  Pane["`**Usage pane**
7d / 30d · luminance scale`"]
  Exporter["`**UsageExporters**
Optional rcarmo.telemetry`"]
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
