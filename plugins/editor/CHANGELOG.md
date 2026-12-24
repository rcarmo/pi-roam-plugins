# Changelog

## [0.1.0] - 2026-12-24

- Added `rcarmo.editor` (#7) contributing an interactive CodeMirror 6 + Shiki **Edit** viewer to `pi.files` (`FileViewers`) plus a companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane`) for extensionless files (`Makefile`, `Dockerfile`, `.env`).
- Mounted CodeMirror 6 inside an open Shadow Root (`adoptedStyleSheets`, zero `<style>` or inline `style=` CSP violations) powered by Pi Roam's shared Shiki tokenizer (`useCodeColors`, 200+ languages) and `@earendil-works/elanor-code-themes` variables.
- Enforced machine RBAC (`placeReachNow`: `Use` required to save; `Read`-only viewers fall back cleanly to read-only buffers) and SHA-256 / `mtimeMs` optimistic concurrency across local and remote SSH `pi-env` machines (**Reload disk** / **Overwrite remote** on concurrent agent edits).
- Added personal preferences under **Your preferences -> Editor** (Vim keybindings via `@replit/codemirror-vim` with `:w` save, font size `12–18px`, tab width `2/4/8`, whitespace markers, and line wrapping) and `rcarmo__editor__open` in Code Mode.
