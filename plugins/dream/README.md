# Dream

Nightly 4-phase memory consolidation (`Orient -> Signal -> Consolidate -> Prune & Index`), derived SQLite FTS5 Markdown chunk indexing, and fail-closed revision-cited note recall (`rcarmo.dream`).

## Features

- **Authoritative Markdown + derived SQLite FTS5 index:** Indexes Markdown files in `notes/` into heading- and paragraph-bounded chunks with exact 1-based `startLine`/`endLine` ranges and SHA-256 `sourceRevision` hashes. SQLite tables are strictly derived and rebuildable at any time.
- **Fail-closed revision verification (`source_stale`):** Both `rcarmo__dream__notes__query` and `rcarmo__dream__notes__get` re-hash the live Markdown file on disk before returning `{ chunkId, sourceRevision, path, startLine, endLine, text }`, failing closed with `source_stale` if the file changed since indexing.
- **4-phase consolidation & nightly AutoDream:** Collects turn activity signals from session workers, skips scheduled runs when no session activity occurred since the previous consolidation, appends daily syntheses to `notes/daily/YYYY-MM-DD.md`, prunes signals older than 30 days, and rebuilds FTS5 coverage. Contributes a nightly `0 3 * * *` job to `rcarmo.scheduler` when loaded while remaining usable standalone.
- **Interactive side-pane (`~side/rcarmo.dream.pane`):** Search indexed Markdown notes live, inspect index coverage and recent consolidation runs, rebuild the index, or trigger consolidation manually.

## How Dream recall & consolidation work

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Worker["`**Session worker**
Turn signals & tools`"]
  Dream["`**4-phase Dream**
Orient · Signal · Consolidate`"]
  Disk["`**Markdown notes/**
Authoritative files`"]
  Fts["`**SQLite FTS5**
SHA-256 + line spans`"]
  Worker --> Dream
  Dream --> Disk
  Disk --> Fts
  Fts --> Worker
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.dream
```
