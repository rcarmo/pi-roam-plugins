import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { Composer } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { COMPOSER_HEIGHT_STORAGE_KEY, ComposerResizePreference, PowertoysSettingsKind } from "../contract.ts";
import powertoysWeb from "../web.tsx";

const pi = ids.workspace("pi");
const settingsThing = ids.thing("pt-settings", PowertoysSettingsKind);

function RootWithSettingsAndComposer() {
	const Page = useRegistry(PageRoot);
	return (
		<>
			{Page === undefined ? null : <Page />}
			<PageView current page={usePageView()} />
			<Composer draft="test-draft" send={async () => {}} where={{ workspace: pi }} />
		</>
	);
}

let page: PageStandIns;

beforeEach(async () => {
	localStorage.removeItem(COMPOSER_HEIGHT_STORAGE_KEY);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: settingsThing, kind: PowertoysSettingsKind.name, name: "PowerToys", ticks: ["view"] }],
			},
			serve: [standIn(PowertoysSettingsKind, () => ({}))],
			preferences: [[ComposerResizePreference, true]],
			builtIns: ["things", "chrome", "commands", "preferences", "transcript", "mentions"],
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			address: `/w/${pi}/t/${settingsThing}`,
		},
		context,
	);
	page.render(<RootWithSettingsAndComposer />);
});

afterEach(async () => {
	localStorage.removeItem(COMPOSER_HEIGHT_STORAGE_KEY);
	await page.close(context);
});

it("renders the PowerToys plugin settings checkbox, resizes compose boxes via the thumb dragger, and tears down cleanly when unchecked", async () => {
	await waitFor(() => {
		assert.ok(document.querySelector("[data-powertoys-settings]") !== null, "renders PowerToys plugin settings");
		assert.ok(document.querySelector("[data-powertoys-composer-handle]") !== null, "attaches thumb dragger");
	});
	assert.ok(document.querySelector("[data-powertoys-icon]") !== null, "renders PowertoysIcon");

	const field = document.querySelector<HTMLElement>("[data-composer-field]")!;
	const handle = field.querySelector<HTMLElement>("[data-powertoys-composer-handle]")!;
	assert.equal(handle.getAttribute("role"), "separator");

	// Drag upward by 120px from y=400 to y=280 -> 68 + 120 = 188px
	fireEvent.mouseDown(handle, { button: 0, clientY: 400 });
	fireEvent.mouseMove(document, { clientY: 280 });
	fireEvent.mouseUp(document);

	assert.equal(field.dataset.powertoysResized, "");
	assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "188px");
	assert.equal(localStorage.getItem(COMPOSER_HEIGHT_STORAGE_KEY), "188");

	// Double-click resets back to automatic sizing
	fireEvent.doubleClick(handle);
	assert.equal(field.dataset.powertoysResized, undefined);
	assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "");
	assert.equal(localStorage.getItem(COMPOSER_HEIGHT_STORAGE_KEY), null);

	// Keyboard ArrowUp steps height up, then unchecking the plugin settings checkbox removes handle & styles
	fireEvent.keyDown(handle, { key: "ArrowUp" });
	assert.equal(field.dataset.powertoysResized, "");

	const checkbox = document.querySelector<HTMLElement>(
		'[data-powertoys-composer-resize-checkbox] [role="checkbox"], [data-powertoys-composer-resize-checkbox][role="checkbox"], [role="checkbox"]',
	);
	assert.ok(checkbox !== null, "renders the plugin settings checkbox");
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-powertoys-composer-handle]"), null, "handle removed when unchecked");
		assert.equal(field.dataset.powertoysResized, undefined, "resized flag cleared");
		assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "", "custom property removed");
	});

	assert.deepEqual(page.errors, []);
});
