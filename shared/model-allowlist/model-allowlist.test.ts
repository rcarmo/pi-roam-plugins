import { expect, test } from "bun:test";
import type { ModelInfo, ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	filterProviderRowsForAllowlist,
	listedProviders,
	normalizeModelAllowlistConfig,
	partitionAllowlistProviderRows,
	rankedModels,
} from "./model-allowlist.ts";

function model(id: string, name: string): ModelInfo {
	return {
		model: id as ModelInfo["model"],
		name,
		reasoning: false,
		thinkingLevels: ["off"],
		contextWindow: 80_000,
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	};
}

const fast = model("fast-1", "Fast One");
const deep = model("deep-2", "Deep Two");
const legacy = model("legacy-3", "Legacy Three");
const rows: ProviderRows[] = [
	{
		provider: "example" as ProviderRows["provider"],
		name: "Example account",
		providerName: "Example",
		models: [fast, deep],
	},
	{ provider: "other" as ProviderRows["provider"], name: "Other", providerName: "Other", models: [legacy] },
];

test("normalisation trims, deduplicates and drops malformed entries", () => {
	expect(normalizeModelAllowlistConfig(null)).toEqual({ enabled: true, models: [] });
	expect(
		normalizeModelAllowlistConfig({
			enabled: false,
			models: [
				{ provider: " example ", model: " fast-1 ", modelName: " Fast One " },
				{ provider: "example", model: "fast-1", modelName: "duplicate" },
				{ provider: "", model: "deep-2" },
				"bad",
			],
		}),
	).toEqual({
		enabled: false,
		models: [{ provider: rows[0]!.provider, model: fast.model, modelName: "Fast One" }],
	});
});

test("filtering passes an empty or disabled list through and prunes empty providers otherwise", () => {
	// The empty-list passthrough is the shared behaviour; a fail-closed consumer guards it itself.
	expect(filterProviderRowsForAllowlist(rows, { enabled: true, models: [] })).toBe(rows);
	expect(
		filterProviderRowsForAllowlist(rows, {
			enabled: false,
			models: [{ provider: rows[0]!.provider, model: fast.model }],
		}),
	).toBe(rows);
	expect(filterProviderRowsForAllowlist(undefined, undefined)).toBeUndefined();
	expect(
		filterProviderRowsForAllowlist(rows, {
			enabled: true,
			models: [{ provider: rows[0]!.provider, model: deep.model }],
		}),
	).toEqual([{ ...rows[0], models: [deep] }]);
});

test("partitioning keeps allowlisted models that are not currently offered", () => {
	const split = partitionAllowlistProviderRows(rows, [
		{ provider: rows[0]!.provider, model: fast.model },
		{
			provider: "offline" as ProviderRows["provider"],
			model: "gone-1" as ModelInfo["model"],
			modelName: "Gone One",
			providerLabel: "Offline",
		},
	]);
	expect(split.totalAvailable).toBe(2);
	expect(split.totalAllowed).toBe(2);
	expect(split.allowedRows.map((row) => [row.name, row.models.map((info) => info.name)])).toEqual([
		["Example account", ["Fast One"]],
		["Offline", ["Gone One"]],
	]);
});

test("ranked search matches model names across providers and ignores an empty query", () => {
	const groups = listedProviders(rows);
	expect(rankedModels(groups, "")).toBeUndefined();
	expect(rankedModels(groups, "deep")?.map((listed) => listed.info.name)).toEqual(["Deep Two"]);
	expect(rankedModels(groups, "example fast")?.map((listed) => listed.info.name)).toEqual(["Fast One"]);
});
