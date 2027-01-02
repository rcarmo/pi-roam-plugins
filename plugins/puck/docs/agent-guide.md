# Puck agent guide

Create, inspect and edit saved Puck designs in workspace canvas Things and `.puck.json` files. Use the exact target and its current revision for each batch.

## Bind the target

Use `{ canvas }` for a native Design canvas Thing, or `{ path, machine? }` for a file. The two forms are exclusive. Use the machine ID and canonical path from the previous result. If you omit the machine, file tools use the conversation's machine when one is set. Relative paths resolve against that conversation's folder on its own machine. A different machine needs a full or `~/` path in an admitted workspace folder.

Thing reads need Read and edits need Write. The native Make operation requires Make at the destination workspace. Configure Puck tools for file access. Files need Work on the exact machine, and writes need File editor on the session-local tools override. A person uses machine Read or Use and does not inherit agent grants. A Thing grant does not grant filesystem access. File writes flush a temporary file in the same folder, then recheck access and the target before renaming it.

- Other users may be able to read the temporary or replacement file. A private `0600` file can become `0644`; custom access control lists (ACLs) are not preserved. Use a private folder or a Canvas Thing for sensitive designs.
- Another app’s edit made after Puck’s last revision check can be overwritten. Creating a file can also overwrite a destination that another app creates after Puck checks that the name is free.

## Work with a saved design

| Tool | Use |
| --- | --- |
| `rcarmo__puck__canvas__make` | Create a native canvas with `workspace?`, `name?` and optional validated `content` containing complete design JSON. Returns `canvas`. |
| `rcarmo__puck__design__create` | Create a new `.puck.json` with `path`, optional `machine`, `name` and `operations`. Refuses a file found during the destination check. |
| `rcarmo__puck__design__catalogue` | List component names, groups, default sizes and batch limits. Read the operation schema for accepted properties. |
| `rcarmo__puck__design__templates` | List editable recipes with `{}`. Pass `recipe`, `board`, a fresh `id` and optionally `parent` to expand one into ordinary `add` operations. Needs the inspect switch. Reads and writes no design. |
| `rcarmo__puck__design__inspect` | Read a saved tree page, optionally scoped by `board` and `node`. Use `query` to find items, `offset` for the next page, and `includeSvg: true` only with an exact artboard and SVG layer. Ordinary inspection omits artwork source. |
| `rcarmo__puck__design__preview` | Validate `operations` against `expectedRevision` without writing. Returns the changed tree IDs, resulting size and artboard count. A change to document notes or tokens can leave the tree IDs unchanged. |
| `rcarmo__puck__design__change` | Apply an entire batch to `expectedRevision`. A stale, denied or invalid batch writes nothing. Inspect again before retrying. Returns the new saved revision. |
| `rcarmo__puck__design__render` | Return static HTML for the exact document, artboard, or layer. `before` is the prior revision of that selection rendered in this conversation. `changed` compares the HTML, or is `null` on a first render. Prior renders are not shared across targets or conversations. |
| `rcarmo__puck__design__export` | Return complete saved JSON (`format: "json"`) or static visual HTML (`format: "html"`). HTML accepts a selected artboard or layer. Returns data and does not write an export file. |
| `rcarmo__puck__pane__open` | Open the picker, or request a saved target with optional `board` and `node`. A long file route returns `pickerFallback: true`. Opening never creates a design. |
| `rcarmo__puck__pane__close` | Request closure of matching clean tabs in this session. With no target, requests all clean Puck side tabs. With `canvas`, it also requests closure of a matching local native canvas tab. `{ requested: true }` does not confirm closure. |

Use `rcarmo__puck__tools__make`, `rcarmo__puck__tools__config` and `rcarmo__puck__tools__switch` for the plugin's native tool switches. The switches are `open`, `close`, `inspect`, `render`, `change` and `export`. They neither grant access to sources nor change a person's preferences.

## Example

```js
const { canvas } = await tools.rcarmo__puck__canvas__make({name: "Trail screens"});
const saved = await tools.rcarmo__puck__design__inspect({canvas});
const board = saved.entries[0].board;
const batch = {
  canvas, expectedRevision: saved.revision,
  operations: [
    {op: "new_board", id: "route", patch: {name: "Route"}},
    {op: "add", board, id: "start", block: "Button",
     patch: {text: "Start walk", hierarchy: "primary"}}
  ]
};
const preview = await tools.rcarmo__puck__design__preview(batch);
const written = await tools.rcarmo__puck__design__change(batch);
return {preview, written};
```

To add a recipe, inspect the saved design first, then pass its exact artboard to `design__templates`. Preview the returned operations at the saved revision before applying them. They still count toward the 32-operation batch limit. Change the generated IDs if needed to avoid conflicts. Recipes and groups are ordinary containers and children, with no private recipe fields. Agents can inspect or edit those layers using the same v1 operations as any other design.

A batch supports document name and note, colour tokens, artboard add/edit/duplicate/reorder/remove, and layer add/edit/duplicate/remove/move. `move` can reorder or reparent within or between artboards. `set` accepts coordinates, size, component properties, paints, layout, visibility and lock state. Supply SVG only as bounded SVG text in a `Svg` layer; no URL or file lookup is performed. New IDs are unique across the design. Batches are limited to 32 operations, documents to 192 KiB, 12 artboards, 320 layers and 10 levels of nesting. Use 16-entry inspection pages to limit output.

Only a person can use pane-local history, drag an unsaved design, choose a local SVG file, paste from the clipboard, or approve Send to Agent. Tools cannot capture a draft, infer a target from the open tab, run custom JSX or HTML, fetch assets, or edit personal settings. Static HTML is an offline reference, not a vector editor export or a Pi Roam screenshot.
