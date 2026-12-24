import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { EditorView } from "@codemirror/view";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import {
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorPanePreference,
	EditorService,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
} from "../contract.ts";
import editorWeb, { EditorFileViewer, EditorIcon } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("editor-demo");
const testMachine = ids.thing("dev-host", Machine);

function ViewerTestHarness({
	path,
	name,
	onStatus,
}: {
	readonly path: string;
	readonly name: string;
	readonly onStatus: (st: ViewerStatus) => void;
}) {
	const viewers = useRegistry(FileViewers);
	const registered = viewers ? [...viewers.values()].some((v) => v.value.viewer === "rcarmo.editor.edit") : false;
	return (
		<div data-coding-session={testSession} style={{ width: "560px", height: "420px", display: "flex" }}>
			<span data-editor-registered={String(registered)} hidden />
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

it("registers FileViewer, edits in Shadow-DOM CodeMirror 6, detects concurrent disk conflicts, and overwrites or reloads cleanly", async () => {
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
				[EditorVimPreference, true],
				[EditorFontSizePreference, 14],
				[EditorTabSizePreference, 2],
				[EditorWhitespacePreference, true],
				[EditorLineWrapPreference, false],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(
							EditorService,
							() => ({
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: diskContent,
									size: diskContent.length,
									mtimeMs: 1000,
									sha256: diskSha,
									writable: true,
								}),
								saveFile: async ({ path, content, expectedSha256, force }) => {
									if (!force && expectedSha256 !== diskSha) {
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

	// 1. Verify `FileViewers` registration, `typescript` language detection, VIM badge, and Shadow-DOM CodeMirror 6 mount.
	const cmView = await waitFor(() => {
		assert.equal(document.querySelector("[data-editor-registered]")?.getAttribute("data-editor-registered"), "true");
		assert.equal(lastStatus.kind, "shown");
		assert.equal(document.querySelector("[data-editor-lang]")?.textContent, "ts");
		assert.ok(document.querySelector("[data-editor-vim-badge]") !== null);

		const host = document.querySelector<HTMLElement>("[data-editor-cm]");
		assert.ok(host?.shadowRoot !== null && host?.shadowRoot !== undefined);
		const cmContent = host.shadowRoot.querySelector<HTMLElement>(".cm-content");
		assert.ok(cmContent !== null);
		const view = EditorView.findFromDOM(cmContent);
		assert.ok(view !== null);
		return view;
	});

	// 2. Edit document in CodeMirror and simulate a concurrent agent write on disk!
	cmView.dispatch({
		changes: { from: 0, to: cmView.state.doc.length, insert: "const port = 8080;\nexport default port;\n" },
	});
	diskContent = "const port = 9090; // agent edit\n";
	diskSha = "sha256_agent_concurrent";

	await waitFor(() => {
		assert.equal(document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status"), "dirty");
	});

	// Click `Save` -> optimistic concurrency guard catches conflict without clobbering `diskContent`!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-save] button")!);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-editor-conflict]") !== null, "renders conflict banner");
		assert.equal(diskContent, "const port = 9090; // agent edit\n");
	});

	// Click `Overwrite remote` -> commits user's buffer intentionally!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-editor-overwrite] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-editor-conflict]"), null);
		assert.equal(diskContent, "const port = 8080;\nexport default port;\n");
		assert.equal(document.querySelector("[data-editor-status]")?.getAttribute("data-editor-status"), "clean");
	});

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
								readFile: async ({ path }) => ({
									machine: testMachine,
									path,
									content: "read only config\n",
									size: 17,
									mtimeMs: 1000,
									sha256: "sha256_ro_12345678",
									writable: false,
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
		assert.equal(document.querySelector("[data-editor-save]"), null, "hides Save button for Read-only viewer");
		assert.ok(document.querySelector("[data-editor-settings]") !== null, "renders Editor preferences section");
	});

	// Toggle Vim preference in `Your preferences -> Editor`.
	const vimCheckbox = document.querySelector<HTMLElement>(
		'[data-editor-vim-checkbox][role="checkbox"], [data-editor-vim-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(vimCheckbox);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-editor-vim-badge]") !== null);
	});

	assert.deepEqual(page.errors, []);
});
