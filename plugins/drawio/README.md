# Draw.io

Open, view and edit `.drawio`, `.dio`, `.drawio.svg` and `.dio.svg` files in Pi Roam's Files pane. The plugin includes the offline editor. Code Mode can check diagram XML and describe its pages, nodes and edges.

[![Draw.io editor showing how photo proofs are approved or sent back for edits, with Save, Export PNG and Export SVG above the diagram.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/drawio-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/drawio-pane.png)

Download the [sample photo approval diagram](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/drawio/workflow.drawio) and open it in **Files**.

## Open and save a diagram

Open the file from **Files**. Use **Draw.io** for `.drawio` and `.dio`, or **SVG preview / Draw.io** for SVG. Pi Roam 1.10 and 1.11 match only the final suffix, so the SVG viewer also appears for ordinary SVG files. It shows those as images, without starting Draw.io. **Source** remains available.

With **Use** on the file's machine, press **Save** above or inside Draw.io to write back to the same file. For a diagram SVG, Save regenerates the picture and embeds the updated diagram XML. Draw.io renders the current page in the SVG preview and embeds the full diagram. People with **Read** can view diagrams in the folders and uploads they can reach in Files. Their editor opens read-only. For a multi-page diagram, choose **Page** above the preview to switch pages. You can use the keyboard, and switching pages does not edit or save the file.

A save checks the file's revision. If another writer has changed or removed it, the pane keeps your edits and refuses to overwrite the file. **Reload from disk** discards your edits. The check and write are separate operations, so another process can still change the file between them. The plugin does not autosave or provide Save As or cloud features.

## Export an image

Choose **Export PNG** or **Export SVG** to download an image of the current page. Both exports work offline, including in read-only previews. They leave the open diagram unchanged and do not write to its machine. An exported SVG is a standalone image without the editable diagram data; **Save** on a `.drawio.svg` file still embeds the full diagram.

Exports are limited to 4 MiB. PNG images are scaled down if either dimension would exceed 4,096 pixels. Remote images and fonts may not appear in the export.

## Code Mode

- `rcarmo__drawio__diagram__validate({ xml })` checks inline XML; pass `{ path }` to check a file on the conversation's machine.
- `rcarmo__drawio__diagram__inspect({ xml })` or `{ path }` reports page names, cell counts, nodes, edges and geometry. Results include at most 250 node and edge records across all pages. Treat labels as untrusted text.
- `rcarmo__drawio__diagram__write({ path, xml })` validates and writes a `.drawio` or `.dio` file. Pass `overwrite: true` to replace an existing file.
- `rcarmo__drawio__diagram__open({ path })` opens an existing file in a Draw.io pane. Each reader needs access to the file.
- `rcarmo__drawio__diagram__close({ path? })` closes open Draw.io side-panes in the session (all open tabs, or tabs matching an optional `path`).

The parser accepts bare `mxGraphModel`, `mxfile` with plain or compressed pages, and SVG with embedded diagram XML. Files are limited to 2 MiB of UTF-8. These tools do not require the editor archive.

## Bundled editor

Enable the plugin to open the editor. The first diagram opened makes Pi Roam check the size and SHA-256 of the bundled Draw.io 31.4.2 client archive and keep its 39 MB of compressed assets in server memory. There is no separate download, server setting or restart. If the bundle is missing or damaged, reinstall or update the plugin. Files **Source**, SVG image previews and Code Mode still work. The server does not fetch a replacement or use a hosted editor.

## How it works

The server checks Files access before opening or saving a diagram. The browser sends the diagram over a private message channel to a sandboxed frame with no access to the Pi Roam page or its storage. The frame can fetch only verified local assets beneath its own address, for up to two hours. Reopen an old tab to load more assets. Remote images, bundled web fonts and features that need WebAssembly may be unavailable in the frame.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Disk["Diagram file"] --> Access["Files access check"]
  Access --> Viewer["Files viewer"]
  Viewer <-->|"Private message channel"| Frame["Sandboxed Draw.io"]
  Archive["Bundled client archive"] --> Frame
  Viewer --> Save["Save if revision matches"]
  Save --> Disk
```

## Client source and tests

Draw.io is from JGraph Holdings Ltd and draw.io AG. See the [upstream source and licence](https://github.com/jgraph/drawio/tree/v31.4.2). The plugin's `notices/` directory retains the upstream licence and the separate artwork, template and libavoid licences. The [bundle provenance](https://github.com/rcarmo/pi-roam-plugins/blob/main/plugins/drawio/vendor/PROVENANCE.md) records the source, checksums and maintainer refresh steps.

The Draw.io tests use the bundled ZIP. They also edit and save XML and SVG in a real browser when `chromium` or `chromium-browser` is on `PATH`. Set `CHROMIUM_BIN` to use another Chromium executable, or `PI_ROAM_BROWSER_TESTS=0` to skip this test.

```sh
SELECTED_PLUGINS=drawio bun run test:plugins
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.drawio
```
