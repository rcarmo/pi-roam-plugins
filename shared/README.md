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
| Show indeterminate loading | Use Elanor `Button` with `pending` for actions; use Pi Roam’s `WorkingMark` from `@earendil-works/pi-roam/v1/web/transcript` for data loads, or [Loading status](loading-status/README.md) to add a label. | [Usage](../plugins/usage/web.tsx), [Draw.io](../plugins/drawio/drawio-view.tsx) |
| Show why content is missing | Pi Roam `ErrorLine` for a failed action or `NotAvailable` for unavailable content. Use Elanor `EmptyState` for a view with no content. | [Viewer](../plugins/viewer/viewer-view.tsx) |
| Edit collaborative plain text or Markdown | Pi Roam `TextEditor` with `useCollabText`. | [Host component source](https://github.com/earendil-works/pi/blob/v1.11.0/apps/roam/src/api/v1/web/text-editor.ts) |

### Pane chrome

A session side pane uses the host tab’s title. A Thing main view keeps its instance identity, with `TitleRow` when needed. In data panes, put domain actions before Send to Agent, [RefreshAction](resource-dashboard/README.md#refresh-a-reading), Settings and the primary action. Keep a card’s Send action on the card. Show errors with `ErrorLine` outside the action group so the controls stay in place.

Keep the workspace file typeahead and Open button together in row 1. Thing and session-state editors and route-bound viewers omit them. Let toolbar groups wrap based on the pane’s width; test at 390 px and at desktop widths. Use the host’s UI font for controls and its code font for paths or identifiers.

### Search and path completion

`SearchField` limits query length. [Office](../plugins/office/office-controls.tsx) uses Elanor `Search` for long document queries. [Dream](../plugins/dream/dream-pane.tsx) and [Mindmap](../plugins/mindmap/mindmap-view.tsx) use [DraftSearch](draft-keys/README.md) to keep a query when another pane consumes Escape. [Webterm](../plugins/webterm/webterm-view.tsx) handles Enter and Shift+Enter to step through matches and Escape to return to the terminal. Use Pi Roam’s `FolderPicker` from `@earendil-works/pi-roam/v1/web/files` to browse folders on a selected machine. Use [WorkspacePathFinder](workspace-finder/README.md) for inline workspace path completion.

### Menus, popovers and focus

Import `Menu`, `ContextMenu` and `Popover` from Pi Roam. The wrappers close on browser history changes and keep key presses out of the underlying view. Let the root manage its own state unless the caller needs to open or close it. For a controlled popup, [System Map](../plugins/systemmap/send-to-agent.web.tsx) passes the result of `usePopup()` to `<Popover.Root popup={popup}>`.

After a destructive action, return focus to the trigger if it still exists. If it disappeared, focus the next row or a heading. Test cancellation, refusal, retry and repeated clicks while the request is pending.

### Select All in a read-only pane

Mark the visible content with `data-selectable` and enable both `user-select: text` and `-webkit-user-select: text`. The host command acts in the focused pane. Leave inputs, editors, toolbars and hidden content outside the region. See [Viewer text and Markdown](../plugins/viewer/viewer-view.tsx) and the [Notify log](../plugins/notify/notify-pane.tsx).

## Shared source

[Browse component previews and entry points](https://rcarmo.github.io/pi-roam-plugins/components/) or [read the generated index as JSON](https://rcarmo.github.io/pi-roam-plugins/components/index.json). The catalogue build finds each component in this directory. The plugin owns permissions, navigation and actions. Import shared source without enabling another plugin.

- [Viewport](viewport/README.md): convert world coordinates and fit or reveal content in an independent view.
- [Canvas gestures](canvas-gestures/README.md): Mindmap uses swipe ownership, hold-to-drag or release for a menu, middle-button pan, wheel zoom, second-finger takeover and Escape cancellation across focus changes and key repeats; System Map keeps wheel zoom and drag.
- [Navigation controls](navigation-controls/README.md): Mindmap, System Map and Office share zoom controls and hints. The two maps also share the minimap.
- [Guided navigation](guided-navigation/README.md): offer a target and let the reader follow, dismiss or return.
- [Draft keys](draft-keys/README.md): protect edits, searches and popup drafts when another pane consumes Escape. Mindmap, Dream, Daisy, Kanban, Editor, Plan and Send to Agent use these checks.
- [Keyboard shortcut reference](shortcut-reference/README.md): show a pane-local lookup table of active command bindings, remapped chords and read-only actions in Mindmap, Kanban and Puck.
- [Decision form](decision-form/README.md): collect a reviewed reply with controlled, private drafts. [Plan](../plugins/plan/) uses it for task order reviews, and [Decision requests](../plugins/decisions/) uses it for replies.
- [Decision request](decision-request/README.md): raise a native chat and Inbox request, keep drafts private and send replies to the exact asking conversation. Used by [Decision requests](../plugins/decisions/).
- [Loading status](loading-status/README.md): pair the host working mark with a translated loading label.
- [Target picker](target-picker/README.md): choose an inline target with a compact Elanor dropdown.
- [Thing editor targets](thing-editor/README.md): route, pick and admit a workspace Thing beside a file target. Editor and Flint use it for Markdown documents; Mindmap and Kanban use it for revisioned Things.
- [Collaborative document editor](document-editor/README.md): connect Editor and Flint to native live Markdown documents and coordinate their document-view preference.
- [Workspace file finder](workspace-finder/README.md): complete a path or select a matching file without changing the consumer’s navigation rules.
- [Resource dashboard](resource-dashboard/README.md): combine resource cards, filters, freshness and refresh controls.
- [Personal dashboard layout](resource-dashboard/README.md#save-a-persons-layout): section disclosure and pinned-first cards in Proxmox and Portainer.
- [Dashboard byte readings](resource-dashboard/README.md#format-byte-readings): choose a unit for each RAM, storage or transfer reading in Proxmox and Portainer.
- [Compact Markdown](compact-markdown/README.md): render short read-only Markdown in Dream, Gitea Tracker, Mindmap and Notify.
- [Cron and time zones](cron/README.md): pure calendar calculation for Scheduler and Restic.
- [DOM change filter](dom-observer/README.md): check added and removed subtrees before rescanning the page in PowerToys and Subscriptions.
- [Elyx design blueprints](elyx/README.md): prototype session panes and Thing views in light and dark with Elanor OKLCH tokens, Niphra typography and reusable controls.
- [File revision guard](file-revision/README.md): bounded `noFollow` UTF-8 snapshots, path-bound SHA-256 revisions and per-target save serialisation.
- [Markdown properties](markdown-properties/README.md): edit YAML and append tags inline with Editor and Flint.
- [Markdown source](markdown-source/README.md): edit a local draft with undo, save shortcuts and Markdown colours in Plan, Editor, Flint and Webhooks; edit Live preview tables in Editor and Flint.
- [Metric grid](metric-grid/README.md): show labelled dashboard readings in Proxmox and Portainer.
- [Outbound HTTP](outbound-http/README.md): pin draft addresses, bound HTTP reads and run raw request batches on the Proxmox and Portainer servers.
- [Pane close matching](pane-close/README.md): match closable side tabs or a local Thing, with optional draft protection.
- [Model allowlist](model-allowlist/README.md): normalise a `(provider, model)` allowlist and filter, partition and rank offered models in PowerToys and the Steward; each consumer owns storage, empty-list semantics and enforcement.
- [Model order](model-order/README.md): rank models least to most powerful with drag handles, keyboard moves and live announcements in the Steward; the first model is marked least powerful and fallback, and each consumer owns storage, permissions and what the order means.
- [Pane read cache](pane-read-cache/README.md): share matching reports, histories and pending reads across authorised pane instances.
- [Presence cursor](presence-cursor/README.md): show a person or agent’s position in Daisy, Kanban, Mindmap and System Map.
- [Rail slots](rail-slot/README.md): mount a dock or a single footer control in the Coding rail.
- [Saved connection guard](saved-connection/README.md): select and test an exact saved connection in Preferences, and guard server transport against edits in Proxmox and Portainer.
- [Send to Agent](send-to-agent/README.md): review a bounded pane snapshot before sending it to the conversation.
- [Sparkline](sparkline/README.md): draw compact histories with gaps in Gitea Tracker, GitHub Tracker, Hydra, PowerToys, Proxmox and Telemetry.
- [Sunburst](sunburst/README.md): partition chart for a weighted tree, with zoom and a breadcrumb, used by Daisy.
- [System Map](system-map/README.md): display service maps and named paths for the System Map plugin.
- [Transfer picker](transfer-picker/README.md): move items between two searchable grouped lists.
- [Worker write target](write-target/README.md): `resolveWriteTarget` prepares new or replacement files in Draw.io, Office, Images and CRM. CRM also previews the target without creating folders.

### Publish a component

Keep the component’s adoption guide and example together. Add a `README.md` with a title, an opening paragraph, an example, any required permissions and a test. Put the site-only declaration in `preview/index.ts` next to the guide. For example:

```ts
export default {
    group: "inspect",
    summary: "Show a measurement with its unit.",
    entry: "Web: [`Reading`](reading.tsx).",
    caption: "A missing reading differs from zero.",
    html: "<dl><dt>CPU</dt><dd>Not reported</dd></dl>",
};
```

Choose `choose`, `inspect`, `collaborate` or `integrate` for the task group. Entry links resolve from the component directory. The four shared contract guides may also link to their own top-level source in `shared/`; no other parent links are accepted. Use fictional data and meaningful initial HTML. Keep examples independent of sessions, service calls, real files and credentials. Reuse pure helpers when available. Don’t load the host to demonstrate a control.

For an interactive example, export a default function taking the example’s `HTMLElement` from `preview/client.ts`. Query inside that element. Put optional styles in `preview/style.css`, scoped to the example, and use the catalogue’s scheme-aware tokens. See the [sparkline declaration](sparkline/preview/index.ts) and [sample inspector](sparkline/preview/client.ts). Never import preview files into plugin code.

Run `bun run build:site` and `bun run test:repo`. CI discovers each folder, checks the declaration and entry links, derives consumers from relative TypeScript imports starting at the plugin facets, and publishes the gallery and JSON index. It does not write generated files back to `main`. There is no separate list of components to edit. The gallery shows examples of behaviour, not live Pi Roam sessions. Test the actual controls through their consumers.

## Candidates to extract

Use the linked plugin code as a reference, not as a shared import.

- **Pane-close requests.** [Editor](../plugins/editor/pane-close.worker.ts), [Viewer](../plugins/viewer/pane-close.worker.ts), and [Plan](../plugins/plan/pane-close.worker.ts) use the same event-and-admission pattern. A helper could handle request sequencing and session admission while each plugin defines which tabs it can close.

When you extract a component, document which permissions and actions the consumer must supply. Cover the shared behaviour in each consumer’s tests.

## Shared contracts

- [Folder terminal action](folder-terminal/README.md): Webterm offers a shell on the exact machine and folder selected in Daisy.
- [Session Plan contract](plan-contract/README.md): Goals reads Plan’s version 1 checklist from the originating session.
- [Steward contracts](steward-contract/README.md): Subscriptions reads model masking and verifies an upstream account binding on the server.
- [Session usage contract](usage-contract/README.md): Usage serves the session feed for Dream and Steward. Telemetry depends on its types indirectly through the Usage exporter contract.
