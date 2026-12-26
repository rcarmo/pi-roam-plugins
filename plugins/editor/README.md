# Editor

Edit code, configuration files and Markdown on a local machine or SSH host. Open files from **Files** or search for them in the **Editor** pane beside the conversation.

[![Editor suggesting files that match “file-ops” above a TypeScript file, with Wrap and Vim enabled and Find, Revert and Save in the toolbar.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-pane.png)

## Open and search a file

In **Files**, open a source file, shell script, SQL query or Markdown document. If it opens in another view, choose **Show as → Edit** in the **File** pane.

For files without an extension, such as `Makefile` and `Dockerfile`, choose **+ → Editor** or run **Open editor pane**. Type part of a name, use the arrow keys to select a match and press `Enter`. You can also type a path and choose **Open**. Use `Tab` to complete a path such as `/dir/prefix`.

**Read** access to the machine lets you view permitted files with line numbers and search with **Find** (`Mod+F`). `Mod` means `Cmd` on macOS and `Ctrl` elsewhere. Editing requires **Use** access and a UTF-8 file no larger than 2 MiB.

## Save or discard changes

Choose **Save** (`Mod+S`) to write your changes to the same file. With **Vim** enabled, you can also use `:w`. **Revert** discards your edits and restores the version you last opened or saved, without reading the file again.

Before saving, the server checks the file’s SHA-256 hash. If the contents have changed since you opened or saved the file, the editor keeps your draft and offers two choices:

- **Reload disk** discards your draft and loads the version the server found during the check.
- **Overwrite remote** replaces the version reported by the conflict. If the file changes again before you choose this, the editor reports another conflict instead of overwriting the newer version.

A save never creates a replacement for a file that was removed. Editor saves to the same file cannot overlap, but another process can still write between the check and the write. Drafts are local to the tab, not live co-edited.

## Edit and preview Markdown

**Live** is on by default. It shows the Markdown syntax on the line you’re editing and formats the surrounding text, including bold, italics, strikethrough and inline code. Turn it off to see the raw markup throughout the file. Headings, links and code stay highlighted.

You can fold headings, use **Copy** on fenced code blocks and read GitHub or Obsidian callouts such as `> [!note]` and `> [!warning]`. Ticking a task changes `- [ ]` to `- [x]` in the draft. Save to keep the change.

**View** switches between editing and reading the rendered draft, including unsaved edits. To start in reading mode, choose **Show as → Rich Markdown** for `.md`, `.markdown`, `.mdown`, `.mkd` or `.mdx` files.

- Follow `./SPEC.md` to open another file or `../src/app.ts#L42` to jump to line 42. `Mod+Click` opens a separate tab without moving focus. Folder links open **Files**. In **View**, `#heading` scrolls to the matching heading.
- Relative images such as `./assets/arch.svg` and `../docs/plot.png` resolve from the document’s folder. The limit is 16 MiB per image. **View** uses an image’s title as its caption unless the image is itself a link.
- **View** displays YAML or TOML frontmatter as properties with field types, dates and tags. **Edit** highlights the original syntax. The plugin also formats frontmatter in the built-in Markdown viewer and highlights it in **Source** where the browser supports `CSS.highlights`.

## Send a file reference or excerpt

In the session’s **Editor** pane, choose **Send to Agent** to preview a file reference. To include a short excerpt, first select a range in the source editor. The action never includes the entire buffer, and it omits excerpts from common credential files. In Markdown, turn off both **View** and **Live** to include source text. Check the preview for private material before sending. The **Files** viewers do not offer this action.

## Set editing preferences

The **Wrap**, **Vim** and **Live** buttons change your personal preferences. Soft wrapping is on by default in **Edit** and **Source**. It fits long lines to the pane without inserting line breaks. Vim keybindings are off by default.

In **Your preferences → Editor**, turn on whitespace markers or set the tab width to 2, 4 or 8 spaces (default 2). Choose a font size from 12 to 16 pixels or 18 pixels. **View**, **Edit** and **Source** default to 14 pixels (`0.875rem`). For rendered prose, choose **Sans-serif** (Niphra Sans, the default) or **Serif**.

## Open a file at a line in Code Mode

`rcarmo__editor__open({ path: "src/app.ts", line: 42 })` opens the file at line 42 in the session’s **Editor** pane. The `path` can be absolute or relative to the conversation’s working folder. The optional `line` starts at 1.

`rcarmo__editor__close` requests closing Editor tabs in the session. Pass `path` to target tabs for that exact file. Tabs with unsaved edits or a save in progress stay open. Switching tabs keeps the draft, and opening another file in the Editor pane uses a separate tab.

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

The plugin registers **Edit** (`rcarmo.editor.edit`) and **Rich Markdown** (`rcarmo.editor.markdown`) with `pi.files` through `FileViewers`. The **Editor** pane (`~side/rcarmo.editor.pane`) shares Viewer’s file finder. It waits 140 ms after typing, caches recent searches and uses `openFileSearch` when available.

CodeMirror 6 runs in a `ShadowRoot` with `adoptedStyleSheets`. `@replit/codemirror-vim` provides Vim mode. The browser displays local images through temporary `Blob` URLs.

`useCodeColors` highlights visible code with Pi Roam’s shared Shiki engine. Shiki has grammars for over 200 languages, including `yaml` and `toml` for frontmatter. Colours come from `@earendil-works/elanor-code-themes` and follow your chosen palette, including all 56 in **Themes**.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.editor
```
