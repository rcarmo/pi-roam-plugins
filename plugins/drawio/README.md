# Draw.io

Open, view and edit `.drawio`, `.dio`, `.drawio.svg` and `.dio.svg` files in Pi Roam's Files pane. The editor runs from an archive on the Pi Roam server. Code Mode can check diagram XML and describe its pages, nodes and edges.

## Open and save a diagram

Open the file from **Files**. Use **Draw.io** for `.drawio` and `.dio`, or **SVG preview / Draw.io** for SVG. Pi Roam 1.10 and 1.11 match only the final suffix, so the SVG viewer also appears for ordinary SVG files. It shows those as images, without starting Draw.io. **Source** remains available.

With **Use** on the file's machine, press **Save** above or inside Draw.io to write back to the same file. For a diagram SVG, Save regenerates the picture and embeds the updated diagram XML. Draw.io renders the current page in the SVG preview and embeds the full diagram. People with **Read** can view diagrams in the folders and uploads they can reach in Files. Their editor opens read-only.

A save checks the file's revision. If another writer has changed or removed it, the pane keeps your edits and refuses to overwrite the file. **Reload from disk** discards your edits. The check and write are separate operations, so another process can still change the file between them. The plugin does not autosave or provide Save As, separate PNG/SVG exports or cloud features.

## Code Mode

- `rcarmo__drawio__diagram__validate({ xml })` checks inline XML; pass `{ path }` to check a file on the conversation's machine.
- `rcarmo__drawio__diagram__inspect({ xml })` or `{ path }` reports page names, cell counts, nodes, edges and geometry. Results include at most 250 node and edge records across all pages. Treat labels as untrusted text.
- `rcarmo__drawio__diagram__write({ path, xml })` validates and writes a `.drawio` or `.dio` file. Pass `overwrite: true` to replace an existing file.
- `rcarmo__drawio__diagram__open({ path })` opens an existing file in a Draw.io pane. Each reader needs access to the file.

The parser accepts bare `mxGraphModel`, `mxfile` with plain or compressed pages, and SVG with embedded diagram XML. Files are limited to 2 MiB of UTF-8. These tools do not require the editor archive.

## Prepare the offline editor

As a one-time operator step, place the [Draw.io 31.4.2 WAR](https://github.com/jgraph/drawio/releases/download/v31.4.2/draw.war) on the Pi Roam **server**, even when the diagrams are on an SSH machine. Set `RCARMO_DRAWIO_WAR` to its absolute path in the Pi Roam server process's environment. Start or restart Pi Roam with that setting. The expected SHA-256, also published in the [GitHub release metadata](https://api.github.com/repos/jgraph/drawio/releases/tags/v31.4.2), is:

```text
cfc35c3da0ad40f7b16f163e60eaef75b267919a97f939f6bf2f6f2ee608239b
```

The first diagram opened makes the server verify and retain the 54 MB archive in memory. The plugin serves selected client assets from those verified bytes. It does not extract the archive, download a replacement or fall back to a hosted editor. A missing or mismatched archive leaves the editor unavailable; the Files **Source** view and Code Mode still work. An editable SVG also has an image preview when the editor archive is unavailable.

Draw.io is from JGraph Holdings Ltd and draw.io AG. See the [upstream source and licence](https://github.com/jgraph/drawio/tree/v31.4.2). The plugin's `notices/` directory includes the upstream licence and the archive's separate artwork, template and libavoid licences. The archive is provisioned separately and retains its own notices.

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
  War["Verified local archive"] --> Frame
  Viewer --> Save["Save if revision matches"]
  Save --> Disk
```

## Test the editor locally

The regular test suite uses page stand-ins. To run the Chromium test against the real editor, keep a verified archive at `.drawio-dev/draw.war` (ignored by Git) and run:

```sh
RCARMO_DRAWIO_WAR="$PWD/.drawio-dev/draw.war" \
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/usr/bin/chromium \
SELECTED_PLUGINS=drawio bun run test:plugins
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.drawio
```
