# System Map

Choose **+ New → System Map** in a session to trace how services connect. Start with one of five examples or paste a JSON map. Share the map with another person or ask the session’s agent to investigate a path.

[![The Agent traces a batch of 36 photos from upload to the gallery. The Resize worker’s queue falls to zero as the Burst worker helps process the previews.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-demo.webp)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-demo.mp4)

[Replay the simulation (35 seconds, MP4)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-demo.mp4). The line shows how many previews are waiting. The bars show how many extra previews the Burst worker completes per tick, peaking at six.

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

### Schedule chart scripts

Ask the session’s agent to configure a source, write the JavaScript and set the interval. For example: “Read `metrics/queue.json` every minute. Show the queue depth on the Resize worker and flag it when more than 30 previews are waiting.” The agent can prepare up to eight scripts per map. They start disabled.

Open **Chart scripts** beside **Map spec** in the map’s own session. Only a Pi owner with edit access can enter a bearer token, test a script, enable it or remove it. Review the URL and file path before approving a read.

For example, to track queue depth on **Photo service**, set **Workspace file** to `metrics/queue.json` if it contains a record like `{"depth": 4}`. Alternatively, set **HTTPS JSON URL** to a trusted endpoint that returns that record. Use this script:

```js
const { depth } = api ?? JSON.parse(file);
if (!Number.isFinite(depth)) throw Error("Missing depth");
return [{
  node: "worker",
  append: [depth], keep: 60,
  subtitle: `${depth} previews waiting`,
  status: depth > 30 ? "warning" : "normal"
}];
```

Use one entry per existing card. Set `subtitle` to change the caption below its title (up to 160 characters), or `null` to clear it. A selected path can still show its own caption. Set `status` to `normal`, `active`, `warning` or `offline`. Cards without charts can receive subtitle or status updates. Omitted fields stay as they are.

1. If the agent prepared the script, select it. If you made changes, choose **Save disabled**. Saving stops an existing schedule.
2. Review the code and sources. **Test** reads the sources and previews the updates without writing them. Everyone with map access can see what the script publishes.
3. Choose **Enable** and confirm. The first run is one interval later (10 seconds to 24 hours). Scripts run even when the map is closed, without a model turn or shell. **Reload** refreshes the last result. **Disable** stops future runs.

Each run gets `now` (epoch milliseconds), `charts` (current charts by card ID), `api` (parsed JSON) and `file` (UTF-8 text). Unconfigured sources are `null`. The plugin reads each source once, up to 64 KiB each.

- **HTTPS:** Pi makes a GET request with a five-second timeout and no redirects. Use a read-only bearer token in the password field, never in the URL, script or chat. Pi stores it in the vault and attaches it only to that endpoint. Changing the endpoint clears the saved token.
- **File:** Use a relative path in the session’s single local Linux workspace folder. This requires **Use** on **This device**. Hidden entries, links, traversal and other folders are refused. If the folder changes, review the path and save again.

JavaScript runs in a fresh sandbox with an 8 MiB heap and a one-second deadline. It cannot issue requests, browse files or call tools. Return up to 64 distinct card updates in a batch of at most 64 KiB. Scripts cannot change card titles, layout settings or connections. Invalid output leaves the map untouched. A concurrent edit wins over a stale reading. Three consecutive failures stop the schedule. Missed intervals are not replayed.

### Replay the demo readings

Choose **+ New → System Map → Custom JSON** and paste the [demo map](https://raw.githubusercontent.com/rcarmo/pi-roam-plugins/main/demo-data/photo-service-map.json). It adds a Burst worker and a Retry queue to the Photo service example. Save the [14 simulated readings](https://raw.githubusercontent.com/rcarmo/pi-roam-plugins/main/demo-data/photo-service.json) as `demo-data/photo-service.json` in the workspace.

In **Chart scripts**, name the script `photo-replay`, set **Workspace file** to `demo-data/photo-service.json` and set the interval to 10 seconds. This script cycles through the two series together. It updates only the charts, not the labels or Agent callouts in the recording.

```js
const { queue, extra } = JSON.parse(file);
if (!queue.length || queue.length !== extra.length) throw Error("Mismatched series");
const i = Math.floor(now / 10000) % queue.length;
return [
  { node: "worker", append: [queue[i]], keep: queue.length },
  { node: "scaler", append: [extra[i]], keep: queue.length }
];
```

Choose **Save disabled**, then **Test** to preview a pair of readings. **Enable** starts the replay at the current clock position. Choose **Disable** to stop it.

### Configure sources with agent tools

With edit access, the session’s agent can set `url` and `path` in `script` or revise them with `sources` while the script is disabled. Neither tool fetches the URL or reads the file. `sources` lists names, versions and which inputs are set. It omits URLs, paths, code and credentials.

For example, to switch a disabled `queue` script to a workspace file, supply the map ID:

```js
const { revision } = await tools.rcarmo__systemmap__map__read({ map });
const sources = tools.rcarmo__systemmap__map__sources;
const { scripts } = await sources({ map, revision });
const { name, version } = scripts.find(s => s.name === "queue");
return await sources({ map, revision, set: {
  name, version, path: "metrics/queue.json", url: ""
} });
```

To reuse a bearer token, set `tokenFrom` to the name of a script on the same map with its own saved token. Omit `url` on a new script to inherit that endpoint. The URL must match exactly on every run. Changing or removing the original endpoint breaks the link. An agent cannot redirect a saved token or edit a running script.

## What the map shares

Pi Roam saves the map and its revision. People and agents viewing it in the same workspace can see live cursors, selections, callouts and viewports. Agent guidance expires after 5 minutes. Unsaved edits stay on the device. Saved scripts and source settings belong to the map but are separate from its JSON, SVG and mentions. Only an explicit send or mention puts map context in the conversation.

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
