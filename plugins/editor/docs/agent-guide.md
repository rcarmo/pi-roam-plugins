# Show a file at a specific line

When discussing a change or an error, open the relevant source line beside the conversation. Editor tools control session tabs. They cannot read a draft, apply a patch or save a file.

## Open the right file

Inspect `api("rcarmo__editor")` in Code Mode. For example, `rcarmo__editor__open({ path: "src/app.ts", line: 42 })` shows the file to session viewers. The optional line starts at 1. Relative paths use the conversation’s working folder. For another machine, pass its `machine` ID or unique name and an absolute or `~/` path. A relative path uses the conversation’s folder only on that same machine. Check the returned machine and path.

Each viewer needs Read access to the machine and access to that path. Editing requires Use, write permission on the file and UTF-8 text up to 2 MiB; each read rechecks that permission. To discuss unsaved text, ask the person to select a short excerpt in **Source** or **Live preview** and review **Send to Agent** for sensitive details. In **Live preview**, they can select body text or text in the active table cell. Hidden frontmatter stays out of the excerpt. **Select All** in the document shares only the file reference.

Use `rcarmo__editor__open({ document })` to open a native Markdown document by ID. This is separate from `path`, `line` and `machine`. The agent needs Read on the document through this session; each viewer still needs their own access. Use `rcarmo__editor__close({ document })` to request closing tabs for that exact ID. The acknowledgement is `{ closed: true }`. Pending collaborative edits, property or comment forms, table input and Send previews can keep a tab open.

Document creation in the pane, choosing the renderer in personal preferences, reviewing a selection and sending an anchored comment are person actions. Use the native document tools for admitted text reads and edits. The pane tools never return document text.

## Protect local drafts

A conflicting save keeps the draft. Ask before suggesting **Reload disk**, which discards edits, or **Overwrite remote**, which replaces the conflicting version after another check. **Revert** restores the last opened or saved text without rereading disk.

Use `rcarmo__editor__close({ path })` for the exact file. This requests closure only. Open property edits, unsaved drafts and saves in progress can keep tabs open.

## Leave Copilot setup to the person

Only the person can enable inline suggestions in **Your preferences → Editor**, sign in with GitHub or accept a suggestion. The language server runs on the file’s machine. Never ask for a device code or token. Editor tools cannot request suggestions or read authentication state.
