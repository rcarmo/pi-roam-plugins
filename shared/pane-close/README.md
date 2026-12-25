# Pane close matching

`closableSidePaneIds` in [`pane-close.ts`](pane-close.ts) selects side-tab IDs from one area's `useSessionTabs().views`, including background tabs. It matches the exact `side:<part>` ID and slash-delimited descendants, in view order, and skips tabs marked non-closable.

## Adoption

1. Pass the current area's `tabs.views` and the side-part token's `part`. Omit the predicate to select every closable tab for the part, including the bare ID.
2. For a targeted request, pass a predicate that parses the decoded segments with the plugin's route shape and checks the target. The helper excludes the bare ID, splits before decoding and skips undecodable routes. The predicate rejects invalid plugin routes. Draw.io, Editor and Office compare exact paths; Viewer compares slot names.
3. Call `tabs.close(ids)` only when the result is non-empty. Keep access checks, subscriptions and event ID and timestamp deduplication in the plugin. Each area receiving an event must match its own views independently.

## Consumers

- Draw.io, Editor, Office and Viewer support targeted close requests.
- Dream, Goals, Notify, Plan, Portainer, Proxmox, Subscriptions, Usage and Webterm use untargeted close events.
- Scheduler uses the matcher in its mounted close command and event handler. PowerToys Timing uses it with its own close command and sequence counter.
