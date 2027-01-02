# pi-roam-plugins — Agent & Contributor Guide

For plugin READMEs, changelogs and Mermaid diagrams, follow [the plugin docs skill](.pi/skills/plugin-docs/SKILL.md).

## Plugin agent guides

Every shipped plugin must include and maintain `plugins/<slug>/docs/agent-guide.md`, including plugins with no agent tools. Start with a `# Title` and a short paragraph for the Docs listing. Describe safe workflows and identify steps that only a person can take in the UI. Update the guide whenever tool names, inputs, permissions, side effects or UI-only boundaries change.

Pi Roam's built-in Docs lists the topic with `pi__docs__tools__list({ prefix: "rcarmo.<slug>" })` and reads it with `pi__docs__tools__read({ doc: "rcarmo.<slug>:agent-guide" })`. Agents read it on demand, even when the discovered plugin is off. The file ships with the plugin and needs no manifest field or skill installation. Pi Roam does not load it automatically into the agent's prompt. `.pi/skills/plugin-docs/SKILL.md` is a contributor skill for this repository.

## Architecture Rules (Enforced by Pi Roam & CI)

1. **Multi-plugin workspace:** Root `package.json` declares `"workspaces": ["plugins/*"]` and `"chord": { "plugins": ["plugins/*"] }`.
2. **Ship raw TypeScript source:** Never commit pre-bundled `dist/` folders inside `plugins/<slug>`. Pi Roam compiles `server.ts`, `worker.ts`, and `web.tsx` on the server via Chord + `esbuild`.
3. **Dormant by default (`"default": "off"`):** Every `plugins/<slug>/plugin.json` must declare `"default": "off"` so installing `git:github.com/rcarmo/pi-roam-plugins` adds the catalog without auto-enabling every plugin at once.
4. **Naming & Identifier Namespacing (`rcarmo.<slug>`):**
   - Folder slug `plugins/<slug>` must be a **single lowercase alphanumeric word without hyphens** (`^[a-z][a-z0-9]*$`) so Code Mode tool identifiers (`rcarmo__<slug>__<kind>__<verb>`) never trigger `dashedNameWarning` (`-` turning into `_`).
   - `plugin.json` `name` must equal `"rcarmo.<slug>"` (`pi.*`, `earendil.*`, and `mcp.*` are reserved by Pi Roam and refused; two segments keep every declared kind at `rcarmo.<slug>.<kind>`, matching Earendil's `acme.hello` convention).
   - `plugin.ts` must contain the exact declaration `export const <camel>Plugin = plugin("rcarmo.<slug>");` with no other `plugin(...)` calls and no regex/division `/` tokens.
   - Follow Pi Roam's **sentence case** rule (`docs/names.md`) for non-proper-noun `title` and `messages.ts` labels (`"Sample counter"`, `"Session settings"`, while keeping proper nouns like `"Proxmox"` or `"Telegram"` capitalized).
5. **Manifest & Pure-CommonMark README parity:**
   - `plugin.json` `version` **must equal** `package.json` `version`.
   - Include `pi-roam-plugin` in each plugin’s `package.json` `keywords` for npm discovery. Catalogue search uses `roam.tags` for tag matching.
   - `README.md` must begin with `# <title>` matching `plugin.json`'s exact `title` (verified by `pi-roam plugin check`).
   - **Never put raw HTML (`<picture>`, `<img>`, `<p>`, `<details>`) or relative image links inside `plugins/<slug>/README.md`, `CHANGELOG.md`, or `docs/*.md`:** Pi Roam's **Settings → Plugins** page renders plugin Markdown with raw HTML disabled (raw tags display verbatim as text) and already renders the header icon/title above `README.md`. (`sync-catalog.ts` enforces pure CommonMark; `<picture>` blocks belong only in the repository root `README.md` for GitHub.com.)
   - `CHANGELOG.md` must add a `## [<version>]` section for each release (Pi Roam renders newer entries under *What's new* on the Plugins page).
6. **Host packages ban (`HOST_PACKAGES`):**
   - Never list `@earendil-works/pi-roam`, `react`, `react-dom`, `@base-ui/react`, `@earendil-works/elanor-*`, `@earendil-works/chord`, `@earendil-works/pi-durable`, or `@earendil-works/pi-ai` in `dependencies` or `optionalDependencies`.
   - Declare `"peerDependencies": { "@earendil-works/pi-roam": "^1.10.0" }` in each plugin's `package.json`.
   - Use the SDK in the root `devDependencies` (`^1.12.0`, resolved by `bun.lock`) for catalogue checks and tests. Keep plugin development ranges compatible with that resolution and preserve the runtime peer floor when updating the SDK.
   - Never include `.npmrc` files or symlinks inside `plugins/<slug>` (Pi Roam's staging walker hard-refuses both).
   - `package.json` `exports` may expose only `./contract` (and `./contract.server`, `./contract.worker`, `./contract.web` when needed), never internal `own*.ts` modules.
7. **Visual Identity & Dual-Scheme Icons (`DESIGN.md` — *Pi Mosaic & Wire*):**
   - Everything (icons, OpenGraph cards, contact sheets, and catalog CSS) must be **light/dark aware via system defaults** (`color-scheme: light dark`, Light `:root` baseline + `@media (prefers-color-scheme: dark)`).
   - Pre-authored `64×64` **Pi Mosaic & Wire** SVG assets live in `assets/icons/<slug>.svg` (adaptive), `assets/icons/light/<slug>.svg` (static `#F7F7F5` tile + `#1D2330` dark lines), and `assets/icons/dark/<slug>.svg` (static `#16181F` tile + `#B8C4D6` light lines), generated by `scripts/generate-icons.ts`.
   - Every implemented plugin `plugins/<slug>` **must** ship:
     1. `plugins/<slug>/icon.svg` matching `assets/icons/<slug>.svg` (validated by `scripts/check-icons.ts`).
     2. `plugins/<slug>/icon.tsx` exporting theme-adaptive `<Pascal>Icon` (`size = 20` default matching Elanor's `ElanorIcon` contract) wired into `web.tsx` (`thingPage` / `appView` `icon` prop) when the plugin has a `web` facet.
     3. A specific, semantically distinct Material token from Pi Roam's 87-icon `PLUGIN_ICONS` set in `plugin.json` `"icon"`—**never `"shapes"`**, which is Pi Roam's generic Plugins-page header and `null`-icon fallback (see [`DESIGN.md`](DESIGN.md)).
8. **Maintainer Attribution & Automated Issue Triage (`triage-issues.yml`):**
   - Declare `"roam": { "owner": "<github-login>", "contributors": [...], "tags": [...] }` in `plugins/<slug>/package.json` (`sync-catalog.ts` also preserves hand-managed `owner`/`contributors` in `catalog.json`).
   - `.github/workflows/triage-issues.yml` (`scripts/lib/triage-issue.mjs`) fuzzy-matches newly opened issues, applies `plugin:<slug>`, and pings `@owner` (skipping self-pings when `owner === issueAuthor`).

## Reusable components

Before changing a plugin’s UI, check the [component index](shared/README.md), the public API and similar controls in other plugins. Follow the [plugin theme rules](DESIGN.md#plugin-controls-and-themes). Choose by behaviour in this order:

1. Use [Pi Roam and Elanor controls](shared/README.md#host-controls) directly. Use Pi Roam’s wrappers for menus and popovers. Do not wrap a host control just to rename it.
2. Check [shared source](shared/README.md#shared-source) for behaviour the host lacks. When two plugins need the same behaviour, extract the smallest common part with its styles and migrate both consumers together. Matching CSS alone does not justify an abstraction.
3. Keep specialised behaviour local. Consolidate repetition within one plugin first. If you need a custom control, explain in the PR which requirement the existing controls cannot meet.

When implementing or reviewing a change:

- Use Pi Roam’s built-in `WorkingMark` from `@earendil-works/pi-roam/v1/web/transcript` for indeterminate loading. It is the same comet used in chat and the session sidebar. Declare `pi.transcript` in `requires`. For a labelled pane or data wait, use [Loading status](shared/loading-status/README.md), which renders `WorkingMark`. Keep Elanor’s native `pending` state on action buttons. Do not draw another spinner or copy the mark’s assets.
- Keep source shared by catalogue plugins under `shared/`. Use `WorkspacePathFinder` for searchable workspace path inputs; see the [adoption guide](shared/workspace-finder/README.md). Editor and Viewer keep their own open handlers and do not depend on each other.
- Keep shared code separate by facet. The consuming plugin still owns its permissions, navigation, and actions. Do not import a sibling plugin's private modules to reuse a component.
- When adding a shared component, update the index with its entry point, consumers, and an adoption guide. Test it through each consuming plugin independently. When staging one plugin, preserve the catalogue’s `plugins/` and `shared/` layout.
- Check translated accessible names, especially for icon and symbol buttons. Test keyboard navigation, focus return, pending and refused actions, and read-only states. Check narrow and wide layouts in both light and dark modes. Test what the person can do without relying on the host control’s internal DOM. Remove obsolete markup and styles.

## Session panes and collaboration

Read [the capability matrix](PANE-CAPABILITIES.md) before adding or changing a surface. Update its row, the plugin README and the relevant tests together. Record exceptions explicitly. Verify the published tool name, parameters and result against the worker or host contract, not just the button label.

- Choose a session side part, a Thing or personal settings deliberately. Use host `Shows` for a side part and `pi__things__workspace__open` for a Thing. Opening a pane must not create a shell or mutate its contents. Do not invent pane tools for settings or sidebar decorations.
- Treat a close event as a request. Return `requested: true` for new fire-and-forget tools. Use [pane close matching](shared/pane-close/README.md) in the receiving area. Match exact IDs and decoded routes, cover background tabs where the host permits, and leave dirty or saving drafts alone. Closing a tab must not delete its Thing, kill a process or discard another person's edits.
- Separate shared state, private drafts and conversation messages. Use the host’s live state or an existing revision check. Test a stale edit from a second viewer. A local form is not live co-editing. Preserve typed submissions that check revisions and admission.
- Use [Send to Agent](shared/send-to-agent/README.md) for a reviewed text snapshot. Check source access and send permission independently. Never infer the recipient from an inspected record or active tab. Chat can reach the agent in the next digest. Do not include hidden fields, credentials, whole buffers or automatic logs.
- Test what crosses the boundary: denied access, wrong session, cancelled preview, selection lost on focus, late responses, repeat submissions and exact omitted fields. Use stand-ins, not live conversations. In a polling assertion, compare a boolean or text instead of asking Node to print a whole DOM node on each unsuccessful attempt. Check focus return, keyboard operation and a live theme change at both widths.

### Share a behaviour across plugins

Start with two actual consumers and write down which decisions differ. Extract only the common behaviour. Keep labels and pure selectors independent of the web facet. Keep domain permissions, data selection, actions and navigation in the plugin. A handler that needs the caller's authority belongs at the existing service boundary.

Add a short `shared/<component>/README.md` with a task-led introduction, entry points, adoption example, limitations and a test. Link it from the [index](shared/README.md); the catalogue builds its Components page from these guides. Use [`stagePlugin`](scripts/lib/stage-plugin.ts) for isolated fixtures. When resolving shared imports, stage the catalogue layout and pass its root to the test server, not just `plugins/<slug>`. A test that copies only the plugin directory can break even on the server if `messages.ts` imports shared labels. Run each consumer independently, then the full checks for shared changes.

## Preserve the model prompt prefix

- Keep tool declarations and system instructions stable. Some providers fold every system section into the leading prompt. Put changing data in a new conversation entry, not in those instructions. Never add a clock or revision just to refresh a prompt.
- A Durable `beforeRequest` replacement affects one attempt only. If the next turn needs the same suffix, persist it in the target conversation and mirror the committed messages in the current request. Compare the latest visible contribution, not any matching text or a fixed number of raw entries.
- Capture `messages` in a `testHarness` faux response. Compare the serialised prefix across turns and against the active history before the answer. Exercise unchanged content, A → B → A, a tool round and a new baseline after reset or compaction. Entry counts alone miss request-only changes. See `plugins/plan/test/server.test.ts`.

## Profiling plugin stalls

1. Keep captures local, outside the checkout. Profiles can contain private URLs, page text and source maps. For Zen or Firefox `.jslb.gz` files, gunzip the bytes and decode them with `json-slabs` in a scratch directory. Share only anonymised measurements.
2. Find the affected tab’s content `GeckoMain` thread by its page or Chord scripts. Line up input delays and long tasks with JavaScript, rendering, garbage collection, cycle collection and DevTools activity. Count overlapping intervals only once. Map plugin frames with the source map for the **recorded bundle hash**, not a fresh build. A collection pause alone cannot identify what retained the objects.
3. Reproduce one suspected cause at a time with synthetic data. Compare the same interaction with the feature off, on and patched. Repeat pane switches while the page stays mounted. Check detached nodes and listeners after collection in a real browser. For periodic stalls, count document scans, React commits and requests per poll or streamed update.
4. Add a regression test that fails before the fix. Check that unrelated changes do no work, relevant changes still update the UI, and teardown releases resources. Prefer counts over timing thresholds. Report comparable before/after results and distinguish fixture results from a new capture of the original session.

## Shipped tools and scripts

Write new shipped tools and scripts in TypeScript or WebAssembly (Wasm). Use Pi Roam’s shipped Node runtime for TypeScript; do not introduce a separate language runtime for portability. Existing scripts need not be ported unless the task calls for it.

## Development & Validation Commands

```sh
bun install --ignore-scripts
bun run sync:icons       # regenerate assets/icons/*.svg, manifest.json & contact-sheet.svg
bun run sync:catalog     # regenerate catalog.json after adding or bumping a plugin
bun run sync:vendor      # record inspected changes to tracked third-party vendor files
bun run format           # format plugins and shared source with Biome
bun run check            # check:icons + check:catalog + pi-roam plugin check + tsc + biome
bun run test             # icon, catalog & router tests + Node v1/testing server & page suites
bun run build:site       # generate static GitHub Pages catalog into ./docs
```

`bun run check:repo` checks repository scripts, root tests, shared code, source imports and hook dependency order, and the tracked vendor inventory. `bun scripts/check-plugins.ts --plugin` checks one selected plugin in CI. Recursive TypeScript includes cover nested sources and tests in both modes. The root dev dependencies pin Bun and jsdom declarations; plugin runtime dependencies are unchanged. If Lezer cannot parse a possible type import, the check uses the pinned local Biome AST over private temporary copies. It rejects parse errors and incomplete results. The source-quality check does not load the TypeScript compiler API.

To measure the import and hook checks alone, run `time bun scripts/check-source-quality.ts` in fresh processes with the pinned Bun and no other checks running. The #511 checker took 0.95–1.26 seconds in five cold runs on a Linux arm64 host with a four-CPU quota (874 production modules, 142 hook candidates, no Biome recoveries on the catalogue). Synthetic fixtures exercise recovery. These measurements are not a CI assertion.

Match bundled third-party payloads against `vendor-inventory.json`. Only tracked third-party files under `plugins/*/vendor/` are included. After inspecting changed assets and their notices, stage new vendor files before running `bun run sync:vendor`. An inventory match verifies bytes, not upstream authenticity.

Use `ast-grep scan` and `ast-grep test --skip-snapshot-tests` from the repository root for the local structural rules. In a workspace with `rcarmo.astgrep` enabled and machine Work, pass the contents of the relevant `rules/ast-grep/*.yml` file as `rule` to `rcarmo__astgrep__code__scan`. The tool previews fixes and does not apply them on scan. CI uses Biome and the Bun source tests without requiring an ast-grep binary.

## Git Workflow

> [!IMPORTANT]
> Unless Rui explicitly tells you otherwise, do all repository changes on a feature branch in a dedicated linked worktree. Leave the primary checkout alone. Push the branch and open a pull request for merge; never push changes directly to `main`.
>
> After the PR lands, verify its changes are on the target branch. Remove the clean, idle local worktree with `git worktree remove` (no `--force`). See [Workspace close-out](#workspace-close-out) for what to keep.

- Always run `bun run sync:catalog`, `bun run check`, and `bun test` locally before pushing.

## Workspace close-out

- Track the linked worktrees, temporary clones and scratch directories created for the task, including those created by subagents. Review the entire list after each merge and before the final handback. Include implementation, integration and validation copies.
- Return to the primary checkout. Remove completed linked worktrees with `git worktree remove`, without `--force`. Verify the tip is on the target branch, or that its changes landed under different commits after a squash or cherry-pick. Verify there are no tracked edits, untracked work or active processes. Preserve local branch refs with unique history.
- Remove temporary clones only when they have no unique work or needed files. Clear completed test and build scratch directories only if their contents can be regenerated and nothing is using them. Keep dirty, unmerged, active or uncertain checkouts. Report what you removed and why you kept any task paths.

## Cache maintenance

- Once a month, or when disk space is tight, check worktree and cache sizes. Remove completed test and build scratch directories and prune unused package caches with the package manager's own commands, such as `npm cache verify`.
- Remove only data you know can be regenerated and is not in use. Leave active worktrees, shared caches used by running jobs, and Pi Roam data and installed plugin copies intact.
