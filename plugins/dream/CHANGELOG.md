# Changelog

## [0.2.7] - 2026-12-26

- Choose one search result and use **Send to Agent** to review its excerpt and revision citation before sending it to the pane’s conversation.

## [0.2.6] - 2026-12-25

- Use Select All in the Dream pane to copy search results with citations, or the run history when there are no results. Loading and search failures no longer look like empty results.

## [0.2.5] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.2.4] - 2026-12-25

- Use labelled settings fields. Clear the notes query with the clear button or Escape; searches still require Search or Enter.

## [0.2.3] - 2026-12-25

- Switch search result formats with the standard keyboard-operable Markdown and Plaintext selector.

## [0.2.2] - 2026-12-25

- Share compact Markdown rendering with Notify. Search excerpts retain compact headings, image links, and copy support.

## [0.2.1] - 2026-12-24

- Added `rcarmo__dream__pane__close` so agents can close the **Dream** pane in the current session.

## [0.2.0] - 2026-12-24

- Moved all Dream configuration and management controls (**Nightly AutoDream consolidation**, **Notes directory**, **Schedule cron**, **Rebuild index**, and **Consolidate now**) exclusively into **Your preferences → Dream**, leaving the session **Dream** side-pane (`~side/rcarmo.dream.pane`) as a clean search and consolidation viewer.
- Added **Dream synthesis** (`rcarmo.dream.synthesizer`, defaulting to **off**) in **Your preferences → Dream** with Pi Roam's native provider/model picker (`ModelPicker`), an editable consolidation prompt (`DEFAULT_DREAM_PROMPT` + **Reset default prompt**), and cumulative token/cost tracking reported into `rcarmo.usage` (`SessionUsageFeed`).
- Unified result rendering and header UX with `rcarmo.notify`: search hits render as compact Markdown with downsized headings (`h4`–`h6`) and a small **Markdown** / **Plaintext** toggle (`rcarmo.dream.log-format`).

## [0.1.0] - 2026-12-24

- Added `rcarmo.dream` (#2) maintaining a strictly-derived SQLite FTS5 chunk index over authoritative Markdown `notes/` files with SHA-256 `sourceRevision` hashes and exact 1-based `startLine`/`endLine` citations.
- Exposed `rcarmo__dream__notes__query` and `rcarmo__dream__notes__get` failing closed (`source_stale`) whenever an underlying Markdown file changes on disk, plus `rcarmo__dream__status`, `rcarmo__dream__index__rebuild`, `rcarmo__dream__run`, and `rcarmo__dream__pane__open`.
- Implemented 4-phase Dream consolidation (`Orient -> Signal -> Consolidate -> Prune & Index`) writing `notes/daily/YYYY-MM-DD.md` journals, skipping automatically when no session turn signals arrived since the last run, and loosely contributing a nightly `0 3 * * *` job to `rcarmo.scheduler`.
- Added the splittable **Dream** session side-pane (`~side/rcarmo.dream.pane`) and **Your preferences -> Dream** toggle.
