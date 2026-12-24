// Pure fuzzy path scoring, UTF-16 highlight segmentation, optimistic in-memory narrowing,
// and bounded LRU query caching for `rcarmo.editor` workspace file typeahead.

export const TYPEAHEAD_DEBOUNCE_MS = 140;
export const TYPEAHEAD_CACHE_TTL_MS = 15_000;
export const TYPEAHEAD_CACHE_MAX = 64;
export const TYPEAHEAD_LIMIT_DEFAULT = 20;

export interface TypeaheadCandidate {
	readonly path: string;
	readonly displayPath: string;
	readonly kind: "file" | "directory";
	readonly marks?: readonly number[] | undefined;
}

export interface FuzzyMatchResult {
	readonly score: number;
	readonly marks: number[];
}

function isBoundaryChar(ch: string | undefined): boolean {
	return ch === undefined || ch === "/" || ch === "\\" || ch === "-" || ch === "_" || ch === "." || ch === " ";
}

/**
 * Fast O(N) subsequence fuzzy matcher tuned for file paths:
 * strongly rewards filename matches (after last `/`), contiguous runs, word/path boundaries,
 * and camelCase transitions, returning exact UTF-16 `marks` indices for UI highlighting.
 */
export function matchFuzzyPath(rawQuery: string, candidatePath: string): FuzzyMatchResult | null {
	const query = rawQuery.trim();
	if (query.length === 0) {
		return { score: 1, marks: [] };
	}

	const qLower = query.toLowerCase();
	const pLower = candidatePath.toLowerCase();
	const qLen = qLower.length;
	const pLen = pLower.length;
	if (qLen > pLen) return null;

	const lastSlash = candidatePath.lastIndexOf("/");
	const fileStart = lastSlash + 1;

	// Fast-path 1: exact case-insensitive substring inside basename!
	const baseIdx = pLower.indexOf(qLower, fileStart);
	if (baseIdx !== -1) {
		const marks = Array.from({ length: qLen }, (_, i) => baseIdx + i);
		const atStartBonus = baseIdx === fileStart ? 80 : isBoundaryChar(candidatePath[baseIdx - 1]) ? 45 : 20;
		const exactLenBonus = candidatePath.length - fileStart === qLen ? 50 : 0;
		const depthPenalty = Math.min(25, candidatePath.length * 0.25);
		return {
			score: 200 + qLen * 12 + atStartBonus + exactLenBonus - depthPenalty,
			marks,
		};
	}

	// Fast-path 2: exact substring anywhere in full path
	const fullIdx = pLower.indexOf(qLower);
	if (fullIdx !== -1) {
		const marks = Array.from({ length: qLen }, (_, i) => fullIdx + i);
		const boundaryBonus = isBoundaryChar(candidatePath[fullIdx - 1]) ? 35 : 10;
		return {
			score: 140 + qLen * 10 + boundaryBonus - Math.min(25, candidatePath.length * 0.25),
			marks,
		};
	}

	// General subsequence scan preferring boundary / filename positions
	const marks: number[] = [];
	let qi = 0;
	let score = 40;
	let prevMatchIdx = -2;

	for (let pi = 0; pi < pLen && qi < qLen; pi += 1) {
		if (pLower[pi] !== qLower[qi]) continue;
		marks.push(pi);
		if (pi === prevMatchIdx + 1) {
			score += 14; // Contiguous run bonus
		}
		if (pi >= fileStart) {
			score += 8; // Basename bonus
		}
		const prevCh = pi > 0 ? candidatePath[pi - 1] : undefined;
		const curCh = candidatePath[pi]!;
		if (isBoundaryChar(prevCh) || (prevCh && prevCh === prevCh.toLowerCase() && curCh !== curCh.toLowerCase())) {
			score += 12; // Word / camelCase boundary bonus
		}
		prevMatchIdx = pi;
		qi += 1;
	}

	if (qi < qLen) return null;
	score -= Math.min(30, (marks.at(-1)! - marks[0]! - qLen) * 0.8 + candidatePath.length * 0.2);
	return { score: Math.max(1, score), marks };
}

/**
 * Optimistically filters & re-ranks already-shown typeahead candidates in 0ms on the client
 * while the debounced server RPC is still counting down!
 */
export function narrowCachedCandidates(
	previous: readonly TypeaheadCandidate[],
	nextQuery: string,
	limit = TYPEAHEAD_LIMIT_DEFAULT,
): TypeaheadCandidate[] {
	const trimmed = nextQuery.trim();
	if (!trimmed) return previous.slice(0, limit);
	// Path-step mode (`/a/b/`): only narrow within the same directory level.
	if (trimmed.startsWith("/") || trimmed.startsWith("~/")) {
		const lastSlash = trimmed.lastIndexOf("/");
		const dirPrefix = trimmed.slice(0, lastSlash + 1);
		const leafPrefix = trimmed.slice(lastSlash + 1);
		const scored: Array<{ item: TypeaheadCandidate; score: number }> = [];
		for (const item of previous) {
			if (!item.displayPath.startsWith(dirPrefix) && !item.path.startsWith(dirPrefix)) continue;
			const leaf = item.displayPath.slice(item.displayPath.lastIndexOf("/") + 1);
			const m = matchFuzzyPath(leafPrefix, leaf);
			if (!m) continue;
			const offset = item.displayPath.length - leaf.length;
			scored.push({
				item: {
					...item,
					marks: m.marks.map((idx) => idx + offset),
				},
				score: m.score,
			});
		}
		scored.sort((a, b) => b.score - a.score);
		return scored.slice(0, limit).map((s) => s.item);
	}

	const scored: Array<{ item: TypeaheadCandidate; score: number }> = [];
	for (const item of previous) {
		const m = matchFuzzyPath(trimmed, item.displayPath);
		if (!m) continue;
		scored.push({
			item: { ...item, marks: m.marks },
			score: m.score + (item.kind === "file" ? 4 : 0),
		});
	}
	scored.sort((a, b) => b.score - a.score || a.item.displayPath.localeCompare(b.item.displayPath));
	return scored.slice(0, limit).map((s) => s.item);
}

export interface HighlightSegment {
	readonly start: number;
	readonly text: string;
	readonly highlighted: boolean;
}

/** Splits `label` into contiguous plain and highlighted segments from ascending UTF-16 `marks`. */
export function splitHighlightedLabel(label: string, marks: readonly number[] | undefined): HighlightSegment[] {
	if (!marks || marks.length === 0 || label.length === 0) {
		return [{ start: 0, text: label, highlighted: false }];
	}
	const markSet = new Set<number>();
	for (const idx of marks) {
		if (idx >= 0 && idx < label.length) markSet.add(idx);
	}
	if (markSet.size === 0) return [{ start: 0, text: label, highlighted: false }];

	const segments: HighlightSegment[] = [];
	let runStart = 0;
	let runHighlighted = markSet.has(0);

	for (let i = 1; i < label.length; i += 1) {
		const h = markSet.has(i);
		if (h !== runHighlighted) {
			segments.push({ start: runStart, text: label.slice(runStart, i), highlighted: runHighlighted });
			runStart = i;
			runHighlighted = h;
		}
	}
	segments.push({ start: runStart, text: label.slice(runStart), highlighted: runHighlighted });
	return segments;
}

interface CacheEntry<V> {
	readonly value: V;
	readonly expiresAtMs: number;
}

/** Bounded O(1) LRU cache with TTL for client typeahead queries. */
export class LruQueryCache<V> {
	readonly #map = new Map<string, CacheEntry<V>>();
	readonly #maxEntries: number;
	readonly #ttlMs: number;

	constructor(maxEntries = TYPEAHEAD_CACHE_MAX, ttlMs = TYPEAHEAD_CACHE_TTL_MS) {
		this.#maxEntries = maxEntries;
		this.#ttlMs = ttlMs;
	}

	get(key: string, nowMs = Date.now()): V | undefined {
		const entry = this.#map.get(key);
		if (!entry) return undefined;
		if (nowMs >= entry.expiresAtMs) {
			this.#map.delete(key);
			return undefined;
		}
		// Refresh LRU recency
		this.#map.delete(key);
		this.#map.set(key, entry);
		return entry.value;
	}

	set(key: string, value: V, nowMs = Date.now()): void {
		if (this.#map.has(key)) this.#map.delete(key);
		this.#map.set(key, { value, expiresAtMs: nowMs + this.#ttlMs });
		while (this.#map.size > this.#maxEntries) {
			const oldest = this.#map.keys().next().value;
			if (oldest === undefined) break;
			this.#map.delete(oldest);
		}
	}

	clear(): void {
		this.#map.clear();
	}
}
