import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	ThingsList,
	type ViewId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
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
import { FlintVaultPreference } from "../contract.ts";
import { flintPaneRoute } from "../contract.web.ts";

it(
	"opens Flint preferences, uses the selected vault for daily notes and navigates to native Files",
	{ skip: BROWSER_SKIP, timeout: 105000 },
	async (test) => {
		const dir = await mkdtemp(join(tmpdir(), "flint-browser-"));
		test.after(() => rm(dir, { recursive: true, force: true }));
		const plugin = await stagePlugin(dir, "flint", [
			"@codemirror",
			"@lezer",
			"@marijn",
			"@replit",
			"crelt",
			"katex",
			"pele",
			"style-mod",
			"w3c-keyname",
		]);
		const page = await openPage(
			{ plugins: [dir, TEST_PLACES, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP },
			ctx,
		);
		const { server, browser } = page;
		try {
			const admin = await server.client(page.as, ctx);
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const machine = await admin.root(async (call) => {
				const things = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const held = await things.list.watch(call);
				const id = held.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
				await held.stop();
				assert.ok(id);
				return id;
			}, ctx);
			const repo = join(server.home, "repository");
			const vault = join(server.home, "JournalVault");
			const path = join(repo, "Readme.md");
			await mkdir(repo);
			await writeFile(path, "# Readme\n\n[section](#connect-a-cluster)\n");
			await mkdir(join(vault, ".obsidian"), { recursive: true });
			await writeFile(
				join(vault, ".obsidian", "daily-notes.json"),
				JSON.stringify({ folder: "Journal", format: "YYYY", template: "Template" }),
			);
			await writeFile(join(vault, "Template.md"), "# {{title}}\n\nFrom a template\n");
			const harness = await testHarness(
				server,
				{
					plugins: [plugin, TEST_PLACES, builtInPlugin("environments")],
					settings: "agent thing",
					location: { machine, folder: repo as FolderPath },
				},
				ctx,
			);
			try {
				const address = targetPath(
					[pi, harness.workspace],
					{ kind: "workspace", workspace: harness.workspace },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					["~side", "rcarmo.flint.pane", ...flintPaneRoute.format({ machine, path })],
				);
				const select = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
				const click = async (selector: string) => {
					await browser.wait(
						`${select(selector)}?.getBoundingClientRect().width>0 && !${select(selector)}.disabled`,
					);
					await browser.click(selector);
				};
				await page.open(address);
				assert.deepEqual(server.errors, []);
				await click('[aria-label="Flint preferences"]');
				await browser.wait(`!!${select("[data-flint-settings]")} && !!${select("[data-flint-vault]")}`);
				await click("[data-flint-select-vault]");
				await click('[data-files-entry="JournalVault"]');
				await browser.wait(
					`${select("[data-files-picker=folder]")}?.dataset.filesPickerAt===${JSON.stringify(vault)}`,
				);
				await click("[data-files-use]");
				await browser.wait(`${select("[data-flint-vault]")}?.textContent.includes('JournalVault')`);
				await admin.root(async (call) => {
					const pref = await call.get(MyPreferences, { key: FlintVaultPreference.name });
					const current = await pref.current.watch(call);
					assert.deepEqual(current.value?.value, { machine, folder: vault });
					await current.stop();
				}, ctx);
				await page.open(address);
				const daily = `[aria-label="Open today's daily note"]`;
				await browser.wait(`${select(daily)}?.title.includes('JournalVault/Journal/')`);
				await click(daily);
				const year = new Date().getFullYear();
				const note = join(vault, "Journal", `${year}.md`);
				await browser.wait(`!!${select(`[data-flint-viewer="${note}"] [data-flint-bar]`)}`);
				assert.equal(await readFile(note, "utf8"), `# ${year}\n\nFrom a template\n`);
				await assert.rejects(readFile(join(repo, `${year}.md`)), { code: "ENOENT" });
				for (const viewport of [PHONE, DESKTOP]) {
					await browser.size(viewport);
					for (const scheme of ["dark", "light"] as const) {
						await browser.colorScheme(scheme);
						// The host switches between phone and desktop layouts asynchronously.
						const bar = select(`[data-flint-viewer="${note}"] [data-flint-bar]`);
						await browser.wait(
							`matchMedia('(prefers-color-scheme: ${scheme})').matches && ${bar}?.clientWidth > 0 && !!${bar}.querySelector('[aria-label="Note actions"]')`,
						);
						assert.equal(
							await browser.evaluate(
								`${bar}.scrollWidth <= ${bar}.clientWidth && !document.querySelector('[data-flint-explorer]')`,
							),
							true,
						);
					}
				}
				await click('[aria-label="Open in Files"]');
				await browser.wait(`!!${select(`[data-files-path="${vault}"]`)}`);
				assert.deepEqual(browser.errors, []);
				assert.deepEqual(server.errors, []);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await page.close(ctx);
		}
	},
);
