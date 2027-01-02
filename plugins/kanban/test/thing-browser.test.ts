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
import { KanbanBoardKind } from "../contract.ts";
import { KanbanPane } from "../contract.web.ts";

it(
	"uses native Make and the kanban Thing picker, keeping a form open across scheme changes",
	{ skip: BROWSER_SKIP, timeout: 140_000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "kanban-thing-page-"));
		try {
			const plugin = await stagePlugin(root, "kanban");
			const page = await openPage(
				{
					plugins: [root, TEST_MODEL_PROVIDER],
					as: (server, c) => person(server, { name: "Kanban fixture editor" }, c),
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
							KanbanBoardKind,
							{ workspace, name: "Fixture name", by: { kind: "person", person: admin.person }, input: {} },
							c,
						);
						return { pi, thing };
					}, ctx);
					const sessionPath = targetPath([pi, workspace], { kind: "workspace", workspace });
					const waitFor = (selector: string) =>
						browser.wait(`document.querySelector(${JSON.stringify(selector)})`);
					const surface = "[data-kanban-board]";
					await page.open(sessionPath);
					await waitFor("[data-coding-add]");
					await browser.click("[data-coding-add]");
					await waitFor("[data-coding-add-new]");
					await browser.click("[data-coding-add-new]");
					await waitFor(`[data-things-make="${KanbanBoardKind.name}"]`);
					await browser.click(`[data-things-make="${KanbanBoardKind.name}"]`);
					await waitFor(surface);
					// Check the direct native view also has the same editor and does not expose a Files action.
					await page.open(targetPath([pi, workspace], { kind: "thing", workspace, thing }));
					await waitFor(surface);
					assert.equal(await browser.evaluate(`document.body.innerText.includes('Open in Files')`), false);
					await browser.evaluate(`document.querySelector('[data-kanban-lane-focus]').focus()`);
					for (const type of ["keyDown", "keyUp"]) {
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "ArrowRight",
							code: "ArrowRight",
							windowsVirtualKeyCode: 39,
						});
					}
					await browser.wait(`document.activeElement?.getAttribute('aria-label')?.startsWith('Lane In progress')`);
					for (const type of ["keyDown", "keyUp"]) {
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "?",
							code: "Slash",
							modifiers: 8,
							windowsVirtualKeyCode: 191,
						});
					}
					await waitFor("[data-kanban-native] [data-kanban-shortcuts][data-open]");
					assert.equal(
						await browser.evaluate(
							`document.querySelector('[data-kanban-shortcuts]')?.textContent?.includes('Edit cards and archive')`,
						),
						true,
					);
					for (const type of ["keyDown", "keyUp"]) {
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "Escape",
							code: "Escape",
							windowsVirtualKeyCode: 27,
						});
					}
					await browser.wait(`!document.querySelector('[data-kanban-shortcuts][data-open]')`);
					await browser.wait(`document.activeElement?.getAttribute('aria-label')?.startsWith('Lane In progress')`);
					await role("viewer", thing);
					await waitFor("[data-kanban-readonly]");
					await browser.click("[data-kanban-shortcuts-trigger]");
					await waitFor("[data-kanban-native] [data-kanban-shortcuts][data-open]");
					assert.equal(
						await browser.evaluate(
							`document.querySelector('[data-kanban-shortcuts]')?.textContent?.includes('Edit cards and archive')`,
						),
						false,
					);
					for (const type of ["keyDown", "keyUp"]) {
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "Escape",
							code: "Escape",
							windowsVirtualKeyCode: 27,
						});
					}
					await browser.wait(`!document.querySelector('[data-kanban-shortcuts][data-open]')`);
					await role("editor", thing);
					await browser.wait(`!document.querySelector('[data-kanban-readonly]')`);
					await page.open(
						targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, ["~side", KanbanPane.part]),
					);
					const picker = 'button[aria-label="Pick a kanban board"]';
					await waitFor(picker);
					await browser.click(picker);
					await browser.wait(
						`Array.from(document.querySelectorAll('[role=option]')).some(e=>e.textContent?.trim()==='Fixture name')`,
					);
					await browser.evaluate(
						`Array.from(document.querySelectorAll('[role=option]')).find(e=>e.textContent?.trim()==='Fixture name').click()`,
					);
					const side = "[data-kanban-thing-pane]";
					await waitFor(`${side} ${surface}`);
					const chrome = `document.querySelector('${side} [data-kanban-toolbar]')`;
					assert.ok(
						await browser.evaluate(
							`!document.querySelector('${side} [data-workspace-finder-input], ${side} [data-kanban-open-files]')`,
						),
						"native boards omit file controls",
					);
					await browser.evaluate(`void (${chrome}.style.maxInlineSize = '390px')`);
					for (const scheme of ["light", "dark"] as const) {
						await browser.colorScheme(scheme);
						await browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches`);
						assert.equal(
							await browser.evaluate(
								`(() => { const bar = ${chrome}; return bar.scrollWidth <= bar.clientWidth + 1; })()`,
							),
							true,
						);
					}
					await browser.evaluate(`${chrome}.style.removeProperty('max-inline-size')`);
					await browser.click(`${side} [data-kanban-add-lane]`);
					await waitFor("[data-kanban-new-lane-input]");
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
					const draft = `[data-kanban-new-lane-input]`;
					await role("viewer", thing);
					await browser.wait(
						`!document.querySelector(${JSON.stringify(draft)}) && document.querySelector(${JSON.stringify(`${side} ${surface}`)}) !== null`,
					);
					await role("none", thing);
					await browser.wait(`!document.querySelector(${JSON.stringify(`${side} ${surface}`)})`);
					await role("editor", thing);
					await browser.wait(`document.querySelector(${JSON.stringify(draft)})?.value === 'Draft kept'`);
					await browser.click(draft);
					await browser.click('[data-kanban-add-lane-form] button[type="submit"]');
					await browser.wait(`document.querySelector('[data-kanban-status="saved"]')`);
					await browser.wait(`document.body.innerText.includes('Draft kept')`);
					const saved = await ownerClient.root(async (c) => {
						const ref = withTicks(await c.get(KanbanBoardKind.contract, { workspace, thing }), "read")!;
						return ref.readContent({}, c);
					}, ctx);
					assert.match(saved.markdown, /Draft kept/);
					const pane = `side:${KanbanPane.part}/${encodeURIComponent(encodeThingSpot({ kind: "thing", thing }))}`;
					const tab = `[data-pane-tab=${JSON.stringify(pane)}]`;
					const agent = await paneAgentScript(
						server,
						workspace,
						[
							`return await tools.rcarmo__kanban__board__close({board:${JSON.stringify(thing)}});`,
							`return await tools.rcarmo__kanban__board__open({board:${JSON.stringify(thing)}});`,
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
