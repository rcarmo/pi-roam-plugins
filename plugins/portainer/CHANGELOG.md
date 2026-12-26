# Changelog

## [0.2.4] - 2026-12-26

- Send a reference to one Docker host, stack, container or disk usage category from its card. The header still shares host status and counts.

## [0.2.3] - 2026-12-26

- Share a preview of the selected Docker host’s status and known container counts from the session pane.

## [0.2.2] - 2026-12-26

- Hover over a relative time or focus it with the keyboard to see the exact local date and time. Elanor tooltips also label the section, paging and settings icons.

## [0.2.1] - 2026-12-25

- Use smaller text for resource cards, readings and status in the session pane. The full dashboard and controls keep their existing sizes.

## [0.2.0] - 2026-12-25

- Show Docker environments as host cards. Filter hosts, Compose stacks, containers and disk usage separately. Expand one running container for a timestamped Docker stats snapshot.
- Show a successful test with no visible environments separately from a failed test. Scope live inventory and storage to the selected host, and retain the prior inventory on a failed refresh.
- Refresh the visible dashboard in place. Preferences set the minutes per hour of scale or turn off automatic refresh.

## [0.1.4] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.1.3] - 2026-12-25

- Use labelled endpoint and API key fields. Connection checks and secret rotation are unchanged.

## [0.1.2] - 2026-12-25

- Use Pi Roam’s search field for containers. Dashboard cards distinguish unavailable readings from zero counts and show connection status as text.

## [0.1.1] - 2026-12-25

- Share the endpoint and environment picker with Proxmox. Long environment names no longer push toolbar actions outside narrow panes.

## [0.1.0] - 2026-12-24

- Add workspace-inheritable Portainer endpoints with vault-backed API keys, a connection test, and separate **Use** and **Edit** permissions. New endpoints verify TLS certificates and are read-only by default.
- Add 42 server-side workflows for Docker environments, Compose stacks, containers (including standalone `container.upgrade` with rollback on failed start), images, networks, and volumes. Code Mode tools support progressive discovery and bounded raw API requests.
- Add a Portainer dashboard and session pane with environment switching, Compose stack listing, and container filters. Agents can open and close the pane. **Your preferences → Portainer** controls pane visibility and the default container filter.
