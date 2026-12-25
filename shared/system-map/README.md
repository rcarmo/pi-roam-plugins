# System Map

`SystemMap` displays services and their connections from a [map spec](schema.ts). Select a card to trace its neighbours or a named path to follow several connections. The five [examples](examples.ts) use illustrative data.

## Use in a web facet

Render the map inside a container with a defined height. Elanor supplies the controls and the host supplies the theme. Pass translated `labels` for controls and the agent name. Use `heading` and `actions` to put pane controls in the map toolbar.

```tsx
import { SystemMap } from "../../shared/system-map/system-map.tsx";

<SystemMap spec={spec} focus={focus} onFocusChange={setFocus}
  pointAt="worker" highlights={["api", "store"]} />
```

Omit `focus` for local selection. Pass `null` to show all connections. `onPointer` reports map coordinates and a card ID, or `null` when the pointer leaves. `onViewChange` reports pan and zoom. A `MapHandle` ref exposes `fit()`, `reveal(id)`, `view()` and `zoom(factor)`.

Supply `cursors` in map coordinates. Each entry has a per-view `key`, optional participant `identity`, `name`, `x`, `y`, and optional `shape`, `glide` or `pulseKey`. Use `shape: "arrow"` for streamed agent pointers to match the resting arrow. The map positions a [presence cursor](../presence-cursor/README.md) for each view and uses `agentIdentity` (default label `"Agent"`) for `pointAt`, deduplicating when a live streamed cursor is already present for `agentIdentity`. In-place spec updates animate added cards and connections in, smoothly glide shifted cards and zones, and fade removed items out while respecting `prefers-reduced-motion: reduce`. The plugin owns authorisation, transport and expiry.

Validate external specs with `SystemMapSpecSchema`. For server and worker code, use [layoutSystemMap](layout.ts) and [renderSystemMapSvg](svg.ts). The standalone SVG has its own palette and accepts `theme: "auto"`, `"dark"` or `"light"`.

## Share a view

Use `onViewportChange` to publish visible bounds in map coordinates. To follow another view, pass those bounds as `follow` and its selection as `focus`. Clear `follow` on `onNavigate` so the person can take back control. A view of a different size fits the supplied rectangle without stretching it.

The [native System Map plugin](../../plugins/systemmap/README.md) connects these callbacks to Pi Roam. Its web facet uses the host theme and controls. Its server checks map revisions, access and incoming selections. See [the agent tools](../../plugins/systemmap/worker.ts) for reading and updating a map from the session.

## Run the widget

From the repository root, run `bun scripts/build-system-map-widget.mjs /tmp/system-map.html`. The HTML includes React, Elanor, Pi tokens and fonts because the sandbox cannot inherit the host styles. The widget applies Pi Roam’s Niphra Sans UI override and follows the colour scheme supplied to its frame. Custom palette tokens are available to native web facets only. The JSON editor keeps the last valid map visible. Copy SVG opens selectable source if clipboard access is refused.

Use the widget tools `frames` and `run` to address one open frame. For example, on Photo service:

```js
systemMap.highlight(["api", "store"]);
systemMap.point("worker");
```

`return systemMap.read()` reports the map, card and path IDs, selection, latest pointer, camera and up to 40 recent actions. Pass the last `seq` to `read(seq)` for later actions. `focus({loop: "generate"})` selects Resize. `clear()` removes the pointer and highlights; `focus(null)` resets selection. `fit()`, `reveal(id)`, `zoom(factor)` and `example("Photo service")` change the view. Read after the next render to see the result.

History and edits last only for the open frame. The action log excludes keystrokes and JSON drafts. Viewers on the same bundled example share transient pointer coordinates through `pi.presence`. **Send to Agent** sends the selection and its connections to the session. No action log is sent to chat.
