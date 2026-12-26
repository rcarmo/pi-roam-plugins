# Scheduler

Cron and one-shot scheduled agent prompts and shell scripts (`rcarmo.scheduler`), IANA timezone and quiet-hour gates, per-task model overrides, global defaults in **Your preferences -> Scheduler**, `rcarmo__scheduler` Code Mode tools, and a splittable **Scheduler** session side-pane.

[![Scheduler lists a weekday digest, a daily link check and a one-off release task, with Run now controls and recent results.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/scheduler-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/scheduler-pane.png)

## Tasks and permissions

- **Agent prompt:** Set `executionKind: "agent"` and supply `prompt`. Agents can manage prompt tasks in their own session and read that session's task history. The Scheduler sends prompts as a plugin message. Any task or default instructions appear in that message as text.
- **Shell script:** The machine owner can create, edit, resume or run shell scripts from the Scheduler pane. Set `executionKind: "script"` and supply an explicit `command`. Switching execution mode requires a new body for the destination mode. The script runs only in the target conversation's execution environment, using its current folder unless you set `cwd`. Missing location, environment or worker, and execution errors, fail the run without a retry on another host. Run history has an exit code when available and a bounded output summary.
- **Defaults:** The machine owner can set the default task mode, model, instructions, IANA timezone and script timeout in **Your preferences → Scheduler**. Agents can read defaults in Code Mode.
- **Model selection:** An agent task's `modelOverride`, or the Scheduler default if it has no override, changes the target conversation's saved model and thinking level before submitting the prompt. The change persists and can affect other turns. Pi Roam does not pin a model to a queued prompt. If neither setting supplies a model, Scheduler leaves the conversation's choice unchanged.
- **Schedules:** Use a five-field cron expression (`min hour dom month dow`, or `@hourly`, `@daily`, `@weekly`, `@monthly`) or an ISO timestamp. Set quiet hours with `quietHours: { start: "23:00", end: "07:00" }` in the task's IANA timezone.
- **Code Mode:** `rcarmo__scheduler` provides task listing and history, agent task creation and changes, manual runs of agent tasks, settings read, and Scheduler pane open and close.
- **Server jobs:** Sibling plugins can register recurring server jobs through `SchedulerJobs` (`./contract.server`).

Scripts saved by Scheduler 0.2.0 are disabled on upgrade. The old format did not record whether the body came from `command` or `prompt`. Review and save the command in the Scheduler pane before enabling or running the task.

## How scheduled execution works

The server claims due tasks in a SQLite transaction, checks whether the target session is archived, then calls the session worker. If a call is interrupted, the run may fail after the target accepted it. Check the target and the run history before starting it again.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Pane["`**Scheduler pane & Preferences**
Defaults · task overrides`"]
  Store["`**SQLite WAL store**
Cron · quiet hours · lease`"]
  Runner["`**Server tick**
Schedule & archive checks`"]
  Worker["`**Session worker**
Agent prompt or shell script`"]
  Pane --> Store
  Store --> Runner
  Runner --> Worker
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.scheduler
```
