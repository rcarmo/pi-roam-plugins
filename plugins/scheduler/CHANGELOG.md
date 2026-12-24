# Changelog

## [0.1.0] - 2026-12-24

- Added cron and one-shot scheduled task execution (`rcarmo.scheduler`, #1) backed by a SQLite WAL store with IANA timezone evaluation, overnight quiet-hour gates, atomic lease/fence claims, and bounded run history.
- Validated optional `modelOverride` against `SessionModels` (`listOffers`) at task creation/update time and dispatched prompts into target sessions using `<sender kind="plugin" plugin="rcarmo.scheduler">`.
- Added the `rcarmo__scheduler` Code Mode tool suite (`task__list`, `task__make`, `task__update`, `task__pause`, `task__resume`, `task__run`, `task__remove`, `task__runs`, `pane__open`) and the `SchedulerJobs` server registry (`./contract.server`).
- Added the splittable **Scheduler** session side-pane (`~side/rcarmo.scheduler.pane`) and **Your preferences -> Scheduler** toggle.
