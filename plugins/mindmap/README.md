# Mindmap

Create a mind map in a Pi Roam workspace or open a YAML map in the Mindmap session pane. Edit nodes and cross-references, follow other viewers, or export the diagram.

[![A release plan in Mindmap with node editing tools, the overview and zoom controls.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/mindmap-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/mindmap-pane.png)

## Work on a mind map Thing

In a session or project, choose **+ New → Mind map**. A new map starts with one node. Open the Thing in its main view or pick it in the **Mindmap** session pane. Choose **New mind map** in the pane to create a starter in that session. Native Things use Pi Roam’s **Read** and **Write** permissions, not machine access or the File editor grant.

Map edits save automatically. A clean view loads new saved revisions. If you have an edit in progress, the editor keeps it instead of replacing it. Presence, guidance and recent activity are shared only with viewers of the same Thing through the same workspace. **Send to Agent** previews the saved Thing ID, revision and any selected saved node, not your draft.

## Open a mind map file

In Files, start by saving a file such as `trip.mindmap.yaml` in a workspace folder:

```yaml
title: Trip plan
children:
  - title: Travel
  - title: Stay
```

Agents with the session-local File editor grant and machine Work can use `rcarmo__mindmap__map__create({ path, title })` to make a starter map in an existing folder. See the [agent guide](docs/agent-guide.md) for the portable `mindmap-edit` skill.

Choose **Mindmap** from a session pane’s **+** menu, run **Open mind map**, or enter a `.myaml`, `.mindmap.yaml` or `.mindmap.yml` path in the top bar. Opening a target that already has a **Mindmap** tab in the area focuses that tab instead of creating a duplicate.

To try an edit, select **Stay** and choose **+ Node** (**Add child**), then press `Enter` to rename **New node** and `Enter` again to apply. Changes save automatically. Editing a file needs **Use** access to the machine; with **Read** access the map opens **Read-only**.

**Files** recognises the last extension. Use `.myaml` for a read-only diagram in Files. Pi Roam 1.12 supplies text up to 1 MiB (1,048,576 bytes, including any UTF-8 byte order mark). Choose **Source** to inspect that text even if the diagram fails. For larger maps up to 2 MiB, open the path directly in Mindmap. Files opens `.mindmap.yaml` and `.mindmap.yml` as general YAML. All three names work in Mindmap regardless of case. The format is the same. No rename is required.

On Pi Roam 1.12, choose **Edit in Mindmap** in the Files preview to open a writable `.myaml` map. Enabling Mindmap adds the action. It checks the owning tab, machine, path and saved file again on click. If Files opened an alias or the preview cannot verify its tab, open the canonical path on the correct machine in **Mindmap** instead. The preview never opens an editor automatically.

In Mindmap, **YAML source** shows the current YAML. For file-backed maps, **Open in Files** opens the underlying file. Selecting an unrelated file in the Mindmap path bar also opens it in Files.

## Navigate the map

The map fits the pane until you pan or zoom. At small scales, Mindmap shortens labels. Choose **Find visible nodes** to search the expanded tree, or select the node name above the map to centre it at 100%. Search does not expand folded branches.

- Use **Select** (`V`) to select a node. Drag a box to select intersecting nodes, hold `Shift` to extend the box selection or `Shift`-click to toggle a node. `Ctrl+A` or `Cmd+A` selects all visible nodes. By default, `Escape` returns to the primary node. `Escape` cancels a node, link or selection drag even after you press `Tab` to move focus to a button or outside the canvas. It also cancels a pending two-step shortcut. Holding `Escape` after cancelling a drag cannot trigger a shortcut or clear a search. Release it before pressing it again. The primary node above the map is the target for text edits, presence and Send to Agent.
- Drag with the middle mouse button, use **Move around** (`H`) or hold `Space` to pan. Scroll to pan, or hold `Shift` to scroll sideways.
- In a split view, if you focus an unfinished node edit while dragging in the other map, `Escape` cancels only the drag. The text, selection and focus stay in the editor. Release `Escape` and press it again to discard the edit. The first press also leaves an unsent **Send to Agent** note open.
- On a touchscreen, swipe over the background or a node to pan. Pinch with two fingers to zoom. Adding a second finger during a drag cancels the move, even if it lands on a collapse button. Hold a writable node still for 350 ms until its outline appears. Drag to move it or release without moving to open its menu. Right-click opens the same menu. With a node focused, press `Shift+F10` or the context menu key to open it. Choose **Edit node** to start a draft, centre the node or fit the map. Press `Escape` before lifting your finger to cancel the hold without opening the menu. Opening the menu does not save anything. Touch devices with a coarse primary pointer hide the Select and Move around buttons.
- Hold `Ctrl` or `Cmd` and scroll to zoom at the pointer. The **−** and **+** controls zoom around the centre. Select the percentage for 100%. The range is 0.1% to 400% so large maps still fit.
- Choose **Fit** (`Shift+1` or `F`) for the whole map or **Fit branch** (`Shift+2` or `B`) for the selected node and its visible descendants. With several nodes selected, the latter fits just those nodes. Both fits leave the floating controls clear. With a node focused, `0`, `+` and `-` change the zoom.
- Press `?` with the map or a node focused, or choose **Keyboard shortcuts** in the toolbar. The reference opens inside that map’s pane. It shows the first active binding, including remapped chords. Other built-in bindings are labelled **Other defaults** and may have been remapped. Read-only maps omit editing shortcuts. Choose **Open keyboard shortcut settings** and search for Mindmap to see or change all bindings. Pi commands and two-step shortcuts take precedence over `?` and the default tree keys. Text fields keep `?` for typing. Press `Escape` or choose **Close keyboard shortcuts** to return focus to where you opened the reference. Holding `Escape` after closing cannot run another shortcut, even if you focus a different pane before releasing it.
- **Toggle map overview** shows or hides the minimap. It appears by default for two or more visible nodes on canvases at least 780 pixels wide. Click or drag inside it to move. Its arrow keys pan and `Enter` or `Space` centres the map.

## Edit nodes, layouts and cross-references

- Press `Tab` and `Shift+Tab` to move keyboard focus into and out of the tree without modifying the file. Inside the tree, press the arrow keys to move between nodes; the canvas pans to reveal keyboard focus, including when the overview covers a node. `Enter` dismisses the outer keyboard highlight and opens the focused node for editing if you can write. Clicking the background dismisses the highlight and keeps the selected nodes.
- Select **+ Node** to add a child (`Ctrl+Enter` / `Cmd+Enter`) or **Add sibling** (`Shift+Enter`) to insert nodes, **Edit node** (`Enter`, `F2`, or double-click) to edit Markdown text (`Enter` applies, `Shift+Enter` adds a line break, `Escape` cancels), and **Delete node** (`Delete` or `Backspace`) to remove a branch and its incident cross-references.
- Press `Alt+Left` to promote a node one level, `Alt+Up` or `Alt+Down` to reorder siblings, `C` or a tap on `Space` to fold or open a branch, `Shift+C` to fold or open all branches, and `Ctrl+Z` / `Ctrl+Shift+Z` (or **Undo** and **Redo**) to step through edit history. `Ctrl+X`, `Ctrl+C` and `Ctrl+V` cut, copy and paste subtrees with fresh node IDs while preserving collapsed branches and subtree cross-references.
- To move a selection, finish any pending edits and wait for the save. Drag a selected node to move all selected nodes by the same distance. The cards, connectors and cross-reference labels move together in the preview. The selection and primary node stay the same after the move. This saves the positions in one change, without reparenting or changing branch sides. **Undo** reverses the whole move. A changed map, cancelled drag or out-of-range position cancels the group move.
- When moving nodes, dashed guides show alignment with visible card edges or centres within 7 screen pixels. Otherwise the selection snaps to the 20-unit grid. Hold `Alt` to move freely. A guide cannot cause a drop onto another node.
- Drag a single node onto another node or open **Move to…** from the toolbar to reparent it with the pointer or keyboard. Reparenting refuses moves that would place a node inside its own subtree, and cancelled pointer gestures (`Escape` or `pointercancel`) leave the map unchanged. Dragging a node onto empty canvas stores manual coordinates; **Tidy up** (`Shift+T`) clears manual overrides and fits the map. This is a saved edit, as is folding a branch. **Undo** restores the previous state. With read-only access, folding is local.
- Open a node’s menu and choose **Link to…** to add a directed cross-reference from that node. Choose a target, including one in a folded branch, and select **Add link**. **Cancel** discards the draft and leaves the map unchanged. If you click away or switch tabs, choose **Resume link draft** to continue. **Undo** removes the link in one step.
- Hold `Ctrl` (or `Cmd`) and drag between two nodes to add a cross-reference, or open **Links** in the toolbar to add, label or remove cross-references. They appear as dashed arcs.
- Switch between **Horizontal**, **Vertical**, **Radial** and **Force** in the layout control. The layout is saved if you have edit access. Panning, searching and zooming never change the file.
- Node cards render Markdown formatting through Elanor’s Markdown renderer. Raw HTML tags display as plain text and Markdown images appear as labelled links without fetching external URLs.

## Work on a map together

**People** shows viewers of this file in the same session. Follow a viewer to track their viewport, not their selection. Pan, zoom or use the keyboard to stop following. An agent can point to saved nodes or mark them with highlights. Open **Guidance** to read callouts, including those for offscreen or collapsed nodes. When a visible target is offered, choose **Show** to reveal it and **Back to previous view** to return without changing the selection. Use **Dismiss guidance** to hide the current guidance without affecting anyone else. Collapsed or otherwise hidden targets remain in the callout list but cannot be revealed until visible.

A clean pane refreshes when the file changes. **Activity** shows recent saved changes and can locate affected nodes and links on the current revision. Writes from outside this session appear as **External file update** without a person or agent identity. For browser saves and external edits to maps with implicit IDs, Mindmap can report a file update without a node or link to locate. Agent edits can identify specific changes because the batch tracks which nodes survive. Presence and up to 40 recent changes per open room are held in memory, not in the file or a permanent audit log. A different session editing the same file sees the saved bytes, not your cursors or guidance.

**Send to Agent** opens a preview of the saved map path, revision and selected node. It targets the pane’s conversation and lets you add a note. The preview does not include private drafts, and Mindmap refuses to send it if the file revision or source access changed since you opened it.

## Export

Open **Export** and choose **Export SVG** or **Export PNG** to download the current map in the active light or dark scheme (`<name>-mindmap.svg` or `<name>-mindmap.png`, capped at 4,096 pixels per side). Exports run in the browser and never write to the workspace.

## How Mindmap reads and saves YAML

The server checks live workspace and machine permissions on each read and save, validates both the requested path and the canonical path after resolving symbolic links, and serialises saves per target inside the server facet.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Tools["`**Agent tools**
Read · change · guide`"]
  Pane["`**Mindmap pane**
Edit · follow · export`"]
  Server["`**Server**
Access · revision check`"]
  File["`**Session machine**
Saved YAML`"]
  Tools <--> Server
  Pane <--> Server
  Server <--> File
```

Mindmap accepts UTF-8 files up to 2 MiB (both raw and serialised) containing up to 2,000 nodes, 2,000 cross-references, 64 levels of nesting, and finite node coordinates within `±100,000`. It reads two YAML forms: canonical document envelopes (`version: 1`, `layout`, `root` with `id: root` and `text`, and optional `links`) and root-node shorthand files (`title` or `text` with `children`). Its editable output preserves exact source coordinates, `collapsed: false`, verbatim `image` strings, `---` / `...` document markers, a leading UTF-8 byte-order mark, and `\r\n` or `\n` line endings. Mindmap accepts mixed explicit and implicit IDs. Opening a map leaves the file unchanged. Saving an edit can change indentation, blank lines, quotes, field order and flow-style collections. Mindmap keeps existing quotes on node text and link labels where possible. Adding a link may add IDs to the referenced nodes so the references survive reordering. YAML parsing uses `yaml` (ISC licence).

Readers with machine **Read** access open maps in **Read-only** mode and can expand or collapse branches locally, switch layouts locally, inspect **YAML source** and export SVG or PNG. Saving requires machine **Use** access. Read-only layout and branch previews never become part of a later save. If access is lost with edits waiting to save, the pane keeps your draft and lets you retry after access returns. Valid edits autosave sequentially against a SHA-256 revision bound to the canonical path and raw bytes. `ExecutionEnv.writeFile` has no kernel-level compare-and-swap, so an external process can still write between the revision re-read and `writeFile`.

When a file has syntax errors, unsupported properties, duplicate node IDs, cross-references to undeclared node IDs, or YAML constructs that would be lost on re-serialisation (`#` comments, `%YAML` / `%TAG` directives, `&` anchors, `*` aliases, explicit `!` tags or multi-document streams), **Mindmap** displays line-numbered diagnostics alongside the escaped YAML source and **Open in Files** without writing over the file. On an incoming disk change, removed target or write refusal, the pane keeps private edits in memory, confirms before **Reload from disk**, disables **Overwrite file** if the external disk file is malformed, and blocks agent close requests while any edit, link draft or write remains active.

Agents can read maps, render SVG or publish temporary guidance through the tools described in the Mindmap agent guide in Pi Roam’s **Docs**. To allow edits, make a **Mindmap** tool override in this session and grant **File editor** to its agents in **Share**. The agents also need machine **Work** in the session folders. Agent edits apply to an exact saved revision and do not write into a person's open form. The cursor may point out saved targets before a batch, but the tree changes only after the save; there are no intermediate structural previews.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.mindmap
```
