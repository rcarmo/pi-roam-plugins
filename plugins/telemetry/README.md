# Telemetry

Exports recorded Pi Roam token, prompt-cache, and API-equivalent cost metrics over Carbon TCP to VictoriaMetrics or Graphite, and visualises 7-day token and prompt-cache charts across **This instance** or **All instances** in a splittable **Telemetry** session pane.

## Sample charts

Select **All instances** in the **Telemetry** pane to compare daily usage across instances. Both screenshots use synthetic data for the same week, with fictional providers and models.

[![Weekly token usage: 11.37 million tokens across three demo instances, split by FauxpenAI’s Chat Geppetto, Anthropickle’s Clawed Haiku and Noogle’s Gem-in-Eye.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/telemetry-tokens.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/telemetry-tokens.png)

The prompt cache served 73.9% of prompt tokens in this example. On 9 December, `demo.luna` reported no data, so its hit-rate line has a gap. The asterisk marks the current UTC day.

[![Weekly prompt caching: 7.73 million of 10.46 million prompt tokens came from the cache. Daily hit rates range from 52% to 85%.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/telemetry-cache.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/telemetry-cache.png)

## Features

- **Weekly token and prompt-cache charts (`~side/rcarmo.telemetry.pane`):** Queries 7 UTC days of raw `<prefix>.<instance>.usage.<provider>.<model>.*` series from VictoriaMetrics (`/api/v1/export`, falling back automatically to Graphite `/render?format=json` on **Query HTTP port** `8086`) to render a stacked provider/model token chart, a prompt-token reuse and `0–100%` hit-rate chart, and shared-scale per-instance small multiples. Series colours derive directly from Pi Roam's active `--semantic-color-*` theme tokens and extrapolate extra routes in perceptual OKLCH space. Toggle **Enable telemetry pane** under **Your preferences -> Telemetry** to hide the pane from session menus when not needed.
- **Single-instance or fleet-wide scope:** Switch between **This instance** (`<prefix>.<instance>`) and **All instances** directly in the pane header to inspect every compatible `<prefix>.<instance>.usage.*` emitter stored on the backend, marking unobserved UTC days with `?` rather than misleading zeros.
- **New-only Carbon export without historical backfill:** Enabling **Export token usage** under **Your preferences -> Telemetry** (`?modal=pi.chrome.me/telemetry`) baselines existing conversation counters first so prior history and turns run while disabled are excluded. Forked conversations start from zero and never double-count parent history.
- **Bounded WAL SQLite spool and destination guard:** Buffers outbound Carbon batches in a private `0600` SQLite WAL store (`7 days` or `10 MiB` cap, 7-day deduplication TTL, and `auto_vacuum = INCREMENTAL` page reclamation), blocks changing the host, Carbon port, prefix, or instance while exports remain queued, and tests both Carbon TCP (`2003`) and HTTP query (`8086`) reachability in one click.
- **Strict privacy boundary:** Only token counts, cache percentages, API-equivalent USD estimates, and normalised `<prefix>.<instance>.usage.<provider>.<model>` labels leave the server. Prompts, responses, tool output, workspace names, and credentials never enter telemetry.

## How it works

Each session worker observes committed conversation usage ledgers and `classify` / `generate-images` model-tool calls, streaming cumulative counters over an internal worker-only channel. The server resolves provider Thing IDs to vendor slugs, spools interval sums in SQLite WAL for Carbon TCP delivery (`:2003`), and queries VictoriaMetrics or Graphite over HTTP (`:8086`) when the owner opens the **Telemetry** pane.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  subgraph Worker["Session worker"]
    Turns["`**Conversations**
Turns and compactions`"]
    Tools["`**Model tools**
Classify and images`"]
  end
  Spool["`**Pi Roam server**
7-day WAL spool · HTTP query`"]
  Backend["`**VictoriaMetrics / Graphite**
Carbon :2003 · Query :8086`"]
  Pane["`**Telemetry pane**
This instance · All instances`"]
  Turns --> Spool
  Tools --> Spool
  Spool <-->|"Carbon TCP + HTTP"| Backend
  Spool -->|"7-day charts"| Pane
```

## Metric schema

Metrics are emitted and queried under `<prefix>.<instance>.usage.<provider>.<model>` (default prefix `piroam`, Carbon port `2003`, query port `8086`, interval `15` minutes). Segments are normalised to lower-case `[a-z0-9_-]`.

| Suffix | Aggregation | Description |
| --- | --- | --- |
| `tokens.input` | `sum` | Uncached input tokens |
| `tokens.output` | `sum` | Output tokens (including reasoning tokens when included by the provider) |
| `tokens.cache_read` | `sum` | Input tokens served from prompt cache |
| `tokens.cache_write` | `sum` | Input tokens written to prompt cache |
| `tokens.reasoning` | `sum` | Reported reasoning token subset (do not add to `tokens.output` again) |
| `tokens.total` | `sum` | Normalised total tokens for the interval |
| `tokens.prompt` | `sum` | `input + cache_read + cache_write`, emitted only when cache coverage is complete |
| `cache.hit_percent` | `average` (gauge) | `100 * cache_read / tokens.prompt` when `tokens.prompt > 0` |
| `cache.write_percent` | `average` (gauge) | `100 * cache_write / tokens.prompt` when `tokens.prompt > 0` |
| `cost.estimated_usd` | `sum` | Catalogue API-equivalent USD estimate (not a subscription invoice; omitted when unknown) |

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.telemetry
```
