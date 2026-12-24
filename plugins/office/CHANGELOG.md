# Changelog

## [0.1.0] - 2026-12-24

- Added `FileViewers` renderers for Word documents (`.docx` via `docx-preview`), spreadsheets (`.xlsx`, `.ods`, `.xls` via `@e965/xlsx`), slide decks (`.pptx` via `pptxviewjs` + `chart.js`), and sortable/filterable delimited grids (`.csv`, `.tsv`).
- Isolated `.docx` rendering inside a sanitized `ShadowRoot` (`adoptedStyleSheets`, `renderAltChunks: false`) and scrubbed unsafe tags, event attributes, and non-`http(s)`/`mailto` links across all viewers.
- Added `rcarmo__office__doc__read`, `rcarmo__office__doc__write_xlsx`, `rcarmo__office__doc__write_docx`, and `rcarmo__office__doc__open` Code Mode tools operating across local and remote `pi-env` machines.
- Registered Office and TSV MIME types in `pi.files` `FileTypes` and added the companion **Office** session side-pane.
