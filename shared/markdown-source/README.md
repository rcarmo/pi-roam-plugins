# Markdown source

Use `CodeMirrorSource` for a local draft that needs a caret, undo history and save shortcuts. Add `markdownSource()` to highlight raw Markdown without hiding the markup. For read-only excerpts, use [Compact Markdown](../compact-markdown/README.md).

```tsx
import { CodeMirrorSource } from "../../shared/markdown-source/code-mirror-source.tsx";
import { markdownSource } from "../../shared/markdown-source/markdown-source.ts";

<CodeMirrorSource
    className={styles.source}
    extensions={markdownSource}
    initialValue={draft}
    label={t("source")}
    onChange={setDraft}
    onSave={save}
    writable={canEdit}
/>
```

Give the host `position: relative` and a height or flex allocation. The editor fills it inside a shadow root. `initialValue` seeds one buffer. Change the React key only to replace that buffer and its history. Updates to `label`, `writable`, `lineWrap` and the callbacks preserve the selection. `Ctrl+S` or `Cmd+S` passes the current text to `onSave`. The caller must still check access and revisions.

The component calls `extensions` and `onMount` once per mount. Use CodeMirror compartments for settings that change while editing. `onMount` receives the view and can return a cleanup function. [Plan](../../plugins/plan/plan-source.tsx) adds three task states and opts into `saveOnModEnter`. [Editor](../../plugins/editor/cm-surface.tsx) adds frontmatter, Live Preview, Vim and Shiki. Neither plugin needs the other enabled.

Declare `@codemirror/commands`, `@codemirror/state` and `@codemirror/view` in each consumer. Markdown also needs `@codemirror/lang-markdown`, `@codemirror/language` and `@lezer/highlight`. Use the ranges in Plan. Chord also checks bare imports against the manifest nearest `shared/`, so the catalogue root declares the shared runtime dependencies. Its View pin matches the SDK. The editor and highlighter must resolve the same copy of `@codemirror/view` or highlighting silently disappears. `bun run check` checks resolution and compatibility with the SDK pin. Stage one plugin with `stagePlugin` to preserve the `plugins/` and `shared/` layout.

Run `SELECTED_PLUGINS=plan,editor bun run test:plugins`. Both page suites use [assertSourceStyle](test/source-style.ts) to check styles on actual tokens. When changing dependencies, also test a fresh npm workspace install: check that each web bundle contains one CodeMirror View and that toggling the colour scheme keeps the draft and caret.
