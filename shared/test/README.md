# Run a plugin’s component tests

Run `SELECTED_PLUGINS=sample bun run test:plugins` at the repository root with Node 26.15.1 or later and Chromium installed. Set `CHROMIUM_BIN` if needed. To run one browser case, use:

```sh
SELECTED_PLUGINS=sample COMPONENT_TEST=counter-view COMPONENT_NAME='Write' bun run test:plugins
```

`COMPONENT_TEST` matches part of a filename. `COMPONENT_NAME` is a Node test name pattern. Either selects browser tests only. Omit both to run every server and browser test in the selected plugins.

## Choose the test boundary

- Use `.test.ts` for Node tests. Keep Node-only setup for browser tests in an adjacent `.node.ts` file. The SDK calls its exported async functions with JSON arguments and returns JSON results.
- Use `.test.tsx` for Chromium. Each `it` gets a new document and at most one `componentPage`. A DOM-only test can use `document` directly. Mount with `page.render`, use `page.user` for gestures and wait for the observed effect. Before asserting absence, wait for a positive signal or `await page.loaded()`.
- For a real plugin server, add `// catalogue-test: server` on its own line. [Sample’s counter](../../plugins/sample/test/counter-view.test.tsx) changes real roles with `page.setRole` and refuses one call with `page.calls.refuse`. Check the plugin’s startup and worker side effects before opting in.
- For personal settings, use `// catalogue-test: preferences` instead. Add a companion slug, e.g. `// catalogue-test: preferences subscriptions`, only when both plugins’ keys are needed. [Staging](../../scripts/lib/stage-test-preferences.ts) registers selected declarations in the case’s real preference store without starting the plugins’ services. These tests cover the UI and storage, not which declarations the production server registers.

[The runner](../../scripts/run-plugin-tests.ts) starts both suites with the SDK’s public `testing/register` entry. Chromium gets a temporary entry outside `plugins/` because the SDK otherwise treats the nested plugin as its own repository, losing shared imports. The entry imports the original test. Set `facets` explicitly for the web code. Only the directives above add staged catalogue roots. The runner removes its temporary files when Node exits.

## Isolate a service or session

[Sample’s session counter](../../plugins/sample/test/session-counter.test.tsx) uses [fixturePage](component.ts) to keep real React, browser input, routing and session workspace data while controlling a Thing, the conversation and the close event. Supply the web `facets`, `builtIns`, any initial `preferences` and only the `serve` contracts the case needs. Use `session` on each worker fixture. The helper closes the page and its fixture hosts after each case, including on failure. `await page.close(context)` is safe for earlier teardown.

Each explicit contract runs on a test-only Chord host connected by a memory link. The page routes its public `hold` and `get` calls by contract and session. The fixture tree supplies test IDs for immediate child sessions and, when there are Thing rows, scoped `Locate` and `ThingsList` reads. `standIn` uses those rows’ ticks for admission. `standInValue` publishes state changes to subscribers. Use `page.behavior.setTicks` to change access while a Thing is open. Verify actual authorisation separately on the real server.

`page.calls.log` and `page.frames` cover the native connection. `page.log.calls` also includes the fixture calls, in outgoing order, with the single argument unwrapped. A request alone does not prove a write. For a race, gate the native frames, read committed state with `await page.readPreference(preference)`, release in `finally` and wait for the new value. Never call `page.loaded()` while withholding an answer. To test a failed hold, call `page.calls.refuseHolds` before mounting.

For a live scheme change, add `// roam-test: server shared/test/scheme.node.ts` and await `page.behavior.setViewport(viewport, "dark")`. [This opt-in setup](scheme.node.ts) captures the case’s `Browser` at its first `open`, restores that method and calls `Browser.colorScheme` on the same document. Check focus and state on the original control. For the initial scheme alone, use `colorScheme` in page options.

Use [`checkPaneChrome`](pane-chrome.ts) to check action order, clipping and focus in the same toolbar at 390 px and desktop widths in both schemes. Pass controls in expected order. If a suite already has a server setup, call `server` from `test-browser.ts` in that setup; the runner uses only one `// roam-test: server` directive.
