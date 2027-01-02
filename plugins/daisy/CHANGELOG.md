# Changelog

## [1.2.1] - 2027-01-01

- Show scan progress, cancellation and errors next to the toolbar instead of below the chart.

## [1.2.0] - 2026-12-30

- Use **Files and folders** to find and select individual files, folders and links in a scan, including entries too small to draw. Filter by name or page through the results without losing focus when the last page is short.
- Show individual files in GNU `du` results and report allocated bytes without rounding each entry up to a KiB. Warn when only folders or partial results are available.
- Keep completed totals if file type checks stall or a folder-only retry returns partial results. Warn about hard-link aliases omitted by `du`.
- Refuse ambiguous POSIX paths in folder suggestions and scans, including aliases. Skip ambiguous child names and warn that a walk can miss names that are not valid UTF-8.
- Put the selectable path below the chart instructions and add **Open in Ghostty** beside it. Keep the toolbar actions, breadcrumbs and path sharing.

## [1.1.0] - 2026-12-30

- Add **Include Pi files** to **Scan setup → Advanced scan options** (and `includePiFiles` to the agent scan tool), off by default. When on, Pi Roam's managed folders are scanned and shown like any other folder — including as the scan root — instead of being skipped and refused. Live updates for these folders, their parents, subfolders and aliases use polling only.
- Add **Respect .gitignore files** to **Scan setup → Advanced scan options** (and `gitignore` to the agent scan tool). It skips what `.gitignore` files in the scanned folder ignore, with git's pattern rules, and always uses the walk so ignored entries are excluded from the total; sizes are apparent and it cannot combine with **Stay on one filesystem**. Daisy skips whole rule files that exceed the scan limits and warns you.
- Report capacity and free space on Windows drive-letter folders via PowerShell `Get-PSDrive`, with a plain warning when it cannot answer or the folder is on a network (UNC) path. A failed or timed-out PowerShell probe keeps the scan result. A POSIX walk now asks `df` for capacity too.
- Correct command timeouts for `du`, `df` and PowerShell.
- Explain how Daisy counts space: walk results warn that apparent sizes count every hard link and the full length of sparse files, with clones, reflinks and snapshots not distinguished, so the total can exceed allocated space. The README documents how `du` counts the same cases.

## [1.0.0] - 2026-12-29

- Use one **Folder to scan** field for suggestions and direct paths. It replaces the Home, Root and Browse folders buttons. Selecting a match changes the draft without scanning.
- Move Files and Ghostty to the toolbar beside Rescan. Use the chat icon before the current path to review and share it.

## [0.1.4] - 2026-12-29

- Use the shared workspace typeahead for **Folder to scan**. Matches stay on the selected machine; picking a folder does not start a scan.


## [0.1.3] - 2026-12-29

- Browse with Pi Roam’s folder picker and reuse the dashboard’s scan and freshness controls.
- Outline the pointed-at segment and remove the viewer roster and presenter line.
- Post the current path and scan reference to chat. Open its folder in Ghostty when Webterm is active.


## [0.1.2] - 2026-12-29

- Put the sunburst directly below a compact toolbar. Move folder and Follow controls into **Scan setup**, and move scan details and actions beside the chart or below it on narrow panes.
- Keep chart bounds and scroll position stable during drill-down and shared-view updates. Show each scan warning once.
- Give each top-level branch a consistent Elanor hue and shade its descendants by depth.

## [0.1.1] - 2026-12-29

- Use native machine and preference controls. Keep the main scan actions in the toolbar and group advanced scan options separately.
- Keep folder and scan option edits local until applied. Report refused shared-view updates and cancellations. Keep a reviewed Send to Agent preview on its original scan during a live refresh.
- Derive chart fills and outlines from Elanor’s active palette. A segment keeps its colour role when its size or position changes.
- Replace the in-pane segment list with **Open in Files** for the current folder. The agent’s segment tools are unchanged.
- Click the centre of the sunburst to go up one level. Keep keyboard focus after zooming, label the zoom percentage against its actual denominator and distinguish partial totals from truncated detail. Draw a full ring when a single segment fills it.

## [0.1.0] - 2026-12-29

- Add Daisy: a storage sunburst pane that scans This device and every machine Pi Roam can connect to (SSH, Radius, Hydra and future machine kinds) with compatible GNU `du` for allocated sizes or a bounded walk for apparent sizes. Managed Pi paths are excluded.
- Add read-only agent tools to list scan targets and summarise storage use, plus pane open and close.
- Extract the sunburst chart as a reusable shared component (`shared/sunburst`) with a pure layout API, adapted from rcarmo/daisy.
- Optional live updates watch eligible folders on This device or poll the machine while an authorised pane is visible. Snapshots and update leases stay in their originating workspace.
- Multiplayer panes: presence chips show who is in the session and which segment they selected, with peer outlines on the chart; a shared view (machine, folder, zoom, selection) can be followed or presented, revision-checked and redacted per viewer by machine access.
- Segment consistency for agents: scans are snapshots with a `scanId`; `rcarmo__daisy__storage__segments` and `rcarmo__daisy__storage__segment` list and describe the same segment ids, paths and sizes the pane shows, with deltas against the previous snapshot. The pane can ask the agent about the selected segment.
- Pane segment explorer with search, sorting, copy-path, changed-segment highlighting and keyboard navigation.
