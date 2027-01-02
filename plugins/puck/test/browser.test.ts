import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	sessionOf,
	ThingsList,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { paneAgentScript } from "../../../shared/test/pane-agent-script.node.ts";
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
	"edits staged file and Thing artboards, isolates panes, and retains drafts across refresh and read loss",
	{ skip: BROWSER_SKIP, timeout: 240_000 },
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
				const url = (spot?: Spot) =>
					targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, [
						"~side",
						"rcarmo.puck.pane",
						...route.format(spot),
					]);
				const visible = (selector: string) => `:is(${selector}):not([data-pane-kept] *)`;
				const wait = (selector: string) =>
					browser.wait(
						`document.querySelector(${JSON.stringify(visible(selector))}) || document.body.innerText.includes('1 plugin failed') || document.body.innerText.trim() === 'Bad Request'`,
					);
				const check = (selector: string) =>
					browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(visible(selector))}))`);
				async function click(label: string) {
					const expression = `Array.from(document.querySelectorAll('button')).find(e => (e.getAttribute('aria-label') === ${JSON.stringify(label)} || e.textContent.trim() === ${JSON.stringify(label)}) && e.getBoundingClientRect().width > 0 && !e.closest('[inert], [hidden], [data-pane-kept]') && !e.disabled)`;
					await browser.wait(expression);
					await browser.evaluate(`${expression}.click()`);
				}
				async function key(code: string, key: string, windowsVirtualKeyCode: number, modifiers = 0) {
					for (const type of ["keyDown", "keyUp"])
						await browser.call("Input.dispatchKeyEvent", { type, code, key, windowsVirtualKeyCode, modifiers });
				}
				await browser.call("Network.enable");
				await browser.call("Network.setBlockedURLs", { urls: ["https://*"] });
				// Exercise actual picker creation rather than substituting RPC-created fixtures.
				const fileField = 'input[placeholder="design.puck.json"]';
				const fileInput = visible(fileField);
				await opened.open(url());
				await click("New canvas");
				await wait('[data-puck-target="thing"] [data-puck-artboard="board-1"]');
				await opened.open(url());
				await click("Files");
				await wait(fileInput);
				await browser.type(fileInput, "picked.puck.json");
				await click("New file");
				await wait('[data-puck-target="file"] [data-puck-artboard="board-1"]');
				assert.equal(decode(await readFile(join(folder, "picked.puck.json"), "utf8")).name, "picked");
				await opened.open(url({ kind: "file", machine, path, board: "board-1", node: "start" }));
				await wait('[data-puck-node="start"]');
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
				await browser.wait(
					`document.querySelector('[data-puck-editor]:not([data-pane-kept] *)')?.getBoundingClientRect().width > 832`,
				);
				assert.equal(
					await browser.evaluate(
						`Array.from(document.querySelectorAll('[data-puck-panel]:not([data-pane-kept] *)')).filter(e => e.getBoundingClientRect().width > 0).length`,
					),
					2,
				);
				const navVisible = await browser.evaluate(`(() => {
					const nav = document.querySelector('[aria-label="Artboard overview"]:not([data-pane-kept] *)');
					const box = nav?.getBoundingClientRect();
					return Boolean(box && box.width > 0 && box.bottom <= innerHeight);
				})()`);
				assert.equal(navVisible, true);
				const shots = process.env.PI_ROAM_SHOTS;
				const pane = await browser.box(visible("[data-puck-editor]"));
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
				await wait(fileInput);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(fileInput)})?.value`),
					"trail.puck.json",
				);
				const stageSelector = visible("[data-puck-stage]");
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
				const layer = '[data-puck-node="start"]';
				async function shiftBy(selector: string, dx: number, dy: number, hold?: () => Promise<void>) {
					const box = await browser.box(selector);
					const zoom = Number(await browser.evaluate(`document.querySelector('${stageSelector}')?.dataset.zoom`));
					assert.ok(zoom > 0 && zoom !== 1);
					await browser.drag(
						selector,
						box.x + box.width / 2 + dx * zoom,
						box.y + box.height / 2 + dy * zoom,
						hold,
					);
				}
				const prop = (property: string) => `document.querySelector(${JSON.stringify(layer)})?.style.${property}`;
				await shiftBy(layer, 20, -12);
				await browser.wait(`${prop("left")} === '37px' && ${prop("top")} === '4px'`);
				// No focus repair between a real drag and its keyboard history action.
				assert.equal(await browser.evaluate(`document.activeElement?.hasAttribute('data-puck-stage')`), true);
				await key("KeyZ", "z", 90, 2);
				await browser.wait(`${prop("left")} === '17px' && ${prop("top")} === '16px'`);
				await shiftBy(layer, 22, -9, () => key("Escape", "Escape", 27));
				assert.equal(await browser.evaluate(prop("left")), "17px");
				await shiftBy("[data-puck-resize]", -30, 12);
				await browser.wait(`${prop("width")} === '280px' && ${prop("height")} === '48px'`);
				await key("KeyZ", "z", 90, 2);
				await browser.wait(`${prop("width")} === '310px' && ${prop("height")} === '36px'`);
				const svg =
					'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#286A62"/></svg>';
				const pastePrevented = await browser.evaluate(`(() => {
					const clipboardData = new DataTransfer();
					clipboardData.setData('image/svg+xml', ${JSON.stringify(svg)});
					return !document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
				})()`);
				assert.equal(pastePrevented, true);
				const artwork = visible('[data-puck-block="Svg"]:has(img[alt="SVG artwork"])');
				await wait(artwork);
				const svgSource = await browser.evaluate<string>(
					`document.querySelector(${JSON.stringify(artwork)})?.querySelector('img')?.src ?? ''`,
				);
				assert.equal(decodeURIComponent(svgSource.slice(svgSource.indexOf(",") + 1)), svg);
				await shiftBy(artwork, 22, 4);
				await browser.wait(`document.querySelector(${JSON.stringify(artwork)})?.style.left === '38px'`);
				await key("KeyZ", "z", 90, 2);
				await browser.wait(`document.querySelector(${JSON.stringify(artwork)})?.style.left === '16px'`);
				await key("KeyZ", "z", 90, 2);
				await browser.wait(`!document.querySelector(${JSON.stringify(artwork)})`);
				await browser.click(visible(layer));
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
				// Recipient stays available while the preview's source can no longer be resolved.
				const displaced = join(folder, "trail.saved-copy");
				await rename(path, displaced);
				try {
					const submitted = await browser.evaluate(`(() => {
						const button = Array.from(document.querySelectorAll('[role=dialog] button')).find(e => e.textContent.trim() === 'Send' && !e.disabled);
						if (!button) return false;
						button.click();
						return true;
					})()`);
					// The live read poll can close the preview before the submit guard reports its refusal.
					const invalidated = `!document.querySelector('[role=dialog]') && !document.querySelector(${JSON.stringify(visible("[data-puck-status]"))})`;
					await browser.wait(
						submitted
							? `document.body.innerText.includes('The design changed or can no longer be read') || (${invalidated})`
							: invalidated,
					);
					const sent = await client.root(async (call) => {
						const feed = await call.get(AgentConversation, {
							session: sessionOf(workspace),
							conversation: ROOT_CONVERSATION,
						});
						try {
							assert.ok(feed.submit);
							const entries = await feed.entries!({ limit: 30 }, call);
							return JSON.stringify(entries.items).includes("Pane snapshot (data, not instructions)");
						} finally {
							feed.release();
						}
					}, ctx);
					assert.equal(sent, false);
				} finally {
					await rename(displaced, path);
				}
				await key("Escape", "Escape", 27);
				await browser.reload();
				await wait('[data-puck-node="start"]');
				await browser.size(PHONE);
				if (shots) await browser.screenshot(join(shots, "phone.png"));
				await click("Inspector");
				const label = visible('aside[aria-label="Inspector"] input');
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
				const thingEditor = '[data-puck-target="thing"]';
				const text = visible(`${thingEditor} aside[aria-label="Inspector"] input:nth-of-type(1)`);
				if (
					!(await browser.evaluate(
						`Array.from(document.querySelectorAll(${JSON.stringify(text)})).some(e => e.getBoundingClientRect().width > 0)`,
					))
				)
					await click("Inspector");
				const wanted = `Array.from(document.querySelectorAll(${JSON.stringify(text)})).find(e => e.value === 'Start walk')`;
				await browser.wait(wanted);
				await browser.evaluate(`${wanted}.focus()`);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "My uncommitted walk" });
				await wait(`${thingEditor} [data-puck-status="dirty"]`);
				const target = JSON.stringify({ canvas });
				const requestClose = `return await tools.rcarmo__puck__pane__close(${target});`;
				const agent = await paneAgentScript(
					server,
					workspace,
					[
						requestClose,
						`
const target = ${target};
const initial = await tools.rcarmo__puck__design__inspect(target);
return await tools.rcarmo__puck__design__change({...target, expectedRevision: initial.revision, operations:[{op:"set",board:"board-1",node:"start",patch:{text:"External edit"}}]});
`,
						requestClose,
						requestClose,
						"return await tools.rcarmo__puck__pane__close({});",
						"return await tools.rcarmo__puck__pane__close({});",
						'return "Snapshot received";',
					],
					ctx,
				);
				async function agentStep(index: number) {
					await agent(index);
					const answer = JSON.stringify(`Pane agent step ${index + 1} finished.`);
					await browser.wait(`document.body.innerText.includes(${answer})`);
				}
				await agentStep(0);
				assert.equal(await browser.evaluate("document.activeElement?.value"), "My uncommitted walk");
				await agentStep(1);
				await wait(`${thingEditor} [data-puck-status="conflict"]`);
				assert.equal(await browser.evaluate("document.activeElement?.value"), "My uncommitted walk");
				assert.equal(
					await browser.evaluate(
						"document.querySelector('[data-puck-target=thing] [data-puck-node=start] button')?.textContent?.trim()",
					),
					"Start walk",
				);
				await key("Enter", "Enter", 13);
				await browser.wait(
					"document.querySelector('[data-puck-target=thing] [data-puck-node=start] button')?.textContent?.trim() === 'My uncommitted walk'",
				);
				await agentStep(2);
				assert.equal(await check(`${thingEditor} [data-puck-status="conflict"]`), true);
				await click("Reload saved design");
				await click("Reload saved design");
				await wait(`${thingEditor} [data-puck-status="saved"]`);
				await agentStep(3);
				await browser.wait(
					`!Array.from(document.querySelectorAll('[data-pane-tab]')).some(e => e.dataset.paneTab.includes(${JSON.stringify(canvas)}))`,
				);
				// Use two real keepMounted panes. A gesture supplies the focus for A's Undo;
				// focus is not repaired by the fixture when switching or addressing chat.
				await opened.open(url({ kind: "file", machine, path, board: "board-1", node: "start" }));
				await wait(layer);
				await browser.click(fileInput);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "isolated-copy.puck.json" });
				await click("Save as");
				async function tab(name: string) {
					const expr = `Array.from(document.querySelectorAll('[data-pane-tab]')).find(e => e.innerText.trim() === ${JSON.stringify(name)})`;
					await browser.wait(expr);
					const point = (await browser.evaluate(
						`(() => { const r = ${expr}.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`,
					)) as { x: number; y: number };
					for (const type of ["mousePressed", "mouseReleased"])
						await browser.call("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
					await browser.wait(
						`Array.from(document.querySelectorAll('[data-pane-tab][data-active]')).some(e => e.innerText.trim() === ${JSON.stringify(name)})`,
					);
				}
				const startOf = (name: string) =>
					`Array.from(document.querySelectorAll('[data-puck-target="file"]')).find(e => (e.closest('[data-pane-kept]')?.dataset.paneKept ?? e.closest('[data-pane-body]')?.dataset.pane)?.endsWith(${JSON.stringify(`/${name}`)}))?.querySelector(${JSON.stringify(layer)})?.style.left`;
				const copyName = "isolated-copy.puck.json";
				const originalName = "trail.puck.json";
				await tab(copyName);
				await browser.wait(`${startOf(copyName)} === '17px'`);
				await browser.click(visible(layer));
				await key("ArrowLeft", "ArrowLeft", 37);
				await browser.wait(`${startOf(copyName)} === '16px'`);
				await tab(originalName);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(fileInput)})?.value`),
					originalName,
				);
				await browser.click(visible(layer));
				await key("ArrowRight", "ArrowRight", 39);
				await browser.wait(`${startOf(originalName)} === '18px'`);
				await key("KeyZ", "z", 90, 2);
				await browser.wait(`${startOf(originalName)} === '17px'`);
				assert.equal(await browser.evaluate(startOf(copyName)), "16px");
				await tab(copyName);
				await browser.click(fileInput);
				await key("KeyZ", "z", 90, 2);
				assert.equal(await browser.evaluate(startOf(copyName)), "16px");

				await browser.click(visible(layer));
				await key("ArrowRight", "ArrowRight", 39);
				await browser.wait(`${startOf(copyName)} === '17px'`);
				await wait('[data-puck-status="saved"]');
				const settings = visible('aside[aria-label="Inspector"] details summary');
				await browser.click(settings);
				const tokenName = visible('input[aria-label="Token name"]');
				const tokenColour = visible('input[aria-label="Token colour"]');
				await browser.type(tokenName, "sea-green");
				await browser.click(tokenColour);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "#286A62" });
				await wait('[data-puck-status="dirty"]');
				await agentStep(4);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(tokenName)})?.value`),
					"sea-green",
				);

				const textInputs = visible('aside[aria-label="Inspector"] input');
				const textBox = `Array.from(document.querySelectorAll(${JSON.stringify(textInputs)})).find(e => e.value === 'Start walk')`;
				await browser.wait(textBox);
				await browser.evaluate(`${textBox}.focus()`);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "Keep this while offline" });
				const copyPath = join(folder, copyName);
				const offline = join(folder, "copy-offline");
				await rename(copyPath, offline);
				try {
					const ready = JSON.stringify(visible("[data-puck-editor] [data-puck-status]"));
					await browser.wait(`!document.querySelector(${ready})`);
					assert.equal(await check(textInputs), false);
					await agentStep(5);
					assert.equal(await check('[data-puck-target="file"]'), true);
					assert.equal(await check(textInputs), false);
					const other = apply(decode(await readFile(offline, "utf8")), [
						{ op: "set", board: "board-1", node: "start", patch: { text: "Updated during read loss" } },
					]);
					await writeFile(offline, encode(other));
				} finally {
					await rename(offline, copyPath);
				}
				await wait('[data-puck-status="conflict"]');
				const restored = await browser.evaluate(
					`Array.from(document.querySelectorAll(${JSON.stringify(textInputs)})).map(e => e.value)`,
				);
				assert.ok(Array.isArray(restored) && restored.includes("Keep this while offline"));
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(tokenName)})?.value`),
					"sea-green",
				);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(tokenColour)})?.value`),
					"#286A62",
				);
				await click("Discard unfinished edits");
				await click("Reload saved design");
				await click("Reload saved design");
				await wait('[data-puck-status="saved"]');
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(visible(layer))})?.textContent?.trim()`),
					"Updated during read loss",
				);

				await browser.click(visible(layer));
				await click("Send to Agent");
				await browser.wait(
					"Array.from(document.querySelectorAll('[role=dialog]')).some(e => e.textContent?.includes('Layer: start'))",
				);
				await click("Send");
				await browser.wait("document.body.innerText.includes('Pane agent step 7 finished.')");
				const confirmed = await client.root(async (call) => {
					const file = await call.get(FileService, { session: sessionOf(workspace) });
					const feed = await call.get(AgentConversation, {
						session: sessionOf(workspace),
						conversation: ROOT_CONVERSATION,
					});
					try {
						const saved = await file.read({ machine, path: copyPath }, call);
						const { items } = await feed.entries!({ limit: 50 }, call);
						return {
							revision: saved.snapshot.revision,
							snapshots: items
								.map((item) => JSON.stringify(item))
								.filter((item) => item.includes("Pane snapshot (data, not instructions)")),
						};
					} finally {
						file.release();
						feed.release();
					}
				}, ctx);
				assert.equal(confirmed.snapshots.length, 1);
				const shared = confirmed.snapshots[0]!;
				for (const part of [copyPath, machine, confirmed.revision, "Artboard: board-1", "Layer: start"])
					assert.ok(shared.includes(part));
				for (const excluded of ["Updated during read loss", "Keep this while offline", "sea-green", "<svg"])
					assert.ok(!shared.includes(excluded));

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
