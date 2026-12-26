# PowerToys

Use PowerToys to find slow steps in a session, monitor the Pi server or preview links and images beside messages. In **Your preferences → PowerToys**, you can also filter the model picker and customise panes, terminals and the compose box.

## Preview links and images

Local and remote previews are separate settings. Both are off by default. Previews sit side by side and wrap to fit the pane. If a preview fails, you can still open the original link or file.

Hover over or focus a preview to read the full page title, description and URL. Image previews show the original format, pixel dimensions and byte count. Dimensions account for orientation when PowerToys can read it from JPEG or PNG metadata. WebP previews show the stored dimensions. Use the arrow keys to scroll through longer details and Escape to dismiss them.

[![A route map attached to a message beside previews of the South Quay walk and island ferry timetable.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-previews.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-previews.png)

**Preview local images in the timeline** shows thumbnails for image attachments and file paths Pi recognises in completed answers. Select a thumbnail to open the original in Files. Your Files permissions apply. Local previews stay on your Pi. This option also makes existing image grids more compact without changing the full-size viewer.

**Preview remote links in the timeline** is available to owners. For each visible message or completed answer, the Pi server automatically visits up to three public links. These can include links posted by other people or an agent. The site sees the requested URL and your Pi server’s IP address. Leave this option off if links might contain private information.

A web page can supply an Open Graph title, description and image. Direct image links and Markdown images also work without a file extension. The timeline displays images at about 61 × 41 pixels. Page artwork fits without cropping in a frame up to 154 pixels wide with a 40:21 aspect ratio.

### What the server fetches and stores

Pi sends no cookies, credentials or referrer. It connects only on standard HTTP and HTTPS ports and checks for public addresses on each redirect and image request.

PowerToys accepts static PNG, JPEG and WebP files up to 512 KiB from remote sites or 5 MiB through Files. Pi’s `pi-images` library fits remote page artwork within 240 × 126 pixels and direct images within 96 × 64 pixels. It never enlarges them. Transparent thumbnails use PNG. For opaque images the server sends whichever is smaller: PNG or JPEG at quality 80. If encoding fails, the server omits the image.

The Pi server saves remote preview metadata and thumbnails in a private SQLite cache in its data directory. It uses a hash of the reader and URL as the lookup key, so each person has separate entries. If the cache is unavailable, the server fetches previews without saving them.

The cache survives restarts. Successful entries expire after 30 days and failed lookups after five minutes, even if nobody opens the link again. The cache holds up to 128 entries or 12 MiB of preview data across all users, whichever limit comes first.

## Filter the model picker

Under **Active model allowlist**, search **Available models**. Double-click a model to move it to **Allowed models**. To move all the search results, choose **Select visible** and use the arrow. You can save up to 512 models.

With **Filter model picker with active model allowlist** on, the picker shows only matching models when you start a session or change models. Existing sessions and subagents keep their selected models. If none of your choices are available in a workspace, **Show all workspace models** bypasses the filter once. Clear the list or turn the filter off to see all available models again.

## Monitor the Pi server

Owners can see **System** at the bottom of the sidebar, below **Subscriptions** if present. Each graph keeps 30 samples. You can compare CPU use, system memory, free disk space, I/O and the Pi server’s own memory use. GPU and swap readings depend on the host. The sidebar polls for samples only while the section is expanded and visible.

[![System graphs below Subscriptions, with CPU, memory, storage, server process and GPU readings open.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-meters.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-meters.png)

Select the meters for more detail. The readings depend on the host and runtime:

- Check load averages, disk reads and writes, operations per second and memory used by buffers and dirty pages. Linux pressure stall information (PSI) shows how often tasks wait for CPU, memory or I/O over 10 seconds, one minute and five minutes.
- Compare the resident memory (RSS) of the Pi server and session workers. Inspect open file descriptors, cgroup limits, event loop delays, Node.js or Bun memory counters and GPU activity by engine.

To hide the graphs, turn off **Show system resource meters in sidebar**. Owners can also use the command menu to show or hide **System** and **Subscriptions** independently. Agents can read a sample with `rcarmo__powertoys__system_metrics` in Code Mode.

## Find slow steps in a session

Choose **Timing** from the session’s **+** menu or run **Open timing pane** from `Cmd+K` or `Ctrl+K`. Each turn has its own chart. Read it from left to right to separate the wait for the first token from the time the model spent streaming its answer.

[![Two turns showing the wait for the first token, streaming time, nested calls, a subagent and a failed shell command.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-timing.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-timing.png)

The chart also shows tools, nested Code Mode calls, prompt updates, compaction and waits. When Pi can identify which model call started a subagent, an arrow connects the two. Use the conversation selector to inspect a subagent separately, including a one-off run that has finished.

- Use **−**, **+** or `Ctrl`/`Cmd` with the mouse wheel to zoom a single chart from 1.5× to 16×. **Fit** restores the full turn.
- In a long turn, select a zigzag break to reveal another 20 rows. The header and time scale stay visible as you scroll.
- Run **Close timing pane** to close the view. Turn off **Enable timing pane** to hide it from session menus. Agents can use `rcarmo__powertoys__timing__open` and `rcarmo__powertoys__timing__close`.

In the Timing pane, **Send to Agent** previews the selected waterfall’s loaded turn and call counts and the latest turn’s duration, if recorded. The recipient is the pane’s own conversation, even when the waterfall inspects another conversation. The preview omits prompts, names, tool inputs and tool results.

### What Timing records

The session worker records requests, tool calls and compactions. It observes live events to measure the wait for the first token and pauses in execution. When you open **Timing**, the pane combines saved history with work still in progress.

Timing records argument or edit counts instead of argument text. The chart and tooltips hide argument previews in older records too. For a failed nested call, open the original tool call to read the error. Timing leaves the conversation and existing records unchanged.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  subgraph Worker["Session worker"]
    Hooks["`**Recorded events**
Requests · tool calls`"]
    Live["`**Live state**
First token · waits`"]
  end
  Merge["`**Session timing**
Saved and live events`"]
  Pane["`**Timing pane**
Fit · 1.5× to 16× zoom`"]
  Hooks --> Merge
  Live --> Merge
  Merge --> Pane
```

## Resize the compose box

Turn on **Enable resizable compose box**. Drag the handle above the compose box in a session or on the start screen. The minimum height is 32 pixels on narrow screens and 34 pixels at widths of 1,024 pixels or more. The maximum is half the window height or 520 pixels, whichever is smaller. The browser remembers your choice across tabs.

Double-click the handle to restore automatic sizing. With the handle focused, use `ArrowUp` or `ArrowDown` to adjust the height in 24-pixel steps. `Home`, `0`, `Backspace` and `Delete` restore automatic sizing.

## Arrange panes and identify tabs

- **Show quick pane zoom and split controls** adds buttons to desktop pane tabs. Use `Shift+Mod+Enter` to zoom or restore a pane. Use the arrows to move a pane. You can split a group to the right or below when it contains at least two tabs.
- **Hide "Invite people" from the compose box** removes the invitation when you work alone. You still see who is present in shared sessions.
- **Update browser title with current focus** puts the session name and focused pane in the browser tab. It also shows the parent project where applicable, the active view or dialog and the turn status: `⟳` working, `●` needs attention or `!` failed. Turn it off to restore Pi Roam’s title.

## Drop files or paste images into a terminal

Turn on **Enable file drop and clipboard image paste in terminals**. Drop files or paste an image into a connected session terminal. PowerToys saves the files in the session’s uploads folder and inserts paths quoted for a POSIX shell or PowerShell. You can check the command before pressing `Enter`.

The session must show a single machine, and you need **Use** access to it. If the destination is unclear, upload through **Files** on the intended machine.

Upload up to eight files at once, with a limit of 16 MiB per file and 32 MiB in total. PowerToys checks the batch before writing. If a later write fails, earlier files may remain. If the terminal changes during the upload, files may remain on that machine but PowerToys does not insert their paths.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.powertoys
```
