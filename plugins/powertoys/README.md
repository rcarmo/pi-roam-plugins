# PowerToys

Opt-in Pi Roam web shell enhancements, starting with a vertically resizable compose box modelled on PiClaw.

## Features

- **Vertically resizable compose box:** Adds a horizontal pill thumb dragger along the top edge of session and start-screen compose boxes (`row-resize`). Drag upward or downward with mouse or touch to adjust composer height (`52px` to `min(50dvh, 520px)`), synchronised across tabs in `localStorage`.
- **Instant reset and keyboard support:** Double-click the thumb dragger (or focus it and press `ArrowUp`, `ArrowDown`, `Home`, `0`, or `Backspace`) to step or return to Pi Roam's automatic row sizing.
- **Plugin settings checkbox and clean teardown:** Toggle **Enable resizable compose box** in **Settings -> PowerToys** (or **Your preferences -> Preferences -> Appearance**). Unchecking the option or turning the plugin off removes every handle and inline height variable immediately without reloading the page.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.powertoys
```
