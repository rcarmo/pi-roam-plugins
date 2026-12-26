# Sample counter

Use this small plugin to see how Pi Roam shares state. Create a **Sample counter** in a workspace or session and press **+1**. Everyone viewing that counter sees the number change.

[![Sample counter showing 12 above the +1 button.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/sample-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/sample-pane.png)

## Try it with another person

An editor can create a counter. Each counter starts at zero and the server saves its value separately. Viewers can follow the count. Participants and editors can increase it.

### Share a reading in chat

Open a counter that belongs to the current Coding session and choose **Send to Agent**. The preview captures the counter’s name and current value. Check the preview and add an optional note. **Send** asks the agent; **Post to chat** shares the reading without starting a turn. Chat can appear in the agent’s next digest. You need permission to send in the session.

### Open or close a tab from Code Mode

Use `pi__things__workspace__things` to find the counter’s `thing` ID. Call `pi__things__workspace__open({ thing })` to show it beside the conversation. `rcarmo__sample__counter__close({ thing })` requests closing its tab if the counter lives in the current session. It returns `{ requested: true }` once the request is sent. A detached view or a tab that has not mounted does not act on it. Closing leaves the counter and its value intact.

## Where to look in the source

- `contract.ts` defines the `rcarmo.sample.counter` kind and who can read or change it.
- `server.ts` stores the count and adds one for each `increment` call.
- `web.tsx` displays the live value in `CounterScreen` and shows **+1** to people with write access. `SampleIcon` in `icon.tsx` follows the light or dark appearance.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.sample
```
