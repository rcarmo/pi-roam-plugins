# Webterm

Run Ghostty terminals with inline Kitty graphics beneath a Pi Roam conversation. Open **Ghostty** from a session’s **+** menu or the command palette. The terminal list sits on the right in wide panes; when several windows are open, a compact switcher replaces it in narrow panes.

[![Ghostty showing an inline chart of median and 95th-percentile latency during a one-minute load test, with three terminal windows listed on the right.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webterm-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webterm-pane.png)

## Kitty graphics, search, and prompt navigation

Ghostty shells run in the session’s local or SSH environment and stay available when the browser reloads or closes the pane. They don’t replace the built-in **Terminals** pane.

- **Inline Kitty graphics (`PI_IMAGE_PROTOCOL=kitty`):** Exports `GHOSTTY_RESOURCES_DIR` and `PI_IMAGE_PROTOCOL=kitty` automatically so terminal chart tools, image viewers, and TUI applications render crisp inline and animated graphics directly on the Ghostty Canvas or WebGPU stage.
- **Focused scrollback search (`Mod+F`):** Press `Cmd+F` / `Ctrl+F` (or choose **Find in Ghostty** from the command palette) to search both the active screen and retained scrollback history with case-sensitive (`Aa`), whole-word (`Word`), and linear-time regular expression (`.*`) modes (`Enter` for older matches, `Shift+Enter` for newer matches).
- **Prompt marks and program badges:** Jump between shell prompts with **Previous terminal prompt** / **Next terminal prompt** (`OSC 133`), track build progress via `OSC 7501` / `OSC 9;4` footer status, and spot unread `BEL` alerts (`🔔`, excluding OSC string terminators) per window.
- **File drop, image paste, and offline export:** Drop files or paste clipboard images onto a running terminal (`<= 16 MiB` each, up to 8 files) to save them atomically into `<uploads>/<session>/` and insert their shell-quoted paths without pressing `Enter`. Export scrollback at any time as plain text (`.txt`), self-contained CSP-locked HTML (`.html`), or raw VT bytes (`.vt`).
- **Access control and single-driver handoff:** Viewers with `Read`-only machine access attach in **Watching only** mode (no input, resize, or uploads), while same-origin tabs coordinate one active driver with one-click **Resume here** and cross-device **Take over**.

Configure font size (`12px–18px`), **Canvas 2D** vs **WebGPU** rendering, and row-local **RTL / BiDi** ordering under **Your preferences → Ghostty**. Agents drive windows through `rcarmo__webterm__terminal__*` (`open`, `send`, `read`, `capture`, `list`, `close`). `rcarmo__webterm__pane__close` closes the Ghostty pane without ending its shells.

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
  subgraph Browser["Ghostty pane"]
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
