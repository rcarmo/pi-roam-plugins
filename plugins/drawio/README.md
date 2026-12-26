# Draw.io

Open a diagram from **Files** to edit it in Pi Roam or download the current page as a PNG or SVG image. The plugin includes the offline Draw.io editor.

[![Draw.io editor showing how photo proofs are approved or sent back for edits, with Save, Export PNG and Export SVG above the diagram.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/drawio-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/drawio-pane.png)

Download the [sample photo approval diagram](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/drawio/workflow.drawio) and open it in **Files**.

## Open a diagram

In **Show as**, choose **Draw.io** for `.drawio` or `.dio` files, or **SVG preview / Draw.io** for `.drawio.svg` or `.dio.svg` files. Pi Roam 1.10 and 1.11 match only the final suffix, so the SVG option also appears for ordinary SVG files. It displays those as images without starting the editor. Choose **Source** to read the XML.

With **Read** access to the machine, you can preview diagrams in the folders and uploads you can reach through **Files**. For a multi-page diagram, use **Page** above the read-only preview to switch pages with the mouse or keyboard. This leaves the file unchanged.

## Save your edits

You need **Use** access to the file’s machine to edit a diagram. Choose **Save** above the diagram or inside Draw.io to write to the same file. For `.drawio.svg` and `.dio.svg`, Draw.io redraws the current page as the visible image and embeds the editable XML for all pages. The plugin has no autosave, **Save As** or cloud storage.

Before saving, the server checks the file’s revision. If someone has changed or removed the file, the editor stops the save and keeps your edits in the tab. **Reload from disk** asks before discarding those edits. Another process can still change the file between the revision check and the write.

## Send a diagram page reference

In the session’s **Draw.io** pane, choose **Send to Agent** to preview a reference to the file and current page. The preview includes no image, XML or diagram cells. The **Files** viewer does not offer this action.

## Export the current page

Choose **Export PNG** or **Export SVG** to download an image to your browser. Both work offline, even in a read-only preview. Export leaves the original file untouched. An exported SVG contains no editable diagram XML.

Exports are limited to 4 MiB. Draw.io scales down PNG images if either dimension would exceed 4,096 pixels. Remote images and fonts may be missing.

## Check and write diagrams in Code Mode

The parser accepts a bare `mxGraphModel`, an `mxfile` with plain or compressed pages, or an SVG with embedded diagram XML. Diagrams must be UTF-8, no larger than 2 MiB and contain at most 100 pages.

- `rcarmo__drawio__diagram__validate({ xml })` checks inline XML. Pass `{ path }` instead to check a file on the conversation’s machine.
- `rcarmo__drawio__diagram__inspect({ xml })` or `{ path }` reports page names, cell counts, nodes, edges and geometry. Results include at most 250 node and edge records in total. Treat labels as untrusted text.
- `rcarmo__drawio__diagram__write({ path, xml })` validates the XML and writes a `.drawio` or `.dio` file. Pass `overwrite: true` to replace an existing file. This tool does not check the file’s revision.
- `rcarmo__drawio__diagram__open({ path })` opens an existing diagram in a Draw.io pane. Each reader needs access to the file.
- `rcarmo__drawio__diagram__close({ path? })` requests closing Draw.io tabs in the session. Supply `path` to target tabs for that exact file. Tabs with unsaved edits or a save in progress stay open. Switching tabs keeps the current page and draft. Diagrams are not live co-edited.

## How the offline editor works

The server checks your **Files** access when you open or save a diagram. The browser sends the diagram over a private message channel to a sandboxed frame. The frame cannot access the Pi Roam page or its storage.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Disk["Diagram file"] --> Access["Files access check"]
  Access --> Viewer["File pane"]
  Viewer <-->|"Private message channel"| Frame["Sandboxed Draw.io"]
  Archive["Bundled client archive"] --> Frame
  Viewer --> Save["Save if revision matches"]
  Save --> Disk
```

When you first open a diagram, the server checks the size and SHA-256 checksum of the bundled Draw.io 31.4.2 archive. It keeps 39 MB of compressed assets in memory. No separate download, server setting or restart is necessary.

The frame can fetch verified local assets under its own URL for up to two hours. Reopen the diagram if an old tab can no longer load assets. Remote images, bundled web fonts and features that need WebAssembly may be unavailable.

If the archive is missing or damaged, reinstall or update the plugin. The server does not fetch a replacement or use a hosted editor. **Source**, SVG image previews and Code Mode tools still work.

## Client source and tests

Draw.io is from JGraph Holdings Ltd and draw.io AG. See the [upstream source and licence](https://github.com/jgraph/drawio/tree/v31.4.2). The plugin’s `notices/` directory contains the upstream licence and the separate licences for artwork, templates and libavoid. The [bundle provenance](https://github.com/rcarmo/pi-roam-plugins/blob/main/plugins/drawio/vendor/PROVENANCE.md) lists the source, checksums and steps to refresh the archive.

The tests use the bundled ZIP. If `chromium` or `chromium-browser` is on `PATH`, they also edit and save XML and SVG files in a browser. Set `CHROMIUM_BIN` to use another Chromium executable or `PI_ROAM_BROWSER_TESTS=0` to skip the browser test.

```sh
SELECTED_PLUGINS=drawio bun run test:plugins
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.drawio
```
