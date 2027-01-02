import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	sessionOf,
	ThingsList,
	type ViewId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { FlintAutosavePreference, FlintVaultPreference } from "../contract.ts";

it(
	"opens a private vault graph, keeps focus across themes, and falls back after WebGL loss",
	{ skip: BROWSER_SKIP, timeout: 180000 },
	async (test) => {
		const dir = await mkdtemp(join(tmpdir(), "flint-graph-browser-"));
		test.after(() => rm(dir, { recursive: true, force: true }));
		await stagePlugin(dir, "flint", [
			"@codemirror",
			"@lezer",
			"@marijn",
			"@replit",
			"crelt",
			"katex",
			"pele",
			"style-mod",
			"w3c-keyname",
		]);
		const page = await openPage(
			{ plugins: [dir, TEST_PLACES, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP },
			ctx,
		);
		const { server, browser } = page;
		try {
			const admin = await server.client(page.as, ctx);
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const machine = await admin.root(async (call) => {
				const list = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const held = await list.list.watch(call);
				try {
					const m = held.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
					assert.ok(m);
					return m;
				} finally {
					await held.stop();
				}
			}, ctx);
			const vault = join(server.home, "SyntheticGraph");
			await mkdir(vault);
			await writeFile(join(vault, "A.md"), "[[B]] #work/private Fixture-only body.");
			await writeFile(join(vault, "B.md"), "[[A]] [[Missing]]");
			await writeFile(join(vault, "Orphan.md"), "fixture orphan");
			await admin.root(async (call) => {
				const autosave = await call.get(MyPreferences, { key: FlintAutosavePreference.name });
				await autosave.set({ version: FlintAutosavePreference.version, value: false }, call);
				const pref = await call.get(MyPreferences, { key: FlintVaultPreference.name });
				await pref.set({ version: FlintVaultPreference.version, value: { machine, folder: vault } }, call);
			}, ctx);
			const provider = await testModelProvider(
				server,
				{
					workspace: pi,
					by: page.as,
					script: [
						callAnswer(CODEMODE_TOOL_NAME, { code: "return await tools.rcarmo__flint__graph__close({});" }),
						"Graph close requested.",
					],
				},
				ctx,
			);
			const { workspace } = await server.host.root(
				async (call) =>
					makeWorkspace(
						await call.get(Things, {}),
						SessionWorkspace,
						{
							workspace: pi,
							name: "Flint graph test",
							by: { kind: "person", person: page.as.person },
							input: {
								model: { provider, model: ids.model("faux-1"), thinking: "off" },
								location: { kind: "folder", location: { machine, folder: vault as FolderPath } },
							},
						},
						call,
					),
				ctx,
			);
			const session = sessionOf(workspace);
			{
				const route = targetPath(
					[pi, workspace],
					{ kind: "workspace", workspace: workspace },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					["~side", "rcarmo.flint.graph"],
				);
				// Exercise context loss even on hosts where the renderer is software-only.
				await browser.call("Page.addScriptToEvaluateOnNewDocument", {
					source: `{
					const read = WebGL2RenderingContext.prototype.getExtension;
					WebGL2RenderingContext.prototype.getExtension = function(name) {
						return name === 'WEBGL_debug_renderer_info' ? null : read.call(this, name);
					};
				}`,
				});
				await page.open(route);
				const graphTab = `document.querySelector('[data-pane-tab="side:rcarmo.flint.graph"]')`;
				const graph = 'document.querySelector("[data-flint-graph]")';
				const stage = 'document.querySelector("[data-flint-graph-backend]")';
				await browser.wait(
					`${stage}?.dataset.flintGraphBackend === "webgl2" || ${stage}?.dataset.flintGraphBackend === "canvas2d"`,
				);
				assert.equal(
					await browser.evaluate(
						`${graph}.textContent.includes("4 nodes · 3 links") && !${graph}.textContent.includes("Fixture-only body") && !decodeURIComponent(location.href).includes("SyntheticGraph")`,
					),
					true,
				);
				const initial = await browser.evaluate<string>(`${stage}.dataset.flintGraphBackend`);
				if (initial === "webgl2") {
					const canLose = await browser.evaluate<boolean>(
						`Boolean(${stage}.querySelector("canvas").getContext("webgl2").getExtension("WEBGL_lose_context"))`,
					);
					assert.equal(canLose, true);
					await browser.evaluate(
						`${stage}.querySelector("canvas").getContext("webgl2").getExtension("WEBGL_lose_context").loseContext()`,
					);
					await browser.wait(`${stage}?.dataset.flintGraphBackend === "canvas2d"`);
				}
				const field = `${graph}.querySelector('input[placeholder="Search files"]')`;
				for (const viewport of [DESKTOP, PHONE]) {
					await browser.size(viewport);
					await browser.evaluate(`${field}.focus()`);
					for (const scheme of ["dark", "light"] as const) {
						await browser.colorScheme(scheme);
						await browser.wait(
							`matchMedia('(prefers-color-scheme: ${scheme})').matches && ${graph}.clientWidth>0`,
						);
						assert.equal(
							await browser.evaluate(
								`document.activeElement === ${field} && ${graph}.scrollWidth <= ${graph}.clientWidth`,
							),
							true,
						);
					}
				}
				await browser.size(DESKTOP);
				await browser.wait(`!!${field}`);
				await browser.evaluate(`${field}.focus()`);
				await browser.call("Input.insertText", { text: "file:A.md" });
				await browser.wait(`${graph}?.textContent.includes('1 nodes · 0 links')`);
				await browser.evaluate(
					`[...${graph}.querySelectorAll('button')].find(button=>button.textContent==='List').click()`,
				);
				await browser.wait(`${graph}?.textContent.includes('Page 1 of 1')`);
				await browser.evaluate(
					`[...${graph}.querySelectorAll('button')].find(button=>button.textContent==='A.md').click()`,
				);
				await browser.wait(
					`${graph}.querySelector('section[aria-label="A.md"]')?.textContent.includes('Open note')`,
				);
				await browser.evaluate(
					`[...${graph}.querySelectorAll('button')].find(button=>button.textContent==='Open note').click()`,
				);
				const viewer = `document.querySelector(${JSON.stringify(`[data-flint-viewer=${JSON.stringify(join(vault, "A.md"))}]`)})`;
				const cm = `${viewer}?.querySelector('[data-flint-cm]')?.shadowRoot?.querySelector('.cm-content')`;
				await browser.wait(`!!${cm}`);
				await browser.evaluate(`${cm}.focus()`);
				await browser.call("Input.insertText", { text: "UNSAVED GRAPH DRAFT" });
				await browser.wait(`${cm}?.textContent.includes('UNSAVED GRAPH DRAFT')`);
				const menu = `${viewer}?.querySelector('button[aria-label="Note actions"]')`;
				await browser.wait(`!!${menu}`);
				await browser.evaluate(`${menu}.click()`);
				await browser.wait(
					`[...document.querySelectorAll('[role=menuitem]')].some(item=>item.textContent==='Open local graph')`,
				);
				await browser.evaluate(
					`[...document.querySelectorAll('[role=menuitem]')].find(item=>item.textContent==='Open local graph').click()`,
				);
				await browser.wait(
					`!!${graphTab} && ${graph}?.querySelector('button[aria-pressed=true]')?.textContent==='Local'`,
				);
				const noteTab = `[...document.querySelectorAll('[data-pane-tab]')].find(el=>el.getAttribute('data-pane-tab').startsWith('side:rcarmo.flint.pane/'))`;
				await browser.wait(`!!${noteTab}`);
				await browser.evaluate(`${noteTab}.click()`);
				await browser.wait(`!!${graphTab} && ${cm}?.textContent.includes('UNSAVED GRAPH DRAFT')`);
				await admin.root(async (call) => {
					const conversation = await call.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
					try {
						assert.ok(conversation.submit);
						await conversation.submit(
							{ parts: ["Close the background graph"], whenBusy: "followUp", requestId: "graph-close" },
							call,
						);
					} finally {
						conversation.release();
					}
				}, ctx);
				await browser.wait(`!${graphTab} && ${cm}?.textContent.includes('UNSAVED GRAPH DRAFT')`);
				assert.doesNotMatch(await readFile(join(vault, "A.md"), "utf8"), /UNSAVED GRAPH DRAFT/);

				assert.deepEqual(server.errors, []);
			}
		} finally {
			await page.close(ctx);
		}
	},
);
