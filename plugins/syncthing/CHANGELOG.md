# Syncthing changes

## [0.2.1] - 2027-01-01

- Show progress in the existing Refresh button and add a tooltip to Settings.

## [0.2.0] - 2026-12-29

Still experimental.

- Pairing requests and folder offers reach the owner’s Inbox, where they can be reviewed with the pane’s steps. A long daemon outage raises one alert.
- Start, stop and restart the daemon from preferences, the pane and Inbox. A stopped daemon stays stopped until started.
- Agents can request time-limited inspect or operate access through Inbox, then inspect sync status, pause and resume, and propose pairings, shares, removals, retention changes, daemon restarts and version restores. Each significant change needs its own owner approval, shows every detail in labelled rows, and runs once, only if its target and the session’s grant are unchanged.
- Restore a retained version to a new file without replacing anything. The copy is checked before it appears.
- Preferences list sessions with agent access, with Revoke, and recent agent changes, reviewed or direct. Directory lists stop at 500 subdirectories and say when more exist.

## [0.1.0] - 2026-12-29

The first experimental release.

- Start a private Syncthing 2 daemon with the plugin and keep its identity across restarts.
- Pair devices, review incoming folders and choose directories before sharing, pausing or removing them from the session pane.
- Set trash can, simple or staggered retention per folder. Manage discovery, relays, port mapping and transfer limits in preferences.
