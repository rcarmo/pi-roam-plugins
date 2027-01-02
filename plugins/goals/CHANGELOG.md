# Changelog

## [0.2.11] - 2027-01-01

- A finished checklist cannot complete the goal until Goals has seen an unfinished or empty Plan for that goal. Re-saving an old completed checklist does not count as progress.
- Count turns and send follow-ups only in the session’s selected main conversation, including after a main switch. Other conversations still contribute tokens and can stop an idle goal when they reach its budget.

## [0.2.10] - 2027-01-01

- Ship a portable skill for choosing and safely combining Goals, Plan and Scheduler.

## [0.2.9] - 2026-12-30

- Pause only active goals. A checkpoint cannot restart a finished or blocked goal. Resume starts the clock if it has never run and keeps the original start time otherwise.

## [0.2.8] - 2026-12-26

- Add an agent guide for `rcarmo.goals:agent-guide` in Pi Roam’s built-in Docs.

## [0.2.7] - 2026-12-26

- Agent tools can tighten budgets but cannot clear them, reset usage, or reactivate terminal goals. Editing a goal in the pane preserves limits omitted from the request; an explicit blank can clear a limit.
- The breaker clears strikes only when the number of completed Plan steps reaches a new high. Checkpoints and checklist edits no longer clear strikes on their own.
- Charge the run even when the agent renames, pauses or finishes its goal before the run ends.

## [0.2.6] - 2026-12-26

- Activating or resuming a goal in an idle conversation now starts the first turn immediately; no manual message is needed. A busy conversation still hands over at its turn boundary, without queueing a duplicate continuation.
- Count length and error endings, pause on an operator abort even after an answer, and stop on a failure before the model request instead of retrying an uncounted run. A failed run clears no-progress strikes only when Plan steps were completed rather than when the checklist was edited or a checkpoint was recorded.
- Runs are charged to the goal that was active when they started, so replacing a goal mid-run no longer bills the old run to the new goal. Budgets are rechecked when a continuation is admitted and when it starts.
- Linked Plan progress is derived from the checklist itself, so completed counts, percentages, and goal auto-completion work; a timed-out Plan read is treated as unknown rather than zero progress.
- The live goal view no longer loses a mutation that lands during a refresh, and a delayed refresh cannot overwrite a newer goal revision.

## [0.2.4] - 2026-12-26

- Show progress while loading the Goals pane or its settings.

## [0.2.3] - 2026-12-26

- Use **Send to Agent** to preview and send the live goal’s objective, status and turn count to the pane’s conversation. Drafts, acceptance rubrics and checkpoints stay out of the preview.
- Keep open goal drafts when an agent requests a pane close. A stale submission leaves the draft visible without replacing the newer goal.

## [0.2.2] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.2.1] - 2026-12-25

- Use labelled objective, rubric, and budget fields. Budget inputs retain native number validation.

## [0.2.0] - 2026-12-24

- The owner can set a default continuation model in **Your preferences → Goals**. Set a per-goal override in the **Goals** pane or through `rcarmo__goals__goal__set`. Both pickers respect the PowerToys allowlist when enabled.
- Goals checks model access before queuing each continuation and skips the dispatch if the goal changed during the check. A model change persists for later chat and updates the session default when applied to the main conversation.

## [0.1.1] - 2026-12-24

- Added `rcarmo__goals__pane__close` so agents can close the **Goals** pane in the current session.

## [0.1.0] - 2026-12-24

- Added `rcarmo.goals` (#3) providing bounded autonomous session goal continuation loops (`SessionGoalDoc` + `SessionGoal`) with token, turn, and duration budgets (`budget_limited`) and a 3-strike consecutive no-progress circuit breaker (`blocked`).
- Composed loosely with `rcarmo.plan` (#24) when active in the session so goal progress and completion read live Plan checklist revisions and completed step counts without duplicating storage.
- Exposed `rcarmo__goals` Code Mode tools (`goal__read`, `goal__set`, `goal__checkpoint`, `goal__pause`, `goal__resume`, `goal__stop`, `pane__open`).
- Added the splittable **Goals** session side-pane (`~side/rcarmo.goals.pane`) with Pause/Resume/Stop operator controls, read-only RBAC ticks, and **Your preferences -> Goals**.
