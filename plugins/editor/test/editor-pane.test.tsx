// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { allow, constant, BACKGROUND_CONTEXT as context, pathSegments } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FilePane, FileViewers, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { getCM } from "@replit/codemirror-vim";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { assertSourceStyle } from "../../../shared/markdown-source/test/source-style.ts";
import { assertTableParsing } from "../../../shared/markdown-source/test/table-parsing.ts";
import { sidePaneId, TestSessionTabsProvider, tabArea } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage } from "../../../shared/test/component.ts";
import { handledKey } from "../../../shared/test/handled-key.ts";
import { machineDirectoryStandIn } from "../../../shared/test/machines.ts";
import {
	EditorCopilotPreference,
	EditorFontSizePreference,
	EditorPaneClose,
	EditorPanePreference,
	EditorProseFontPreference,
	EditorService,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
} from "../contract.ts";
import { EditorPane, editorPaneKey, editorPaneRoute, encodeShowPartSpot } from "../contract.web.ts";
import { Copilot, type Status } from "../copilot.ts";
import editorWeb, { EditorFileViewer, EditorIcon, EditorPaneCloseWatcher, EditorSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("editor-demo");
const testMachine = ids.thing("dev-host", Machine);
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

function ViewerTestHarness({
	pane = undefined,
	kept,
	workspace = testSession,
	hidden,
	closeKey,
	path,
	name,
	onStatus,
}: {
	readonly pane?: string;
	readonly kept?: string;
	readonly workspace?: typeof testSession;
	readonly hidden?: boolean;
	readonly closeKey?: string;
	readonly path: string;
	readonly name: string;
	readonly onStatus: (st: ViewerStatus) => void;
}) {
	const viewers = useRegistry(FileViewers);
	const registered = viewers ? [...viewers.values()].some((v) => v.value.viewer === "rcarmo.editor.edit") : false;
	// Mirror `pi.files/file-view.tsx`'s exact DOM wrapper (`[data-files-shown] > div > <EditorFileViewer />`)
	return (
		<div
			data-coding-session={workspace}
			data-pane-body=""
			data-pane={pane ?? sidePaneId(FilePane.part, [testMachine, ...pathSegments(path)])}
			style={{ width: "560px", height: "420px", display: "flex", flexDirection: "column" }}
		>
			<span data-editor-registered={String(registered)} hidden />
			<div
				data-pane-kept={kept}
				data-coding-view={kept ?? pane ?? sidePaneId(FilePane.part, [testMachine, ...pathSegments(path)])}
				data-files-file={path}
				data-files-pane-file={path}
				data-files-shown="rcarmo.editor.edit"
				style={{ flex: "1 1 0", minBlockSize: 0 }}
			>
				<div data-files-viewer-wrapper="" hidden={hidden}>
					<EditorFileViewer
						closeKey={closeKey}
						file={{
							name,
							path,
							size: 64,
							text: async () => "fallback text",
							url: async () => "",
							page: async () => "",
						}}
						line={name.endsWith(".md") ? undefined : 2}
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
		<div style={{ width: "560px", maxWidth: "100%", height: "480px", display: "flex" }}>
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

it("registers FileViewer, toggles Wrap & Vim inline in the toolbar, detects concurrent disk conflicts, and overwrites cleanly", async () => {
	let diskContent = "const port = 3000;\nexport default port;\n";
	let diskSha = "sha256_initial_0001";
	let lastStatus: ViewerStatus = { kind: "loading" };

	const page = await fixturePage(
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
				machineDirectoryStandIn(),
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
									base64: btoa('<svg viewBox="0 0 10 10"/>'),
								}),
								savePart: async () => ({ received: true as const }),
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

it("debounces workspace file typeahead, caches LRU queries, opens selected files and previews only an explicit source or Live preview range", async () => {
	const slow = Promise.withResolvers<void>();
	let resolving: AbortSignal | undefined;
	const queriedStrings: string[] = [];
	const bare = sidePaneId(EditorPane.part);
	const another = sidePaneId(
		EditorPane.part,
		editorPaneRoute.format({ machine: testMachine, path: "/workspace/another.ts" }),
	);
	const { tabs, closed } = tabArea(bare, [another]);
	let emit: ((value: { id: number }) => void) | undefined;

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Typeahead demo" }],
			},
			serve: [
				machineDirectoryStandIn(),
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
									content: path.endsWith(".md") ? "# Heading\n\nPlain paragraph\n" : "all:\n\t@echo ready\n",
									size: 18,
									mtimeMs: 1000,
									sha256: "sha256_makefile_0001",
									writable: true,
								}),
								resolveMarkdownTarget: async ({ path }, ctx) => {
									if (path === "/workspace/slow") {
										resolving = ctx.abortSignal;
										await slow.promise;
										return { machine: testMachine, resolvedPath: path, kind: "directory" as const };
									}
									return { machine: testMachine, resolvedPath: path, kind: "file" as const };
								},
								readMarkdownAsset: async ({ path }) => ({
									machine: testMachine,
									path,
									mime: "image/png",
									size: 0,
									base64: "",
								}),
								savePart: async () => ({ received: true as const }),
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

	// A late directory lookup cannot move the picker back over a newer query.
	const current = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
	try {
		fireEvent.change(current, { target: { value: "/workspace/slow" } });
		await page.user.click(document.querySelector<HTMLButtonElement>("[data-workspace-finder-open] button")!);
		await waitFor(() => assert.ok(resolving));
		fireEvent.change(current, { target: { value: "app" } });
		await waitFor(() => assert.equal(resolving?.aborted, true));
	} finally {
		slow.resolve();
	}
	await waitFor(() => assert.ok(document.querySelector('[data-workspace-finder-option="src/app.ts"]')));
	assert.equal(current.value, "app");
	fireEvent.keyDown(current, { key: "Escape" });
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

	const picker = document.querySelector<HTMLInputElement>("[data-workspace-finder-input]")!;
	fireEvent.change(picker, { target: { value: "/workspace/notes.md" } });
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-workspace-finder-open] button")!);
	const note = await waitFor(() => {
		assert.equal(page.screen.getByRole("button", { name: "Live preview" }).getAttribute("aria-pressed"), "true");
		const content = document.querySelector("[data-editor-cm]")?.shadowRoot?.querySelector<HTMLElement>(".cm-content");
		const view = content && EditorView.findFromDOM(content);
		assert.ok(view?.state.doc.toString().includes("Plain paragraph"));
		return view!;
	});
	const line = note.state.doc.line(3);
	note.dispatch({ selection: { anchor: line.from, head: line.to } });
	await page.user.click(page.screen.getByRole("button", { name: "Send to Agent" }));
	await waitFor(() => assert.equal(preview(), "File: /workspace/notes.md\nSelected text on line 3:\nPlain paragraph"));

	assert.deepEqual(page.errors, []);
});

it("falls back to Read-only mode when machine Use tick is absent and renders Editor preferences", async () => {
	let status: ViewerStatus = { kind: "loading" };

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Readonly demo" }],
			},
			preferences: [
				[EditorVimPreference, false],
				[EditorCopilotPreference, true],
			],
			serve: [
				machineDirectoryStandIn(),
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
								savePart: async () => ({ received: true as const }),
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
		assert.ok(!document.querySelector("[data-editor-copilot]"));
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
	return fixturePage(
		{
			builtIns: ["things", "preferences", "transcript", "mentions", "files"],
			facets: [{ name: "rcarmo.editor", facet: editorWeb }],
			preferences: [[EditorProseFontPreference, "sans"]],
			serve: [
				machineDirectoryStandIn(),
				{
					serve: (host) =>
						host.serve(
							EditorService,
							() => ({
								findFiles: unexpectedFileOperation,
								readFile: unexpectedFileOperation,
								resolveMarkdownTarget: unexpectedFileOperation,
								readMarkdownAsset: unexpectedFileOperation,
								savePart: async () => ({ received: true as const }),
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
	const page = await openEditorPreferences();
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
		assert.deepEqual(await page.readPreference(EditorProseFontPreference), {
			version: EditorProseFontPreference.version,
			value: "sans",
		});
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
	assert.deepEqual(await page.readPreference(EditorProseFontPreference), {
		version: EditorProseFontPreference.version,
		value: "serif",
	});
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
	const page = await openEditorPreferences();
	page.calls.refuseHolds(MyPreferences, "Preferences unavailable");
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

it("switches one buffer between Source and Live preview, with editable properties only in Live preview", async () => {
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

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Markdown demo" }],
			},
			serve: [
				machineDirectoryStandIn(),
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
									base64: btoa('<svg viewBox="0 0 20 20"/>'),
								}),
								savePart: async () => ({ received: true as const }),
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
		page.render(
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
	// Live preview is on by default:
	//    - Properties replace raw YAML above the editable body.
	//    - `pi.files.markdown` ALSO gets prettified Obsidian-style Properties with tag pills!
	await waitFor(() => {
		assert.equal(status.kind, "shown");
		assert.equal(
			document.querySelector("[data-editor-mode='live']")?.getAttribute("aria-pressed"),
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
		assert.ok(document.querySelector('[data-editor-live-properties] [data-editor-frontmatter-icon="created"]'));
		assert.ok(!cmContent.textContent?.includes("title: The Flashforge"), "no duplicate raw YAML in Live preview");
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
	const liveToggle = document.querySelector<HTMLButtonElement>("[data-editor-mode='live']")!;
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const content = shadow.querySelector<HTMLElement>(".cm-content")!;
	const view = EditorView.findFromDOM(content)!;
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-mode='source']")!);
	await waitFor(() => {
		assert.equal(liveToggle.getAttribute("aria-pressed"), "false");
		assert.ok(!document.querySelector("[data-editor-live-properties]"));
		assert.ok(shadow.querySelectorAll(".cm-md-fm-yaml-line").length >= 8, "marks YAML frontmatter lines");
		assert.ok(shadow.querySelectorAll(".cm-shiki-variable").length >= 4, "colors YAML field keys as Shiki variable");
		assert.ok(shadow.querySelectorAll(".cm-shiki-string").length >= 4, "colors YAML string/tag values");

		assert.ok(shadow.querySelector("[data-editor-md-checkbox]") === null);
		assert.ok(content.isConnected && EditorView.findFromDOM(content) === view);
		assert.equal(view.state.doc.toString(), mdDoc);
		assertSourceStyle(view, "Section Heading", "color", "var(--semantic-color-text-code-keyword)");
		assertSourceStyle(view, "inline code", "color", "var(--semantic-color-text-code-string)");
	});
	await page.user.click(liveToggle);
	await waitFor(() => assert.ok(shadow.querySelector("[data-editor-md-checkbox]") !== null));

	assert.deepEqual(
		[...document.querySelectorAll("[data-editor-mode]")].map((el) => el.textContent?.trim()),
		["Source", "Live preview"],
	);
	await waitFor(() => {
		const fm = document.querySelector("[data-editor-live-properties] [data-editor-frontmatter]");
		assert.ok(fm);
		const labels = [...fm.querySelectorAll("[data-editor-frontmatter-label]")].map((el) => el.textContent);
		assert.deepEqual(labels, ["title", "created", "updated", "tags"], "renders bold property labels");
		assert.equal(fm.querySelectorAll("[data-editor-frontmatter-icon] svg").length, 4, "renders property-type icons");
		const pills = [...fm.querySelectorAll("[data-editor-frontmatter-item-text]")].map((el) => el.textContent);
		assert.deepEqual(pills, ["3dprinting", "flashforge", "orcaslicer", "reviews"], "renders rounded tag pills");
		assert.match(fm.textContent ?? "", /07\/07\/2026, 09:48 PM/, "formats ISO timestamps cleanly");
		assert.match(content.textContent ?? "", /Section Heading/);
		assert.equal(content.textContent?.includes("  - 3dprinting"), false);
	});
	render(true);
	await waitFor(() => assert.ok(document.querySelector("[data-files-viewer-wrapper][hidden] [data-editor-cm]")));
	render();
	await waitFor(() => assert.ok(document.querySelector("[data-editor-live-properties]")));
	assert.deepEqual(page.errors, []);
});

it("resolves relative workspace links, #anchor headings, and relative embedded images in Live preview", async () => {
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

	const page = await fixturePage(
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
				machineDirectoryStandIn(),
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
										base64: btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"></svg>'),
									};
								},
								savePart: async () => ({ received: true as const }),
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

	const { shadow, view } = await waitFor(() => {
		assert.equal(status.kind, "shown");
		const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")?.shadowRoot;
		const content = shadow?.querySelector<HTMLElement>(".cm-content");
		assert.ok(shadow && content);
		const view = EditorView.findFromDOM(content);
		assert.ok(view);
		return { shadow, view };
	});

	const link = (href: string) => shadow.querySelector<HTMLAnchorElement>(`[data-editor-local-href="${href}"]`);
	await waitFor(() => {
		assert.ok(link("./SPEC.md#L12"));
		assert.ok(link("#overview"));
		assert.equal(
			shadow.querySelector("[data-editor-resolved-image]")?.getAttribute("data-editor-resolved-image"),
			"/workspace/docs/assets/arch.svg",
		);
	});
	assert.deepEqual(requestedAssets, ["/workspace/docs/assets/arch.svg"]);
	fireEvent.click(link("#overview")!);
	assert.equal(view.state.selection.main.head, linkedMd.indexOf("## Overview"));
	fireEvent.click(link("./SPEC.md#L12")!);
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
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Close Editor" }],
			},
			serve: [
				machineDirectoryStandIn(),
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

async function openMarkdownEditor(
	initial: string,
	writable = true,
	filesNavigation = false,
	onSend?: Parameters<typeof sendStandIn>[1],
) {
	const part = EditorPane.part;
	const spot = { machine: testMachine, path: "/workspace/note.md" };
	const note = sidePaneId(part, editorPaneRoute.format(spot));
	const active = sidePaneId(part, editorPaneRoute.format({ ...spot, path: "/workspace/another.md" }));
	const { tabs, closed } = tabArea(active, [note]);
	let emit: ((value: { id: number }) => void) | undefined;
	let closeId = 0;
	let mtime = 1000;
	let saves = 0;
	let waitToSave: Promise<void> | undefined;
	let waitToResolve: Promise<void> | undefined;
	const resolutions: string[] = [];
	const opened: unknown[][] = [];
	const side: SessionSide = {
		area: "editor-files-fixture",
		open: (entry: unknown, data?: unknown, options?: unknown) => {
			const part = entry && typeof entry === "object" && "part" in entry ? entry.part : entry;
			opened.push([part, data, options]);
		},
	};
	let diskContent = initial;
	let diskSha = "sha256_frontmatter_1000";
	let status: ViewerStatus = { kind: "loading" };
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Frontmatter demo" }],
			},
			serve: [
				machineDirectoryStandIn(),
				...(onSend ? [sendStandIn(testSession, onSend)] : []),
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
									mtimeMs: mtime,
									sha256: diskSha,
									writable,
								}),
								resolveMarkdownTarget: async ({ path }) => {
									resolutions.push(path);
									await waitToResolve;
									return { machine: testMachine, resolvedPath: path, kind: "file" as const };
								},
								readMarkdownAsset: async ({ path }) => ({
									machine: testMachine,
									path,
									mime: "image/png",
									size: 0,
									base64: "",
								}),
								savePart: async () => ({ received: true as const }),
								saveFile: async ({ path, content, expectedSha256, expectedMtimeMs }) => {
									assert.equal(writable, true);
									assert.equal(path, spot.path);
									saves++;
									await waitToSave;
									if (expectedSha256 !== diskSha || expectedMtimeMs !== mtime) {
										return {
											ok: false as const,
											conflict: true as const,
											error: "Fixture changed on disk",
											remoteContent: diskContent,
											remoteSha256: diskSha,
											remoteMtimeMs: mtime,
										};
									}
									diskContent = content;
									mtime++;
									diskSha = `sha256_frontmatter_${mtime}`;
									return { ok: true as const, path, size: content.length, mtimeMs: mtime, sha256: diskSha };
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
	const onStatus = (st: ViewerStatus) => {
		status = st;
	};
	page.render(
		<TestSessionTabsProvider value={tabs}>
			{onSend ? (
				<StandaloneEditorSidePane piece={editorPaneRoute.format(spot)} />
			) : (
				<SessionSideProvider value={filesNavigation ? side : undefined}>
					<ViewerTestHarness closeKey={editorPaneKey(spot)} name="note.md" onStatus={onStatus} path={spot.path} />
				</SessionSideProvider>
			)}
			<EditorPaneCloseWatcher session={testSession} />
		</TestSessionTabsProvider>,
	);
	await waitFor(() => {
		if (!onSend) assert.equal(status.kind, "shown");
		assert.ok(document.querySelector("[data-editor-mode='live']") !== null);
	});
	await waitFor(() => assert.ok(document.querySelector("[data-editor-live-properties]") !== null));
	return {
		page,
		disk: () => diskContent,
		saves: () => saves,
		resolutions,
		opened,
		pauseResolutionUntil: (promise: Promise<void>) => {
			waitToResolve = promise;
		},
		remote: (content: string) => {
			diskContent = content;
			mtime++;
			diskSha = `sha256_frontmatter_${mtime}`;
		},
		pauseSaveUntil: (promise: Promise<void>) => {
			waitToSave = promise;
		},
		requestClose: async (removable: boolean) => {
			const expect = [...closed, removable ? [active, note] : [active]];
			await waitFor(() => assert.equal(Boolean(emit), true));
			emit!({ id: ++closeId });
			await waitFor(() => assert.deepEqual(closed, expect));
		},
	};
}

function propertyForm() {
	return document.querySelector<HTMLElement>("[data-editor-frontmatter-pending]")!;
}

function propertyInput(selector: string) {
	return propertyForm().querySelector<HTMLInputElement>(selector)!;
}

const editorStatus = () => document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status");
const saveButton = () => document.querySelector<HTMLButtonElement>("[data-editor-save] button")!;
const propertyAction = (key: string, action = "edit") =>
	document.querySelector<HTMLButtonElement>(`[data-editor-frontmatter-${action}="${key}"]`)!;

it("applies explicit property edits, preserves list and scalar tokens, then saves the exact draft", async () => {
	const initial = [
		"---",
		"title: 'Note' # title",
		"created: 2026-07-07",
		'updated: "2026-07-07T21:48:00.0020300+02:00"',
		"done: False",
		"link: https://example.com/note",
		"values: [true, \"true\", '', 10, true, ] # keep",
		"---",
		"",
		"# Heading",
		"",
	].join("\r\n");
	const { page, disk } = await openMarkdownEditor(initial);
	const { screen, user } = page;
	const apply = () => user.click(within(propertyForm()).getByRole("button", { name: "Apply" }));

	await user.click(propertyAction("done"));
	const box = within(propertyForm()).getByRole("checkbox", { name: "Edit done" });
	await user.tab();
	assert.equal(editorStatus(), "clean", "focus and blur never normalize False");
	await apply();
	assert.equal(editorStatus(), "clean", "applying an unchanged control is a no-op");
	assert.equal(document.activeElement === propertyAction("done"), true);
	await user.click(propertyAction("done"));
	await user.click(within(propertyForm()).getByRole("checkbox", { name: "Edit done" }));
	assert.equal(box.isConnected, false);
	await apply();

	// The URL itself edits on a plain click and remains an anchor for modified clicks.
	assert.equal(
		screen.getByRole("link", { name: "https://example.com/note" }).getAttribute("href"),
		"https://example.com/note",
	);
	await user.click(screen.getByRole("link", { name: "https://example.com/note" }));
	const url = propertyInput('[data-editor-frontmatter-input="scalar"]');
	assert.equal(url.value, "https://example.com/note");
	assert.ok(document.activeElement === url);
	await user.keyboard("{End}s{Enter}");
	await user.click(propertyAction("title", "rename"));
	const rename = propertyInput('[data-editor-frontmatter-input="rename"]');
	await user.clear(rename);
	await user.type(rename, "headline");
	await user.keyboard("{Enter}");
	await waitFor(() => assert.equal(Boolean(propertyAction("headline", "rename")), true));

	await user.click(propertyAction("updated"));
	const datetime = propertyInput('[type="datetime-local"]');
	assert.equal(datetime.value, "2026-07-07T21:48");
	fireEvent.input(datetime, { target: { value: "2026-08-02T10:30" } });
	await apply();

	const valuesAdd = propertyAction("values");
	await user.click(valuesAdd);
	const append = propertyInput('[data-editor-frontmatter-input="append"]');
	const pills = valuesAdd.parentElement;
	assert.ok(pills?.hasAttribute("data-editor-frontmatter-pills"));
	assert.ok(pills?.contains(append) && valuesAdd.hidden && document.activeElement === append);
	await user.type(append, "true, new");
	await apply();
	assert.equal(document.activeElement === valuesAdd && !valuesAdd.hidden, true);
	await user.click(propertyAction("1", "item-index"));
	await user.click(within(propertyForm()).getByRole("button", { name: "Cancel" }));
	assert.equal(document.activeElement === propertyAction("1", "item-index"), true);
	await user.click(propertyAction("1", "item-index"));
	await user.clear(propertyInput('[data-editor-frontmatter-input="item"]'));
	await user.keyboard("{Enter}");

	await user.click(screen.getByRole("button", { name: "Add property" }));
	await user.type(propertyInput("[data-editor-frontmatter-add-name]"), "aliases");
	const type = within(propertyForm()).getByRole("combobox", { name: "Property type" });
	await user.click(type);
	await screen.findByRole("option", { name: "List" });
	await user.keyboard("{Escape}");
	await waitFor(() => assert.equal(type.getAttribute("aria-expanded"), "false"));
	assert.ok(propertyForm()?.contains(type), "Escape closes the Dropdown without cancelling the form");
	assert.equal(propertyInput("[data-editor-frontmatter-add-name]").value, "aliases");
	await waitFor(() => assert.ok(document.activeElement === type));
	await user.keyboard("{Escape}");
	assert.ok(!propertyForm(), "A second Escape cancels the form when the Dropdown is closed");
	await user.click(screen.getByRole("button", { name: "Add property" }));
	await user.type(propertyInput("[data-editor-frontmatter-add-name]"), "aliases");
	await user.click(within(propertyForm()).getByRole("combobox", { name: "Property type" }));
	await user.click(await screen.findByRole("option", { name: "List" }));
	await user.type(propertyInput('[data-editor-frontmatter-input="add"]'), "one, two");
	await user.click(within(propertyForm()).getByRole("button", { name: "Add" }));
	await user.click(saveButton());
	await waitFor(() => assert.equal(editorStatus(), "clean"));
	assert.equal(
		disk(),
		initial
			.replace("title:", "headline:")
			.replace("example.com/note", "example.com/notes")
			.replace("False", "true")
			.replace("2026-07-07T21:48", "2026-08-02T10:30")
			.replace('true, "true",', "true, ")
			.replace("10, true, ]", '10, true, "true", new, ]')
			.replace("# keep\r\n---", "# keep\r\naliases:\r\n  - one\r\n  - two\r\n---"),
	);
	assert.deepEqual(page.errors, []);
});

it("protects unfinished edits in a background pane; Save, keyboard Save and Source refuse without losing input", async () => {
	const initial = "---\ntitle: Note\n---\n\nBody\n";
	const { page, disk, requestClose, saves, pauseSaveUntil } = await openMarkdownEditor(initial);
	const { screen, user } = page;
	await user.click(propertyAction("title"));
	const input = propertyInput('[data-editor-frontmatter-input="scalar"]');
	await user.clear(input);
	await user.type(input, "New note");
	await requestClose(false);
	assert.equal(editorStatus(), "clean");
	assert.equal(saveButton().disabled, false);
	for (const action of [
		async () => user.keyboard("{Control>}s{/Control}"),
		async () => user.click(saveButton()),
		async () => user.click(screen.getByRole("button", { name: "Revert" })),
		async () => user.click(document.querySelector<HTMLButtonElement>("[data-editor-mode='source']")!),
	]) {
		await action();
		assert.match(propertyForm().textContent ?? "", /Apply or cancel the open property edit first/);
		assert.equal(input.value, "New note");
		assert.equal(document.activeElement === input, true);
		assert.equal(saves(), 0);
	}
	assert.equal(disk(), initial);
	await user.keyboard("{Enter}");
	await waitFor(() => assert.equal(editorStatus(), "dirty"));
	await requestClose(false);
	const finish = Promise.withResolvers<void>();
	pauseSaveUntil(finish.promise);
	try {
		await user.click(saveButton());
		await waitFor(() => assert.equal(saves(), 1));
		// Elanor keeps a pending button focusable but refuses further submissions.
		assert.equal(saveButton().getAttribute("aria-busy"), "true");
		assert.equal(saveButton().getAttribute("aria-disabled"), "true");
		await user.click(saveButton());
		await user.keyboard("{Control>}s{/Control}");
		assert.equal(saves(), 1);
		await requestClose(false);
	} finally {
		finish.resolve();
	}
	await waitFor(() => assert.equal(editorStatus(), "clean"));
	assert.equal(disk(), initial.replace("title: Note", "title: New note"));
	await requestClose(true);
	assert.deepEqual(page.errors, []);
});

it("does not replace a Files tab on relative-link navigation while a property, draft, or save is unfinished", async () => {
	const initial = "---\ntitle: Note\n---\n\nRead the [guide](./guide.md).\n";
	const { page, disk, saves, resolutions, opened, pauseResolutionUntil, pauseSaveUntil } = await openMarkdownEditor(
		initial,
		true,
		true,
	);
	const { user, screen } = page;
	const path = "/workspace/guide.md";
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const guide = () => shadow.querySelector<HTMLAnchorElement>('[data-editor-local-href="./guide.md"]')!;
	await waitFor(() => assert.ok(guide()));
	const clickGuide = async () => {
		const link = guide();
		link.scrollIntoView({ block: "nearest", inline: "nearest" });
		const { left, top, width, height } = link.getBoundingClientRect();
		const point = { x: left + width / 2, y: top + height / 2 };
		// The document's hit test returns the shadow host. Check the actual target inside it.
		assert.ok(link.contains(shadow.elementFromPoint(point.x, point.y)));
		await user.mouse.move(point);
		await user.mouse.down();
		await user.mouse.up();
	};

	const resolve = Promise.withResolvers<void>();
	pauseResolutionUntil(resolve.promise);
	let input: HTMLInputElement;
	try {
		await clickGuide();
		await waitFor(() => assert.deepEqual(resolutions, [path]));
		await user.click(propertyAction("title"));
		input = propertyInput('[data-editor-frontmatter-input="scalar"]');
		assert.ok(document.activeElement === input);
		await user.keyboard("{End} draft");
	} finally {
		resolve.resolve();
	}
	await waitFor(() => assert.match(propertyForm().textContent ?? "", /Apply or cancel the open property edit/));
	assert.equal(input.value, "Note draft");
	assert.equal(document.activeElement === input, true);
	assert.deepEqual(opened, []);

	await clickGuide();
	assert.equal(input.value, "Note draft");
	assert.equal(document.activeElement === input, true);
	assert.deepEqual(resolutions, [path]);
	await user.keyboard("{Enter}");
	await waitFor(() => assert.equal(editorStatus(), "dirty"));
	await clickGuide();
	await waitFor(() => assert.match(screen.getByRole("alert").textContent ?? "", /Save or revert your changes/));
	assert.deepEqual(resolutions, [path]);
	assert.deepEqual(opened, []);
	assert.equal(disk(), initial);

	const save = Promise.withResolvers<void>();
	pauseSaveUntil(save.promise);
	try {
		await user.click(saveButton());
		await waitFor(() => assert.equal(saves(), 1));
		await clickGuide();
		await waitFor(() => assert.match(screen.getByRole("alert").textContent ?? "", /Wait for the save to finish/));
		assert.deepEqual(resolutions, [path]);
		assert.deepEqual(opened, []);
	} finally {
		save.resolve();
	}
	await waitFor(() => assert.equal(editorStatus(), "clean"));
	await clickGuide();
	await waitFor(() => assert.equal(opened.length, 1));
	assert.deepEqual(opened, [[FilePane.part, { machine: testMachine, path }, { pending: true }]]);
	assert.deepEqual(resolutions, [path, path]);
	assert.deepEqual(resolutions, [path, path]);
	assert.equal(disk(), initial.replace("title: Note", "title: Note draft"));
	assert.deepEqual(page.errors, []);
});

it("refuses invalid native input, protects it from conflict actions, and removes an emptied number only on submission", async () => {
	const initial = "---\ntitle: Note\nrating: +4.50 # score\n---\n";
	const { page, disk, remote, saves, requestClose } = await openMarkdownEditor(initial);
	const { user, screen } = page;
	await user.click(propertyAction("title"));
	assert.ok(document.activeElement === propertyInput('[data-editor-frontmatter-input="scalar"]'));
	await user.keyboard("{End} two{Enter}");
	const newer = initial.replace("title: Note", "title: Remote");
	remote(newer);
	await user.click(saveButton());
	await waitFor(() => assert.ok(document.querySelector("[data-editor-conflict]") !== null));

	await user.click(propertyAction("rating"));
	const rating = propertyInput('[type="number"]');
	rating.setCustomValidity("Partial number");
	fireEvent.input(rating, { target: { value: "" } });
	const apply = () => user.click(within(propertyForm()).getByRole("button", { name: "Apply" }));
	await apply();
	assert.match(propertyForm().textContent ?? "", /complete, valid value/);
	await user.click(screen.getByRole("button", { name: "Reload disk" }));
	await user.click(screen.getByRole("button", { name: "Overwrite remote" }));
	assert.match(propertyForm().textContent ?? "", /complete, valid value/);
	assert.match(propertyForm().textContent ?? "", /Apply or cancel/);
	assert.equal(document.activeElement === rating, true);
	assert.equal(saves(), 1);
	assert.equal(disk(), newer);
	await requestClose(false);
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: "Reload disk" }));
	await waitFor(() => assert.equal(editorStatus(), "clean"));
	assert.match(document.querySelector("[data-editor-frontmatter]")?.textContent ?? "", /Remote/);

	await user.click(propertyAction("rating"));
	await user.clear(propertyInput('[type="number"]'));
	assert.equal(editorStatus(), "clean");
	await user.keyboard("{Enter}");
	assert.equal(editorStatus(), "dirty");
	await user.click(saveButton());
	await waitFor(() => assert.equal(editorStatus(), "clean"));
	assert.equal(disk(), newer.replace("rating: +4.50 # score\n", ""));
	assert.deepEqual(page.errors, []);
});

it("keeps properties readable without write access", async () => {
	const { page, saves } = await openMarkdownEditor("---\ndone: true\nlink: https://example.com/note\n---\n", false);
	assert.equal(editorStatus(), "readonly");
	assert.equal(Boolean(saveButton()), false);
	assert.equal(Boolean(propertyAction("done")), false);
	assert.equal(page.screen.getByRole("checkbox", { name: "done" }).getAttribute("aria-checked"), "true");
	assert.equal(Boolean(page.screen.getByRole("link", { name: "https://example.com/note" })), true);
	assert.equal(saves(), 0);
});

it("adds a property to a Markdown file without frontmatter and refuses complex frontmatter", async () => {
	const { page: activePage, disk } = await openMarkdownEditor("# Heading\n\nBody\n");
	await activePage.user.click(activePage.screen.getByRole("button", { name: "Add property" }));
	const nameInput = await waitFor(() => {
		const input = document.querySelector<HTMLInputElement>("[data-editor-frontmatter-add-name]");
		assert.ok(input !== null);
		return input;
	});
	await activePage.user.type(nameInput, "status");
	await activePage.user.keyboard("{Enter}");
	const valueInput = document.querySelector<HTMLInputElement>(
		'[data-editor-frontmatter-add-form] [data-editor-frontmatter-input="add"]',
	)!;
	assert.ok(document.activeElement === valueInput);
	await activePage.user.keyboard("draft{Enter}");
	await waitFor(() => assert.ok(document.querySelector('[data-editor-frontmatter-edit="status"]') !== null));
	await activePage.user.click(document.querySelector<HTMLButtonElement>("[data-editor-save] button")!);
	await waitFor(() =>
		assert.equal(document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status"), "clean"),
	);
	assert.equal(disk(), "---\nstatus: draft\n---\n\n# Heading\n\nBody\n");
	assert.deepEqual(activePage.errors, []);
});

it("shows a notice instead of property editing for complex frontmatter", async () => {
	const { page: activePage } = await openMarkdownEditor("---\nauthor:\n  name: Ada\n---\n\n# Heading\n");
	await waitFor(() => {
		const notice = document.querySelector("[data-editor-frontmatter-notice]");
		assert.ok(notice !== null);
		assert.match(notice.textContent ?? "", /too complex to edit as properties/);
		assert.ok(document.querySelector("[data-editor-frontmatter-add]") === null);
		assert.ok(document.querySelector("[data-editor-frontmatter-edit]") === null);
	});
	assert.deepEqual(activePage.errors, []);
});

it("edits properties and body in Live preview without losing source, selection or history", async () => {
	const source = "---\r\ntitle: Note\r\ndue: 2026-12-26\r\n---\r\n\r\nBody\r\n";
	const { page, disk } = await openMarkdownEditor(source);
	const { user, screen } = page;
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const view = EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!)!;
	const mode = (name: string) => screen.getByRole("button", { name });
	const start = source.indexOf("Body");
	view.dispatch({ changes: { from: 0, to: start, insert: "" } });
	assert.equal(view.state.doc.toString(), source, "an edit cannot delete hidden YAML");
	view.dispatch({ changes: { from: start + 4, insert: " text" }, selection: { anchor: start, head: start + 4 } });
	await waitFor(() => assert.equal(editorStatus(), "dirty"));
	await user.click(propertyAction("due", "icon"));
	assert.ok(view.state.readOnly, "body pauses while a property form owns the draft");
	const date = propertyInput('[type="date"]');
	assert.equal(date.value, "2026-12-26");
	fireEvent.input(date, { target: { value: "2026-12-28" } });
	await user.click(mode("Source"));
	assert.equal(document.activeElement === date, true);
	assert.equal(mode("Live preview").getAttribute("aria-pressed"), "true");
	await user.click(mode("Apply"));
	assert.equal(document.activeElement === propertyAction("due", "icon"), true);
	assert.equal(view.state.readOnly, false);
	const next = source.replace("Body", "Body text").replace("12-26", "12-28");
	assert.equal(view.state.doc.toString(), next);
	assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), "Body");
	await user.click(mode("Properties"));
	assert.equal(mode("Properties").getAttribute("aria-expanded"), "false");
	await user.click(mode("Source"));
	await waitFor(() => assert.ok(shadow.querySelector(".cm-md-fm-yaml-line") !== null));
	assert.equal(view.state.doc.toString(), next);
	assert.ok(!document.querySelector("[data-editor-frontmatter-structured]"));
	await user.click(mode("Live preview"));
	assert.ok(EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!) === view);
	assert.equal(undo(view), true);
	await waitFor(() => assert.equal(view.state.doc.toString(), next.replace("12-28", "12-26")));
	assert.equal(redo(view), true);
	await user.click(saveButton());
	await waitFor(() => assert.equal(disk(), next));
	assert.deepEqual(page.errors, []);
});

it("edits a tag directly and removes empty fields only on submission", async () => {
	const initial = "---\ntitle: Note\ndue: 2026-12-26\ndone: false\ntags: [one, two]\nempty: ''\n---\n\nBody";
	const { page, disk } = await openMarkdownEditor(initial);
	const { user, screen } = page;
	assert.ok(!document.querySelector("[data-editor-frontmatter-remove], [data-editor-frontmatter-remove-item]"));
	assert.ok(!screen.queryByText("Edit"));
	await user.click(screen.getByText("two").closest("button")!);
	const item = propertyInput('[data-editor-frontmatter-input="item"]');
	await user.clear(item);
	await user.type(item, "three");
	await user.keyboard("{Enter}");
	await user.click(screen.getByText("one").closest("button")!);
	await user.clear(propertyInput("input"));
	await user.keyboard("{Enter}");
	assert.ok(screen.getByText("three"));
	await user.click(screen.getByText("three").closest("button")!);
	await user.clear(propertyInput("input"));
	await user.keyboard("{Enter}");
	assert.ok(!propertyAction("tags", "rename"));
	await user.click(screen.getByText("Note").closest("button")!);
	await user.clear(propertyInput("input"));
	await user.keyboard("{Escape}");
	assert.ok(screen.getByText("Note"));
	await user.click(propertyAction("empty"));
	await user.keyboard("{Enter}");
	assert.ok(propertyAction("empty"), "an untouched empty string is preserved");
	for (const [key, action] of [
		["title", "edit"],
		["due", "edit"],
		["done", "rename"],
	] as const) {
		await user.click(propertyAction(key, action));
		const input = propertyInput("input");
		// Clearing a date's native segments independently can leave a partial value.
		if (input.type === "date") fireEvent.input(input, { target: { value: "" } });
		else await user.clear(input);
		assert.equal(input.value, "");
		await user.keyboard("{Enter}");
		assert.ok(!propertyAction(key, "rename"));
	}
	assert.equal(disk(), initial);
	await user.click(saveButton());
	await waitFor(() => assert.equal(disk(), "---\nempty: ''\n---\n\nBody"));
	assert.deepEqual(page.errors, []);
});

const tableNote =
	"---\r\ntitle: Note\r\n---\r\n\r\nBefore\r\n\r\n| Name | Qty |\r\n| --- | ---: |\r\n| **Tea** | 2 |\r\n\r\nAfter\r\n";
it("edits PiClaw tables in Live preview and preserves the source and undo history", async () => {
	const { page, disk } = await openMarkdownEditor(tableNote);
	const { screen, user } = page;
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const view = EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!)!;
	const cell = (row: number, col: number) =>
		shadow.querySelector<HTMLInputElement>(`[data-table-editor] input[data-row="${row}"][data-col="${col}"]`)!;
	const button = (key: string) => shadow.querySelector<HTMLButtonElement>(`[data-action="${key}"]`)!;
	assert.ok(cell(1, 0));
	assert.equal(shadow.querySelector("td strong")?.textContent, "Tea");
	const input = cell(1, 0);
	input.focus();
	fireEvent.compositionStart(input);
	fireEvent.input(input, { target: { value: "A" }, isComposing: true });
	assert.equal(view.state.doc.toString(), tableNote);
	fireEvent.compositionEnd(input);
	input.setSelectionRange(1, 1);
	const clipboardData = new DataTransfer();
	clipboardData.setData("text/plain", "|B\nC");
	fireEvent(input, new ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData }));
	assert.equal(input.value, "A|B C");
	assert.equal(input.selectionStart, 5);
	fireEvent.input(input, { target: { value: "A|B" } });
	const changed = tableNote.replace("**Tea**", "A\\|B");
	assert.equal(view.state.doc.toString(), changed);
	assert.ok(input.isConnected && shadow.activeElement === input, "typing keeps the same focused input");
	handledKey(input);
	assert.ok(shadow.activeElement === input, "a handled Escape cannot move focus out of the cell");
	fireEvent.keyDown(input, { key: "Tab" });
	assert.ok(shadow.activeElement === cell(1, 1));
	fireEvent.keyDown(cell(1, 1), { key: "Tab", shiftKey: true });
	assert.ok(shadow.activeElement === input);
	fireEvent.keyDown(input, { key: "Enter" });
	fireEvent.keyDown(cell(1, 1), { key: "Tab" });
	assert.ok(shadow.activeElement === cell(2, 0));
	fireEvent.click(button("tableCenter"));
	assert.match(view.state.doc.toString(), /\| :---: \| ---: \|/);
	fireEvent.click(button("tableInsertColumn"));
	assert.equal(cell(0, 1).value, "Column 2");
	fireEvent.click(button("tableDeleteColumn"));
	fireEvent.click(button("tableDeleteRow"));
	fireEvent.click(button("tableLeft"));
	assert.equal(view.state.doc.toString(), changed);
	await user.click(propertyAction("title"));
	assert.ok(!cell(1, 0), "property input locks table editing");
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: "Source" }));
	assert.ok(!shadow.querySelector("[data-table-editor]"));
	assert.equal(view.state.doc.toString(), changed);
	await user.click(screen.getByRole("button", { name: "Live preview" }));
	assert.equal(cell(1, 0).value, "A|B");
	fireEvent.input(cell(1, 1), { target: { value: "3" } });
	assert.equal(undo(view), true);
	assert.equal(cell(1, 1).value, "2");
	assert.equal(redo(view), true);
	assert.equal(cell(1, 1).value, "3");
	cell(1, 1).focus();
	fireEvent.keyDown(cell(1, 1), { key: "s", ctrlKey: true, composed: true });
	await waitFor(() => assert.equal(disk(), changed.replace("| 2 |", "| 3 |")));
	assert.deepEqual(page.errors, []);
});

it("shares raw Live preview selections without hidden properties, select-all or credential text", async () => {
	const hidden = "title: Private fixture property";
	const decorated = "**Bold** and [public label](https://example.test/public)";
	const credential = "[another label](https://example.test/path?token=fixture-only)";
	const initial = ["---", hidden, "---", "", decorated, "", credential, "", "Tail"].join("\n");
	const submissions: unknown[] = [];
	const { page, disk, saves } = await openMarkdownEditor(initial, true, false, (message) => {
		submissions.push(message);
	});
	const { screen, user } = page;
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const view = EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!)!;
	const share = await screen.findByRole("button", { name: "Send to Agent" });
	const preview = () => document.querySelector("[data-pane-send-preview]")?.textContent;
	const reference = "File: /workspace/note.md";
	const check = async (text: string) => {
		await user.click(share);
		await waitFor(() => assert.equal(preview(), text));
		await user.keyboard("{Escape}");
		await waitFor(() => assert.equal(preview(), undefined));
	};
	const selectLine = (number: number) => {
		const line = view.state.doc.line(number);
		view.dispatch({ selection: { anchor: line.from, head: line.to } });
	};

	assert.ok(screen.getByText("Private fixture property"));
	assert.ok(shadow.querySelector('.cm-md-link[href="https://example.test/public"]'));
	selectLine(5);
	await check(`${reference}\nSelected text on line 5:\n${decorated}`);
	selectLine(7);
	await check(reference);

	view.focus();
	await user.keyboard("{Control>}a{/Control}");
	assert.equal(view.state.selection.main.from, view.state.doc.line(4).from);
	assert.equal(view.state.selection.main.to, view.state.doc.length);
	await check(reference);

	// A selection from before the live body floor can also come from a programmatic update.
	const bodyEnd = view.state.doc.line(5).to;
	view.dispatch({ selection: { anchor: bodyEnd, head: 0 }, filter: false });
	await check(`${reference}\nSelected text on lines 4–5:\n\n${decorated}`);
	view.dispatch({ selection: { anchor: 4, head: view.state.doc.line(2).to }, filter: false });
	await check(reference);

	const long = `${"a".repeat(1199)}🚀 beyond the cap`;
	const line = view.state.doc.line(5);
	view.dispatch({ changes: { from: line.from, to: line.to, insert: long } });
	await waitFor(() => assert.ok(document.querySelector('[data-editor-status="dirty"]')));
	selectLine(5);
	await check(
		`${reference}\nThis selection may include unsaved edits.\nSelected text on line 5:\n${"a".repeat(1199)}\nSelection shortened.`,
	);

	await user.click(screen.getByRole("button", { name: "Source" }));
	selectLine(2);
	await check(`${reference}\nThis selection may include unsaved edits.\nSelected text on line 2:\n${hidden}`);
	assert.deepEqual(submissions, []);
	assert.equal(disk(), initial);
	assert.equal(saves(), 0);
	assert.deepEqual(page.errors, []);
});

it("uses only the focused table cell selection and keeps the reviewed snapshot through theme changes", async () => {
	const sent: string[] = [];
	const { page } = await openMarkdownEditor(
		tableNote.replace("**Tea**", "before **Tea** after"),
		true,
		false,
		(message, conversation) => {
			assert.equal(conversation, ROOT_CONVERSATION);
			assert.equal(message.to, "agent");
			sent.push(String(message.parts[0]));
		},
	);
	const { screen, user } = page;
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const view = EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!)!;
	const input = () => shadow.querySelector<HTMLInputElement>('[data-table-editor] input[data-row="1"][data-col="0"]')!;
	const share = await screen.findByRole("button", { name: "Send to Agent" });
	const preview = () => document.querySelector("[data-pane-send-preview]")?.textContent;
	const reference = "File: /workspace/note.md";
	const excerpt = `${reference}\nSelected text on line 9:\n**Tea**`;
	const close = async () => {
		await user.keyboard("{Escape}");
		await waitFor(() => assert.equal(preview(), undefined));
		await waitFor(() => assert.equal(document.activeElement === share, true));
	};
	for (const viewport of [DESKTOP, PHONE]) {
		await page.behavior.setViewport(viewport, "light");
		const before = view.state.doc.line(5);
		view.focus();
		view.dispatch({ selection: { anchor: before.from, head: before.to } });
		if (viewport === DESKTOP) {
			const cell = input().closest("td")!;
			fireEvent.mouseDown(cell, { button: 0 });
			fireEvent.click(cell);
		} else {
			input().focus();
		}
		assert.equal(shadow.activeElement === input(), true);
		assert.equal(view.state.selection.main.empty, true, "moving to a cell clears the document selection");
		input().setSelectionRange(3, 3);
		await user.click(share);
		await waitFor(() => assert.equal(preview(), reference));
		await close();

		input().focus();
		input().setSelectionRange(7, 14);
		await user.click(share);
		await waitFor(() => assert.equal(preview(), excerpt));
		const note = screen.getByLabelText<HTMLTextAreaElement>("Optional note");
		await user.type(note, "Keep the wording");
		await page.behavior.setViewport(viewport, "dark");
		assert.equal(document.activeElement === note, true);
		assert.equal(note.value, "Keep the wording");
		assert.equal(preview(), excerpt);
		await close();

		await user.keyboard("{Enter}");
		await waitFor(() => assert.equal(preview(), reference));
		assert.equal(screen.getByLabelText<HTMLTextAreaElement>("Optional note").value, "");
		await close();
	}
	assert.equal(sent.length, 0);
	input().focus();
	input().setSelectionRange(7, 14);
	await user.click(share);
	await waitFor(() => assert.equal(preview(), excerpt));
	await user.click(screen.getByRole("button", { name: /^Send$/ }));
	await waitFor(() => assert.equal(sent.length, 1));
	assert.deepEqual(JSON.parse(sent[0]!.split("\n")[1]!), { source: "Editor", context: excerpt });
	assert.deepEqual(page.errors, []);
});

for (const interaction of ["toolbar", "right-click", "read-only"] as const) {
	it(`does not share a stale body selection after ${interaction} table interaction`, async () => {
		const { page } = await openMarkdownEditor(tableNote, interaction !== "read-only", false, () => {
			assert.fail("The preview must not submit anything");
		});
		const { screen, user } = page;
		const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
		const view = EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!)!;
		const table = shadow.querySelector<HTMLElement>("[data-table-editor]")!;
		const cell = table.querySelector<HTMLTableCellElement>("td")!;
		const toolbarButton = table.querySelector<HTMLButtonElement>('[data-action="tableInsertRow"]');
		const selectBody = () => {
			const before = view.state.doc.line(5);
			view.dispatch({ selection: { anchor: before.from, head: before.to } });
			assert.equal(view.state.selection.main.empty, false);
		};
		const share = await screen.findByRole("button", { name: "Send to Agent" });
		const preview = () => document.querySelector("[data-pane-send-preview]")?.textContent;
		const checkReference = async () => {
			await user.click(share);
			await waitFor(() => assert.equal(preview(), "File: /workspace/note.md"));
			await user.keyboard("{Escape}");
			await waitFor(() => assert.equal(preview(), undefined));
		};
		view.focus();
		selectBody();
		if (interaction === "toolbar") {
			assert.ok(toolbarButton);
			fireEvent.mouseDown(toolbarButton, { button: 0 });
			assert.equal(view.state.selection.main.empty, true, "toolbar press clears the document selection");
			selectBody();
			toolbarButton.focus();
			assert.equal(shadow.activeElement === toolbarButton, true);
			assert.equal(view.state.selection.main.empty, true, "toolbar focus clears the document selection");
			// Even a new programmatic body selection must not win while the toolbar owns focus.
			selectBody();
			assert.equal(shadow.activeElement === toolbarButton, true);
		} else if (interaction === "right-click") {
			fireEvent.mouseDown(cell, { button: 2 });
			assert.equal(view.state.selection.main.empty, true, "right-click clears the document selection");
			fireEvent.contextMenu(cell);
			assert.equal(shadow.activeElement === toolbarButton, true);
		} else {
			assert.ok(table.hasAttribute("data-readonly"));
			assert.equal(table.querySelectorAll("input, button").length, 0);
			fireEvent.mouseDown(cell, { button: 0 });
			fireEvent.click(cell);
			assert.equal(view.state.selection.main.empty, true, "read-only table clears the document selection");
		}
		await checkReference();
		assert.deepEqual(page.errors, []);
	});
}

it("refreshes tables after delimiter, fence and parser changes", async () => {
	await openMarkdownEditor("");
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const view = EditorView.findFromDOM(shadow.querySelector<HTMLElement>(".cm-content")!)!;
	await assertTableParsing(view);
});

it("normalises indented CRLF tables on edit without doubling CR", async () => {
	const original = "   | A | B |\r\n   | --- | --- |\r\n   | x | y |\r\n\r\nMore\r\n";
	const { page, disk } = await openMarkdownEditor(original);
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	const cell = shadow.querySelector<HTMLInputElement>('[data-table-editor] input[data-row="1"][data-col="0"]')!;
	assert.ok(cell);
	cell.focus();
	fireEvent.input(cell, { target: { value: "new" } });
	fireEvent.keyDown(cell, { key: "s", ctrlKey: true, composed: true });
	await waitFor(() => assert.equal(disk(), "| A | B |\r\n| --- | --- |\r\n| new | y |\r\n\r\nMore\r\n"));
	assert.deepEqual(page.errors, []);
});

it("keeps tables read-only without Use and ignores fenced examples", async () => {
	const { page } = await openMarkdownEditor(
		`${tableNote}\n\n\`\`\`md\n| X | Y |\n| --- | --- |\n| 1 | 2 |\n\`\`\`\n`,
		false,
	);
	const shadow = document.querySelector<HTMLElement>("[data-editor-cm]")!.shadowRoot!;
	assert.equal(shadow.querySelectorAll("[data-table-editor]").length, 1);
	assert.ok(!shadow.querySelector("[data-table-editor] :is(button,input)"));
	assert.deepEqual(page.errors, []);
});

for (const surface of ["Files", "Editor"])
	it(`offers Copilot only in the active writable ${surface} source and preserves undo`, async () => {
		const path = "/workspace/feature.ts";
		const events: string[] = [];
		const late = Promise.withResolvers<void>();
		const retirement = Promise.withResolvers<void>();
		let deviceStatus: ((value: Status) => void) | undefined;
		const page = await fixturePage(
			{
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Root",
					children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Synthetic" }],
				},
				preferences: [[EditorCopilotPreference, true]],
				serve: [
					machineDirectoryStandIn(),
					sendStandIn(testSession),
					{
						serve(host) {
							const unused = async () => {
								throw new Error("unexpected operation");
							};
							host.serve(
								EditorService,
								() => ({
									findFiles: async () => ({
										machine: testMachine,
										rootFolder: "/workspace",
										items: [],
										truncated: false,
									}),
									resolveMarkdownTarget: async () => ({
										machine: testMachine,
										resolvedPath: path,
										kind: "file" as const,
									}),
									readMarkdownAsset: unused,
									savePart: async () => ({ received: true as const }),
									saveFile: unused,
									readFile: async () => ({
										machine: testMachine,
										path,
										content: "foo",
										size: 3,
										mtimeMs: 123,
										sha256: "sha256_fixture_01234",
										writable: true,
									}),
								}),
								{ admit: () => constant(allow({})) },
							);
							host.serve(
								Copilot,
								(params, _principal, _admitted, self) => {
									const status = self.writable<Status>({ kind: "ready" });
									deviceStatus = (value) => status.set(value);
									assert.equal(params.machine, testMachine);
									assert.equal(params.workspace, testSession);
									assert.equal(params.path, path);
									return {
										status: self.derive([status], ([value]) => value),
										notice: constant(""),
										control: async ({ action }) => {
											assert.equal(action, "signOut");
											const retry = status.value.kind === "signOutFailed";
											status.set({ kind: "signingOut" });
											await retirement.promise;
											status.set({ kind: retry ? "idle" : "signOutFailed" });
											return null;
										},
										suggest: async ({ source, cursor }) => {
											events.push("asked");
											if (source.endsWith("?")) await late.promise;
											return {
												id: 1,
												from: cursor,
												to: cursor,
												text: source.endsWith("!") ? "ignored" : "ar\nnext",
											};
										},
										feedback: async ({ event }) => {
											events.push(event);
											return null;
										},
									};
								},
								{ admit: () => constant(allow({ person: ids.person("reader") })) },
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
			surface === "Files" ? (
				<ViewerTestHarness path={path} name="feature.ts" onStatus={NOOP} />
			) : (
				<StandaloneEditorSidePane piece={editorPaneRoute.format({ machine: testMachine, path })} />
			),
		);
		await waitFor(() => assert.ok(document.querySelector("[data-editor-copilot]"), "Copilot toolbar"), {
			timeout: 4000,
		});
		const cm = await waitFor(() => {
			const content = document
				.querySelector("[data-editor-cm]")
				?.shadowRoot?.querySelector<HTMLElement>(".cm-content");
			assert.ok(content);
			const view = EditorView.findFromDOM(content);
			assert.ok(view);
			return view;
		});
		const ghost = () => cm.dom.querySelector(".cm-copilot")?.textContent;
		const type = (insert: string) => {
			cm.focus();
			const from = cm.state.doc.length;
			cm.dispatch({
				changes: { from, insert },
				selection: { anchor: from + insert.length },
				userEvent: "input.type",
			});
		};
		type("b");
		await waitFor(() => assert.equal(ghost(), "ar\nnext"), { timeout: 3000 });
		assert.equal(cm.state.doc.toString(), "foob");
		const bar = document.querySelector<HTMLElement>("[data-editor-bar]")!;
		for (const width of [390, 640])
			for (const scheme of ["dark", "light"] as const) {
				bar.parentElement!.style.width = `${width}px`;
				bar.parentElement!.style.flex = "none";
				await page.behavior.setViewport(width === 390 ? PHONE : DESKTOP, scheme);
				assert.equal(cm.hasFocus, true);
				assert.equal(ghost(), "ar\nnext");
				assert.ok(bar.scrollWidth <= bar.clientWidth + 1);
			}
		fireEvent.keyDown(cm.contentDOM, { key: "Tab", code: "Tab", keyCode: 9 });
		await waitFor(() => assert.deepEqual(events, ["asked", "shown", "accepted"]));
		assert.equal(cm.state.doc.toString(), "foobar\nnext");
		assert.ok(undo(cm));
		assert.equal(cm.state.doc.toString(), "foob");
		type("!");
		await waitFor(() => assert.equal(ghost(), "ignored"));
		fireEvent.keyDown(cm.contentDOM, { key: "Escape", code: "Escape", keyCode: 27 });
		assert.equal(ghost(), undefined);
		type("x");
		cm.dispatch({ selection: { anchor: 0 } });
		await new Promise((r) => setTimeout(r, 400));
		assert.equal(ghost(), undefined);
		assert.equal(events.filter((x) => x === "asked").length, 2);
		type("?");
		await waitFor(() => assert.equal(events.filter((x) => x === "asked").length, 3));
		cm.dispatch({ selection: { anchor: 0 } });
		late.resolve();
		await new Promise((r) => setTimeout(r, 80));
		assert.equal(ghost(), undefined);
		if (surface === "Files") {
			await page.behavior.setPreference(EditorVimPreference, true);
			await waitFor(() => assert.ok(getCM(cm)?.state.vim));
			type("n");
			await new Promise((r) => setTimeout(r, 360));
			assert.equal(ghost(), undefined);
			fireEvent.keyDown(cm.contentDOM, { key: "i", code: "KeyI", keyCode: 73 });
			await waitFor(() => assert.ok(getCM(cm)?.state.vim?.insertMode));
			type("b");
			await waitFor(() => assert.equal(ghost(), "ar\nnext"));
			fireEvent.keyDown(cm.contentDOM, { key: "Tab", code: "Tab", keyCode: 9 });
			assert.ok(cm.state.doc.toString().endsWith("bar\nnext"));
			type("!");
			await waitFor(() => assert.equal(ghost(), "ignored"));
			fireEvent.keyDown(cm.contentDOM, { key: "Escape", code: "Escape", keyCode: 27 });
			assert.equal(ghost(), undefined);
			assert.equal(getCM(cm)?.state.vim?.insertMode, false);
		} else {
			type("b");
			await waitFor(() => assert.equal(ghost(), "ar\nnext"));
			const button = () => document.querySelector<HTMLButtonElement>("[data-editor-copilot] button")!;
			fireEvent.click(button());
			await waitFor(() => assert.equal(ghost(), undefined));
			retirement.resolve();
			await waitFor(() => assert.match(button().textContent ?? "", /sign-out incomplete/));
			fireEvent.click(button());
			await waitFor(() => assert.equal(button().textContent, "Copilot"));
		}
		if (surface !== "Files") {
			assert.ok(deviceStatus);
			deviceStatus({ kind: "device", code: "FIXTURE-AUTH-CODE" });
			const code = await page.screen.findByText(/FIXTURE-AUTH-CODE/);
			const confirm = code.parentElement!.querySelector("button")!;
			confirm.focus();
			for (const width of [390, 640])
				for (const scheme of ["light", "dark"] as const) {
					bar.parentElement!.style.width = `${width}px`;
					await page.behavior.setViewport({ width, height: 850, phone: width === 390 }, scheme);
					assert.ok(bar.scrollWidth <= bar.clientWidth + 1);
					assert.ok(document.activeElement === confirm);
				}
		}
		await page.behavior.setPreference(EditorCopilotPreference, false);
		await waitFor(() => assert.ok(!document.querySelector("[data-editor-copilot]")));
		assert.deepEqual(page.errors, []);
	});

it("binds identical Files paths to their own machine and workspace, never to a sibling or the page URL", async () => {
	const path = "/workspace/feature.ts";
	const other = ids.thing("second", Machine);
	const elsewhere = ids.session("second-session");
	const pane = (machine: string) => sidePaneId(FilePane.part, [machine, ...pathSegments(path)]);
	const reads: string[] = [];
	const requested: string[] = [];
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [testSession, elsewhere].map((workspace) => ({
					workspace,
					kind: ids.kind("pi.sessions.session"),
					name: "Fixture",
				})),
			},
			preferences: [[EditorCopilotPreference, true]],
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
			serve: [
				machineDirectoryStandIn(),
				{
					serve(host) {
						const unused = async () => {
							throw new Error("unexpected operation");
						};
						host.serve(
							EditorService,
							() => ({
								findFiles: unused,
								resolveMarkdownTarget: unused,
								savePart: async () => ({ received: true as const }),
								saveFile: unused,
								readMarkdownAsset: unused,
								readFile: async ({ workspace, machine, path }) => {
									assert.ok(machine);
									reads.push(`${workspace}/${machine}`);
									return {
										machine,
										path,
										content: machine === other ? "second" : "first",
										size: 6,
										mtimeMs: 123,
										sha256: "sha256_fixture_01234",
										writable: true,
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							Copilot,
							({ workspace, machine }) => ({
								status: constant({ kind: "ready" as const }),
								notice: constant(""),
								control: async () => null,
								feedback: async () => null,
								suggest: async ({ source, cursor }) => {
									requested.push(`${workspace}/${machine}/${source}`);
									if (source.includes("\r\n"))
										return { id: 3, from: cursor, to: cursor, text: "more\r\nnext" };
									return null;
								},
							}),
							{ admit: () => constant(allow({ person: ids.person("reader") })) },
						);
					},
				},
			],
		},
		context,
	);
	window.history.replaceState(
		null,
		"",
		`/s/123~side/pi.files.file/${testMachine}${path}~side/pi.files.file/${other}${path}`,
	);
	page.render(
		<>
			<ViewerTestHarness path={path} name="feature.ts" onStatus={NOOP} />
			<ViewerTestHarness path={path} name="feature.ts" onStatus={NOOP} workspace={elsewhere} pane={pane(other)} />
			<ViewerTestHarness path={path} name="feature.ts" onStatus={NOOP} kept={pane(other)} hidden />
			<ViewerTestHarness path={path} name="feature.ts" onStatus={NOOP} pane="side:pi.files.file" />
		</>,
	);
	await waitFor(() => assert.equal(document.querySelectorAll("[data-editor-copilot]").length, 3), { timeout: 4000 });
	const views = await waitFor(() => {
		const hosts = [...document.querySelectorAll("[data-editor-cm]")];
		assert.equal(hosts.length, 4);
		return hosts.map((host) => {
			const el = host.shadowRoot?.querySelector<HTMLElement>(".cm-content");
			assert.ok(el);
			const view = EditorView.findFromDOM(el);
			assert.ok(view);
			return view;
		});
	});
	assert.deepEqual(
		reads.sort(),
		[`${testSession}/${testMachine}`, `${elsewhere}/${other}`, `${testSession}/${other}`].sort(),
	);
	assert.deepEqual(
		views.map((view) => view.state.doc.toString()),
		["first", "second", "second", "fallback text"],
	);
	assert.equal(views[3]!.state.readOnly, true);
	for (const view of views.slice(0, 2)) {
		view.focus();
		const from = view.state.doc.length;
		view.dispatch({ changes: { from, insert: "!" }, selection: { anchor: from + 1 }, userEvent: "input.type" });
		await waitFor(() => assert.equal(requested.length, views.indexOf(view) + 1), { timeout: 3000 });
	}
	assert.deepEqual(requested, [`${testSession}/${testMachine}/first!`, `${elsewhere}/${other}/second!`]);
	// End after a retained CR must neither split the pair nor leave CR in the column.
	const view = views[1]!;
	view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "second\r\nend" } });
	view.dispatch({ changes: { from: 6, insert: "!" }, selection: { anchor: 8 }, userEvent: "input.type" });
	await waitFor(() => assert.equal(view.dom.querySelector(".cm-copilot")?.textContent, "more\nnext"));
	fireEvent.keyDown(view.contentDOM, { key: "Tab", code: "Tab", keyCode: 9 });
	assert.equal(view.state.doc.toString(), "second!more\r\nnext\r\nend");
	assert.equal(view.state.selection.main.head, 17);
	assert.deepEqual(page.errors, []);
});
