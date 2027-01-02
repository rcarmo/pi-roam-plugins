# Resource dashboard

`ResourceSection` owns an independent SearchField, match count, collapse and pagination. Give it translated labels, the current list, a function that exposes searchable terms, and a renderer using `ResourceCard`. Pass `loading` for an initial load and `unavailable` for a refused or offline source; neither should look like a valid empty inventory. The parent owns permissions, data reads and actions and can reset the page when an extra filter changes.

For a paginated popover, pass `stablePaging` to keep the search field on its own row and the pager buttons in place as counts change. A disabled page button retains keyboard focus. The caller must also reserve space for a full page so a shorter page does not move the popover. Daisy uses this option for **Files and folders**. Inline dashboards keep their usual layout and disabled buttons by default.

`Freshness` shows a server-supplied timestamp as a relative age, with an exact local time on hover or keyboard focus. The consumer supplies the words and optionally a stale threshold. Keep snapshot age separate from live readings or chart samples.

`DashboardAction` uses a translated `label` as its accessible name and default tooltip. Pass `tooltip` for a longer hint. Supply the icon, click handler and any disabled or expanded state. Keep permission checks in the consumer.

`useDashboardRefresh` schedules one read after the previous load settles and defers a due read while the pane is hidden. Consumers own the read, cancellation and pending state. `RefreshMinutesField` uses Elanor’s native number control; `refreshInterval` scales the saved minutes per hour to Hour, Day or Week.

Proxmox and Portainer use the dashboard controls in cluster and endpoint views. Daisy uses `DashboardAction`, `Freshness` and the binary byte formatter. Hydra uses the cards, freshness and shared time scales. Webterm uses `DashboardAction` for its folder terminal control. The components are web-only; `refresh.ts` can also be used in preference schemas. Stage the catalog root with `shared/` in tests.

Use the stylesheet’s `compact` class on session dashboards for 11.5 px labels and 12.5 px headings at the default browser text size. It also sets the metric grid’s type scale, without changing host controls or full-page dashboards.

## Refresh a reading

Import [`RefreshAction`](refresh-action.tsx) for a manual refresh. Pass `busy` while the read is pending; the button keeps focus, disables activation and replaces only its icon with Pi Roam’s working mark. Use `disabled` for access or other guards. `showProgress` overrides the icon without changing those guards. The label stays the same throughout a refresh, and `tooltip` defaults to that label.

```tsx
<RefreshAction label={t("refresh")} busy={refreshing} disabled={!canRead} onClick={refresh} />
```

Declare `pi.transcript` in the consumer’s manifest. The consumer owns the read, its error display and access checks. Usage, Timing, Subscriptions, Dream, Notify, Scheduler, GitHub Tracker, Gitea Tracker, Hydra, Syncthing, Daisy, Portainer and Proxmox use this action. `bun run test:shared` checks the button’s identity, focus and disabled state in Chromium; the Usage suite checks the report and button during a real pane refresh.

## Save a person’s layout

Use [`dashboardSectionSchema`](view-layout.ts) to declare a bounded, versioned preference in the plugin contract. Register it with `Preferences` in the server facet. Give each section a fixed name and restrict pins to its stable resource ID. Portainer’s detail sections also require the numeric Docker environment ID. The preference stores only the Thing ID, environment where applicable, section, collapse flag and pin IDs. Do not store names, connection details, filter text, page or an open card.

Call [`useDashboardLayout`](view-layout.web.ts) once per dashboard with its Thing ID, existing access check and translated unavailable message. Render its `error` in `ErrorLine`. Local collapse controls still work without a signed-in person or when the native preference cannot be opened. A person’s saved layout controls wait for the preference to load and for an outstanding save in the same page. Other browser pages use the native last-write-wins policy; the API does not expose a compare-and-set. No writes go to the dashboard’s data source or the conversation.

```tsx
const layout = useDashboardLayout(DashboardPreference, thing, canRead, t("viewLayoutUnavailable"));
<ResourceSection
    {...sectionProps}
    layout={layout.section("containers", host.id)}
    pinning={{ id: (item) => item.id, label: (item, pinned) => t(pinned ? "unpin" : "pin", item.name) }}
    render={(item, pin) => <ResourceCard key={item.id}>{item.name}{pin}</ResourceCard>}
/>;
```

Apply the dashboard’s resource-type or status filters before passing `items`. `ResourceSection` then applies its search and moves matching pins to the front before pagination. Both groups keep inventory order. Pin and unpin return to the first page after saving unless the person has moved focus, clicked elsewhere or changed page or filter in the meantime. Keyboard focus follows the edited pin button, or goes to the section’s collapse button when that card is no longer visible. Disclosure-only sections omit `pinning`.

The preference keeps the latest 24 pins per list and the last edited 64 non-default sections. Adding a pin or section above those limits drops the oldest entry, including IDs absent from the current inventory. A default expanded section with no pins uses no entry.

Test both catalogue consumers independently with their Chromium page suites (`SELECTED_PLUGINS=proxmox` or `portainer`, `COMPONENT_TEST=-page`). Exercise an overlapping click while a write is held, a refused write, source isolation, live Use revocation and regrant, remount, filtered order and focus in narrow light and dark views. Navigate or move focus while a pin reply is held to verify that the newer interaction wins. The staged server/browser tests exercise the production registration and browser reload.

## Format byte readings

Proxmox and Portainer use [`byte-readings.ts`](byte-readings.ts) for the value next to each reading. Import `formatRamBytes` for decimal MB, GB or TB, `formatBinaryBytes` for storage and cumulative counters, and `formatByteRate` for binary bytes per second. Pass the original byte count or rate, not a value already scaled to the chart axis. Each reading picks its own unit; the formatter never changes the chart scale. `null` or invalid readings show a dash, whereas zero is a reading.

For example, `formatRamBytes(312_000_000)` shows `312 MB`; `formatByteRate(1024)` shows `1 KiB/s`. Run `bun test shared/resource-dashboard/byte-readings.test.ts` for unit boundaries and run both plugins’ page tests for their labels and tooltips.

## Share one resource

Call [`useDashboardSend`](resource-send.tsx) once per dashboard. Pass the session pane’s own target. On a standalone dashboard, pass `undefined` to ask the person to choose a session and conversation before the preview. Only sessions in the person’s live workspace list appear; the selected conversation checks Send access separately. The plugin checks source access and formats the summary and reference separately. The [sender](../send-to-agent/README.md) checks conversation access and handles review and submission.

```tsx
const { summaryButton, reference } = useDashboardSend({
    target: sendTarget, source: t("paneTitle"), t,
    scope: t("sendScope", thing), summary: sendContext, available: canShare,
});
```

Render `summaryButton` in the header. In a card keyed by resource ID, render `reference(t("sendNode", node.node))` beside the status. Translate `sendReferenceLabel` with the item as its argument. Use the parent Thing ID for `scope`, never a connection URL. Set `available` to false during refresh or after a failure, and pass `null` for an unavailable summary.

Use [`resourceSharing`](test/reference.ts) to check the exact preview, destination and submitted fields with a stand-in. [`checkCardPreview`](test/reference-browser.ts) checks keyboard focus and the note across live theme changes on a phone and desktop.
