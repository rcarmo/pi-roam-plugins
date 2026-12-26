# Goals

Goals lets an agent keep working across turns until it meets an objective or reaches a limit. Set the objective and limits in **+ → Goals** in a session.

[![Active goal for resumable photo uploads, showing turn and token budgets, 60% Plan progress and three checkpoints.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/goals-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/goals-pane.png)

## Set a goal

You need session `send` access to change a goal. With `read` access you can follow the live status, model choice, budgets, Plan progress and checkpoints.

1. Choose **Set goal** and enter an **Objective**. Use **Acceptance rubric** to specify how the agent should check its work.
2. Set **Max turns** (12 by default), **Max tokens** and **Max minutes**. A blank field leaves that limit unset.
3. Choose **Activate goal**. If the conversation is idle, send a message to start the first turn.

The session saves one goal and up to 30 checkpoints. **Edit** followed by **Activate goal** resets the counters and start time. If the goal changes while your form is open, the worker refuses the stale edit and keeps your draft visible. An agent’s close request also leaves the editor open.

Use **Send to Agent** to review and send the saved objective, status and turn count to the conversation beside the pane. You need send access to that conversation. The preview excludes the draft, acceptance rubric and checkpoints.

## Check why work stopped

After a turn finishes normally, Goals checks the active goal before sending a follow-up to the same conversation. The message includes the objective, any acceptance criteria and the next step from the session’s Plan, if available.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Turn["`**Turn ends**
afterResponse`"] --> Check
  Progress["Plan and checkpoints"] --> Check
  Check["Check goal and limits"] --> Halt["Record stop reason"]
  Check --> Model["Check model"]
  Model --> Next["`**Queue follow-up**
sender kind=plugin`"]
  Model --> Halt
```

- `complete`: The agent marks the goal complete in a checkpoint, or all steps in the adopted Plan are complete. When Plan (`rcarmo.plan`) is available, Goals reads its `SessionPlan` checklist directly.
- `budget_limited`: The agent has reached a limit. Goals counts input, output and cache writes. It checks limits between turns, so a turn can exceed a token or time limit.
- `blocked`: The agent marks a checkpoint as blocked, no model is available, or three consecutive turns show no progress. The first turn after activation counts as progress. Revising the Plan, completing more steps or recording progress in a checkpoint clears the strikes.

**Pause** and **Stop** prevent further follow-ups. Neither cancels work already queued or running. **Resume** clears the strikes but keeps the counters and original start time, including time spent paused. If you reached a limit, edit the goal before continuing.

## Choose a model for follow-ups

A Pi owner can set a default in **Your preferences → Goals**. Choose a model in the pane to override it for one goal. Both pickers (`ModelPicker`) respect the PowerToys allowlist when enabled.

Before each follow-up, Goals checks which models the session can use. It tries the goal override, the global default, then the conversation and session models. If none is available, select a permitted model before resuming.

Pi Roam saves the model and thinking level for the conversation. You cannot pin a model to a single input. Changing the main conversation’s model also changes the default for new conversations in that session. Pausing or editing during selection prevents the follow-up, but a model switch already in progress can still take effect. Use the conversation picker to switch back.

## Manage a goal from Code Mode

Use the `rcarmo__goals` tools to inspect or change the session’s saved goal (`SessionGoalDoc`).

- `goal__read` returns the goal and its status (`idle`, `active`, `paused`, `blocked`, `budget_limited`, `complete` or `stopped`). Use `settings__read` for defaults.
- `rcarmo__goals__goal__set` accepts `modelOverride`. Omit it to keep the current override or pass `null` to clear it.
- `goal__checkpoint` records a note. It counts as progress unless you pass `progressMade: false`. Set `status` to `complete` or `blocked` to end automatic follow-ups.
- `goal__pause`, `goal__resume` and `goal__stop` control the goal. `pane__open` and `pane__close` control the pane (`~side/rcarmo.goals.pane`).

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.goals
```
