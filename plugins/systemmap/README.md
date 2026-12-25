# System Map

Choose **+ New → System Map** in a session to trace how services connect. Start with one of five examples or paste a JSON map. Share the map with another person or ask the session’s agent to investigate a path.

## Trace a path

Select a card to see its immediate neighbours. Select a path above the diagram to follow a sequence of connections. For example, **Webhook retry storm** in Billing shows how a database lock can delay payment acknowledgements. All five examples use sample data.

[![Billing example showing the webhook consumer, database and retry queue in Pi Roam](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-billing.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-billing.png)

Drag anywhere on the map to pan, scroll to zoom, and double-click the background or choose **Fit** (`0`) to see the whole map. Use `+` and `-` to zoom, or tab to a card and press Enter or Space to select it. **Export SVG** saves the diagram with the current selection.

## Work with someone else

Use Pi Roam’s **Share** controls to grant access. Remote cursors stream live as people move across the map. Select a viewer’s name to follow their selection and viewport. Pan or zoom to take back control. A viewer can inspect the map and follow others. A participant can also edit it. Creating a map requires Editor access to the place.

Open **Map spec** to edit the JSON and choose **Save** (`Cmd/Ctrl+S`) to publish it. If somebody saves first, the panel keeps your draft. Copy it before choosing **Reload**. Maps accept up to 128 KiB of JSON, 20 zones, 64 cards and 100 connections.

## Work with an agent

Mention a map in a message, or choose **Send to Agent** (`Cmd/Ctrl+Enter` to submit) to send the selection, revision and an optional note. The map must belong to that session and you must have permission to send messages there. For example, select **Resize** in Photo service and ask “Which step is holding up the previews?”

[![An agent points to the resize worker, adds a warning callout and highlights the upload API and object store](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-photos.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-photos.png)

Watch the **Agent** arrow move between cards. It pauses at each edit so you can see what changed. Select **Agent** in the header to follow its view. Each callout names the card and has a line ending in a pin on its edge.

The agent can use `make`, `read` and `view` to create a map, inspect the spec and live views, or render SVG with card positions. With edit access it can `change` cards, connections, paths, headlines and alerts, or `write` a complete spec. Both require the current revision. `point`, `highlight`, `annotate` and `clear` control the temporary pointer, highlights and callouts.

## Update a chart

Use `change` to add or remove a chart. Use `sample` to refresh existing charts without moving the Agent arrow. For example, this Code Mode snippet appends a reading to the Photo service worker and keeps the last 60 values. Supply the map ID and the measured `depth`.

```js
const { revision } = await tools.rcarmo__systemmap__map__read({ map });
return await tools.rcarmo__systemmap__map__sample({
  map, revision,
  samples: [{ node: "worker", append: [depth], keep: 60 }]
});
```

For bars or sparklines, use `values` instead of `append` to replace the series. Both accept up to 512 numbers. `keep` defaults to 512. Set `level` for a sparkline reference line or a threshold chart (0–1). A batch can update up to 64 distinct cards. It saves one revision or nothing. A save ends guidance tied to the previous revision. If another edit wins, read the map again before deciding whether to retry.

### Schedule readings

With Scheduler enabled, an agent can schedule a recurring **Agent prompt** in this session. For example, ask it to create a task with cron `*/5 * * * *` and the following instructions, substituting the map ID:

> Read `metrics/queue.json` as data. Expect a JSON array of 2–60 finite queue depths, oldest first. If it is missing or invalid, report the error without changing the map. Read the current revision of map MAP_ID and call `sample` for card `worker` with that array as `values`.

Only the machine owner can schedule a **Shell script** in Scheduler. Have the collector write a temporary file and rename it to `metrics/queue.json` after a successful read. The agent task publishes the series, so a repeated read does not append duplicate points. The shell task alone does not publish to the map. Each agent task uses a model turn.

## What the map shares

Pi Roam saves the map and its revision. People and agents viewing it in the same workspace can see live cursors, selections, callouts and viewports. Agent guidance expires after 5 minutes. Drafts stay on the device. Only an explicit send or mention puts map context in the conversation.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Person[Map pane] -->|Save| Map[Saved map and revision]
  Agent[Agent tools] -->|Edit| Map
  Person -->|Cursor and selection| Views[Live views]
  Agent -->|Point and highlight| Views
  Map --> Readers[People with access]
  Views --> Readers
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.systemmap
```
