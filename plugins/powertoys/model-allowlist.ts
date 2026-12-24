// Pure model-allowlist normalization, ProviderRows filtering, dual-list partitioning,
// and provider-grouped fuzzy/prefix model ranking matching Pi Roam's standard `ModelPicker`.

import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ModelInfo, ProviderId, ProviderRows } from "@earendil-works/pi-roam/v1/providers";

export const MAX_MODEL_ALLOWLIST_ITEMS = 512;
export const MAX_MODEL_LABEL_LENGTH = 256;

export type ModelAllowlistItem = {
	readonly provider: ProviderId;
	readonly model: ModelId;
	readonly modelName?: string | undefined;
	readonly providerLabel?: string | undefined;
};

export type ModelAllowlistConfig = {
	readonly enabled: boolean;
	readonly models: ModelAllowlistItem[];
};

export const DEFAULT_MODEL_ALLOWLIST_CONFIG: ModelAllowlistConfig = {
	enabled: true,
	models: [],
};

/** Canonical composite key for one `(provider, model)` pair, matching `ListedModel.key`. */
export function modelAllowlistKey(provider: ProviderId, model: ModelId): string {
	return JSON.stringify([provider, model]);
}

function optionalLabel(value: unknown): string | undefined {
	return typeof value === "string" ? value.trim().slice(0, MAX_MODEL_LABEL_LENGTH) || undefined : undefined;
}

/** Normalizes arbitrary preference input into a deduplicated, bounded `ModelAllowlistConfig`. */
export function normalizeModelAllowlistConfig(input: unknown): ModelAllowlistConfig {
	if (input === null || typeof input !== "object") {
		return DEFAULT_MODEL_ALLOWLIST_CONFIG;
	}
	const rec = input as { enabled?: unknown; models?: unknown };
	const enabled = typeof rec.enabled === "boolean" ? rec.enabled : true;
	if (!Array.isArray(rec.models) || rec.models.length === 0) {
		return { enabled, models: [] };
	}

	const seen = new Set<string>();
	const models: ModelAllowlistItem[] = [];
	for (const raw of rec.models) {
		if (raw === null || typeof raw !== "object") continue;
		const entry = raw as Record<string, unknown>;
		const provider = typeof entry.provider === "string" ? (entry.provider.trim() as ProviderId) : ("" as ProviderId);
		const model = typeof entry.model === "string" ? (entry.model.trim() as ModelId) : ("" as ModelId);
		if (!provider || !model) continue;
		const key = modelAllowlistKey(provider, model);
		if (seen.has(key)) continue;
		seen.add(key);

		const modelName = optionalLabel(entry.modelName);
		const providerLabel = optionalLabel(entry.providerLabel);
		models.push({
			provider,
			model,
			...(modelName !== undefined ? { modelName } : {}),
			...(providerLabel !== undefined ? { providerLabel } : {}),
		});
		if (models.length >= MAX_MODEL_ALLOWLIST_ITEMS) break;
	}

	return { enabled, models };
}

/**
 * Merges multiple `ProviderRows[]` sources (e.g. active session, root Pi workspace, and workspace catalog),
 * deduplicating providers and unioning their `ModelInfo` entries in discovery order.
 */
export function mergeProviderRows(...sources: readonly (readonly ProviderRows[] | undefined)[]): ProviderRows[] {
	const byProvider = new Map<
		ProviderId,
		{ name: string; providerName: string; models: ModelInfo[]; seenModels: Set<ModelId> }
	>();
	for (const source of sources) {
		if (!source) continue;
		for (const row of source) {
			let bucket = byProvider.get(row.provider);
			if (!bucket) {
				bucket = {
					name: row.name,
					providerName: row.providerName,
					models: [],
					seenModels: new Set<ModelId>(),
				};
				byProvider.set(row.provider, bucket);
			} else {
				bucket.name ||= row.name;
				bucket.providerName ||= row.providerName;
			}
			for (const info of row.models) {
				if (bucket.seenModels.has(info.model)) continue;
				bucket.seenModels.add(info.model);
				bucket.models.push(info);
			}
		}
	}

	const merged: ProviderRows[] = [];
	for (const [provider, bucket] of byProvider) {
		if (bucket.models.length === 0) continue;
		merged.push({
			provider,
			name: bucket.name || bucket.providerName,
			providerName: bucket.providerName || bucket.name,
			models: bucket.models,
		});
	}
	return merged;
}

export interface FilterAllowlistOptions {
	/**
	 * Optional active `ModelChoice` to retain inside the returned `ProviderRows[]` even when not in `config.models`.
	 * Note: `PowertoysModelPicker` resolves trigger labels and thinking levels against unfiltered `models` directly,
	 * so opening a session never mutates or drops a non-allowlisted active model while keeping the dropdown options
	 * strictly scoped to allowlisted models. Callers that want `ProviderRows[]` itself to retain `preserveChoice`
	 * can pass `{ preserveChoice: value }`.
	 */
	readonly preserveChoice?: ModelChoice | null | undefined;
}

/**
 * Filters `ProviderRows[]` to the user's active model allowlist.
 * - Returns `undefined` while `models === undefined` (loading).
 * - Leaves all offered models visible when `config` is undefined, `enabled === false`, or `models` is empty.
 * - Prunes provider groups whose models are all filtered out.
 */
export function filterProviderRowsForAllowlist(
	models: readonly ProviderRows[] | undefined,
	config: ModelAllowlistConfig | undefined,
	options?: FilterAllowlistOptions,
): readonly ProviderRows[] | undefined {
	if (models === undefined) return undefined;
	if (!config || !config.enabled || config.models.length === 0) return models;

	const allowedKeys = new Set<string>();
	for (const item of config.models) {
		allowedKeys.add(modelAllowlistKey(item.provider, item.model));
	}
	const preserve = options?.preserveChoice ?? null;
	const preserveKey = preserve !== null ? modelAllowlistKey(preserve.provider, preserve.model) : null;

	const filtered: ProviderRows[] = [];
	for (const row of models) {
		if (row.models.length === 0) continue;
		const kept = row.models.filter((info) => {
			const key = modelAllowlistKey(row.provider, info.model);
			return allowedKeys.has(key) || key === preserveKey;
		});
		if (kept.length === 0) continue;
		filtered.push(kept.length === row.models.length ? row : { ...row, models: kept });
	}
	return filtered;
}

export interface PartitionedAllowlistRows {
	readonly availableRows: readonly ProviderRows[];
	readonly allowedRows: readonly ProviderRows[];
	readonly totalAvailable: number;
	readonly totalAllowed: number;
}

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as const;

/**
 * Splits offered `ProviderRows[]` into disjoint `availableRows` (offered models not in `allowlist`)
 * and `allowedRows` (models in `allowlist`, enriched with live `ModelInfo` + provider names when offered,
 * and preserving offline/other-workspace allowlisted entries via their stored metadata).
 */
export function partitionAllowlistProviderRows(
	offered: readonly ProviderRows[],
	allowlist: readonly ModelAllowlistItem[],
): PartitionedAllowlistRows {
	const allowedKeys = new Set<string>();
	for (const item of allowlist) {
		allowedKeys.add(modelAllowlistKey(item.provider, item.model));
	}

	const availableRows: ProviderRows[] = [];
	const offeredByProvider = new Map<ProviderId, ProviderRows>();
	const offeredModelByKey = new Map<string, { row: ProviderRows; info: ModelInfo }>();
	let totalAvailable = 0;

	for (const row of offered) {
		offeredByProvider.set(row.provider, row);
		const availModels: ModelInfo[] = [];
		for (const info of row.models) {
			const key = modelAllowlistKey(row.provider, info.model);
			offeredModelByKey.set(key, { row, info });
			if (!allowedKeys.has(key)) {
				availModels.push(info);
			}
		}
		if (availModels.length > 0) {
			totalAvailable += availModels.length;
			availableRows.push({
				provider: row.provider,
				name: row.name,
				providerName: row.providerName,
				models: availModels,
			});
		}
	}

	// Build `allowedRows` grouped by provider in offered provider order first, then any offline/external providers.
	const allowedByProvider = new Map<
		ProviderId,
		{ name: string; providerName: string; models: ModelInfo[]; seen: Set<ModelId> }
	>();

	// Seed provider order from `offered` so provider group ordering matches the left pane.
	for (const row of offered) {
		allowedByProvider.set(row.provider, {
			name: row.name,
			providerName: row.providerName,
			models: [],
			seen: new Set<ModelId>(),
		});
	}

	let totalAllowed = 0;
	for (const item of allowlist) {
		const key = modelAllowlistKey(item.provider, item.model);
		const live = offeredModelByKey.get(key);
		const fallbackRow = offeredByProvider.get(item.provider);
		const providerLabel = live?.row.name ?? fallbackRow?.name ?? item.providerLabel ?? item.provider;
		const providerName = live?.row.providerName ?? fallbackRow?.providerName ?? providerLabel;

		let group = allowedByProvider.get(item.provider);
		if (!group) {
			group = {
				name: providerLabel,
				providerName,
				models: [],
				seen: new Set<ModelId>(),
			};
			allowedByProvider.set(item.provider, group);
		}
		if (group.seen.has(item.model)) continue;
		group.seen.add(item.model);
		totalAllowed += 1;
		group.models.push(
			live?.info ?? {
				model: item.model,
				name: item.modelName ?? item.model,
				reasoning: false,
				contextWindow: 0,
				cost: ZERO_COST,
			},
		);
	}

	const allowedRows: ProviderRows[] = [];
	for (const [provider, group] of allowedByProvider) {
		if (group.models.length === 0) continue;
		allowedRows.push({
			provider,
			name: group.name,
			providerName: group.providerName,
			models: group.models,
		});
	}

	return {
		availableRows,
		allowedRows,
		totalAvailable,
		totalAllowed,
	};
}

// ---------------------------------------------------------------------------
// Standard Pi Roam ModelPicker grouping, folding, and fuzzy/prefix ranking
// ---------------------------------------------------------------------------

export type ListedModel = {
	readonly key: string;
	readonly provider: ProviderId;
	readonly providerLabel: string;
	readonly info: ModelInfo;
	readonly nameText: string;
	readonly idText: string;
};

export type ModelGroup = {
	readonly provider: ProviderId;
	readonly providerLabel: string;
	readonly accountText: string;
	readonly providerText: string;
	readonly models: readonly ListedModel[];
};

export type OfferedModel = {
	readonly providerLabel: string;
	readonly model: ModelInfo;
};

export type ModelOffer = "offered" | "gone" | "none";

const NO_GROUPS: readonly ModelGroup[] = [];

export function addModelsToAllowlist(
	current: ModelAllowlistConfig,
	additions: readonly Pick<ListedModel, "provider" | "providerLabel" | "info">[],
): ModelAllowlistConfig {
	if (additions.length === 0) return current;
	const nextItems: ModelAllowlistItem[] = [...current.models];
	for (const each of additions) {
		nextItems.push({
			provider: each.provider,
			model: each.info.model,
			modelName: each.info.name,
			providerLabel: each.providerLabel,
		});
	}
	return normalizeModelAllowlistConfig({ enabled: current.enabled, models: nextItems });
}

export function removeModelsFromAllowlist(
	current: ModelAllowlistConfig,
	removals: readonly Pick<ListedModel, "provider" | "info">[],
): ModelAllowlistConfig {
	if (removals.length === 0 || current.models.length === 0) return current;
	const removeKeys = new Set(removals.map((r) => modelAllowlistKey(r.provider, r.info.model)));
	const kept = current.models.filter((item) => !removeKeys.has(modelAllowlistKey(item.provider, item.model)));
	return { enabled: current.enabled, models: kept };
}

export function offeredModel(models: readonly ProviderRows[], choice: ModelChoice): OfferedModel | undefined {
	const row = models.find(({ provider }) => provider === choice.provider);
	const model = row?.models.find((info) => info.model === choice.model);
	return row === undefined || model === undefined ? undefined : { providerLabel: row.name, model };
}

export function modelOffer(models: readonly ProviderRows[], choice: ModelChoice | null): ModelOffer {
	if (choice === null) return models.some((row) => row.models.length !== 0) ? "offered" : "none";
	return offeredModel(models, choice) === undefined ? "gone" : "offered";
}

export function levelsShown(chosen: OfferedModel | undefined): boolean {
	return chosen === undefined || chosen.model.reasoning;
}

export function byModelName(a: ModelInfo, b: ModelInfo): number {
	return a.name.localeCompare(b.name) || a.model.localeCompare(b.model);
}

/** Fold accents and treat separators alike (`"GPT-5.2"` and `"GPT 5-2"` -> `"gpt 5 2"`). */
export function searchWords(text: string): string[] {
	return (
		text
			.normalize("NFKD")
			.replace(/\p{M}/gu, "")
			.toLowerCase()
			.match(/[\p{L}\p{N}]+/gu) ?? []
	);
}

function folded(text: string): string {
	return searchWords(text).join(" ");
}

export function listedProviders(
	rows: readonly ProviderRows[],
	before: readonly ModelGroup[] = NO_GROUPS,
): readonly ModelGroup[] {
	const kept = new Map<string, ListedModel>();
	for (const group of before) {
		for (const listed of group.models) kept.set(listed.key, listed);
	}
	const groups: ModelGroup[] = [];
	for (const row of rows) {
		if (row.models.length === 0) continue;
		const { provider, name: providerLabel } = row;
		const models = row.models
			.slice()
			.sort(byModelName)
			.map((info): ListedModel => {
				const key = modelAllowlistKey(provider, info.model);
				const last = kept.get(key);
				if (last !== undefined && last.providerLabel === providerLabel && last.info === info) return last;
				return {
					key,
					provider,
					providerLabel,
					info,
					nameText: folded(info.name),
					idText: folded(info.model),
				};
			});
		const accountText = folded(providerLabel);
		const providerText = providerLabel === row.providerName ? accountText : folded(row.providerName);
		groups.push({ provider, providerLabel, accountText, providerText, models });
	}
	return groups;
}

export function groupedModels(
	listed: readonly ModelGroup[],
	recent: ReadonlyMap<ProviderId, number>,
	current: ProviderId | undefined,
): readonly ModelGroup[] {
	const used = (group: ModelGroup): number =>
		group.provider === current ? Number.POSITIVE_INFINITY : (recent.get(group.provider) ?? Number.NEGATIVE_INFINITY);
	return listed
		.slice()
		.reverse()
		.sort((a, b) => {
			const [x, y] = [used(a), used(b)];
			return x === y ? 0 : y > x ? 1 : -1;
		});
}

type SearchWord = { readonly text: string; readonly stem?: string };

function searchTerm(text: string): { word: SearchWord; swapped?: SearchWord } {
	const forward = /^([a-z]+)([0-9]+)$/.exec(text);
	const parts = forward ?? /^([0-9]+)([a-z]+)$/.exec(text);
	if (!parts) return { word: { text } };
	const swapped = parts[2]! + parts[1]!;
	return forward
		? { word: { text, stem: parts[1]! }, swapped: { text: swapped } }
		: { word: { text }, swapped: { text: swapped, stem: parts[2]! } };
}

function scoreFrom(word: string, text: string, from: number, score = 0): number {
	let previous = -1;
	let consecutive = 0;
	for (const char of word) {
		const at = text.indexOf(char, from);
		if (at === -1) return Infinity;
		if (at === previous + 1) {
			consecutive++;
			score -= consecutive * 5;
		} else {
			consecutive = 0;
			if (previous >= 0) score += (at - previous - 1) * 2;
		}
		if (at === 0 || text[at - 1] === " ") score -= 10;
		score += at * 0.1;
		from = at + char.length;
		previous = from - 1;
	}
	return score;
}

function scoreOf({ text: word, stem }: SearchWord, text: string): number {
	if (word.length > text.length) return Infinity;
	const literal = text.indexOf(word);
	if (literal === -1) {
		const greedy = scoreFrom(word, text, 0);
		if (stem === undefined || greedy === Infinity) return greedy;
		const start = text.indexOf(stem);
		return start > 0 ? Math.min(greedy, scoreFrom(word, text, start)) : greedy;
	}
	let from = literal;
	if (literal > 0 && text[literal - 1] !== " ") {
		const boundary = text.indexOf(` ${word}`, literal);
		if (boundary !== -1) from = boundary + 1;
	}
	return scoreFrom(word, text, from, text === word ? -100 : -20);
}

/**
 * Ranked search results matching Pi Roam's `ModelPicker` search popup, or `undefined` when `query` is empty
 * (so the caller renders provider-headed `ModelGroup`s).
 */
export function rankedModels(groups: readonly ModelGroup[], query: string): readonly ListedModel[] | undefined {
	const words = query
		.split(/[\s/]+/)
		.map(folded)
		.filter(Boolean);
	if (words.length === 0) return undefined;
	const phrase = words.join(" ");
	const terms = words.map(searchTerm);
	const found: { model: ListedModel; rank: number; score: number }[] = [];
	for (const group of groups) {
		const provider = terms.map(({ word }) => {
			const account = scoreOf(word, group.accountText);
			return group.accountText === group.providerText
				? account
				: Math.min(account, scoreOf(word, group.providerText));
		});
		const named = words.includes(group.accountText) || words.includes(group.providerText);
		for (const model of group.models) {
			let score = 0;
			for (let i = 0; i < terms.length; i++) {
				const { word, swapped } = terms[i]!;
				let best = Math.min(provider[i]!, scoreOf(word, model.nameText), scoreOf(word, model.idText));
				if (best === Infinity && swapped !== undefined) {
					best = 5 + Math.min(scoreOf(swapped, model.nameText), scoreOf(swapped, model.idText));
				}
				score += best;
				if (score === Infinity) break;
			}
			if (score === Infinity) continue;
			const rank = model.nameText.startsWith(phrase) || named ? 0 : 1;
			found.push({ model, rank, score });
		}
	}
	found.sort((a, b) => a.rank - b.rank || a.score - b.score);
	return found.map(({ model }) => model);
}
