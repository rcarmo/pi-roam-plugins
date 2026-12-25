import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute, PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { waitFor } from "@testing-library/dom";
import { type ModelAllowlistConfig, ModelAllowlistPreference } from "../contract.ts";
import powertoysWeb from "../web.tsx";
import { allowlistPageServices } from "./allowlist-page-services.ts";
import { anthropic, anthropicRow, gpt, haiku, modelRows, openai, openaiRow, sonnet } from "./model-fixtures.ts";

const pi = ids.workspace("pi");
const settingsRoute = "/?modal=pi.chrome.me/powertoys";
const popupSelector = "[data-providers-models]";
const triggerSelector = "[data-providers-model-trigger]";
const checkboxAttr = "data-powertoys-model-allowlist-checkbox";
const haikuItem = { provider: anthropic, model: haiku.model, modelName: haiku.name, providerLabel: anthropicRow.name };
const gptItem = { provider: openai, model: gpt.model, modelName: gpt.name, providerLabel: openaiRow.name };

function Root({ picker }: { readonly picker?: React.ReactNode }) {
	const Page = useRegistry(PageRoot);
	return (
		<>
			{picker}
			<button data-open-powertoys="" onClick={() => openModalRoute(MeModalRoute, ["powertoys"])} type="button">
				Open PowerToys preferences
			</button>
			{Page === undefined ? null : <Page />}
		</>
	);
}

let page: PageStandIns | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

async function mount(options?: {
	readonly settings?: boolean;
	readonly pref?: ModelAllowlistConfig;
	readonly workspaceModels?: readonly ProviderRows[];
	readonly value?: ModelChoice;
	readonly onChange?: (choice: ModelChoice) => void;
}) {
	page = await pageStandIns(
		{
			address: options?.settings ? settingsRoute : "/",
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [[ModelAllowlistPreference, options?.pref ?? ModelAllowlistPreference.default]],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
			],
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			serve: [allowlistPageServices(modelRows)],
		},
		context,
	);
	page.render(
		<Root
			picker={
				options?.workspaceModels === undefined ? null : (
					<ModelPicker
						models={options.workspaceModels}
						onChange={options.onChange ?? (() => {})}
						value={options.value ?? null}
					/>
				)
			}
		/>,
	);
	return page;
}

function required<T extends Element = HTMLElement>(selector: string, scope: ParentNode = document): T {
	const element = scope.querySelector<T>(selector);
	assert.ok(element !== null, `missing ${selector}`);
	return element;
}

const pane = (side: "available" | "allowed") => required(`[data-powertoys-allowlist-pane="${side}"]`);
const modelItem = (scope: ParentNode, model: string) => required(`[data-providers-model="${model}"]`, scope);
const groupIds = (scope: ParentNode) =>
	Array.from(scope.querySelectorAll("[data-providers-group]"), (el) => el.getAttribute("data-providers-group")).sort();
const modelIds = (scope: ParentNode) =>
	Array.from(scope.querySelectorAll("[data-providers-model]"), (el) => el.getAttribute("data-providers-model")).sort();

function expectLastWrite(activePage: PageStandIns, value: ModelAllowlistConfig) {
	const writes = activePage.log.calls.filter((call) => call.contract === MyPreferences.name && call.method === "set");
	assert.deepEqual(writes.at(-1), {
		contract: MyPreferences.name,
		method: "set",
		params: { key: ModelAllowlistPreference.name },
		args: { version: ModelAllowlistPreference.version, value },
	});
}

async function openPicker(activePage: PageStandIns) {
	await activePage.user.click(await waitFor(() => required(triggerSelector)));
	return waitFor(() => required(popupSelector));
}

it("searches the catalog in two panes, checks items without clearing the query, and persists both transfer directions", async () => {
	const activePage = await mount({ settings: true, pref: { enabled: true, models: [gptItem] } });
	await waitFor(() => assert.deepEqual(groupIds(pane("available")), [anthropic]));
	const available = pane("available");
	const allowed = pane("allowed");
	assert.deepEqual(groupIds(allowed), [openai]);
	assert.match(available.textContent ?? "", /Anthropic work/);
	assert.match(allowed.textContent ?? "", /OpenAI/);
	const availableSearch = required<HTMLInputElement>("[data-powertoys-model-search]", available);
	const allowedSearch = required<HTMLInputElement>("[data-powertoys-model-search]", allowed);

	await activePage.user.type(availableSearch, "haiku");
	assert.deepEqual(modelIds(available), [haiku.model]);
	assert.equal(allowedSearch.value, "");
	const item = modelItem(available, haiku.model);
	await activePage.user.click(item);
	assert.equal(item.getAttribute("aria-selected"), "true");
	assert.ok(item.querySelector("[data-providers-check]") !== null);
	assert.equal(availableSearch.value, "haiku");
	await activePage.user.click(required("[data-powertoys-allowlist-add]"));
	await waitFor(() => assert.deepEqual(modelIds(allowed), [haiku.model, gpt.model]));
	assert.deepEqual(groupIds(allowed), [anthropic, openai]);
	assert.deepEqual(modelIds(available), []);
	assert.equal(availableSearch.value, "haiku");
	expectLastWrite(activePage, { enabled: true, models: [gptItem, haikuItem] });

	await activePage.user.type(allowedSearch, "gpt");
	assert.deepEqual(modelIds(allowed), [gpt.model]);
	await activePage.user.dblClick(modelItem(allowed, gpt.model));
	await waitFor(() => assert.deepEqual(modelIds(allowed), []));
	expectLastWrite(activePage, { enabled: true, models: [haikuItem] });
	assert.equal(allowedSearch.value, "gpt");
	await activePage.user.clear(availableSearch);
	assert.deepEqual(groupIds(available), [anthropic, openai]);
	await activePage.user.dblClick(modelItem(available, gpt.model));
	await waitFor(() => assert.deepEqual(groupIds(available), [anthropic]));
	expectLastWrite(activePage, { enabled: true, models: [haikuItem, gptItem] });
	assert.deepEqual(activePage.errors, []);
});

it("keeps one transfer action per direction and moves all matching models via Select visible", async () => {
	const activePage = await mount({ settings: true, pref: { enabled: true, models: [gptItem] } });
	const controls = await waitFor(() => required("[data-powertoys-allowlist-controls]"));
	assert.deepEqual(
		[...controls.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
		["Add selected models to allowlist", "Remove selected models from allowlist"],
	);
	const add = required<HTMLButtonElement>("[data-powertoys-allowlist-add]", controls);
	const remove = required<HTMLButtonElement>("[data-powertoys-allowlist-remove]", controls);
	assert.ok(add.disabled && remove.disabled);
	await waitFor(() => assert.deepEqual(groupIds(pane("available")), [anthropic]));
	const available = pane("available");
	await activePage.user.type(required("[data-powertoys-model-search]", available), "haiku");
	const select = required('[data-powertoys-allowlist-select-toggle="available"]', available);
	select.focus();
	await activePage.user.keyboard("{Enter}");
	assert.ok(!add.disabled && remove.disabled);
	add.focus();
	await activePage.user.keyboard("{Enter}");
	await waitFor(() => assert.deepEqual(modelIds(pane("allowed")), [haiku.model, gpt.model]));
	expectLastWrite(activePage, { enabled: true, models: [gptItem, haikuItem] });
	const allowed = pane("allowed");
	await activePage.user.click(required('[data-powertoys-allowlist-select-toggle="allowed"]', allowed));
	await activePage.user.click(remove);
	await waitFor(() => assert.deepEqual(modelIds(allowed), []));
	expectLastWrite(activePage, { enabled: true, models: [] });
});

it("filters the shared ModelPicker and preserves the existing non-allowlisted choice while preferences change", async () => {
	const changes: ModelChoice[] = [];
	const activePage = await mount({
		pref: { enabled: true, models: [haikuItem] },
		workspaceModels: modelRows,
		value: { provider: openai, model: gpt.model, thinking: "high" },
		onChange: (choice) => changes.push(choice),
	});
	const assertChoicePreserved = () => {
		assert.match(required(triggerSelector).textContent ?? "", /GPT-5\.2/);
		assert.equal(required("[data-providers-thinking]").textContent, "high");
		assert.ok(document.querySelector("[data-providers-gone]") === null);
		assert.deepEqual(changes, []);
	};
	let popup = await openPicker(activePage);
	await waitFor(() => assert.deepEqual(modelIds(popup), [haiku.model]));
	assert.deepEqual(groupIds(popup), [anthropic]);
	assertChoicePreserved();
	await activePage.user.keyboard("{Escape}");
	await activePage.user.click(required("[data-open-powertoys]"));

	const checkbox = await waitFor(() =>
		required(`[${checkboxAttr}][role="checkbox"], [${checkboxAttr}] [role="checkbox"]`),
	);
	assert.equal(checkbox.getAttribute("aria-checked"), "true");
	await activePage.user.click(checkbox);
	await waitFor(() => assert.equal(checkbox.getAttribute("aria-checked"), "false"));
	expectLastWrite(activePage, { enabled: false, models: [haikuItem] });
	await activePage.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.querySelector("[data-powertoys-model-allowlist]") === null));
	popup = await openPicker(activePage);
	assert.deepEqual(modelIds(popup), [haiku.model, sonnet.model, gpt.model]);
	assert.deepEqual(groupIds(popup), [anthropic, openai]);
	assertChoicePreserved();
	await activePage.user.keyboard("{Escape}");
	await activePage.user.click(required("[data-open-powertoys]"));

	const remountedCheckbox = await waitFor(() =>
		required(`[${checkboxAttr}][role="checkbox"], [${checkboxAttr}] [role="checkbox"]`),
	);
	await activePage.user.click(remountedCheckbox);
	await waitFor(() => assert.equal(remountedCheckbox.getAttribute("aria-checked"), "true"));
	const allowedSearch = required("[data-powertoys-model-search]", pane("allowed"));
	await activePage.user.type(allowedSearch, "not present");
	assert.deepEqual(modelIds(pane("allowed")), []);
	assert.ok(required<HTMLButtonElement>("[data-powertoys-allowlist-remove]").disabled);
	await activePage.user.clear(allowedSearch);
	await activePage.user.click(required('[data-powertoys-allowlist-select-toggle="allowed"]'));
	await activePage.user.click(required("[data-powertoys-allowlist-remove]"));
	await waitFor(() => expectLastWrite(activePage, { enabled: true, models: [] }));
	await waitFor(() => assert.ok(pane("allowed").querySelector('[data-powertoys-allowlist-empty="allowed"]') !== null));
	await activePage.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.querySelector("[data-powertoys-model-allowlist]") === null));
	popup = await openPicker(activePage);
	assert.deepEqual(modelIds(popup), [haiku.model, sonnet.model, gpt.model]);
	assertChoicePreserved();
	assert.deepEqual(activePage.errors, []);
});

it("offers a one-opening workspace fallback without changing the saved allowlist", async () => {
	const activePage = await mount({ pref: { enabled: true, models: [haikuItem] }, workspaceModels: [openaiRow] });
	const popup = await openPicker(activePage);
	await waitFor(() => required("[data-powertoys-allowlist-empty-workspace]", popup));
	assert.deepEqual(modelIds(popup), []);
	await activePage.user.click(required("[data-powertoys-show-workspace-models]", popup));
	await waitFor(() => assert.deepEqual(modelIds(popup), [gpt.model]));
	assert.deepEqual(groupIds(popup), [openai]);
	assert.ok(popup.querySelector("[data-powertoys-allowlist-empty-workspace]") === null);
	assert.ok(!activePage.log.calls.some((call) => call.contract === MyPreferences.name && call.method === "set"));
	await activePage.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.querySelector(popupSelector) === null));
	const reopened = await openPicker(activePage);
	assert.ok(reopened.querySelector("[data-powertoys-allowlist-empty-workspace]") !== null);
	assert.deepEqual(activePage.errors, []);
});
