import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
} from "@earendil-works/pi-roam/v1/testing";

it(
	"lays out the palette filters in the Themes modal and keeps native search focus",
	{ skip: BROWSER_SKIP },
	async () => {
		const opened = await openPage(
			{
				plugins: [fileURLToPath(new URL("../", import.meta.url)), TEST_MODEL_PROVIDER, TEST_PLACES],
				as: owner,
				viewport: DESKTOP,
			},
			context,
		);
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
	async () => {
		const opened = await openPage(
			{
				plugins: [fileURLToPath(new URL("../", import.meta.url)), TEST_MODEL_PROVIDER, TEST_PLACES],
				as: owner,
				viewport: DESKTOP,
			},
			context,
		);
		try {
			const { browser } = opened;
			await opened.open("/?modal=pi.chrome.me/themes");
			const duplicate = '[data-theme-duplicate="github"]';
			await browser.wait(`document.querySelector('${duplicate}')?.disabled === false`);
			await browser.click(duplicate);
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
			await browser.wait(
				`document.querySelector('[data-theme-active]')?.dataset.themeActive === 'false' && ${canvas} === '#0d1117'`,
			);
			await browser.click(toggle);
			await browser.wait(`${canvas} === '#282a36'`);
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
	async () => {
		const opened = await openPage(
			{
				plugins: [fileURLToPath(new URL("../", import.meta.url)), TEST_MODEL_PROVIDER, TEST_PLACES],
				as: owner,
				viewport: DESKTOP,
			},
			context,
		);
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
					await tab();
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
