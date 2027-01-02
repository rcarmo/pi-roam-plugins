# Flint

Write Markdown vault notes in an Obsidian-style editor. Open a note from **Files**, or choose **+ → Flint** beside the conversation and search the vault by name or path.

[![Flint showing Live preview with typed properties, a wikilink, a callout, an editable table and the status bar.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/flint-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/flint-pane.png)

Flint edits the Markdown source directly. Live preview conceals syntax away from the cursor, Source shows every character, and Reading renders the note. Opening and saving an untouched note does not rewrite its frontmatter, comments, quoting, wikilinks, callouts, footnotes, math, HTML or line endings.

Choose the gear (**Flint preferences**) or **Your preferences → Flint**. Under **Default vault**, select a machine and choose the vault folder. Flint uses that exact folder on the selected machine. It is the starting location of new Flint panes and the destination of daily notes, even when you are editing a file in a different repository. Without a default, Flint uses the open note’s vault or the conversation folder. The setting does not move files or grant access.

## Edit a Markdown document

In the Flint session pane, choose **Choose a document** to open an existing Markdown document or **+ New document** to create one in this session. Changes are shared live. Live preview offers YAML properties and editable tables. **Comment on selection** sends an anchored comment to the document's owning session. **Send to Agent** in the pane offers a separate, reviewed excerpt to this pane's conversation.

Choose the renderer under **Your preferences → Flint → Markdown document view**. **Automatic** uses Editor when active and otherwise uses the built-in view. Choose Flint explicitly when installed and enabled. A disabled or missing choice falls back to **Built-in** without changing the saved preference.

Markdown documents do not use machine folders, vault indexing, disk image uploads or Copilot. For a filesystem target, choose **File machine** when the pane offers multiple machines, then find the file on that machine. Changing the search machine leaves the current file open.

## Write in three modes

Open **Note actions** (**…**) to switch modes, search the vault, view backlinks, insert an image or table, save or revert. **Find** in the status bar searches the open note. In Reading, **Find in source** (`Mod+F`) switches to Source and opens Find.

- **Live preview** formats headings, emphasis, highlights, links, wikilinks, tags, tasks, quotes, callouts, tables, code and images around the cursor. Move onto a line to reveal and edit its Markdown.
- **Source** shows line numbers and the complete YAML or TOML header.
- **Reading** renders the note, including clickable wikilinks and tags. Press `Mod+Shift+E` to switch between Reading and your last editing mode. The draft, selection, scroll position and undo history stay in the editor. `Mod` means `Cmd` on macOS and `Ctrl` elsewhere.

Autosave is on by default and waits until you stop typing. Before each write, Flint checks the file hash. If another program changed the note, Flint keeps your draft and offers **Reload disk** or **Overwrite remote** instead of silently replacing the newer file. A deleted note is not recreated. Turn autosave off in **Your preferences → Flint** if you prefer **Save** (`Mod+S`) and **Revert**.

## Use Obsidian links and embeds

Wikilinks support aliases, headings and block references: `[[Note]]`, `[[Folder/Note|label]]`, `[[Note#Heading]]` and `[[Note#^block]]`. Click to open the target; `Mod+Click` opens it without moving focus where the host allows. If the note does not exist, Flint offers to create it.

Embeds use `![[Note]]`, `![[Note#Heading]]`, `![[Note#^block]]` and `![[image.png]]`. Note embeds render the transcluded section in Live preview and Reading, with cycle and depth protection; click the embed title to open the source note. Inline tags such as `#project/active` are shown as pills; clicking one searches the vault. Highlights (`==text==`), comments (`%%text%%`), footnotes (hover for the definition, click to jump between reference and definition) and trailing block IDs (`^block`) are recognised in Live preview and preserved in the source.

Inline math (`$x^2$`), block math (`$$…$$` and ` ```math ` fences) and Mermaid diagrams (` ```mermaid ` fences) render locally in Live preview and Reading. In Live preview, move the cursor into a formula or fence to edit the source, even if it fails to render.

Use **Open in Files** to browse the vault in Pi Roam, **Outline** to jump between headings, **Backlinks** to find notes linking to the current note (including through aliases and Markdown links), and **Search vault** to search note text across the vault. Completion, tags and backlinks come from an incremental vault index; if the vault is too large to index completely, Flint says so instead of silently truncating. The status bar shows the cursor position and word and character counts.

## Edit properties

Choose **… → Properties** to reach the metadata editor from any mode. In Live preview and Reading, **Properties** above the note uses the same controls as Editor. Select **+** to add a property. Select a name, value or tag to edit it. Use **+** beside the tags to add a tag inline. Press `Enter` to apply the edit to the draft or `Escape` to cancel. Use **…** on the row to move it or change its type. Edit text, numbers, checkboxes, dates, datetimes, lists, tags, aliases and links in place. Add, rename, remove and reorder properties, or switch a property between text, number, checkbox, date, datetime, tags and list.

Property edits change only the affected YAML lines, preserving comments, quoting, order and line endings elsewhere. Nested maps, multiline values, anchors, duplicate keys and TOML remain available in Source rather than being rewritten by the property editor.

Property types are vault-wide when the vault contains an `.obsidian` directory: switching a property's type writes `.obsidian/types.json` (the same registry Obsidian uses), and every note then shows that property with the registered type. `aliases` make a note linkable and completable by its alias names, and `cssclasses` are applied to the note in Live preview and Reading for your own styling hooks.

## Edit tables and code

In a writable note, choose **Note actions → Insert table** in Live preview or Source. You can also use `Mod+Shift+T` or the `/table` suggestion. Live preview focuses the first cell; Source selects the first header placeholder.

Top-level tables render as an editable grid in Live preview. Click a cell, move with `Tab`, `Shift+Tab` and `Enter`, and use the table controls to insert or delete rows and columns or change alignment. Moving forward from the last cell adds a row. Editing a cell preserves the formatting of every untouched row and cell, so diffs stay minimal. Tables inside lists or quotes and tables over 4,096 cells stay in source form.

Callouts support every Obsidian type with its own icon and colour, including foldable `> [!note]-` and `> [!note]+`. Define custom types in preferences as JSON, for example `{"recipe": {"icon": "tip", "hue": 2}}`.

Fenced code keeps its language and info string. Live preview shows the language and a copy control; Source provides syntax highlighting.

## Insert, resize and crop images

Choose **Insert image**, paste an image, or drag one into the note. By default the file is written beside the note; set an attachment folder in preferences to use a subfolder instead. Existing files are not overwritten. If you edit the note or change the selection during an upload, Flint reports whether it saved the image without inserting an embed. Wait for the upload to finish before adding another image.

Obsidian sizes are supported in both forms: `![[image.png|300]]`, `![[image.png|300x200]]` and `![alt|300](image.png)`. Drag the image corner in Live preview to update the size in the source. Use the crop control to adjust the crop rectangle, alt text and display width, then save a cropped copy or replace the original file. After you select **Save cropped image**, wait for the write to finish; it cannot be cancelled. After a successful write, Flint updates the embed if the note and embed are still current.

Remote image URLs are not fetched directly. Local and vault images up to 16 MiB are loaded through checked file access and shown with temporary browser URLs.

## Write with shortcuts and completion

- `Mod+B`, `Mod+I`, `Mod+Shift+X`, `Mod+Shift+H` and `Mod+E`: bold, italic, strikethrough, highlight and inline code.
- `Mod+K`: insert a wikilink or Markdown link, following your preference. `Mod+Shift+K`: Markdown link.
- `Mod+1` to `Mod+6`: heading levels.
- `Mod+Shift+8`, `Mod+Shift+7` and `Mod+Shift+9`: bullet list, numbered list and quote.
- `Mod+Enter`: toggle a task checkbox.
- `Mod+Shift+I`: insert an image.
- Type `/` for the insert menu, `[[` for notes and aliases, `[[Note#` for headings, `![[` for embeds and `> [!` for callout types. Type `#` and the first letter of a tag at the start of a line. A lone `#` leaves room for a heading. Use the arrow keys to select a suggestion, `Enter` or `Tab` to insert it and `Escape` to dismiss it.
- Pasting a URL over selected text turns the selection into a link. Brackets and quotes auto-pair, and lists continue on Enter.

Vim keybindings are optional. Enable **Vim** in the status bar or preferences; `:w` saves.

## Create, rename and delete notes

In the Flint pane, choose **New note** for a timestamped note or **Open today's daily note** for a daily note. Daily notes honour the vault's Obsidian daily-notes folder, date format and template settings. Existing daily notes open instead of being replaced.

**… → Templates** lists the template folder (your preference, else the Obsidian templates setting, else `Templates`) and creates a note from a template, substituting `{{title}}`, `{{date}}`, `{{time}}` and `{{date:FORMAT}}` variables.

Use **… → Manage notes and folders** for vault operations. The current note starts selected. Use **Choose file…** or **Choose folder…** to pick another entry in the native Files picker. Create a named note or folder, delete the selection or choose **Move or rename** and enter a vault-relative path. Choose **Preview link updates** before **Rename and update links**. Check the sample wikilinks, embeds and Markdown links. If the plan changes, preview it again. Flint leaves ambiguous titles alone and reports notes it could not update. If the index is incomplete, only **Rename only** is available. Deleting moves the file to the vault `.trash` folder by default; choose permanent deletion in preferences if you prefer.

## Send a reference to the agent

In a session Flint pane, **Send to Agent** previews a file reference. In Source mode you can include a short selected excerpt. Flint never sends the whole buffer automatically, and it omits excerpts from common credential files. Review the preview before sending.

## Explore a vault graph

Choose **+ → Flint graph** or run **Open Flint graph**. The graph starts with your default vault if you set one. Otherwise, choose a machine and its exact vault folder. From a saved file note, choose **Note actions → Open local graph** to start at that note without replacing its editor tab. Native Markdown document Things do not belong to a file vault.

**Global** shows the vault. Select a note to inspect its incoming and outgoing links. **Local** follows those links up to five steps in the chosen direction. **Graph settings** lets you show tags, attachments, unresolved links and orphans, exclude files, order colour groups, and adjust the display and layout. Group order matters: the first matching group supplies the colour. A hollow node marks a missing or ambiguous target; it does not open or create a note. **Modified time** plays through saved note modification times, not creation dates.

Search uses a documented subset of Obsidian syntax. An unqualified term matches the relative path, saved text or tags. Spaces mean AND; use `"quoted phrases"`, uppercase `OR`, `-` to exclude, and parentheses. Use `file:` for the file name, `path:` for the vault-relative path, `tag:` for an exact tag or one of its nested tags, and `content:` for saved text. Matching is case-insensitive. For example: `path:projects (tag:work OR content:"release notes") -file:archive`. Flint allows up to eight colour groups and 16 unqualified or `content:` terms across the search, exclusions and groups. Regular expressions and other Obsidian operators are not supported. Exclude and group searches use the same syntax.

Use **List** to search and page through the same visible nodes and inspect their links without the canvas. On the graph, drag the background to pan or drag a node to move it. Pinch, use the wheel or press `+`/`−` to zoom. Use arrow keys to pan, `Home` to fit, `Enter` to open the selected note and `Esc` to clear selection. Graph colours follow the live Pi theme. A Canvas 2D renderer replaces WebGL when acceleration is unavailable or lost. During fast pan and zoom, it moves the last image and redraws when movement stops.

Each viewer needs session **Read** and access to that machine and folder. The pane route does not carry the vault, queries or selected note. The browser receives vault-relative labels and link metadata, never note text or snippets. The graph is read-only and does not send notes to agents. It updates as the index detects saved changes; **Refresh graph** checks saved text again if the watcher missed a change.

## Work with saved notes from Code Mode

With Work on the machine, agents can search saved notes, find backlinks, create a new note from a selected template and preview a Markdown rename with link updates. The exact conversation working folder is the boundary. Review the paths and link updates before approving a rename. Agent tools do not read the browser draft or delete notes. See the [agent guide](docs/agent-guide.md) for tool names and a portable skill.

## Limits

Flint is an editor and metadata surface, not a complete Obsidian replacement. It does not provide Obsidian Canvas, Bases, Sync, themes, CSS snippets or an Obsidian plugin API. Transcluded embeds render read-only; edit the source note to change them. Tables inside lists or blockquotes stay in source form. The vault index is held in memory on the server (note metadata and text, partitioned by machine, workspace and access level) and rebuilt incrementally; it is not persisted to disk.

Flint checks the destination before a move and checks each affected note before rewriting it. The machine file service cannot lock out other programs between a check and a write. Avoid editing or syncing the same files during a move.

Notes up to 4 MiB can be edited. **Read** access gives a read-only view; editing and image writes require **Use** access to the machine and path.

The graph shares the existing in-memory vault index: up to 20,000 saved notes, 4 MiB per note and 128 MiB of note data. A bounded scan can skip unreadable files. A graph response is limited to 20,000 nodes, 100,000 directed links, 2,048 references per note and 12 MiB of JSON. Flint reports a partial graph when it reaches a limit.

## How it works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Note["Markdown note"] --> Buffer["`**Flint buffer**
Raw source`"]
  Buffer --> Modes["Live preview, Source or Reading"]
  Buffer <--> Service["`**FlintService**
Access and hash checks`"]
  Service <--> Vault["Vault files and images"]
```

CodeMirror 6 edits the raw Markdown with cursor-aware decorations, the same broad model as Obsidian Live Preview. That keeps round-trip fidelity and avoids reserialising constructs Flint does not model. The server checks machine and path access for every read and write and confines paths to reachable vault locations.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.flint
```
