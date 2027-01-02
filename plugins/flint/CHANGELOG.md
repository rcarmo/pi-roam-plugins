# Changelog

## [0.3.0] - 2027-01-02

- Add a read-only vault graph with global and local views, saved-link search, groups, modified-time playback and an accessible list. Add graph-only pane tools and bounded saved note neighbours for agents with machine Work.

## [0.2.1] - 2027-01-01

- Wrap note and vault actions in narrow panes. Native Markdown documents omit the file picker.

## [0.2.0] - 2027-01-01

- Open or create a live Markdown document in the session pane. Edit with collaborators, update YAML properties and tables, and send anchored comments.
- Choose the Markdown document view in personal preferences.
- Choose an admitted machine in the file picker. Agent open accepts a machine ID or unique name and keeps paths on the selected machine.

## [0.1.2] - 2027-01-01

- Add agent tools for saved-note search, backlinks, template creation and reviewed Markdown renames in the active working folder.

## [0.1.1] - 2026-12-31

- Open Flint preferences from the gear. Choose the exact vault folder and machine for new panes and daily notes.
- Browse the vault in Files. Open **…** for modes, properties and vault operations. The outline shows heading levels and the current section.
- Use Editor’s property controls, source theme and status bar tools. Keep Flint’s vault types and property ordering.
- Complete links, headings, attachments and tags in context. Keep the cursor and scroll position during autosave and when switching to Reading. Find from Reading opens Source Find.
- Preserve spaces in picked vault names. If an image upload can no longer use the original selection, report whether the file was saved without inserting an embed.
- Show cropped images immediately after a successful write. Prevent cancellation while the write is in progress.

- Use a document icon for Outline in the toolbar and Note actions.
- Insert tables from Note actions, the slash menu or `Mod+Shift+T`. Live preview recognises tables as parsing progresses, including top-level tables indented up to three spaces.
- Append tags inline beside existing tags, with wrapping at narrow widths.

## [0.1.0] - 2026-12-29

- Add Flint, an Obsidian-style Markdown vault editor with Live preview, Source and Reading modes over one raw-source buffer.
- Add wikilinks, embeds, inline tags, highlights, comments, footnote references, math markers, block IDs, outline, backlinks and vault search.
- Add typed property editing with add, rename, remove, reorder and type switching while preserving untouched YAML.
- Add editable tables, image insert by picker, paste or drag-and-drop, Obsidian image sizes, drag resizing and canvas cropping.
- Add slash inserts, note, tag and callout completion, Obsidian-style formatting shortcuts, smart paste and optional Vim keybindings.
- Add debounced autosave with SHA-256 conflict protection, new-note and daily-note actions, and agent open and close tools.
- Render KaTeX inline and block math and Mermaid diagrams in Live preview and Reading, with source revealed on cursor entry.
- Render note, heading and block transclusions with cycle protection; add footnote hover popovers and reference/definition navigation.
- Store property types vault-wide in `.obsidian/types.json`; resolve and complete wikilinks by alias; apply `cssclasses`.
- Add a file explorer with create, rename/move with previewed vault-wide link updating, trash or permanent delete, and templates with `{{title}}`/`{{date}}`/`{{time}}` variables. Daily notes honour Obsidian daily-notes settings.
- Give every callout type its own icon and colour, with custom callout definitions in preferences; preserve table formatting on cell edits.
- Serve completion, tags, backlinks, search and wikilink resolution from an incremental in-memory vault index with honest truncation reporting.
