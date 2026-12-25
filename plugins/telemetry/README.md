# Telemetry

Remote Carbon TCP exporter and multi-instance VictoriaMetrics / Graphite query backend for [`rcarmo.usage`](../usage/).

## Overview

`rcarmo.telemetry` pairs with **`rcarmo.usage`** (required prerequisite) to ship deduplicated token and cost deltas over Carbon plaintext TCP on a configurable interval (`1–60` minutes) with a **30-day** local SQLite WAL spool (`10 MiB` cap). When `rcarmo.telemetry` is enabled alongside `rcarmo.usage`, the **Usage** pane automatically unlocks the **`This instance | All instances`** switch and displays the remote backend status (`VictoriaMetrics` or `Graphite`).

Configure remote delivery under **Your preferences -> Telemetry** (or run **Open Telemetry settings…** in `Cmd+K` / `Ctrl+K`).

[![Usage pane unlocked with All instances multi-host comparison when Telemetry is installed.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/telemetry-tokens.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/telemetry-tokens.png)

## Features

- **Loosely-coupled `UsageExporters` integration:** Subscribes to `rcarmo.usage` token/cost deltas without duplicating worker hooks, and unlocks multi-instance VictoriaMetrics (`/api/v1/export`) and Graphite (`/render?format=json`) queries inside the **Usage** pane.
- **30-day local WAL spool:** Buffers unsent Carbon batches and deduplication state for up to 30 days (`10 MiB` ceiling) with `INCREMENTAL` auto-vacuum page reclamation.
- **Owner-only settings (`Your preferences -> Telemetry`):** Configure Carbon host, TCP port (`2003`), HTTP query port (`8086`), metric prefix, instance name, and export interval, with **Test connection**, **Flush now**, and **Discard pending exports** controls. Use the final query endpoint. Telemetry refuses redirects and stops reading query results above 16 MiB.

## How remote shipping works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Usage["`**rcarmo.usage**
UsageExporters deltas`"]
  Spool["`**30-day WAL spool**
telemetry/usage.sqlite`"]
  Backend["`**Graphite / VictoriaMetrics**
Carbon :2003 · Query :8086`"]
  Usage --> Spool
  Spool --> Backend
  Backend --> Usage
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.telemetry
```
