# Draw.io

Create a Draw.io diagram Thing in a workspace or edit a diagram file in Pi Roam. Both use the same offline Draw.io editor and can export the current page as PNG or SVG.

[![Draw.io editor showing how photo proofs are approved or sent back for edits, with Save, Export PNG and Export SVG above the diagram.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/drawio-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/drawio-pane.png)

Download the [sample photo approval diagram](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/drawio/workflow.drawio), add it to a workspace folder and open it in **Files**. If it opens in another view, choose **Show as → Draw.io**. Choose **Export PNG** to download the current page as an image; export leaves the file unchanged and works with **Read** access. Editing and **Save** need **Use** access to the machine.

## Work on a diagram Thing

In a session or project, choose **+ New → Draw.io diagram** to start with a blank diagram. Open it in its own tab or choose it in the **Draw.io** session pane. Use **New Draw.io diagram** in the pane to create a blank diagram in that session. Things use Pi Roam’s **Read** and **Write** permissions, not machine access.

Choose **Save** to commit a revision. Clean views load new saved revisions. If a revision changes while you edit, the next save refuses and keeps your draft. **Reload saved diagram** asks before discarding it. If access changes while a session pane is open, it hides the affected editor. An unsaved draft stays in the pane and returns if Write is restored. **Send to Agent** previews only the saved Thing ID, revision and page, node and edge counts.

## Open a diagram file

In **Show as**, choose **Draw.io** for `.drawio` or `.dio` files, or **SVG preview / Draw.io** for `.drawio.svg` or `.dio.svg` files. Pi Roam 1.10 and 1.11 match only the final suffix, so the SVG option also appears for ordinary SVG files. It displays those as images without starting the editor. Choose **Source** to read the XML.

In the Draw.io session pane, choose the machine and enter a file path. Relative paths use the conversation’s folder only on that machine. On another machine, use a full or `~/` path. Changing the picker does not retarget an open diagram.

With **Read** access to the machine, you can preview diagrams in the folders and uploads you can reach through **Files**. For a multi-page diagram, use **Page** above the read-only preview to switch pages with the mouse or keyboard. This leaves the file unchanged.

## Save your edits

You need **Use** access to the file’s machine to edit a diagram. Choose **Save** above the diagram or inside Draw.io to write to the same file. For `.drawio.svg` and `.dio.svg`, Draw.io redraws the current page as the visible image and embeds the editable XML for all pages. The plugin has no autosave, **Save As** or cloud storage.

Before saving, the server checks the file’s revision. If someone has changed or removed the file, the editor stops the save and keeps your edits in the tab. **Reload from disk** asks before discarding those edits. Another process can still change the file between the revision check and the write.

## Send a diagram page reference

In the session’s **Draw.io** pane, choose **Send to Agent** to preview a reference to the file and current page. If the tab has unsaved edits, the preview says so. It includes no image, XML or diagram cells. The **Files** viewer does not offer this action.

## Export the current page

Choose **Export PNG** or **Export SVG** to download an image to your browser. Both work offline, even in a read-only preview. Export leaves the original file untouched. An exported SVG contains no editable diagram XML.

Exports are limited to 4 MiB. Draw.io scales down PNG images if either dimension would exceed 4,096 pixels. Remote images and fonts may be missing.

## Check and write diagrams in Code Mode

For an existing file, inspect it by path and pass its returned `revision` as `expectedRevision` to `write`. A changed or missing file is refused. This check cannot lock out another process between the last read and write.

Call `rcarmo__drawio__diagram__make({})` to make a native blank Thing. Pass `diagram` instead of `path` to the other tools. Thing writes always require `expectedRevision` and Write.

The parser accepts a bare `mxGraphModel`, an `mxfile` with plain or compressed pages, or an SVG with embedded diagram XML. Diagrams must be UTF-8, no larger than 2 MiB and contain at most 100 pages.

- `rcarmo__drawio__diagram__validate({ xml })` checks inline XML. Pass `{ path }` instead to check a file on the conversation’s machine.
- `rcarmo__drawio__diagram__inspect({ diagram })`, `{ path }` or `{ xml }` reports page names, cell counts, nodes, edges and geometry. Only saved targets include a revision. Results include at most 250 node and edge records in total. Treat labels as untrusted text.
- `rcarmo__drawio__diagram__write({ path, xml })` validates the XML and writes a `.drawio` or `.dio` file, creating missing parent folders. Pass `expectedRevision` to update an existing diagram, including a Draw.io SVG wrapper. Legacy `overwrite: true` alone replaces a regular XML file without checking its revision. The tool rejects a symbolic link at the target, or a link that redirects a path in the working folder outside it.
- `rcarmo__drawio__diagram__open({ path })` opens an existing diagram in a Draw.io pane. Each reader needs access to the file.
- `rcarmo__drawio__diagram__close({ diagram })` requests closing clean side tabs and the exact native tab in its own session. For files, supply `path` and, if needed, `machine`. Pass `{}` to request closing all clean Draw.io side tabs. Drafts and saves in progress stay open. Switching tabs keeps the current page and draft.

## How the offline editor works

The server checks Thing permissions or **Files** access when you open or save a diagram. The browser sends the diagram over a private message channel to a sandboxed frame. The frame cannot access the Pi Roam page or its storage.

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

The signed-in page fetches verified local assets under the frame lease URL, for up to two hours, and hands them to the frame over the private channel. The frame itself requests nothing, so the editor also loads when Pi is reached through Radius or another sign-in proxy. Reopen the diagram if an old tab can no longer load assets. Remote images, bundled web fonts and features that need WebAssembly may be unavailable.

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
