# Changelog

## [0.1.14] - 2027-01-01

- Use compact host controls for the preview toolbar, including Fit, Watch, Reload and Open in new tab.

## [0.1.13] - 2026-12-29

- Show a file or directory opened by an agent in the named Viewer tab if you can read it. Agent reloads reach the open pane and leave other named tabs alone.

## [0.1.12] - 2026-12-26

- Add an agent guide for `rcarmo.viewer:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.11] - 2026-12-26

- Paths and suggestions in the workspace picker use a monospace font again.

## [0.1.10] - 2026-12-26

- The workspace file picker uses the same compact search field and **Open** button as Editor. Keyboard navigation keeps the selected match in view.

## [0.1.9] - 2026-12-26

- Restrict HTML scene relative assets to an extension allowlist and refuse dotfiles and secret-looking names, including through symlinks.

## [0.1.8] - 2026-12-26

- Show progress while loading a preview. Waiting for a file that has not been created stays a separate state.

## [0.1.7] - 2026-12-26

- Send the current Viewer file or directory reference to the session. The preview omits file contents, directory entries, and preview links.

## [0.1.6] - 2026-12-25

- Keep HTML scenes sandboxed when opened in a new tab. Preview links expire after two hours. Reload to renew them.
- Limit non-HTML links to the selected file. HTML scenes can still load files from their directory and its subdirectories. Keep scene assets in a dedicated directory.
- Limit glTF and PLY processing and wait for each watch request to finish before starting the next.

## [0.1.5] - 2026-12-25

- Select All in text and Markdown previews copies the current file content without copying controls or neighbouring panes. Loading a directory no longer shows an empty-directory message before the listing arrives.

## [0.1.4] - 2026-12-25

- Use shared tab matching when closing Viewer panes from an agent request. A targeted request still matches by Viewer slot.

## [0.1.3] - 2026-12-25

- Use Pi Roam search for directory entries and a common backdrop picker in both viewer toolbars. The backdrop preference uses a standard settings row.

## [0.1.2] - 2026-12-24

- Added the same workspace file finder as Editor, with fuzzy matches, highlighted suggestions, and keyboard directory completion on local or SSH machines. **Open** still accepts a typed file, folder, or future output path.

## [0.1.1] - 2026-12-24

- Added `rcarmo__viewer__view__close` so session agents can close all Viewer tabs, or the tab for an exact named slot.

## [0.1.0] - 2026-12-24

- Added `Vector` (`.svg`), `3D model` (`.stl`, `.step`, `.stp`, `.p21`, `.iges`, `.igs`, `.glb`, `.gltf`, `.obj`, `.ply`), and `Interactive` (`.html`, `.htm`, `.xhtml`) viewers to `pi.files` (`FileViewers` and `FileTypes`).
- Added lazy `stepwright` WebAssembly B-Rep tessellation and a single-VBO WebGL2 CAD viewport (with 2D Canvas fallback, **Wire**, **Spin**, **Reset**, solid/triangle counts, and `W×H×D` bounding dimensions).
- Added capability-confined HTML scene serving (`/x/rcarmo.viewer/frame/:token/*`) in an opaque-origin sandboxed iframe with offline vendored `three@0.188.0` ES modules (`./_vendor/three/three.module.js` and `./_vendor/three/addons.js`).
- Added the splittable **Viewer** side-pane (`~side/rcarmo.viewer.pane`) with live `mtime`/`size` **Watch** auto-reload, **Waiting for file…** pending state, filtered directory pinboard, `Your preferences -> Viewer`, and `rcarmo__viewer__view__*` Code Mode tools (`open`, `files`, `reload`, `vendor`).
