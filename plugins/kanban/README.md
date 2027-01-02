# Kanban

Create a Kanban board in a Pi Roam workspace or open a `.kanban.md` file in the Kanban session pane. Edit cards and move them between lanes.

[![Kanban side-pane showing Backlog, In Progress and Done lanes for sprint.kanban.md, with an Ops roadmap board link, a multiline card, a completed card and a collapsed Archive bar.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/kanban-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/kanban-pane.png)

## Work on a kanban board Thing

In a session or project, choose **+ New → Kanban board**. A new board starts with Backlog, In progress and Done. Open the Thing in its main view or pick it in the **Kanban** session pane. Choose **New kanban board** in the pane to create a starter in that session. Native Things use Pi Roam’s **Read** and **Write** permissions, not machine access or the File editor grant.

Board edits stay in your pane until you choose **Save**. A clean view loads new saved revisions. If you have an edit in progress, the editor keeps it instead of replacing it. Presence, guidance and recent activity are shared only with viewers of the same Thing through the same workspace. **Send to Agent** previews the saved Thing ID, revision and any selected saved card, not your draft.

## Open a board file without taking over plain Markdown

To try it, save this starter board as `sprint.kanban.md` in a workspace folder:

```md
---

## Backlog

- [ ] Explore new ideas
- [ ] Read the docs

## In Progress

- [ ] Set up workspace
- [ ] Try the kanban editor

## Done

- [x] Ship initial board
```

Choose **Kanban** from a session’s `+` menu (or run **Open kanban board** from the command palette) and pick any `.kanban.md` file in the workspace finder. Drag a card to **In Progress**, or choose **Move to In Progress** from its `⋯` menu. Valid board changes autosave after a short idle delay; **Save** (`Mod+S`) writes immediately when you do not want to wait. Editing a file needs **Use** access to the machine; with **Read** access the board opens **Read-only**. Plain `.md` files keep their normal **Files** viewer.

To inspect the underlying text at any time:

- Switch the toolbar toggle from **Board** to **Source** to read the exact Markdown (including any unsaved draft changes) in a selectable `<pre>` view.
- Choose **Open in Files** to open the same path in Pi Roam’s native **Files** pane.

## Edit lanes, cards and board links

With **Write** on a Thing or **Use** on a file’s machine, changes stay in a local draft until you choose **Save** (or press `Cmd+S` / `Ctrl+S`). **Revert** restores the last opened or saved snapshot without rereading disk.

- **Lanes:** The card count appears at the end of each lane heading. Choose **Add lane** to append a `## ` heading. Use a lane’s `⋯` menu to **Rename lane**, **Move lane left**, **Move lane right** or **Delete lane** (populated lanes ask for confirmation first).
- **Cards:** Choose **Add card** at the bottom of a lane, tick a card’s checkbox to toggle `- [ ]` and `- [x]`, or open a card’s `⋯` menu for **Edit card**, **Move card up**, **Move card down**, **Move to `<Lane>`**, **Archive card** and **Delete card**. `Shift+Enter` adds indented continuation lines inside a card; `Enter` applies the edit and `Escape` cancels.
- **Drag and keyboard navigation:** Drag any card by its grip to reorder within a lane or drop into another lane. From the keyboard, use the arrow keys and `Home` or `End` to move across lane headings, cards, **Add card** controls, the **Archive** list and the toolbar. With a card focused, press `Alt+ArrowUp` or `Alt+ArrowDown` to reorder within the lane, `Alt+ArrowLeft` or `Alt+ArrowRight` to move to an adjacent lane while keeping focus, `E` or `F2` to edit, `X` to toggle completion, `C` to add a card, `A` to archive, `Delete` or `Backspace` to delete, and `O` to open a linked board. With a lane heading or card focused, press `Shift+N` to add a lane, `R` to rename the lane, `Alt+Shift+ArrowLeft` or `Alt+Shift+ArrowRight` to reorder the lane, and `Shift+Delete` to delete it. On an archived card, press `U` to restore it. Press `Enter` to activate a focused lane or card and dismiss its outer keyboard highlight. Clicking empty board space dismisses the highlight without changing the selection. Press `V` to switch between **Board** and **Source**, `Shift+A` to toggle **Archive**, and `Escape` to cancel an active drag, close an inline form or clear the selection without discarding unsaved board edits.
- **Keyboard shortcuts reference:** Press `?` with the board, a lane or a card focused, or choose **Keyboard shortcuts** in the toolbar. The reference opens inside the owning Kanban pane, shows the first active binding (including remapped two-step chords) alongside other built-in defaults, and hides write actions when the board is read-only. Choose **Open keyboard shortcut settings** and search for Kanban in **Preferences → Keyboard shortcuts** to inspect or change any binding. Pi commands and chords take precedence over `?` and default arrow navigation, while text fields keep typing keys for the draft. Press `Escape` or choose **Close keyboard shortcuts** to return focus to where you opened the reference.
- **Board file links:** When editing a file, card text supports `[[board]]`, relative paths such as `[[../shared/backlog]]`, custom labels with `[[../shared/backlog|Shared backlog]]`, and relative Markdown links to `.kanban.md` files. Clicking a link resolves it in the current board’s workspace context and opens or focuses its **Kanban** tab, or reports an inline error when the target is missing or outside your folder access.

## Preserve surrounding Markdown and handle conflicts

Kanban preserves UTF-8 byte-order marks, LF or CRLF line endings, leading YAML frontmatter or preamble prose before the first `## ` lane, `---` + `## Archive` sections, and trailing `%% kanban:settings ... %%` blocks. If a `.kanban.md` file contains malformed frontmatter or non-task content inside a lane that cannot round-trip without data loss, it opens **Read-only (unsupported Markdown)** with a line-numbered diagnostic so you can inspect **Source** or **Open in Files** safely.

## How board reads and saves work

For a file-backed board, every read, link lookup and save checks your live machine and folder access on the server. Saving re-reads the regular file (`noFollow`) and verifies its path-bound SHA-256 revision before writing.

```mermaid
---
config:
  flowchart:
    curve: step
    rankSpacing: 34
    nodeSpacing: 28
---
flowchart LR
  File["`**.kanban.md file**
Workspace machine`"]
  Server["`**Pi Roam server**
Check access and SHA-256`"]
  File <--> Server
  subgraph Client["Browser"]
    Board["`**Board view**
Lanes, cards and links`"]
    Source["`**Source view**
Selectable Markdown`"]
    Share["`**Send to Agent**
Reviewed summary`"]
  end
  Server <--> Board
  Server --> Source
  Board --> Share
```

- Viewers with **Read** access see a **Read-only** badge and can browse lanes, follow board links and view **Source**, while editing controls stay disabled. If **Use** access is revoked while a draft is open, saving switches the pane to **Read-only** without discarding your draft so you can still copy it from **Source**, confirm **Revert** to discard local edits, or choose **Reload disk** after access is restored.
- Failed saves and failed disk reloads report the error and keep your unsaved draft (and any conflict notice) in place.
- Autosave and manual **Save** use the same revision check. If the Thing or file changed after you opened it, saving stops without replacing the newer revision and shows a conflict alert; **Reload** asks for confirmation before discarding local edits. External file processes have no kernel-level compare-and-swap between the server’s check and write.
- **Send to Agent** previews the saved path, revision, counts and optional selected card summary and ID. It refuses to send if the saved revision or your access changed. It does not share draft text.

## Work together

People who have the same board open in a session see each other’s pointers and which saved item a form is editing. Choose a viewer’s name to follow their focus or pointer. Scrolling or clicking on the board stops following, as does pressing Tab in the editor. Agent guidance can highlight items and add short callouts without changing the file. Open a callout to locate its card or lane, then choose **Back to previous position** to restore your scroll position on the same revision. **Dismiss guidance** hides the current guidance in your tab; a new guide can still appear.

A clean pane reloads changed files in place. If you have an open form or a local draft, Kanban keeps it and shows the conflict instead. If the exact saved revision comes back, the conflict clears without discarding the draft. If the file disappears or can no longer be checked, editing pauses until Kanban can verify the file again. When a board is unavailable or read-only, **Revert** asks before discarding local work. **Activity** lists recent saves and disk updates with affected lanes and cards where they can be identified. Choose **Locate** next to a change in the current revision to see it on the board. Activity is bounded and stays in the active session; it is not an audit log. File changes made outside that session’s Kanban controls have no attributed author.

Kanban shows where a saved agent change landed. It does not show the steps of an in-progress batch. Callouts locate their item when selected; they do not have pinned connectors. **Revert** resets the local draft, not individual saved edits.

Agents can open, close, read and guide boards in the session’s folders with Work on the machine and the relevant tool switch on. To let them save, open **Settings → Agent tools → Kanban** in the session, make a local override, leave **Change board** on and use **Share** to grant **File editor** to the session’s agents. An ordinary **Editor** role or Work alone does not grant writes. See `rcarmo.kanban:agent-guide` in Docs for the revision-checked batch API and the portable `kanban-edit` skill. Agents with the same write grant can create a new board with named lanes in an existing session folder.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.kanban
```
