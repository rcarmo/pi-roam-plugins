import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	pathSegments,
	type ViewId,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import {
	BROWSER_SKIP,
	builtInPlugin,
	DESKTOP,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	type TestHarness,
	type TestServer,
	targetPath,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { makeFixtureMachine, stageRemoteMachine } from "../../../shared/test/remote-machine.node.ts";
import {
	selectWorkspaceMachine,
	type WorkspaceMachineRow,
	workspaceMachinePath,
} from "../../../shared/workspace-finder/machine-target.ts";
import { FlintAutosavePreference, FlintService } from "../../flint/contract.ts";
import { EDITOR_MAX_BYTES, EditorService } from "../contract.ts";
import { computeContentSha256 } from "../file-ops.ts";
import { editorClientPackages } from "./fixtures/document-packages.ts";

const labels = ["editor", "flint"] as const;
const initial = "# Remote run\n\nOriginal text.\n";

async function stageRemote(root: string) {
	const { fixture, remoteHome } = await stageRemoteMachine(root);
	const catalog = join(root, "catalog");
	const paths = [join(remoteHome, "tmp", "run.md"), join(remoteHome, "tmp", "picker-run.md")] as const;
	for (const path of paths) await writeFile(path, initial);
	const editor = await stagePlugin(catalog, "editor", editorClientPackages);
	const flint = await stagePlugin(catalog, "flint");
	return {
		catalog,
		plugins: [editor, flint, fixture, TEST_PLACES, builtInPlugin("environments")],
		serverPlugins: [catalog, fixture, TEST_MODEL_PROVIDER, TEST_PLACES],
		paths,
	};
}

async function installMachine(server: TestServer, as: Awaited<ReturnType<typeof owner>>, plugins: readonly string[]) {
	const { admin, ordinary, pi, tao } = await makeFixtureMachine(server, as);
	const harness = await testHarness(
		server,
		{ plugins, settings: "agent thing", location: { machine: ordinary, folder: server.home as FolderPath } },
		ctx,
	);
	return { admin, harness, pi, tao };
}

async function tool(harness: TestHarness, code: string) {
	harness.respond([
		() => fauxAssistantMessage(fauxToolCall(CODEMODE_TOOL_NAME, { code }), { stopReason: "toolUse" }),
		() => fauxAssistantMessage("Done."),
	]);
	assert.equal((await harness.ask("Open the remote file fixture", ctx)).status, "done");
	const answer = harness.results().at(-1);
	assert.ok(answer);
	return answer.text;
}

test("resolves visible machine IDs and names without borrowing another machine’s folder", () => {
	const row = (
		machine: string,
		name: string,
		access: WorkspaceMachineRow["access"] = "use",
		status: WorkspaceMachineRow["status"] = "ready",
	): WorkspaceMachineRow => ({
		machine: machine as MachineId,
		name,
		sortName: name.toLowerCase(),
		access,
		status,
		agentsWork: true,
	});
	const machines = [
		row("offline", "A offline", "use", "unavailable"),
		row("hidden", "A partial", "none"),
		row("remote", "tao"),
		row("here", "This device"),
	];
	assert.equal(selectWorkspaceMachine(machines), "remote");
	assert.equal(selectWorkspaceMachine(machines, "remote"), "remote");
	assert.equal(selectWorkspaceMachine(machines, "TAO"), "remote");
	assert.equal(selectWorkspaceMachine([...machines, row("named", "remote")], "remote"), "remote");
	assert.equal(selectWorkspaceMachine([...machines, row("caps", "TAO")], "tao"), "remote");
	assert.throws(() => selectWorkspaceMachine([...machines, row("caps", "TAO")], "Tao"), /More than one/);
	assert.throws(() => selectWorkspaceMachine([...machines, row("exact", "tao")], "tao"), /Specify the machine ID/);
	assert.throws(() => selectWorkspaceMachine(machines, "unknown"), /No machine in this workspace/);
	const here = { machine: "here" as MachineId, folder: "/home/pi" };
	assert.equal(workspaceMachinePath("run.md", here.machine, here), "/home/pi/run.md");
	assert.equal(workspaceMachinePath("~/run.md", "remote" as MachineId, here), "~/run.md");
	assert.throws(() => workspaceMachinePath("run.md", "remote" as MachineId, here), /Use a full path or ~\/path/);
});

test(
	"resolves tao by name and ID in native workers and services with a different conversation machine",
	{ timeout: 160_000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "editor-remote-node-"));
		try {
			const {
				serverPlugins,
				plugins,
				paths: [path],
			} = await stageRemote(root);
			const server = await testServer({ plugins: serverPlugins }, ctx);
			try {
				const { admin, harness, pi, tao } = await installMachine(server, await owner(server, ctx), plugins);
				try {
					for (const slug of labels) {
						const open = `tools.rcarmo__${slug}__open`;
						const answer = await tool(
							harness,
							`return [await ${open}({ path: ${JSON.stringify(path)}, machine: "tao" }), await ${open}({ path: ${JSON.stringify(path)}, machine: ${JSON.stringify(tao)} })];`,
						);
						assert.equal(answer.split(tao).length - 1, 2, answer);
						assert.match(answer, /"opened":\s*true/);
						assert.match(
							await tool(harness, `return ${open}({ path: "tmp/run.md", machine: "tao" });`),
							/Use a full path or ~\/path/,
						);
					}
					await admin.root(async (c) => {
						const editor = await c.get(EditorService, {});
						const flint = await c.get(FlintService, {});
						const target = { workspace: harness.workspace, machine: "tao" as MachineId, path };
						const e = await editor.readFile(target, c);
						assert.equal(e.machine, tao);
						assert.equal(e.content, initial);
						const f = await flint.readNote(target, c);
						assert.equal(f.machine, tao);
						assert.equal(f.content, initial);
						assert.equal(
							(
								await editor.saveFile(
									{ ...target, machine: tao, expectedSha256: e.sha256, content: "Editor saved\n" },
									c,
								)
							).ok,
							true,
						);
						const changed = await flint.readNote(target, c);
						assert.equal(changed.content, "Editor saved\n");
						assert.equal(
							(
								await flint.saveNote(
									{ ...target, machine: tao, expectedSha256: changed.sha256, content: "Flint saved\n" },
									c,
								)
							).ok,
							true,
						);
					}, ctx);
					assert.equal(await readFile(path, "utf8"), "Flint saved\n");
					const writer = await person(
						server,
						{ name: "Staged save writer", in: [harness.workspace], role: "viewer" },
						ctx,
					);
					const writerClient = await server.client(writer, ctx);
					const grant = (role: "viewer" | "editor") =>
						admin.root(async (c) => {
							const root = await c.get(Workspace, { workspace: pi });
							await root.setRole!({ thing: tao, party: { kind: "person", person: writer.person }, role }, c);
						}, ctx);
					const upload = { id: "revoked-editor-upload", parts: 1 };
					const target = {
						workspace: harness.workspace,
						machine: tao,
						path,
						expectedSha256: computeContentSha256("Flint saved\n"),
					};
					const stage = () =>
						writerClient.root(async (c) => {
							return (await c.get(EditorService, {})).savePart(
								{ ...target, upload, index: 0, text: "draft " },
								c,
							);
						}, ctx);
					await grant("viewer");
					await assert.rejects(stage, /Use access is required/);
					await grant("editor");
					await stage();
					await grant("viewer");
					await writerClient.root(async (c) => {
						const editor = await c.get(EditorService, {});
						await assert.rejects(
							editor.saveFile({ ...target, upload, content: "tail" }, c),
							/Use access is required/,
						);
					}, ctx);
					assert.equal(await readFile(path, "utf8"), "Flint saved\n", "access revocation prevents the write");
				} finally {
					await harness.close(ctx);
				}
				assert.deepEqual(server.errors, []);
			} finally {
				await server.close(ctx);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);

test(
	"normalises a named remote route and saves from the Editor picker and native Files viewers",
	{ skip: BROWSER_SKIP, timeout: 180_000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "editor-remote-browser-"));
		try {
			const {
				serverPlugins,
				plugins,
				paths: [path, fromPicker],
			} = await stageRemote(root);
			const page = await openPage({ plugins: serverPlugins, as: owner, viewport: DESKTOP }, ctx);
			try {
				const { browser, server } = page;
				const { admin, harness, pi, tao } = await installMachine(server, page.as, plugins);
				try {
					const { workspace } = harness;
					await admin.root(async (c) => {
						const ref = await c.get(MyPreferences, { key: FlintAutosavePreference.name });
						await ref.set({ version: FlintAutosavePreference.version, value: false }, c);
					}, ctx);
					const address = (piece: readonly string[]) =>
						targetPath(
							[pi, workspace],
							{ kind: "workspace", workspace: workspace },
							{ kind: "app", app: "pi.coding.app" as ViewId },
							piece,
						);
					const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
					const visible = (selector: string) =>
						browser.wait(`${query(selector)}?.getBoundingClientRect().width > 0`);
					const side = `[data-editor-pane="ready"]:not([data-pane-kept] *)`;
					const file = (slug: string) =>
						`[data-files-shown="rcarmo.${slug}.${slug === "editor" ? "edit" : "flint"}"]:not([data-pane-kept] *)`;
					const save = async (slug: string, scope: string, disk: string, text: string) => {
						await browser.wait(`!!${query(`${scope} [data-${slug}-status="clean"]`)}`);
						const cm = `${query(`${scope} [data-${slug}-cm]`)}.shadowRoot.querySelector('.cm-content')`;
						await browser.evaluate(`${cm}.focus()`);
						for (const type of ["keyDown", "keyUp"])
							await browser.call("Input.dispatchKeyEvent", {
								type,
								key: "Home",
								code: "Home",
								windowsVirtualKeyCode: 36,
								modifiers: 2,
							});
						await browser.call("Input.insertText", { text });
						await browser.wait(`!!${query(`${scope} [data-${slug}-status="dirty"]`)}`);
						if (slug === "editor") await browser.click(`${scope} [data-editor-save] button`);
						else {
							await browser.evaluate(`${cm}.focus()`);
							for (const type of ["keyDown", "keyUp"])
								await browser.call("Input.dispatchKeyEvent", {
									type,
									key: "s",
									code: "KeyS",
									windowsVirtualKeyCode: 83,
									modifiers: 2,
								});
						}
						await browser.wait(`!!${query(`${scope} [data-${slug}-status="clean"]`)}`);
						assert.ok((await readFile(disk, "utf8")).startsWith(text));
					};
					const answer = await tool(
						harness,
						`return tools.rcarmo__editor__open({ path: ${JSON.stringify(path)}, machine: "tao" });`,
					);
					assert.ok(answer.includes(tao), answer);
					// The in-process worker and the page do not share the Shows channel. Reload the
					// name-based address and verify it becomes the canonical target the tool returned.
					await page.open(address(["~side", "rcarmo.editor.pane", "tao", ...pathSegments(path)]));
					await browser.wait(`location.pathname.includes(${JSON.stringify(tao)})`);
					await save("editor", side, path, "Agent target: ");
					await page.open(address(["~side", "rcarmo.editor.pane"]));
					const machineControl = `${side} [aria-label="File machine"]`;
					await visible(machineControl);
					await browser.click(machineControl);
					await browser.wait(
						"Array.from(document.querySelectorAll('[role=option]')).some(e => e.textContent.trim() === 'tao')",
					);
					await browser.evaluate(
						"Array.from(document.querySelectorAll('[role=option]')).find(e => e.textContent.trim() === 'tao').click()",
					);
					await browser.type(`${side} [data-workspace-finder-input]`, "picker-run");
					const suggestion = `${side} [data-workspace-finder-option$="picker-run.md"]`;
					await visible(suggestion);
					await browser.click(suggestion);
					await save("editor", side, fromPicker, "Picker-opened: ");
					for (const slug of labels) {
						await page.open(address(["~side", "pi.files.file", tao, ...pathSegments(path)]));
						const picker = "[data-files-viewers]";
						const view = `[data-files-viewer="rcarmo.${slug}.${slug === "editor" ? "edit" : "flint"}"]`;
						await visible(picker);
						await browser.click(picker);
						await visible(view);
						await browser.click(view);
						await save(slug, file(slug), path, `${slug} Files: `);
					}
					assert.deepEqual(browser.errors, []);
					assert.deepEqual(server.pageErrors, []);
					assert.deepEqual(server.errors, []);
				} finally {
					await harness.close(ctx);
				}
			} finally {
				await page.close(ctx);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);

test(
	"saves a 2 MiB UTF-8 draft over the browser link and retains it on a large disk conflict",
	{ skip: BROWSER_SKIP, timeout: 160_000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "editor-large-save-browser-"));
		try {
			const {
				serverPlugins,
				plugins,
				paths: [path],
			} = await stageRemote(root);
			const initial = `${"a".repeat(509)}é\n`.repeat(EDITOR_MAX_BYTES / 512);
			const draft = `d${initial.slice(1)}`;
			const remote = `r${initial.slice(1)}`;
			assert.equal(Buffer.byteLength(initial), EDITOR_MAX_BYTES);
			assert.ok(draft.length > 1024 * 1024, "an unsplit save would exceed the browser link limit");
			await writeFile(path, initial);
			const page = await openPage({ plugins: serverPlugins, as: owner, viewport: DESKTOP }, ctx);
			try {
				const { browser, server } = page;
				const { harness, pi, tao } = await installMachine(server, page.as, plugins);
				try {
					const { workspace } = harness;
					await page.open(
						targetPath(
							[pi, workspace],
							{ kind: "workspace", workspace },
							{ kind: "app", app: "pi.coding.app" as ViewId },
							["~side", "rcarmo.editor.pane", tao, ...pathSegments(path)],
						),
					);
					const scope = '[data-editor-pane="ready"]:not([data-pane-kept] *)';
					const status = (name: string) =>
						browser.wait(`!!document.querySelector('${scope} [data-editor-status="${name}"]')`);
					await status("clean");
					const cm = `document.querySelector('${scope} [data-editor-cm]').shadowRoot.querySelector('.cm-content')`;
					await browser.evaluate(`${cm}.focus()`);
					for (const [key, windowsVirtualKeyCode, modifiers] of [
						["Home", 36, 2],
						["ArrowRight", 39, 8],
					] as const) {
						for (const type of ["keyDown", "keyUp"])
							await browser.call("Input.dispatchKeyEvent", {
								type,
								key,
								code: key,
								windowsVirtualKeyCode,
								modifiers,
							});
					}
					await browser.call("Input.insertText", { text: "d" });
					await status("dirty");
					await writeFile(path, remote);
					await browser.click(`${scope} [data-editor-save] button`);
					await browser.wait(`!!document.querySelector('${scope} [data-editor-conflict]')`);
					assert.equal(computeContentSha256(await readFile(path)), computeContentSha256(remote));
					await browser.click(`${scope} [data-editor-overwrite] button`);
					await status("clean");
					assert.equal(computeContentSha256(await readFile(path)), computeContentSha256(draft));
					assert.deepEqual(browser.errors, []);
					assert.deepEqual(server.pageErrors, []);
					assert.deepEqual(server.errors, []);
				} finally {
					await harness.close(ctx);
				}
			} finally {
				await page.close(ctx);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
