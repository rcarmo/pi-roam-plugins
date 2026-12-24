import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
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
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { parseDiagram } from "../mxgraph-xml.ts";
import { stageDrawio } from "./stage.ts";

it(
	"edits and saves XML and SVG offline from Files, and opens read-only for a viewer",
	{
		skip: BROWSER_SKIP || (!process.env.RCARMO_DRAWIO_WAR && "set RCARMO_DRAWIO_WAR to the pinned archive"),
		timeout: 90_000,
	},
	async (test) => {
		const { plugin, close } = await stageDrawio();
		test.after(close);
		const opened = await openPage(
			{ plugins: [plugin, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: DESKTOP },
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
					plugins: [plugin, TEST_PLACES, builtInPlugin("environments")],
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
					await key("a", "KeyA", 65, 2);
					await key("Delete", "Delete", 46);
					await browser.wait("document.querySelector('[data-drawio-status=\"unsaved\"]') !== null");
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
