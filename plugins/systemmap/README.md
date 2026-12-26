# System Map

Choose **+ New → System Map** in a session to trace requests between services. Use the charts to spot bottlenecks and follow the same path with a colleague or the session’s agent.

[![The agent traces 36 photos from upload to the gallery. The Resize worker’s queue falls to zero as the Burst worker helps process the previews.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-demo.webp)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-demo.mp4)

[Replay the simulation (35 seconds, MP4)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-demo.mp4). The line shows how many previews are waiting. The bars show how many extra previews the Burst worker completes per interval, peaking at six.

## Trace a path

You need **Editor** access to the place to create a map. Under **Start with**, choose one of five examples or select **Custom JSON** to paste your own map. All five examples, including the default **Photo service**, use sample data.

Select a card to highlight its immediate neighbours, or choose a path above the diagram to follow a series of connections. For example, in **Billing**, select **Webhook retry storm** to see how a database lock delays webhook acknowledgements and triggers retries.

[![The Billing map highlights the webhook consumer, the row lock on the primary database and the dead-letter queue.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-billing.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-billing.png)

Drag to pan and scroll to zoom. Double-click the background or choose **Fit** (`0`) to see the whole map. From the keyboard, use `+` and `-` to zoom, then tab to a card and press `Enter` or `Space` to select it. **Export SVG** saves the diagram with the selected card or path.

## Share and edit a map

Use Pi Roam’s **Share** controls to grant access. Viewers can inspect the map and see each other’s cursors. Select a person’s name to follow their selection and view. Pan or zoom to stop following. Participants can also edit the map.

Open **Map spec** to edit the JSON. A map can contain up to 128 KiB of JSON, 20 zones, 64 cards and 100 connections. Choose **Save** (`Cmd/Ctrl+S`) to publish a new revision.

If another edit or a chart update changes the revision first, the panel keeps your draft on this device. Copy it before choosing **Reload**, which replaces the draft with the latest map.

Pi Roam saves the map and its revision. People and agents in the same workspace share live cursors, selections, callouts and viewports. Viewing or editing the map does not send a message to the conversation.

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

## Ask an agent to investigate

Mention the map in a message to share a snapshot. To ask about a particular path, select **Resize** in **Photo service** and choose **Send to Agent**. Check the preview, add an optional note such as “Which step is holding up the previews?” and choose **Send** (`Cmd/Ctrl+Enter`). The preview holds the selection and revision from when it opened. If the map changes revision, reopen the preview. The selection goes to the map’s own session. You need permission to send messages there.

[![The agent points to the Resize worker, adds a warning callout and highlights the Upload API and Object store.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-photos.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/systemmap-photos.png)

Select **Agent** in the header to follow its view. The arrow pauses at each edit. A line connects each callout to a pin on the named card. Guidance expires after five minutes or as soon as the map revision changes.

In Code Mode, the agent can use `make` to create a map, `read` to inspect the JSON and live views, and `view` to render an SVG with card positions. Use `pi__things__workspace__open({ thing: map })` to open a map beside the conversation. `rcarmo__systemmap__map__close({ map })` requests closing its Coding tab when the map lives in the current session. The response `{ requested: true }` confirms the request, not the closure. A mounted tab acts on it unless an editor or Send preview is open or a map spec draft is unsaved. The map and its scheduled scripts remain.

With edit access and the current revision, the agent can also:

- Use `change` to edit cards, connections, paths, the headline or alerts, or `write` to replace the entire map.
- Use `point`, `highlight` and `annotate` to draw attention to cards or paths, then `clear` to remove its guidance.

## Update a chart from Code Mode

Use `change` to add or remove a chart. To update an existing chart without moving the Agent arrow, use `sample`. Supply the map ID as `map` and the measured queue depth as `depth`. This example appends one reading to the **Resize worker** chart in **Photo service** and keeps the last 60 values.

```js
const { revision } = await tools.rcarmo__systemmap__map__read({ map });
return await tools.rcarmo__systemmap__map__sample({
  map, revision,
  samples: [{ node: "worker", append: [depth], keep: 60 }]
});
```

For bars and sparklines, `append` adds readings and `values` replaces the series. Both accept up to 512 numbers. With `append`, set `keep` to retain the last 2–512 values (default 512). Use `level` to set a reference line on a sparkline. For a threshold chart, supply only `node` and a `level` from 0 to 1.

A batch can update up to 64 distinct cards. Pi Roam saves the whole batch as one revision or rejects it. If the revision has changed, read the map again before deciding whether to retry.

## Schedule chart updates

Pi can fetch data from a workspace file or an HTTPS endpoint and run a chart script at regular intervals, even when the map is closed. This requires no model turn or shell. Each map can have up to eight scripts. New scripts start disabled.

Ask the session’s agent to prepare a script, for example: “Read `metrics/queue.json` every minute. Show the queue depth on the Resize worker and flag it when more than 30 previews are waiting.” Only a Pi owner with edit access can test, enable or remove a script or enter a bearer token. Everyone with map access can see the results.

### Track queue depth

In the map’s own session, open **Chart scripts** beside **Map spec**. Select the script the agent prepared, or choose **New script** and name it `queue`. The interval defaults to 60 seconds. You can set it from 10 seconds to 24 hours.

For **Photo service**, set **Workspace file** to `metrics/queue.json` if it contains a record such as `{"depth": 4}`. Alternatively, set **HTTPS JSON URL** to a trusted endpoint that returns the same record. Enter this code in **JavaScript**:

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

1. If you created or edited the script, choose **Save disabled**. Saving stops any existing schedule.
2. Review the code, URL and file path before choosing **Test**. The test reads the sources and previews the updates without changing the map.
3. Choose **Enable** and confirm. The first run is due one interval later. Choose **Reload** to check the latest result or **Disable** to stop future runs.

### Choose what a script can read and publish

Each run receives `now` (milliseconds since the Unix epoch), `charts` (current charts by card ID), `api` (parsed JSON) and `file` (UTF-8 text). Pi reads each configured source once, up to 64 KiB per source. An unconfigured source has the value `null`.

- For HTTPS, Pi sends a GET request with a five-second timeout and refuses redirects. If the endpoint requires authentication, enter a read-only token in the **Bearer token** field. Keep it out of the URL, script and chat. Pi stores the token in the vault and sends it only to that endpoint. Changing the URL removes the saved token.
- For a file, use a relative path in the session’s single local Linux workspace folder. You need **Use** access to **This device**. Pi refuses hidden entries, links and paths outside the folder. If the folder changes, review the path and save again.

The JavaScript runs in a fresh sandbox with an 8 MiB heap and a one-second deadline. It cannot issue requests, browse files or call tools. Pi stores scripts and source settings separately from the map’s JSON and excludes them from SVG exports and mentions.

Return up to 64 updates totalling at most 64 KiB, one per existing card. Scripts can update a chart, a caption or a status. They cannot change titles, layout settings or connections.

- Set `subtitle` to change the caption below a card’s title (up to 160 characters), or `null` to clear it. A selected path can show its own caption instead.
- Set `status` to `normal`, `active`, `warning` or `offline`. Cards without charts can receive both `status` and `subtitle` updates. Omitted fields keep their values.

Pi discards invalid output and any reading based on an outdated revision. It skips missed intervals and stops the schedule after three consecutive failures.

### Replay the demo readings

Choose **+ New → System Map → Custom JSON** and paste the [demo map](https://raw.githubusercontent.com/rcarmo/pi-roam-plugins/main/demo-data/photo-service-map.json). It adds a Burst worker and a Retry queue to **Photo service**. Save the [14 simulated readings](https://raw.githubusercontent.com/rcarmo/pi-roam-plugins/main/demo-data/photo-service.json) as `demo-data/photo-service.json` in the workspace.

In **Chart scripts**, name the script `photo-replay`, set **Workspace file** to `demo-data/photo-service.json` and set the interval to 10 seconds. The script cycles through both series together. It updates only the charts and leaves out the labels and Agent callouts from the recording.

```js
const { queue, extra } = JSON.parse(file);
if (!queue.length || queue.length !== extra.length) throw Error("Mismatched series");
const i = Math.floor(now / 10000) % queue.length;
return [
  { node: "worker", append: [queue[i]], keep: queue.length },
  { node: "scaler", append: [extra[i]], keep: queue.length }
];
```

Choose **Save disabled**, then **Test** to preview a pair of readings. **Enable** starts the replay at the current clock position in the series. **Disable** stops it.

### Configure sources with agent tools

With edit access, the session’s agent can set `url` and `path` in `script` or revise them with `sources` while the script is disabled. Neither tool fetches the URL or reads the file. `sources` lists names, versions and which inputs are set. It omits URLs, paths, code and credentials.

To switch a disabled `queue` script to a workspace file, supply the map ID as `map`. The empty `url` clears the HTTPS source. Only the owner can change the URL of a script with its own saved token.

```js
const { revision } = await tools.rcarmo__systemmap__map__read({ map });
const sources = tools.rcarmo__systemmap__map__sources;
const { scripts } = await sources({ map, revision });
const { name, version } = scripts.find(s => s.name === "queue");
return await sources({ map, revision, set: {
  name, version, path: "metrics/queue.json", url: ""
} });
```

To reuse a bearer token, set `tokenFrom` to the name of a script on the same map with its own saved token. Omit `url` on a new script to inherit that endpoint. Pi checks for an exact URL match on every run. Changing or removing the original endpoint breaks the link. An agent cannot redirect a saved token or edit a running script.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.systemmap
```
