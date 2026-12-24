# Goals

Bounded autonomous session **Goal** continuation loops (`rcarmo.goals`) with per-goal model overrides, **Your preferences -> Goals** default continuation models, token/turn/duration budgets, a 3-strike no-progress circuit breaker, loose `rcarmo.plan` composition, and operator Pause / Resume / Stop controls.

## Features

- **Bounded session goals (`SessionGoalDoc`):** Stores an objective, optional acceptance rubric, optional per-goal `modelOverride` (`ModelPicker`), status (`idle | active | paused | blocked | budget_limited | complete | stopped`), token/turn/duration budgets, and a bounded checkpoint log in session Durable state.
- **Global & per-goal model selection (`ModelPicker`):** Configure a default continuation model under **Your preferences -> Goals** (`rcarmo__goals__settings__configure`) or pick a per-goal `modelOverride` in the **Goals** side-pane (`rcarmo__goals__goal__set`). Both reuse Pi Roam's searchable provider-grouped `ModelPicker` rows (automatically filtered by PowerToys's active-model allowlist when enabled) and apply the selected model when dispatching autonomous continuation turns.
- **3-strike no-progress circuit breaker & budget guards:** Evaluates every finished turn against token, turn, and wall-clock time budgets (`budget_limited`), and trips automatically to `blocked` after 3 consecutive turns that advance neither `rcarmo.plan` steps nor a `goal__checkpoint` progress marker.
- **Zero-duplication `rcarmo.plan` composition:** Reads the active session's `SessionPlan` contract when `rcarmo.plan` is enabled, tracking checklist revisions and marking the goal `complete` automatically once all adopted Plan steps finish.
- **Code Mode tools (`rcarmo__goals`):** Exposes `goal__read`, `goal__set`, `goal__checkpoint`, `goal__pause`, `goal__resume`, `goal__stop`, `settings__read`, `settings__configure`, `pane__open`, and `pane__close`.
- **Interactive side-pane (`~side/rcarmo.goals.pane`):** Displays live goal status, active continuation model, budget burn, strike count, linked Plan progress, checkpoints, and operator **Pause**, **Resume**, and **Stop** actions gated by session `send` access.

## How bounded continuation works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Turn["`**Turn end**
afterResponse`"]
  Plan["`**SessionPlan**
Optional step sync`"]
  Guard["`**Budget & 3-strike guard**
Tokens · turns · time`"]
  Next["`**Follow-up input**
sender kind=plugin`"]
  Turn --> Guard
  Plan --> Guard
  Guard --> Next
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.goals
```
