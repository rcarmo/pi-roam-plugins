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
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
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
import { paneAgentScript } from "../../../shared/test/pane-agent-script.node.ts";
import { makeFixtureMachine, stageRemoteMachine } from "../../../shared/test/remote-machine.node.ts";
import { encodeThingSpot } from "../../../shared/thing-editor/target.ts";
import { DrawioDiagramKind, MAX_PNG_SIDE } from "../contract.ts";
import { DrawioPane } from "../contract.web.ts";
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

it(
	"uses native Make and the Thing picker, reloads a saved revision, and edits a remote file",
	{ skip: BROWSER_SKIP, timeout: 200_000 },
	async () => {
		const staged = await stageDrawio();
		try {
			const { fixture, remoteHome } = await stageRemoteMachine(staged.root);
			const diagramXml = await readFile(new URL("fixtures/example.drawio", import.meta.url), "utf8");
			const file = join(remoteHome, "tmp", "remote.drawio");
			await writeFile(file, diagramXml);
			const page = await openPage(
				{ plugins: [staged.root, fixture, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: DESKTOP },
				ctx,
			);
			try {
				const { browser, server, as } = page;
				const { pi, ordinary, admin, tao } = await makeFixtureMachine(server, as);
				const h = await testHarness(
					server,
					{
						plugins: [staged.plugin, fixture, TEST_PLACES, builtInPlugin("environments")],
						settings: "agent thing",
						location: { machine: ordinary, folder: server.home as FolderPath },
					},
					ctx,
				);
				try {
					const { workspace } = h;
					const { thing } = await server.host.root(
						async (c) =>
							makeThing(
								await c.get(Things, {}),
								DrawioDiagramKind,
								{
									workspace,
									name: "Fixture diagram",
									by: { kind: "person", person: as.person },
									input: { xml: diagramXml },
								},
								c,
							),
						ctx,
					);
					const waitFor = (selector: string) =>
						browser.wait(`document.querySelector(${JSON.stringify(selector)}) !== null`);
					const ready = '[data-drawio-status="ready"]';
					let frame = ".drawio-view iframe";
					const sessionPath = targetPath([pi, workspace], { kind: "workspace", workspace });
					await page.open(sessionPath);
					await waitFor("[data-coding-add]");
					await browser.click("[data-coding-add]");
					await waitFor("[data-coding-add-new]");
					await browser.click("[data-coding-add-new]");
					await waitFor(`[data-things-make="${DrawioDiagramKind.name}"]`);
					await browser.click(`[data-things-make="${DrawioDiagramKind.name}"]`);
					await waitFor(ready);
					await page.open(targetPath([pi, workspace], { kind: "thing", workspace, thing }));
					await waitFor(ready);
					const focusCanvas = async () => {
						const box = await browser.box(frame);
						for (const type of ["mousePressed", "mouseReleased"])
							await browser.call("Input.dispatchMouseEvent", {
								type,
								x: box.x + box.width * 0.63,
								y: box.y + box.height * 0.48,
								button: "left",
								clickCount: 1,
							});
					};
					const key = async (key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) => {
						for (const type of ["keyDown", "keyUp"])
							await browser.call("Input.dispatchKeyEvent", {
								type,
								key,
								code,
								windowsVirtualKeyCode,
								modifiers,
							});
					};
					const clearPage = async () => {
						await focusCanvas();
						await key("a", "KeyA", 65, 2);
						await key("Delete", "Delete", 46);
						await waitFor(
							`${frame.startsWith("[data-drawio-shown]") ? "[data-drawio-shown] " : ""}[data-drawio-status="unsaved"]`,
						);
					};
					const saved = () =>
						admin.root(
							async (c) =>
								withTicks(
									await c.get(DrawioDiagramKind.contract, { workspace, thing }),
									"read",
								)!.inspectDiagram({}, c),
							ctx,
						);
					await clearPage();
					const initialFrame = await browser.evaluate<string>(
						`document.querySelector(${JSON.stringify(frame)}).src`,
					);
					for (const [width, scheme] of [
						[DESKTOP.width, "dark"],
						[850, "dark"],
						[850, "light"],
						[DESKTOP.width, "light"],
					] as const) {
						await browser.colorScheme(scheme);
						await browser.size({ width, height: 820, phone: false });
						const currentFrame = await browser.evaluate<string>(
							`document.querySelector(${JSON.stringify(frame)}).src`,
						);
						assert.equal(currentFrame, initialFrame);
						await waitFor('[data-drawio-status="unsaved"]');
					}
					await browser.click(".drawio-save");
					await waitFor('[data-drawio-status="saved"]');
					const first = await saved();
					assert.equal(first.pages[0]?.nodeCount, 0);
					await admin.root(async (c) => {
						const write = withTicks(await c.get(DrawioDiagramKind.contract, { workspace, thing }), "write")!;
						assert.equal(
							(
								await write.saveDiagram(
									{ xml: diagramXml.replace("Client", "Saved remotely"), expectedRevision: first.revision! },
									c,
								)
							).ok,
							true,
						);
					}, ctx);
					await browser.wait(
						`document.querySelector(${JSON.stringify(frame)})?.src !== ${JSON.stringify(initialFrame)} && document.querySelector(${JSON.stringify(ready)}) !== null`,
					);
					const downloadPath = join(server.home, "thing-downloads");
					await mkdir(downloadPath);
					await browser.call("Browser.setDownloadBehavior", {
						behavior: "allow",
						browserContextId: browser.context,
						downloadPath,
					});
					await browser.click(".drawio-export-svg");
					assert.match(
						(await readDownload(join(downloadPath, "Fixture diagram-export.svg"))).toString("utf8"),
						/Saved remotely/,
					);
					await browser.click(".drawio-export-png");
					assert.ok(
						(await readDownload(join(downloadPath, "Fixture diagram-export.png")))
							.subarray(1, 4)
							.equals(Buffer.from("PNG")),
					);
					const pickerPath = targetPath([pi, workspace], { kind: "workspace", workspace }, undefined, [
						"~side",
						DrawioPane.part,
					]);
					await page.open(pickerPath);
					const pick = async (label: string, option: string) => {
						const selector = `[data-drawio-shown] button[aria-label=${JSON.stringify(label)}]`;
						await waitFor(selector);
						await browser.click(selector);
						const row = `Array.from(document.querySelectorAll('[role=option]')).find(e=>e.textContent?.trim()===${JSON.stringify(option)})`;
						await browser.wait(`Boolean(${row})`);
						await browser.evaluate(`${row}.click()`);
					};
					await pick("Pick a Draw.io diagram", "Fixture diagram");
					await waitFor(`[data-drawio-shown] ${ready}`);
					await page.open(pickerPath);
					await pick("Machine", "tao");
					await browser.type("[data-drawio-shown] [data-drawio-file-path]", "~/tmp/remote.drawio");
					await browser.click("[data-drawio-shown] [data-drawio-open-file]");
					await waitFor(`[data-drawio-shown] ${ready}`);
					frame = "[data-drawio-shown] .drawio-view iframe";
					await clearPage();
					await browser.click("[data-drawio-shown] .drawio-save");
					await waitFor('[data-drawio-shown] [data-drawio-status="saved"]');
					assert.equal(parseDiagram(await readFile(file, "utf8")).inspection.pages[0]?.nodeCount, 0);
					assert.equal((await saved()).pages[0]?.nodeCount, 2);
					const agent = await paneAgentScript(
						server,
						workspace,
						[
							`return await tools.rcarmo__drawio__diagram__close({});`,
							`return await tools.rcarmo__drawio__diagram__open({ diagram: ${JSON.stringify(thing)} });`,
							`return await tools.rcarmo__drawio__diagram__open({ machine: "tao", path: "~/tmp/remote.drawio" });`,
						],
						ctx,
					);
					const tab = (segment: string) =>
						`[data-pane-tab=${JSON.stringify(`side:${DrawioPane.part}/${encodeURIComponent(segment)}`)}]`;
					const thingTab = tab(encodeThingSpot({ kind: "thing", thing }));
					const fileTab = tab(`${tao}:${file}`);
					await agent(0);
					await browser.wait(
						`!document.querySelector(${JSON.stringify(fileTab)}) && !document.querySelector(${JSON.stringify(thingTab)})`,
					);
					await agent(1);
					await waitFor(thingTab);
					await browser.click(thingTab);
					await waitFor(`[data-drawio-shown] ${ready}`);
					await agent(2);
					await waitFor(fileTab);
					await browser.click(fileTab);
					await waitFor(`[data-drawio-shown] ${ready}`);
				} finally {
					await h.close(ctx);
				}
			} finally {
				await page.close(ctx);
			}
		} finally {
			await staged.close();
		}
	},
);
