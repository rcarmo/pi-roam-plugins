# Changelog

## [0.7.2] - 2027-01-02

- Wrap mode and status separately from board actions in both file panes and native boards.

## [0.7.1] - 2027-01-01

- Autosave valid Kanban board changes after a short idle delay, for native Things and workspace files. Keep manual Save for immediate writes and preserve conflicts, access loss and save refusals as reviewable local drafts.

## [0.7.0] - 2027-01-01

- Navigate lanes, cards, archived items, the toolbar and **Source** from the keyboard with spatial arrow keys, `Home`/`End`, `Enter`/`Space` activation and `Escape` cancellation across both native board Things and `.kanban.md` files.
- Register Kanban navigation and editing actions as Pi Roam commands with editable shortcuts in **Preferences → Keyboard shortcuts**, keeping `Alt+Arrow` card moves, `E`/`F2` card editing and `Cmd+S`/`Ctrl+S` save as defaults.
- Open a pane-local **Keyboard shortcuts** reference from the toolbar or with `?`. It reflects active and remapped bindings, omits editing actions when read-only and returns focus on close.

## [0.6.0] - 2027-01-01

- Create, edit and mention workspace kanban board Things. Open them in the native view or select them from the session pane. Thing edits use Read and Write permissions and check the saved revision.
- Accept an admitted machine ID or name when targeting files. Switch machines in the file picker without retargeting the open editor.

## [0.5.2] - 2027-01-01

- Create a starter board in Code Mode using the same File editor grant as structured edits.
- Ship a portable skill for revision-checked collaboration.

## [0.5.1] - 2026-12-29

- Return to the previous board position after opening an agent’s callout. Following another viewer leaves an open form in place.

## [0.5.0] - 2026-12-29

- Version milestone for Markdown boards and revision-checked card edits. File format and behaviour are unchanged.

## [0.1.0] - 2026-12-29

- Add the **Kanban** session side-pane (`rcarmo.kanban`) for `.kanban.md` workspace boards while keeping plain `.md` files in **Files**.
- Support lane creation, renaming, reordering and deletion; card creation, multiline editing, completion, archiving, drag-and-drop movement and keyboard movement (`Alt+Arrow` and card menu actions).
- Preserve YAML frontmatter, preamble notes, `## Archive` sections, `%% kanban:settings %%` blocks, BOMs and line endings on save, and open unsupported Markdown structures read-only instead of making lossy writes.
- Follow `[[board]]`, relative path and `[[board|label]]` links across workspace boards, provide **Source** and **Open in Files** access, **Send to Agent** summaries, SHA-256 conflict detection, and `rcarmo__kanban__board__open` / `rcarmo__kanban__board__close` pane tools.
- Share item-relative presence, optional following and guidance while keeping drafts local. Clean panes refresh and dirty panes report conflicts. The session’s Activity list distinguishes Kanban saves from unattributed disk updates.
- Add structured agent reads and guidance and atomic semantic edits with full revision checks. Require the session-local File editor grant for agent saves. Pin Send to Agent previews to the saved revision.
