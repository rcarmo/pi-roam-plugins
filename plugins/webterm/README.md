# Webterm

Run persistent Ghostty WASM terminals beneath your conversation (`+ -> Webterm` or `Open Webterm pane`) with inline and animated Kitty graphics, `Mod+F` regex scrollback search, `OSC 133` prompt navigation, `OSC 7501` status and bell badges, file drop uploads, and offline HTML/VT capture export.

## Kitty graphics, search, and prompt navigation

Every **Webterm** shell runs on the session's local or SSH `pi-env` machine under `MachineHost.terminals` (`KeptTerminals`), surviving browser reloads and server restarts without disturbing built-in **Terminals** windows:

- **Inline Kitty graphics (`PI_IMAGE_PROTOCOL=kitty`):** Exports `GHOSTTY_RESOURCES_DIR` and `PI_IMAGE_PROTOCOL=kitty` automatically so terminal chart tools, image viewers, and TUI applications render crisp inline and animated graphics directly on the Ghostty Canvas or WebGPU stage.
- **Focused scrollback search (`Mod+F`):** Press `Cmd+F` / `Ctrl+F` (or click **Find**) to search both the active screen and retained scrollback history with case-sensitive (`Aa`), whole-word (`Word`), and linear-time regular expression (`.*`) modes (`Enter` for older matches, `Shift+Enter` for newer matches).
- **Prompt marks and program badges:** Jump between shell prompts with **↑ Prompt** / **↓ Prompt** (`OSC 133`), track build progress via `OSC 7501` / `OSC 9;4` status pills, and spot unread `BEL` alerts (`🔔`, excluding OSC string terminators) per window.
- **File drop, image paste, and offline export:** Drop files or paste clipboard images onto a running terminal (`<= 16 MiB` each, up to 8 files) to save them atomically into `<uploads>/<session>/` and insert their shell-quoted paths without pressing `Enter`. Export scrollback at any time as plain text (`.txt`), self-contained CSP-locked HTML (`.html`), or raw VT bytes (`.vt`).
- **Access control and single-driver handoff:** Viewers with `Read`-only machine access attach in **Watching only** mode (no input, resize, or uploads), while same-origin tabs coordinate one active driver with one-click **Resume here** and cross-device **Take over**.

Configure font size (`12px–18px`), **Canvas 2D** vs **WebGPU** rendering, and row-local **RTL / BiDi** ordering under **Your preferences -> Webterm**. Agents drive windows through `rcarmo__webterm__terminal__*` (`open`, `send`, `read`, `capture`, `list`, `close`).

## How it works

`WebtermService` attaches to `KeptTerminals` (`scope: "rcarmo.webterm"`) on the target `pi-env` machine, maintains a bounded `512 KiB` replay ring and streaming `OSC`/`BEL` metadata scanner, and upgrades single-use ticketed WebSockets to the browser's `ghostty-web` renderer.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Daemon["`**pi-env KeptTerminals**
Local or SSH PTY`"] --> Svc["`**WebtermService**
512 KiB ring · OSC/BEL`"]
  Tools["`**Code Mode tools**
open · send · capture`"] --> Svc
  subgraph Browser["Webterm pane"]
    Ghostty["`**Ghostty WASM**
Kitty graphics · BiDi`"]
    UX["`**Search & Export**
Mod+F · OSC 133 · HTML/VT`"]
  end
  Svc --> Ghostty
  Ghostty --> UX
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.webterm
```
