# Changelog

## [0.7.0] - 2027-01-01

- Create, edit and mention workspace mind map Things. Open them in the native view or select them from the session pane. Thing edits use Read and Write permissions and check the saved revision.
- Accept an admitted machine ID or name when targeting files. Switch machines in the file picker without retargeting the open editor.

## [0.6.2] - 2027-01-01

- Create a starter map in Code Mode using the existing File editor grant. Ship a portable skill for editing and exporting saved maps.

## [0.6.1] - 2026-12-31

- Open a centred **Keyboard shortcuts** reference from the toolbar or with `?` while the map or a node has focus. It lists the first active binding and labels other built-in keys separately. Read-only maps omit editing shortcuts. Holding Escape to close the reference cannot run a shortcut in another pane before release.

## [0.6.0] - 2026-12-30

- Preview `.myaml` up to 1 MiB in Files without taking over other YAML. The editor and tools accept all three suffixes. Enabling Mindmap adds **Edit in Mindmap** to verified writable previews on Pi Roam 1.12, including UTF-8 files with a byte order mark.
- Swipe across nodes to pan. Hold to lift a node, then drag to move it or release to open its menu. Right-click opens the same menu. A second finger cancels the drag and takes over for pinch, including over a button. Drag with the middle mouse button to pan.
- Select several nodes to fit or move them together. Keep the primary node, focus and selection after a group move. Preview connectors and alignment guides while dragging. Hold Alt to move freely. Undo a group move in one step.
- Remap navigation and node editing in Pi Roam. Active bindings, including two-step shortcuts, take precedence over tree arrows. Escape cancels a drag or touch hold even after focus moves to a button or outside the canvas.
- Keep the focused node draft, link label, search or unsent note when Escape cancels a drag in another pane. Holding the key does not clear a search or run a shortcut after the drag ends.
- Scroll to pan, use Ctrl or Cmd with the wheel to zoom, or pinch with two fingers. Use the floating tools to select, move around, tidy positions or fold branches.
- Fit the map above or beside the measured controls and overview, including on phones. Follow the host palette. Keep keyboard focus in view when panning or showing the overview. Search visible nodes, centre a selection at 100% and edit at reading size even when zoomed out.
- Edit supported YAML regardless of spacing or quoting. Saves may normalise formatting but keep mixed explicit and implicit IDs. Files with comments or unsupported fields still show diagnostics.

## [0.5.1] - 2026-12-29

- Add a keyboard-accessible overview, Fit branch and reversible guidance for visible saved targets. Keep viewport navigation local and stop publishing a followed viewport to prevent follow loops.

## [0.5.0] - 2026-12-29

- Version milestone for workspace mind maps and revision-checked editing. File format and behaviour are unchanged.

## [0.2.0] - 2026-12-29

- Refresh clean panes on disk changes and retain private drafts when a save conflicts. Follow viewers, inspect recent saved changes and see revision-bound cursors, highlights and callouts in the active session.
- Add agent read, SVG view, guidance and revision-checked node, link and layout batches. Writes require a session-local **File editor** grant, machine **Work** and a file inside the session folders.
- Keep materialised node IDs through undo and link removal, retain actionable drafts after write access is lost, and list guidance callouts for offscreen and collapsed nodes.
- Add **Send to Agent** with a saved path, revision and selection preview. Preserve supported YAML forms and refuse visual edits when formatting cannot round-trip.

## [0.1.0] - 2026-12-29

- Add the **Mindmap** session side pane (`rcarmo.mindmap`) for `.mindmap.yaml` and `.mindmap.yml` files while keeping general YAML files in **Files**.
- Support node creation, inline Markdown editing, deletion, sibling reordering, keyboard and drag-and-drop reparenting with cycle refusal, undo/redo, and labelled cross-references.
- Provide **Horizontal**, **Vertical**, **Radial** and **Force** layouts, zoom and fit controls, live light/dark theme updates without losing focus or drafts, and offline **Export SVG** and **Export PNG** downloads.
- Enforce machine **Read** / **Use** access, pre- and post-canonicalisation suffix checks, diagnostics with source fallback for malformed or inconsistent YAML, optimistic revision checks on save, and `rcarmo__mindmap__pane__open` / `rcarmo__mindmap__pane__close` tools.
