# Viewer

Preview 3D models, SVG diagrams and interactive HTML scenes in **Files**. The **Viewer** pane can reload previews as files change on a local machine or SSH host.

[![Viewer showing a 3D camera model on a grid, with its triangle count, dimensions and Wire, Spin and Reset controls.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/viewer-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/viewer-pane.png)

Download the [sample 3D camera model](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/viewer/camera.glb) and open it in **Files**.

## Inspect a 3D model

Open the model from **Files** or select its path in a message. To switch viewers, press the current viewer’s name in the **File** pane and choose **Show as → 3D model**.

Drag to rotate the model and use the mouse wheel to zoom. With WebGL2, hold `Shift` while dragging to pan. **Wire** shows the mesh, **Spin** rotates the model and **Reset** restores the camera. The label shows the triangle count, width, height and depth, plus the number of solids when available.

The viewer accepts STL (`.stl`), STEP (`.step`, `.stp`, `.p21`), IGES (`.iges`, `.igs`), glTF (`.glb`, `.gltf`), OBJ (`.obj`) and PLY (`.ply`). For glTF, package the buffers in a `.glb` file or embed them as base64 `data:` URIs. The model viewer cannot load external buffers.

## Check an SVG diagram

**Vector** displays `.svg` images and their original dimensions without running scripts. Switch between **Fit** and **1:1**. Try the **Theme**, **Light**, **Dark** or **Checkerboard** backdrop to check contrast and transparency. Choose **Source** to read the XML. To edit it, open the SVG by path in the separate **Editor** plugin.

## Watch a file or browse a folder

Choose **+ → Viewer** or run **Open viewer pane** from the command menu (`Cmd+K` or `Ctrl+K`). The pane also previews images, PDFs, audio, video, Markdown and plain text.

Type part of a file name to search the workspace, or start with `/` or `~/` to complete a path. Use the arrow keys to select a suggestion. `Enter` opens a file or lists a folder’s contents in the search results. `Tab` completes the path and `Escape` dismisses suggestions. Choose **Open** to use the path as typed.

To monitor a build, open its output path before the file exists. Leave **Watch** on. The pane shows **Waiting for file…** until the file appears.

By default, **Watch** checks once a second while the browser tab is visible. It reloads the preview when the file’s status, modification time or size changes. If only a linked asset changes, choose **Reload**.

Opening a folder by path loads `index.html` if present. Otherwise, you can filter the directory listing and choose **Preview**, **File pane** or **New tab** as the destination for files you select. A listing contains up to 1,000 entries.

In **Your preferences → Viewer**, set the default backdrop for images and diagrams. You can also hide the pane from the **+** menu, turn off automatic file watching or change the interval to 1, 2 or 5 seconds.

## Share the current preview

In the session’s **Viewer** pane, choose **Send to Agent** to preview the current file or folder reference. This includes the path, machine and preview type. It leaves out file contents, directory listings and preview links. You need permission to send to the session. The **File** pane’s Viewer previews do not show this action.

## Run an HTML scene offline

Choose **Interactive** for `.html`, `.htm` or `.xhtml` files. Scripts and downloads are enabled, so open scenes you trust. Keep each scene and its assets in a dedicated folder. A scene can load relative stylesheets, ES modules, JSON, textures and meshes from that folder and its subfolders, as well as embedded assets. Links to files outside that tree are refused, even if you have access to them.

Viewer provides `three@0.188.0` at any folder depth. Use this import map to load Three.js and its add-ons without a content delivery network or port forwarding:

```html
<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <script type="importmap">
  {
    "imports": {
      "three": "./_vendor/three/three.module.js",
      "three/addons": "./_vendor/three/addons.js"
    }
  }
  </script>
</head>
<body>
  <script type="module">
    import * as THREE from "three";
    import { OrbitControls, RoomEnvironment } from "three/addons";
  </script>
</body>
</html>
```

## Control previews in Code Mode

Agents can reuse a Viewer tab by name (`slot`) without taking keyboard focus.

- `rcarmo__viewer__view__open` opens a file or replaces the preview in a slot (default `preview`).
- `rcarmo__viewer__view__files` opens a filterable directory listing, even for folders with an `index.html` file. It defaults to the conversation’s working folder and the `files` slot.
- `rcarmo__viewer__view__vendor` returns the Three.js version, module paths, exports and import map.
- `rcarmo__viewer__view__reload` refreshes all Viewer panes in the session. `rcarmo__viewer__view__close` closes them. Pass `slot` to either tool to target a named tab.

## How Viewer checks access

`ViewerService` uses `placeReachNow` and `reachablePath` to check access to the session’s `pi-env` machine and the requested path. The browser receives file data or a temporary URL.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Files["Viewer pane or Code Mode"] --> Svc["`**ViewerService**
Check access`"]
  Watch["Watch for changes"] --> Svc
  subgraph Browser["Browser"]
    Cad["3D model"]
    Svg["SVG image"]
    Scene["Sandboxed HTML scene"]
  end
  Svc --> Cad
  Svc --> Svg
  Svc --> Scene
```

Keep the URL private. It grants access for up to two hours. **Reload** requests a fresh one. Only HTML previews can load neighbouring files through the URL. Other file URLs serve just the selected file.

HTML runs in a frame with `sandbox="allow-scripts allow-downloads"`. Its opaque origin isolates the scene from Pi Roam’s cookies and authenticated APIs. The sandbox also applies when you choose **Open in new tab**.

## Model and file limits

The **Viewer** pane reads up to 32 MiB per file, including individual scene assets. For larger models, open the file in **Files**, where **3D model** accepts up to 64 MiB.

The browser loads `stepwright` on demand to turn STEP and IGES geometry into triangles using WebAssembly. WebGL2 renders the mesh with smooth normals and per-part colours where available. If WebGL2 is unavailable, Viewer uses a 2D canvas.

Reduce models that exceed these limits before previewing them:

- glTF: 100,000 node visits, a maximum depth of 64, 100,000 primitives, 64 MiB of accessor copies and one million output triangles. Viewer rejects cycles in the scene graph.
- PLY: two million declared rows, 65,536 items per parsed list, 2,097,152 code units per ASCII row and 250,000 triangles after triangulating faces.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.viewer
```
