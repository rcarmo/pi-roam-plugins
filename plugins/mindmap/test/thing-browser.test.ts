import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type Rung, type ThingId, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { paneAgentScript } from "../../../shared/test/pane-agent-script.node.ts";
import { encodeThingSpot } from "../../../shared/thing-editor/target.ts";
import { MindmapKind } from "../contract.ts";
import { MindmapPane } from "../contract.web.ts";

it(
	"uses native Make and the mindmap Thing picker, keeping a form open across scheme changes",
	{ skip: BROWSER_SKIP, timeout: 140_000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "mindmap-thing-page-"));
		try {
			const plugin = await stagePlugin(root, "mindmap", ["yaml"]);
			const page = await openPage(
				{
					plugins: [root, TEST_MODEL_PROVIDER],
					as: (server, c) => person(server, { name: "Mindmap fixture editor" }, c),
					viewport: DESKTOP,
				},
				ctx,
			);
			try {
				const { server, browser, as } = page;
				const harness = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, ctx);
				try {
					const { workspace } = harness;
					const admin = await owner(server, ctx);
					const ownerClient = await server.client(admin, ctx);
					const role = (role: Rung | "none", thing?: ThingId) =>
						ownerClient.root(async (c) => {
							const w = await c.get(Workspace, { workspace });
							await w.setRole!(
								{ party: { kind: "person", person: as.person }, role, ...(thing ? { thing } : {}) },
								c,
							);
						}, ctx);
					await role("editor");
					const { pi, thing } = await server.host.root(async (c) => {
						const things = await c.get(Things, {});
						const pi = await things.pi({}, c);
						const { thing } = await makeThing(
							things,
							MindmapKind,
							{ workspace, name: "Fixture name", by: { kind: "person", person: admin.person }, input: {} },
							c,
						);
						return { pi, thing };
					}, ctx);
					const sessionPath = targetPath([pi, workspace], { kind: "workspace", workspace });
					const waitFor = (selector: string) =>
						browser.wait(`document.querySelector(${JSON.stringify(selector)})`);
					const surface = "[data-mindmap-editor]";
					await page.open(sessionPath);
					await waitFor("[data-coding-add]");
					await browser.click("[data-coding-add]");
					await waitFor("[data-coding-add-new]");
					await browser.click("[data-coding-add-new]");
					await waitFor(`[data-things-make="${MindmapKind.name}"]`);
					await browser.click(`[data-things-make="${MindmapKind.name}"]`);
					await waitFor(surface);
					// Check the direct native view also has the same editor and does not expose a Files action.
					await page.open(targetPath([pi, workspace], { kind: "thing", workspace, thing }));
					await waitFor(surface);
					assert.equal(await browser.evaluate(`document.body.innerText.includes('Open in Files')`), false);
					await page.open(
						targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, ["~side", MindmapPane.part]),
					);
					const picker = 'button[aria-label="Pick a mind map"]';
					await waitFor(picker);
					await browser.click(picker);
					await browser.wait(
						`Array.from(document.querySelectorAll('[role=option]')).some(e=>e.textContent?.trim()==='Fixture name')`,
					);
					await browser.evaluate(
						`Array.from(document.querySelectorAll('[role=option]')).find(e=>e.textContent?.trim()==='Fixture name').click()`,
					);
					const side = "[data-mindmap-thing-pane]";
					await waitFor(`${side} ${surface}`);
					const node = `${side} [data-node-id="root"]`;
					await browser.evaluate(
						`document.querySelector(${JSON.stringify(node)}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`,
					);
					await waitFor('[data-node-editor="root"]');
					await browser.evaluate(`document.querySelector('[data-node-editor="root"]').select()`);
					await browser.call("Input.insertText", { text: "Draft kept" });
					for (const [width, scheme] of [
						[DESKTOP.width, "dark"],
						[850, "dark"],
						[850, "light"],
						[DESKTOP.width, "light"],
					] as const) {
						await browser.colorScheme(scheme);
						await browser.size({ width, height: 780, phone: false });
						await browser.wait(`document.activeElement?.value==='Draft kept'`);
					}
					const draft = `[data-node-editor="root"]`;
					await role("viewer", thing);
					await browser.wait(
						`!document.querySelector(${JSON.stringify(draft)}) && document.querySelector(${JSON.stringify(`${side} ${surface}`)}) !== null`,
					);
					await role("none", thing);
					await browser.wait(`!document.querySelector(${JSON.stringify(`${side} ${surface}`)})`);
					await role("editor", thing);
					await browser.wait(`document.querySelector(${JSON.stringify(draft)})?.value === 'Draft kept'`);
					await browser.click(draft);
					await browser.call("Input.dispatchKeyEvent", {
						type: "keyDown",
						key: "Enter",
						code: "Enter",
						windowsVirtualKeyCode: 13,
					});
					await browser.call("Input.dispatchKeyEvent", {
						type: "keyUp",
						key: "Enter",
						code: "Enter",
						windowsVirtualKeyCode: 13,
					});
					await browser.wait(
						`document.querySelector('${side} [data-mindmap-editor]')?.getAttribute('data-mindmap-status')==='saved'`,
					);
					await browser.wait(`document.body.innerText.includes('Draft kept')`);
					const saved = await ownerClient.root(async (c) => {
						const ref = withTicks(await c.get(MindmapKind.contract, { workspace, thing }), "read")!;
						return ref.readMap({}, c);
					}, ctx);
					assert.match(saved.content, /Draft kept/);
					const pane = `side:${MindmapPane.part}/${encodeURIComponent(encodeThingSpot({ kind: "thing", thing }))}`;
					const tab = `[data-pane-tab=${JSON.stringify(pane)}]`;
					const agent = await paneAgentScript(
						server,
						workspace,
						[
							`return await tools.rcarmo__mindmap__pane__close({map:${JSON.stringify(thing)}});`,
							`return await tools.rcarmo__mindmap__pane__open({map:${JSON.stringify(thing)}});`,
						],
						ctx,
					);
					await agent(0);
					await browser.wait(`!document.querySelector(${JSON.stringify(tab)})`);
					await agent(1);
					await waitFor(tab);
					await browser.click(tab);
					await waitFor(`${side} ${surface}`);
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
