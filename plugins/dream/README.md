# Dream

Consolidates session turn activity into daily Markdown journals (`notes/daily/YYYY-MM-DD.md`), maintains a strictly-derived SQLite FTS5 chunk index, and verifies SHA-256 revisions on recall (`rcarmo.dream`). Configure Dream synthesis, schedules, and index controls in **Your preferences → Dream**, and open **Dream** from a session's **+** menu to search notes.

[![Dream search for “tile cache” showing file names, line ranges and revisions for three matches above the consolidation history.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/dream-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/dream-pane.png)

## Configure in preferences

Open **Your settings → Your preferences → Dream** (or run **Open dream settings…** from the command palette):

- **Enable dream pane:** Shows or hides **Dream** in session **+** menus and the command palette.
- **Dream synthesis (off by default):** Toggle **Synthesize consolidations with a model**, choose any configured provider and model with Pi Roam's model picker, and edit or reset the consolidation prompt. Scheduled runs with zero new activity skip synthesis so no tokens are wasted. Tokens and API-equivalent costs spent in Dream calls are tracked both in **Dream** preferences and in **Usage** / **Telemetry** (`rcarmo.usage`).
- **Notes storage & schedule:** Toggle **Nightly AutoDream consolidation**, edit the **Notes directory** and **Schedule cron (UTC)**, or click **Rebuild index** / **Consolidate now** manually.

## Search & inspect in the Dream pane

Choose **+ → Dream** in a session (or call `rcarmo__dream__pane__open` and `rcarmo__dream__pane__close` from Code Mode) to open or close the read-only **Dream** recall viewer beside the conversation:

- **Revision-cited FTS5 search:** Query indexed Markdown chunks with exact 1-based `startLine`–`endLine` spans and SHA-256 `sourceRevision` hashes (failing closed with `source_stale` if a file changed on disk since indexing).
- **Compact Markdown / Plaintext toggle:** Preview matched chunks with downsized headings (`h4`–`h6`) or toggle **Plaintext** in the header, visually unified with the **Notify** viewer pane.

## How it works

Each session worker records turn completion excerpts as lightweight activity signals. During 4-phase consolidation (`Orient → Signal → Consolidate → Prune & Index`), the server optionally synthesizes collected signals through `pi.providers` (tracking token spend in `rcarmo.usage`), appends the entry to `notes/daily/YYYY-MM-DD.md`, prunes signals older than 30 days, and rebuilds the FTS5 index.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Prefs["`**Your preferences**
Schedule, model, rebuild`"]
  Worker["`**Session worker**
Turn signals and tools`"]
  subgraph Server["Pi Roam server"]
    Dream["`**4-phase Dream**
Orient · Signal · Consolidate`"]
    LLM["`**Dream synthesis**
Optional model call`"]
    Fts["`**SQLite FTS5**
SHA-256 and line spans`"]
  end
  Disk["`**Markdown notes/**
Authoritative files`"]
  Usage["`**Usage ledger**
Tracked token spend`"]
  Viewer["`**Dream pane**
Markdown recall viewer`"]
  Prefs --> Dream
  Worker --> Dream
  Dream <--> LLM
  LLM --> Usage
  Dream --> Disk
  Disk --> Fts
  Fts --> Viewer
  Fts --> Worker
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.dream
```
