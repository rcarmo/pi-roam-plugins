import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandInsOptions, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { Theme as ChromeTheme } from "@earendil-works/pi-roam/v1/web/chrome";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import { PalettePreference, StripedTablesPreference, TintPreference } from "../contract.ts";
import { THEME_HEAD_SCRIPT } from "../head-script.ts";
import { REMEMBERED_KEY, readRememberedTheme } from "../remembered.ts";
import themesWeb from "../web.tsx";

const pi = ids.workspace("pi");
const STRIPES_ATTR = "data-rcarmo-striped-tables";

function Root() {
	const Page = useRegistry(PageRoot);
	return Page === undefined ? null : <Page />;
}

async function openGallery(test: TestContext, options: Partial<PageStandInsOptions> = {}) {
	const page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [
				[PalettePreference, "default"],
				[TintPreference, ""],
				[ChromeTheme, "system"],
			],
			builtIns: ["things", "chrome", "commands", "preferences"],
			facets: [{ name: "rcarmo.themes", facet: themesWeb }],
			address: "/?modal=pi.chrome.me/themes",
			...options,
		},
		context,
	);
	test.after(() => page.close(context));
	return page;
}

it("renders the Themes swatch gallery, switches palettes live, and supports Default accent tinting", async (test) => {
	const page = await openGallery(test);
	page.render(<Root />);
	await waitFor(() => assert.ok(document.querySelector("[data-themes-gallery]") !== null, "renders Themes gallery"));
	assert.ok(document.querySelector("[data-themes-icon]") !== null, "renders the Pi Mosaic & Wire ThemesIcon");
	assert.equal(document.querySelectorAll("[data-theme-card]").length, 56, "renders all 56 theme cards");

	const draculaCard = document.querySelector<HTMLButtonElement>('[data-theme-card="dracula"]');
	assert.ok(draculaCard !== null);
	await page.user.click(draculaCard);

	await waitFor(() => {
		assert.equal(document.documentElement.dataset.piTheme, "dracula");
		assert.equal(document.documentElement.dataset.colorScheme, "dark");
		assert.equal(document.documentElement.style.getPropertyValue("--semantic-color-background-canvas"), "#282a36");
	});

	// Clicking a Default tint swatch returns to Default and applies the custom accent tint.
	const emeraldSwatch = document.querySelector<HTMLButtonElement>('[data-themes-tint-swatch="#469b6e"]');
	assert.ok(emeraldSwatch !== null);
	await page.user.click(emeraldSwatch);

	await waitFor(() => {
		assert.equal(document.documentElement.dataset.piTheme, undefined);
		assert.equal(document.documentElement.dataset.piTint, "#469b6e");
		assert.equal(
			document.documentElement.style.getPropertyValue("--semantic-color-background-fill-selected"),
			"#469b6e",
		);
	});

	assert.deepEqual(page.errors, []);
});

it("persists the Striped tables checkbox independently of the palette", async (test) => {
	const page = await openGallery(test);
	page.render(<Root />);
	const root = document.documentElement;
	const checkbox = await page.screen.findByRole("checkbox", { name: "Striped tables" });
	const stripesWrites = () =>
		page.log.calls
			.filter(
				({ contract, params, method }) =>
					contract === MyPreferences.name && params.key === StripedTablesPreference.name && method === "set",
			)
			.map(({ args }) => args);

	assert.equal(checkbox.getAttribute("aria-checked"), "false");
	assert.equal(root.hasAttribute(STRIPES_ATTR), false);
	assert.equal(localStorage.getItem(REMEMBERED_KEY), null);
	assert.deepEqual(stripesWrites(), []);

	await page.user.click(checkbox);
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "true");
		assert.equal(root.hasAttribute(STRIPES_ATTR), true);
		assert.equal(root.dataset.piTheme, undefined);
		assert.equal(readRememberedTheme().stripedTables, true);
	});
	assert.deepEqual(stripesWrites(), [{ version: 1, value: true }]);

	await page.user.click(await page.screen.findByRole("button", { name: /Dracula/ }));
	await waitFor(() => assert.equal(root.dataset.piTheme, "dracula"));
	assert.equal(checkbox.getAttribute("aria-checked"), "true");
	assert.equal(root.hasAttribute(STRIPES_ATTR), true);
	assert.equal(readRememberedTheme().stripedTables, true);

	await page.user.click(await page.screen.findByRole("button", { name: /^Default/ }));
	await waitFor(() => assert.equal(root.dataset.piTheme, undefined));
	assert.equal(checkbox.getAttribute("aria-checked"), "true");
	assert.equal(root.hasAttribute(STRIPES_ATTR), true);
	assert.equal(readRememberedTheme().stripedTables, true);

	await page.user.click(checkbox);
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "false");
		assert.equal(root.hasAttribute(STRIPES_ATTR), false);
		assert.equal(localStorage.getItem(REMEMBERED_KEY), null);
	});
	assert.deepEqual(stripesWrites(), [
		{ version: 1, value: true },
		{ version: 1, value: false },
	]);
	assert.deepEqual(page.errors, []);
});

it("applies remembered stripes before live preferences arrive and removes the attribute on teardown", async (test) => {
	const page = await openGallery(test, {
		storage: { [REMEMBERED_KEY]: JSON.stringify({ palette: "default", stripedTables: true }) },
	});
	const root = document.documentElement;
	runInNewContext(THEME_HEAD_SCRIPT, { document, localStorage });
	assert.equal(root.hasAttribute(STRIPES_ATTR), true, "applies stripes before React mounts");

	page.frames.gate(StripedTablesPreference.name);
	page.render(<Root />);
	await waitFor(() => assert.ok(page.frames.held().length > 0));
	assert.equal(root.hasAttribute(STRIPES_ATTR), true, "keeps stripes while the preference hold is pending");

	page.frames.release();
	const checkbox = await page.screen.findByRole("checkbox", { name: "Striped tables" });
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "false");
		assert.equal(root.hasAttribute(STRIPES_ATTR), false, "live default overrides stale browser storage");
		assert.equal(localStorage.getItem(REMEMBERED_KEY), null);
	});

	page.behavior.setPreference(StripedTablesPreference, true);
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "true");
		assert.equal(root.hasAttribute(STRIPES_ATTR), true);
	});
	assert.deepEqual(page.errors, []);
	// openGallery registered the page close first. Check the former root after its hold has unmounted.
	test.after(() => assert.equal(root.hasAttribute(STRIPES_ATTR), false));
});
