# Pane close matching

`closableSidePaneIds` in [`pane-close.ts`](pane-close.ts) selects side-tab IDs from one area's `useSessionTabs().views`, including background tabs. It matches the exact `side:<part>` ID and slash-delimited descendants, in view order, and skips tabs marked non-closable.

## Adoption

1. Pass the current area's `tabs.views` and the side-part token's `part`. Omit the predicate to select every closable tab for the part, including the bare ID.
2. For a targeted request, pass a predicate that parses the decoded segments with the plugin's route shape and checks the target. The helper excludes the bare ID, splits before decoding and skips undecodable routes. The predicate rejects invalid plugin routes. Draw.io, Editor and Office compare exact paths. Kanban compares the canonical board path and machine; Mindmap matches its map route against the supplied path and machine. Viewer compares slot names.
3. Call `tabs.close(ids)` only when the result is non-empty. Keep access checks, subscriptions and event ID and timestamp deduplication in the plugin. Each area receiving an event must match its own views independently.

## Editable panes

For editors with local drafts, set `keepMounted: true` on the side part. Call `usePaneCloseProtection(part, key, blocked)` from the editor, with a stable key derived from its tab route and `blocked` true for unsaved edits or an in-flight save. Use a live predicate for pending state held outside React. Filter the close match through `unprotectedSidePaneIds(tabs.area, ids, part, keyOfPiece)` using the same key. The guard stays local to the area and does not change manual host tab actions. Draw.io, Editor, Goals, Kanban, Mindmap, Plan, Syncthing and Scheduler use this guard. Treat a valid bare route separately from a route that failed to parse: an invalid route must not inherit the bare tab’s draft key.

## Consumers

- Draw.io, Editor, Kanban, Mindmap, Office and Viewer support targeted close requests.
- Dream, Gitea Tracker, GitHub Tracker, Goals, Hydra, Notify, Plan, Portainer, Proxmox, Subscriptions, Usage and Webterm use untargeted close events.
- Scheduler and Telemetry watch close events from their tab name reporters, even when the body has not mounted. PowerToys Timing uses it with its own close command and sequence counter.

## Thing tabs

`closableThingPaneId(tabs.views, thing)` matches one exact `thing:<id>` tab whose public tab model marks it as both a Thing and closable. Pi Roam 1.10 and 1.11 use this ID in the Coding session area. `useSessionThingTab(workspace, thing)` also checks that the current Coding page addresses that session and the Thing lives there. The hook returns nothing for a detached view, an inherited Thing or a Thing in another session. System Map and Sample counter subscribe from mounted Thing views; a close request may arrive before the view mounts and does not acknowledge that a tab closed.

### Wire a Thing close request

1. In the plugin contract, call [`thingCloseContract(plugin)`](thing-close.ts). The remote carries the Thing ID and exposes only a session-scoped event. Keep the public tool parameter specific to the plugin, for example `map`.
2. In the worker, call [`thingCloseWorker(plugin, remote, Kind.name)`](thing-close.worker.ts) once. Register `serve(host)` and call `request(thing, context)` from a non-replayable close tool. The helper checks the worker’s session, placement, kind and Read access before emitting the event. See [Sample counter](../../plugins/sample/tab-close.worker.ts).
3. In the web view, use [`useSessionThingTab`](use-session-thing-tab.ts) before holding the event. Match the event ID against the mounted Thing and check for local drafts before calling `tabs.close`. The event does not remove a Thing, grant access or tell the worker whether a tab closed.

## Check the receiving area

A background tab can have a name reporter without a mounted body. For side parts, subscribe from `tabName` when the close request must reach those tabs. Keep manual keyboard commands in the active area. Use the [reporter fixture](test/close-request.tsx) with two areas, another session, a similar part name and a non-closable tab. Also test a dirty tab and a clean copy in another area. For Things, [exercise a real hosted view](../../plugins/sample/test/session-counter.test.tsx) and check that closing and reopening preserves the data.
