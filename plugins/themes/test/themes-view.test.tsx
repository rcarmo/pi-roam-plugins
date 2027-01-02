// catalogue-test: preferences
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { Theme as ChromeTheme } from "@earendil-works/pi-roam/v1/web/chrome";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { fixturePage } from "../../../shared/test/component.ts";
import {
	IgnoreFolderThemesPreference,
	PalettePreference,
	StripedTablesPreference,
	TintPreference,
} from "../contract.ts";
import { THEME_HEAD_SCRIPT } from "../head-script.ts";
import { REMEMBERED_KEY, readRememberedTheme } from "../remembered.ts";
import themesWeb from "../web.tsx";

const pi = ids.workspace("pi");
const STRIPES_ATTR = "data-rcarmo-striped-tables";

function Root() {
	const Page = useRegistry(PageRoot);
	return Page === undefined ? null : <Page />;
}

async function openGallery(test: TestContext) {
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [
				[PalettePreference, "default"],
				[TintPreference, ""],
				[StripedTablesPreference, false],
				[IgnoreFolderThemesPreference, false],
				[ChromeTheme, "system"],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
			],
			builtIns: ["things", "chrome", "commands", "preferences"],
			facets: [{ name: "rcarmo.themes", facet: themesWeb }],
			address: "/?modal=pi.chrome.me/themes",
		},
		context,
	);
	test.after(() => page.close(context));
	return page;
}

it("renders the Themes swatch gallery, switches palettes live, and supports Default accent tinting", async (test) => {
	const page = await openGallery(test);
	page.render(<Root />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-themes-gallery]") !== null, "renders Themes gallery"));
	assert.ok(document.querySelector("[data-themes-icon]") !== null, "renders the Pi Mosaic & Wire ThemesIcon");
	assert.equal(document.querySelectorAll("[data-theme-card]").length, 56, "renders all 56 theme cards");

	assert.ok(document.querySelector("[data-themes-folder-themes]") !== null, "renders folder themes entry point");
	assert.ok(
		document.querySelector('[data-theme-duplicate="dracula"]') !== null,
		"offers an inactive copy to the current folder",
	);
	const draculaCard = document.querySelector<HTMLButtonElement>('[data-theme-pick="dracula"]');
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

it("combines the palette query and mode, retaining mode and focus when clearing the query", async (test) => {
	const page = await openGallery(test);
	page.render(<Root />);
	await page.loaded();
	const { screen, user } = page;
	const search = await screen.findByRole<HTMLInputElement>("searchbox", { name: "Palette name or ID…" });
	const modes = within(screen.getByRole("group", { name: "Palette mode" }));
	const cards = within(document.querySelector<HTMLElement>("[data-themes-grid]")!);
	const visible = () =>
		cards
			.queryAllByRole("button")
			.map((card) => card.getAttribute("data-theme-pick"))
			.filter(Boolean);
	const all = modes.getByRole("button", { name: "All", pressed: true });
	const dark = modes.getByRole("button", { name: "Dark", pressed: false });
	const light = modes.getByRole("button", { name: "Light", pressed: false });
	const auto = modes.getByRole("button", { name: "Auto", pressed: false });
	assert.ok(document.activeElement !== search, "opening the gallery does not autofocus the query");
	assert.equal(visible().length, 56);

	await user.type(search, " SoLaRiZeD ");
	assert.deepEqual(visible(), ["solarized", "solarized-dark", "solarized-light"]);
	const clear = screen.getByRole("button", { name: "Clear palette search" });
	await user.tab();
	assert.ok(document.activeElement === clear);
	await user.tab();
	assert.ok(document.activeElement === all);
	await user.keyboard("{ArrowRight}");
	assert.ok(document.activeElement === dark);
	assert.equal(all.getAttribute("aria-pressed"), "true", "moving focus does not change mode");
	await user.keyboard("[Space]");
	assert.deepEqual(visible(), ["solarized-dark"]);
	assert.equal(search.value, " SoLaRiZeD ");
	await user.keyboard("[Space]");
	assert.equal(dark.getAttribute("aria-pressed"), "true", "the active mode cannot be deselected");
	assert.ok(document.activeElement === dark);
	assert.deepEqual(visible(), ["solarized-dark"]);

	await user.keyboard("{ArrowRight}[Space]");
	assert.ok(document.activeElement === light);
	assert.deepEqual(visible(), ["solarized-light"]);
	await user.click(auto);
	assert.deepEqual(visible(), ["solarized"]);

	await user.clear(search);
	await user.type(search, "solarized-dark");
	assert.deepEqual(visible(), []);
	assert.equal(cards.getByRole("status").textContent, "No matching palettes.");
	await user.click(dark);
	assert.deepEqual(visible(), ["solarized-dark"], "the query matches a palette ID as well as a label");
	assert.ok(!cards.queryByRole("status"));
	await user.click(auto);

	await user.click(screen.getByRole("button", { name: "Clear palette search" }));
	assert.ok(document.activeElement === search);
	assert.equal(search.value, "");
	assert.equal(auto.getAttribute("aria-pressed"), "true");
	assert.ok(visible().includes("solarized"));
	assert.ok(!visible().includes("solarized-dark"));

	await user.type(search, "no-such-palette");
	fireEvent.keyDown(search, { key: "Escape", isComposing: true });
	assert.equal(search.value, "no-such-palette", "composing Escape does not clear the query");
	await user.keyboard("{Escape}");
	assert.ok(document.activeElement === search);
	assert.equal(search.value, "");
	assert.equal(auto.getAttribute("aria-pressed"), "true");
	assert.ok(!cards.queryByRole("status"));
	assert.ok(!screen.queryByRole("button", { name: "Clear palette search" }));
	assert.ok(!page.log.calls.some(({ contract, method }) => contract === MyPreferences.name && method === "set"));
	assert.deepEqual(page.errors, []);
});

it("persists the Striped tables checkbox independently of the palette", async (test) => {
	const page = await openGallery(test);
	page.render(<Root />);
	await page.loaded();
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

	await page.user.click(document.querySelector<HTMLButtonElement>('[data-theme-pick="dracula"]')!);
	await waitFor(() => assert.equal(root.dataset.piTheme, "dracula"));
	assert.equal(checkbox.getAttribute("aria-checked"), "true");
	assert.equal(root.hasAttribute(STRIPES_ATTR), true);
	assert.equal(readRememberedTheme().stripedTables, true);

	await page.user.click(document.querySelector<HTMLButtonElement>('[data-theme-pick="default"]')!);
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
	const page = await openGallery(test);
	localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ palette: "default", stripedTables: true }));
	const root = document.documentElement;
	const head = document.createElement("script");
	head.text = THEME_HEAD_SCRIPT;
	document.head.append(head);
	head.remove();
	assert.equal(root.hasAttribute(STRIPES_ATTR), true, "applies stripes before React mounts");

	page.frames.gate(StripedTablesPreference.name);
	try {
		page.render(<Root />);
		await waitFor(() =>
			assert.ok(
				page.frames
					.held()
					.some(
						(frame) =>
							frame.kind === "hold" &&
							frame.contract === MyPreferences.name &&
							frame.params.includes(StripedTablesPreference.name),
					),
			),
		);
		assert.equal(root.hasAttribute(STRIPES_ATTR), true, "keeps stripes while the preference hold is pending");
	} finally {
		page.frames.release();
	}
	await page.loaded();
	const checkbox = await page.screen.findByRole("checkbox", { name: "Striped tables" });
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "false");
		assert.equal(root.hasAttribute(STRIPES_ATTR), false, "live default overrides stale browser storage");
		assert.equal(localStorage.getItem(REMEMBERED_KEY), null);
	});

	await page.behavior.setPreference(StripedTablesPreference, true);
	await waitFor(() => {
		assert.equal(checkbox.getAttribute("aria-checked"), "true");
		assert.equal(root.hasAttribute(STRIPES_ATTR), true);
	});
	assert.deepEqual(page.errors, []);
	// Close the fixture to unmount its page-level hold before checking the root.
	await page.close(context);
	assert.equal(root.hasAttribute(STRIPES_ATTR), false);
});
