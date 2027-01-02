import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	sessionOf,
	ThingsList,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Canvas, FileService } from "../contract.ts";
import { route } from "../contract.web.ts";
import { apply, decode, emptyDesign, encode, findNode } from "../model.ts";
import type { Spot } from "../spot.ts";
import { stagePuck } from "./stage.ts";

const cover = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 310 140">
<rect width="310" height="140" fill="#A7D3D7"/>
<circle cx="239" cy="40" r="24" fill="#FFEDAD"/>
<path d="M0 64 L54 49 L108 69 L172 86 L219 93 L310 80 V140 H0 Z" fill="#54969C"/>
<path d="M0 35 L61 57 L105 68 L84 85 L127 102 L82 140 H0 Z" fill="#346A65"/>
<path d="M0 105 L57 95 L103 105 L49 123 L0 140 Z" fill="#DFBC80"/>
</svg>`;
const design = apply(emptyDesign("Fixture"), [
	{ op: "set_board", board: "board-1", patch: { name: "Explore" } },
	{ op: "new_board", id: "second", patch: { name: "Trail details" } },
	{
		op: "add",
		board: "board-1",
		id: "cover",
		block: "Svg",
		patch: { name: "Coast.svg", x: 25, y: 25, width: 310, height: 140, svg: cover },
	},
	{
		op: "add",
		board: "board-1",
		id: "headline",
		block: "Heading",
		patch: { text: "Atlantic cliffs", x: 25, y: 192, width: 310, height: 44, fontSize: 33 },
	},
	{
		op: "add",
		board: "board-1",
		id: "intro",
		block: "Text",
		patch: {
			text: "A coastal walk from the beach to the lighthouse at Cabo da Roca.",
			x: 25,
			y: 248,
			width: 310,
			height: 60,
			fontSize: 18,
		},
	},
	{ op: "add", board: "board-1", id: "frame", block: "Frame", patch: { x: 9, y: 356, width: 340, height: 80 } },
	{
		op: "add",
		board: "board-1",
		parent: "frame",
		id: "start",
		block: "Button",
		patch: { name: "Start", text: "Start walk", width: 310 },
	},
	{
		op: "add",
		board: "second",
		id: "details",
		block: "Heading",
		patch: { text: "Trail details", x: 25, y: 25, width: 310, height: 44, fontSize: 30 },
	},
	{
		op: "add",
		board: "second",
		id: "elevation",
		block: "MetricGrid",
		patch: { text: "Elevation gain", detail: "+161 m", x: 25, y: 92, width: 310, height: 58 },
	},
	{
		op: "add",
		board: "second",
		id: "profile",
		block: "Sparkline",
		patch: {
			name: "Elevation profile",
			x: 25,
			y: 200,
			width: 310,
			height: 72,
			tone: "info",
			values: "15,24,27,42,38,51,59,46,47,37,23,20,16",
		},
	},
	{
		op: "add",
		board: "second",
		id: "find",
		block: "Button",
		patch: { name: "Find", text: "View route", x: 25, y: 372, width: 310 },
	},
]);

it(
	"opens and saves a staged file, edits native artboards, and keeps theme, focus and a conflicting canvas draft",
	{ skip: BROWSER_SKIP, timeout: 210_000 },
	async (t) => {
		const stage = await stagePuck(true);
		t.after(stage.close);
		const opened = await openPage(
			{ plugins: [stage.root, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: { ...DESKTOP, width: 1680 } },
			ctx,
		);
		try {
			const { server, browser, as, origin } = opened;
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const client = await server.client(as, ctx);
			const machine = await client.root(async (call) => {
				const ref = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const list = await ref.list.watch(call);
				try {
					const machine = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
					assert.ok(machine);
					return machine;
				} finally {
					await list.stop();
				}
			}, ctx);
			const folder = join(server.home, "designs");
			await mkdir(folder);
			const path = join(folder, "trail.puck.json");
			await writeFile(path, encode(design));
			const harness = await testHarness(
				server,
				{
					plugins: [stage.plugin, TEST_PLACES],
					settings: "agent thing",
					location: { machine, folder: folder as FolderPath },
				},
				ctx,
			);
			try {
				const { workspace } = harness;
				await client.root(async (call) => {
					const remote = await call.get(FileService, { session: sessionOf(workspace) });
					const { snapshot, writable } = await remote.read({ machine, path }, call);
					assert.equal(writable, true);
					assert.equal(decode(snapshot.content).name, "Fixture");
				}, ctx);
				const { thing: canvas } = await server.host.root(
					async (call) =>
						makeThing(
							await call.get(Things, {}),
							Canvas,
							{
								workspace,
								name: "Trail canvas",
								input: { content: encode(design) },
								by: { kind: "person", person: as.person },
							},
							call,
						),
					ctx,
				);
				const url = (spot: Spot) =>
					targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, [
						"~side",
						"rcarmo.puck.pane",
						...route.format(spot),
					]);
				const wait = (selector: string) =>
					browser.wait(
						`document.querySelector(${JSON.stringify(selector)}) || document.body.innerText.includes('1 plugin failed') || document.body.innerText.trim() === 'Bad Request'`,
					);
				const check = (selector: string) =>
					browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
				async function click(label: string) {
					const expression = `Array.from(document.querySelectorAll('[data-puck-editor] button')).find(e => (e.getAttribute('aria-label') === ${JSON.stringify(label)} || e.textContent.trim() === ${JSON.stringify(label)}) && e.getBoundingClientRect().width > 0 && !e.closest('[inert]'))`;
					await browser.wait(expression);
					await browser.evaluate(`${expression}.click()`);
				}
				async function key(code: string, key: string, windowsVirtualKeyCode: number, modifiers = 0) {
					for (const type of ["keyDown", "keyUp"])
						await browser.call("Input.dispatchKeyEvent", { type, code, key, windowsVirtualKeyCode, modifiers });
				}
				await browser.call("Network.enable");
				await browser.call("Network.setBlockedURLs", { urls: ["https://*"] });
				await opened.open(url({ kind: "file", machine, path, board: "board-1", node: "start" }));
				await wait('[data-puck-artboard="board-1"]');
				assert.equal(
					await check('[data-puck-artboard="board-1"]'),
					true,
					"Puck web/server must load in the staged host",
				);
				assert.equal(await check('[data-puck-artboard="second"]'), true);
				const divider = '[role="separator"][data-pane-divider][aria-orientation="vertical"]';
				await wait(divider);
				const bounds = await browser.box(divider);
				await browser.drag(divider, 735, bounds.y + bounds.height / 2);
				await browser.wait(`document.querySelector('[data-puck-editor]')?.getBoundingClientRect().width > 832`);
				assert.equal(
					await browser.evaluate(
						`Array.from(document.querySelectorAll('[data-puck-panel]')).filter(e => e.getBoundingClientRect().width > 0).length`,
					),
					2,
				);
				const navVisible = await browser.evaluate(`(() => {
					const nav = document.querySelector('[aria-label="Artboard overview"]');
					const box = nav?.getBoundingClientRect();
					return Boolean(box && box.width > 0 && box.bottom <= innerHeight);
				})()`);
				assert.equal(navVisible, true);
				const shots = process.env.PI_ROAM_SHOTS;
				const pane = await browser.box("[data-puck-editor]");
				const clip = {
					x: Math.floor(pane.x),
					y: Math.max(0, Math.floor(pane.y - 40)),
					width: Math.floor(pane.width),
					height: 895,
					scale: 1,
				};
				async function shot(name: string) {
					if (!shots) return;
					await browser.evaluate(
						"document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))",
					);
					const png = (await browser.call("Page.captureScreenshot", {
						format: "png",
						clip,
						captureBeyondViewport: false,
					})) as { data: string };
					await writeFile(join(shots, name), Buffer.from(png.data, "base64"));
				}
				await shot("puck-artboards.png");
				await browser.colorScheme("dark");
				await shot("puck-artboards-dark.png");
				assert.equal(await check('[data-puck-node="start"] button[data-hierarchy="secondary"]'), true);
				await browser.colorScheme("light");
				assert.equal(await check('[data-puck-node="start"] button[data-hierarchy="secondary"]'), true);
				assert.equal(await check('[data-puck-node="profile"] svg'), true);
				assert.equal(
					await browser.evaluate(
						"getComputedStyle(document.documentElement).getPropertyValue('--_puck-styles-loaded').trim()",
					),
					"",
				);
				assert.equal(await check("[data-puck-editor] iframe"), false);
				const fileInput = 'input[placeholder="design.puck.json"]';
				await wait(fileInput);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(fileInput)})?.value`),
					"trail.puck.json",
				);
				const stageSelector = "[data-puck-stage]";
				await browser.evaluate(`document.querySelector('${stageSelector}').focus()`);
				await key("ArrowRight", "ArrowRight", 39);
				await wait('[data-puck-status="dirty"]');
				assert.equal(await browser.evaluate(`document.activeElement?.hasAttribute('data-puck-stage')`), true);
				await key("KeyZ", "z", 90, 2);
				await wait('[data-puck-status="saved"]');
				await key("KeyZ", "Z", 90, 10);
				await wait('[data-puck-status="dirty"]');
				await click("Save");
				await wait('[data-puck-status="saved"]');
				assert.equal(findNode(decode(await readFile(path, "utf8")).artboards[0]!, "start").node.props.x, 17);
				await click("Send to Agent");
				await browser.wait(
					`Array.from(document.querySelectorAll('[role=dialog]')).some(e => e.textContent?.includes('Layer: start'))`,
				);
				assert.equal(
					await browser.evaluate(
						`Array.from(document.querySelectorAll('[role=dialog]')).some(e => e.textContent?.includes('trail.puck.json') && !e.textContent?.includes('Start walk'))`,
					),
					true,
				);
				await key("Escape", "Escape", 27);
				await browser.reload();
				await wait('[data-puck-node="start"]');
				await browser.size(PHONE);
				if (shots) await browser.screenshot(join(shots, "phone.png"));
				await click("Inspector");
				const label = 'aside[aria-label="Inspector"] input';
				await browser.click(label);
				const zoom = await browser.evaluate(`document.querySelector('${stageSelector}')?.dataset.zoom`);
				await browser.colorScheme("dark");
				if (shots) await browser.screenshot(join(shots, "phone-dark.png"));
				assert.equal(
					await browser.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(label)})`),
					true,
				);
				assert.equal(await browser.evaluate(`document.querySelector('${stageSelector}')?.dataset.zoom`), zoom);
				assert.equal(await check("[data-puck-selection]"), true);
				await browser.colorScheme("light");
				await browser.size({ ...DESKTOP, width: 1680 });
				await opened.open(url({ kind: "thing", thing: canvas, board: "board-1", node: "start" }));
				await wait('[data-puck-target="thing"] [data-puck-node="start"]');
				assert.equal(await check(`[data-puck-target="thing"] ${fileInput}`), false);
				await browser.evaluate(`document.querySelector('[data-puck-target=thing] ${stageSelector}').focus()`);
				await key("ArrowRight", "ArrowRight", 39);
				await wait('[data-puck-target="thing"] [data-puck-status="dirty"]');
				await client.root(async (call) => {
					const held = await call.get(Canvas.contract, { workspace, thing: canvas });
					const write = withTicks(held, "write");
					assert.ok(write);
					const before = await write.readContent({}, call);
					const changed = await write.change(
						{
							expectedRevision: before.revision,
							operations: [{ op: "set", board: "board-1", node: "start", patch: { text: "External edit" } }],
						},
						call,
					);
					assert.equal(changed.ok, true);
				}, ctx);
				await wait('[data-puck-target="thing"] [data-puck-status="conflict"]');
				harness.respond([
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `return await tools.rcarmo__puck__pane__close(${JSON.stringify({ canvas })});`,
						}),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Done."),
				]);
				assert.equal((await harness.ask("Request closing the canvas", ctx)).status, "done");
				assert.match(harness.results().at(-1)?.text ?? "", /"requested":true/);
				await browser.evaluate(
					"new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
				);
				assert.equal(await check('[data-puck-target="thing"] [data-puck-status="conflict"]'), true);
				assert.equal(
					await browser.evaluate(
						"document.querySelector('[data-puck-target=thing] [data-puck-node=start] button')?.textContent?.trim()",
					),
					"Start walk",
				);
				assert.deepEqual(
					await browser.evaluate(
						`performance.getEntriesByType('resource').map(e => e.name).filter(name => /^https?:/.test(name) && new URL(name).origin !== ${JSON.stringify(origin)})`,
					),
					[],
				);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await opened.close(ctx);
		}
	},
);
