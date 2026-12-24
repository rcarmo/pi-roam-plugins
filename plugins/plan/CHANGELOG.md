# Changelog

## [0.1.0] - 2026-12-23

- Added session-scoped `SessionPlanDoc` (`<= 64 KiB`, retaining state across conversation resets and compactions) normalizing 3-state checklist items (`pending` `[ ]`, `in_progress` `[-]`, `completed` `[x]`) with at most one `in_progress` item (#24).
- Added the `rcarmo__plan` Code Mode tool suite (`plan`, `read`, `patch`, `update`, `edit`, `write`, `reset`) and cross-plugin `contract.server.ts` composition helpers.
- Added the splittable **Plan** side-pane (`~side/rcarmo.plan.pane`) with completion progress meter, custom 3-state SVG status glyphs, 1-click item toggling, Markdown edit mode with optimistic revision conflict protection, **Submit to model**, and **Enable plan pane** preference.
- Added prefix-preserving plan context materialization so unchanged turns emit zero duplicate context entries.
