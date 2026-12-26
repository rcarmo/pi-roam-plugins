import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	pathSegments,
	SIGN_IN_STORAGE,
	ThingsList,
	type ViewId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	BROWSER_SKIP,
	builtInPlugin,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { MAX_PNG_SIDE } from "../contract.ts";
import { parseDiagram } from "../mxgraph-xml.ts";
import { stageDrawio } from "./stage.ts";

const multiplePages = `<mxfile>${["Overview", "Review &lt;draft&gt;"]
	.map(
		(name, i) =>
			`<diagram id="p${i}" name="${name}"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
	<mxCell id="shape" value="${i === 0 ? "First page shape" : "Second page shape"}" vertex="1" parent="1">
	<mxGeometry x="20" y="20" width="180" height="50" as="geometry"/></mxCell></root></mxGraphModel></diagram>`,
	)
	.join("")}</mxfile>`;
const multiplePagesSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="90" content="${multiplePages
	.replaceAll("&", "&amp;")
	.replaceAll('"', "&quot;")
	.replaceAll("<", "&lt;")
	.replaceAll("\n", "&#10;")}"><rect width="180" height="50"/></svg>`;

async function readDownload(path: string) {
	for (let delay = 0; delay < 10_000; delay += 100) {
		try {
			return await readFile(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		await sleep(100);
	}
	throw new Error(`Chromium did not download ${path}`);
}

it(
	"edits, previews and exports diagrams offline in Chromium without giving a reader write access",
	{
		skip: BROWSER_SKIP,
		timeout: 105_000,
	},
	async (test) => {
		const { root, close } = await stageDrawio();
		test.after(close);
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
			const folder = join(server.home, "diagrams");
			await mkdir(folder);
			const harness = await testHarness(
				server,
				{
					plugins: [root, TEST_PLACES, builtInPlugin("environments")],
					settings: "agent thing",
					location: { machine, folder: folder as FolderPath },
				},
				ctx,
			);
			try {
				const urlFor = (path: string) =>
					targetPath(
						[pi, harness.workspace],
						{ kind: "workspace", workspace: harness.workspace },
						{ kind: "app", app: "pi.coding.app" as ViewId },
						["~side", "pi.files.file", machine, ...pathSegments(path)],
					);
				async function key(key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) {
					for (const type of ["keyDown", "keyUp"])
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key,
							code,
							windowsVirtualKeyCode,
							modifiers,
						});
				}
				const frame = `document.querySelector('.drawio-view iframe')`;
				const setTheme = (scheme: "light" | "dark" | "system") =>
					browser.evaluate(
						scheme === "system"
							? `document.documentElement.removeAttribute('data-color-scheme')`
							: `document.documentElement.setAttribute('data-color-scheme', ${JSON.stringify(scheme)})`,
					);
				// Check actual pixels in the opaque frame, not just the parent toolbar or iframe CSS.
				async function canvasMatches(scheme: "light" | "dark") {
					let shade = 0;
					for (let i = 0; i < 30; i++) {
						const box = await browser.box(".drawio-view iframe");
						const { data } = (await browser.call("Page.captureScreenshot", {
							format: "png",
							clip: { x: box.x + box.width * 0.8, y: box.y + box.height * 0.72, width: 8, height: 8, scale: 1 },
						})) as { data: string };
						shade = await browser.evaluate<number>(`(async () => {
							const image = new Image();
							image.src = 'data:image/png;base64,${data}';
							await image.decode();
							const canvas = document.createElement('canvas');
							const ctx = canvas.getContext('2d');
							ctx.drawImage(image, 0, 0);
							const pixels = ctx.getImageData(0, 0, 8, 8).data;
							return pixels.reduce((sum, channel, i) => sum + (i % 4 === 3 ? 0 : channel), 0) / (64 * 3);
						})()`);
						if (scheme === "light" ? shade > 155 : shade < 105) return;
						await sleep(100);
					}
					assert.fail(`Expected ${scheme} diagram canvas, sampled ${shade}`);
				}
				await browser.colorScheme("light");
				for (const fixture of ["example.drawio", "example.drawio.svg"]) {
					const initial = await readFile(new URL(`fixtures/${fixture}`, import.meta.url), "utf8");
					const path = join(folder, fixture);
					await writeFile(path, initial);
					await opened.open(urlFor(path));
					await browser.wait("document.querySelector('[data-drawio-status=\"ready\"]') !== null");
					assert.equal(
						await browser.evaluate('document.querySelector(".drawio-view iframe")?.getAttribute("sandbox")'),
						"allow-scripts",
					);
					const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
					const r = document.querySelector('.drawio-view iframe').getBoundingClientRect();
					return { x: Math.round(r.left + r.width * 0.63), y: Math.round(r.top + r.height * 0.48) };
				})()`);
					for (const type of ["mousePressed", "mouseReleased"])
						await browser.call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
					await key("a", "KeyA", 65, 2);
					await key("Delete", "Delete", 46);
					await browser.wait("document.querySelector('[data-drawio-status=\"unsaved\"]') !== null");
					if (fixture === "example.drawio") {
						await canvasMatches("light");
						await browser.evaluate(`void (window.drawioFrame = ${frame})`);
						await setTheme("dark");
						await canvasMatches("dark");
						assert.equal(await browser.evaluate(`document.activeElement === ${frame}`), true);
						assert.equal(await browser.evaluate(`window.drawioFrame === ${frame}`), true);
						assert.equal(
							await browser.evaluate("document.querySelector('.drawio-view').dataset.drawioStatus"),
							"unsaved",
						);
						await setTheme("system");
					}
					await browser.click(".drawio-save");
					await browser.wait("document.querySelector('[data-drawio-status=\"saved\"]') !== null");
					const saved = await readFile(path, "utf8");
					const { inspection } = parseDiagram(saved);
					assert.equal(inspection.pages[0]?.nodeCount, 0);
					assert.equal(inspection.format, fixture.endsWith(".svg") ? "svg" : "mxfile");
				}
				const viewer = await person(
					server,
					{ name: "Draw.io reader", in: [harness.workspace], role: "viewer" },
					ctx,
				);
				const signIn = await server.host.root(
					async (call) =>
						(await call.get(SignIns, {})).issue(
							{
								person: viewer.person,
								name: viewer.name,
								provider: "test",
								subject: viewer.person,
								label: "Draw.io browser viewer",
								kind: "browser",
							},
							call,
						),
					ctx,
				);
				await browser.evaluate(
					`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(signIn.token)})`,
				);
				await opened.open(urlFor(join(folder, "example.drawio")));
				await browser.wait(
					"document.querySelector('[data-drawio-status=ready]')?.textContent.includes('Read only')",
				);
				assert.equal(await browser.evaluate("document.querySelector('.drawio-save') === null"), true);
				const picker = `document.querySelector('.drawio-view [role="combobox"][aria-label="Page"]')`;
				assert.equal(await browser.evaluate(`${picker} === null`), true);
				const downloadPath = join(server.home, "browser-downloads");
				await mkdir(downloadPath);
				await browser.call("Browser.setDownloadBehavior", {
					behavior: "allow",
					browserContextId: browser.context,
					downloadPath,
				});

				for (const [name, content] of [
					["pages.drawio", multiplePages],
					["pages.drawio.svg", multiplePagesSvg],
				]) {
					const path = join(folder, name);
					await writeFile(path, content);
					await browser.size(name.endsWith(".svg") ? PHONE : DESKTOP);
					await browser.colorScheme("dark");
					await opened.open(urlFor(path));
					const hasCurrentPage = (name: string) =>
						`${picker}?.textContent.trim() === ${JSON.stringify(name)} && ${picker}.getAttribute('aria-expanded') === 'false'`;
					const selected = `document.querySelector('[role="listbox"] [role="option"][aria-selected="true"]')`;
					const focusedOption = "document.activeElement?.closest('[role=listbox] [role=option]')";
					async function openPicker(current: string) {
						await browser.enter();
						await browser.wait(
							`${picker}.getAttribute('aria-expanded') === 'true' && ${selected}?.textContent === ${JSON.stringify(current)}`,
						);
						// The selected option may be mounted before the keyboard focus moves into the popup.
						await browser.wait(`document.activeElement === ${selected}`);
					}
					async function choosePage(target: string, navigationKey: "Home" | "End", code: number) {
						await key(navigationKey, navigationKey, code);
						await browser.wait(`${focusedOption}?.textContent === ${JSON.stringify(target)}`);
						await browser.enter();
						await browser.wait(`${hasCurrentPage(target)} && document.activeElement === ${picker}`);
					}
					await browser.wait(hasCurrentPage("Overview"));
					await canvasMatches("dark");
					// The child is an opaque frame and Chromium may move it out of process. Wait out any
					// closing dropdown animation, then clip to the canvas below the parent controls.
					const preview = async () => {
						await browser.wait(`!document.querySelector('[role="listbox"]')?.getClientRects().length`);
						const box = await browser.box(".drawio-view iframe");
						const clip = { x: box.x + 3, y: box.y + 3, width: box.width - 6, height: box.height - 6, scale: 1 };
						const { data } = (await browser.call("Page.captureScreenshot", { format: "png", clip })) as {
							data: string;
						};
						return data;
					};
					const first = await preview();
					await browser.evaluate(`${picker}.focus()`);
					await openPicker("Overview");
					assert.deepEqual(
						await browser.evaluate(
							`Array.from(document.querySelectorAll('[role="listbox"] [role="option"]'), option => option.textContent)`,
						),
						["Overview", "Review <draft>"],
					);
					await browser.escape();
					await browser.wait(
						`/* after Escape */ ${hasCurrentPage("Overview")} && document.activeElement === ${picker}`,
					);
					await openPicker("Overview");
					await choosePage("Review <draft>", "End", 35);
					const second = await preview();
					assert.notEqual(second, first, "the diagram canvas should change, not just the picker");
					await browser.evaluate(`void (window.drawioFrame = ${frame})`);
					await setTheme("light");
					await canvasMatches("light");
					assert.equal(await browser.evaluate(`window.drawioFrame === ${frame}`), true);
					assert.equal(
						await browser.evaluate(`${hasCurrentPage("Review <draft>")} && document.activeElement === ${picker}`),
						true,
					);
					await setTheme("system");
					await canvasMatches("dark");
					await browser.colorScheme("light");
					await canvasMatches("light");
					if (name.endsWith(".svg")) {
						await browser.click(".drawio-export-svg");
						const vector = (await readDownload(join(downloadPath, "pages-export.svg"))).toString("utf8");
						assert.match(vector, /^<svg\b/);
						assert.match(vector, /Second page shape/);
						assert.doesNotMatch(vector, /First page shape|\bcontent=|mxfile/);
						await browser.click(".drawio-export-png");
						const png = await readDownload(join(downloadPath, "pages-export.png"));
						assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
						assert.ok(png.readUInt32BE(16) > 16 && png.readUInt32BE(16) <= MAX_PNG_SIDE);
						assert.ok(png.readUInt32BE(20) > 16 && png.readUInt32BE(20) <= MAX_PNG_SIDE);
						// Simulate the parent refusing the image URL without changing the open diagram.
						await browser.evaluate(`(() => {
							const original = URL.createObjectURL;
							URL.createObjectURL = () => { URL.createObjectURL = original; throw new Error('Test download refusal'); };
						})()`);
						await browser.click(".drawio-export-svg");
						await browser.wait(
							"document.querySelector('.drawio-view [role=alert]')?.textContent.includes('Could not export')",
						);
						await browser.evaluate(`${picker}.focus()`);
					}

					await openPicker("Review <draft>");
					await choosePage("Overview", "Home", 36);
					assert.notEqual(await preview(), second);
					assert.equal(
						await browser.evaluate("document.querySelector('.drawio-view').dataset.drawioStatus"),
						"ready",
					);
					assert.equal(await readFile(path, "utf8"), content);
				}

				await browser.leave();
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
