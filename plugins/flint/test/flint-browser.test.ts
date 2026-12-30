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
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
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
import { FlintAutosavePreference, FlintVaultPreference } from "../contract.ts";
import { flintPaneRoute } from "../contract.web.ts";

// Use Chromium's colour conversion so this covers RGB and wide-gamut theme tokens.
function readCompletionColours(option: HTMLElement) {
	const { backgroundColor: background } = getComputedStyle(option);
	const { color } = getComputedStyle(option.querySelector(".cm-completionLabel")!);
	const pixel = document.createElement("canvas");
	pixel.width = pixel.height = 1;
	const canvas = pixel.getContext("2d", { willReadFrequently: true })!;
	const luminance = (value: string) => {
		canvas.clearRect(0, 0, 1, 1);
		canvas.fillStyle = value;
		canvas.fillRect(0, 0, 1, 1);
		const channels = [...canvas.getImageData(0, 0, 1, 1).data];
		if (channels[3] !== 255) throw new Error(`Expected an opaque completion colour: ${value}`);
		return channels.slice(0, 3).reduce((sum, channel, i) => {
			const c = channel / 255;
			return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
		}, 0);
	};
	const a = luminance(background);
	const b = luminance(color);
	const surface = getComputedStyle(option.closest(".cm-tooltip-autocomplete")!).backgroundColor;
	return { surface, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
}

it(
	"keeps spaces in the picked vault, isolates the machine and adapts loaded controls and completion colours",
	{ skip: BROWSER_SKIP, timeout: 120000 },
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
			const parent = join(server.home, "MarkedVault");
			const name = "JournalVault ";
			const vault = join(parent, name);
			const trimmedVault = join(parent, name.trimEnd());
			const path = join(repo, "Readme.md");
			await mkdir(repo);
			await writeFile(path, "# Readme\n\n[section](#connect-a-cluster)\n");
			await mkdir(vault, { recursive: true });
			await mkdir(trimmedVault);
			await mkdir(join(parent, ".obsidian"));
			await writeFile(
				join(parent, ".obsidian", "daily-notes.json"),
				JSON.stringify({ folder: "Journal", format: "YYYY", template: "Template" }),
			);
			await writeFile(join(parent, "Template.md"), "# {{title}}\n\nOutside the selected vault\n");
			const tags = join(vault, "Tags.md");
			await writeFile(tags, "# Tags\n\n#review #reviews\n");
			await admin.root(async (call) => {
				const pref = await call.get(MyPreferences, { key: FlintAutosavePreference.name });
				await pref.set({ version: FlintAutosavePreference.version, value: false }, call);
			}, ctx);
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
				const address = (path: string, device = machine) =>
					targetPath(
						[pi, harness.workspace],
						{ kind: "workspace", workspace: harness.workspace },
						{ kind: "app", app: "pi.coding.app" as ViewId },
						["~side", "rcarmo.flint.pane", ...flintPaneRoute.format({ machine: device, path })],
					);
				const select = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
				const click = async (selector: string) => {
					await browser.wait(
						`${select(selector)}?.getBoundingClientRect().width>0 && !${select(selector)}.disabled`,
					);
					await browser.click(selector);
				};
				const viewer = (path: string) => `[data-flint-viewer=${JSON.stringify(path)}]`;
				const bar = (path: string) => `${viewer(path)} [data-flint-bar]`;
				const ctl = (path: string, label: string) => `${bar(path)} [aria-label=${JSON.stringify(label)}]`;
				await page.open(address(path));
				assert.deepEqual(server.errors, []);
				await click(ctl(path, "Flint preferences"));
				await browser.wait(`!!${select("[data-flint-settings]")} && !!${select("[data-flint-vault]")}`);
				await click("[data-flint-select-vault]");
				await click('[data-files-entry="MarkedVault"]');
				await click(`[data-files-entry=${JSON.stringify(name)}]`);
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
				const now = new Date();
				const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
				const note = join(vault, `${date}.md`);
				// Run twice: a cold route can show empty-pane actions before the note resolves.
				for (let visit = 0; visit < 2; visit++) {
					await page.open(address(path));
					const daily = ctl(path, "Open today's daily note");
					await browser.wait(`${select(daily)}?.title.endsWith(${JSON.stringify(note)})`);
					await click(daily);
					await browser.wait(
						`!!${select(`${viewer(note)} [data-flint-cm]`)}?.shadowRoot?.querySelector('.cm-content')`,
					);
					assert.equal(await readFile(note, "utf8"), `# ${date}\n`);
				}
				await assert.rejects(readFile(join(repo, `${date}.md`)), { code: "ENOENT" });
				await assert.rejects(readFile(join(trimmedVault, `${date}.md`)), { code: "ENOENT" });
				await assert.rejects(readFile(join(parent, "Journal", `${now.getFullYear()}.md`)), { code: "ENOENT" });
				await click(ctl(note, "Open in Files"));
				await browser.wait(`!!${select(`[data-files-path="${vault}"]`)}`);

				// Even at a path below the preference, another machine uses automatic discovery.
				const otherMachine = await server.host.root(
					async (call) => {
						const things = await call.get(Things, {});
						return (
							await makeThing(
								things,
								ThisDevice,
								{
									workspace: pi,
									name: "Other fixture machine",
									by: { kind: "person", person: page.as.person },
									input: {},
								},
								call,
							)
						).thing;
					},
					ctx,
					{ principal: page.as },
				);
				assert.notEqual(otherMachine, machine);
				await page.open(address(tags, otherMachine));
				await browser.wait(`!${select(ctl(tags, "New note"))}?.disabled && !!${select(ctl(tags, "New note"))}`);
				await click(ctl(tags, "Open in Files"));
				await browser.wait(`!!${select(`[data-files-path="${parent}"]`)}`);

				// The same selected folder now has local daily settings. Both creation and reopening
				// must use its literal folder and template names, not the trimmed sibling's paths.
				await mkdir(join(vault, ".obsidian"));
				await writeFile(
					join(vault, ".obsidian", "daily-notes.json"),
					JSON.stringify({ folder: " Journal", format: "YYYY", template: " Template" }),
				);
				await writeFile(join(vault, " Template.md"), "# {{title}}\n\nFrom the exact vault\n");
				await writeFile(join(trimmedVault, "Template.md"), "From the wrong vault\n");
				const templated = join(vault, " Journal", `${now.getFullYear()}.md`);
				for (let visit = 0; visit < 2; visit++) {
					await page.open(address(path));
					const daily = ctl(path, "Open today's daily note");
					await browser.wait(`${select(daily)}?.title.endsWith(${JSON.stringify(templated)})`);
					await click(daily);
					await browser.wait(
						`!!${select(`${viewer(templated)} [data-flint-cm]`)}?.shadowRoot?.querySelector('.cm-content')`,
					);
					assert.equal(await readFile(templated, "utf8"), `# ${now.getFullYear()}\n\nFrom the exact vault\n`);
					if (visit === 0) await rm(join(vault, " Template.md")); // Reopening never needs the template.
				}
				await assert.rejects(readFile(join(trimmedVault, " Journal", `${now.getFullYear()}.md`)), {
					code: "ENOENT",
				});

				for (const viewport of [PHONE, DESKTOP]) {
					await browser.size(viewport);
					await browser.colorScheme("dark");
					await page.open(address(note));
					const header = select(bar(note));
					const shadow = `${select(`${viewer(note)} [data-flint-cm]`)}?.shadowRoot`;
					const editor = `${shadow}?.querySelector('.cm-content')`;
					await browser.wait(
						`!!${editor} && ${header}?.clientWidth > 0 && !${select(ctl(note, "New note"))}?.disabled`,
					);
					await browser.evaluate(`${editor}.focus()`);
					for (const type of ["keyDown", "keyUp"])
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "End",
							code: "End",
							modifiers: 2,
							windowsVirtualKeyCode: 35,
						});
					await browser.call("Input.insertText", { text: "Text #rev" });
					const selected = `${shadow}?.querySelector('.cm-tooltip-autocomplete li[aria-selected=true]')`;
					await browser.wait(`${selected}?.textContent === 'review'`);
					const sample = `(${readCompletionColours})(${selected})`;
					await browser.evaluate(`window.flintCompletion = ${selected}`);
					let darkSurface: string | undefined;
					for (const scheme of ["dark", "light"] as const) {
						await browser.colorScheme(scheme);
						await browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches &&
							${selected} && (${sample}).surface !== ${JSON.stringify(darkSurface ?? "")}`);
						const result = await browser.evaluate<ReturnType<typeof readCompletionColours>>(sample);
						const measurement = `${viewport.width}px ${scheme}: ${result.contrast.toFixed(2)}:1`;
						assert.ok(result.contrast >= 4.5, measurement);
						test.diagnostic(measurement);
						if (scheme === "dark") darkSurface = result.surface;
						assert.equal(
							await browser.evaluate(`window.flintCompletion === ${selected} &&
							${shadow}.activeElement === ${editor} && ${header}.scrollWidth <= ${header}.clientWidth &&
							!document.querySelector('[data-flint-explorer]')`),
							true,
						);
					}
				}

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
