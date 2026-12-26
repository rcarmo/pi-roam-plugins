# Goals

Goals continues work towards a session objective within token, turn and time budgets. Use the **Goals** pane to set an objective, choose a model, and pause or stop continuation.

[![Active goal for resumable photo uploads, showing turn and token budgets, 60% Plan progress and three checkpoints.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/goals-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/goals-pane.png)

## Features

- **Bounded session goals (`SessionGoalDoc`):** Stores an objective, optional acceptance rubric, optional per-goal `modelOverride` (`ModelPicker`), status (`idle | active | paused | blocked | budget_limited | complete | stopped`), token/turn/duration budgets, and a bounded checkpoint log in session Durable state.
- **3-strike no-progress circuit breaker & budget guards:** Evaluates every finished turn against token, turn, and wall-clock time budgets (`budget_limited`), and trips automatically to `blocked` after 3 consecutive turns that advance neither `rcarmo.plan` steps nor a `goal__checkpoint` progress marker.
- **Zero-duplication `rcarmo.plan` composition:** Reads the active session's `SessionPlan` contract when `rcarmo.plan` is enabled, tracking checklist revisions and marking the goal `complete` automatically once all adopted Plan steps finish.
- **Code Mode tools (`rcarmo__goals`):** Exposes `goal__read`, `goal__set`, `goal__checkpoint`, `goal__pause`, `goal__resume`, `goal__stop`, `settings__read`, `pane__open`, and `pane__close`.
- **Interactive side-pane (`~side/rcarmo.goals.pane`):** Displays live goal status, saved model choice, budget use, strike count, linked Plan progress, checkpoints, and operator **Pause**, **Resume**, and **Stop** actions gated by session `send` access.

## Continuation model

The owner sets a global default in **Your preferences → Goals**. With session send access, choose a per-goal model in the **Goals** pane or pass `modelOverride` to `rcarmo__goals__goal__set`. Omit the field to keep the current override, or pass `null` to clear it. Both pickers respect the PowerToys allowlist when enabled.

Before queuing each continuation, Goals checks which models the session may use. It tries the goal override, the global default and then the conversation or session model. If none is available, Goals blocks the goal until you choose an available model and resume it.

Pi Roam does not support a model choice for a single input. When Goals switches models, it saves the new conversation model. Switching the main conversation also changes the session default for new conversations. Pausing or editing during model selection prevents the follow-up from being queued. A model switch already in progress can still take effect. Change the model in the conversation picker to switch back.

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
