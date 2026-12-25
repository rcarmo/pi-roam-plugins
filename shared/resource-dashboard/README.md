# Resource dashboard

`ResourceSection` owns an independent SearchField, match count, collapse and pagination. Give it translated labels, the current list, a function that exposes searchable terms, and a renderer using `ResourceCard`. Pass `loading` for an initial load and `unavailable` for a refused or offline source; neither should look like a valid empty inventory. The parent owns permissions, data reads and actions and can reset the page when an extra filter changes.

`Freshness` shows a server-supplied timestamp as a relative age, with an exact time on hover. The consumer supplies the words and optionally a stale threshold. Keep snapshot age separate from live readings or chart samples.

Used by the Proxmox and Portainer cluster/endpoint pages and session panes. Both imports are web-only. Stage the catalog root with `shared/` in tests.
