# Changelog

## [0.2.1] - 2027-01-01

- Keep Save after export, sharing and status. Native diagrams omit the file controls.

## [0.2.0] - 2027-01-01

- Create and mention native Draw.io diagram Things. Edit them in a main tab or pick them in the Draw.io session pane. Saves check the revision; sharing sends only saved identifiers and counts.
- Open diagram files by machine ID or name. The session pane has a machine and file path picker.
- Use `validate` for inline XML. `inspect` and `close` take a saved diagram target.

## [0.1.14] - 2027-01-01

- Path inspections include a revision. Use it to update a saved diagram without overwriting a version that has changed since inspection.

## [0.1.13] - 2027-01-01

- Load the editor through the signed-in page instead of the sandboxed frame requesting its own files, so diagrams open when Pi is reached through Radius or another sign-in proxy.

## [0.1.12] - 2026-12-26

- Add an agent guide for `rcarmo.drawio:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.11] - 2026-12-26

- Create missing folders when writing a diagram from Code Mode. Refuse target symlinks and directory links that redirect a path outside the working folder.

## [0.1.10] - 2026-12-26

- Show progress while opening a diagram or starting its editor.

## [0.1.9] - 2026-12-26

- Preview and send a reference to the current diagram page from a session Draw.io pane.
- Keep the page and draft when switching tabs. Agent close requests skip unsaved diagrams, and reloading after a conflict requires confirmation.

## [0.1.8] - 2026-12-26

- Follow Pi Roam’s light or dark theme in the editor and read-only viewer. Changing the theme keeps the current page and unsaved edits.

## [0.1.7] - 2026-12-25

- Share concurrent requests for the same bundled editor asset and limit how many different assets load at once.

## [0.1.6] - 2026-12-25

- Use shared tab matching when closing diagram panes from an agent request. A file-specific request still matches the exact path in each split area.

## [0.1.5] - 2026-12-25

- Use standard buttons for reload, save, and export, plus a keyboard-operable picker for read-only pages.

## [0.1.4]

- Download a standalone PNG or SVG of the current diagram page. Export works offline and leaves the diagram unchanged, including in read-only previews.

## [0.1.3]

- Open any page of a read-only Draw.io diagram from the **Page** picker above the preview. The picker supports the keyboard and only appears for multi-page diagrams.

## [0.1.2] - 2026-12-24

- Added `rcarmo__drawio__diagram__close` so session agents can close open Draw.io side-panes (all open tabs or tabs matching an optional `path`).

## [0.1.1]

- Bundle the verified Draw.io 31.4.2 client. Enable the plugin without downloading a WAR, setting an environment variable or restarting Pi Roam.
- If the bundle is missing or damaged, the editor asks you to reinstall or update the plugin. Files Source and Code Mode remain available.

## [0.1.0]

- Open and save `.drawio`, `.dio`, `.drawio.svg` and `.dio.svg` from Files with a separately provisioned local Draw.io editor.
- Open diagrams read-only if you can read the file but do not have Use on its machine. Saves refuse stale revisions.
- Validate, inspect, write and open diagrams from Code Mode.
