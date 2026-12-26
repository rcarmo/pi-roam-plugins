# Reusable components

Use a host control when it handles the interaction. For behaviour specific to this catalogue, check [shared source](#shared-source) before adding a local component.

## Host controls

Import Pi Roam controls from `@earendil-works/pi-roam/v1/web` and Elanor controls from `@earendil-works/elanor-react`. The host supplies both packages. Leave them out of plugin runtime dependencies.

| Task | Control | Example |
| --- | --- | --- |
| Name a screen in a pane | Pi Roam `TitleRow`. Omit a repeated heading when the session tab or phone strip already names the pane. | [System Map](../plugins/systemmap/spec.web.tsx), [Usage](../plugins/usage/web.tsx) |
| Space a group of controls | Elanor `Stack` with a named `gap`. | [Editor preferences](../plugins/editor/web.tsx) |
| Group settings | Pi Roam `RowList` with `CheckRow` for a tick box, `PickRow` for a choice and `ValueRow` for a value or embedded control. Use `RowNote` for guidance. | [Editor](../plugins/editor/web.tsx) |
| Filter a list as the person types | Pi Roam `SearchField`. Supply a translated `clearLabel` and set `autoFocus={false}` if opening the pane should leave focus elsewhere. | [Themes](../plugins/themes/web.tsx), [resource cards](resource-dashboard/resource-section.tsx) |
| Show a small set of choices side by side | Elanor `SegmentedControl`. For a compact list of view targets, [TargetPicker](target-picker/README.md) uses Elanor `Dropdown`. | [Usage time ranges](../plugins/usage/web.tsx), [Viewer backdrops](../plugins/viewer/backdrop-picker.tsx) |
| Label a form control | Elanor `Field.Root` and `Field.Label` with `Input` or `TextArea`. Use `Field.Control` with `type="number"` for native numeric validation. Give a group of controls a `fieldset` and `legend`. | [Telemetry ports](../plugins/telemetry/web.tsx), [refresh interval](resource-dashboard/refresh-field.tsx) |
| Run an action | Elanor `Button` for text or `IconButton` with a translated `aria-label` for an icon or symbol. | [Office zoom controls](../plugins/office/office-controls.tsx) |
| Confirm a destructive action | Pi Roam `ConfirmPopover` for a row action or `ConfirmSheet` when there is no row to anchor it to. | [Remove a task](../plugins/scheduler/scheduler-pane.tsx), [clear the delivery log](../plugins/notify/notify-pane.tsx) |
| Show why content is missing | Pi Roam `ErrorLine` for a failed action or `NotAvailable` for unavailable content. Use Elanor `EmptyState` for a view with no content. | [Viewer](../plugins/viewer/viewer-view.tsx) |
| Edit collaborative plain text or Markdown | Pi Roam `TextEditor` with `useCollabText`. | [Host component source](https://github.com/earendil-works/pi/blob/v1.11.0/apps/roam/src/api/v1/web/text-editor.ts) |

### Search and path completion

`SearchField` limits query length. [Office](../plugins/office/office-controls.tsx) uses Elanor `Search` for long document queries. [Dream](../plugins/dream/dream-pane.tsx) uses it to submit a search explicitly. [Webterm](../plugins/webterm/webterm-view.tsx) handles Enter and Shift+Enter to step through matches and Escape to return to the terminal. Use [WorkspacePathFinder](workspace-finder/README.md) for path completion.

### Menus, popovers and focus

Import `Menu`, `ContextMenu` and `Popover` from Pi Roam. The wrappers close on browser history changes and keep key presses out of the underlying view. Let the root manage its own state unless the caller needs to open or close it. For a controlled popup, [System Map](../plugins/systemmap/send-to-agent.web.tsx) passes the result of `usePopup()` to `<Popover.Root popup={popup}>`.

After a destructive action, return focus to the trigger if it still exists. If it disappeared, focus the next row or a heading. Test cancellation, refusal, retry and repeated clicks while the request is pending.

### Select All in a read-only pane

Mark the visible content with `data-selectable` and enable both `user-select: text` and `-webkit-user-select: text`. The host command acts in the focused pane. Leave inputs, editors, toolbars and hidden content outside the region. See [Viewer text and Markdown](../plugins/viewer/viewer-view.tsx) and the [Notify log](../plugins/notify/notify-pane.tsx).

## Shared source

These modules ship with the Git catalogue. Import them from `shared/` without enabling another plugin. The consuming plugin owns permissions, navigation and actions.

| Component | Use it for | Entry point | Consumers |
| --- | --- | --- | --- |
| [Workspace file finder](workspace-finder/README.md) | A path input with fuzzy matches, highlights, keyboard completion, and direct file or folder opens. | Web: [`WorkspacePathFinder`](workspace-finder/path-typeahead.tsx). Server: [`WorkspaceSearchPool`](workspace-finder/file-search.ts). Wire schemas: [`schema.ts`](workspace-finder/schema.ts). | [Editor](../plugins/editor/), [Viewer](../plugins/viewer/) |
| [Presence cursor](presence-cursor/README.md) | Show a person or agent pointing at or walking across content with an Elanor sender colour and curved minimum-jerk trajectories. | Web: [`PresenceCursor`](presence-cursor/presence-cursor.tsx). Motion & walk helpers: [`motion.ts`](presence-cursor/motion.ts). | [System Map](../plugins/systemmap/) (`agent-cursor.ts`, `web.tsx`) and [the map renderer](system-map/system-map.tsx) |
| [System Map](system-map/README.md) | Multi-column topology and causal-loop maps with inline sparklines, orthogonal rounded connectors, and interactive loop or node slicing. | Web: [`SystemMap`](system-map/system-map.tsx). Pure SVG: [`renderSystemMapSvg`](system-map/svg.ts). Layout: [`layoutSystemMap`](system-map/layout.ts). Schemas: [`schema.ts`](system-map/schema.ts). | [System Map](../plugins/systemmap/) and [System Map widget](system-map/widget.tsx) |
| [Markdown source](markdown-source/README.md) | Edit a local draft with undo, save shortcuts and Markdown syntax colours. | Web: [`CodeMirrorSource`](markdown-source/code-mirror-source.tsx), [`markdownSource`](markdown-source/markdown-source.ts). | [Plan](../plugins/plan/plan-source.tsx), [Editor](../plugins/editor/cm-surface.tsx) |
| [Compact Markdown](compact-markdown/README.md) | Read-only Markdown excerpts and log records in narrow panes, with compact headings, image links, and copy support. | Web: [`CompactMarkdown`](compact-markdown/compact-markdown.tsx). | [Dream](../plugins/dream/), [Notify](../plugins/notify/) |
| [Transfer picker](transfer-picker/README.md) | Search two grouped lists and move one or more items between them. | Web: [`TransferPicker`](transfer-picker/transfer-picker.tsx). | [GitHub Tracker](../plugins/github/web.tsx), [PowerToys](../plugins/powertoys/model-picker.tsx) |
| [Target picker](target-picker/README.md) | Choose a view target or option in a compact dropdown. The plugin owns access, selection, and fallback. | Web: [`TargetPicker`](target-picker/target-picker.tsx). | [Portainer](../plugins/portainer/), [Proxmox](../plugins/proxmox/), [Viewer](../plugins/viewer/), [Draw.io](../plugins/drawio/) |
| [Resource dashboard](resource-dashboard/README.md) | Search, page and collapse resource cards, share a single reference, show freshness and schedule refreshes. | Web: [`DashboardAction`](resource-dashboard/dashboard-action.tsx), [`ResourceSection` and `ResourceCard`](resource-dashboard/resource-section.tsx), [`Freshness`](resource-dashboard/freshness.tsx), [`RefreshMinutesField`](resource-dashboard/refresh-field.tsx), [`useDashboardRefresh`](resource-dashboard/refresh.web.ts), [`useDashboardSend`](resource-dashboard/resource-send.tsx). Pure: [`refreshInterval`](resource-dashboard/refresh.ts). | [Proxmox](../plugins/proxmox/), [Portainer](../plugins/portainer/) |
| [Sparkline](sparkline/README.md) | Draw compact histories with gaps and a fixed or dynamic scale. | Pure: [`sparklinePath`](sparkline/path.ts). Web: [`Sparkline`](sparkline/sparkline.tsx), [`SparklineInspector`](sparkline/inspector.tsx). | [PowerToys](../plugins/powertoys/), [Proxmox](../plugins/proxmox/), [GitHub Tracker](../plugins/github/) |
| [Metric grid](metric-grid/README.md) | Present labelled dashboard readings and optional detail in a responsive definition list. | Web: [`MetricGrid` and `MetricCell`](metric-grid/metric-grid.tsx). | [Portainer](../plugins/portainer/), [Proxmox](../plugins/proxmox/) |
| [Send to Agent](send-to-agent/README.md) | Review a bounded pane snapshot and optional note before sending to the agent or posting to main chat. | Web: [`SendToAgent` and `usePaneSend`](send-to-agent/send-to-agent.tsx). Catalogue: [`sendLabels`](send-to-agent/messages.ts). Tests: [`sendStandIn`](send-to-agent/test/stand-in.ts). | [Session panes and Sample counter](../PANE-CAPABILITIES.md) except Plan and System Map, which use their own submission contracts. |
| [Pane close matching](pane-close/README.md) | Match closable side tabs or a local Thing in one area and spare unsaved files. | [`closableSidePaneIds` and `closableThingPaneId`](pane-close/pane-close.ts), [local Thing hook](pane-close/use-session-thing-tab.ts), [draft protection](pane-close/protection.ts). Contract: [`thingCloseContract`](pane-close/thing-close.ts). Worker: [`thingCloseWorker`](pane-close/thing-close.worker.ts). | [Session panes, Sample counter and System Map](../PANE-CAPABILITIES.md) |
| [DOM change filter](dom-observer/README.md) | Check added and removed subtrees before rescanning the page. | Web: [`changesSubtree`](dom-observer/changes.ts). | [Subscriptions](../plugins/subscriptions/), [PowerToys](../plugins/powertoys/) |
| [Sidebar dock slots](rail-slot/README.md) | Mount ordered, independently owned slots above the Coding rail footer. | Web: [`useRailSlots`](rail-slot/rail-slot.ts). | [Subscriptions](../plugins/subscriptions/), [PowerToys](../plugins/powertoys/) |

## Candidates to extract

These still have plugin-specific implementations. Use the linked code as a reference, not as a shared import.

- **Pane-close requests.** [Editor](../plugins/editor/pane-close.worker.ts), [Viewer](../plugins/viewer/pane-close.worker.ts), and [Plan](../plugins/plan/pane-close.worker.ts) use the same event-and-admission pattern. A helper could handle request sequencing and session admission while each plugin defines which tabs it can close.
- **Markdown source highlighting.** [Editor](../plugins/editor/shiki-decorations.ts) and [Plan](../plugins/plan/plan-source.tsx) both style CodeMirror Markdown source. Look for a common theme mapping that leaves each plugin's editing logic intact.

When you extract a component, add a shared-source entry with its import, supported facet, consumers, and a link to its adoption guide. Document which permissions and actions the consumer must supply, and cover the shared behaviour in consumer tests.
