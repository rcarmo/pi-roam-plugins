# Reusable components

Use this index before adding a component or helper to a plugin. Everything listed under **Shared source** ships with the Git catalog. Plugins import it from `shared/`; they do not have to enable another plugin to use it.

## Shared source

| Component | Use it for | Entry point | Consumers |
| --- | --- | --- | --- |
| [Workspace file finder](workspace-finder/README.md) | A path input with fuzzy matches, highlights, keyboard completion, and direct file or folder opens. | Web: [`WorkspacePathFinder`](workspace-finder/path-typeahead.tsx). Server: [`WorkspaceSearchPool`](workspace-finder/file-search.ts). Wire schemas: [`schema.ts`](workspace-finder/schema.ts). | [Editor](../plugins/editor/), [Viewer](../plugins/viewer/) |
| [Presence cursor](presence-cursor/README.md) | Show a person or agent pointing at or walking across content with an Elanor sender colour and curved minimum-jerk trajectories. | Web: [`PresenceCursor`](presence-cursor/presence-cursor.tsx). Motion & walk helpers: [`motion.ts`](presence-cursor/motion.ts). | [System Map](../plugins/systemmap/) (`agent-cursor.ts`, `web.tsx`) and [the map renderer](system-map/system-map.tsx) |
| [System Map](system-map/README.md) | Multi-column topology and causal-loop maps with inline sparklines, orthogonal rounded connectors, and interactive loop or node slicing. | Web: [`SystemMap`](system-map/system-map.tsx). Pure SVG: [`renderSystemMapSvg`](system-map/svg.ts). Layout: [`layoutSystemMap`](system-map/layout.ts). Schemas: [`schema.ts`](system-map/schema.ts). | [System Map](../plugins/systemmap/) and [System Map widget](system-map/widget.tsx) |
| [Compact Markdown](compact-markdown/README.md) | Read-only Markdown excerpts and log records in narrow panes, with compact headings, image links, and copy support. | Web: [`CompactMarkdown`](compact-markdown/compact-markdown.tsx). | [Dream](../plugins/dream/), [Notify](../plugins/notify/) |
| [Target picker](target-picker/README.md) | Choose a view target or option in a compact dropdown. The plugin owns access, selection, and fallback. | Web: [`TargetPicker`](target-picker/target-picker.tsx). | [Portainer](../plugins/portainer/), [Proxmox](../plugins/proxmox/), [Viewer](../plugins/viewer/), [Draw.io](../plugins/drawio/) |
| [Resource dashboard](resource-dashboard/README.md) | Search, page and collapse resource cards, show snapshot freshness and schedule visible refresh. | Web: [`DashboardAction`](resource-dashboard/dashboard-action.tsx), [`ResourceSection` and `ResourceCard`](resource-dashboard/resource-section.tsx), [`Freshness`](resource-dashboard/freshness.tsx). | [Proxmox](../plugins/proxmox/), [Portainer](../plugins/portainer/) |
| [Sparkline](sparkline/README.md) | Draw compact histories with gaps and a fixed or dynamic scale. | Pure: [`sparklinePath`](sparkline/path.ts). Web: [`Sparkline`](sparkline/sparkline.tsx). | [PowerToys](../plugins/powertoys/), [Proxmox](../plugins/proxmox/) |
| [Metric grid](metric-grid/README.md) | Present labelled dashboard readings and optional detail in a responsive definition list. | Web: [`MetricGrid` and `MetricCell`](metric-grid/metric-grid.tsx). | [Portainer](../plugins/portainer/), [Proxmox](../plugins/proxmox/) |
| [Pane close matching](pane-close/README.md) | Select closable side tabs in one area, optionally matching decoded route segments. | Web: [`closableSidePaneIds`](pane-close/pane-close.ts). | [Draw.io](../plugins/drawio/), [Editor](../plugins/editor/), [Office](../plugins/office/), [Viewer](../plugins/viewer/), [Dream](../plugins/dream/), [Goals](../plugins/goals/), [Notify](../plugins/notify/), [Plan](../plugins/plan/), [Subscriptions](../plugins/subscriptions/), [Usage](../plugins/usage/), [Webterm](../plugins/webterm/), [Portainer](../plugins/portainer/), [Proxmox](../plugins/proxmox/), [Scheduler](../plugins/scheduler/), [PowerToys (Timing)](../plugins/powertoys/) |
| [Sidebar dock slots](rail-slot/README.md) | Mount ordered, independently owned slots above the Coding rail footer. | Web: [`useRailSlots`](rail-slot/rail-slot.ts). | [Subscriptions](../plugins/subscriptions/), [PowerToys](../plugins/powertoys/) |

## Provided by Pi Roam

| Need | Use | Reference |
| --- | --- | --- |
| Settings rows and inline errors | `RowList`, `CheckRow`, `ValueRow`, `RowNote`, and `ErrorLine` from `@earendil-works/pi-roam/v1/web` | [Editor settings](../plugins/editor/web.tsx) |
| Themed buttons, layout, and option controls | `Button`, `Stack`, `Dropdown`, and `SegmentedControl` from `@earendil-works/elanor-react` | [Workspace finder](workspace-finder/path-typeahead.tsx), [Viewer settings](../plugins/viewer/web.tsx) |
| Edit collaborative plain text or Markdown | `TextEditor` with `useCollabText` from `@earendil-works/pi-roam/v1/web` | [Host component source](https://github.com/earendil-works/pi/blob/v1.11.0/apps/roam/src/api/v1/web/text-editor.ts) |
| Select All in a read-only pane | Mark the visible content with `data-selectable` and enable `user-select: text` and `-webkit-user-select: text`. The host command acts in the focused pane. Leave inputs, editors, toolbars and hidden content outside the region. | [Viewer text and Markdown](../plugins/viewer/viewer-view.tsx), [Notify log](../plugins/notify/notify-pane.tsx) |

These are host imports. Do not list the host packages as plugin runtime dependencies.

## Candidates to extract

These still have plugin-specific implementations. Use the linked code as a reference, not as a shared import.

- **Pane-close requests.** [Editor](../plugins/editor/pane-close.worker.ts), [Viewer](../plugins/viewer/pane-close.worker.ts), and [Plan](../plugins/plan/pane-close.worker.ts) use the same event-and-admission pattern. A helper could handle request sequencing and session admission while each plugin defines which tabs it can close.
- **Markdown source highlighting.** [Editor](../plugins/editor/editor-view.tsx) and [Plan](../plugins/plan/plan-source.tsx) both style CodeMirror Markdown source. Look for a common theme mapping that leaves each plugin's editing logic intact.

When you extract a component, add a shared-source entry with its import, supported facet, consumers, and a link to its adoption guide. Document which permissions and actions the consumer must supply, and cover the shared behaviour in consumer tests.
