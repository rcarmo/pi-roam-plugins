# Changelog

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
