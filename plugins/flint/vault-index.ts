// In-memory incremental vault index (#353): titles, aliases, tags, headings,
// block ids, outgoing links and property types for every Markdown note under
// a vault root, parsed once and refreshed by mtime/size instead of rescanning
// the vault for every completion, backlink or resolution request. The server
// owns one index per (machine, root, reach scope); this class is pure data
// plus queries so it can be benchmarked and unit-tested without a machine.

import { resolveMarkdownTarget } from "./link-rewrite.ts";
import { noteTitleFromPath } from "./note-model.ts";
import { type FlintIndexEntry, indexNote, type ObsidianPropertyType } from "./obsidian-model.ts";

export interface IndexedNote extends FlintIndexEntry {
	readonly size: number;
	readonly mtimeMs: number;
	/** Retained for full-text search; bounded by the server's byte cap. */
	readonly content: string;
}

export interface BacklinkHit {
	readonly path: string;
	readonly line: number;
	readonly snippet: string;
}

export interface CompletionCandidate {
	readonly label: string;
	readonly insert: string;
	readonly detail: string;
	readonly kind: "note" | "alias" | "heading";
}

const MD_EXT = /\.(?:md|markdown|mdx|mdown|mkd)$/i;

export class VaultIndex {
	readonly root: string;
	private readonly notes = new Map<string, IndexedNote>();
	private lookupCache: {
		byTitle: Map<string, IndexedNote[]>;
		byAlias: Map<string, IndexedNote[]>;
		byRel: Map<string, IndexedNote[]>;
	} | null = null;
	truncated = false;
	builtAtMs = 0;
	/** Notes actually parsed; incremental refreshes only reparse changes. */
	parseCount = 0;

	constructor(root: string) {
		this.root = root.replace(/\/+$/, "") || "/";
	}

	/** Stage refreshes without exposing a partly mutated generation to another reader. */
	fork(): VaultIndex {
		const next = new VaultIndex(this.root);
		for (const [path, note] of this.notes) next.notes.set(path, note);
		next.truncated = this.truncated;
		next.builtAtMs = this.builtAtMs;
		next.parseCount = this.parseCount;
		return next;
	}

	get referencesTruncated() {
		for (const note of this.notes.values()) if (note.referencesTruncated) return true;
		return false;
	}

	get size(): number {
		return this.notes.size;
	}

	get(path: string): IndexedNote | undefined {
		return this.notes.get(path);
	}

	paths(): string[] {
		return [...this.notes.keys()];
	}

	entries(): IndexedNote[] {
		return [...this.notes.values()];
	}

	/** Insert or replace a note; returns false when size+mtime say it is unchanged. */
	upsert(path: string, content: string, size: number, mtimeMs: number): boolean {
		const existing = this.notes.get(path);
		if (existing && existing.size === size && existing.mtimeMs === mtimeMs && existing.content === content) {
			return false;
		}
		this.parseCount++;
		this.notes.set(path, { ...indexNote(path, content), size, mtimeMs, content });
		this.lookupCache = null;
		return true;
	}

	/** True when the indexed copy matches this size+mtime (no re-read needed). */
	isCurrent(path: string, size: number, mtimeMs: number): boolean {
		const existing = this.notes.get(path);
		return existing !== undefined && existing.size === size && existing.mtimeMs === mtimeMs;
	}

	remove(path: string): void {
		this.notes.delete(path);
		this.lookupCache = null;
	}

	private lookup() {
		if (this.lookupCache) return this.lookupCache;
		const byTitle = new Map<string, IndexedNote[]>();
		const byAlias = new Map<string, IndexedNote[]>();
		const byRel = new Map<string, IndexedNote[]>();
		const push = (map: Map<string, IndexedNote[]>, key: string, entry: IndexedNote) => {
			const list = map.get(key);
			if (list) list.push(entry);
			else map.set(key, [entry]);
		};
		for (const entry of this.notes.values()) {
			push(byTitle, entry.title.toLowerCase(), entry);
			for (const alias of entry.aliases) push(byAlias, alias.toLowerCase(), entry);
			push(
				byRel,
				entry.path
					.slice(this.root.length + 1)
					.replace(MD_EXT, "")
					.toLowerCase(),
				entry,
			);
		}
		this.lookupCache = { byTitle, byAlias, byRel };
		return this.lookupCache;
	}

	/** Drop entries whose paths are not in `seen` (deleted or moved away). */
	retainOnly(seen: ReadonlySet<string>): void {
		for (const path of this.notes.keys()) {
			if (!seen.has(path)) this.notes.delete(path);
		}
		this.lookupCache = null;
	}

	/**
	 * Resolve a wikilink note part the Obsidian way: exact vault-relative
	 * path, then shortest matching title, then alias (a real note name wins
	 * over another note's alias). Returns null when nothing matches. When
	 * two candidates tie, use a stable path ordering for navigation only.
	 */
	resolveNote(note: string): string | null {
		const wanted = note.trim().replace(/^\//, "");
		if (!wanted) return null;
		const lookup = this.lookup();
		const rel = lookup.byRel.get(wanted.replace(MD_EXT, "").toLowerCase());
		if (rel?.[0]) return rel[0].path;
		if (wanted.includes("/")) return null;
		const key = wanted.replace(MD_EXT, "").toLowerCase();
		for (const pool of [lookup.byTitle.get(key) ?? [], lookup.byAlias.get(key) ?? []]) {
			if (pool.length === 0) continue;
			const sorted = [...pool].sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
			return sorted[0]!.path;
		}
		return null;
	}

	/** Strict resolution for link rewriting: null on any ambiguity. */
	resolveNoteStrict(note: string): string | null {
		const wanted = note.trim().replace(/^\//, "");
		if (!wanted) return null;
		const lookup = this.lookup();
		const key = wanted.replace(MD_EXT, "").toLowerCase();
		const titles = lookup.byTitle.get(key);
		const pool = wanted.includes("/") ? lookup.byRel.get(key) : (titles ?? lookup.byAlias.get(key));
		return pool?.length === 1 ? pool[0]!.path : null;
	}

	isAliasFor(note: string, path: string): boolean {
		const entry = this.notes.get(path);
		if (!entry) return false;
		const key = note.trim().replace(MD_EXT, "").toLowerCase();
		return entry.title.toLowerCase() !== key && entry.aliases.some((alias) => alias.toLowerCase() === key);
	}

	backlinks(targetPath: string, limit = 200): { hits: BacklinkHit[]; truncated: boolean } {
		const hits: BacklinkHit[] = [];
		let truncated = this.truncated || this.referencesTruncated;
		for (const entry of this.notes.values()) {
			if (entry.path === targetPath) continue;
			for (const link of entry.links) {
				if (this.resolveNote(link.note) !== targetPath) continue;
				if (hits.length >= limit) {
					truncated = true;
					break;
				}
				hits.push({ path: entry.path, line: link.line, snippet: link.snippet });
			}
			for (const link of entry.markdownLinks) {
				if (resolveMarkdownTarget(entry.path, link.note) !== targetPath) continue;
				if (hits.length >= limit) {
					truncated = true;
					break;
				}
				hits.push({ path: entry.path, line: link.line, snippet: link.snippet });
			}
		}
		hits.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
		return { hits, truncated };
	}

	tags(): string[] {
		const tags = new Set<string>();
		for (const entry of this.notes.values()) for (const tag of entry.tags) tags.add(tag);
		return [...tags].sort();
	}

	/** Vault-wide inferred property types (first-seen kind wins, registry overrides later). */
	inferredPropertyTypes(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const entry of this.notes.values()) {
			for (const [key, kind] of Object.entries(entry.propertyTypes)) {
				if (!(key in out)) out[key] = kind;
			}
		}
		return out;
	}

	/** Note, alias and heading candidates for `[[…]]` completion. */
	completions(query: string, limit = 100): CompletionCandidate[] {
		const needle = query.trim().toLowerCase();
		const out: CompletionCandidate[] = [];
		const seen = new Set<string>();
		const push = (candidate: CompletionCandidate) => {
			const key = `${candidate.kind}\0${candidate.insert.toLowerCase()}`;
			if (seen.has(key) || out.length >= limit) return;
			seen.add(key);
			out.push(candidate);
		};
		const scored: Array<{ score: number; candidate: CompletionCandidate }> = [];
		for (const entry of this.notes.values()) {
			const rel = entry.path.slice(this.root.length + 1).replace(MD_EXT, "");
			const title = noteTitleFromPath(entry.path);
			const candidates: CompletionCandidate[] = [
				{ label: title, insert: rel.includes("/") ? rel : title, detail: rel, kind: "note" },
				...entry.aliases.map(
					(alias): CompletionCandidate => ({
						label: alias,
						insert: alias,
						detail: `alias of ${rel}`,
						kind: "alias",
					}),
				),
			];
			for (const candidate of candidates) {
				const hay = candidate.label.toLowerCase();
				if (needle && !hay.includes(needle) && !candidate.insert.toLowerCase().includes(needle)) continue;
				const score = hay === needle ? 0 : hay.startsWith(needle) ? 1 : 2;
				scored.push({ score, candidate });
			}
		}
		scored.sort((a, b) => a.score - b.score || a.candidate.label.localeCompare(b.candidate.label));
		for (const { candidate } of scored) push(candidate);
		return out;
	}

	/** Heading candidates for `[[Note#…]]` once the note part is typed. */
	headingCompletions(note: string, query: string, limit = 100): CompletionCandidate[] {
		const path = this.resolveNote(note);
		if (!path) return [];
		const entry = this.notes.get(path);
		if (!entry) return [];
		const needle = query.trim().toLowerCase();
		return entry.headings
			.filter((heading) => !needle || heading.toLowerCase().includes(needle))
			.slice(0, limit)
			.map((heading) => ({
				label: heading,
				insert: `${note}#${heading}`,
				detail: entry.title,
				kind: "heading" as const,
			}));
	}

	/** Full-text substring search over indexed content (no disk scan). */
	search(query: string, limit = 100): { hits: BacklinkHit[]; truncated: boolean } {
		const needle = query.toLowerCase();
		const hits: BacklinkHit[] = [];
		let truncated = this.truncated;
		outer: for (const entry of this.notes.values()) {
			const lines = entry.content.split("\n");
			for (let i = 0; i < lines.length; i++) {
				if (!lines[i]!.toLowerCase().includes(needle)) continue;
				if (hits.length >= limit) {
					truncated = true;
					break outer;
				}
				hits.push({ path: entry.path, line: i + 1, snippet: lines[i]!.trim().slice(0, 240) });
			}
		}
		return { hits, truncated };
	}
}

export type { ObsidianPropertyType };
