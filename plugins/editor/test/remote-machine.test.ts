import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	pathSegments,
	type ViewId,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	builtInPlugin,
	DESKTOP,
	ids,
	openPage,
	owner,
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
import {
	resolveWorkspaceMachine,
	selectWorkspaceMachine,
	type WorkspaceMachineRow,
	workspaceMachinePath,
} from "../../../shared/workspace-finder/machine-target.ts";
import { FlintAutosavePreference, FlintService } from "../../flint/contract.ts";
import { EditorService } from "../contract.ts";
import { editorClientPackages } from "./fixtures/document-packages.ts";

const kind = ids.kind("rcarmo.editorfixture.machine");
const labels = ["editor", "flint"] as const;
const initial = "# Remote run\n\nOriginal text.\n";

// A real native Machine interface and keeper, with a second isolated filesystem root at the adapter boundary.
async function stageRemote(root: string) {
	const remoteHome = join(root, "tao", "workspace");
	const fixture = join(root, "fixture");
	const catalog = join(root, "catalog");
	const paths = [join(remoteHome, "tmp", "run.md"), join(remoteHome, "tmp", "picker-run.md")] as const;
	await mkdir(fixture);
	await mkdir(join(remoteHome, "tmp"), { recursive: true });
	for (const path of paths) await writeFile(path, initial);
	await writeFile(
		join(fixture, "plugin.json"),
		JSON.stringify({
			name: "rcarmo.editorfixture",
			title: "Editor fixture",
			description: "An isolated machine for editor tests.",
			version: "0.0.1",
			requires: ["pi.environments", "pi.harness"],
			default: "off",
		}),
	);
	await writeFile(
		join(fixture, "contract.ts"),
		`
import { editor, obj, plugin } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
export const fixture = plugin("rcarmo.editorfixture");
export const Kind = fixture.thing("machine", { implements: Machine, version: 1, input: obj({}), ticks: {}, make: { atLeast: editor, for: "people" } });
`,
	);
	await writeFile(
		join(fixture, "worker.ts"),
		`
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Kind } from "./contract.ts";
export default defineFacet((_host, self) => thingHarness(self, Kind));
`,
	);
	await writeFile(
		join(fixture, "server.ts"),
		`
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts, machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { fixture, Kind } from "./contract.ts";
const home = ${JSON.stringify(remoteHome)};
export default defineFacet((host) => {
	thingServer(host, Kind, { implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }), deleted: (machine, ctx) => machineGone(machine, ctx) });
	contribute(host, fixture.id("connector"), (self) => self.contribute(MachineHosts, { kind: Kind.name, connect: async () => ({ host: {
		env: new NodeExecutionEnv({ cwd: home }), home, hidden: [], platform: "posix", uploads: home + "/uploads",
		fetch: () => Promise.reject(new Error("No network in the editor fixture")),
	}, close: () => {} }) }));
});
`,
	);
	const editor = await stagePlugin(catalog, "editor", editorClientPackages);
	const flint = await stagePlugin(catalog, "flint");
	return {
		catalog,
		plugins: [editor, flint, fixture, TEST_PLACES, builtInPlugin("environments")],
		serverPlugins: [catalog, fixture, TEST_MODEL_PROVIDER, TEST_PLACES],
		paths,
	};
}

async function makeMachine(server: TestServer, as: Awaited<ReturnType<typeof owner>>) {
	const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
	const admin = await server.client(as, ctx);
	const { ordinary, tao } = await admin.root(async (c) => {
		const ordinary = await resolveWorkspaceMachine(pi, "This device", c);
		const root = await c.get(Workspace, { workspace: pi });
		const { thing } = await root.makeThing!({ kind, name: "tao", input: {} }, c);
		const tao = idOf(Machine, { thing, kind, implements: Machine.name });
		assert.ok(tao);
		return { ordinary, tao };
	}, ctx);
	return { admin, ordinary, pi, tao };
}

async function installMachine(server: TestServer, as: Awaited<ReturnType<typeof owner>>, plugins: readonly string[]) {
	const { admin, ordinary, pi, tao } = await makeMachine(server, as);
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
				const { admin, harness, tao } = await installMachine(server, await owner(server, ctx), plugins);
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
