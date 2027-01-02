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
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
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
import { configureBookBrowserCache } from "../../../scripts/site/book/browser-cache.ts";
import { paneAgentScript } from "../../../shared/test/pane-agent-script.node.ts";
import { puckCommands } from "../commands.web.ts";
import { Canvas, FileService } from "../contract.ts";
import { route } from "../contract.web.ts";
import { renderHtml } from "../export.ts";
import { apply, decode, emptyDesign, encode, findNode } from "../model.ts";
import { type RecipeId, recipeOperations } from "../recipes.ts";
import type { Spot } from "../spot.ts";
import { stagePuck } from "./stage.ts";

// Pi's live link can acknowledge or answer heartbeats independently of the designed controls.
// The pinned Chord binary codec uses low five bits for kind: ack=13, ping=15, pong=16.
// Keep all other socket traffic (including calls, holds and traffic to another origin) in the assertion.
const isHostHousekeeping = `(socket, payload) => {
	const bytes = payload instanceof ArrayBuffer ? new Uint8Array(payload) :
		ArrayBuffer.isView(payload) ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength) : undefined;
	return new URL(socket.url).host === location.host && !!bytes?.length && [13, 15, 16].includes(bytes[0] & 31);
}`;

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
	{ skip: BROWSER_SKIP, timeout: 360_000 },
	async (t) => {
		const stage = await stagePuck(true);
		t.after(stage.close);
		const opened = await openPage(
			{ plugins: [stage.root, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: { ...DESKTOP, width: 1680 } },
			ctx,
		);
		try {
			const { server, browser, as, origin } = opened;
			const trace = (step: string) => {
				if (process.env.PI_PUCK_TEST_TRACE) process.stderr.write(`Puck browser: ${step}\n`);
			};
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
				async function awaitPage(expression: string) {
					// Bound a failing condition without spending the whole browser case on one wait.
					let timeout: ReturnType<typeof setTimeout> | undefined;
					try {
						await Promise.race([
							browser.wait(expression),
							new Promise<never>((_, reject) => {
								timeout = setTimeout(
									() => reject(new Error(`Puck browser condition did not settle: ${expression}`)),
									20_000,
								);
							}),
						]);
					} finally {
						clearTimeout(timeout);
					}
				}

				const visible = (selector: string) => `:is(${selector}):not([data-pane-kept] *)`;
				const wait = (selector: string) =>
					awaitPage(
						`document.querySelector(${JSON.stringify(visible(selector))}) || document.body.innerText.includes('1 plugin failed') || document.body.innerText.trim() === 'Bad Request'`,
					);
				const check = (selector: string) =>
					browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(visible(selector))}))`);
				async function click(label: string, scope = "button") {
					const expression = `Array.from(document.querySelectorAll(${JSON.stringify(scope)})).find(e => (e.getAttribute('aria-label') === ${JSON.stringify(label)} || e.textContent.trim() === ${JSON.stringify(label)}) && e.getBoundingClientRect().width > 0 && !e.closest('[inert], [hidden], [data-pane-kept]') && !e.disabled)`;
					await awaitPage(expression);
					await browser.evaluate(`${expression}.click()`);
				}
				async function reloadSaved() {
					const scope = visible("[data-puck-editor] button");
					await click("Reload saved design", scope);
					await awaitPage(
						`document.querySelector(${JSON.stringify(visible("[data-puck-editor]"))})?.textContent.includes('Discard your draft and reload the saved design?')`,
					);
					await click("Reload saved design", scope);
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
				trace("open picker");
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
				trace("open nested file");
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
				await awaitPage(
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
				trace("file keyboard history");
				trace("file keyboard reference and draft preservation");
				const helpDialog = visible("[data-puck-shortcuts]");
				await browser.evaluate(`document.querySelector(${JSON.stringify(stageSelector)}).focus()`);
				for (const init of [
					{ ctrlKey: true },
					{ altKey: true },
					{ metaKey: true },
					{ isComposing: true },
					{ repeat: true },
				]) {
					const openedFromIgnoredKey = await browser.evaluate<boolean>(
						`(() => { const el = document.querySelector(${JSON.stringify(stageSelector)}); const event = new KeyboardEvent('keydown',{key:'?',bubbles:true,cancelable:true,...${JSON.stringify(init)}}); el.dispatchEvent(event); return event.defaultPrevented; })()`,
					);
					assert.equal(openedFromIgnoredKey, false);
					assert.equal(await check(helpDialog), false);
				}
				await key("KeyQ", "?", 81, 8);
				await wait(helpDialog);
				await awaitPage(`document.activeElement?.closest(${JSON.stringify(helpDialog)})`);
				const svgCount = () =>
					browser.evaluate<number>(
						`document.querySelectorAll(${JSON.stringify(visible('[data-puck-block="Svg"]'))}).length`,
					);
				const beforeHelpPaste = await svgCount();
				const swallowedHelpPaste = await browser.evaluate<boolean>(`(() => {
					const transfer = new DataTransfer();
					transfer.setData('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="12" height="12"/></svg>');
					const event = new ClipboardEvent('paste',{bubbles:true, cancelable:true, clipboardData:transfer});
					document.activeElement.dispatchEvent(event);
					return event.defaultPrevented;
				})()`);
				assert.equal(swallowedHelpPaste, false);
				assert.equal(await svgCount(), beforeHelpPaste);
				await wait('[data-puck-status="saved"]');
				await key("Tab", "Tab", 9);
				assert.ok(
					await browser.evaluate<boolean>(
						`Boolean(document.activeElement?.closest(${JSON.stringify(helpDialog)}))`,
					),
				);
				await key("Escape", "Escape", 27);
				await awaitPage(
					`!document.querySelector(${JSON.stringify(helpDialog)}) && document.activeElement?.hasAttribute('data-puck-stage')`,
				);
				const fieldForHelp = `Array.from(document.querySelectorAll(${JSON.stringify(visible('aside[aria-label="Inspector"] input'))})).find(e => e.value === 'Start walk')`;
				await awaitPage(fieldForHelp);
				await browser.evaluate(`${fieldForHelp}.focus()`);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "Uncommitted help draft" });
				await key("KeyQ", "?", 81, 8);
				assert.equal(await check(helpDialog), false);
				const shortcutButton = visible('button[aria-label="Keyboard shortcuts"]');
				await browser.click(shortcutButton);
				await wait(helpDialog);
				await browser.colorScheme("dark");
				assert.equal(await check(helpDialog), true);
				await browser.colorScheme("light");
				await key("Escape", "Escape", 27);
				await awaitPage(`document.activeElement?.value.startsWith('Uncommitted help draft')`);
				assert.equal(await browser.text(visible('[data-puck-node="start"] button')), "Start walk");
				await key("Escape", "Escape", 27);
				await wait('[data-puck-status="saved"]');

				const layer = '[data-puck-node="start"]';
				const selectStart = async () => {
					await browser.click(visible(layer));
					if (await check('[data-puck-stage] [data-puck-selection][data-grouped="true"]')) {
						await key("Enter", "Enter", 13);
						await browser.click(visible(layer));
					}
				};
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
				trace("file pointer drag");
				await shiftBy(layer, 20, -12);
				await awaitPage(`${prop("left")} === '37px' && ${prop("top")} === '4px'`);
				// No focus repair between a real drag and its keyboard history action.
				assert.equal(await browser.evaluate(`document.activeElement?.hasAttribute('data-puck-stage')`), true);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`${prop("left")} === '17px' && ${prop("top")} === '16px'`);
				await shiftBy(layer, 22, -9, async () => {
					await key("KeyQ", "?", 81, 8);
					assert.equal(await check(helpDialog), false);
					await key("Escape", "Escape", 27);
				});
				assert.equal(await browser.evaluate(prop("left")), "17px");
				await shiftBy("[data-puck-resize]", -30, 12);
				await awaitPage(`${prop("width")} === '280px' && ${prop("height")} === '48px'`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`${prop("width")} === '310px' && ${prop("height")} === '36px'`);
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
				await awaitPage(`document.querySelector(${JSON.stringify(artwork)})?.style.left === '38px'`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`document.querySelector(${JSON.stringify(artwork)})?.style.left === '16px'`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`!document.querySelector(${JSON.stringify(artwork)})`);
				await selectStart();
				await click("Send to Agent");
				await awaitPage(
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
					await awaitPage(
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
				trace("narrow");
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
				// Exercise actual responsive CSS at the same split, not a separate mock of its controls.
				const viewportState = `(() => {
				 const editor = document.querySelector(${JSON.stringify(visible("[data-puck-editor]"))});
				 const bounds = editor.getBoundingClientRect();
				 const buttons = [...editor.querySelectorAll('button')].filter(e => e.getClientRects().length && !e.closest('[data-puck-artboard], [data-puck-panel]'));
				 return { width: Math.round(bounds.width), overflow: buttons.some(e => e.getBoundingClientRect().left < bounds.left - 1 || e.getBoundingClientRect().right > bounds.right + 1), zoom: editor.querySelector('[data-puck-stage]').dataset.zoom };
				})()`;
				await browser.size({ ...DESKTOP, width: 1680 });
				for (const width of [390, 831, 833, 1240]) {
					await browser.evaluate(
						`document.querySelector(${JSON.stringify(visible("[data-puck-editor]"))}).style.width = '${width}px'`,
					);
					const cameraAndTree = `JSON.stringify({ zoom: document.querySelector(${JSON.stringify(stageSelector)}).dataset.zoom, expanded: document.querySelector(${JSON.stringify(visible('[data-puck-layer="frame"]'))})?.getAttribute('aria-expanded') })`;
					const initialCameraAndTree = await browser.evaluate(cameraAndTree);
					for (const scheme of ["light", "dark"] as const) {
						await browser.colorScheme(scheme);
						const result = await browser.evaluate<{ width: number; overflow: boolean; zoom: string }>(
							viewportState,
						);
						assert.equal(result.width, width);
						assert.equal(result.overflow, false, `${width}px, ${scheme}`);
						assert.equal(await browser.evaluate(cameraAndTree), initialCameraAndTree);
						assert.equal(await check("[data-puck-selection]"), true);
					}
				}
				await browser.evaluate(
					`document.querySelector(${JSON.stringify(visible("[data-puck-editor]"))}).style.removeProperty('width')`,
				);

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
				await awaitPage(wanted);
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
					await awaitPage(`document.body.innerText.includes(${answer})`);
				}
				await agentStep(0);
				assert.equal(await browser.evaluate("document.activeElement?.value"), "My uncommitted walk");
				await agentStep(1);
				await wait(`${thingEditor} [data-puck-status="conflict"]`);
				assert.equal(await browser.evaluate("document.activeElement?.value"), "My uncommitted walk");
				await browser.click(shortcutButton);
				await wait(helpDialog);
				assert.equal(await check(`${thingEditor} [data-puck-status="conflict"]`), true);
				await key("Escape", "Escape", 27);
				await awaitPage(`document.activeElement?.value === 'My uncommitted walk'`);
				assert.equal(
					await browser.evaluate(
						"document.querySelector('[data-puck-target=thing] [data-puck-node=start] button')?.textContent?.trim()",
					),
					"Start walk",
				);
				await key("Enter", "Enter", 13);
				await awaitPage(
					"document.querySelector('[data-puck-target=thing] [data-puck-node=start] button')?.textContent?.trim() === 'My uncommitted walk'",
				);
				await agentStep(2);
				assert.equal(await check(`${thingEditor} [data-puck-status="conflict"]`), true);
				await reloadSaved();
				await wait(`${thingEditor} [data-puck-status="saved"]`);
				await agentStep(3);
				await awaitPage(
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
					await awaitPage(expr);
					const point = (await browser.evaluate(
						`(() => { const r = ${expr}.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`,
					)) as { x: number; y: number };
					for (const type of ["mousePressed", "mouseReleased"])
						await browser.call("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
					await awaitPage(
						`Array.from(document.querySelectorAll('[data-pane-tab][data-active]')).some(e => e.innerText.trim() === ${JSON.stringify(name)})`,
					);
				}
				const startOf = (name: string) =>
					`Array.from(document.querySelectorAll('[data-puck-target="file"]')).find(e => (e.closest('[data-pane-kept]')?.dataset.paneKept ?? e.closest('[data-pane-body]')?.dataset.pane)?.endsWith(${JSON.stringify(`/${name}`)}))?.querySelector(${JSON.stringify(layer)})?.style.left`;
				const copyName = "isolated-copy.puck.json";
				const originalName = "trail.puck.json";
				trace("tab isolation");
				await tab(copyName);
				await awaitPage(`${startOf(copyName)} === '17px'`);
				await selectStart();
				await key("ArrowLeft", "ArrowLeft", 37);
				await awaitPage(`${startOf(copyName)} === '16px'`);
				await tab(originalName);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(fileInput)})?.value`),
					originalName,
				);
				await selectStart();
				await key("ArrowRight", "ArrowRight", 39);
				await awaitPage(`${startOf(originalName)} === '18px'`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`${startOf(originalName)} === '17px'`);
				assert.equal(await browser.evaluate(startOf(copyName)), "16px");
				await tab(copyName);
				trace("input keeps native Undo");
				await browser.click(fileInput);
				await key("KeyZ", "z", 90, 2);
				assert.equal(await browser.evaluate(startOf(copyName)), "16px");

				await selectStart();
				await key("ArrowRight", "ArrowRight", 39);
				await awaitPage(`${startOf(copyName)} === '17px'`);
				await wait('[data-puck-status="saved"]');
				trace("token draft");
				const settings = visible('aside[aria-label="Inspector"] details[data-puck-document-settings] > summary');
				if (
					!(await browser.evaluate(
						`Boolean(document.querySelector(${JSON.stringify(settings)})?.getClientRects().length)`,
					))
				)
					await click("Inspector");
				await browser.click(settings);
				const tokenName = visible('input[aria-label="Token name"]');
				const tokenColour = visible('input[aria-label="Token colour"]');
				await browser.type(tokenName, "sea-green");
				await browser.click(tokenColour);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "#286A62" });
				await wait('[data-puck-status="dirty"]');
				trace("token close protection");
				await agentStep(4);
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(tokenName)})?.value`),
					"sea-green",
				);

				const textInputs = visible('aside[aria-label="Inspector"] input');
				const textBox = `Array.from(document.querySelectorAll(${JSON.stringify(textInputs)})).find(e => e.value === 'Start walk')`;
				await awaitPage(textBox);
				await browser.evaluate(`${textBox}.focus()`);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "Keep this while offline" });
				const copyPath = join(folder, copyName);
				const offline = join(folder, "copy-offline");
				trace("file read loss");
				await rename(copyPath, offline);
				try {
					const ready = JSON.stringify(visible("[data-puck-editor] [data-puck-status]"));
					await awaitPage(`!document.querySelector(${ready})`);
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
				trace("discard and reload");
				await click("Discard unfinished edits");
				await reloadSaved();
				await wait('[data-puck-status="saved"]');
				assert.equal(
					await browser.evaluate(`document.querySelector(${JSON.stringify(visible(layer))})?.textContent?.trim()`),
					"Updated during read loss",
				);

				await selectStart();
				trace("send reopened selection");
				await click("Send to Agent");
				await awaitPage(
					"Array.from(document.querySelectorAll('[role=dialog]')).some(e => e.textContent?.includes('Layer: start'))",
				);
				await click("Send");
				await awaitPage("document.body.innerText.includes('Pane agent step 7 finished.')");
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
				// Compare real Puck slot geometry against the standalone, script-free export, without reading a live design.
				trace("editor/export parity");
				const legacy = decode(await readFile(new URL("./fixtures/legacy-v1.puck.json", import.meta.url), "utf8"));
				const deepName = "Deeply nested property title without shortened words or clipped actions";
				const wrapped = apply(legacy, [
					{ op: "set", board: "board-1", node: "heading", patch: { name: deepName } },
					{
						op: "add",
						board: "board-1",
						parent: "stack",
						id: "wrap-child",
						block: "Text",
						patch: { width: 140, height: 42, text: "Wrap sample" },
					},
				]);
				await client.root(async (call) => {
					const pref = await call.get(MyPreferences, { key: "pi.commands.keys" });
					await pref.set(
						{
							version: 1,
							value: {
								[puckCommands.pan.id]: { remove: ["h"], add: ["q", "f", "g shift+/"] },
								[puckCommands.save.id]: { remove: ["mod+s"] },
								[puckCommands.help.id]: { add: ["j k"] },
							},
						},
						call,
					);
				}, ctx);
				const { thing: layoutCanvas } = await server.host.root(
					async (call) =>
						makeThing(
							await call.get(Things, {}),
							Canvas,
							{
								workspace,
								name: "Geometry fixture",
								input: { content: encode(wrapped) },
								by: { kind: "person", person: as.person },
							},
							call,
						),
					ctx,
				);
				await opened.open(url({ kind: "thing", thing: layoutCanvas, board: "board-1", node: "rectangle" }));
				await wait('[data-puck-node="wrap-child"]');
				await browser.evaluate(`document.querySelector('${stageSelector}').focus()`);
				await key("Digit0", "0", 48);
				await awaitPage(`Math.abs(Number(document.querySelector('${stageSelector}')?.dataset.zoom) - 1) < 0.001`);
				const rectScript = (offline: boolean) => `(() => {
					const find = (kind, key) => document.querySelector('[data-puck-' + kind + '="' + key + '"]${offline ? "" : ":not([data-pane-kept] *)"}');
					const base = find('artboard','board-1').getBoundingClientRect();
					return Object.fromEntries(['card','frame','stack','grid','heading','text','wrap-child','rectangle','ellipse'].map(id => {
						const r = find('node',id).getBoundingClientRect();
						return [id, [r.left-base.left, r.top-base.top, r.width, r.height]];
					}));
				})()`;
				const browserOptions = configureBookBrowserCache();
				const { chromium } = await import("playwright");
				const exporter = await chromium.launch({ ...browserOptions, args: ["--no-sandbox"] });
				try {
					const page = await exporter.newPage();
					const requests: string[] = [];
					await page.route(/^https?:\/\//, (route) => {
						requests.push(route.request().url());
						return route.abort();
					});
					await page.setContent(renderHtml(wrapped));
					for (const scheme of ["light", "dark"] as const) {
						await browser.colorScheme(scheme);
						await page.emulateMedia({ colorScheme: scheme });
						const live = await browser.evaluate<Record<string, number[]>>(rectScript(false));
						const exported = await page.evaluate<Record<string, number[]>>(rectScript(true));
						for (const [id, geometry] of Object.entries(live)) {
							assert.ok(
								geometry.every((value, i) => Math.abs(value - (exported[id]?.[i] ?? Infinity)) <= 1),
								`${scheme} ${id}: live ${geometry}, export ${exported[id]}`,
							);
						}
					}
					assert.deepEqual(requests, [], "Static HTML requests no external resources");
				} finally {
					await exporter.close();
				}
				trace("interactive Preview");
				const readLayout = () =>
					client.root(
						async (call) =>
							(await call.get(Canvas.contract, { workspace, thing: layoutCanvas })).readContent!({}, call),
						ctx,
					);
				const prePreview = await readLayout();
				trace("open Preview mode");
				await click("Preview", visible("[data-puck-status] button"));
				await wait('[data-puck-stage][data-mode="preview"]');
				trace("exercise Preview controls");
				const clicks = await browser.evaluate<Record<string, number>>(`(() => {
				 const stage = document.querySelector(${JSON.stringify(stageSelector)});
				 const calls = {fetch:0, xhr:0, socket:0, form:0, button:0, input:0, checked:0};
				 const fetch = window.fetch, send = XMLHttpRequest.prototype.send, socket = WebSocket.prototype.send;
				 const submit = () => calls.form++;
				 window.fetch = function(...args) { calls.fetch++; return Reflect.apply(fetch, this, args); };
				 XMLHttpRequest.prototype.send = function(...args) { calls.xhr++; return Reflect.apply(send, this, args); };
				 WebSocket.prototype.send = function(...args) { if (!(${isHostHousekeeping})(this, args[0])) calls.socket++; return Reflect.apply(socket, this, args); };
				 stage.addEventListener('submit',submit);
				 const art = stage.querySelector('[data-puck-artboard]');
				 for (const button of art.querySelectorAll('[data-puck-block="Button"] button')) { button.click(); calls.button++; }
				 for (const field of art.querySelectorAll('[data-puck-block="Input"] input')) { field.value = 'Preview only'; field.dispatchEvent(new InputEvent('input',{bubbles:true})); calls.input++; }
				 for (const control of art.querySelectorAll('[role="switch"],[role="checkbox"]')) { control.click(); calls.checked++; }
				 // Stop watching the shared Chord socket before the host's periodic background read can run.
				 WebSocket.prototype.send = socket;
				 return new Promise(resolve => setTimeout(() => {
				   window.fetch = fetch; XMLHttpRequest.prototype.send = send;
				   stage.removeEventListener('submit',submit); resolve(calls);
				 }, 120));
				})()`);
				assert.ok(clicks.button && clicks.input && clicks.checked, JSON.stringify(clicks));
				assert.deepEqual([clicks.fetch, clicks.xhr, clicks.socket, clicks.form], [0, 0, 0, 0]);
				trace("verify Preview service state");
				assert.deepEqual(await readLayout(), prePreview, "Preview controls do not call the write service");
				await wait('[data-puck-status="saved"]');
				assert.equal(
					await browser.evaluate(
						`!Array.from(document.querySelectorAll('[data-puck-panel]')).some(e => e.getClientRects().length && !e.closest('[data-pane-kept]'))`,
					),
					true,
				);
				trace("leave Preview mode");
				await click("Edit", visible("[data-puck-status] button"));
				await wait('[data-puck-stage][data-mode="select"]');

				await browser.evaluate(`document.querySelector(${JSON.stringify(stageSelector)}).focus()`);
				trace("Pi key remap");
				// Wait for both the commands and the preference subscription rather than the old default key.
				const panButton = visible('button[aria-label="Pan"]');
				await browser.evaluate(`document.querySelector(${JSON.stringify(panButton)}).focus()`);
				for (let attempt = 0; attempt < 8; attempt++) {
					await key("KeyQ", "q", 81);
					if (await check('[data-puck-stage][data-mode="pan"]')) break;
					await new Promise((resolve) => setTimeout(resolve, 250));
				}
				await wait('[data-puck-stage][data-mode="pan"]');
				await key("KeyV", "v", 86);
				await wait('[data-puck-stage][data-mode="select"]');
				await key("KeyH", "h", 72);
				assert.equal(await check('[data-puck-stage][data-mode="select"]'), true);
				await browser.evaluate(`document.querySelector(${JSON.stringify(stageSelector)}).focus()`);
				await key("KeyF", "f", 70);
				await wait('[data-puck-stage][data-mode="pan"]');
				await key("KeyV", "v", 86);
				await wait('[data-puck-stage][data-mode="select"]');

				trace("Thing keyboard reference follows a Pi chord");
				await browser.evaluate(`document.querySelector(${JSON.stringify(stageSelector)}).focus()`);
				await key("KeyJ", "j", 74);
				assert.equal(await check(helpDialog), false);
				await key("KeyK", "k", 75);
				await wait(helpDialog);
				const visiblePanShortcut = await browser.text(visible('[data-shortcut-row="pan"]'));
				assert.match(visiblePanShortcut, /Q/i);
				assert.match(visiblePanShortcut, /Other defaults:.*H/i);
				assert.equal(
					await browser.text(visible('[data-shortcut-row="save"] [data-shortcut-current]')),
					"Unassigned",
				);
				assert.match(
					await browser.text(visible('[data-shortcut-row="save"] [data-shortcut-defaults]')),
					/Other defaults:.*S/i,
				);
				assert.match(await browser.text(visible('[data-shortcut-row="tree"]')), /Home \/ End/);
				await click("Close keyboard shortcuts");
				await awaitPage(
					`!document.querySelector(${JSON.stringify(helpDialog)}) && document.activeElement?.hasAttribute('data-puck-stage')`,
				);

				// A literal ? can be the physical Shift+/ step of a pending Pi chord.
				await key("KeyG", "g", 71);
				await key("Slash", "?", 191, 8);
				await wait('[data-puck-stage][data-mode="pan"]');
				assert.equal(await check(helpDialog), false);
				await key("KeyV", "v", 86);
				await wait('[data-puck-stage][data-mode="select"]');
				const overview = visible("[data-puck-overview] button");
				const overviewBox = await browser.box(overview);
				assert.ok(overviewBox.width > 0);
				await browser.evaluate(`document.querySelector(${JSON.stringify(overview)}).focus()`);
				await browser.drag(
					overview,
					overviewBox.x + overviewBox.width * 0.63,
					overviewBox.y + overviewBox.height * 0.55,
					async () => {
						await key("KeyJ", "j", 74);
						await key("KeyK", "k", 75);
						assert.equal(await check(helpDialog), false);
						const retainsCapture = await browser.evaluate<boolean>(
							`Boolean(document.activeElement?.closest('[data-puck-overview]'))`,
						);
						assert.equal(retainsCapture, true);
					},
				);
				await key("KeyJ", "j", 74);
				await key("KeyK", "k", 75);
				await wait(helpDialog);
				await key("Escape", "Escape", 27);
				await awaitPage(
					`!document.querySelector(${JSON.stringify(helpDialog)}) && document.activeElement?.closest('[data-puck-overview]')`,
				);

				await browser.colorScheme("light");
				trace("keyboard group");
				const layerRows = visible('[data-puck-layer="rectangle"]');
				if (
					!(await browser.evaluate(
						`document.querySelector(${JSON.stringify(layerRows)})?.getBoundingClientRect().width > 0`,
					))
				)
					await click("Layers");
				const ellipseRow = visible('[data-puck-layer="ellipse"]');
				const closeLayers = async () => {
					const button = visible('aside[aria-label="Layers"] button');
					if (
						await browser.evaluate(
							`Array.from(document.querySelectorAll(${JSON.stringify(button)})).some(e => e.textContent.trim() === 'Close Layers' && e.getClientRects().length)`,
						)
					)
						await click("Close Layers", button);
				};
				await browser.evaluate(`document.querySelector(${JSON.stringify(layerRows)}).focus()`);
				await key("F2", "F2", 113);
				await awaitPage(
					`document.activeElement?.matches('input') && document.activeElement.closest('[role="tree"]')`,
				);
				await key("Enter", "Enter", 13);
				await awaitPage(`document.activeElement?.dataset.puckLayer === 'rectangle'`);
				await wait('[data-puck-status="saved"]');
				await key("ArrowDown", "ArrowDown", 40, 2);
				await awaitPage(`document.activeElement?.dataset.puckLayer === 'ellipse'`);
				assert.equal(await browser.evaluate(`document.activeElement?.dataset.keyboardMarker`), "true");
				assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('aria-selected')`), "false");
				await key("Enter", "Enter", 13);
				assert.equal(await browser.evaluate(`document.activeElement?.dataset.puckLayer`), "ellipse");
				assert.equal(await browser.evaluate(`document.activeElement?.dataset.keyboardMarker`), undefined);
				assert.equal(await browser.evaluate(`document.activeElement?.getAttribute('aria-selected')`), "true");
				const visibleFocus = await browser.evaluate<boolean>(
					`Boolean(document.activeElement?.matches(':focus-visible'))`,
				);
				assert.equal(visibleFocus, true);
				await key("ArrowUp", "ArrowUp", 38, 2);
				await wait('[data-keyboard-marker="true"]');
				await browser.click(visible("[data-puck-status] > output"));
				await awaitPage(`!document.querySelector(${JSON.stringify(visible('[data-keyboard-marker="true"]'))})`);
				assert.equal(
					await browser.evaluate(
						`document.querySelector(${JSON.stringify(ellipseRow)})?.getAttribute('aria-selected')`,
					),
					"true",
				);
				// Alt reorders while Mod+Arrow moves focus and Space toggles without losing the selection.
				await browser.evaluate(`document.querySelector(${JSON.stringify(ellipseRow)}).focus()`);
				await key("ArrowUp", "ArrowUp", 38, 1);
				await wait('[data-puck-status="dirty"]');
				await key("KeyZ", "z", 90, 2);
				await wait('[data-puck-status="saved"]');
				await browser.evaluate(`document.querySelector(${JSON.stringify(layerRows)}).focus()`);
				await key("Enter", "Enter", 13);
				await key("ArrowDown", "ArrowDown", 40, 2);
				await key("Space", " ", 32);
				await awaitPage(
					`document.querySelector(${JSON.stringify(ellipseRow)})?.getAttribute('aria-selected') === 'true'`,
				);
				await key("KeyG", "g", 71, 2);
				await wait('[data-puck-selection][data-grouped="true"]');
				const grouped = await browser.evaluate<string>(
					`document.querySelector(${JSON.stringify(visible('[data-puck-node="rectangle"]'))}).parentElement.dataset.puckSlot`,
				);
				assert.ok(grouped && grouped !== "board-1");
				const rectangleCanvas = visible('[data-puck-node="rectangle"]');
				await browser.evaluate(
					`document.querySelector(${JSON.stringify(visible('[data-puck-layer="divider"]'))}).click()`,
				);
				await awaitPage(
					`document.querySelector(${JSON.stringify(visible("[data-puck-selection]"))})?.dataset.grouped === 'false'`,
				);
				await closeLayers();
				await click("Fit", visible('[aria-label="Design zoom"] button'));
				const canHitRectangle = `(() => {
					const layer = document.querySelector(${JSON.stringify(rectangleCanvas)});
					const r = layer?.getBoundingClientRect();
					return !!r && layer.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
				})()`;
				await awaitPage(canHitRectangle);
				await browser.click(rectangleCanvas);
				await wait('[data-puck-selection][data-grouped="true"]');
				await awaitPage(canHitRectangle);
				const groupBox = await browser.box(rectangleCanvas);
				const pointOnGroup = { x: groupBox.x + groupBox.width / 2, y: groupBox.y + groupBox.height / 2 };
				const clickGroup = async (clickCount: number, at?: number) => {
					for (const type of ["mousePressed", "mouseReleased"])
						await browser.call("Input.dispatchMouseEvent", {
							...pointOnGroup,
							type,
							button: "left",
							buttons: type === "mousePressed" ? 1 : 0,
							clickCount,
							...(at === undefined ? {} : { timestamp: at + (type === "mousePressed" ? 0 : 0.015) }),
						});
				};
				// Set input timestamps so DevTools round trips under load do not change the gesture being tested.
				const doubleClick = Date.now() / 1_000 + 0.5;
				await clickGroup(1, doubleClick);
				await clickGroup(2, doubleClick + 0.12);
				await wait(`button[aria-label="Return to parent"]`);
				await clickGroup(1);
				await awaitPage(
					`document.querySelector(${JSON.stringify(layerRows)})?.getAttribute('aria-selected') === 'true'`,
				);
				await key("Escape", "Escape", 27);
				await wait('[data-puck-selection][data-grouped="true"]');
				if (
					!(await browser.evaluate(
						`Boolean(document.querySelector(${JSON.stringify(layerRows)})?.getClientRects().length)`,
					))
				)
					await click("Layers");
				await browser.evaluate(`document.querySelector(${JSON.stringify(layerRows)}).focus()`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`!document.querySelector('[data-puck-node="${grouped}"]:not([data-pane-kept] *)')`);
				assert.equal(
					await browser.evaluate(
						`document.querySelector(${JSON.stringify(layerRows)})?.getAttribute('aria-selected')`,
					),
					"true",
				);
				await key("KeyZ", "Z", 90, 10);
				await wait('[data-puck-selection][data-grouped="true"]');
				await closeLayers();
				await click("Save");
				await wait('[data-puck-status="saved"]');
				const savedGroup = await client.root(
					async (call) =>
						(await call.get(Canvas.contract, { workspace, thing: layoutCanvas })).readContent!({}, call),
					ctx,
				);
				assert.deepEqual(
					findNode(decode(savedGroup.content).artboards[0]!, grouped).node.props.children?.map(
						({ props }) => props.id,
					),
					["rectangle", "ellipse"],
				);
				await click("Insert");
				const findComponent = 'input[aria-label="Find a component"]';
				await browser.type(findComponent, "Workspace device picker");
				await awaitPage(
					`Array.from(document.querySelectorAll('[role="dialog"] button')).some(e => e.textContent.trim() === 'Workspace machine picker')`,
				);
				await key("KeyA", "a", 65, 2);
				await key("Backspace", "Backspace", 8);

				const metricTile = `Array.from(document.querySelectorAll('[role="dialog"] button')).find(e => e.textContent.trim() === 'Metric grid' && e.getClientRects().length)`;
				await awaitPage(metricTile);
				await browser.evaluate(`${metricTile}.focus()`);
				await awaitPage(`document.activeElement === ${metricTile}`);
				await browser.enter();
				await wait('[data-puck-target="thing"] [data-puck-node][data-puck-block="Grid"]');
				// The group receives a real grid and named cell children; the original saved canvas stays unchanged until Save.
				await awaitPage(
					`document.querySelector('[data-puck-node="${grouped}"]:not([data-pane-kept] *)').querySelector('[data-puck-block="Grid"]') !== null`,
				);
				await browser.evaluate(`document.querySelector('${stageSelector}').focus()`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(
					`!document.querySelector('[data-puck-node="${grouped}"]:not([data-pane-kept] *)').querySelector('[data-puck-block="Grid"]')`,
				);
				await key("KeyZ", "Z", 90, 10);
				await awaitPage(
					`document.querySelector('[data-puck-node="${grouped}"]:not([data-pane-kept] *)').querySelector('[data-puck-block="Grid"]') !== null`,
				);
				await click("Save");
				await wait('[data-puck-status="saved"]');
				const reopened = await client.root(
					async (call) =>
						(await call.get(Canvas.contract, { workspace, thing: layoutCanvas })).readContent!({}, call),
					ctx,
				);
				const child = findNode(decode(reopened.content).artboards[0]!, grouped).node.props.children?.find(
					({ type }) => type === "Grid",
				);
				assert.deepEqual(
					child?.props.children?.map(({ props }) => props.children?.map(({ props }) => props.name)),
					[
						["Label", "Value"],
						["Label", "Value"],
					],
				);
				await click("Insert");
				await click("Place on canvas");
				await click("Target picker");
				await awaitPage(`Boolean(document.querySelector('${stageSelector}[data-placing="true"]'))`);
				await key("Escape", "Escape", 27);
				await awaitPage(`Boolean(document.querySelector('${stageSelector}[data-placing="false"]'))`);
				await wait('[data-puck-status="saved"]');
				await click("Insert");
				await click("Target picker");
				await awaitPage(`Boolean(document.querySelector('${stageSelector}[data-placing="true"]'))`);
				const placeBox = await browser.box(visible('[data-puck-node="ellipse"]'));
				const point = { x: placeBox.x + placeBox.width / 2, y: placeBox.y + placeBox.height / 2 };
				for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
					await browser.call("Input.dispatchMouseEvent", {
						...point,
						type,
						button: type === "mouseMoved" ? "none" : "left",
						clickCount: 1,
					});
				await awaitPage(`Boolean(document.querySelector('${stageSelector}[data-placing="false"]'))`);
				await click("Save");
				await wait('[data-puck-status="saved"]');
				const placed = await client.root(
					async (call) =>
						(await call.get(Canvas.contract, { workspace, thing: layoutCanvas })).readContent!({}, call),
					ctx,
				);
				const picker = findNode(decode(placed.content).artboards[0]!, grouped).node.props.children?.find(
					({ props }) => props.name === "Target picker",
				);
				assert.equal(picker?.type, "Stack");
				assert.ok(picker.props.x >= 100, "The pointer was transformed into the container's local coordinates");
				trace("paint validation and token picker");
				const settingsPanel = visible(
					'aside[aria-label="Inspector"] details[data-puck-document-settings] > summary',
				);
				if (
					!(await browser.evaluate(
						`Boolean(document.querySelector(${JSON.stringify(settingsPanel)})?.getClientRects().length)`,
					))
				)
					await click("Inspector");
				await browser.click(settingsPanel);
				const paintToken = visible('input[aria-label="Token name"]');
				const paintColour = visible('input[aria-label="Token colour"]');
				await browser.type(paintToken, "test-alpha");
				await browser.click(paintColour);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "#286A6280" });
				await click("Add colour token");
				await browser.type(paintToken, "test-alpha");
				await awaitPage(
					`document.querySelector(${JSON.stringify(paintToken)})?.getAttribute('aria-invalid') === 'true'`,
				);
				await key("KeyA", "a", 65, 2);
				await key("Backspace", "Backspace", 8);
				const fillControl = `Array.from(document.querySelectorAll(${JSON.stringify(visible('aside[aria-label="Inspector"] label'))})).find(e => e.textContent.trim() === 'Fill')?.control`;
				await awaitPage(fillControl);
				await browser.evaluate(`${fillControl}.focus()`);
				await key("KeyA", "a", 65, 2);
				await browser.call("Input.insertText", { text: "url(no)" });
				await awaitPage(`${fillControl}.getAttribute('aria-invalid') === 'true'`);
				await click("Reset uncommitted fill edit");
				await awaitPage(`${fillControl}.getAttribute('aria-invalid') !== 'true'`);
				await click("Use colour token for Fill");
				const tokenOption = `Array.from(document.querySelectorAll('[role="option"]')).find(e => e.textContent.trim() === '$test-alpha')`;
				await awaitPage(tokenOption);
				await browser.evaluate(`${tokenOption}.click()`);
				await awaitPage(`${fillControl}.value === '$test-alpha'`);
				assert.match(
					await browser.evaluate<string>(
						`getComputedStyle(${fillControl}.closest('[data-puck-paint-field]').querySelector('[data-puck-paint-sample]')).backgroundColor`,
					),
					/rgba\(40, 106, 98, 0\.5(?:0\d*)?\)/,
				);
				await click("Clear paint · Fill");
				await awaitPage(`${fillControl}.value === ''`);
				await browser.evaluate(`document.querySelector(${JSON.stringify(stageSelector)}).focus()`);
				await key("KeyZ", "z", 90, 2);
				await awaitPage(`${fillControl}.value === '$test-alpha'`);
				await click("Save");
				await wait('[data-puck-status="saved"]');
				const painted = decode((await readLayout()).content);
				assert.equal(findNode(painted.artboards[0]!, picker.props.id).node.props.fill, "$test-alpha");
				assert.equal(painted.tokens.find(({ name }) => name === "test-alpha")?.color.toLowerCase(), "#286a6280");
				trace("tree menu lock, refused deletion and cross-board drop");
				if (
					!(await browser.evaluate(
						`Boolean(document.querySelector(${JSON.stringify(layerRows)})?.getClientRects().length)`,
					))
				)
					await click("Layers");
				const menuFor = (row: string) =>
					`document.querySelector(${JSON.stringify(row)}).parentElement.querySelector('[aria-haspopup="menu"]')`;
				const menuItem = (label: string) =>
					`Array.from(document.querySelectorAll('[role="menuitem"]')).find(e => e.textContent.trim() === ${JSON.stringify(label)} && e.getClientRects().length)`;
				const layerMenu = async (row: string, label: string) => {
					await browser.evaluate(`${menuFor(row)}.click()`);
					const item = menuItem(label);
					await awaitPage(item);
					await browser.evaluate(`${item}.click()`);
				};
				await layerMenu(layerRows, "Lock layer");
				await awaitPage(`document.querySelector(${JSON.stringify(layerRows)}).dataset.locked === 'true'`);
				const groupRow = visible(`[data-puck-layer="${grouped}"]`);
				await layerMenu(groupRow, "Delete");
				await awaitPage(`document.body.innerText.includes('Unlock the affected layers')`);
				assert.equal(await check(groupRow), true);
				await layerMenu(layerRows, "Unlock layer");
				await awaitPage(`document.querySelector(${JSON.stringify(layerRows)}).dataset.locked !== 'true'`);
				const destination = visible('[data-puck-layer="alternate"]');
				await browser.evaluate(`(() => {
					const source = document.querySelector(${JSON.stringify(groupRow)});
					const target = document.querySelector(${JSON.stringify(destination)});
					source.click();
					const transfer = new DataTransfer();
					const drag = new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer});
					source.dispatchEvent(drag);
					target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer}));
					target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
				})()`);
				await wait(`[data-puck-board="alternate"] [data-puck-node="${grouped}"]`);
				await awaitPage(`document.activeElement?.dataset.puckLayer === ${JSON.stringify(grouped)}`);
				await key("KeyZ", "z", 90, 2);
				await wait(`[data-puck-board="board-1"] [data-puck-node="${grouped}"]`);
				trace("readable nested rows and inherited actions at narrow and wide widths");
				const editorSelector = visible("[data-puck-editor]");
				const setPaneWidth = (width: number) =>
					browser.evaluate(`document.querySelector(${JSON.stringify(editorSelector)}).style.width = '${width}px'`);
				const lockedParentRow = visible('[data-puck-layer="card"]');
				const deepRow = visible('[data-puck-layer="heading"]');
				await setPaneWidth(390);
				if (
					!(await browser.evaluate(
						`Boolean(document.querySelector(${JSON.stringify(lockedParentRow)})?.getClientRects().length)`,
					))
				)
					await click("Layers");
				await wait(deepRow);
				const quickAction = (row: string, attr: string) =>
					`document.querySelector(${JSON.stringify(row)}).parentElement.querySelector('[${attr}]')`;
				await browser.evaluate(`${quickAction(lockedParentRow, "data-puck-visibility")}.click()`);
				await awaitPage(`${quickAction(deepRow, "data-puck-visibility")}.dataset.puckVisibility === 'inherited'`);
				await browser.evaluate(`${quickAction(lockedParentRow, "data-puck-lock")}.click()`);
				await awaitPage(`${quickAction(deepRow, "data-puck-lock")}.dataset.puckLock === 'inherited'`);
				for (const width of [390, 831, 833, 1240]) {
					await setPaneWidth(width);
					for (const scheme of ["light", "dark"] as const) {
						await browser.colorScheme(scheme);
						const actual = await browser.evaluate<{
							name: string;
							labelWidth: number;
							labelFits: boolean;
							actions: number;
							inherited: boolean;
							viewsFit: boolean;
						}>(`(() => {
						 const editor = document.querySelector(${JSON.stringify(editorSelector)});
						 const row = document.querySelector(${JSON.stringify(deepRow)});
						 const label = row.querySelector('span');
						 const box = editor.getBoundingClientRect();
						 return { name:label.textContent, labelWidth:label.clientWidth, labelFits:label.scrollWidth <= label.clientWidth, actions:row.parentElement.querySelectorAll(':scope > button[data-puck-lock],:scope > button[data-puck-visibility]').length, inherited:row.getAttribute('aria-description').includes('Locked by a parent layer'), viewsFit:[...editor.querySelectorAll('aside')].filter(e=>e.getClientRects().length).every(e=>e.getBoundingClientRect().right <= box.right+1 && e.scrollWidth <= e.clientWidth+1) };
						})()`);
						assert.equal(actual.name, deepName);
						assert.ok(
							actual.labelWidth >= 60 && actual.labelFits && actual.viewsFit && actual.inherited,
							JSON.stringify(actual),
						);
						assert.equal(actual.actions, 2);
					}
				}
				await browser.evaluate(
					`document.querySelector(${JSON.stringify(editorSelector)}).style.removeProperty('width')`,
				);
				await browser.colorScheme("light");

				trace("service-like editable recipes in Preview");
				const recipeCases = [
					"sendReview",
					"filePickerBar",
					"folderTerminalAction",
					"savedConnection",
					"decisionChoices",
					"systemMapWidget",
				] as const satisfies readonly RecipeId[];
				const serviceDesign = recipeCases.reduce(
					(next, recipe, index) =>
						apply(
							next,
							recipeOperations(recipe, {
								board: "board-1",
								id: `svc-${index}`,
								x: 16 + (index % 2) * 630,
								y: 16 + Math.floor(index / 2) * 250,
							}),
						),
					apply(emptyDesign("Preview fixtures"), [
						{ op: "set_board", board: "board-1", patch: { width: 1240, height: 810 } },
					]),
				);
				const { thing: synthetic } = await server.host.root(
					async (call) =>
						makeThing(
							await call.get(Things, {}),
							Canvas,
							{
								workspace,
								name: "Preview fixtures",
								input: { content: encode(serviceDesign) },
								by: { kind: "person", person: as.person },
							},
							call,
						),
					ctx,
				);
				await opened.open(url({ kind: "thing", thing: synthetic, board: "board-1" }));
				await wait('[data-puck-node="svc-5"]');
				await click("Preview", visible("[data-puck-status] button"));
				await wait('[data-puck-stage][data-mode="preview"]');
				const actions = await browser.evaluate<{ calls: number[]; buttons: number[]; here: boolean }>(`(() => {
					const stage = document.querySelector(${JSON.stringify(stageSelector)});
					const before = location.href;
					const calls = [0,0,0,0,0];
					const fetch = window.fetch, send = XMLHttpRequest.prototype.send, socket = WebSocket.prototype.send, open = window.open;
					const submit = () => calls[4]++;
					window.fetch = function(...args) { calls[0]++; return Reflect.apply(fetch,this,args); };
					XMLHttpRequest.prototype.send = function(...args) { calls[1]++; return Reflect.apply(send,this,args); };
					WebSocket.prototype.send = function(...args) { if (!(${isHostHousekeeping})(this, args[0])) calls[2]++; return Reflect.apply(socket,this,args); };
					window.open = function() { calls[3]++; return null; };
					stage.addEventListener('submit',submit);
					try {
					 const buttons = ${JSON.stringify(recipeCases.map((_, i) => `svc-${i}`))}.map(id => {
						 const controls = [...stage.querySelector('[data-puck-node="'+id+'"]').querySelectorAll('button,[role="checkbox"],[role="switch"]')];
						 for (const control of controls) control.click();
						 return controls.length;
					 });
					 return {calls,buttons,here:location.href===before};
					} finally { window.fetch=fetch; XMLHttpRequest.prototype.send=send; WebSocket.prototype.send=socket; window.open=open; stage.removeEventListener('submit',submit); }
				})()`);
				assert.ok(
					actions.buttons.every((count) => count > 0),
					"Each service-like recipe exposes independently rendered controls",
				);
				assert.deepEqual(actions.calls, [0, 0, 0, 0, 0]);
				assert.equal(actions.here, true);
				await wait('[data-puck-status="saved"]');
				const unchanged = await client.root(
					async (call) =>
						(await call.get(Canvas.contract, { workspace, thing: synthetic })).readContent!({}, call),
					ctx,
				);
				assert.equal(unchanged.content, encode(serviceDesign));
				assert.deepEqual(
					await browser.evaluate(
						`performance.getEntriesByType('resource').map(e=>e.name).filter(name=>/^https?:/.test(name) && new URL(name).origin !== ${JSON.stringify(origin)})`,
					),
					[],
				);
				await browser.evaluate(`document.querySelector(${JSON.stringify(stageSelector)}).focus()`);
				await key("KeyQ", "?", 81, 8);
				await wait(helpDialog);
				assert.equal(await check('[data-puck-shortcuts] [data-shortcut-row="undo"]'), false);
				await key("Escape", "Escape", 27);
				await wait('[data-puck-stage][data-mode="preview"]');
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await opened.close(ctx);
		}
	},
);
