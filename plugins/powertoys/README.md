# PowerToys

Open **Your preferences → PowerToys** to choose timeline previews, filter the model picker, monitor system resources, inspect session timing and customise the Pi Roam interface.

## Timeline previews

The two checkboxes are independent and off by default. Image files use thumbnails about 61 × 41 pixels. Previews for the same message sit side by side and wrap when the pane gets narrower. The original link or file remains available if a preview fails.

- **Preview remote links in the timeline** (owners only) shows up to three public links per visible message or completed answer. Web pages can supply an Open Graph title, description and image. Direct image links and Markdown images use this same setting, even when the URL has no file extension. Web page artwork fits without cropping in a frame up to 154 pixels wide, in the same proportions as a 1200 × 630 Open Graph image.
- **Preview local images in the timeline** shows thumbnails for image files attached to messages and image paths that Pi recognises in completed answers. Select a thumbnail to open the original file. PowerToys uses your Files permissions and keeps these reads on your Pi. It also makes Pi’s existing timeline image grids compact without changing the full-size viewer.

[![A message with the local route.png thumbnail beside two link previews, South Quay walk and Island ferry times.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-previews.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-previews.png)

Remote previews contact sites automatically, including sites linked by other people or an agent. The site sees the requested URL and your Pi server’s IP address. Leave remote previews off if a URL might contain private information. The server sends no cookies, credentials or referrer. It checks public DNS addresses again for each redirect and image request and connects only on standard HTTP and HTTPS ports.

The server uses Pi Roam’s `pi-images` library to resize remote images before sending them. It fits page artwork within 240 × 126 pixels and direct images within 96 × 64 pixels, without upscaling. It keeps transparency as PNG and otherwise chooses the smaller of JPEG and PNG. PowerToys accepts static PNG, JPEG and WebP files up to 512 KiB remotely or 5 MiB through Files.

The server stores remote preview metadata and thumbnails in a private SQLite cache in the Pi data directory. Lookup keys are hashes of the reader and URL, so each person has separate entries. The server deletes successful previews after 30 days and failed lookups after five minutes, even if nobody opens the link again. The cache survives restarts and holds at most 128 entries or 12 MiB of preview data across all users, whichever limit comes first. If the cache is unavailable, the server fetches previews without saving them.

## Active model allowlist

In **Your preferences → PowerToys**, search **Available models** and move models to **Allowed models**. Use **Select visible** to select all results of the current search, then move them with a single arrow. Double-click a model to move it immediately. You can save up to 512 models.

With **Filter model picker with active model allowlist** checked and **Allowed models** populated, the session and New Session pickers show only matching models. Existing sessions and subagents keep their selected model. If the current workspace offers no match, choose **Show all workspace models** to bypass the filter for that opening. Clear **Allowed models** or uncheck the filter to show every offered model again.

## System resource meters

When **Show system resource meters in sidebar** is enabled, PowerToys mounts a frameless **System** section directly below **Subscriptions** at the bottom of the left sidebar (`[data-rcarmo-rail-slot="powertoys-meters"]`). Sampling is strictly demand-driven: the server collects 30-point rolling sparklines (`CPU`, `RAM`, `Free` storage, device-agnostic storage/process `I/O` throughput, server `RSS`, `GPU` / `VRAM`, and `SWP`) only while an owner has the sidebar visible, and stops timers and observers automatically when collapsed or idle. Click the meters block to open a diagnostic popover with load averages, CPU/memory/I/O PSI windows (`10s / 60s / 5m`), buffer and dirty cache, read/write throughput and IOPS, active session worker fleet RSS, Node.js (V8 spaces, GC pauses, ELU, active libuv handles) or Bun (JavaScriptCore objects, `mimalloc` committed memory) runtime counters, event-loop lag percentiles, open descriptors, cgroup limits, and per-engine GPU counters, or query `rcarmo__powertoys__system_metrics` from Code Mode.

[![Sidebar bottom dock showing System resource sparklines for CPU, RAM, Free disk space, Linux I/O pressure, server RSS, and GPU docked directly below Subscriptions, with the host and GPU diagnostic popover open beside it.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-meters.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-meters.png)

## Timing waterfall pane

Open **Timing** from a session's `+` menu (or run **Open timing pane** / **Close timing pane** in `Cmd+K` / `Ctrl+K`) to inspect every turn's provider requests, tool calls with argument or edit counts, nested Code Mode calls, and spawned subagent runs on a horizontal waterfall. Prompt and context updates appear in time order within each lane. When the launch can be attributed, an arrow connects the originating model call to the subagent run. Tall turns pin their turn header and time-axis ruler while scrolling vertically, elide long middle step sequences behind clickable horizontal sawtooth break bands that expand in 20-row chunks, and auto-fit horizontally (`Fit`) with per-chart `1.5×–16×` zoom controls. Agents can open or close **Timing** panes via `rcarmo__powertoys__timing__open` and `rcarmo__powertoys__timing__close`, and owners can toggle sidebar meters directly from `Cmd+K` (**Show/Hide system resource meters** and **Show/Hide subscriptions sidebar dock**).

[![Timing waterfall pane showing two recorded turns with per-chart horizontal auto-fit, time-to-first-token and streaming splits across Chat Geppetto, Clawed Haiku, and Gem-in-Eye, an inline @scout subagent run, nested Code Mode calls, a failed bash check, and orthogonal dependency arrows.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-timing.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-timing.png)

## Features

- **Show system resource meters in sidebar:** Docks live 30-sample OKLCH sparklines (`CPU`, `RAM`, `Free`, `I/O`, `RSS`, `GPU`, `SWP`) directly below Subscriptions in the left sidebar, backed by zero-idle-overhead server sampling (`PowertoysSystemMetrics`) and the `rcarmo__powertoys__system_metrics` Code Mode tool.
- **Enable timing pane (`~side/rcarmo.powertoys.timing`):** Adds **Timing** to a session's `+` menu and command palette (**Open timing pane**) to inspect every turn, provider request (time-to-first-token wait vs streaming), tool call, nested Code Mode call, spawned subagent run (inline on the parent turn and selectable as a standalone conversation, including finished one-shot subagents), compaction, prompt update, and parked wait, with orthogonal request/return dependency arrows and theme-derived OKLCH colours. Each turn chart auto-fits horizontally (`Fit`) by default with its own per-chart `1.5×–16×` zoom (`−`, `Fit`, `+`, or `Ctrl`/`Cmd` + wheel). Uncheck **Enable timing pane** in **Your preferences -> PowerToys** to hide it from session menus.
- **Enable resizable compose box:** Adds a horizontal pill thumb dragger along the top edge of session and start-screen compose boxes (`row-resize`). Drag upward or downward with mouse or touch to adjust composer height (`32px` / `34px` single-line compact mode up to `min(50dvh, 520px)`), synchronised across tabs in `localStorage`. Double-click (or focus and press `ArrowUp`, `ArrowDown`, `Home`, `0`, or `Backspace`) to step or reset to automatic row sizing.
- **Hide "Invite people" from the compose box:** Hides the solo "Invite people to this session" chip (`[data-coding-here-share]`) and collapses its dock spacer above the compose box when working alone, while keeping live collaborator chips visible in shared sessions.
- **Show quick pane zoom and split controls:** Adds one-click **Zoom pane** / **Restore pane** (`Shift+Mod+Enter` toggle with a visible **Restore** badge while zoomed), **Split right**, **Split down** (when a group holds two or more tabs), and directional **Move pane** controls directly onto desktop pane tab bars so trackpad, touch, and keyboard workflows never require drag-and-drop or two-step `Mod+;` leader chords.
- **Enable file drop and clipboard image paste in terminals:** Uploads up to eight files (16 MiB each, 32 MiB in total) to the session folder on a machine where you have **Use** access. It checks the batch before writing. Earlier files may remain if a later write fails. The terminal receives paths quoted for POSIX shells or PowerShell, without pressing `Enter`. Uploads work only in a connected terminal when its session shows one machine and you can use it. If the destination is ambiguous, upload through **Files** on the intended machine. If the terminal changes while saving, files may remain on that machine but PowerToys does not insert the paths.
- **Update browser title with current focus:** Updates the browser tab title with `<session name> - <pane>` (plus live turn-status glyphs `⟳` working, `●` needs attention, `!` failed, parent project name when nested below Global, and active modal or view titles), restoring the host title immediately when unchecked.

## How timing works

Timing records argument counts or edit counts instead of argument text. The waterfall and tooltips also hide older argument previews. Nested calls still show whether they failed; open the original tool call for the error text. Existing records and the original conversation remain unchanged.

On each session worker, a Durable extension hooks generation requests, direct and nested tool invocations, and compactions while observing `pi.live` commits to record first-token arrival and parked wait intervals. When a reader opens **Timing**, the pane merges committed Durable history with live in-flight state for the active or selected subagent conversation, auto-fitting each turn's SVG waterfall to the pane width until zoomed in.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  subgraph Worker["Session worker"]
    Hooks["`**Durable hooks**
Requests · tools · nested`"]
    Live["`**Live state**
First token · waits`"]
  end
  Merge["`**SessionTiming**
History + live merge`"]
  Pane["`**Timing pane**
Auto-fit · 1.5x-16x zoom`"]
  Hooks --> Merge
  Live --> Merge
  Merge --> Pane
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.powertoys
```
