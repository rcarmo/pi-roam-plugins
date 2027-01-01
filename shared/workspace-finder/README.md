# Shared workspace file finder

Editor, Flint, Kanban, Mindmap and Viewer use this source for workspace file search. Daisy uses it to complete a scan folder. Pi Roam bundles it from the Git catalog into each plugin's facets. A consumer does not need another plugin enabled or installed. A detached plugin directory does not include these files; install the catalog root or keep its `plugins/` and `shared/` layout when staging one plugin for tests.

The picker uses Elanor `Search`, `Stack` and `Button`. Keep the editable combobox and its listbox together. Unlike a fixed-choice dropdown, the picker accepts paths outside the results, completes folders with `Tab` and keeps focus in the field while you move through matches. Supply translated `placeholder`, `openLabel`, `folderLabel` and `noMatchesLabel` strings.

A [previously handled Escape](../draft-keys/README.md) leaves the results open and does not call `onEscape`. A fresh Escape closes the results before the parent can cancel a draft.

To add the finder to another plugin in this catalog:

1. Add `method(FindFilesInputSchema, FindFilesResultSchema)` from `schema.ts` to the plugin's own service contract.
2. In the server facet, resolve the explicit or current machine and its workspace folder. Check the caller's live `placeReachNow`, then pass the authorised machine host, reach, query, and context to a `WorkspaceSearchPool` from `file-search.ts`. Return its results with the resolved machine. The pool checks `reachablePath` before searching a folder. A Read-only result cannot name a symlink outside that folder.
3. Render `WorkspacePathFinder` from `path-typeahead.tsx` in the web facet. Pass the plugin's `findFiles` method, the workspace, machine, folder, controlled input value, and translated labels. Pass a conversation's folder only when it belongs to the target machine. `onOpenFile` receives the selected file and its machine. Keep open handlers and access checks in the consumer.
4. If the pane opens directories itself, omit `resolvePath`. Viewer receives typed paths unchanged. To browse a typed directory in the picker, pass `resolvePath(path, context)` as Editor does. Check access and return `{ kind, path, machine }` for a file or directory. Report failures in the pane and return `undefined`. Use the supplied context so a new query cancels the previous lookup.

## Choose a machine before finding files

Use `resolveWorkspaceMachine` from [`machine-target.ts`](machine-target.ts) on the server or session worker. It reads the caller's native `Machines` list in the exact workspace. It matches an ID first, then an exact name, then a unique case-insensitive name. When no machine was supplied, it selects the first available entry. An ambiguous name needs an ID. The file service still checks live access before any file operation.

Use `WorkspaceMachinePicker` from [`machine-picker.web.tsx`](machine-picker.web.tsx) to offer the same admitted choices beside a file finder. The choice changes the search target and never moves an open buffer. Pass the conversation's folder only for the conversation's own machine. Agent requests for another machine need an absolute or `~/` path.

For a folder-only action, pass `pickDirectory` and use `onChange` for the draft. Enter or clicking a match selects its exact path; Tab completes the folder and opens the next directory. `onOpenFile` receives the typed path when the person explicitly submits. On the server, `completeFolderPath` bounds a lookup to one directory and returns only folders. Use the consumer’s live machine admission and pass `allowDirectory` if the consumer excludes protected folders. No recursive search index is needed.

Keep file paths and highlighted matches in `--semantic-typography-code-secondary`, with the UI font for **Open** and the folder label.

Do not import server search code into a web facet. No additional npm package or runtime plugin is required.

For viewers embedded in Files, use `filePaneTarget(element, path)` from `file-pane-target.web.ts`. It matches the enclosing Coding view and the requested and resolved paths before returning a workspace and machine. Editor and Flint fall back to the host’s read-only text when there is no match. Never use the page URL to identify a background viewer. Test with `SELECTED_PLUGINS=editor,flint bun run test:plugins`.
