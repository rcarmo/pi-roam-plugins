# Editor

Edit code, configuration files and Markdown on a local machine or SSH host. Open files from **Files** or search for them in the **Editor** pane beside the conversation.

[![Editor showing a TypeScript file with the workspace picker, cursor position, Wrap, Vim, Find, Send to Agent and Save.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-pane.png)

## Edit a Markdown document

In the Editor session pane, choose **Choose a document** to open an existing Markdown document or **+ New document** to create one in this session. Changes are shared live. Live preview offers YAML properties and editable tables. **Comment on selection** sends an anchored comment to the document's owning session. **Send to Agent** in the pane offers a separate, reviewed excerpt to this pane's conversation.

Choose the renderer under **Your preferences → Editor → Markdown document view**. **Automatic** uses Editor when active and otherwise uses the built-in view. Choose Flint explicitly when installed and enabled. A disabled or missing choice falls back to **Built-in** without changing the saved preference.

Markdown documents do not use machine folders, vault indexing, disk image uploads or Copilot. For a filesystem target, choose **File machine** when the pane offers multiple machines, then find the file on that machine. Changing the search machine leaves the current file open.

## Open and search a file

In **Files**, open a source file, shell script, SQL query or Markdown document. If it opens in another view, choose **Show as → Edit** in the **File** pane. For example, open a Markdown file: it starts in **Live preview**. Tick a task or change a heading, then choose **Save** (`Mod+S`) to write the file.

For files without an extension, such as `Makefile` and `Dockerfile`, choose **+ → Editor** or run **Open editor pane**. Type part of a name, use the arrow keys to select a match and press `Enter`. You can also type a path and choose **Open**. Use `Tab` to complete a path such as `/dir/prefix`.

To browse a folder, type its path and choose **Open**. The picker adds a trailing slash and lists matches in that folder. You can browse without leaving your current file, even with unsaved edits.

Choosing a file replaces the current Editor tab. If the file is already open, Editor switches to that tab. Apply or cancel any open property edit, then **Save** or **Revert** your changes before switching files.

**Read** access to the machine lets you view permitted files with line numbers and search with **Find** (`Mod+F`). `Mod` means `Cmd` on macOS and `Ctrl` elsewhere. Editing requires **Use** access, write permission on the file and a UTF-8 file no larger than 2 MiB. Reopening the file checks its current write permission.

## Save or discard changes

Choose **Save** (`Mod+S`) to write your changes to the same file. With **Vim** enabled, you can also use `:w`. **Revert** discards your edits and restores the version you last opened or saved, without reading the file again.

Before saving, the server checks the file’s SHA-256 hash. If the contents have changed since you opened or saved the file, the editor keeps your draft and offers two choices:

- **Reload disk** discards your draft and loads the version the server found during the check.
- **Overwrite remote** replaces the version reported by the conflict. If the file changes again before you choose this, the editor reports another conflict instead of overwriting the newer version.

A save never creates a replacement for a file that was removed. Editor saves to the same file cannot overlap, but another process can still write between the check and the write. Each tab has its own draft. Other viewers do not see your edits until you save.

## Edit and preview Markdown

Use the switch at the top of the pane. Both modes edit the same draft and share undo history.

- **Source** shows line numbers, Markdown punctuation and the full YAML or TOML header. Opening a file at a specific line starts here.
- **Live preview** formats the text around the cursor. Edit properties above the body, fold headings and tick tasks in place. Move the cursor to a line to see its Markdown syntax.

Follow `./SPEC.md` to open another file, `../src/app.ts#L42` to jump to a line or `#heading` to move within the file. `Mod+Click` opens a separate tab without moving focus. Folder links open **Files**. Relative images resolve from the document’s folder, up to 16 MiB per image.

## Edit properties in Live preview

Property names, values, tags and inputs use the same font size as the document body. Click a name to rename it. Click a value, type icon or tag to edit it in place. Dates and times use the browser’s picker. `Mod+Click` opens a property link instead of editing it.

Select **+** beside **Properties** to insert a row. Type a name, press `Tab` or `Enter`, then type the value. The icon on the left selects the field type. For lists, **+** beside the items appends another item.

[![Live preview with a new property in the name and value columns above a Markdown table.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-properties.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-properties.png)

Press `Enter` or select the tick to apply the change to your draft. `Escape` or the cross cancels it. Clear a name or value and press `Enter` to remove the property. Clearing a list item removes just that item unless it was the last one. **Save** writes the draft to disk.

Use **Source** for nested maps, multiline values, anchors, duplicate keys, TOML or a change of YAML type. Editing a timestamp preserves its original precision and offset.

## Edit a Markdown table

In **Live preview**, click a cell to edit it. Use `Tab` or `Enter` to move forward and `Shift+Tab` to move back. Moving forward from the last cell adds a row. Press `Escape` to return to the document.

Select a cell and use the controls above the table to insert or delete a row or column, or change the column alignment. Right-click a cell to focus those controls. Changes update the draft in standard Markdown table syntax. Pasted lines become one line and literal pipes are escaped. Use **Source** to edit the pipes and delimiter row directly.

Tables inside lists or quotes and tables over 4,096 cells stay in source form.

## Send a file reference or excerpt

In the session’s **Editor** pane, choose **Send to Agent** to preview a file reference. To include a short excerpt, first select a range in the editor. Both **Source** and **Live preview** share the selected Markdown as source text. In **Live preview**, the excerpt excludes hidden frontmatter. If you are editing a table cell, only text selected within that cell is included. **Select All** in the document shares only the file reference.

Editor limits excerpts to 1,200 characters. It omits excerpts from common credential files and excerpts where it detects a private-key block or credential assignment. Check the preview for private material before sending. The **Files** viewers do not offer this action.

## Set editing preferences

For Markdown, **Wrap**, **Vim** and **Find** sit beside the cursor position at the bottom of the pane. **Wrap** and **Vim** change your personal preferences. Soft wrapping is on by default. It fits long lines to the pane without inserting line breaks. Vim keybindings are off by default.

In **Your preferences → Editor**, turn off **Open Markdown in Live preview** to start in **Source**. You can also show whitespace markers or set the tab width to 2, 4 or 8 spaces (default 2). Choose a font size from 12 to 16 pixels or 18 pixels. Both modes default to 14 pixels (`0.875rem`). For rendered prose, choose **Sans-serif** (Niphra Sans, the default) or **Serif**.

## Set up GitHub Copilot

Inline suggestions are off by default. If you enable them, typing in a writable source file sends the current draft, including unsaved edits, through Pi Roam to GitHub’s language server on the file’s machine. It sends context to GitHub. Use a private, trusted machine account. The editor skips common credential files and some credential patterns, but cannot detect every secret.

1. Install the [native Copilot Language Server](https://github.com/github/copilot-language-server-release) for the file machine’s operating system and processor as `~/.local/bin/copilot-language-server` (`copilot-language-server.exe` on Windows). The machine must support pi-env process pipes. Editor does not download the server or run it on a different machine.
2. In **Your preferences → Editor**, enable **GitHub Copilot inline suggestions**. This applies to both **Files → Edit** and the **Editor** pane.
3. Open a writable source file, choose **Copilot**, then **Sign in to GitHub Copilot**. Copy the code, choose **Continue to GitHub** and enter it on GitHub. This uses the language server’s device flow, not Pi Roam’s model provider. Repeat on each machine.

Type and pause. Press `Tab` to insert a suggestion or `Escape` to dismiss it. Undo removes the insertion. You still need to save. Use Insert mode in Vim and **Source** for Markdown. Suggestions require one empty selection and a draft of at most 262,144 UTF-16 code units. Editor skips suggestions that would silently remove text.

Choose **Copilot: sign out** to sign out on that machine. Turning off the preference stops suggestions but does not sign you out. Editor gives the language server a separate profile per person and machine under `~/.local/share/rcarmo-editor/copilot/`. Profiles do not isolate users who share an operating system account.

## Open a file at a line in Code Mode

`rcarmo__editor__open({ path: "src/app.ts", line: 42 })` opens the file at line 42 in the session’s **Editor** pane. The `path` can be absolute or relative to the conversation’s working folder. The optional `line` starts at 1.

`rcarmo__editor__close` requests closing Editor tabs in the session. Pass `path` to target tabs for that exact file. Tabs with unsaved edits or a save in progress stay open. An agent can open a separate file tab. A folder address fills the picker instead of opening a text buffer.

## How the editor handles files

`EditorService` checks machine and path access with `placeReachNow` and `reachablePath` on each read and save. It uses `pi-env` to read and write files. The browser handles editing and syntax highlighting.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Files["File or Editor pane"] --> CM["CodeMirror 6"]
  Shiki["Shiki highlighting"] --> CM
  CM <--> Server["`**EditorService**
Check access and revision`"]
  Server <--> Disk["File on disk"]
```

The plugin registers **Edit** (`rcarmo.editor.edit`) with `pi.files` through `FileViewers`. The **Editor** pane (`~side/rcarmo.editor.pane`) shares Viewer’s file finder. It waits 140 ms after typing, caches recent searches and uses `openFileSearch` when available.

CodeMirror 6 runs in a `ShadowRoot` with `adoptedStyleSheets`. `@replit/codemirror-vim` provides Vim mode. The browser displays local images through temporary `Blob` URLs.

`useCodeColors` highlights visible code with Pi Roam’s shared Shiki engine. Shiki has grammars for over 200 languages, including `yaml` and `toml` for frontmatter. Colours come from `@earendil-works/elanor-code-themes` and follow your chosen palette, including all 56 in **Themes**.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.editor
```
