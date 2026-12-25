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

			await browser.click(darkSelector);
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
