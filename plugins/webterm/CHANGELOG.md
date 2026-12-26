# Changelog

## [0.1.6] - 2026-12-26

- Open the Ghostty pane from Code Mode without starting a shell.
- Send a reference to the current Ghostty terminal, optionally including explicitly selected text proven to be entirely visible. The preview never includes automatic scrollback or command history.

## [0.1.5] - 2026-12-26

- Press Enter or ↑ to find an older match and Shift+Enter or ↓ to find a newer one. Escape closes Find from any control.
- Keep the query when switching terminals and refresh the match count. Show invalid or oversized patterns without sending them to the shell.

## [0.1.4] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.1.3] - 2026-12-25

- Use standard Retry, Resume here, and New buttons. Keep focus in the terminal pane without activating input when an action removes its button.

## [0.1.2] - 2026-12-25

- Use a standard settings row to choose the terminal renderer.

## [0.1.1]

- Show terminals opened by agents or other viewers in the same session, including windows opened before the pane was shown. Report connection failures and offer a retry.
- Name the session tab Ghostty. Use a terminal list on wide panes, a compact switcher on narrow panes, and a quiet status line below the terminal. Search, prompt navigation, upload and export remain in the command palette.

- `rcarmo__webterm__pane__close` closes the Ghostty pane without ending its shells.

## [0.1.0] - 2026-12-24

- Added persistent `KeptTerminals` (`scope: "rcarmo.webterm"`) server management across `This device` and SSH `pi-env` machines with `Use` vs `Read` (**Watching only**) RBAC enforcement and single-driver `4001` WebSocket handoff.
- Added the splittable **Webterm** side-pane (`~side/rcarmo.webterm.pane`) powered by `ghostty-web` WASM with inline Kitty graphics (`PI_IMAGE_PROTOCOL=kitty`, `GHOSTTY_RESOURCES_DIR`), `Mod+F` regex/whole-word/case scrollback search, `OSC 133` prompt navigation, `OSC 7501` status/progress and `BEL` bell badges, clipboard image / file drop uploads, and offline-safe Text / HTML / VT capture export.
- Added `rcarmo__webterm__terminal__*` Code Mode tools (`open`, `send`, `read`, `capture`, `list`, `close`) and `Your preferences -> Webterm` settings (font size, Canvas 2D vs WebGPU renderer, row-local RTL/BiDi).
