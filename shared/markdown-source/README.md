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

The component calls `extensions` and `onMount` once per mount. Use CodeMirror compartments for settings that change while editing. `onMount` receives the view and can return a cleanup function. [Plan](../../plugins/plan/plan-source.tsx) adds three task states and opts into `saveOnModEnter`. [Editor](../../plugins/editor/cm-surface.tsx) adds frontmatter, Live Preview, Vim and Shiki. [Flint](../../plugins/flint/cm-surface.tsx) uses the same buffer and adds Obsidian commands and embeds. For large notes it omits `onChange` and installs its own update listener to mark the draft dirty immediately and read the full text after a pause. Each plugin works independently.

Declare `@codemirror/commands`, `@codemirror/state` and `@codemirror/view` in each consumer. Markdown also needs `@codemirror/lang-markdown`, `@codemirror/language` and `@lezer/highlight`. Use the ranges in Plan. Chord also checks bare imports against the manifest nearest `shared/`, so the catalogue root declares the shared runtime dependencies. Its View pin matches the SDK. The editor and highlighter must resolve the same copy of `@codemirror/view` or highlighting silently disappears. `bun run check` checks resolution and compatibility with the SDK pin. Stage one plugin with `stagePlugin` to preserve the `plugins/` and `shared/` layout.

Run `SELECTED_PLUGINS=plan,editor bun run test:plugins`. Both page suites check styles on actual tokens. The Editor suite uses [assertSourceStyle](test/source-style.ts); the Plan suite has its own local helper of the same name. When changing dependencies, also test a fresh npm workspace install: check that each web bundle contains one CodeMirror View and that toggling the colour scheme keeps the draft and caret.

Editor and Flint also use `editor-tools.tsx` for Wrap, Vim and Find, `shiki-decorations.ts` for frontmatter highlighting and the shadow-root theme, and `share-context.ts` to bound explicit selections. Pass the viewer’s translator and toggle handlers to `EditorTools`. The viewer chooses whether to offer a selection and checks Send access. Run `SELECTED_PLUGINS=editor,flint bun run test:plugins` to test both.

## Edit Live preview tables

Add `editableTables({ t, allowLink, linkEvent, serialization })` from `table-editor.ts` to the Live preview compartment. Spread `tableLabels` from `table-messages.ts` into the consumer’s messages. Supply the consumer’s link classifier and event name, and keep routing links in that consumer. Editor uses `"normalized"` serialization. Flint uses `"preserve"` to keep existing row formatting on cell edits. `focusTableAt(view, from)` focuses the first cell at a specific source position after a consumer inserts a block.

The extension uses the Markdown syntax tree. Top-level tables can have up to three leading spaces. Nested and fenced examples and grids over 4,096 cells stay in source. Read-only Live preview uses the same table without edit controls. The Editor and Flint pane tests cover parsing, edits, undo and save in both consumers.
