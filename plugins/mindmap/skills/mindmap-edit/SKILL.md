---
name: mindmap-edit
description: Create a starter Mindmap, change its saved nodes with revision checks, or export it as a standalone image.
---

# Work with a saved mind map

For native Things, use `map__make` for a new starter or pass `map` to `map__read`. Use the returned revision and IDs for edits and guidance. Native edits need Write but not File editor. Do not mix `map` with `path` or `machine`.

For files, follow the steps below.

Read `rcarmo.mindmap:agent-guide`. Confirm the machine and file. A local File editor grant and the change switch are required to save. Never switch to a raw file write after a permission or format refusal.

1. For a new map, call `map__create` with the intended title and an unused path in an existing session folder. Then use `map__read` to get the root ID, revision and diagnostics.
2. For a change, use one `map__change` batch with the exact revision and IDs from the read. If the map changed, reread before deciding whether to apply the edit. If YAML cannot round-trip, stop and discuss it with the person.
3. For an image, use `map__view` with the requested light or dark scheme. Its SVG is a snapshot of the saved file. For PNG, save the SVG to a new authorised workspace path and use the Images `svg_render` action if available. Do not replace the YAML or take over the person's view.
