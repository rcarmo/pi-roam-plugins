# Changelog

## [0.1.0] - 2026-12-24

- Added persistent `KeptTerminals` (`scope: "rcarmo.webterm"`) server management across `This device` and SSH `pi-env` machines with `Use` vs `Read` (**Watching only**) RBAC enforcement and single-driver `4001` WebSocket handoff.
- Added the splittable **Webterm** side-pane (`~side/rcarmo.webterm.pane`) powered by `ghostty-web` WASM with inline Kitty graphics (`PI_IMAGE_PROTOCOL=kitty`, `GHOSTTY_RESOURCES_DIR`), `Mod+F` regex/whole-word/case scrollback search, `OSC 133` prompt navigation, `OSC 7501` status/progress and `BEL` bell badges, clipboard image / file drop uploads, and offline-safe Text / HTML / VT capture export.
- Added `rcarmo__webterm__terminal__*` Code Mode tools (`open`, `send`, `read`, `capture`, `list`, `close`) and `Your preferences -> Webterm` settings (font size, Canvas 2D vs WebGPU renderer, row-local RTL/BiDi).
