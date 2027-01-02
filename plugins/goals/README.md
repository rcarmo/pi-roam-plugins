# Goals

Goals lets an agent keep working across turns until it meets an objective or reaches a limit. Set the objective and limits in **+ → Goals** in a session.

[![Active goal for resumable photo uploads, showing turn and token budgets, 60% Plan progress and three checkpoints.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/goals-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/goals-pane.png)

## Set a goal

You need session `send` access to change a goal. With `read` access you can follow the live status, model choice, budgets, Plan progress and checkpoints.

1. Choose **Set goal** and enter an **Objective**. Use **Acceptance rubric** to specify how the agent should check its work.
2. Set **Max turns** (12 by default), **Max tokens** and **Max minutes**. A blank field leaves that limit unset.
3. Choose **Activate goal**. If the session’s current main conversation is idle, the first turn starts immediately; if its turn is already running, Goals takes over when it ends.

For example, enter “Fix the failing upload tests” as the objective and “All tests pass” as the rubric, and keep **Max turns** at 12. The status shows `active` while the agent works, then `complete`, or `budget_limited` with the reason when a limit stops it. A Plan checklist tracks the steps; a goal keeps the agent working through them.

The session saves one goal and up to 30 checkpoints. **Edit** followed by **Activate goal** resets the counters and start time. Clear a limit by leaving its field blank. A pane request that omits a budget field keeps the existing limit. If the goal changes while your form is open, the worker refuses the stale edit and keeps your draft visible. An agent’s close request also leaves the editor open.

Use **Send to Agent** to review and send the saved objective, status and turn count to the conversation beside the pane. You need send access to that conversation. The preview excludes the draft, acceptance rubric and checkpoints.

## Check why work stopped

When a run ends, Goals checks the active goal and starts another turn only if the conversation is idle. If another turn has already started, Goals waits for that turn’s end instead of queuing a duplicate. If main switches while Goals is preparing a follow-up, it can try once in the newly selected conversation, provided it is idle and the goal has not changed. Only runs in the session’s selected main conversation count as turns or trigger follow-ups. Other conversations, including subagents, still contribute tokens. When one finishes its run, the Goals pane updates and an exhausted budget stops the goal even if main is idle. Output limits and errors after a model request count as turns. A failure before the first model request blocks an active goal in the main conversation without attributing the turn to it. An operator abort stops automatic continuation, including an abort after the answer while the harness is still closing the run.

Each continuation includes the objective, acceptance criteria and the next step from the session’s Plan if it has an unfinished step.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Turn["Turn ends"] --> Check
  Progress["Completed Plan steps"] --> Check
  Check["Check goal and limits"] --> Halt["Record stop reason"]
  Check --> Model["Check model"]
  Model --> Next["Start follow-up if idle"]
  Model --> Halt
```

- `complete`: The agent marks the goal complete in a checkpoint, or the adopted Plan becomes complete after Goals has seen unfinished work or confirmed no checklist was saved. A Plan already finished at activation, or first seen finished after an unavailable read, cannot complete the goal. Saving the same finished checklist again does not change that.
- `budget_limited`: The agent has reached a limit. Goals counts input, output and cache writes. It checks limits between turns, so a turn can exceed a token or time limit.
- `blocked`: The agent marks a checkpoint as blocked, no model is available, or three consecutive turns show no progress. Only a new high in the number of completed Plan steps clears the strikes. Editing the checklist, rechecking an old step or recording a checkpoint does not count. When Plan is absent, three turns without Plan progress block the goal. If a linked Plan read fails, the strike count stays unchanged.

**Pause** and **Stop** prevent further follow-ups. Neither cancels work already queued or running, and a queued follow-up can still run once after you pause. **Resume** clears the strikes but keeps the counters and original start time, including time spent paused, and starts immediately if the conversation is idle. Budgets are rechecked before each follow-up is queued, so resuming a goal that already reached a limit returns it to `budget_limited`; edit the goal before continuing.

## Choose a model for follow-ups

A Pi owner can set a default in **Your preferences → Goals**. Choose a model in the pane to override it for one goal. Both pickers (`ModelPicker`) respect the PowerToys allowlist when enabled.

Before each follow-up, Goals checks which models the session can use. It tries the goal override, the global default, then the conversation and session models. If none is available, select a permitted model before resuming.

Pi Roam saves the model and thinking level for the conversation. You cannot pin a model to a single input. Changing the main conversation’s model also changes the default for new conversations in that session. Pausing or editing during selection prevents the follow-up, but a model switch already in progress can still take effect. Use the conversation picker to switch back.

## Manage a goal from Code Mode

Use the `rcarmo__goals` tools to inspect or change the session’s saved goal (`SessionGoalDoc`).

- `goal__read` returns the goal and its status (`idle`, `active`, `paused`, `blocked`, `budget_limited`, `complete` or `stopped`). Use `settings__read` for defaults.
- `goal__set` can tighten a budget or add a limit where none exists. Omit a budget or pass `null` to keep its current limit. Use the pane to raise or clear limits, reset usage, or reactivate a blocked, budget-limited, complete or stopped goal. For `modelOverride`, omission keeps the current choice and `null` clears it.
- `goal__checkpoint` records a note. `progressMade` is for display. Set `status` to `complete` or `blocked` to end automatic follow-ups.
- `goal__pause` and `goal__stop` halt follow-ups. `goal__resume` resumes a paused goal without clearing strikes. `pane__open` and `pane__close` control the pane (`~side/rcarmo.goals.pane`).

The portable `bounded-session-work` skill explains when to use a checklist, a bounded goal or a timed prompt. See the [agent guide](docs/agent-guide.md) for manual skill installation.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.goals
```
