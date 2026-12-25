# Editor

Interactive CodeMirror 6 + Shiki in-pane file editor (`rcarmo.editor`) for local and remote SSH `pi-env` machines, with SHA-256 optimistic concurrency, Vim keybindings, and RBAC read-only fallback.

## CodeMirror 6 + host Shiki editor

Open any code, configuration, shell, SQL, or Markdown file from **Files** (or run **Open editor pane** / `rcarmo__editor__open` for extensionless files such as `Makefile` and `Dockerfile`). The editor mounts CodeMirror 6 inside a CSP-clean Shadow Root (`adoptedStyleSheets`) and streams visible viewport lines through Pi Roam's shared Shiki engine (`200+` languages), matching `@earendil-works/elanor-code-themes` and all 56 **Themes** palettes with zero grammar duplication.

[![Editor pane showing a TypeScript file highlighted with Elanor Shiki tokens inside CodeMirror 6, with language and VIM badges, cursor coordinates, Find, Revert, and Save actions, and a concurrent-edit conflict banner.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/editor-pane.png)

## Features

- **`FileViewers` integration + workspace fuzzy typeahead:** Contributes **Edit** (`rcarmo.editor.edit`) to `pi.files` (`FileViewers`) across code, config, shell, query, and markup extensions, alongside `~side/rcarmo.editor.pane` featuring a debounced (`140 ms`), LRU-cached workspace fuzzy file finder shared with Viewer, backed by `pi-env`'s in-memory `openFileSearch` daemon and `/dir/prefix` step completion.
- **Inline Preview, Wrap (on by default) & Vim toggles:** Switch soft line wrapping (**Wrap**, enabled by default), modal Vim keybindings (**Vim**, `:w` to save), and rendered Markdown **Preview** directly from the editor header bar.
- **Cursor-aware Markdown Live Preview & relative workspace links/images:** Inline Markdown rendering (**Live** toggle, enabled by default for `.md` files) with collapsible headings, bold/italic/strikethrough, inline code pills, clickable workspace links (`./SPEC.md`, `../src/app.ts#L42`, `#heading` smooth-scroll, `Mod+Click` kept tabs, directory links opening **Files**), revocable `Blob`-URL relative images (`./assets/arch.svg`, `../docs/plot.png`), interactive `- [ ]` / `- [x]` task checkboxes, Obsidian/GitHub callouts (`> [!note]`, `> [!warning]`), and fenced code Copy headers — plus **Rich Markdown** (`rcarmo.editor.markdown`) in **Show as** for `.md` and `.mdx` files.
- **Mode-appropriate frontmatter & unified View / Edit / Source typography:** Prettifies YAML/TOML frontmatter in Obsidian Properties style (property-type icons, **bold field names**, formatted dates, rounded tag pills, and Elanor horizontal lines with no outer box) across both `rcarmo.editor` View and `pi.files` Markdown, keeps frontmatter **YAML syntax-highlighted** via Shiki's `yaml` grammar in Edit and `CSS.highlights` in `pi.files` Source, synchronizes `14px` (`0.875rem`) default font size and soft line wrapping across View/Edit/Source, defaults rendered prose to **sans-serif** (`Niphra Sans`) with a **Sans-serif / Serif** dropdown in **Your preferences -> Editor**, and applies consistent vertical padding and captions to figures, drawings, and diagrams.
- **Optimistic concurrency protection:** The editor reads and saves up to 2 MiB of UTF-8 text. It checks the file hash before saving. If the contents have changed, choose **Reload disk** or **Overwrite remote**. Another writer can still change the file between the check and the write.
- **Machine RBAC (`Use` vs `Read`):** Checks `placeReachNow` and `reachablePath` on every read and save. Viewers with `Read`-only access get a read-only CodeMirror buffer with line numbers and search (`Mod+F`), while `Use` unlocks editing and `Save` (`Mod+S` / `:w`).
- **Personal preferences (`Your preferences -> Editor`):** Configure Vim mode (`@replit/codemirror-vim`), font size (`12px–18px`), tab width (`2`, `4`, `8`), visible whitespace markers, and soft line wrapping.
- **Agent control (`rcarmo__editor__open`, `rcarmo__editor__close`):** Allows session agents to open any workspace file at an optional 1-based `line` beside the conversation, or close open Editor side-panes (optionally filtered by `path`).

## How the editor pipeline works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Files["`**FileViewers & Editor pane**
Path + line jump`"]
  CM["`**Shadow-DOM CodeMirror 6**
Vim · search · compartments`"]
  Shiki["`**Host Shiki engine**
useCodeColors (200+ langs)`"]
  Server["`**EditorService**
RBAC + SHA-256 guard`"]
  Files --> CM
  Shiki --> CM
  CM --> Server
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.editor
```
