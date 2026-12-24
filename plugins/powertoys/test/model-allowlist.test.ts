import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { ModelAllowlistPreference } from "../contract.ts";
import {
	addModelsToAllowlist,
	filterProviderRowsForAllowlist,
	groupedModels,
	listedProviders,
	MAX_MODEL_ALLOWLIST_ITEMS,
	MAX_MODEL_LABEL_LENGTH,
	mergeProviderRows,
	normalizeModelAllowlistConfig,
	partitionAllowlistProviderRows,
	rankedModels,
	removeModelsFromAllowlist,
} from "../model-allowlist.ts";
import {
	anthropic,
	anthropicRow,
	gpt,
	haiku,
	model,
	modelRows,
	offline,
	openai,
	openaiRow,
	sonnet,
} from "./model-fixtures.ts";

const emptyRow = { ...openaiRow, provider: offline, models: [] };
const haikuOnly = { enabled: true, models: [{ provider: anthropic, model: haiku.model }] };

it("declares a versioned preference with a permissive default and validated wire shape", () => {
	const pref = ModelAllowlistPreference;
	assert.equal(pref.name, "rcarmo.powertoys.model-allowlist");
	assert.equal(pref.version, 1);
	assert.deepEqual(pref.default, { enabled: true, models: [] });
	assert.equal(checkValue(pref.schema, pref.default), undefined);
	assert.equal(checkValue(pref.schema, haikuOnly), undefined);
	assert.ok(checkValue(pref.schema, { ...haikuOnly, enabled: 1 }) !== undefined);
	assert.ok(checkValue(pref.schema, { enabled: true, models: [{}] }) !== undefined);
	assert.ok(
		checkValue(pref.schema, {
			enabled: true,
			models: Array(MAX_MODEL_ALLOWLIST_ITEMS + 1).fill(haikuOnly.models[0]),
		}) !== undefined,
	);
	assert.ok(
		checkValue(pref.schema, {
			enabled: true,
			models: [{ ...haikuOnly.models[0], modelName: "x".repeat(MAX_MODEL_LABEL_LENGTH + 1) }],
		}) !== undefined,
	);
	assert.deepEqual(readPreferenceValue(pref, { version: 1, value: haikuOnly }), haikuOnly);
	assert.deepEqual(readPreferenceValue(pref, { version: 2, value: haikuOnly }), pref.default);
	assert.deepEqual(readPreferenceValue(pref, { version: 1, value: null }), pref.default);
});

it("normalizes malformed input, trims labels and IDs, and deduplicates by provider and model", () => {
	for (const malformed of [undefined, null, 2, "bad", {}, [], { enabled: 0, models: {} }]) {
		assert.deepEqual(normalizeModelAllowlistConfig(malformed), { enabled: true, models: [] });
	}
	assert.deepEqual(normalizeModelAllowlistConfig({ enabled: false, models: null }), { enabled: false, models: [] });
	assert.deepEqual(
		normalizeModelAllowlistConfig({
			enabled: false,
			models: [
				null,
				"bad",
				[],
				{ provider: 10, model: "id" },
				{ provider: " ", model: "id" },
				{ provider: anthropic, model: " " },
				{ provider: anthropic, model: false },
				{
					provider: ` ${anthropic} `,
					model: ` ${haiku.model}\t`,
					modelName: ` ${haiku.name} `,
					providerLabel: "  Team A  ",
				},
				{ provider: anthropic, model: haiku.model, modelName: "duplicate" },
				{ provider: openai, model: haiku.model, modelName: 23, providerLabel: " " },
				{ provider: "a\nb", model: "c" },
				{ provider: "a", model: "b\nc" },
			],
		}),
		{
			enabled: false,
			models: [
				{ provider: anthropic, model: haiku.model, modelName: haiku.name, providerLabel: "Team A" },
				{ provider: openai, model: haiku.model },
				{ provider: "a\nb", model: "c" },
				{ provider: "a", model: "b\nc" },
			],
		},
	);
});

it("bounds the number of unique entries and the length of saved labels", () => {
	const label = "x".repeat(MAX_MODEL_LABEL_LENGTH);
	const entries = Array.from({ length: MAX_MODEL_ALLOWLIST_ITEMS + 5 }, (_, i) => ({
		provider: anthropic,
		model: `model-${i}`,
		modelName: ` ${label}more\n`,
		providerLabel: `${label}more`,
	}));
	const result = normalizeModelAllowlistConfig({ models: [entries[0], {}, ...entries] });
	assert.equal(result.models.length, MAX_MODEL_ALLOWLIST_ITEMS);
	assert.equal(result.models.at(-1)?.model, `model-${MAX_MODEL_ALLOWLIST_ITEMS - 1}`);
	assert.equal(result.models[0]?.modelName, label);
	assert.equal(result.models[0]?.providerLabel, label);
	assert.equal(checkValue(ModelAllowlistPreference.schema, result), undefined);
});

it("passes through loading, unset, empty and disabled allowlists without changing references", () => {
	assert.equal(filterProviderRowsForAllowlist(undefined, haikuOnly), undefined);
	for (const config of [undefined, { enabled: true, models: [] }, { ...haikuOnly, enabled: false }]) {
		assert.strictEqual(filterProviderRowsForAllowlist(modelRows, config), modelRows);
	}
});

it("keeps exact provider/model pairs, prunes empty groups, and optionally retains the live choice", () => {
	const offered = [anthropicRow, { ...openaiRow, models: [haiku, gpt] }, emptyRow];
	const choice = { provider: openai, model: gpt.model, thinking: "high" } as const;
	assert.deepEqual(filterProviderRowsForAllowlist(offered, haikuOnly), [{ ...anthropicRow, models: [haiku] }]);
	assert.deepEqual(filterProviderRowsForAllowlist(offered, haikuOnly, { preserveChoice: choice }), [
		{ ...anthropicRow, models: [haiku] },
		{ ...openaiRow, models: [gpt] },
	]);
	assert.deepEqual(
		filterProviderRowsForAllowlist(offered, { enabled: true, models: [{ ...choice, provider: offline }] }),
		[],
	);
	assert.deepEqual(offered[0]?.models, [sonnet, haiku]);
});

it("partitions live and offline items, retaining saved names only when the catalog has no live name", () => {
	const old = ids.model("old-model");
	const absent = ids.model("missing-model");
	const saved = { provider: offline, model: old, modelName: "Old model", providerLabel: "Offline account" };
	const split = partitionAllowlistProviderRows(modelRows, [
		saved,
		{ ...haikuOnly.models[0]!, modelName: "Stale Haiku" },
		saved,
		{ provider: anthropic, model: absent, providerLabel: "Stale Anthropic" },
	]);
	assert.deepEqual(split.availableRows, [{ ...anthropicRow, models: [sonnet] }, openaiRow]);
	assert.equal(split.totalAvailable, 2);
	assert.equal(split.totalAllowed, 3);
	assert.deepEqual(
		split.allowedRows.map(({ name, models }) => [name, models.map((m) => m.name)]),
		[
			[anthropicRow.name, [haiku.name, absent]],
			["Offline account", ["Old model"]],
		],
	);
	assert.strictEqual(split.allowedRows[0]?.models[0], haiku);
	assert.deepEqual(partitionAllowlistProviderRows([], [saved]).availableRows, []);
});

it("merges available sources by provider/model in discovery order without overwriting live metadata", () => {
	assert.deepEqual(mergeProviderRows(undefined, [emptyRow], []), []);
	assert.deepEqual(
		mergeProviderRows(
			[{ ...anthropicRow, name: "", providerName: "", models: [haiku] }],
			undefined,
			[{ ...anthropicRow, models: [{ ...haiku, name: "Other name" }, sonnet] }, openaiRow, emptyRow],
			[{ ...anthropicRow, name: "Late name" }],
		),
		[{ ...anthropicRow, models: [haiku, sonnet] }, openaiRow],
	);
});

it("adds stored display metadata, deduplicates transfers and removes only selected pairs", () => {
	const additions = listedProviders(modelRows).flatMap((group) => group.models);
	const disabled = { enabled: false, models: [] };
	assert.strictEqual(addModelsToAllowlist(disabled, []), disabled);
	const filled = addModelsToAllowlist(disabled, [...additions, additions[0]!]);
	assert.deepEqual(filled, {
		enabled: false,
		models: [
			{ provider: anthropic, model: haiku.model, modelName: haiku.name, providerLabel: anthropicRow.name },
			{ provider: anthropic, model: sonnet.model, modelName: sonnet.name, providerLabel: anthropicRow.name },
			{ provider: openai, model: gpt.model, modelName: gpt.name, providerLabel: openaiRow.name },
		],
	});
	assert.strictEqual(removeModelsFromAllowlist(filled, []), filled);
	assert.deepEqual(removeModelsFromAllowlist(filled, [additions[1]!, { provider: anthropic, info: gpt }]), {
		enabled: false,
		models: [filled.models[0], filled.models[2]],
	});
	assert.deepEqual(removeModelsFromAllowlist(filled, additions), disabled);
});

it("lists sorted model names, reuses unchanged rows, and prioritises current then recent providers", () => {
	const rows = [...modelRows, emptyRow, { ...openaiRow, provider: offline }];
	const groups = listedProviders(rows);
	assert.equal(groups.length, 3);
	assert.deepEqual(
		groups[0]?.models.map(({ info }) => info.model),
		[haiku.model, sonnet.model],
	);
	const listedAgain = listedProviders([{ ...anthropicRow, models: [haiku, { ...sonnet }] }], groups);
	assert.strictEqual(listedAgain[0]?.models[0], groups[0]?.models[0]);
	assert.notStrictEqual(listedAgain[0]?.models[1], groups[0]?.models[1]);
	assert.deepEqual(groupedModels(groups, new Map(), undefined), groups.slice().reverse());
	assert.deepEqual(groupedModels(groups, new Map([[anthropic, 100]]), openai), [groups[1], groups[0], groups[2]]);
});

it("ranks model names, IDs and provider aliases with word folding, prefixes and fuzzy matches", () => {
	const cafe = model("cafe-17", "Café mini");
	const groups = listedProviders([{ ...anthropicRow, models: [...anthropicRow.models, cafe] }, openaiRow]);
	const matches = (query: string) => rankedModels(groups, query)?.map((item) => item.info.model);
	assert.equal(matches(" / "), undefined);
	assert.deepEqual(matches("not-present"), []);
	assert.deepEqual(matches("cafe"), [cafe.model]);
	assert.deepEqual(matches("anthropic / sonnet"), [sonnet.model]);
	assert.deepEqual(matches("work haiku"), [haiku.model]);
	assert.deepEqual(matches("gpt 5-2"), [gpt.model]);
	assert.deepEqual(matches("17cafe"), [cafe.model]);
	assert.deepEqual(matches("snt"), [sonnet.model]);
});
