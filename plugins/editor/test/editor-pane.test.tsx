import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { EditorView } from "@codemirror/view";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { assertSourceStyle } from "../../../shared/markdown-source/test/source-style.ts";
import { sidePaneId, TestSessionTabsProvider, tabArea } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import {
	EditorFontSizePreference,
	EditorPaneClose,
	EditorPanePreference,
	EditorProseFontPreference,
	EditorService,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
} from "../contract.ts";
import { EditorPane, editorPaneRoute, encodeShowPartSpot } from "../contract.web.ts";
import editorWeb, { EditorFileViewer, EditorIcon, EditorPaneCloseWatcher, EditorSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("editor-demo");
const testMachine = ids.thing("dev-host", Machine);
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

function ViewerTestHarness({
	hidden,
	path,
	name,
	onStatus,
}: {
	readonly hidden?: boolean;
	readonly path: string;
	readonly name: string;
	readonly onStatus: (st: ViewerStatus) => void;
}) {
	const viewers = useRegistry(FileViewers);
	const registered = viewers ? [...viewers.values()].some((v) => v.value.viewer === "rcarmo.editor.edit") : false;
	// Mirror `pi.files/file-view.tsx`'s exact DOM wrapper (`[data-files-shown] > div > <EditorFileViewer />`)
	return (
		<div
			data-coding-session={testSession}
			style={{ width: "560px", height: "420px", display: "flex", flexDirection: "column" }}
		>
			<span data-editor-registered={String(registered)} hidden />
			<div data-files-shown="rcarmo.editor.edit" style={{ flex: "1 1 0", minBlockSize: 0 }}>
				<div data-files-viewer-wrapper="" hidden={hidden}>
					<EditorFileViewer
						file={{
							name,
							path,
							size: 64,
							text: async () => "fallback text",
							url: async () => "",
							page: async () => "",
						}}
						line={2}
						onStatus={onStatus}
					/>
				</div>
			</div>
		</div>
	);
}

function StandaloneEditorSidePane({ piece = EMPTY_PIECE }: { piece?: readonly string[] }) {
	const route = useHostedRoute(editorPaneRoute, piece, NOOP);
	return (
		<div style={{ width: "560px", height: "480px", display: "flex" }}>
			<EditorSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Page = useRegistry(PageRoot);
	return (
		<>
			<span data-editor-icon-probe="">
				<EditorIcon size={16} />
			</span>
			{Page === undefined ? null : <Page />}
		</>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("registers FileViewer, toggles Wrap & Vim inline in the toolbar, detects concurrent disk conflicts, and overwrites cleanly", async () => {
	let diskContent = "const port = 3000;\nexport default port;\n";
	let diskSha = "sha256_initial_0001";
	let lastStatus: ViewerStatus = { kind: "loading" };

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Editor demo" }],
			},
			preferences: [
				[EditorPanePreference, true],
				[EditorVimPreference, false],
				[EditorFontSizePreference, 14],
				[EditorTabSizePreference, 2],
				[EditorWhitespacePreference, true],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(
							EditorService,
							() => ({
								findFiles: async () => ({
									machine: testMachine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: diskContent,
									size: diskContent.length,
									mtimeMs: 1000,
									sha256: diskSha,
									writable: true,
								}),
								resolveMarkdownTarget: async ({ path }) => ({
									machine: testMachine,
									resolvedPath: path,
									kind: "file" as const,
								}),
								readMarkdownAsset: async ({ path }) => ({
									machine: testMachine,
									path,
									mime: "image/svg+xml",
									size: 24,
									base64: Buffer.from('<svg viewBox="0 0 10 10"/>').toString("base64"),
								}),
								saveFile: async ({ path, content, expectedSha256 }) => {
									if (expectedSha256 !== diskSha) {
										return {
											ok: false as const,
											conflict: true as const,
											error: "Concurrent edit",
											remoteContent: diskContent,
											remoteMtimeMs: 2000,
											remoteSha256: diskSha,
										};
									}
									diskContent = content;
									diskSha = "sha256_saved_0002";
									return {
										ok: true as const,
										path,
										size: content.length,
										mtimeMs: 3000,
										sha256: diskSha,
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<ViewerTestHarness
			name="server.ts"
			onStatus={(st) => {
				lastStatus = st;
			}}
			path="/workspace/server.ts"
		/>,
	);

	// 1. Verify `FileViewers` registration, `ts` badge, inline `Wrap` & `Vim` buttons, and Shadow-DOM CodeMirror 6 mount.
	const cmView = await waitFor(() => {
		assert.equal(document.querySelector("[data-editor-registered]")?.getAttribute("data-editor-registered"), "true");
		assert.equal(lastStatus.kind, "shown");
		assert.equal(document.querySelector("[data-editor-lang]")?.textContent, "ts");
		assert.equal(
			document.querySelector("[data-editor-toggle-wrap]")?.getAttribute("aria-pressed"),
			"true",
			"line wrapping is on by default",
		);
		assert.equal(document.querySelector("[data-editor-toggle-vim]")?.getAttribute("aria-pressed"), "false");

		const host = document.querySelector<HTMLElement>("[data-editor-cm]");
		assert.ok(host?.shadowRoot !== null && host?.shadowRoot !== undefined);
		const holder = host.shadowRoot.firstElementChild as HTMLElement | null;
		assert.equal(holder?.style.position, "absolute");
		assert.equal(holder?.style.top, "0px");
		assert.equal(holder?.style.bottom, "0px");
		assert.ok(
			host.shadowRoot.querySelectorAll('.cm-line [class^="cm-shiki-"]').length >= 2,
			"renders Shiki syntax-highlighted token spans on initial mount",
		);
		const cmContent = host.shadowRoot.querySelector<HTMLElement>(".cm-content");
		assert.ok(cmContent !== null);
		const view = EditorView.findFromDOM(cmContent);
		assert.ok(view !== null);
		return view;
	});

	// 2. Click inline `Wrap` (on -> off) and `Vim` (off -> on) toolbar toggles and verify both update live!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-toggle-wrap]")!);
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-toggle-vim]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-editor-toggle-wrap]")?.getAttribute("aria-pressed"), "false");
		assert.equal(document.querySelector("[data-editor-toggle-vim]")?.getAttribute("aria-pressed"), "true");
		assert.ok(document.querySelector("[data-editor-vim-badge]") !== null);
	});

	// 3. Edit document in CodeMirror and simulate a concurrent agent write on disk!
	cmView.dispatch({
		changes: { from: 0, to: cmView.state.doc.length, insert: "const port = 8080;\nexport default port;\n" },
	});
	diskContent = "const port = 9090; // agent edit\n";
	diskSha = "sha256_agent_concurrent";

	await waitFor(() => {
		assert.equal(document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status"), "dirty");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-save] button")!);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-editor-conflict]") !== null, "renders conflict banner");
		assert.equal(diskContent, "const port = 9090; // agent edit\n");
	});

	diskContent = "const port = 9091; // later edit\n";
	diskSha = "sha256_later_concurrent";
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-overwrite] button")!);
	await waitFor(() =>
		assert.ok(!document.querySelector<HTMLButtonElement>("[data-editor-overwrite] button")?.disabled),
	);
	assert.equal(diskContent, "const port = 9091; // later edit\n");
	assert.equal(cmView.state.doc.toString(), "const port = 8080;\nexport default port;\n");

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-overwrite] button")!);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-editor-conflict]") === null);
		assert.equal(diskContent, "const port = 8080;\nexport default port;\n");
		assert.equal(document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status"), "clean");
	});

	assert.deepEqual(page.errors, []);
});

it("debounces workspace file typeahead, caches LRU queries, opens selected files and previews only an explicit source range", async () => {
	const queriedStrings: string[] = [];
	const bare = sidePaneId(EditorPane.part);
	const another = sidePaneId(
		EditorPane.part,
		editorPaneRoute.format({ machine: testMachine, path: "/workspace/another.ts" }),
	);
	const { tabs, closed } = tabArea(bare, [another]);
	let emit: ((value: { id: number }) => void) | undefined;

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Typeahead demo" }],
			},
			serve: [
				sendStandIn(testSession),
				{
					session: testSession,
					serve: (host) =>
						host.serve(
							EditorPaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ id: number }>();
								emit = (value) => event.emit(value);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
				{
					serve: (host) => {
						host.serve(
							EditorService,
							() => ({
								findFiles: async ({ query }) => {
									queriedStrings.push(query);
									const all = [
										{
											path: "/workspace/Makefile",
											displayPath: "Makefile",
											kind: "file" as const,
											marks: [0, 1, 2, 3],
										},
										{
											path: "/workspace/src/app.ts",
											displayPath: "src/app.ts",
											kind: "file" as const,
											marks: [4, 5, 6],
										},
									];
									return {
										machine: testMachine,
										rootFolder: "/workspace",
										items: query
											? all.filter((i) => i.displayPath.toLowerCase().includes(query.toLowerCase()))
											: all,
										truncated: false,
									};
								},
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: "all:\n\t@echo ready\n",
									size: 18,
									mtimeMs: 1000,
									sha256: "sha256_makefile_0001",
									writable: true,
								}),
								resolveMarkdownTarget: async ({ path }) => ({
									machine: testMachine,
									resolvedPath: path,
									kind: "file" as const,
								}),
								readMarkdownAsset: async ({ path }) => ({
									machine: testMachine,
									path,
									mime: "image/png",
									size: 0,
									base64: "",
								}),
								saveFile: async () => {
									throw new Error("unused");
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<TestSessionTabsProvider value={tabs}>
			<StandaloneEditorSidePane />
			<EditorPaneCloseWatcher session={testSession} />
		</TestSessionTabsProvider>,
	);

	const input = await waitFor(() => {
		const el = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]");
		assert.ok(el !== null);
		return el;
	});

	// Rapid burst of 4 keystrokes ("M", "Ma", "Mak", "Make") -> debounced to 1 RPC for "Make"!
	fireEvent.focus(input);
	const initialCount = queriedStrings.length;
	fireEvent.change(input, { target: { value: "M" } });
	fireEvent.change(input, { target: { value: "Ma" } });
	fireEvent.change(input, { target: { value: "Mak" } });
	fireEvent.change(input, { target: { value: "Make" } });

	const option = await waitFor(() => {
		const item = document.querySelector<HTMLElement>('[data-workspace-finder-option="Makefile"]');
		assert.ok(item !== null, "shows debounced Makefile typeahead match");
		assert.ok(item.querySelector("mark") !== null, "highlights matched characters");
		return item;
	});

	// Verify burst coalesced (only "Make" hit the server after focus, not "M"/"Ma"/"Mak")!
	assert.deepEqual(queriedStrings.slice(initialCount), ["Make"]);

	// Select `Makefile` from dropdown -> opens directly in CodeMirror 6!
	fireEvent.mouseDown(option);
	await waitFor(() => {
		assert.ok(document.querySelector('[data-editor-viewer="/workspace/Makefile"]') !== null);
		assert.equal(document.querySelector("[data-editor-lang]")?.textContent, "make");
	});

	const cm = await waitFor(() => {
		const content = document.querySelector("[data-editor-cm]")?.shadowRoot?.querySelector<HTMLElement>(".cm-content");
		assert.ok(content);
		const view = EditorView.findFromDOM(content);
		assert.ok(view);
		return view;
	});
	const share = await page.screen.findByRole("button", { name: "Send to Agent" });
	assert.equal(page.screen.getAllByRole("button", { name: "Send to Agent" }).length, 1);
	const reference = "File: /workspace/Makefile";
	const preview = () => document.querySelector("[data-pane-send-preview]")?.textContent;
	cm.dispatch({ selection: { anchor: 0, head: 4 } });
	await page.user.click(share);
	await waitFor(() => assert.equal(preview(), `${reference}\nSelected text on line 1:\nall:`));
	cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } });
	assert.match(preview() ?? "", /all:$/); // The open preview does not follow a later selection.
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!preview()));
	await page.user.click(share);
	await waitFor(() => assert.equal(preview(), reference));

	await page.user.keyboard("{Escape}");
	cm.dispatch({ changes: { from: cm.state.doc.length, insert: "# unsaved\n" } });
	await waitFor(() => assert.ok(document.querySelector('[data-editor-status="dirty"]')));
	await waitFor(() => {
		assert.ok(emit);
		if (closed.length === 0) emit({ id: 1 });
		assert.deepEqual(closed, [[another]]);
	});
	await page.user.click(page.screen.getByRole("button", { name: "Revert" }));
	await waitFor(() => assert.ok(document.querySelector('[data-editor-status="clean"]')));
	emit?.({ id: 2 });
	await waitFor(() => assert.deepEqual(closed, [[another], [bare, another]]));

	assert.deepEqual(page.errors, []);
});

it("falls back to Read-only mode when machine Use tick is absent and renders Editor preferences", async () => {
	let status: ViewerStatus = { kind: "loading" };

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Readonly demo" }],
			},
			preferences: [[EditorVimPreference, false]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							EditorService,
							() => ({
								findFiles: async () => ({
									machine: testMachine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: "read only config\n",
									size: 17,
									mtimeMs: 1000,
									sha256: "sha256_ro_12345678",
									writable: false,
								}),
								resolveMarkdownTarget: async ({ path }) => ({
									machine: testMachine,
									resolvedPath: path,
									kind: "file" as const,
								}),
								readMarkdownAsset: async ({ path }) => ({
									machine: testMachine,
									path,
									mime: "image/png",
									size: 0,
									base64: "",
								}),
								saveFile: async () => {
									throw new Error("forbidden");
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			address: "/?modal=pi.chrome.me/editor",
		},
		context,
	);
	page.render(
		<>
			<ViewerTestHarness
				name="config.yaml"
				onStatus={(st) => {
					status = st;
				}}
				path="/workspace/config.yaml"
			/>
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.equal(status.kind, "shown");
		assert.equal(document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status"), "readonly");
		assert.ok(document.querySelector("[data-editor-save]") === null, "hides Save button for Read-only viewer");
		const settings = document.querySelector<HTMLElement>("[data-editor-settings]");
		assert.ok(settings, "renders Editor preferences section");
		within(settings).getByRole("combobox", { name: "Rendered typeface Sans-serif" });
	});

	assert.deepEqual(page.errors, []);
});

function EditorSettings() {
	const Section = useRegistry(PreferenceSections)?.find(({ name }) => name === "editor")?.component;
	return Section === undefined ? null : <Section onPiece={NOOP} piece={EMPTY_PIECE} />;
}

function openEditorPreferences() {
	const unexpectedFileOperation = async () => {
		throw new Error("This test should not make file requests");
	};
	return pageStandIns(
		{
			builtIns: ["things", "preferences", "transcript", "mentions", "files"],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			preferences: [[EditorProseFontPreference, "sans"]],
			serve: [
				{
					serve: (host) =>
						host.serve(
							EditorService,
							() => ({
								findFiles: unexpectedFileOperation,
								readFile: unexpectedFileOperation,
								resolveMarkdownTarget: unexpectedFileOperation,
								readMarkdownAsset: unexpectedFileOperation,
								saveFile: unexpectedFileOperation,
							}),
							{ admit: () => constant(allow({})) },
						),
				},
			],
		},
		context,
	);
}

it("selects and persists the rendered typeface without repeating a pending write", async () => {
	page = await openEditorPreferences();
	const { screen, user, frames, log } = page;
	page.render(<EditorSettings />);
	const writes = () => log.calls.filter(({ contract }) => contract === MyPreferences.name);
	const trigger = await screen.findByRole("combobox", { name: "Rendered typeface Sans-serif" });
	trigger.focus();
	await user.keyboard("{Enter}");
	const list = within(await screen.findByRole("listbox"));
	list.getByRole("option", { name: "Sans-serif", selected: true });
	const serif = list.getByRole("option", { name: "Serif", selected: false });
	await user.keyboard("{ArrowDown}");
	await waitFor(() => assert.ok(document.activeElement === serif, "focus moves to Serif"));
	await user.keyboard("{Escape}");
	await waitFor(() => {
		assert.ok(screen.queryByRole("listbox") === null, "picker is closed");
		assert.ok(document.activeElement === trigger, "focus returns to the picker");
	});
	assert.deepEqual(writes(), []);

	// Start the gate at the Serif write, so earlier frames (including heartbeats) still reach the host.
	frames.gate('"serif"');
	try {
		await user.keyboard("{Enter}");
		await user.click(await screen.findByRole("option", { name: "Serif", selected: false }));
		await waitFor(() => {
			assert.equal(frames.held().filter(({ kind }) => kind === "call").length, 1);
			assert.equal(trigger.getAttribute("aria-readonly"), "true");
			assert.ok(screen.queryByRole("listbox") === null, "picker is closed");
			assert.ok(document.activeElement === trigger, "focus returns to the picker");
		});
		await user.keyboard("{Enter}{ArrowDown}{Enter}");
		await waitFor(() => assert.ok(screen.queryByRole("listbox") === null, "picker is closed"));
		assert.equal(frames.held().filter(({ kind }) => kind === "call").length, 1);
		assert.deepEqual(writes(), []);
	} finally {
		frames.release();
	}

	assert.ok(
		(await screen.findByRole("combobox", { name: "Rendered typeface Serif" })) === trigger,
		"keeps the picker mounted",
	);
	assert.ok(document.activeElement === trigger, "focus returns to the picker");
	assert.deepEqual(
		writes().map(({ params, args }) => ({ params, args })),
		[
			{
				params: { key: EditorProseFontPreference.name },
				args: { version: EditorProseFontPreference.version, value: "serif" },
			},
		],
	);
	await waitFor(() => assert.equal(document.documentElement.dataset.editorProseFont, "serif"));
	page.render(<EditorSettings key="reopened" />);
	await waitFor(() =>
		assert.ok(
			screen.getByRole("combobox", { name: "Rendered typeface Serif" }) !== trigger,
			"settings are remounted",
		),
	);
	assert.deepEqual(page.errors, []);
});

it("keeps the previous typeface and reports a failed save when preferences are unavailable", async () => {
	page = await openEditorPreferences();
	page.behavior.failHolds(MyPreferences, "Preferences unavailable");
	page.render(<EditorSettings />);
	const { screen, user } = page;
	const trigger = await screen.findByRole("combobox", { name: "Rendered typeface Sans-serif" });
	await user.click(trigger);
	await user.click(await screen.findByRole("option", { name: "Serif" }));
	const alert = await screen.findByRole("alert");
	assert.equal(alert.textContent, "Couldn't save your preference. Try again.");
	assert.ok(
		screen.getByRole("combobox", { name: "Rendered typeface Sans-serif" }) === trigger,
		"keeps the previous choice",
	);
	await waitFor(() => assert.ok(document.activeElement === trigger, "focus returns to the picker"));
	assert.deepEqual(
		page.log.calls.filter(({ contract }) => contract === MyPreferences.name),
		[],
	);
	assert.deepEqual(page.errors, []);
});

it("supports Live Preview, Shiki YAML-highlighted frontmatter in Edit, and Obsidian-style Properties with tag pills in View & pi.files.markdown", async () => {
	let status: ViewerStatus = { kind: "loading" };
	const mdDoc = [
		"---",
		"title: The Flashforge Creator 5 Pro",
		"created: 2026-07-07T21:48:00",
		"updated: 2026-07-25T18:07:00",
		"tags:",
		"  - 3dprinting",
		"  - flashforge",
		"  - orcaslicer",
		"  - reviews",
		"---",
		"",
		"# Section Heading",
		"",
		"Paragraph with **strong** emphasis and `inline code`.",
		"",
		"- [ ] Ship live preview",
		"",
		"> [!note] Callout title",
		"> Callout body.",
	].join("\n");

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Markdown demo" }],
			},
			serve: [
				{
					serve: (host) => {
						host.serve(
							EditorService,
							() => ({
								findFiles: async () => ({
									machine: testMachine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: mdDoc,
									size: mdDoc.length,
									mtimeMs: 1000,
									sha256: "sha256_md_0001",
									writable: true,
								}),
								resolveMarkdownTarget: async ({ path }) => ({
									machine: testMachine,
									resolvedPath: path,
									kind: "file" as const,
								}),
								readMarkdownAsset: async ({ path }) => ({
									machine: testMachine,
									path,
									mime: "image/svg+xml",
									size: 28,
									base64: Buffer.from('<svg viewBox="0 0 20 20"/>').toString("base64"),
								}),
								saveFile: async () => {
									throw new Error("unused");
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			address: "/",
		},
		context,
	);
	const render = (hidden = false) =>
		page!.render(
			<>
				<ViewerTestHarness
					hidden={hidden}
					name="flashforge.md"
					onStatus={(st) => {
						status = st;
					}}
					path="/workspace/flashforge.md"
				/>
				{/* Simulated `pi.files.markdown` container with multi-block YAML list frontmatter */}
				<div data-files-file="/workspace/flashforge.md">
					<div data-files-markdown="">
						<div className="prose">
							<hr />
							<p>{"title: The Flashforge Creator 5 Pro\ncreated: 2026-07-07T21:48:00\ntags:"}</p>
							<ul>
								<li>3dprinting</li>
								<li>flashforge</li>
							</ul>
							<hr />
							<h1>Section Heading</h1>
						</div>
					</div>
				</div>
			</>,
		);

	render();
	// 1. In Edit mode (Live Preview ON by default):
	//    - Frontmatter is Shiki-YAML syntax-highlighted (`.cm-md-fm-yaml-line` + `.cm-shiki-variable` keys + `.cm-shiki-string` values)
	//    - `pi.files.markdown` ALSO gets prettified Obsidian-style Properties with tag pills!
	await waitFor(() => {
		assert.equal(status.kind, "shown");
		assert.equal(
			document.querySelector("[data-editor-toggle-live]")?.getAttribute("aria-pressed"),
			"true",
			"Live Preview is enabled by default for Markdown",
		);
		assert.equal(document.documentElement.dataset.editorProseFont, "sans");
		assert.equal(document.documentElement.dataset.editorLineWrap, "true");
		assert.equal(document.documentElement.style.getPropertyValue("--editor-font-size"), "14px");

		const host = document.querySelector<HTMLElement>("[data-editor-cm]");
		assert.ok(host?.shadowRoot !== null && host?.shadowRoot !== undefined);
		assert.equal(document.querySelectorAll("[data-editor-viewer] [data-selectable]").length, 0);
		const cmContent = host.shadowRoot.querySelector<HTMLElement>(".cm-content");
		assert.ok(cmContent !== null);
		assert.equal(getComputedStyle(cmContent).userSelect, "text", "enables user-select: text so caret renders");
		assert.ok(host.shadowRoot.querySelectorAll(".cm-md-fm-yaml-line").length >= 8, "marks YAML frontmatter lines");
		assert.ok(
			host.shadowRoot.querySelectorAll(".cm-shiki-variable").length >= 4,
			"colors YAML field keys as Shiki variable",
		);
		assert.ok(host.shadowRoot.querySelectorAll(".cm-shiki-string").length >= 4, "colors YAML string/tag values");
		assert.ok(host.shadowRoot.querySelector(".cm-md-h1-line") !== null, "renders Live Preview H1 heading");
		assert.ok(host.shadowRoot.querySelector(".cm-md-strong") !== null, "renders Live Preview bold span");
		assert.ok(host.shadowRoot.querySelector("[data-editor-md-checkbox]") !== null, "renders clickable task checkbox");
		assert.ok(host.shadowRoot.querySelector(".cm-md-callout") !== null, "renders Obsidian/GitHub callout");

		const builtInMd = document.querySelector("[data-files-markdown]");
		const builtInFm = builtInMd?.querySelector("[data-editor-frontmatter]");
		assert.ok(
			builtInFm !== null && builtInFm !== undefined,
			"prettifies multi-block frontmatter in pi.files.markdown",
		);
		assert.ok(
			builtInFm.querySelectorAll("[data-editor-frontmatter-pill]").length >= 2,
			"renders rounded tag pills in pi.files.markdown",
		);
	});

	// Raw source must retain syntax colours when Live Preview decorations are removed.
	const liveToggle = document.querySelector<HTMLButtonElement>("[data-editor-toggle-live]")!;
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const content = shadow.querySelector<HTMLElement>(".cm-content")!;
	const view = EditorView.findFromDOM(content)!;
	await page.user.click(liveToggle);
	await waitFor(() => {
		assert.equal(liveToggle.getAttribute("aria-pressed"), "false");
		assert.ok(shadow.querySelector("[data-editor-md-checkbox]") === null);
		assert.ok(content.isConnected && EditorView.findFromDOM(content) === view);
		assert.equal(view.state.doc.toString(), mdDoc);
		assertSourceStyle(view, "Section Heading", "color", "var(--semantic-color-text-code-keyword)");
		assertSourceStyle(view, "inline code", "color", "var(--semantic-color-text-code-string)");
	});
	await page.user.click(liveToggle);
	await waitFor(() => assert.ok(shadow.querySelector("[data-editor-md-checkbox]") !== null));

	// 2. Click `View` toggle -> renders Obsidian-style Properties (icons, bold field names, formatted dates, rounded tag pills)!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-toggle-preview]")!);
	await waitFor(() => {
		const preview = document.querySelector("[data-editor-markdown-preview]");
		assert.ok(preview !== null, "renders Markdown View surface");
		assert.equal(preview.getAttribute("data-editor-prose"), "sans");
		assert.ok(preview.hasAttribute("data-selectable"));
		assert.equal(document.querySelectorAll("[data-editor-viewer] [data-selectable]").length, 1);
		assert.equal(preview.querySelectorAll("[data-editor-bar], [data-editor-cm]").length, 0);

		const fm = preview.querySelector("[data-editor-frontmatter]");
		assert.ok(fm !== null, "renders Obsidian-style Properties in View");
		const labels = [...fm.querySelectorAll("[data-editor-frontmatter-label]")].map((el) => el.textContent);
		assert.deepEqual(labels, ["title", "created", "updated", "tags"], "renders bold property labels");
		assert.equal(fm.querySelectorAll("[data-editor-frontmatter-icon] svg").length, 4, "renders property-type icons");
		const pills = [...fm.querySelectorAll("[data-editor-frontmatter-pill]")].map((el) => el.textContent);
		assert.deepEqual(pills, ["3dprinting", "flashforge", "orcaslicer", "reviews"], "renders rounded tag pills");
		assert.match(fm.textContent ?? "", /07\/07\/2026, 09:48 PM/, "formats ISO timestamps cleanly");
		assert.match(preview.textContent ?? "", /Section Heading/);
		assert.equal(preview.textContent?.includes("  - 3dprinting"), false, "strips raw YAML from prose view");
	});

	render(true);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-files-viewer-wrapper][hidden] [data-editor-markdown-preview]"));
		assert.equal(document.querySelectorAll("[data-editor-viewer] [data-selectable]").length, 0);
	});
	render();
	await waitFor(() =>
		assert.equal(document.querySelectorAll("[data-editor-markdown-preview][data-selectable]").length, 1),
	);
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-toggle-preview]")!);
	await waitFor(() => assert.ok(document.querySelector("[data-editor-cm]")));
	assert.equal(document.querySelectorAll("[data-editor-viewer] [data-selectable]").length, 0);
	assert.deepEqual(page.errors, []);
});

it("resolves relative workspace links, #anchor headings, and relative embedded images in rendered Markdown", async () => {
	const linkedMd = [
		"# Architecture Guide",
		"",
		"Read [Spec](./SPEC.md#L12) or jump to [Overview](#overview).",
		"",
		"![Diagram](./assets/arch.svg)",
		"",
		"## Overview",
		"",
		"Details here.",
	].join("\n");

	const requestedAssets: string[] = [];
	const resolvedTargets: string[] = [];

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Editor demo" }],
			},
			preferences: [
				[EditorPanePreference, true],
				[EditorVimPreference, false],
				[EditorFontSizePreference, 14],
				[EditorTabSizePreference, 2],
				[EditorWhitespacePreference, false],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(
							EditorService,
							() => ({
								findFiles: async () => ({
									machine: testMachine,
									rootFolder: "/workspace",
									items: [],
									truncated: false,
								}),
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: path.endsWith("SPEC.md") ? "# Specification\nLine 2\n" : linkedMd,
									size: linkedMd.length,
									mtimeMs: 1000,
									sha256: "sha256_linked_md",
									writable: true,
								}),
								resolveMarkdownTarget: async ({ path }) => {
									resolvedTargets.push(path);
									return {
										machine: testMachine,
										resolvedPath: path,
										kind: "file" as const,
									};
								},
								readMarkdownAsset: async ({ path }) => {
									requestedAssets.push(path);
									return {
										machine: testMachine,
										path,
										mime: "image/svg+xml",
										size: 48,
										base64: Buffer.from(
											'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"></svg>',
										).toString("base64"),
									};
								},
								saveFile: async () => {
									throw new Error("unused");
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			address: "/",
		},
		context,
	);

	let status: ViewerStatus = { kind: "loading" };
	page.render(
		<ViewerTestHarness
			name="guide.md"
			onStatus={(st) => {
				status = st;
			}}
			path="/workspace/docs/guide.md"
		/>,
	);

	await waitFor(() => {
		assert.equal(status.kind, "shown");
	});

	// Switch to rendered View mode and verify relative link, anchor link, and relative SVG image resolution.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-toggle-preview]")!);

	await waitFor(() => {
		const localLink = document.querySelector<HTMLAnchorElement>("[data-editor-local-link]");
		assert.ok(localLink !== null, "renders clickable relative workspace link");
		assert.equal(localLink.getAttribute("data-editor-local-link"), "/workspace/docs/SPEC.md");
		assert.equal(localLink.getAttribute("data-editor-local-line"), "12");

		const anchorLink = document.querySelector<HTMLAnchorElement>("[data-editor-anchor-link]");
		assert.ok(anchorLink !== null, "renders #overview anchor link");
		assert.equal(anchorLink.getAttribute("data-editor-anchor-link"), "overview");

		const resolvedImgWrap = document.querySelector("[data-editor-resolved-image]");
		assert.ok(resolvedImgWrap !== null, "loads relative SVG via readMarkdownAsset into Blob URL");
		assert.equal(resolvedImgWrap.getAttribute("data-editor-resolved-image"), "/workspace/docs/assets/arch.svg");
	});

	assert.deepEqual(requestedAssets, ["/workspace/docs/assets/arch.svg"]);

	fireEvent.click(document.querySelector<HTMLAnchorElement>("[data-editor-local-link]")!);
	await waitFor(() => {
		assert.deepEqual(resolvedTargets, ["/workspace/docs/SPEC.md"]);
	});

	assert.deepEqual(page.errors, []);
});

it("closes exact Editor paths once per area for each event ID and timestamp", async ({ mock }) => {
	const part = EditorPane.part;
	const target = "/workspace/app.ts";
	const spot = { machine: testMachine, path: target };
	const canonical = editorPaneRoute.format(spot);
	const encoded = [encodeShowPartSpot({ ...spot, line: 42 })];
	const similar = editorPaneRoute.format({ ...spot, path: `${target}x` });
	const locked = sidePaneId(part, [encodeShowPartSpot({ ...spot, line: 7 })]);
	const leftId = sidePaneId(part, canonical);
	const rightId = sidePaneId(part, encoded);
	const active = sidePaneId(part, similar);
	const bare = sidePaneId(part);
	const left = tabArea(
		active,
		[leftId, locked, bare, sidePaneId(`${part}x`, canonical), sidePaneId("rcarmo.other.pane", canonical)],
		[locked],
	);
	const right = tabArea(bare, [rightId]);

	let emit: ((value: { id: number; target?: string }) => void) | undefined;
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Close Editor" }],
			},
			serve: [
				{
					session: testSession,
					serve: (host) =>
						host.serve(
							EditorPaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ id: number; target?: string }>();
								emit = (value) => event.emit(value);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
			address: "/",
		},
		context,
	);
	page.render(
		<>
			<TestSessionTabsProvider value={left.tabs}>
				<EditorPaneCloseWatcher session={testSession} />
				<EditorPaneCloseWatcher session={testSession} />
			</TestSessionTabsProvider>
			<TestSessionTabsProvider value={right.tabs}>
				<EditorPaneCloseWatcher session={testSession} />
				<EditorPaneCloseWatcher session={testSession} />
			</TestSessionTabsProvider>
		</>,
	);

	function dispatch(id: number, at: number) {
		assert.ok(emit);
		// Chord stamps the event at emit time. Restore the clock before delivery or polling.
		const clock = mock.method(Date, "now", () => at);
		try {
			emit({ id, target });
		} finally {
			clock.mock.restore();
		}
	}

	const stamp = Date.now();
	await waitFor(() => {
		if (left.closed.length === 0 || right.closed.length === 0) dispatch(1, stamp);
		assert.deepEqual(left.closed, [[leftId]]);
		assert.deepEqual(right.closed, [[rightId]]);
	});

	dispatch(1, stamp); // Duplicate delivery to the same areas.
	dispatch(1, stamp + 1); // The sequence can restart with a new timestamp.
	dispatch(2, stamp + 1); // Distinct requests can share a timestamp.
	await waitFor(() => {
		assert.deepEqual(left.closed, [[leftId], [leftId], [leftId]]);
		assert.deepEqual(right.closed, [[rightId], [rightId], [rightId]]);
	});

	assert.ok(emit);
	emit({ id: 3 });
	await waitFor(() => {
		assert.deepEqual(left.closed, [[leftId], [leftId], [leftId], [active, leftId, bare]]);
		assert.deepEqual(right.closed, [[rightId], [rightId], [rightId], [bare, rightId]]);
	});
	assert.deepEqual(page.errors, []);
});
