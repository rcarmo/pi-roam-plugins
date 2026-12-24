# Shared workspace file finder

Editor and Viewer use this source for workspace file search. Pi Roam bundles it from the Git catalog into each plugin's facets. Neither plugin needs the other enabled or installed. A detached plugin directory does not include these files; install the catalog root or keep its `plugins/` and `shared/` layout when staging one plugin for tests.

To add the finder to another plugin in this catalog:

1. Add `method(FindFilesInputSchema, FindFilesResultSchema)` from `schema.ts` to the plugin's own service contract.
2. In the server facet, resolve the explicit or current machine and its workspace folder. Check the caller's live `placeReachNow`, then pass the authorised machine host, reach, query, and context to a `WorkspaceSearchPool` from `file-search.ts`. Return its results with the resolved machine. The pool checks `reachablePath` before searching a folder. A Read-only result cannot name a symlink outside that folder.
3. Render `WorkspacePathFinder` from `path-typeahead.tsx` in the web facet. Pass the plugin's `findFiles` method, the workspace, machine, folder, controlled input value, and translated labels. Pass a conversation's folder only when it belongs to the target machine. `onOpenFile` receives either the selected absolute path and search result machine or the direct typed path and current machine. Use the plugin's normal open handler and apply its own access checks.

Do not import server search code into a web facet. No additional npm package or runtime plugin is required.
