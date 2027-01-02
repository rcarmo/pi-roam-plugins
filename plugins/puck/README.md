# Puck

Build layouts across several artboards with Elanor controls, shared catalogue components and SVG artwork. Open Puck beside a session, or make a **Design canvas** Thing in a workspace.

![Puck in a Pi Roam session, with two artboards, a component palette and the Inspector](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/puck-artboards.png)

## Start a design

- **Canvases** opens a workspace canvas picker. Choose **New canvas** to make a Thing. You can also create a Design canvas through the native **New** menu.
- **Files** switches to the machine and file picker. Choose a machine and open a `.puck.json` file inside the session's workspace folders. Enter an unused `.puck.json` filename and choose **New file** to create a design. With a design open, choose **Save as** to copy it to a new file.
- **Add artboard** puts another board on the same canvas. Select an artboard or layer from **Layers**, then use **Insert** or **Components** to add items. Layout containers can contain other components. Use the Inspector to set position, size, layout, content, colour tokens and native component variants such as Button hierarchy. Move layers to another container with **Move to**.
- **Import SVG** reads a local SVG. Use **Paste SVG** or paste SVG source directly into the focused canvas. Puck keeps accepted SVG source as artwork, so you can move or resize it. SVG validation refuses scripts, linked files, external references, CSS, embedded HTML, and unsupported elements or attributes. It does not silently remove them.

Use the zoom strip to zoom or fit the design. On wide panes the overview can recenter the same camera. Drag a free-positioned artboard or layer to move it. Use the selection handle or Inspector to resize. In flow layouts, reorder the layers or use **Move to** to change their parent. With the canvas focused, use the arrow keys to move an item, Shift for steps of ten, F to fit and Escape to cancel an active drag. The layer tree and Inspector also work without dragging. On a narrow pane, open **Layers** or **Inspector** from the bottom controls.

## Edit components and layer groups

Switch the left panel to **Components**, or choose **Insert** above the canvas. Search by name or filter by category. An editable recipe adds ordinary layers: for example, a metric grid contains a separate label and value in each cell. The original single-layer blocks are still available. Choose **Place on canvas** before picking a component to position it explicitly; otherwise it inserts near the current selection. Press `Escape` to cancel placement.

In **Layers**, hold Shift to select a visible range, or use `Mod+Click` or Space to toggle a layer. Use `Mod+Arrow` to move tree focus without changing the selection, and `Alt+Arrow` to reorder siblings. `F2` renames the focused layer. Return activates the focused item and clears the temporary keyboard marker without hiding keyboard focus. Group consecutive siblings with `Mod+G`; ungroup a neutral Frame with `Mod+Shift+G`. A group keeps its layer order and free-position geometry. Puck refuses a group or ungroup that would change a wrapped or grid arrangement or remove a Frame’s appearance. A canvas click selects the outermost layer in the current scope. Double-click the container, or press Return with its row focused, to edit inside it. Press `Escape` to return to its parent. Use the eye and lock buttons in Layers to hide or lock a layer. A child shows when a parent controls its visibility or lock. Drag in the layer tree to move before, after or inside a layer; use its actions menu or **Move to** in the Inspector without dragging.

With several layers selected, the Inspector shows common fields and marks differing values. Editing one field changes only that field across the selection. The paint inputs accept `#RRGGBB`, `#RRGGBBAA`, or a saved `$token`. Choose a token from the picker to see its resolved colour, including transparency. Reset discards an uncommitted paint edit; Clear removes the paint. **Design settings** shows token usage. Replace a referenced token with another existing token or leave it unchanged; Puck refuses to rewrite a locked layer.

## Keyboard shortcuts

Choose **Keyboard shortcuts** in Puck, or type `?` while the canvas or a layer row has focus. The reference lists the current Pi Roam shortcuts separately from default alternatives. Use its Preferences link to change command bindings. The reference does not save or apply unfinished Inspector edits. `Escape` closes it before leaving a layer group or drawer.

On the canvas, `0` resets zoom to 100%, `=` or `+` zooms in, and `−` zooms out. `F` fits the design, and `Shift+F` fits the selection. These are local canvas keys; a Pi Roam command or chord on the same key takes precedence. Puck does not open the reference from text inputs, editors, menus or other dialogs, or during a drag or placement. Use its toolbar button while an Inspector field is focused.

## Save, review and export

**Preview** shows the artboards without editing controls. Sample fields and toggles are local to the preview; they do not write to the design or call a service. Preview does not publish to a website. **Save** checks the saved revision before writing. If the design changes elsewhere, Puck preserves your draft and offers an explicit reload. A clean pane refreshes from the saved design. Unfinished Inspector fields and token entries stay in the pane during a read interruption and reappear once the target can be read again. Use **Discard unfinished edits** to clear them without changing the saved design. Undo, redo, selection and the camera stay in each pane. Remap Puck’s Save, Undo, Redo, Group, Ungroup, Select and Pan commands in Pi Roam’s keyboard preferences. File saves flush a temporary file in the same folder, then recheck permissions and the saved revision before renaming it into place.

- **Private files:** Other users may be able to read the temporary file or its replacement. For example, a private `0600` file can be replaced by a `0644` file. Puck does not preserve custom access control lists (ACLs). Use a private folder or a Canvas Thing for sensitive designs.
- **Other apps:** Puck can overwrite another app’s edit made after the last revision check. **Save as** can also overwrite a destination another app creates after Puck checks that the name is free.

Download design JSON for an editable copy, or static, offline HTML for a visual reference. The HTML export uses non-interactive equivalents of the Pi-native controls. It does not load Elanor, custom scripts, fonts or external assets. Accepted SVG artwork is embedded as an image. Puck does not open `.elyx`, `.fig`, `.pen` or `.sketch` designs, edit SVG paths or run custom component code.

**Send to Agent** opens a review of the saved canvas ID or file reference, revision, artboard and selected layer. Puck checks the source again before sending to the pane's conversation. Unsaved content, hidden layer properties, SVG source and history stay out of the preview.

## Agent access

Agents can [inspect and change saved designs](docs/agent-guide.md), preview a batch, and export a selection without opening a browser pane. Native canvases use Thing Read and Write. File tools require Work on the exact machine and an enabled Puck tools configuration. File changes also require File editor on the session-local override. No design tool takes the active browser tab as its target.

Puck uses the public `Render` API from [Puck](https://github.com/puckeditor/puck/tree/v0.24.0). Pi Roam owns the editing controls, keyboard scope, history and camera. See [Third-party notices](docs/third-party.md).

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.puck
```
