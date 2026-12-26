# Changelog

## [0.2.6] - 2026-12-26

- Send a reference to one node, QEMU VM, LXC container or storage pool from its card. The header still shares cluster totals.

## [0.2.5] - 2026-12-26

- Share the selected cluster’s aggregate readings from the session pane without sending cluster or guest names.

## [0.2.4] - 2026-12-26

- Hover over a relative time or focus it with the keyboard to see the exact local date and time. Elanor tooltips also label the section, paging and settings icons.

## [0.2.3] - 2026-12-25

- Use smaller text for resource cards, readings and status in the session pane. The full dashboard and controls keep their existing sizes.

## [0.2.2] - 2026-12-25

- Refresh visible inventory and charts in place at a rate proportional to the selected Hour, Day or Week window. Set the minutes per hour or disable auto-refresh in **Your preferences → Proxmox**.

## [0.2.1] - 2026-12-25

- Show a high-contrast guide and sample marker as soon as the pointer enters a chart. Missing buckets show the guide without a marker.
- Use the System meters palette for CPU, RAM, storage, I/O and network charts in both themes.

## [0.2.0] - 2026-12-25

- Filter nodes, guests and storage independently in the session pane and cluster page. Collapse sections or page through matching cards.
- Compare CPU, RAM and root disk history across online nodes. Expand one VM or container for CPU, RAM, disk I/O and network charts.
- Inspect individual chart samples by hovering, tapping or using the arrow keys. The charts and tooltips follow the Pi theme.
- Show the inventory age and the latest chart sample separately. A failed refresh keeps the last successful inventory visible.

## [0.1.4] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.1.3] - 2026-12-25

- Use labelled address and token fields. Connection checks and secret rotation are unchanged.

## [0.1.2] - 2026-12-25

- Use Pi Roam’s search field for guests. Dashboard cards distinguish unavailable readings from zero counts and show connection status as text.

## [0.1.1] - 2026-12-25

- Share the cluster and CPU history node picker with Portainer. Selection and refresh behaviour are unchanged.

## [0.1.0] - 2026-12-24

- Add workspace-inheritable Proxmox clusters with vault-backed tokens, a connection test, and separate **Use** and **Edit** permissions. New clusters verify TLS certificates and are read-only by default.
- Add 59 server-side workflows for cluster inspection, QEMU VMs, LXC containers, guest agents, storage, backups, snapshots, tasks, and metrics. Code Mode tools support progressive discovery and bounded raw API requests.
- Add a cluster dashboard and a session pane with guest filters and node CPU history. Agents can open and close the pane. **Your preferences → Proxmox** controls pane visibility and the default history timeframe.
