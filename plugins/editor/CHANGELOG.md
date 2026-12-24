# Changelog

## [0.2.1] - 2026-12-24

- Fixed full-pane height layout when switching a `pi.files` File tab to **Edit** (`[data-files-shown="rcarmo.editor.edit"]`): promoted `.sheetBody` and its active viewer wrapper `<div>` to a `flex: 1 1 0` column and anchored the Shadow-DOM CodeMirror container with `position: absolute; inset: 0` so the editor fills 100% of the pane above the footer without double scrollbars.

## [0.2.0] - 2026-12-24

- Added workspace fuzzy file typeahead (`EditorService.findFiles` + `WorkspaceSearchPool`) to the **Editor** pane's path input, backed by a 90s-lingering `pi-env` `openFileSearch` in-memory index, `/dir/prefix` & `~/dir/prefix` step completion, `140 ms` adaptive debouncing, `AbortController` cancellation, 0ms optimistic narrowing, and a 64-entry LRU query cache.
- Added inline **Wrap** (`EditorLineWrapPreference`) and **Vim** (`EditorVimPreference`) toggle buttons directly in the editor toolbar so line wrapping and modal Vim editing can be switched in one click without opening Preferences.

## [0.1.0] - 2026-12-24

- Added `rcarmo.editor` (#7) contributing an interactive CodeMirror 6 + Shiki **Edit** viewer to `pi.files` (`FileViewers`) plus a companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane`) for extensionless files (`Makefile`, `Dockerfile`, `.env`).
- Mounted CodeMirror 6 inside an open Shadow Root (`adoptedStyleSheets`, zero `<style>` or inline `style=` CSP violations) powered by Pi Roam's shared Shiki tokenizer (`useCodeColors`, 200+ languages) and `@earendil-works/elanor-code-themes` variables.
- Enforced machine RBAC (`placeReachNow`: `Use` required to save; `Read`-only viewers fall back cleanly to read-only buffers) and SHA-256 / `mtimeMs` optimistic concurrency across local and remote SSH `pi-env` machines (**Reload disk** / **Overwrite remote** on concurrent agent edits).
- Added personal preferences under **Your preferences -> Editor** (Vim keybindings via `@replit/codemirror-vim` with `:w` save, font size `12–18px`, tab width `2/4/8`, whitespace markers, and line wrapping) and `rcarmo__editor__open` in Code Mode.
