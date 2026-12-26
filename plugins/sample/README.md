# Sample counter

Use this small plugin to see how Pi Roam shares state. Create a **Sample counter** in a workspace or session and press **+1**. Everyone viewing that counter sees the number change.

[![Sample counter showing 12 above the +1 button.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/sample-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/sample-pane.png)

## Try it with another person

An editor can create a counter. Each counter starts at zero and the server saves its value separately. Viewers can follow the count. Participants and editors can increase it.

## Where to look in the source

- `contract.ts` defines the `rcarmo.sample.counter` kind and who can read or change it.
- `server.ts` stores the count and adds one for each `increment` call.
- `web.tsx` displays the live value in `CounterScreen` and shows **+1** to people with write access. `SampleIcon` in `icon.tsx` follows the light or dark appearance.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.sample
```
