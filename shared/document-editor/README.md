# Collaborative document editor

Edit a native Markdown document in Editor or Flint. Both use the document's live text session and can display it in a session pane or as the default document view.

Register a separate version 1 `document-view` preference for each provider, using [`documentViewPreference`](preference.ts). Attach its renderer to the plugin's Preferences section with [`documentViewProvider`](registration.web.tsx). Create the registration with `registerDocumentViews`, give its `contribute` callback a dedicated `contribute` object and mount its `Election` inside the plugin’s existing page hold. The elected provider installs one pair of view wrappers; a document host defers switching while the current renderer has an open draft or pending edits. Once visited, each renderer stays mounted in that host so returning to it preserves its view state. Do not register another document kind or view.

[`DocumentThingEditor`](document.web.tsx) checks the native Read and Write ticks. Adapt the existing CodeMirror surface with [`collabExtension` and `attachCollab`](collab.web.ts). Keep the source surface mounted when showing a reading view. Wrap, typeface, Vim and syntax settings remain the consumer's choice. Disk access and file-based tools do not apply.

Properties compare the prefix open in the form with the current one and apply only its change. If the prefix changes or Write is withdrawn, a read-only recovery form keeps the private input visible. The person can copy or cancel it without writing. Anchored comments go to the document's owning session under its Send admission. A session pane may also offer a reviewed selection to its own conversation. Both actions are initiated by the person.

Run `bun run test:shared` for preference and property tests. Run the document browser tests under `plugins/editor/test/` for the integrated native view and pane.
