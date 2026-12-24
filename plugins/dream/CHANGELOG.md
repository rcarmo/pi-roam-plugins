# Changelog

## [0.1.0] - 2026-12-24

- Added `rcarmo.dream` (#2) maintaining a strictly-derived SQLite FTS5 chunk index over authoritative Markdown `notes/` files with SHA-256 `sourceRevision` hashes and exact 1-based `startLine`/`endLine` citations.
- Exposed `rcarmo__dream__notes__query` and `rcarmo__dream__notes__get` failing closed (`source_stale`) whenever an underlying Markdown file changes on disk, plus `rcarmo__dream__status`, `rcarmo__dream__index__rebuild`, `rcarmo__dream__run`, and `rcarmo__dream__pane__open`.
- Implemented 4-phase Dream consolidation (`Orient -> Signal -> Consolidate -> Prune & Index`) writing `notes/daily/YYYY-MM-DD.md` journals, skipping automatically when no session turn signals arrived since the last run, and loosely contributing a nightly `0 3 * * *` job to `rcarmo.scheduler`.
- Added the splittable **Dream** session side-pane (`~side/rcarmo.dream.pane`) and **Your preferences -> Dream** toggle.
