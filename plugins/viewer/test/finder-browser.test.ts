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
	ThingsList,
	type ViewId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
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

it(
	"uses the same themed finder controls in Editor and Viewer at desktop and phone widths",
	{
		skip: BROWSER_SKIP,
		timeout: 90_000,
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
