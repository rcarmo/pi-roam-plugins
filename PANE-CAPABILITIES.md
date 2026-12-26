# Agent pane controls and collaboration

The catalogue has 16 session side panes and two workspace Things. Each has an agent open path and a close request. Themes and Telemetry have settings but no session pane of their own. An agent can inspect both without opening personal preferences.

## Open and close a view

Use the Code Mode names below with the plugin enabled. A side part opens in the session, not on a particular person’s device. Each receiving area decides which matching tabs it can close. A worker cannot confirm that any browser applied the request. New close tools return `requested: true`; older pane tools return `closed: true` for the same acknowledgement. Neither promises that a tab was present or a draft discarded.

Use `pi__things__workspace__open({ thing })` to open a Thing by ID. The two plugin close tools below target a mounted, closable tab for that exact Thing in its own Coding session. A detached view or an inherited Thing is not a target. The request never removes a Thing from a workspace.

## Choose what to share

**Send to Agent** opens a preview in 15 side panes and Sample counter. A person reviews the snapshot, can add a note, then chooses **Send** to queue a follow-up. In the main conversation, **Post to chat** shares the same message without starting a turn. Chat is not private from the agent: it can appear in the next digest. Plan and System Map keep their own structured actions.

Opening a pane does not grant access to its data. Sending a snapshot makes the included text visible to conversation readers even if they cannot open the source. Check paths, excerpts and notes for sensitive details. Detached Files viewers do not infer a conversation from the active tab.

| Plugin | Open | Close | Shared state or reviewed content and limits |
| --- | --- | --- | --- |
| [Draw.io](plugins/drawio/) | `rcarmo__drawio__diagram__open` | `rcarmo__drawio__diagram__close` | File and current page reference, not XML or cells. Target by path. Local drafts, revision check on save. |
| [Dream](plugins/dream/) | `rcarmo__dream__pane__open` | `rcarmo__dream__pane__close` | An owner selects one search passage with a revision citation. No other hits or consolidation history. |
| [Editor](plugins/editor/) | `rcarmo__editor__open` | `rcarmo__editor__close` | File reference and optional short source selection. Target by path. Local drafts with Markdown source highlighting. Conflict checks on save and overwrite. |
| [GitHub Tracker](plugins/github/) | `rcarmo__github__pane__open` | `rcarmo__github__pane__close` | Owner chooses a visible issue or PR URL. Requires a successful public visibility check within the last hour on this server run. Reopening cached results does not renew it. Visibility can change between checks. |
| [Goals](plugins/goals/) | `rcarmo__goals__pane__open` | `rcarmo__goals__pane__close` | Live session objective, status and turn count. Excludes drafts, rubric and checkpoints. Local edits check the goal revision. |
| [Notify](plugins/notify/) | `rcarmo__notify__pane__open` | `rcarmo__notify__pane__close` | Selected delivery metadata under **This session**. No message, title, errors or settings. |
| [Office](plugins/office/) | `rcarmo__office__doc__open` | `rcarmo__office__doc__close` | File and sheet or slide reference, with selected grid endpoints when available. No cell values. Target by path. |
| [Plan](plugins/plan/) | `rcarmo__plan__pane__open` | `rcarmo__plan__pane__close` | Live checklist with a local draft, Markdown source highlighting and coloured status markers. Sending an edit checks the shared revision and saves and submits the plan together. This action can steer a running turn. |
| [Portainer](plugins/portainer/) | `rcarmo__portainer__endpoint__open_pane` | `rcarmo__portainer__endpoint__close_pane` | Header: host number, status and counts. Card: endpoint Thing ID, host number and one host, stack, container or disk category reference. No URLs, keys or logs. |
| [PowerToys](plugins/powertoys/) | `rcarmo__powertoys__timing__open` | `rcarmo__powertoys__timing__close` | Timing counts and duration go to the pane’s conversation, not the inspected conversation. Sidebar meters and preview preferences have no independent pane. |
| [Proxmox](plugins/proxmox/) | `rcarmo__proxmox__cluster__open_pane` | `rcarmo__proxmox__cluster__close_pane` | Header: cluster totals and quorum. Card: cluster Thing ID and one node, guest or storage reference. No server URLs, credentials or chart data. |
| [Sample counter](plugins/sample/) | `pi__things__workspace__open` | `rcarmo__sample__counter__close({ thing })` | Live shared count. Preview the name and count for the owning session. |
| [Scheduler](plugins/scheduler/) | `rcarmo__scheduler__pane__open` | `rcarmo__scheduler__pane__close` | Owner selects one task or run from this session. No prompts, scripts, output or errors. Saves check the task’s last update. |
| [Subscriptions](plugins/subscriptions/) | `rcarmo__subscriptions__pane__open` | `rcarmo__subscriptions__pane__close` | Active provider quota percentages. No account names, credit balances or billing details. |
| [System Map](plugins/systemmap/) | `pi__things__workspace__open` | `rcarmo__systemmap__map__close({ map })` | Shared cursors, selections and callouts. Send a selection with its revision. An editor or send preview can block a close request. |
| [Telemetry](plugins/telemetry/) | No pane | No pane | `rcarmo__telemetry__status` inspects the exporter. Use Usage to share aggregate readings, not the exporter configuration. |
| [Themes](plugins/themes/) | No pane | No pane | `rcarmo__themes__catalog__list` reads the catalogue. Personal appearance settings stay local to the person. |
| [Usage](plugins/usage/) | `rcarmo__usage__pane__open` | `rcarmo__usage__pane__close` | Report window, scope, totals, estimated cost and cache hit rate. No instance names, routes or individual events. |
| [Viewer](plugins/viewer/) | `rcarmo__viewer__view__open` | `rcarmo__viewer__view__close` | Path, machine and preview type. No directory listing, file contents or preview link. Target by slot. |
| [Webterm](plugins/webterm/) | `rcarmo__webterm__pane__open` | `rcarmo__webterm__pane__close` | Window reference and an optional selection from fully visible rows. No automatic scrollback. The separate `terminal__open` and `terminal__close` tools start and stop shells. |

## Extend the catalogue

Check the [development checklist](AGENTS.md#session-panes-and-collaboration) and the [component index](shared/README.md). Follow the [close matching](shared/pane-close/README.md) and [Send to Agent](shared/send-to-agent/README.md) guides. A live readout, a revision-checked save and concurrent text editing are different capabilities. Document exactly which one the plugin supports.
