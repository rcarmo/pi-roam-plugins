---
name: kanban-edit
description: Create a starter Kanban board or safely update lanes and cards while people share the saved board.
---

# Edit a shared Kanban board

For native Things, use `board__make` for a new starter or pass `board` to `board__read`. Use the returned revision and IDs for edits and guidance. Native edits need Write but not File editor. Do not mix `board` with `path` or `machine`.

For files, follow the steps below.

Read `rcarmo.kanban:agent-guide` and discover available tools. Confirm the machine and `.kanban.md` path. If the session lacks the local File editor grant or Change board is off, ask a person to enable it; do not write around the refusal.

1. For a new board, use `board__create` with the intended empty lanes and an unused path in an existing folder. For an existing board, start with `board__read`.
2. Use the full revision and item IDs from the latest read. Group related changes in one `board__change` batch. Prefer archiving to deletion; confirm permanent or populated-lane removals.
3. On conflict, reread and see whether the intended change still makes sense. Do not retry old IDs with a fresh revision or replace the Markdown as a fallback.
4. Use `board__guide` for a temporary pointer or callout. Read the new revision before referring to item IDs after a save. Guides do not edit the board.
