# Changelog

## [0.2.6] - 2026-12-26

- Select a task or recent run from the current session to preview its scheduling or outcome metadata in **Send to Agent**. Prompts, commands and run output stay out of the preview.
- Deliver agent close requests to background Scheduler tabs without depending on the pane content.
- Leave task drafts open when an agent requests a close. Refuse stale edits without dropping the draft.

## [0.2.5] - 2026-12-25

- Use shared tab matching for the Scheduler close command and close events, without changing when the mounted pane handles them.

## [0.2.4] - 2026-12-25

- Use labelled task and default settings fields, with native validation for script timeouts.

## [0.2.3] - 2026-12-25

- Ask for confirmation before removing a scheduled task. After removal, move keyboard focus to the next task or to the list heading.

## [0.2.2] - 2026-12-24

- Aligned the per-task model picker in the **Scheduler** side-pane on `RowList` + `ModelPicker` (`variant="rows"`, matching **Your preferences -> Scheduler**, **Notify**, **Dream**, and **Goals**), resolved human-readable `Model (Provider)` labels on task badges when session models are loaded, and pre-held root workspace models in **Preferences**.

## [0.2.1] - 2026-12-24

- Run a scheduled script only in its target conversation’s execution environment. Record failures without falling back to a shell on the worker or server host.
- Require an explicit command, including when switching to script mode. Disable existing 0.2.0 scripts until the owner reviews and saves their commands. Restrict script task changes, manual runs and default settings changes to the machine owner in Scheduler.
- Apply model selections through Pi Roam’s persistent conversation settings. Scope agent task management and pane closing to the current session.

## [0.2.0] - 2026-12-24

- Added per-task **Agent prompt** (`executionKind: "agent"`) vs **Shell script** (`executionKind: "script"`) execution modes: shell scripts run directly in the target session's `pi-env` working directory (`cwd` override + bounded `timeoutSec`) and record `exitCode` and `outputSummary` without spending model tokens.
- Added global **Task & model defaults** in **Your preferences -> Scheduler** (`ModelPicker`, default execution mode, editable default agent instructions, default IANA timezone, and default script timeout) plus `rcarmo__scheduler__settings__read` and `rcarmo__scheduler__settings__configure`.
- Added a task-level `modelOverride` (or Preferences `defaultModel`) when dispatching agent prompts. This changes the conversation model beyond the scheduled turn. Added inline task editing in the Scheduler side-pane.
- Added `rcarmo__scheduler__pane__close` and `Close scheduler pane` (`Cmd+K`) to close open Scheduler panes programmatically.

## [0.1.0] - 2026-12-24

- Added cron and one-shot scheduled task execution (`rcarmo.scheduler`, #1) backed by a SQLite WAL store with IANA timezone evaluation, overnight quiet-hour gates, atomic lease/fence claims, and bounded run history.
- Validated optional `modelOverride` against `SessionModels` (`listOffers`) at task creation/update time and dispatched prompts into target sessions using `<sender kind="plugin" plugin="rcarmo.scheduler">`.
- Added the `rcarmo__scheduler` Code Mode tool suite (`task__list`, `task__make`, `task__update`, `task__pause`, `task__resume`, `task__run`, `task__remove`, `task__runs`, `pane__open`) and the `SchedulerJobs` server registry (`./contract.server`).
- Added the splittable **Scheduler** session side-pane (`~side/rcarmo.scheduler.pane`) and **Your preferences -> Scheduler** toggle.
