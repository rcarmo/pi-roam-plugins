# Changelog

## [1.2.5] - 2027-01-02

- Place Send to Agent and Refresh before settings in both dashboards. The empty session pane keeps setup guidance without repeating the tab title.

## [1.2.4] - 2027-01-01

- Standalone upgrades copy the inspected container settings and verify the pulled image ID and existing mount sources before starting the replacement.
- Keep the original when readiness cannot be verified or a response is lost. Roll back confirmed failures without forcing removal or deleting volumes.

## [1.2.3] - 2027-01-01

- Stage the API key without a probe in New. Test saved connections and manage the HTTPS certificate setting in Preferences.
- Show the exact card target and one sandbox image source at a time in native Machine intake. Keep the existing transport requirements.

## [1.2.2] - 2027-01-01

- Document how agents request a person-reviewed Machine or sandbox and verify its Work grant.

## [1.2.1] - 2026-12-31

- Use working API keys saved by older Portainer versions when making a Machine, without re-entering the key. If Pi cannot unlock the key, Machine setup points to Vault or endpoint Settings before contacting Portainer.
- Reload dashboard inventory after connection changes and clear inventory from the old connection. A failed refresh on the same connection reports the failure and keeps the last sample.

## [1.2.0] - 2026-12-31

- Show every saved-source check that blocks the Docker host picker, with a link to endpoint Settings and a retry.
- Keep Machines without an expiration. Generic removal detaches Pi Roam without stopping or deleting Docker containers. The former sandbox records and audit history are retained; access already held at upgrade stays held.
- Offer a person-only **Remove Portainer Machine** confirmation in Machine Settings. Keep the container by default. After a fresh review and confirmed detach, optionally stop and delete the exact container without deleting volumes. The outcome stays in personal Portainer preferences.
- Record creation details and the verified image and runtime profile. Failed setup rolls back only an exact container created by that Make. Pi Roam does not retry uncertain outcomes.

- Pick a Docker host, local image or prepared container by name when making a Portainer Machine. Host and container cards open the native form with their target selected. Manual entry remains available.
- Save personal sandbox image templates under Your preferences → Portainer. The sandbox form shows the selected full reference without pulling or preparing it.

## [1.1.1] - 2026-12-31

- Fix updates that left Portainer pending. Existing sandboxes and their audit history are retained.

## [1.1.0] - 2026-12-30

- Create disposable sandbox Machines through Portainer: pick a source, Docker environment and an image already on the host, review the desired CPU, RAM, PID and storage limits with a generated Compose audit copy, and Pi Roam provisions, verifies and enrols the container. Sandboxes have no network by default, expire and are deleted automatically, and are removed with their Machine. Egress and privileged Docker-in-Docker are people-only per-sandbox opt-ins with a confirm step; quotas count unresolved teardowns per verified Docker Engine, even across replacement sources. Cleanup checks the reviewed Docker host and never deletes a container based only on its labels. If the original source is removed, read-only reconciliation can confirm absence through an administrator connection to the same host. Enrolled container Machines are unchanged.

## [1.0.0] - 2026-12-29

- Mark the Docker inventory dashboard and permission-checked management tools as the 1.0 release.

## [0.3.2] - 2026-12-28

- The dashboard and session pane share matching inventory and container snapshot requests.

## [0.3.1] - 2026-12-28

- Keep Docker hosts and each environment’s resource sections collapsed or expanded, and pin hosts and containers above other matching cards.

## [0.3.0] - 2026-12-27

- Enrol a dedicated Linux container as a Pi Roam Machine for Files and agent execution. Requires verified Portainer HTTPS and a direct, mutually authenticated Docker connection over HTTP/1.1 only. The dashboard and existing endpoint permissions are unchanged.

## [0.2.10] - 2026-12-27

- Show Send to Agent on standalone resource dashboards. Choose a session and conversation before reviewing the snapshot. Session panes continue to use their own conversation.

## [0.2.9] - 2026-12-26

- Require destructive opt-in for container execution.
- Limit draft connection tests to public addresses. Keep saved LAN connections available to editors and stop local operations when their credential or guardrails change.
- Bound raw request batches by retained response size and total time.

## [0.2.8] - 2026-12-26

- Show environment variable names without their values in agent responses. Withhold authored stack files and omit the environment from diagnostic Compose previews, while retaining the original inputs for redeploys.

## [0.2.7] - 2026-12-26

- Add an agent guide for `rcarmo.portainer:agent-guide` in Pi Roam’s built-in Docs.

## [0.2.6] - 2026-12-26

- Show RAM in decimal MB or GB, and disk usage and cumulative I/O in matching binary units across the dashboard.

## [0.2.5] - 2026-12-26

- Show progress while loading connections or host details.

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
