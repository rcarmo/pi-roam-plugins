# Changelog

## [0.2.0] - 2026-12-24

- Added global **Continuation model defaults** in **Your preferences -> Goals** (`GoalsService`, `rcarmo__goals__settings__read`, and `rcarmo__goals__settings__configure`) and per-goal `modelOverride` selection in the **Goals** side-pane (`rcarmo__goals__goal__set`), using Pi Roam's `RowList` + `ModelPicker` (`variant="rows"`, automatically respecting PowerToys's active-model allowlist) and validating offers against `SessionModels` (`listOffers`).
- Applied per-goal `modelOverride` (or Preferences `defaultModel`) when dispatching autonomous Goal continuation turns (`configure(tx, ...)` and `AgentKind.setModel`).

## [0.1.1] - 2026-12-24

- Added `rcarmo__goals__pane__close` so agents can close the **Goals** pane in the current session.

## [0.1.0] - 2026-12-24

- Added `rcarmo.goals` (#3) providing bounded autonomous session goal continuation loops (`SessionGoalDoc` + `SessionGoal`) with token, turn, and duration budgets (`budget_limited`) and a 3-strike consecutive no-progress circuit breaker (`blocked`).
- Composed loosely with `rcarmo.plan` (#24) when active in the session so goal progress and completion read live Plan checklist revisions and completed step counts without duplicating storage.
- Exposed `rcarmo__goals` Code Mode tools (`goal__read`, `goal__set`, `goal__checkpoint`, `goal__pause`, `goal__resume`, `goal__stop`, `pane__open`).
- Added the splittable **Goals** session side-pane (`~side/rcarmo.goals.pane`) with Pause/Resume/Stop operator controls, read-only RBAC ticks, and **Your preferences -> Goals**.
