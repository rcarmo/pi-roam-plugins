import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	QUERY_MAX,
	ThingsList,
	type ViewId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	type Browser,
	builtInPlugin,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";

async function verifyViewerControls(browser: Browser, root: string, finder: string, folder: string) {
	const go = async (path: string) => {
		await browser.evaluate(`{ const input = ${finder}; input.focus(); input.select(); }`);
		await browser.call("Input.insertText", { text: path });
		await browser.escape();
		await browser.enter();
	};
	await go(folder);
	const filter = "[data-viewer-tree-filter]";
	const filterInput = `(${root})?.querySelector(${JSON.stringify(filter)})`;
	const part = `(${root})?.querySelector('[data-viewer-tree-item="housing.step"]')`;
	const drawing = `(${root})?.querySelector('[data-viewer-tree-item="drawing.svg"]')`;
	await browser.wait(`${part} != null && ${drawing} != null`);
	assert.ok(
		await browser.evaluate(`(() => {
			const bar = (${root}).querySelector('.rcarmo-viewer-tree-bar');
			const bounds = bar.getBoundingClientRect();
			return ['[data-viewer-tree-up]', '${filter}', '[data-viewer-tree-target]'].every(selector => {
				const box = bar.querySelector(selector).getBoundingClientRect();
				return box.width > 0 && box.left >= bounds.left && box.right <= bounds.right;
			});
		})()`),
		"directory controls fit inside the pane",
	);
	assert.notEqual(await browser.evaluate(`document.activeElement === ${filterInput}`), true);

	await browser.type(filter, ".step");
	await browser.wait(`${part} != null && ${drawing} == null`);
	await browser.escape();
	await browser.wait(
		`${drawing} != null && document.activeElement === ${filterInput} && ${filterInput}.matches(':focus-visible')`,
	);
	await browser.call("Input.insertText", { text: "a".repeat(QUERY_MAX + 10) });
	await browser.wait(`${filterInput}.value.length === ${QUERY_MAX} && ${part} == null`);
	await browser.escape();
	await browser.wait(`${part} != null && ${filterInput}.value === ""`);

	await go(join(folder, "drawing.svg"));
	await browser.wait(`(${root})?.querySelector('[data-viewer-side-img]') != null`);
	const trigger = '[role="combobox"][aria-label="Backdrop"]';
	const themeIsOpen = `(() => {
		const option = document.querySelector('[role="option"][aria-selected="true"]');
		return option?.getClientRects().length > 0 && option.textContent === 'Theme';
	})()`;
	await browser.click(trigger);
	await browser.wait(themeIsOpen);
	await browser.escape();
	await browser.wait(`document.activeElement?.matches('${trigger}[aria-expanded="false"]')`);
	await browser.enter();
	await browser.wait(themeIsOpen);
	for (const type of ["keyDown", "keyUp"]) {
		await browser.call("Input.dispatchKeyEvent", { type, key: "End", code: "End", windowsVirtualKeyCode: 35 });
	}
	await browser.enter();
	await browser.wait(`(${root})?.querySelector('.rcarmo-viewer-stage[data-backdrop="grid"]') != null`);
	await browser.click("[data-viewer-side-fit]");
	await browser.wait(
		`(${root})?.querySelector('.rcarmo-viewer-stage[data-backdrop="grid"][data-zoom="actual"]') != null`,
	);

	// Exercise the shared preview only. Never submit to a live agent in browser tests.
	const triggerSend = `(${root}).querySelector('button[aria-label="Send to Agent"]')`;
	await browser.wait(`!!${triggerSend}`);
	await browser.evaluate(`${triggerSend}.focus()`);
	await browser.enter();
	const preview = `document.querySelector('[data-pane-send-preview]')`;
	await browser.wait(`${preview}?.textContent.includes('drawing.svg')`);
	const note = `document.querySelector('textarea[aria-label="Optional note"]')`;
	await browser.wait(`document.activeElement === ${note}`);
	await browser.call("Input.insertText", { text: "Check the drawing" });
	const dark = await browser.evaluate<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches`);
	for (const mode of dark ? (["light", "dark"] as const) : (["dark", "light"] as const)) {
		await browser.colorScheme(mode);
		await browser.wait(`matchMedia('(prefers-color-scheme: ${mode})').matches`);
		assert.ok(
			await browser.evaluate(`(() => {
			const dlg = ${preview}.closest('[role="dialog"]');
			const box = dlg.getBoundingClientRect();
			return box.left >= 0 && box.right <= innerWidth && box.height > 0 && box.bottom <= innerHeight+1 && dlg.scrollWidth <= dlg.clientWidth+1 &&
			document.activeElement === ${note} && ${note}.value === 'Check the drawing';
		})()`),
			"Send preview fits the viewport and keeps focus and text",
		);
	}
	await browser.escape();
	await browser.wait(`!${preview} && document.activeElement === ${triggerSend}`);
}

it(
	"uses themed workspace finders and Viewer directory and backdrop controls at desktop and phone widths",
	{
		skip: BROWSER_SKIP,
		timeout: 110_000,
	},
	async (test) => {
		const root = await mkdtemp(join(tmpdir(), "workspace-finder-browser-"));
		test.after(() => rm(root, { force: true, recursive: true }));
		const viewer = await stagePlugin(root, "viewer");
		const editor = await stagePlugin(root, "editor");
		const modules = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
		await mkdir(join(root, "node_modules"));
		for (const name of [
			"@codemirror",
			"@lezer",
			"@marijn",
			"@replit",
			"crelt",
			"style-mod",
			"three",
			"w3c-keyname",
		]) {
			await cp(join(modules, name), join(root, "node_modules", name), { recursive: true, dereference: true });
		}
		const opened = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: DESKTOP },
			ctx,
		);
		try {
			const { server, browser, as } = opened;
			const admin = await server.client(as, ctx);
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const machine = await admin.root(async (call) => {
				const ref = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const list = await ref.list.watch(call);
				try {
					const id = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
					assert.ok(id);
					return id;
				} finally {
					await list.stop();
				}
			}, ctx);
			const folder = join(server.home, "drawing");
			await mkdir(folder);
			await writeFile(join(folder, "housing.step"), "step data");
			await writeFile(
				join(folder, "drawing.svg"),
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>',
			);
			const harness = await testHarness(
				server,
				{
					plugins: [viewer, editor, TEST_PLACES, builtInPlugin("environments")],
					settings: "agent thing",
					location: { machine, folder: folder as FolderPath },
				},
				ctx,
			);
			try {
				for (const viewport of [DESKTOP, PHONE]) {
					await browser.size(viewport);
					for (const scheme of ["light", "dark"] as const) {
						await browser.colorScheme(scheme);
						const appearance = [];
						for (const pane of ["rcarmo.editor.pane", "rcarmo.viewer.pane"]) {
							const address = targetPath(
								[pi, harness.workspace],
								{ kind: "workspace", workspace: harness.workspace },
								{ kind: "app", app: "pi.coding.app" as ViewId },
								["~side", pane],
							);
							await opened.open(address);
							const rootSelector = JSON.stringify(
								pane === "rcarmo.editor.pane" ? '[data-editor-pane="ready"]' : "[data-viewer-side-pane]",
							);
							const visibleRoot = `Array.from(document.querySelectorAll(${rootSelector})).find(el => el.getClientRects().length > 0)`;
							await browser.wait(`(${visibleRoot})?.querySelector('[data-workspace-finder-input]') != null`);
							const inputExpression = `(${visibleRoot}).querySelector('[data-workspace-finder-input]')`;
							const selected = `(${visibleRoot})?.querySelector('[data-workspace-finder-option="housing.step"] mark') != null`;
							// The session host focuses its composer on arrival. Use a real pointer
							// interaction when the pane is in view, rechecking after that focus settles.
							for (let retry = 0; retry < 5; retry += 1) {
								const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
									const box = ${inputExpression}.getBoundingClientRect();
									return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
								})()`);
								for (const type of ["mousePressed", "mouseReleased"]) {
									await browser.call("Input.dispatchMouseEvent", {
										...point,
										type,
										button: "left",
										clickCount: 1,
									});
								}
								await browser.evaluate(`${inputExpression}.select()`);
								await browser.call("Input.insertText", { text: "hsng" });
								await new Promise((resolve) => setTimeout(resolve, 300));
								if (await browser.evaluate(selected)) break;
							}
							await browser.wait(selected);

							const measured = await browser.evaluate<{ styles: unknown; contained: boolean }>(`(() => {
							const root = ${visibleRoot};
							const input = root.querySelector('[data-workspace-finder-input]');
							const list = root.querySelector('[data-workspace-finder-list]');
							const option = list.firstElementChild;
							const elements = [input, input.previousElementSibling, list, option, option.querySelector('mark'),
								root.querySelector('[data-workspace-finder-open] button')];
							const styles = elements.map(el => {
								const s = getComputedStyle(el);
								return [s.font, s.color, s.backgroundColor, s.borderRadius, s.padding, s.outlineColor, s.outlineWidth];
							});
							const box = list.getBoundingClientRect();
							return { styles, contained: getComputedStyle(list).position === "absolute" && box.width > 0 && box.left >= 0 && box.right <= innerWidth };
						})()`);
							assert.ok(measured.contained, `${pane} ${viewport.width}px ${scheme}`);
							appearance.push(measured.styles);
							if (pane === "rcarmo.viewer.pane")
								await verifyViewerControls(browser, visibleRoot, inputExpression, folder);
						}
						assert.deepEqual(appearance[0], appearance[1], `${viewport.width}px ${scheme}`);
					}
				}
				assert.deepEqual(browser.errors, []);
				assert.deepEqual(server.errors, []);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await opened.close(ctx);
		}
	},
);
