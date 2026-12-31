# Open a vault note in Flint

Flint shows Markdown notes beside the conversation with Obsidian-style live preview, properties, wikilinks, transclusions, KaTeX math, Mermaid diagrams, tables, image editing and native Files navigation. Its agent tools only open and request closing panes; they do not read drafts, edit notes or save files.

## Open the right note

Inspect `api("rcarmo__flint")` in Code Mode. For example, `rcarmo__flint__open({ path: "Notes/Project.md", line: 42 })` opens the note for everyone viewing the session, scrolled to line 42. Relative paths use the conversation's working folder. For another machine, pass its `machine` ID and an absolute path. Check the returned machine and path.

Each viewer needs Read access to the machine and access to that path. Editing requires Use access and a UTF-8 Markdown note no larger than 4 MiB. Opening a pane does not grant access to the note or expose its contents to the agent.

## Protect local drafts

Flint drafts are local to each tab. Autosave and manual saves check the on-disk SHA-256 hash; an external change produces a conflict instead of a silent overwrite. Ask the person before suggesting **Reload disk**, which discards the local draft, or **Overwrite remote**, which replaces the conflicting version after another check.

Use `rcarmo__flint__close({ path })` to request closing tabs for an exact note, or omit `path` to request closing Flint tabs in the session. The result is `{ requested: true }`: it does not promise that a tab was present or closed. Open property forms, unsaved drafts and note or image writes in progress stay open.

## UI-only steps

The gear opens **Your preferences → Flint**. A person chooses the machine and folder for their default vault. New Flint panes and daily notes use that exact folder on the selected machine. Agent paths still resolve in the conversation, independent of anyone’s preferences. For file operations, use **… → Manage notes and folders**. Properties use the same editor as Editor above the note in Live preview and Reading.

Property edits, table inserts and edits, image insert, resize and crop, conflict choices, creating a note from an unresolved wikilink, renaming or deleting files (including vault-wide link updates), creating notes from templates, and **Send to Agent** are person-controlled UI actions. To insert a table, use **Note actions → Insert table** in Live preview or Source of a writable note. To append a tag, use **+** beside the tags in **Properties**. Ask the person to preview link updates before renaming and check any skipped notes afterwards. If the vault index is incomplete, the person can rename without updating links. Deletions go to the vault `.trash` unless the person chose permanent deletion. To discuss note text, ask the person to select a short excerpt in Source mode and review **Send to Agent** for sensitive details. Flint never sends the whole buffer automatically.
