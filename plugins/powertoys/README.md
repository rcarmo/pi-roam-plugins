# PowerToys

Find out why a reply was slow, see whether the Pi is running short of disk or memory, or get previews beside chat messages. Each feature is separate, so you turn on only the ones you want.

## Pick the features you need

Several features are off until you turn them on in **Your preferences → PowerToys**, where you can also customise panes, terminals and the compose box.

- To check whether the Pi is short of disk or memory, look at **System** at the bottom of the sidebar. Only Pi owners see it.
- To find why a reply was slow, choose **Timing** from a session’s **+** menu.
- To see thumbnails of images in chat, turn on **Preview local images in the timeline**. Owners can also turn on **Preview remote links in the timeline**; the Pi server then visits public links in visible messages (see [Preview links and images](#preview-links-and-images)).
- To dictate a message, turn on **Enable voice dictation** and press **Dictate** beside Send.
- To see which chats have agents working, turn on **Show active agents in the sidebar footer**.
- To shorten the model picker, add models to **Allowed models** under **Active model allowlist** and turn on **Filter model pickers and subagent tool choices**.

## Global settings

The seeded **Settings → PowerToys** item opens the same preferences as **Your preferences → PowerToys**. Pi creates the Global item only when it is missing; existing preferences and their values are unchanged.

## Preview links and images

Local and remote previews are separate settings. Both are off by default. Previews sit side by side and wrap to fit the pane. If a preview fails, you can still open the original link or file.

Hover over or focus a preview to read the full page title, description and URL. Image previews show the original format, pixel dimensions and byte count. Dimensions account for orientation when PowerToys can read it from JPEG or PNG metadata. WebP previews show the stored dimensions. Use the arrow keys to scroll through longer details and Escape to dismiss them.

[![A route map attached to a message beside previews of the South Quay walk and island ferry timetable.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-previews.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-previews.png)

**Preview local images in the timeline** shows thumbnails for image attachments and file paths Pi recognises in completed answers. Select a thumbnail to open the original in Files. Your Files permissions apply. Local previews stay on your Pi. This option also makes existing image grids more compact without changing the full-size viewer.

**Preview remote links in the timeline** is available to owners. For each visible message or completed answer, the Pi server automatically visits up to three public links. These can include links posted by other people or an agent. The site sees the requested URL and your Pi server’s IP address. Leave this option off if links might contain private information.

A web page can supply an Open Graph title, description and image. Direct image links and Markdown images also work without a file extension. The timeline displays images at about 61 × 41 pixels. Page artwork fits without cropping in a frame up to 154 pixels wide with a 40:21 aspect ratio.

### What the server fetches and stores

Pi sends no cookies, credentials or referrer. It connects only on standard HTTP and HTTPS ports and checks for public addresses on each redirect and image request.

PowerToys accepts static PNG, JPEG and WebP files up to 512 KiB from remote sites or 5 MiB through Files. Pi’s `pi-images` library fits remote page artwork within 240 × 126 pixels and direct images within 96 × 64 pixels. It never enlarges them. Transparent thumbnails use PNG. For opaque images the server sends whichever is smaller: PNG or JPEG at quality 80. If encoding fails or the thumbnail exceeds 128 KiB, the server omits the image.

The Pi server saves remote preview metadata and thumbnails in a private SQLite cache in its data directory. It uses a hash of the reader and URL as the lookup key, so each person has separate entries. If the cache is unavailable, the server fetches previews without saving them.

The cache survives restarts. Successful entries expire after 30 days and failed lookups after five minutes, even if nobody opens the link again. The cache holds up to 128 entries or 12 MiB of preview data across all users, whichever limit comes first.

## Filter the model picker

Under **Active model allowlist**, search **Available models**. Double-click a model to move it to **Allowed models**. To move all the search results, choose **Select visible** and use the arrow. You can save up to 512 models.

With **Filter model pickers and subagent tool choices** on, the picker, **Change model…** and the session defaults model menu show only matching models. **Show all workspace models** reveals the other models until the menu closes. Turn the filter off or clear **Allowed models** to remove your filter.

The standard agent model-list tool and subagent model changes also use your selection on verified turns. A child started or messaged through the subagent tools uses the initiating people’s current selections. Before the main agent sends to an existing subagent, PowerToys checks the subagent’s current model, including when restoring an archived one. On a shared turn, a model must match every participant’s enabled, nonempty selection. Spawn and model reset copy the session default at the time of the call. PowerToys passes that same choice after checking it so later default changes do not replace it. It refuses excluded choices without switching models. Start a fresh message if PowerToys cannot verify the turn.

PowerToys carries the initiating selection through subagent replies and worker restarts. Work sent while a child is busy shares its selection; a send to an idle child can start a new one. On automatic answer reports, the main agent can use the selection from the reported work, even if the child has since been reused. For older work without a verified selection, send new work to an idle child from an authenticated message. Verified autonomous turns keep the session’s usual model rules. This filter does not change model permissions. A top-level send checks the current choice before queuing work; it does not recheck at model dispatch. Direct configuration RPC, sibling-send admission and compaction stay outside the filter.

## Monitor the Pi server

Owners can see **System** at the bottom of the sidebar, below **Subscriptions** if present. Each graph keeps 30 samples. You can compare CPU use, system memory, free disk space, I/O, primary network interface traffic on Linux and the Pi server’s own memory use. GPU and swap readings depend on the host. The sidebar polls for samples only while the section is expanded and visible.

[![System graphs below Subscriptions, with CPU, memory, storage, server process and GPU readings open.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-meters.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/powertoys-meters.png)

Select the meters for more detail. The desktop rail and drawer show the same server sample. When you collapse the meters, the compact CPU, RAM and disk summary keeps updating. The readings depend on the host and runtime:

- Check load averages, disk reads and writes, operations per second and memory used by buffers and dirty pages. Linux pressure stall information (PSI) shows how often tasks wait for CPU, memory or I/O over 10 seconds, one minute and five minutes.
- Compare the resident memory (RSS) of the Pi server and session workers. Inspect open file descriptors, cgroup limits, event loop delays, Node.js or Bun memory counters and GPU activity by engine.

To hide the graphs, turn off **Show system resource meters in sidebar**. Owners can also use the command menu to show or hide **System** and **Subscriptions** independently. Agents can read a sample with `rcarmo__powertoys__system_metrics` in Code Mode.

## Find working chats

Turn on **Show active agents in the sidebar footer** in **Your preferences → PowerToys**. The setting is off by default. When Pi reports foreground work in chats you can read, its working mark and count appear immediately after the Pi logo in the footer. Select the count to open the list. A working main agent links to its chat. When Pi’s Subagents plugin is enabled, working subagents are indented under their session and link to their own chat tabs. An idle main agent appears only as its session name, with no link or count.

Each agent has one row. Select the machine icon beside the chat name to read its working folder and machine, if you have access. The compact **Last confirmed context** meter sits at the right and matches the one below the composer. Hover over it to see the last committed response’s token count and the model’s context capacity. The meter keeps that reading while tools run or new messages arrive. A model change, reset or compaction clears it until another response confirms both values. It does not estimate the next request’s size.

The indicator updates as work starts or stops and disappears when no readable chats are working. It requires access to the Pi-wide session list. A sign-in with access only to an individual session can still open that session, but won’t see the indicator.

## Be reminded of waiting questions

Turn on **Remind me of questions waiting in this chat** in **Your preferences → PowerToys**. The setting is off by default and is personal. When an agent in the chat you are in asks you a Pi Question, a note under the message box says so and links to the question in the conversation. Answer it there, with the form Pi already shows. The note does not copy or send your draft.

With the setting on, PowerToys reads one page of your actionable Pi Inbox requests at a time, up to five pages of 100, and again whenever Pi reports that the Inbox changed. It keeps only Questions that name this readable chat. It links to a Question once Pi has a committed transcript entry. Requests from other plugins, approvals and chats you can't read are ignored. If more than the cap is waiting, the note says “at least” and gives the count it found. The note disappears when you sign out, disconnect or lose access to the conversation. It sends nothing, polls nothing and adds no agent tool.

## Draft a handoff request

Turn on **Show a handoff request in the compose box** in **Your preferences → PowerToys**. This personal setting is off by default. In a writable main conversation in Coding, choose the **Draft handoff request** icon beside **Send** or **Stop**. If the composer puts extra controls in **More** on a phone, look there. PowerToys adds an editable request on a new line after your draft, leaving existing text and mentions intact. Review or change it before you choose **Send**, or discard it.

The shortcut sends nothing itself and does not change automatic compaction. A handoff continues the same conversation in a fresh model context with its transcript intact. The agent can perform it only if the native handoff tool is available there and you send an explicit request.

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

## Dictate a draft

In **Your preferences → PowerToys**, turn on **Enable voice dictation**. It is off by default, including for people who used the former standalone Voice plugin. No settings need to be migrated.

[![The active microphone next to Send with a sample draft.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/voice-composer.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/voice-composer.png) · [Dark mode screenshot](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/voice-composer-dark.png)

1. In a conversation, place the caret and press **Dictate** beside Send or Stop. Allow microphone access if your browser asks.
2. Speak in the language of your Pi Roam interface, or your browser’s language if there is no interface language. Only final words enter the draft, with the composer’s normal spacing, selection and undo. You decide when to send the message.
3. Press **Dictate** again to stop listening and let the browser finish the last words. While **Finishing dictation** is shown, press again to discard the pending words. Words already inserted stay in the draft. Editing or sending the draft, leaving the conversation, or turning off the preference cancels any pending words.

The microphone starts only when you press it. Your browser may send audio to its own speech service. PowerToys sends no audio to Pi Roam. Browser recognition may require HTTPS or localhost, permission and a connection to the speech service. If the browser cannot recognise speech, use your device’s keyboard dictation. On phones, if other controls push **Dictate** into **More**, closing that menu stops dictation. Use an inline microphone on a wider screen or your device’s keyboard dictation.

Dictation uses the composer controls in Pi Roam 1.12 or later. The Web Speech API approach is adapted from [Pepijn Senders’ Voice plugin](https://github.com/PepijnSenders/pi-roam-plugins/tree/9fe38debd781c480f26e82edeb9c0afe678f204c/voice) (MIT).

## Write with Apple Pencil

On iPad, turn on **Use the iPad Scribble workaround** in **Your preferences → PowerToys**. Tap the compose box to place the caret, then write with Apple Pencil. The workaround applies to plain drafts after the caret or text selection settles. It does not apply to drafts containing mention or attachment chips, and it does not turn on the microphone or send the draft. It is off by default. Consecutive words have been tested in a browser simulation, not on an iPad.

## Resize the compose box

Turn on **Enable resizable compose box**. Drag the handle above the compose box in a session or on the start screen. The minimum height is 32 pixels on narrow screens and 34 pixels at widths of 1,024 pixels or more. The maximum is half the window height or 520 pixels, whichever is smaller. The browser remembers your choice across tabs.

Double-click the handle to restore automatic sizing. With the handle focused, use `ArrowUp` or `ArrowDown` to adjust the height in 24-pixel steps. `Home`, `0`, `Backspace` and `Delete` restore automatic sizing.

## Arrange panes and identify tabs

- **Show quick pane zoom and split controls** adds buttons to desktop pane tabs. Use `Shift+Mod+Enter` to zoom or restore a pane. Use the arrows to move a pane. You can split a group to the right or below when it contains at least two tabs.
- **Hide "Invite people" from the compose box** removes the invitation when you work alone. You still see who is present in shared sessions.
- **Show the machine icon in the compose box** puts the machine type’s icon in the location button, for example Hydra or Portainer. SSH uses a terminal and Radius uses a cloud. The computer icon stays in forced colours mode, on **This device**, and for machines you cannot read or that have no distinct icon. The tooltip and location picker work as before. Off by default.
- **Update browser title with current focus** puts the session name and focused pane in the browser tab. It also shows the parent project where applicable, the active view or dialog and the turn status: a six-position Braille spinner for working (updated every half second), `●` needs attention or `!` failed. Turn it off to restore Pi Roam’s title.

## Drop files or paste images into a terminal

Turn on **Use horizontal terminal tabs** to put the window list above the terminal in both the built-in **Terminals** pane and **Ghostty**. The built-in pane keeps its compact switcher on phones.

Turn on **Enable file drop and clipboard image paste in terminals**. Drop files or paste an image into a connected session terminal. PowerToys saves the files in the session’s uploads folder and inserts paths quoted for a POSIX shell or PowerShell. You can check the command before pressing `Enter`.

The session must show a single machine, and you need **Use** access to it. If the destination is unclear, upload through **Files** on the intended machine.

Upload up to eight files at once, with a limit of 16 MiB per file and 32 MiB in total. PowerToys checks the batch before writing. If a later write fails, earlier files may remain. If the terminal changes during the upload, files may remain on that machine but PowerToys does not insert their paths.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.powertoys
```
