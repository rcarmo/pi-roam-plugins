import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { KanbanBoardKind } from "../contract.ts";
import { KanbanPane } from "../contract.web.ts";

it(
	"uses native Make and the kanban Thing picker, keeping a form open across scheme changes",
	{ skip: BROWSER_SKIP, timeout: 85000 },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "kanban-thing-page-"));
		try {
			const plugin = await stagePlugin(root, "kanban");
			const page = await openPage({ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
			try {
				const { server, browser, as } = page;
				const harness = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, ctx);
				try {
					const { workspace } = harness;
					const { pi, thing } = await server.host.root(async (c) => {
						const things = await c.get(Things, {});
						const pi = await things.pi({}, c);
						const { thing } = await makeThing(
							things,
							KanbanBoardKind,
							{ workspace, name: "Fixture name", by: { kind: "person", person: as.person }, input: {} },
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
					await browser.click('[data-kanban-add-lane-form] button[type="submit"]');
					await browser.click("[data-kanban-save]");
					await browser.wait(`document.querySelector('[data-kanban-status="saved"]')`);
					await browser.wait(`document.body.innerText.includes('Draft kept')`);
					const saved = await server.host.root(
						async (c) => {
							const ref = withTicks(await c.get(KanbanBoardKind.contract, { workspace, thing }), "read")!;
							return ref.readContent({}, c);
						},
						ctx,
						{ principal: { kind: "person", person: as.person, name: as.name } },
					);
					assert.match(saved.markdown, /Draft kept/);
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
