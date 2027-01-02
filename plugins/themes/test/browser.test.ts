import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";

import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";

async function openThemes(test: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "themes-browser-"));
	test.after(() => rm(root, { recursive: true, force: true }));
	await stagePlugin(root, "themes");
	const opened = await openPage(
		{ plugins: [root, TEST_MODEL_PROVIDER, TEST_PLACES], as: owner, viewport: DESKTOP },
		context,
	);
	try {
		const pi = await opened.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		await testModelProvider(opened.server, { workspace: pi, by: opened.as }, context);
		return opened;
	} catch (error) {
		await opened.close(context);
		throw error;
	}
}

it(
	"lays out the palette filters in the Themes modal and keeps native search focus",
	{ skip: BROWSER_SKIP },
	async (test) => {
		const opened = await openThemes(test);
		try {
			const { browser } = opened;
			const searchSelector = "[data-themes-search]";
			const darkSelector = '[data-themes-filter="dark"]';
			const search = `document.querySelector(${JSON.stringify(searchSelector)})`;
			await opened.open("/?modal=pi.chrome.me/themes");
			await browser.wait(`${search} !== null`);
			assert.ok(await browser.evaluate(`document.activeElement !== ${search}`));

			for (const scheme of ["light", "dark"] as const) {
				await browser.colorScheme(scheme);
				for (const viewport of [DESKTOP, { ...DESKTOP, width: 520 }, PHONE, { ...PHONE, width: 320 }]) {
					await browser.size(viewport);
					const layout = await browser.evaluate<{ fits: boolean; wrapped: boolean }>(`(() => {
					const gallery = document.querySelector('[data-themes-gallery]');
					const { left, right } = gallery.getBoundingClientRect();
					const search = ${search}.getBoundingClientRect();
					const mode = gallery.querySelector('[role="group"][aria-label="Palette mode"]').getBoundingClientRect();
					return {
						fits: [search, mode].every(box => box.width > 0 && box.left >= Math.max(0, left) && box.right <= Math.min(innerWidth, right)),
						wrapped: mode.top >= search.bottom,
					};
				})()`);
					assert.deepEqual(layout, { fits: true, wrapped: viewport.phone }, `${scheme} at ${viewport.width}px`);
				}
			}

			// Centre the toolbar after resizing: at phone widths it starts under the modal footer.
			await browser.evaluate(
				`document.querySelector(${JSON.stringify(darkSelector)}).scrollIntoView({block:'center', behavior:'instant'})`,
			);
			await browser.click(darkSelector);
			await browser.wait(
				`document.querySelector(${JSON.stringify(darkSelector)}).getAttribute('aria-pressed') === 'true'`,
			);
			await browser.type(searchSelector, "a".repeat(210));
			await browser.wait(`${search}.value.length === 200`);
			await browser.wait(
				'document.querySelector("[data-themes-grid] output")?.textContent === "No matching palettes."',
			);
			await browser.escape();
			assert.equal(await browser.evaluate(`${search}.value`), "");
			assert.ok(
				await browser.evaluate(`document.activeElement === ${search} && ${search}.matches(':focus-visible')`),
			);
			assert.equal(
				await browser.evaluate(
					`document.querySelector(${JSON.stringify(darkSelector)}).getAttribute("aria-pressed")`,
				),
				"true",
			);
			assert.ok(await browser.evaluate("document.querySelector('[data-theme-card=\"dracula\"]') !== null"));
			assert.ok(await browser.evaluate("document.querySelector('[data-theme-card=\"solarized-light\"]') === null"));
			await browser.leave();
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(opened.server.errors, []);
		} finally {
			await opened.close(context);
		}
	},
);

it(
	"keeps a focused draft through live scheme changes and switches saved folder themes in one click",
	{ skip: BROWSER_SKIP, timeout: 120000 },
	async (test) => {
		const opened = await openThemes(test);
		try {
			const { browser } = opened;
			await opened.open("/?modal=pi.chrome.me/themes");
			const duplicate = '[data-theme-duplicate="github"]';
			await browser.wait(`document.querySelector('${duplicate}')?.disabled === false`);
			await browser.click(duplicate);
			const copied = '[data-folder-theme][tabindex="-1"]';
			await browser.wait(`document.activeElement?.matches(${JSON.stringify(copied)})`);
			await browser.click(`${copied} [aria-label="Open GitHub theme"]`);
			await browser.wait(`document.querySelector('[data-theme-editor]')`);
			const field = `document.querySelector('[data-theme-token="accent"] input[aria-label$="hex"]')`;
			const editor = `document.querySelector('[data-theme-editor]')`;
			const preview = `[data-theme-preview-folder] [role="checkbox"], [data-theme-preview-folder][role="checkbox"]`;
			assert.equal(
				await browser.evaluate(`document.querySelector('[data-theme-active]').dataset.themeActive`),
				"false",
			);
			assert.equal(
				await browser.evaluate(`document.querySelector('[data-themes-gallery]') === null`),
				true,
				"opens outside preferences",
			);
			await browser.click('[data-theme-glow] [role="checkbox"], [data-theme-glow][role="checkbox"]');
			await browser.click(preview);
			await browser.wait('document.documentElement.dataset.piTheme === "custom"');
			await browser.evaluate(`(() => {const input=${field};input.focus();input.select()})()`);
			await browser.call("Input.insertText", { text: "#3050c0" });
			await browser.evaluate(
				`(() => {const input=${field};input.scrollIntoView({block:"center"});input.setSelectionRange(2,5);})()`,
			);
			for (const viewport of [DESKTOP, PHONE, { ...PHONE, width: 320 }]) {
				await browser.size(viewport);
				for (const scheme of ["dark", "light"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(`document.documentElement.dataset.colorScheme === '${scheme}'`);
					assert.deepEqual(
						await browser.evaluate(
							`(() => {const e=${editor},input=${field};return [e.scrollWidth<=e.clientWidth,e.getBoundingClientRect().right<=innerWidth,document.activeElement===input,input.selectionStart,input.selectionEnd,input.value];})()`,
						),
						[true, true, true, 2, 5, "#3050c0"],
						`${scheme}, ${viewport.width}px`,
					);
				}
			}
			await browser.call("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
			assert.ok(
				await browser.evaluate(
					`matchMedia('(forced-colors: active)').matches && document.activeElement===${field} && getComputedStyle(document.querySelector('[data-theme-save]')).boxShadow==='none'`,
				),
			);
			await browser.colorScheme("light");
			await browser.click(preview);
			await browser.wait("!document.documentElement.dataset.piTheme");
			assert.ok(
				await browser.evaluate(
					`(() => { const save=document.querySelector('[data-theme-save]');save.scrollIntoView({block:'center'});const r=save.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight; })()`,
				),
				"Save is reachable",
			);
			await browser.size(DESKTOP);
			const github = await browser.evaluate<string>("location.pathname");
			const toggle = "[data-theme-activate]";
			const canvas = `document.documentElement.style.getPropertyValue("--semantic-color-background-canvas")`;
			await browser.click("[data-theme-save]");
			await browser.wait('document.body.textContent.includes("Saved.")');
			await browser.click(toggle);
			await browser.wait(`${canvas} === '#ffffff'`);
			await browser.colorScheme("dark");
			await browser.wait(`${canvas} === '#0d1117'`);
			await opened.open("/?modal=pi.chrome.me/themes");
			await browser.click('[data-theme-duplicate="dracula"]');
			const useDracula = `${copied} [aria-label="Use Dracula theme in this folder"]`;
			await browser.wait(
				`document.querySelector(${JSON.stringify(useDracula)})?.getAttribute('aria-disabled') !== 'true' && !!document.querySelector(${JSON.stringify(useDracula)}) && ${canvas} === '#0d1117'`,
			);
			await browser.click(useDracula);
			await browser.wait(`${canvas} === '#282a36' && !!document.querySelector('[data-themes-gallery]')`);
			await opened.open(github);
			await browser.wait(
				`document.querySelector('[data-theme-active]')?.dataset.themeActive === 'false' && ${canvas} === '#282a36'`,
			);
			await browser.click(toggle);
			await browser.wait(`${canvas} === '#0d1117'`);
			await browser.click(toggle);
			await browser.wait("!document.documentElement.dataset.piTheme");
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(opened.server.errors, []);
		} finally {
			await opened.close(context);
		}
	},
);

it(
	"keeps activation at the top and the template keyboard flow usable at both widths and schemes",
	{ skip: BROWSER_SKIP, timeout: 120000 },
	async (test) => {
		const opened = await openThemes(test);
		try {
			const { browser } = opened;
			const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
			const editor = element("[data-theme-editor]");
			const activate = element("[data-theme-activate]");
			const picker = element("[data-theme-template]");
			const search = element("[data-theme-template-search]");
			const apply = element("[data-theme-template-apply]");
			const reload = element("[data-theme-reload]");
			const cancel = element("[data-things-confirm-cancel]");
			const field = element('[data-theme-token="accent"] input[aria-label$="hex"]');
			const active = (target: string) => `document.activeElement === ${target}`;
			const tab = async () => {
				for (const type of ["rawKeyDown", "keyUp"])
					await browser.call("Input.dispatchKeyEvent", {
						type,
						key: "Tab",
						code: "Tab",
						windowsVirtualKeyCode: 9,
					});
			};
			await opened.open("/?modal=pi.chrome.me/themes");
			await browser.click('[data-theme-duplicate="github"]');
			const copy = '[data-folder-theme][tabindex="-1"] [aria-label="Open GitHub theme"]';
			await browser.wait(`${element(copy)}?.disabled === false`);
			await browser.click(copy);
			await browser.wait(`${editor} && ${activate}?.disabled === false`);
			const path = await browser.evaluate<string>("location.pathname");

			for (const viewport of [DESKTOP, { ...PHONE, width: 320 }]) {
				await browser.size(viewport);
				for (const first of ["light", "dark"] as const) {
					await browser.colorScheme(first);
					await opened.open(path);
					await browser.wait(`${editor} && ${activate}?.disabled === false`);
					assert.equal(await browser.evaluate(`matchMedia('(prefers-color-scheme: ${first})').matches`), true);
					assert.equal(
						await browser.evaluate(`(() => {
						const e = ${editor}, a = ${activate}, p = ${picker};
						const frame = e.getBoundingClientRect();
						return e.querySelectorAll('[data-theme-activate]').length === 1 &&
							a.getBoundingClientRect().bottom <= p.getBoundingClientRect().top &&
							[a, p, ${apply}, ${reload}].every(control => {
								const r = control.getBoundingClientRect();
								return r.width > 0 && r.left >= frame.left && r.right <= Math.min(frame.right, innerWidth);
							});
					})()`),
						true,
						`${first} at ${viewport.width}px`,
					);
					const savedAccent = await browser.evaluate<string>(`${field}.value`);
					await browser.evaluate(`(${activate}).focus()`);
					for (let count = 0; count < 5 && !(await browser.evaluate(active(picker))); count++) await tab();
					await browser.wait(active(picker));
					assert.equal(await browser.evaluate(`${picker}.matches(':focus-visible')`), true);
					await browser.enter();
					await browser.wait(active(search));
					await browser.call("Input.insertText", { text: "nord" });
					const before = await browser.evaluate<string>(`getComputedStyle(${search}).color`);
					const live = first === "light" ? "dark" : "light";
					await browser.colorScheme(live);
					await browser.wait(
						`matchMedia('(prefers-color-scheme: ${live})').matches && ${active(search)} && getComputedStyle(${search}).color !== ${JSON.stringify(before)}`,
					);
					assert.equal(await browser.evaluate(`${search}.value`), "nord");
					assert.notEqual(await browser.evaluate(`getComputedStyle(${search}).color`), before);
					await browser.enter();
					await browser.wait(`${active(picker)} && ${picker}.textContent.includes('Nord (Dark)')`);
					assert.equal(await browser.evaluate(`${element("[data-theme-save]")}.disabled`), true);
					await tab();
					await browser.wait(active(apply));
					await browser.enter();
					await browser.wait(`${active(apply)} && ${field}.value === '#88c0d0'`);
					assert.match(await browser.text("[data-theme-active]"), /Inactive \(stored palette\) · GitHub/);
					await browser.enter();
					await browser.wait(active(cancel));
					const confirmationFits = await browser.evaluate<boolean>(`(() => {
						const { left, right, top, bottom } = ${cancel}.closest('[role="dialog"]').getBoundingClientRect();
						return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
					})()`);
					assert.ok(confirmationFits);
					await browser.escape();
					await browser.wait(active(apply));
					assert.equal(await browser.evaluate(`${field}.value`), "#88c0d0");
					assert.equal(await browser.evaluate(`${element("[data-theme-save]")}.disabled`), false);
					await tab();
					await browser.wait(active(reload));
					await browser.enter();
					await browser.wait(active(cancel));
					await tab();
					await browser.wait(active(element("[data-things-confirm-go]")));
					await browser.enter();
					await browser.wait(`${active(reload)} && ${reload}.getAttribute('aria-disabled') === 'true'`);
					assert.equal(await browser.evaluate(`${field}.value`), savedAccent);
					assert.equal(await browser.evaluate(`${element("[data-theme-save]")}.disabled`), true);
				}
			}
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(opened.server.errors, []);
		} finally {
			await opened.close(context);
		}
	},
);

it(
	"fits the folder import and preserves the paste and focus through a live scheme change",
	{ skip: BROWSER_SKIP, timeout: 120000 },
	async (test) => {
		const opened = await openThemes(test);
		try {
			const { browser } = opened;
			await browser.colorScheme("light");
			await opened.open("/?modal=pi.chrome.me/themes");
			const copy = '[data-theme-duplicate="github"]';
			await browser.wait(`document.querySelector('${copy}')?.disabled === false`);
			await browser.click(copy);
			await browser.wait(`!!document.querySelector('[aria-label="Use GitHub theme in this folder"]')`);
			// PI_ROAM_SHOTS=<scratch folder> captures both versions of this same fixture.
			if (process.env.PI_ROAM_SHOTS) {
				const root = `[data-themes-folder-themes]`;
				const fore = `getComputedStyle(document.querySelector('${root}')).color`;
				const light = await browser.evaluate(fore);
				for (const scheme of ["light", "dark"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(
						`matchMedia('(prefers-color-scheme: ${scheme})').matches && ${scheme === "dark" ? `${fore} !== ${JSON.stringify(light)}` : "true"}`,
					);
					await browser.evaluate(`(async () => {
						await document.fonts.ready;
						for (let el = document.querySelector('${root}').parentElement; el; el = el.parentElement) el.scrollTop = 0;
						await Promise.allSettled(document.getAnimations().filter(a => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished));
						await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
						return true;
					})()`);
					await browser.screenshot(
						join(process.env.PI_ROAM_SHOTS, scheme === "dark" ? "themes-dialog-dark.png" : "themes-dialog.png"),
					);
				}
			}
			await browser.size({ ...PHONE, width: 320 });
			const trigger = "[data-themes-folder-themes] [data-theme-import-open]";
			await browser.evaluate(`document.querySelector('${trigger}').scrollIntoView({ block: 'center' })`);
			await browser.click(trigger);
			const selector = "[data-theme-import]";
			const sample =
				'{"name":"Lab preview","type":"light","colors":{"editor.background":"#ffffff","editor.foreground":"#252525"}}';
			await browser.wait(`!!document.querySelector('${selector}')`);
			await browser.evaluate(`document.querySelector('${selector}').scrollIntoView({ block: 'center' })`);
			await browser.click(selector);
			await browser.call("Input.insertText", { text: sample });
			await browser.wait(
				`document.querySelector('[data-theme-import-preview]')?.textContent.includes('Lab preview')`,
			);
			await browser.wait(`document.activeElement === document.querySelector('${selector}')`);
			for (const scheme of ["dark", "light"] as const) {
				await browser.colorScheme(scheme);
				await browser.wait(`matchMedia('(prefers-color-scheme: ${scheme})').matches`);
				const actual = await browser.evaluate(`(() => {
				const folder = document.querySelector('[data-themes-folder-themes]');
				const paste = document.querySelector('${selector}');
				const box = paste.getBoundingClientRect();
				return [folder.scrollWidth <= folder.clientWidth, box.left >= 0 && box.right <= innerWidth, document.activeElement === paste, paste.value];
			})()`);
				assert.deepEqual(actual, [true, true, true, sample], scheme);
			}
			const long = "L".repeat(200);
			await browser.evaluate(`document.querySelector('${selector}').select()`);
			await browser.call("Input.insertText", { text: sample.replace("Lab preview", long) });
			const create = "[data-theme-import-create]";
			await browser.wait(`document.querySelector('${create}')?.disabled === false`);
			await browser.evaluate(`document.querySelector('${create}').scrollIntoView({ block: 'center' })`);
			await browser.click(create);
			const use = `[aria-label="Use ${long} in this folder"]`;
			await browser.wait(
				`!!document.querySelector('${use}') && document.querySelector('${use}').getAttribute('aria-disabled') !== 'true'`,
			);
			const fits = `(() => {
				const folder = document.querySelector('[data-themes-folder-themes]');
				return folder.scrollWidth <= folder.clientWidth && folder.getBoundingClientRect().right <= innerWidth;
			})()`;
			assert.ok(await browser.evaluate(fits), "Long copied name and creation status fit at 320px");
			await browser.click(use);
			await browser.wait(
				`document.querySelector('[data-themes-folder-selection]')?.textContent.includes('${long}')`,
			);
			assert.ok(await browser.evaluate(fits), "Long selected name fits at 320px");
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(opened.server.errors, []);
		} finally {
			await opened.close(context);
		}
	},
);
