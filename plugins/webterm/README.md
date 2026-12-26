# Webterm

Open **Ghostty** from a session’s **+** menu to run a shell below the conversation. Programs that use the Kitty graphics protocol can display charts, images and animations alongside their text output.

[![Ghostty showing an inline chart of median and 95th-percentile latency during a one-minute load test, with three terminal windows listed on the right.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webterm-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webterm-pane.png)

## Start a shell or return to one

To open the pane from the command palette, choose **Open Ghostty pane**. Select **New** to start a shell on the session’s local or SSH machine. You need **Use** access to that machine. Ghostty and Pi Roam’s built-in **Terminals** pane keep separate lists of shells.

A session can run up to 12 Ghostty terminals. Use **New Ghostty terminal** in the command palette to add one. Select a window from the list on the right. In narrow panes a dropdown appears when you have more than one window.

Closing the pane or reloading the browser leaves the shells running. To stop the selected shell, choose **End Ghostty terminal**.

## Watch a terminal or take control

If you can read the session but have only **Read** access to the machine, the pane shows **Watching only**. You can search and export output, but you cannot type, resize the terminal or upload files.

Only one browser tab at a time controls input and terminal size. If another tab on the same site has control, choose **Resume here** in the paused pane. **Take over** disconnects the active tab, even on another device.

## Find a command or check its progress

With focus in the pane, press `Mod+F` (`Cmd+F` or `Ctrl+F`) or choose **Find in Ghostty**. Search covers the screen and up to 5,000 lines of scrollback. Use **Aa** to match case, **Word** for whole words or `.*` for linear-time regular expressions. Press `Enter` (↑) or `Shift+Enter` (↓) to move between matches and `Esc` to close the search bar.

If your shell marks prompts with `OSC 133`, choose **Previous terminal prompt** or **Next terminal prompt** in the command palette. The footer shows progress when programs send `OSC 7501` or `OSC 9;4`.

A 🔔 beside a window marks an unread bell. Select the window to clear it. Webterm counts standalone `BEL` characters and ignores those that end an OSC sequence.

## Pass files to a command

Drop files onto a running terminal, paste an image or choose **Upload files to Ghostty…**. You can upload up to eight files at once, each up to 16 MiB. Webterm saves each file under `<uploads>/<session>/` on the terminal’s machine and inserts the paths at the prompt with shell quoting. You can edit the command before pressing `Enter`.

## Export terminal output

The command palette offers three ways to save the most recent 512 KiB of output. This limit applies even if you can scroll further back in the browser.

- **Export Ghostty as text** (`.txt`) strips terminal control sequences.
- **Export Ghostty as HTML** (`.html`) preserves colours and text styles in a self-contained file. Its Content Security Policy blocks scripts and external resources.
- **Export Ghostty as VT** (`.vt`) keeps terminal control sequences. Webterm decodes the stream as UTF-8, so invalid byte sequences become replacement characters.

## Adjust the display

Webterm sets `GHOSTTY_RESOURCES_DIR` and `PI_IMAGE_PROTOCOL=kitty` for new shells. Under **Your preferences → Ghostty**, choose a font size from 12 to 16 px or 18 px (default 14 px). **Canvas 2D** is the default renderer. **WebGPU** requires a compatible browser on HTTPS or localhost and falls back to Canvas if unavailable.

Turn on **Enable row-local RTL / BiDi ordering** to display right-to-left text within each row. Copied text keeps its logical order. This option is off by default.

## Work with an agent

An agent with **Work** access to the machine can use the `rcarmo__webterm__terminal__*` tools in Code Mode. It can `list` windows, `open` a shell with an optional command, `send` text or keys, `read` output from a byte offset and `capture` an export. `close` ends the shell.

Use `rcarmo__webterm__pane__open` to show the pane without starting a shell, or `rcarmo__webterm__pane__close` to close it without stopping any shells.

## Share a terminal reference

Choose **Send to Agent** in the status bar to preview the window number and terminal ID. You can also highlight text in the terminal before opening the preview. It includes the excerpt only when Ghostty can identify the selection as fully visible. Selections reaching the top or bottom row can extend into scrollback, so they are omitted. The preview does not fetch terminal output, include working directories or send commands. Check the preview for secrets before sending. You need permission to send to the session; sharing does not take control of the shell.

## Where terminal output goes

On the target machine, `pi-env` keeps the shell’s pseudo-terminal (PTY) open through `KeptTerminals` (`scope: "rcarmo.webterm"`). On the Pi Roam server, `WebtermService` tracks progress and bells and buffers the latest output for replay and export. The browser connects over a WebSocket with a single-use ticket. The `ghostty-web` WebAssembly (WASM) renderer displays the replay, then live output.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Daemon["`**pi-env KeptTerminals**
Local or SSH shell`"] --> Svc["`**WebtermService**
512 KiB per terminal`"]
  Tools["`**Code Mode tools**
open · send · capture`"] --> Svc
  subgraph Browser["Browser"]
    Ghostty["`**Ghostty pane**
Display and search`"]
    Downloads["`**Downloads**
Text · HTML · VT`"]
  end
  Svc --> Ghostty
  Svc --> Downloads
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.webterm
```
