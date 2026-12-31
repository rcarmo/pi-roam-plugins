# Markdown properties

Use the Editor property rows to edit a local Markdown draft without rewriting the rest of the document. [Editor](../../plugins/editor/editor-view.tsx) and [Flint](../../plugins/flint/flint-view.tsx) share the same controls. Editor also shows read-only properties in Files.

## Add the rows

Spread `propertyLabels` from `messages.ts` into the plugin’s English catalogue. Parse the source with `parseMarkdownFrontmatter` from `frontmatter.ts`. Mount `EditableFrontmatterProperties` from `frontmatter-properties.tsx` above the editor in `liveProperties` from `properties.module.css`. The component imports its row styles. Pass the plugin translator, current edit, errors and callbacks:

```tsx
<EditableFrontmatterProperties
    t={t} parsed={parsed} markdown={parsed?.rawBlock ?? source}
    writable={canEdit} disabled={saving} pending={pending?.input ?? null}
    onBegin={begin} onInput={update} onCancel={cancel}
    onApply={apply} onInvalid={invalid} errors={errors}
/>
```

Keep the pending edit, original source, access and file revision in the viewer. Reject stale submissions. Use `applyFrontmatterEdit` from `frontmatter-edit.ts` to produce the next draft. A null edit cancels without changing the source. Save through the plugin’s own service. Use `propertyPrefix` and `bodyStart` from `property-prefix.ts` to hide the header and keep body edits out of it in CodeMirror. Source mode edits the full document.

Flint supplies optional `registryKinds` and `renderActions` for vault types and reordering. The shared code does not read settings or write files. Complex YAML and TOML display read-only. Edit them in Source.

Run `SELECTED_PLUGINS=editor,flint bun run test:plugins`. The Editor model suite checks literal preservation. Both browser suites check property edits and focus.

The append form shares the wrapping group with the existing list or tag pills, including when the list is empty. The form applies the same edit request as other property controls. Test appending and cancelling in both consumer panes, including keyboard focus return and narrow layouts.
