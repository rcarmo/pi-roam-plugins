# Scheduler

Cron and one-shot scheduled task execution (`rcarmo.scheduler`), IANA timezone and quiet-hour gates, fenced `<sender kind="plugin">` prompt dispatch, `rcarmo__scheduler` Code Mode tools, and a splittable **Scheduler** session side-pane.

## Features

- **Cron and one-shot schedules in IANA timezones:** Evaluates 5-field cron expressions (`min hour dom month dow` plus `@hourly`, `@daily`, `@weekly`, `@monthly`) and one-shot ISO timestamps in any IANA timezone, automatically advancing past configured quiet-hour windows (`quietHours: { start: "23:00", end: "07:00" }`).
- **Fenced SQLite WAL store & safe dispatch:** Claims due tasks inside an atomic SQLite transaction with lease tokens (`lease_until_ms`) and deterministic `requestId` values before dispatching prompts into target conversations via `<sender kind="plugin">`, preventing duplicate side-effect replay across restarts.
- **Model override validation:** Validates optional `modelOverride` choices against `SessionModels` (`listOffers`) before persisting a schedule.
- **Code Mode tools (`rcarmo__scheduler`):** Exposes `task__list`, `task__make`, `task__update`, `task__pause`, `task__resume`, `task__run`, `task__remove`, `task__runs`, and `pane__open`.
- **Cross-plugin server registry (`./contract.server`):** Exports `SchedulerJobs` so sibling plugins (such as `rcarmo.dream`) can register recurring background server jobs without runtime package coupling.

## How scheduled dispatch works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Pane["`**Scheduler pane & tools**
rcarmo__scheduler`"]
  Store["`**SQLite WAL store**
Cron · quiet hours · lease`"]
  Runner["`**Server tick**
Model & archive checks`"]
  Worker["`**Session worker**
sender kind=plugin`"]
  Pane --> Store
  Store --> Runner
  Runner --> Worker
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.scheduler
```
