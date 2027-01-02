# Changelog

## [0.5.4] - 2027-01-01

- Disable zoom steps at the document zoom limits and use host spacing in the toolbar.

## [0.5.3] - 2027-01-01

- Turn to any slide while a search is active. The viewer no longer jumps back to the first match.

## [0.5.2] - 2027-01-01

- Read a saved worksheet as bounded CSV or typed JSON rows from Code Mode.

## [0.5.1] - 2026-12-29

- Use the same zoom controls as the map panes while keeping each document’s Fit and reset behaviour.

## [0.5.0] - 2026-12-29

- Version milestone for document previews and structured Office file tools. File support and behaviour are unchanged.

## [0.1.12] - 2026-12-27

- Release old Office code after plugin updates. Word and PowerPoint previews now load their rendering libraries only when needed, outside the main page.

## [0.1.11] - 2026-12-26

- Add an agent guide for `rcarmo.office:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.10] - 2026-12-26

- Cap Code Mode reads and viewer downloads at 32 MiB. Read Office packages from verified entries, with expanded limits per entry and per package.
- Check spreadsheet formats and limit worksheet ranges, merges, ODS repeats and CSV/TSV grids before building tables.
- Refuse worker writes through target symlinks or directory links that redirect a path outside the working folder.

## [0.1.9] - 2026-12-26

- Show progress while opening a document in the Office pane.

## [0.1.8] - 2026-12-26

- Send a reference to the current file, sheet, slide, or selected grid cells from the Office session pane. The preview does not include document text or cell values.

## [0.1.7] - 2026-12-25

- Both document writers now require `overwrite: true` to replace a regular file. They refuse a symbolic link at the destination.
- Check Office ZIP packages before preview or extraction. Limit archives to 4,096 entries, 32 MiB per expanded entry and 128 MiB of declared expanded data in total.

## [0.1.6] - 2026-12-25

- Select All in spreadsheet and delimited-text grids copies the rows currently on screen, excluding the sort controls. Use Show more to include more rows. Presentation outlines also support Select All.

## [0.1.5] - 2026-12-25

- Use shared tab matching when closing Office panes from an agent request. A file-specific request still matches the exact path in each split area.

## [0.1.4] - 2026-12-25

- Share find and zoom controls across Office views. Expose spreadsheet and CSV sort direction to assistive technology and support keyboard navigation of sheet tabs.

## [0.1.3] - 2026-12-24

- Added `rcarmo__office__doc__close` so session agents can close open Office side-panes (all open tabs or tabs matching an optional `path`).

## [0.1.2] - 2026-12-24

- Fixed `.pptx` auto-fit when compressing the pane horizontally by attaching `ResizeObserver` after async slide load mounts the stage element and isolating the fit viewport (`position: absolute; inset: 0`) so canvas width never prevents the container from shrinking.

## [0.1.1] - 2026-12-24

- Fixed `.pptx` slide aspect-ratio distortion when stretching or compressing the viewer pane horizontally by reading intrinsic `<p:sldSz>` dimensions, removing asymmetric flex clamping, and re-fitting/re-rendering via `ResizeObserver`.
- Defaulted `.csv` and `.tsv` files to the **Grid** viewer ahead of raw text/editor modes.

## [0.1.0] - 2026-12-24

- Added `FileViewers` renderers for Word documents (`.docx` via `docx-preview`), spreadsheets (`.xlsx`, `.ods`, `.xls` via `@e965/xlsx`), slide decks (`.pptx` via `pptxviewjs` + `chart.js`), and sortable/filterable delimited grids (`.csv`, `.tsv`).
- Isolated `.docx` rendering inside a sanitized `ShadowRoot` (`adoptedStyleSheets`, `renderAltChunks: false`) and scrubbed unsafe tags, event attributes, and non-`http(s)`/`mailto` links across all viewers.
- Added `rcarmo__office__doc__read`, `rcarmo__office__doc__write_xlsx`, `rcarmo__office__doc__write_docx`, and `rcarmo__office__doc__open` Code Mode tools operating across local and remote `pi-env` machines.
- Registered Office and TSV MIME types in `pi.files` `FileTypes` and added the companion **Office** session side-pane.
