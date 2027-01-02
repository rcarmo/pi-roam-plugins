# Changelog

## [1.4.2] - 2027-01-02

- Move **Draft handoff request** to an icon beside **Send** or **Stop**. On phones with extra composer controls, look in **More**.

## [1.4.1] - 2027-01-02

- System meters switch to two columns at 210 pixels of panel width with the default text size. The breakpoint grows with the text size. In the compact two-column layout, charts sit below their labels and values. Wider panels put the charts inline and add more columns as space allows.
- Lead with the live summary in Timing and show progress on its Refresh button without moving keyboard focus.
- Use singular and plural labels for turn, call, tool and subagent counts in Timing.

## [1.4.0] - 2027-01-02

- Add an optional **Draft handoff request** action to the main compose box in Coding. It appends editable text without sending and leaves compaction unchanged.

## [1.3.0] - 2026-12-31

- Add primary network interface traffic (receive and transmit) to the System meters on Linux, and make the meters more compact, with two charts per row when the sidebar is wide enough.

## [1.2.1] - 2026-12-30

- Keep the latest 400 nested tool observations per parent. Wait for saved preferences before enabling controls, and show the solo invite only when presence and access are known.

## [1.2.0] - 2026-12-30

- Fix the compose box location icon. **Show the machine icon in the compose box** now uses the icon for each supported machine type. It keeps your previous Hydra setting.

## [1.1.0] - 2026-12-29

- Add an optional **Remind me of questions waiting in this chat** setting in **Your preferences → PowerToys**. It is off by default. When on, one page-wide read of your Pi Inbox follows its revision and shows a note under the message box when an agent in that exact chat has a Question waiting for you. The note links to the existing form when Pi has a committed transcript entry. The reminder does not copy the draft or submit an answer. A page that hits the read cap says “at least” instead of giving a count. It shows nothing when the Inbox, the connection or your access to the conversation is lost.

## [1.0.0] - 2026-12-29

- Mark the preferences, session diagnostics and system meters as the 1.0 release.

## [0.7.34] - 2026-12-29

- Fix falsely high macOS RAM readings in the System meter by counting reclaimable pages. The `vm_stat` probe runs asynchronously and falls back to the OS counters if it fails.

## [0.7.33] - 2026-12-29

- Restore the seeded **Settings → PowerToys** Global item. It shows the existing preferences and uses the PowerToys icon, and is created only when missing.

## [0.7.32] - 2026-12-28

- Keep the plain-draft Scribble caret in sync between recognised words without waiting for a selection-change notification.

## [0.7.31] - 2026-12-28

- Add an optional iPad Scribble workaround for plain composer drafts. It leaves the PowerToys microphone setting unchanged.

## [0.7.30] - 2026-12-28

- Let the browser return its last final words when you stop dictating. Press again while it finishes to discard pending words. Show when the browser ends without returning any words.

## [0.7.29] - 2026-12-28

- Keep the agent model catalog available in delegated subagents. Lists and model changes use the initiating people’s current selections.
- Carry the initiating selections through verified subagent replies and worker restarts. Intersect overlapping work and use a new selection when reusing an idle child.

## [0.7.28] - 2026-12-28

- Apply verified participants’ model selections to standard agent model lists and subagent model actions, including checks before sending to an existing subagent.

## [0.7.27] - 2026-12-28

- Move the active-agent count directly after the Pi logo. Group working subagents under their session in the list.
- Put the working location behind an icon for the machine type, and the compact context meter on the right of the chat link. Clear the meter after a model change, reset or compaction.

## [0.7.26] - 2026-12-28

- Add **Use the Hydra icon in the compose box** in **Your preferences → PowerToys**. Off by default. It changes only the glyph in the location button for the conversation’s Hydra machine.

## [0.7.25] - 2026-12-28

- Use theme-aware accent colours for the Timing pane and command icon.


## [0.7.24] - 2026-12-28

- Add an optional active-agent count in the rail footer. Open it for links to working chats; it disappears when none are active.

## [0.7.23] - 2026-12-28

- The sidebar and drawer share system readings, and concurrent requests reuse one server sample. Matching Timing panes share timeline reads.
- The collapsed System summary keeps updating and no longer repeats the section title.

## [0.7.22] - 2026-12-27

- Move composer dictation from the standalone Voice plugin into PowerToys. Turn on **Enable voice dictation** in **Your preferences → PowerToys** to show the microphone. Updating does not turn it on.

## [0.7.21] - 2026-12-27

- Keep local image thumbnails and adjacent previews in place when opening and closing quick look from an answer.
- Keep visible Chat previews in place when returning from a file tab on a phone.

## [0.7.20] - 2026-12-26

- Add **Use horizontal terminal tabs** to put the windows above the output in Terminals and Ghostty. The native Terminals switcher stays on phones.

## [0.7.19] - 2026-12-26

- Keep saved models visible in the allowlist when their provider is unavailable on Pi Roam 1.12.

## [0.7.18] - 2026-12-26

- Add an agent guide for `rcarmo.powertoys:agent-guide` in Pi Roam’s built-in Docs.

## [0.7.17] - 2026-12-26

- Apply the active model allowlist in **Change model…** and the session defaults model menu. If none of your allowlisted models are offered, choose **Show all workspace models** to see the rest for that menu opening.

## [0.7.16] - 2026-12-26

- Show progress while loading the Session timing pane, including older entries.

## [0.7.15] - 2026-12-26

- Share a Timing waterfall summary with the pane’s conversation without including prompts, tool inputs or results.

## [0.7.14] - 2026-12-26

- Keep selected models if a save fails. If a selection would exceed the 512-model limit, the picker asks you to choose fewer instead of saving only some of them.

## [0.7.13] - 2026-12-26

- Stop the browser tab title accumulating repeated pane names such as “Chat” when PowerToys reloads or several page views overlap. Turning the preference off restores the original title.

## [0.7.12] - 2026-12-26

- Release closed session panes and their resize handles without waiting for another resize. Closing a pane during a drag also ends the drag.
- Update system meters once per reading. Streaming text and meter updates no longer trigger page-wide searches for the window title, pane controls or sidebar footer.

## [0.7.11] - 2026-12-26

- Hover over or focus a timeline preview to read the full page title, description and URL. Image previews also show the original format, pixel dimensions and byte count.
- Clear previews saved before this release once so the next lookup can collect the new details. New previews still survive restarts.

## [0.7.10] - 2026-12-26

- Give the System metrics popover a screen reader label. Long readings wrap on narrow screens and you can select the text to copy it.

## [0.7.9] - 2026-12-26

- Store remote link previews in a private, bounded SQLite cache so they survive Pi Roam restarts. When the disk cache is unavailable, fetch previews without saving them.

## [0.7.8] - 2026-12-26

- Use Pi Roam’s `pi-images` codec to resize remote previews on the server. Send and cache the smaller JPEG or PNG thumbnail, preserving transparency and never sending the source image as a fallback.

## [0.7.7] - 2026-12-26

- Lay out timeline previews side by side within each message, wrapping to the next line as needed.
- Reduce thumbnail and Open Graph artwork width and height by another 20%. The full-size viewer is unchanged.

## [0.7.6] - 2026-12-25

- Reduce the width and height of timeline thumbnails and Open Graph artwork by 20%. The full-size viewer is unchanged.

## [0.7.5] - 2026-12-25

- Share the System meters’ theme palette with Proxmox. Meter colours and warning thresholds are unchanged.

## [0.7.4] - 2026-12-25

- Check terminal upload names, destinations and batch sizes before writing. Drop up to eight files, at most 16 MiB each and 32 MiB in total.
- Paste Windows upload paths as literal PowerShell arguments.
- Keep uploads and pasted paths tied to the receiving terminal. If its machine cannot be verified, use Files on the intended machine.
- Show argument and edit counts in Timing instead of commands, paths or code. New timing records keep counts, and old argument previews stay hidden.

## [0.7.3] - 2026-12-25

- Use the same sparkline renderer as Proxmox. The sidebar meters keep their 30-sample window and gaps for missed readings.

## [0.7.2] - 2026-12-25

- Cap Open Graph artwork at 240 × 126 pixels to match the proportions of a standard 1200 × 630 Open Graph image, keeping the whole image visible. It shrinks further in narrow panes.

## [0.7.1] - 2026-12-25

- Show Open Graph artwork in a larger, uncropped 16:9 frame. Direct images and local files keep their compact thumbnails.
- Keep successful previews and thumbnails for up to 30 days and purge them automatically, even if no one requests the URL again.
- Keep one transfer arrow per direction in the model allowlist. Use **Select visible** to move a batch.

## [0.7.0] - 2026-12-25

- Add independent, opt-in timeline previews for remote links and local images. Both use 96 × 64 pixel thumbnails.
- Fetch public page metadata and direct images on the Pi server without browser credentials. Limit requests and cache sizes, and check each redirect.
- Show local images through the reader’s Files permissions and keep Pi’s image viewer available.

## [0.6.3] - 2026-12-25

- Use shared tab matching for Timing pane closes. An earlier close request still leaves a newly mounted Timing pane open.

## [0.6.2] - 2026-12-25

- Keep system meters mounted across sidebar footer changes and leave the Subscriptions slot in place when system meters close.

## [0.6.1]

- Keep the Timing toolbar controls on one row and keep the elision label in view after scrolling, resizing, or zooming.
- Place prompt and context updates before or between the work they accompany, including in inline subagent lanes. Untimed updates retain their position without a fabricated timestamp.
- Link subagent launches to the originating model call when the recorded tool evidence identifies it.

## [0.6.0] - 2026-12-24

- Add a personal model allowlist under **Your preferences → PowerToys**, with searchable lists grouped by provider and controls to move individual or multiple models.
- Filter session and New Session pickers and **Change model…** commands when the allowlist is enabled and populated. Keep existing session and subagent selections, and offer a temporary bypass in pickers when a workspace has no matching models.

## [0.5.3] - 2026-12-24

- Recognized `pi.harness.input` and drawn-input submissions (`inputAuthor(entry) !== undefined`) alongside `pi.user` as turn-starting entries in `SessionTiming` while keeping synthetic context entries (`rcarmo.plan.context`) attached inside the active turn.

## [0.5.2] - 2026-12-24

- Fixed a catastrophic Timing pane freeze when sessions contain non-`pi.user` context entries (`rcarmo.plan.context`) or `NO_TIME` (`timestamp: 0`) messages, which previously anchored `t0 = 0` (`spanSec = 57 years`), clamped `pxPerSec >= 0.05` (`~90M px` SVG width), and generated ~500k SVG tick nodes per turn; non-`pi.user` context entries now attach inside the active turn, `pxPerSec` scales cleanly without a minimum floor, SVG width is capped at `32,768px`, and axis ticks are hard-capped at `64`.
- Eliminated browser main-thread layout and re-render bottlenecks in the **Timing** waterfall pane: replaced the synchronous `useLayoutEffect` + `getComputedTextLength()` reflow loop with pure layout math, isolated `TimingTooltipController` so `pointermove` updates `translate3d` without re-rendering turn cards, memoized `TurnWaterfallCard` (preserving completed turn identity and skipping 1s live ticks on finished turns), auto-collapsed older historical turns beyond the latest 3 on initial open (`content-visibility: auto`), and merged obstacle intervals with `O(1)` call lookups in `computeTurnChartLayout`.
- Optimized `SessionTiming` on the session worker: cached immutable `EntryRecord` step conversions (`LRU 2,000`) and idle/archived subagent turn builds, parallelized subagent reads, eliminated 50 KB `toolResult` string concatenations and full-payload `JSON.stringify` allocations, split structural (`180ms`) vs streaming (`1,200ms`) pulse throttles, and fixed `rcarmo__powertoys__timing__read` `durationMs` units (`s -> ms`).

## [0.5.1] - 2026-12-24

- Added **Show quick pane zoom and split controls** (`rcarmo.powertoys.pane-controls`, default on): injects 1-click **Zoom pane** / **Restore pane** (with `Shift+Mod+Enter` keyboard toggle and visible **Restore** pill while zoomed), **Split right**, **Split down**, and directional **Move pane** actions onto desktop pane tab bars via `commandsAt` and `runCommand`.
- Added **Enable file drop and clipboard image paste in terminals** (`rcarmo.powertoys.terminal-drop-paste`, default on): intercepts file `drop` and non-text image `paste` events over `[data-terminal]`, saves up to 8 files (`<= 16 MiB` each) atomically into `<uploads>/<session>/` on the session's `pi-env` machine (enforcing `Use` access), and pastes shell-quoted paths without pressing `Enter`.
- Fixed **Timing** waterfall pane `Close timing pane` command scope (`SessionTabsProvider`), dynamic sticky header offset measurement when turn headers wrap, and viewport-centered horizontal sawtooth elision labels at `1.5×–16×` zoom.

## [0.5.0] - 2026-12-24

- Enhanced the **Timing** waterfall pane with scrubbed, truncated tool-call argument previews (in sidebar rows, wide bars, and hover tooltips), sticky turn headers and time-axis rulers for vertical scrolling on tall turns (`Collapse all` / `Expand all` + `↓ Latest turn`), and clickable horizontal sawtooth middle-elision break bands that cap large turns at 24 rows and expand hidden steps in 20-row chunks.
- Added `rcarmo__powertoys__timing__close` so agents can close open Timing panes programmatically, plus native `Cmd+K` / `Ctrl+K` commands (**Close timing pane**, **Show/Hide system resource meters**, and **Show/Hide subscriptions sidebar dock**).

## [0.4.2] - 2026-12-24

- Replaced PSI-only `I/O` sampling with layered, zero-hardcoding storage and process I/O discovery (`dev_t` + sysfs partition/mapper/RAID DAG walk, `/sys/fs/btrfs`, `/proc/swaps` swap exclusion, cgroup v2 `io.stat`, `/proc/<pid>/io`, and `getrusage` block ops) so the sidebar `I/O` sparkline tracks live read/write throughput (`B/s–G/s`) and queue busy `%` even when `/proc/pressure/io` is `0%` or disabled, while expanding Linux PSI reporting to `10s / 60s / 5m` + burst stall windows across CPU, memory, and I/O.
- Expanded the **System** diagnostic popover and `rcarmo__powertoys__system_metrics` with demand-leased Node.js and Bun runtime telemetry: active session worker fleet counts and combined RSS/I/O (`ServerRuntime.runner`), process CPU (`user`/`sys`), event-loop utilization (ELU) and `p95`/`p99` lag (`monitorEventLoopDelay`), heap limits and V8 space breakdown (`old`/`new`/`code`) or Bun `bun:jsc` + `mimalloc` stats, allocation rate and GC pause counts/durations, `External`/`ArrayBuffers`, peak RSS (`VmHWM`), normalized cgroup memory limits, active libuv handle summaries, open file descriptors, and major page faults.

## [0.4.1] - 2026-12-24

- Prefixed `rcarmo__powertoys__system_metrics` consistently under the `rcarmo__powertoys` namespace and added `rcarmo__powertoys__timing__read` and `rcarmo__powertoys__timing__open` so agents can inspect turn timing waterfalls and open the Timing pane.

## [0.4.0] - 2026-12-24

- Added demand-driven **System** resource meters (`CPU`, `RAM`, `Free` disk space, Linux `I/O` PSI stall pressure, server `RSS`, `GPU` / `VRAM`, and `SWP`) docked directly below Subscriptions in the left sidebar (`[data-rcarmo-rail-slot="powertoys-meters"]`, order `20`), with live 30-sample OKLCH sparklines, collapsible summary mode, and an Elanor diagnostic `Popover`.
- Added **Show system resource meters in sidebar** (`rcarmo.powertoys.system-meters`, default on) under **Your preferences -> PowerToys**.
- Added the `rcarmo__powertoys__system_metrics` Code Mode tool so agents can inspect host CPU, RAM, storage, Linux PSI, server RSS/heap, and GPU metrics programmatically.

## [0.3.0] - 2026-12-23

- Added a splittable **Timing** waterfall pane (`~side/rcarmo.powertoys.timing`) tracking every turn, provider request (time-to-first-token wait vs streaming), tool execution, nested Code Mode call, spawned subagent run (both inline on the parent turn and selectable in the conversation picker, including archived one-shot subagents), compaction, prompt update, and parked wait with obstacle-avoiding orthogonal dependency arrows, per-chart horizontal auto-fit (`Fit`) + `1.5×–16×` zoom, and theme-derived OKLCH colours.
- Added **Enable timing pane** (default on) under **Your preferences -> PowerToys** to hide or show the Timing pane in session `+` menus and the command palette.

## [0.2.2] - 2026-12-23

- Lowered the compose-box minimum drag height to `34px` on desktop and `32px` on mobile (tightening prompt vertical padding proportionally when shrunk) so the thumb dragger can shrink the composer down to a compact single-line box.
- Cleaned user-facing documentation to remove internal project references.

## [0.2.1] - 2026-12-23

- Replaced `SessionHere` (`replaces: true`) when **Hide "Invite people" from the compose box** is enabled so solo sessions return `null`, collapsing `.dockLine` and resetting `--transcript-dock-overlap` to `0px` to maximise timeline content space while preserving collaborator chips in shared sessions.
- Removed the inline plugin icon from inside the PowerToys preference pane body while keeping the frameless `PowertoysIcon` on the left sidebar section tab.
- Preserved the host's initial `document.title` without hardcoded app-name fallbacks, moved screen fallback labels into `messages.ts`, and guarded queued title microtasks on unmount.

## [0.2.0] - 2026-12-23

- Moved PowerToys controls into **Your preferences -> PowerToys** (`?modal=pi.chrome.me/powertoys` and `Cmd+K` / `Ctrl+K` command) and removed rows from the main Preferences and Global Things listings.
- Added **Update browser title with current focus** (`rcarmo.powertoys.focus-title`) and **Hide "Invite people" from the compose box** (`rcarmo.powertoys.hide-invite`).

## [0.1.0] - 2026-12-23

- Added a top thumb dragger to Pi Roam compose boxes with mouse/touch vertical resizing, `localStorage` persistence, double-click and keyboard reset, and clean zero-residue teardown (#27).
