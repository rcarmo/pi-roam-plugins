# Scheduler

Cron and one-shot scheduled agent prompts and shell scripts (`rcarmo.scheduler`), IANA timezone and quiet-hour gates, per-task model overrides, global defaults in **Your preferences -> Scheduler**, `rcarmo__scheduler` Code Mode tools, and a splittable **Scheduler** session side-pane.

## Features

- **Agent prompts or shell scripts per task:** Choose `executionKind: "agent"` to dispatch fenced `<sender kind="plugin">` prompts into a conversation, or `executionKind: "script"` to run shell commands directly in the session's working folder on its `pi-env` machine (local or remote SSH) with bounded `timeoutSec`, exit codes, and output summaries — without waking a model or spending tokens.
- **Global defaults in Preferences (`Your preferences -> Scheduler`):** Configure the default task mode (`Agent prompt` vs `Shell script`), default provider/model (`ModelPicker`), default agent instructions, default IANA timezone, and default script timeout.
- **Per-task model & instruction overrides:** Select a specific `modelOverride` (validated against `SessionModels` and applied atomically to the conversation) or custom `systemPromptOverride` when creating or editing any task in the Scheduler pane or via Code Mode.
- **Cron and one-shot schedules with quiet hours:** Evaluates 5-field cron expressions (`min hour dom month dow` plus `@hourly`, `@daily`, `@weekly`, `@monthly`) and one-shot ISO timestamps in any IANA timezone, automatically skipping configured quiet-hour windows (`quietHours: { start: "23:00", end: "07:00" }`).
- **Fenced SQLite WAL store:** Claims due tasks inside an atomic SQLite transaction with lease tokens (`lease_until_ms`) and deterministic `requestId` values so restarts never double-fire uncertain side effects.
- **Code Mode tools (`rcarmo__scheduler`):** Exposes `task__list`, `task__make`, `task__update`, `task__pause`, `task__resume`, `task__run`, `task__remove`, `task__runs`, `settings__read`, `settings__configure`, `pane__open`, and `pane__close`.
- **Cross-plugin server registry (`./contract.server`):** Exports `SchedulerJobs` so sibling plugins (such as `rcarmo.dream`) can register recurring background server jobs without runtime package coupling.

## How scheduled execution works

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
Model & archive checks`"]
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
