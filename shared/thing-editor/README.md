# Thing editor targets

Use one side pane for existing file routes and workspace Things. The Thing picker lists admitted targets and separates opening an existing Thing from creating one.

Wrap the existing file route with [`withThingRoute`](route.web.ts). Pass the kind's ID schema. Keep the existing file parser and formatter. A Thing is a single `thing~` segment and takes precedence over file parsing. Use [`thingSpotKey`](target.ts) to keep file and Thing tab identities separate.

Render [`ThingEditorPicker`](picker.web.tsx) with a kind, workspace, initial input and translated labels. The caller supplies the same guard it uses before replacing a file tab. The picker offers **New** only where native Make is available. The caller decides which workspace to open the result through. Opening the picker cannot create or modify a Thing.

On the worker, use [`editorTarget`](target.worker.ts) before any dispatch. Call `admitThingTarget` with the kind and required tick before `showThingTarget`. Opening a pane does not grant Read to other viewers. Close matches a decoded Thing ID or an exact file path and must still respect the caller's draft protection.

```ts
const route = withThingRoute<typeof NoteKind, FileSpot | undefined>(fileRoute, NoteId);
```

For file targets, see the [admitted machine resolver](../workspace-finder/README.md) for aliases and relative paths.
Run `bun run test:shared` to check route compatibility, target validation and key separation.

Mindmap and Kanban use [`revision.server.ts`](revision.server.ts) to check UTF-8 limits and issue a new revision for each committed generation. Compare the expected revision inside `thingValue.update`; no file access is needed. [`mention.worker.ts`](mention.worker.ts) bounds saved source excerpts by bytes and lines. [`send.web.tsx`](send.web.tsx) chooses a recipient unless the caller verifies a local session; the editor supplies a separate source and revision check.
