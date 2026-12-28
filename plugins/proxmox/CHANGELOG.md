# Changelog

## [0.2.15] - 2026-12-28

- Remove expired cluster overview entries after a successful check and keep at most 128 recent overviews in memory.

## [0.2.14] - 2026-12-27

- In a guest’s Details, review and associate an existing Pi SSH Machine in the current workspace. Open its native settings after Pi rechecks the guest registration and access.
- Add an SSH host through Pi or open workspace settings when Proxmox cannot supply a guest registration. These actions do not save an association or move a conversation.

## [0.2.13] - 2026-12-27

- Show Send to Agent on standalone resource dashboards. Choose a session and conversation before reviewing the snapshot. Session panes continue to use their own conversation.

## [0.2.12] - 2026-12-27

- Require destructive opt-in before a node downloads a URL into storage.

## [0.2.11] - 2026-12-26

- Require destructive opt-in for guest-agent execution and host-level create options. Keep backup restores separate from ordinary guest creation.
- Send restores through the QEMU or LXC guest API and check the resulting task before reporting success.
- Limit draft connection tests to public addresses. Keep saved LAN connections available to editors and stop local operations when their credential or guardrails change.
- Bound raw request batches by retained response size and total time.

## [0.2.10] - 2026-12-26

- Add an agent guide for `rcarmo.proxmox:agent-guide` in Pi Roam’s built-in Docs.

## [0.2.9] - 2026-12-26

- Choose units per reading: RAM below 1 GB displays in MB, and network and disk rates use the right binary unit per second.
- Plot used root storage on each host in binary byte units rather than as a percentage.

## [0.2.8] - 2026-12-26

- Plot RAM in MB or GB for nodes, VMs and containers. The chart, sample inspector and resource cards show used memory without converting it to a percentage.

## [0.2.7] - 2026-12-26

- Show progress while loading connections or resource history.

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
