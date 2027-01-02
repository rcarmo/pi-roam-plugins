# Changelog

## [1.2.2] - 2027-01-02

- Keep Copilot and file actions within narrow toolbars. Native Markdown documents omit the file picker.

## [1.2.1] - 2027-01-01

- Save editable UTF-8 files up to 2 MiB without closing the Pi Roam connection. If an upload part is missing, Editor leaves the file and draft unchanged.

## [1.2.0] - 2027-01-01

- Open or create a live Markdown document in the session pane. Edit with collaborators, update YAML properties and tables, and send anchored comments.
- Choose the Markdown document view in personal preferences.
- Choose an admitted machine in the file picker. Agent open accepts a machine ID or unique name and keeps paths on the selected machine.

## [1.1.2] - 2027-01-01

- Keep hidden frontmatter and whole-body selections out of **Send to Agent** excerpts in **Live preview**. When editing a table cell, share only the selected cell text with its file line number.

## [1.1.1] - 2027-01-01

- Include the selected Markdown range in the **Send to Agent** preview from **Live preview**, with the same privacy checks as Source.

## [1.1.0] - 2026-12-30

- Add optional GitHub Copilot inline suggestions to writable source files in **Files → Edit** and the **Editor** pane. Use GitHub’s own sign-in on the file’s machine. Suggestions are off by default.

## [1.0.0] - 2026-12-29

- Mark the workspace file editor and its revision-checked local and remote saves as the 1.0 release.

## [0.6.5] - 2026-12-29

- Refresh the read-only state from the filesystem when opening a file. Removing or restoring write permission no longer leaves Editor stuck in the previous state.

## [0.6.4] - 2026-12-26

- Add an agent guide for `rcarmo.editor:agent-guide` in Pi Roam’s built-in Docs.

## [0.6.3] - 2026-12-26

- Type a folder path and choose **Open** to see its contents in the picker. Browsing a folder keeps your current file and edits in place.
- Paths and suggestions use a monospace font again.

## [0.6.2] - 2026-12-26

- Choosing a filename no longer leaves an extra Editor tab behind. Finish pending edits and saves before switching files.
- The file picker and toolbar use compact controls. Editor uses the same monospace type for **Wrap**, **Vim** and the cursor position.
- Property text follows the body font size. Smaller type icons keep their original click targets.

## [0.6.1] - 2026-12-26

- Switch between **Source** and **Live preview** without losing the draft or undo history. These replace the separate **Live** and **View** buttons. **Files** now has one **Edit** entry for Markdown.
- Click names, values and tags to edit them in place in **Live preview**. Use **+** to add a row. Clear a field and press `Enter` to remove it from the draft.
- Edit Markdown tables in place, move between cells with `Tab` and adjust rows, columns and alignment. Follow heading links and see local images without leaving the editor.

## [0.6.0] - 2026-12-26

- Edit supported YAML properties in **View** and apply changes to the draft before saving. Add and remove individual list items without rewriting untouched values or comments. Date and time edits keep the original timestamp precision and offset.
- An open property form blocks agent close requests and must be applied or cancelled before **Save**, switching to source, reverting or reloading. Use source **Edit** for complex YAML and TOML.

## [0.5.10] - 2026-12-26

- Show progress while opening a file in the Editor pane.

## [0.5.9] - 2026-12-26

- Fix the installed web build so Pi Roam can load the shared source editor.

## [0.5.8] - 2026-12-26

- Restore Markdown source highlighting when installed through Pi Roam. The editor and its highlighter now use the same CodeMirror View.

## [0.5.7] - 2026-12-26

- Preview and send the current file reference or a selected source excerpt from a session Editor pane.
- Keep drafts when switching tabs and skip them when an agent requests a close. Open each file in its own tab.
- Refuse a save if another Editor save is in progress or the file has been removed. Recheck the version before overwriting a conflict.

## [0.5.6] - 2026-12-25

- Check the 2 MiB limit before reading an open file or checking for save conflicts. Refuse saves that exceed the limit when encoded as UTF-8.

## [0.5.5] - 2026-12-25

- Select All in the Markdown preview copies the rendered content in that pane. The source editor keeps its own selection shortcuts.

## [0.5.4] - 2026-12-25

- Use shared tab matching when closing editor panes from an agent request. A file-specific request still matches the exact path in each split area.

## [0.5.3] - 2026-12-25

- Use a standard settings row for the prose font and fix saving the selected font.

## [0.5.2] - 2026-12-24

- Moved the file finder into a component shared with Viewer. Suggestions and cached results reset when the workspace, machine, or folder changes.

## [0.5.1] - 2026-12-24

- Added `rcarmo__editor__close` so session agents can close open Editor side-panes (all open tabs or tabs matching an optional `path`).

- Keep inline Markdown code and link colours inside lists and quotes.

## [0.5.0] - 2026-12-24

- Added relative workspace link and image resolution across Editor **View**, cursor-aware **Live** preview, and a new **Rich Markdown** (`rcarmo.editor.markdown`, `.md`/`.mdx`) `FileViewers` entry: resolves `./SPEC.md`, `../src/app.ts#L42` line jumps, `#heading` smooth-scrolling, directory links to **Files**, and `Mod+Click` kept tabs, while loading relative SVG/PNG/JPEG/WebP/GIF/AVIF images via RBAC-checked `Blob` URLs (`placeReachNow` + `reachablePath` with `noFollow`) revoked cleanly on unmount.

## [0.4.2] - 2026-12-24

- Added required `migrate` functions to `EditorFontSizePreference` (v4) and `EditorLineWrapPreference` (v2) so Pi Roam's `pi.preferences` server registers both declarations cleanly without `invalid preference declaration` errors at startup.

## [0.4.1] - 2026-12-24

- Fixed YAML frontmatter syntax highlighting in Edit view by adding a `FrontMatter` Lezer block parser (`before: "HorizontalRule"`, eliminating CommonMark `SetextHeading2` blue-heading bleed) and running Pi Roam's real Shiki `yaml`/`toml` grammar (`useCodeColors`) over frontmatter (`variable` keys, `punctuation` delimiters, `string` scalars, `number` numbers/booleans, `comment` comments), with matching `CSS.highlights` in `pi.files` Source view.
- Upgraded Rendered View frontmatter (across both `rcarmo.editor` **View** and `pi.files.markdown` **Markdown**, including multi-block YAML lists) to full Obsidian-style Properties: property-type icons (text, clock/date, tag, list, checkbox, number, link), bold field names, formatted human-readable dates with calendar icons, rounded tag pills, and Elanor horizontal lines with no outer box.
- Standardized font size (`EditorFontSizePreference` v4, `default: 14` = `0.875rem`) across **View**, **Edit**, and **Source** and removed all fractional `0.94em` / `0.9em` / `0.88em` overrides so prose, YAML frontmatter, inline code, fenced code blocks, and Source lines share one exact `14px` (`1em`) scale.

## [0.4.0] - 2026-12-24

- Restored crisp caret rendering in CodeMirror across WebKit and Blink by setting `-webkit-user-select: text; user-select: text` inside `ShadowRoot`, using the native browser caret (`caret-color: var(--semantic-color-text-primary)`) in standard mode, styling `.cm-cursor` for Vim mode, and keeping `.cm-line` block padding/margins zeroed so caret measurement never drifts.
- Aligned font sizes (`EditorFontSizePreference` v3, `default: 16` = `1rem`) consistently across **View**, **Edit**, and **Source** (`pi.files.text`) without clobbering `.cm-line` heading specificity, while keeping `Source` soft-wrapped by default.
- Added cursor-aware **Markdown Live Preview** (`Live` toolbar toggle, on by default for Markdown files): inline headings with section fold chevrons, bold/italic/strikethrough, inline code pills, clickable links, interactive task checkboxes (`[ ]` / `[x]`), blockquotes & GitHub/Obsidian callouts (`[!note]`, `[!tip]`, `[!warning]`, `[!caution]`), horizontal rules, and fenced code headers — revealing raw Markdown syntax on the active cursor line.
- Separated frontmatter rendering cleanly by mode: **prettified with bold field names** and Elanor horizontal lines in Rendered View (both `rcarmo.editor` View and `pi.files.markdown`), and **YAML/TOML syntax-highlighted** in both Edit view (`.cm-md-fm-yaml-line` + token spans) and `pi.files.text` Source view (`CSS.highlights` `::highlight(rcarmo-fm-*)`).
- Standardized vertical padding and caption styling across figures, drawings, Pele/Mermaid diagrams, and captioned images (`1.4em` symmetrical block rhythm, `0.75em` SVG breathing room, and unified secondary captions).

## [0.3.1] - 2026-12-24

- Unified font sizes (`--editor-font-size`, default `14px`) across **View** (`[data-files-markdown]` and `rcarmo.editor` Preview), **Edit** (CodeMirror), and **Source** (`pi.files.text`), and enabled soft line wrapping by default on **Source** as well.
- Defaulted rendered Markdown prose and headings to **sans-serif** (`Niphra Sans`) and added a **Rendered typeface** (`Sans-serif` / `Serif`) Elanor dropdown in **Your preferences -> Editor**.
- Revised heading scale (`1.75em / 1.45em / 1.24em / 1.1em`) and vertical spacing/padding across both View and Edit (`markdownHeadingLinesField`).
- Replaced the collapsible frontmatter card with consistent **Obsidian-style frontmatter** across View and Edit: Elanor horizontal lines (`Separator`) and bold property headers with zero box chrome.

## [0.3.0] - 2026-12-24

- Enabled soft line wrapping by default (`EditorLineWrapPreference` v2, `default: true`).
- Enabled full Markdown + YAML/TOML frontmatter syntax highlighting in CodeMirror (`@codemirror/lang-markdown` + `MARKDOWN_HIGHLIGHT_STYLE` + `markdownFrontmatterField`) and fixed immediate Shiki token synchronization on initial buffer mount across all 200+ code languages.
- Added a compact collapsible **Frontmatter** preview bar (`parseMarkdownFrontmatter`) rendering scalar fields and list/tag pills cleanly above Markdown buffers, plus a 1-click **Preview** toolbar toggle.
- Added Butterick (*Practical Typography*) Markdown CSS (`64ch` measure, `1.52` leading, restrained `1.28rem / 1.13rem / 1.02rem` headings with ~3:1 top:bottom spacing, and compact Setext frontmatter handling) across both `rcarmo.editor` previews and `pi.files` Markdown tabs.

## [0.2.1] - 2026-12-24

- Fixed full-pane height layout when switching a `pi.files` File tab to **Edit** (`[data-files-shown="rcarmo.editor.edit"]`): promoted `.sheetBody` and its active viewer wrapper `<div>` to a `flex: 1 1 0` column and anchored the Shadow-DOM CodeMirror container with `position: absolute; inset: 0` so the editor fills 100% of the pane above the footer without double scrollbars.

## [0.2.0] - 2026-12-24

- Added workspace fuzzy file typeahead (`EditorService.findFiles` + `WorkspaceSearchPool`) to the **Editor** pane's path input, backed by a 90s-lingering `pi-env` `openFileSearch` in-memory index, `/dir/prefix` & `~/dir/prefix` step completion, `140 ms` adaptive debouncing, `AbortController` cancellation, 0ms optimistic narrowing, and a 64-entry LRU query cache.
- Added inline **Wrap** (`EditorLineWrapPreference`) and **Vim** (`EditorVimPreference`) toggle buttons directly in the editor toolbar so line wrapping and modal Vim editing can be switched in one click without opening Preferences.

## [0.1.0] - 2026-12-24

- Added `rcarmo.editor` (#7) contributing an interactive CodeMirror 6 + Shiki **Edit** viewer to `pi.files` (`FileViewers`) plus a companion splittable **Editor** side-pane (`~side/rcarmo.editor.pane`) for extensionless files (`Makefile`, `Dockerfile`, `.env`).
- Mounted CodeMirror 6 inside an open Shadow Root (`adoptedStyleSheets`, zero `<style>` or inline `style=` CSP violations) powered by Pi Roam's shared Shiki tokenizer (`useCodeColors`, 200+ languages) and `@earendil-works/elanor-code-themes` variables.
- Enforced machine RBAC (`placeReachNow`: `Use` required to save; `Read`-only viewers fall back cleanly to read-only buffers) and SHA-256 / `mtimeMs` optimistic concurrency across local and remote SSH `pi-env` machines (**Reload disk** / **Overwrite remote** on concurrent agent edits).
- Added personal preferences under **Your preferences -> Editor** (Vim keybindings via `@replit/codemirror-vim` with `:w` save, font size `12–18px`, tab width `2/4/8`, whitespace markers, and line wrapping) and `rcarmo__editor__open` in Code Mode.
