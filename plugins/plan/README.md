# Plan

Session **Plan** checklist side-pane (`~side/rcarmo.plan.pane`), 3-state `read | write | edit | patch | update` agent tools (`rcarmo__plan`), and prefix-preserving model context snapshots.

## Plan checklist pane

Open **Plan** from a session's `+` menu (or run **Open plan pane** in `Cmd+K` / `Ctrl+K`) to track multi-step work alongside the transcript. Click any status ring to cycle `pending` (`[ ]`), `in_progress` (`[-]`), and `completed` (`[x]`), click **Edit** to open Pi Roam's full-pane CodeMirror 6 Markdown editor with optimistic conflict protection, or click **Send** to steer the active agent with the checklist.

[![Plan side-pane showing a session checklist at 50% completion with flat hairline rows, completed checkmarks, a half-circle in-progress step, pending rings, and Elanor Reset, Edit, and Send bar actions.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/plan-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/plan-pane.png)

## Features

- **3-state session checklist (`<= 64 KiB`):** Persists a session-scoped Durable document (`rcarmo.plan.session`) seeded with a 5-step default checklist when adopted, surviving conversation resets and compactions until explicitly reset, and enforcing at most one `in_progress` (`[-]`) item on every write.
- **Full `rcarmo__plan` Code Mode tool suite:** Exposes `rcarmo__plan__plan` (`action`: `read`/`get`, `patch`, `update`, `edit`, `write`/`set`, `reset`) alongside dedicated verb tools (`rcarmo__plan__read`, `rcarmo__plan__patch`, `rcarmo__plan__update`, `rcarmo__plan__edit`, `rcarmo__plan__write`, `rcarmo__plan__reset`) and pane controls (`rcarmo__plan__pane__open`, `rcarmo__plan__pane__close`).
- **Interactive side-pane (`~side/rcarmo.plan.pane`):** Displays live `completed/total · %` progress, custom SVG status glyphs on flat hairline rows, 1-click status cycling, full-pane CodeMirror 6 Markdown editing (`TextEditor`, `Cmd/Ctrl+S` / **Done**) that preserves local drafts on concurrent remote updates, and **Send**. Uncheck **Enable plan pane** in **Your preferences -> Plan** to hide it from session menus.
- **Prefix-preserving context snapshots:** Keeps system prompt instructions static and materializes checklist snapshots into conversation context only when the checklist changes, leaving provider prompt-cache prefixes intact across unchanged turns.
- **Cross-plugin composition (`./contract.server`):** Exports `SessionPlan`, `readActiveSessionPlan`, `hasIncompletePlanWork`, and `nextActivePlanItem` for autonomous goal runners.

## How plan synchronization works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Tools["`**Code Mode tools**
rcarmo__plan`"]
  Pane["`**Plan side-pane**
Toggle · edit · submit`"]
  Doc["`**SessionPlanDoc**
<= 64 KiB · <= 1 active`"]
  Hook["`**beforeRequest hook**
Snapshot only on diff`"]
  Tools --> Doc
  Pane --> Doc
  Doc --> Pane
  Doc --> Hook
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.plan
```
