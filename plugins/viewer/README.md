# Viewer

Preview vector `.svg` diagrams, `.step`/`.iges`/`.stl` and glTF 3D models, interactive Three.js HTML scenes, media, and filtered directory trees from **Files** or the **Viewer** side-pane (`+ -> Viewer`), with automatic reload whenever workspace files change on local or SSH machines.

[![Viewer showing a 3D camera model on a grid, with its triangle count, dimensions and Wire, Spin and Reset controls.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/viewer-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/viewer-pane.png)

Download the [sample 3D camera model](https://github.com/rcarmo/pi-roam-plugins/raw/refs/heads/main/demo-data/viewer/camera.glb) and open it in **Files**.

## File viewers and 3D CAD stage

Open any supported file from **Files** or a transcript path chip, or switch renderers from **Show as** at the foot of the **File** pane:

- **Vector (`.svg`):** Renders SVG diagrams inertly without script execution, with **Fit** / **1:1** pixel zoom, intrinsic `W×H` dimensions, and **Theme**, **Light**, **Dark**, or **Checkerboard** backdrops alongside **Source** and **Edit**.
- **3D model (`.stl`, `.step`, `.stp`, `.p21`, `.iges`, `.igs`, `.glb`, `.gltf`, `.obj`, `.ply`):** Tessellates STEP and IGES B-Rep assemblies lazily in WebAssembly with smooth surface normals and per-part CAD RGB colours, and renders meshes in a single-VBO WebGL2 viewport (falling back to 2D Canvas when WebGL2 is unavailable) with orbit, pan, wheel zoom, **Wire**, **Spin**, **Reset**, solid/triangle counts, and `W×H×D` bounding dimensions.
- **Interactive (`.html`, `.htm`, `.xhtml`):** Runs workspace HTML inside an opaque-origin sandboxed frame (`sandbox="allow-scripts allow-downloads"`) backed by a capability-confined server route so relative stylesheets, ES modules, JSON, textures, and binary meshes load without access to Pi cookies or RPCs.

## Offline Three.js scenes and live file watch

Every interactive HTML frame can import vendored `three@0.188.0` offline at any directory depth without external CDNs or port forwards:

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

In the **Viewer** side-pane (`Open viewer pane` in `Cmd+K` / `Ctrl+K`), type part of a workspace file name to find it. Use the arrow keys to select a suggestion and `Enter` to open a file. `Tab` completes the path, and choosing a folder lists its contents. Type `/` or `~/` for path completion. Press `Escape` to dismiss suggestions, or use **Open** to open the typed path directly, including a folder or an output file that does not exist yet.

**Watch** polls file metadata while the pane is visible and reloads changed files. **Waiting for file…** stays visible until a missing output appears. Opening a folder (or calling `rcarmo__viewer__view__files`) shows a filterable directory pinboard that routes files to the **Preview** slot, the **File** pane, or a new tab. Configure defaults under **Your preferences -> Viewer**.

Session agents control previews without stealing focus through `rcarmo__viewer__view__open`, `rcarmo__viewer__view__files`, `rcarmo__viewer__view__reload`, `rcarmo__viewer__view__vendor`, and `rcarmo__viewer__view__close` (all Viewer tabs, or the tab for a named `slot`).

## How it works

When a person or agent opens a target, `ViewerService` verifies live `placeReachNow` and `reachablePath` rules on the session's local or SSH `pi-env` machine before minting a capability URL or delivering bytes to the browser. The URL expires two hours after opening; **Reload** issues a fresh one. HTML scenes can use embedded assets. Files must resolve inside the HTML file’s directory or its subdirectories, even when the opener can read other folders. Links to files outside that directory tree are refused. Keep scene assets in a dedicated directory and treat the URL as private. Other file URLs serve only the selected file. HTML retains an opaque origin when opened in another tab.

The CAD stage caps glTF traversal at 100,000 node visits and a depth of 64, rejects cycles, and limits decoding to 100,000 primitives, 64 MiB of accessor copies and one million output triangles. PLY previews allow up to two million declared rows, 65,536 items per parsed list, 2,097,152 code units per ASCII row and 250,000 triangles after face triangulation. Files above these limits must be reduced before previewing.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Files["`**Files & Code Mode**
Path or preview slot`"] --> Svc["`**ViewerService**
RBAC + capability token`"]
  subgraph Browser["Browser stages"]
    Cad["`**WebGL2 + stepwright**
STEP · IGES · STL · glTF`"]
    Svg["`**Vector stage**
Fit/1:1 · backdrops`"]
    Scene["`**Opaque sandbox frame**
Relative assets · Three.js`"]
  end
  Svc --> Cad
  Svc --> SvcWatch["`**Live file watch**
mtime & size poll`"]
  SvcWatch --> Browser
  Svc --> Svg
  Svc --> Scene
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.viewer
```
