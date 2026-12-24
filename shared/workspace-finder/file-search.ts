// Workspace file search: pi-env fuzzy index, bounded directory steps and bounded fallback for older environments.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	appendedPath,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	pathBelow,
	withAbortSignal,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { type PlaceReach, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import type { TypeaheadItem } from "./schema.ts";
import { matchFuzzyPath, TYPEAHEAD_LIMIT_DEFAULT } from "./typeahead.ts";

type OpenFileSearchRes = Awaited<ReturnType<NonNullable<ExecutionEnv["openFileSearch"]>>>;
type FileSearchHandle = Extract<OpenFileSearchRes, { readonly ok: true }>["value"];

const MAX_POOLED_SEARCHES = 8;
const IDLE_EVICT_MS = 90_000;
const STALE_REFRESH_MS = 45_000;
const WALK_WAIT_BUDGET_MS = 180;
const INDEX_DEADLINE_MS = 1_200;
const FALLBACK_MAX_ENTRIES = 15_000;
const FALLBACK_DEADLINE_MS = 1_200;
const COMPLETE_MAX_ENTRIES = 3_000;
const COMPLETE_DEADLINE_MS = 900;

const EXCLUDED_DIRS = ["node_modules", ".git"] as const;
const DEFERRED_DIRS = ["dist", "build", "target", ".next", ".cache", "coverage", ".turbo"] as const;

interface PooledSearch {
	readonly env: ExecutionEnv;
	handlePromise: Promise<FileSearchHandle | null>;
	createdAtMs: number;
	lastUsedAtMs: number;
	refreshing: boolean;
}

export class WorkspaceSearchPool {
	readonly #pool = new Map<string, PooledSearch>();
	#sweepTimer: ReturnType<typeof setTimeout> | null = null;

	#scheduleSweep(): void {
		if (this.#sweepTimer !== null || this.#pool.size === 0) return;
		this.#sweepTimer = setTimeout(() => {
			this.#sweepTimer = null;
			const now = Date.now();
			for (const [key, entry] of this.#pool) {
				if (now - entry.lastUsedAtMs >= IDLE_EVICT_MS) {
					this.#pool.delete(key);
					void entry.handlePromise.then((h) => h?.close(BACKGROUND_CONTEXT)).catch(() => {});
				}
			}
			if (this.#pool.size > 0) this.#scheduleSweep();
		}, 30_000);
		this.#sweepTimer.unref?.();
	}

	closeAll(): void {
		if (this.#sweepTimer !== null) {
			clearTimeout(this.#sweepTimer);
			this.#sweepTimer = null;
		}
		for (const entry of this.#pool.values()) {
			void entry.handlePromise.then((h) => h?.close(BACKGROUND_CONTEXT)).catch(() => {});
		}
		this.#pool.clear();
	}

	#openHandle(env: ExecutionEnv, rootFolder: string): Promise<FileSearchHandle | null> {
		if (!env.openFileSearch) return Promise.resolve(null);
		return env
			.openFileSearch(
				rootFolder,
				{
					gitignore: true,
					exclude: EXCLUDED_DIRS,
					defer: DEFERRED_DIRS,
					maxEntries: 500_000,
				},
				withAbortSignal(AbortSignal.timeout(INDEX_DEADLINE_MS), BACKGROUND_CONTEXT),
			)
			.then(
				(res) => (res.ok ? res.value : null),
				() => null,
			);
	}

	#acquire(env: ExecutionEnv, rootFolder: string): PooledSearch {
		const key = `${env.id}\0${rootFolder}`;
		const now = Date.now();
		let entry = this.#pool.get(key);

		if (entry && entry.env === env) {
			entry.lastUsedAtMs = now;
			this.#pool.delete(key);
			this.#pool.set(key, entry);

			// Background-refresh stale index without blocking the current query!
			if (!entry.refreshing && now - entry.createdAtMs >= STALE_REFRESH_MS) {
				entry.refreshing = true;
				const nextPromise = this.#openHandle(env, rootFolder);
				void nextPromise.then(async (nextHandle) => {
					if (!nextHandle) {
						entry!.refreshing = false;
						return;
					}
					// Warm the background walk briefly, then swap atomically.
					await nextHandle
						.query("", { limit: 1 }, withAbortSignal(AbortSignal.timeout(INDEX_DEADLINE_MS), BACKGROUND_CONTEXT))
						.catch(() => {});
					if (this.#pool.get(key) !== entry) {
						await nextHandle.close(BACKGROUND_CONTEXT).catch(() => {});
						return;
					}
					const prevPromise = entry!.handlePromise;
					entry!.handlePromise = Promise.resolve(nextHandle);
					entry!.createdAtMs = Date.now();
					entry!.refreshing = false;
					void prevPromise.then((old) => old?.close(BACKGROUND_CONTEXT)).catch(() => {});
				});
			}
			return entry;
		}

		if (entry) {
			this.#pool.delete(key);
			void entry.handlePromise.then((h) => h?.close(BACKGROUND_CONTEXT)).catch(() => {});
		}

		entry = {
			env,
			handlePromise: this.#openHandle(env, rootFolder),
			createdAtMs: now,
			lastUsedAtMs: now,
			refreshing: false,
		};
		this.#pool.set(key, entry);

		while (this.#pool.size > MAX_POOLED_SEARCHES) {
			const oldestKey = this.#pool.keys().next().value;
			if (!oldestKey) break;
			const evicted = this.#pool.get(oldestKey);
			this.#pool.delete(oldestKey);
			void evicted?.handlePromise.then((h) => h?.close(BACKGROUND_CONTEXT)).catch(() => {});
		}

		this.#scheduleSweep();
		return entry;
	}

	async searchWorkspace(opts: {
		readonly host: MachineHost;
		readonly reach: Exclude<PlaceReach, { readonly kind: "none" }>;
		readonly workspace: WorkspaceId;
		readonly rootFolder: string;
		readonly query: string;
		readonly limit?: number;
		readonly context: Context;
	}): Promise<{ readonly items: TypeaheadItem[]; readonly rootFolder: string; readonly truncated: boolean }> {
		const { host, reach, workspace, rootFolder, query, context } = opts;
		const limit = Math.max(1, Math.min(50, opts.limit ?? TYPEAHEAD_LIMIT_DEFAULT));
		const trimmed = query.trim();
		context.abortSignal?.throwIfAborted();

		// Mode A: Absolute or `~/` path step completion (`/etc/ng...` or `~/proj/...`)
		if (trimmed.startsWith("/") || trimmed === "~" || trimmed.startsWith("~/")) {
			const expanded =
				trimmed === "~"
					? `${host.home}/`
					: trimmed.startsWith("~/")
						? `${host.home.replace(/\/+$/, "")}/${trimmed.slice(2)}`
						: trimmed;
			const res = await completeDirectoryStep({
				host,
				reach,
				workspace,
				expandedInput: expanded,
				limit,
				context,
			});
			return { items: res.items, rootFolder, truncated: res.truncated };
		}

		// Ensure `rootFolder` itself is reachable under RBAC.
		const placedRoot = await reachablePath(host, reach, workspace, rootFolder, context);
		// Relative directory hints must not ask the daemon to walk above its indexed root.
		if (trimmed.split("/").includes("..")) return { items: [], rootFolder: placedRoot, truncated: false };

		// Mode B: Daemon-accelerated fuzzy workspace search (`openFileSearch`)
		if (host.env.openFileSearch) {
			const indexed = withAbortSignal(AbortSignal.timeout(INDEX_DEADLINE_MS), context);
			try {
				const handle = await awaitWithContext(this.#acquire(host.env, placedRoot).handlePromise, indexed);
				if (handle) {
					const waitUntil = Date.now() + WALK_WAIT_BUDGET_MS;
					const queryIndex = () => awaitWithContext(handle.query(trimmed, { limit: limit * 2 }, indexed), indexed);
					let res = await queryIndex();
					while (res.ok && !res.value.complete && res.value.matches.length < limit && Date.now() < waitUntil) {
						await awaitWithContext(new Promise((r) => setTimeout(r, 25)), indexed);
						res = await queryIndex();
					}
					if (res.ok) {
						// Prefer files for an empty query; otherwise keep the daemon's fzf rank.
						const ordered = trimmed
							? res.value.matches
							: [...res.value.matches].sort((a, b) => Number(a.dir) - Number(b.dir));
						const candidates = ordered.flatMap((m): TypeaheadItem[] => {
							const path = childPath(placedRoot, m.path);
							return path
								? [
										{
											path,
											displayPath: m.dir ? `${m.path}/` : m.path,
											kind: m.dir ? "directory" : "file",
											...(m.marks?.length ? { marks: m.marks } : {}),
										},
									]
								: [];
						});
						return {
							items: await confinedItems(host, reach, candidates, limit, indexed),
							rootFolder: placedRoot,
							truncated: res.value.truncated || !res.value.complete,
						};
					}
				}
			} catch {
				context.abortSignal?.throwIfAborted();
			}
		}

		// Mode C: Bounded fallback (`listFiles` or shallow BFS `openDirReader`)
		const fallback = await fallbackFuzzyWalk(host, reach, placedRoot, trimmed, limit, context);
		return {
			items: fallback.items,
			rootFolder: placedRoot,
			truncated: fallback.truncated,
		};
	}
}

async function completeDirectoryStep(opts: {
	readonly host: MachineHost;
	readonly reach: Exclude<PlaceReach, { readonly kind: "none" }>;
	readonly workspace: WorkspaceId;
	readonly expandedInput: string;
	readonly limit: number;
	readonly context: Context;
}): Promise<{ readonly items: TypeaheadItem[]; readonly truncated: boolean }> {
	const { host, reach, workspace, expandedInput, limit, context } = opts;
	const lastSlash = expandedInput.lastIndexOf("/");
	const rawDir = lastSlash <= 0 ? "/" : expandedInput.slice(0, lastSlash);
	const prefix = expandedInput.slice(lastSlash + 1);

	let placedDir: string;
	try {
		placedDir = await reachablePath(host, reach, workspace, rawDir, context);
	} catch {
		return { items: [], truncated: false };
	}

	const { context: bound, cancel } = withCancel(context);
	const timer = setTimeout(() => cancel(new Error("complete timeout")), COMPLETE_DEADLINE_MS);
	timer.unref?.();

	try {
		const readerRes = await awaitWithContext(host.env.openDirReader(placedDir, bound), bound);
		if (!readerRes.ok) return { items: [], truncated: false };
		const reader = readerRes.value;

		const scored: Array<{ candidate: TypeaheadItem; score: number; hidden: boolean }> = [];
		let totalRead = 0;
		let truncated = false;
		const showHidden = prefix.startsWith(".");

		try {
			while (totalRead < COMPLETE_MAX_ENTRIES) {
				const page = await awaitWithContext(reader.next(512, bound), bound);
				if (!page.ok) {
					truncated = true;
					break;
				}
				for (const entry of page.value.entries) {
					if (totalRead >= COMPLETE_MAX_ENTRIES) break;
					totalRead += 1;
					if (reach.kind === "read" && entry.kind !== "file" && entry.kind !== "directory") continue;
					const hidden = entry.name.startsWith(".");
					if (hidden && !showHidden && prefix.length > 0) continue;
					const m = matchFuzzyPath(prefix, entry.name);
					if (!m) continue;
					const kind = entry.kind === "directory" ? "directory" : "file";
					const fullPath = childPath(placedDir, entry.name);
					if (!fullPath) continue;
					const displayPath = kind === "directory" ? `${fullPath}/` : fullPath;
					const dirPrefixLen = fullPath.length - entry.name.length;
					scored.push({
						candidate: {
							path: fullPath,
							displayPath,
							kind,
							...(m.marks.length > 0 ? { marks: m.marks.map((idx) => idx + dirPrefixLen) } : {}),
						},
						score: m.score + (kind === "file" ? 2 : 0),
						hidden,
					});
				}
				if (page.value.done) break;
			}
			if (totalRead >= COMPLETE_MAX_ENTRIES) truncated = true;
		} finally {
			await reader.close(BACKGROUND_CONTEXT).catch(() => {});
		}

		scored.sort(
			(a, b) =>
				Number(a.hidden) - Number(b.hidden) ||
				b.score - a.score ||
				a.candidate.displayPath.localeCompare(b.candidate.displayPath),
		);
		return {
			items: await confinedItems(
				host,
				reach,
				scored.map((s) => s.candidate),
				limit,
				bound,
			),
			truncated,
		};
	} catch (err) {
		context.abortSignal?.throwIfAborted();
		void err;
		return { items: [], truncated: true };
	} finally {
		clearTimeout(timer);
		cancel();
	}
}

async function fallbackFuzzyWalk(
	host: MachineHost,
	reach: Exclude<PlaceReach, { readonly kind: "none" }>,
	rootFolder: string,
	query: string,
	limit: number,
	context: Context,
): Promise<{ readonly items: TypeaheadItem[]; readonly truncated: boolean }> {
	const { context: bound, cancel } = withCancel(context);
	const timer = setTimeout(() => cancel(new Error("walk timeout")), FALLBACK_DEADLINE_MS);
	timer.unref?.();

	try {
		const entries: Array<{ relPath: string; kind: "file" | "directory" }> = [];
		let truncated = false;

		if (host.env.listFiles) {
			const listed = await awaitWithContext(
				host.env.listFiles(
					rootFolder,
					{
						exclude: EXCLUDED_DIRS,
						maxEntries: FALLBACK_MAX_ENTRIES,
						timeoutMs: FALLBACK_DEADLINE_MS,
					},
					bound,
				),
				bound,
			).catch(() => null);

			if (listed?.ok) {
				truncated = listed.value.truncated;
				for (const e of listed.value.entries.slice(0, FALLBACK_MAX_ENTRIES)) {
					if (reach.kind === "read" && e.kind !== "file" && e.kind !== "directory") continue;
					entries.push({
						relPath: e.path,
						kind: e.kind === "directory" ? "directory" : "file",
					});
				}
			}
		}

		// Shallow BFS fallback if `listFiles` was unavailable
		if (entries.length === 0) {
			const queue: string[] = [""];
			while (queue.length > 0 && entries.length < 2_500 && !bound.abortSignal?.aborted) {
				const relDir = queue.shift()!;
				const absDir = relDir ? childPath(rootFolder, relDir) : rootFolder;
				if (!absDir || (relDir && !(await isCanonical(host, absDir, bound)))) continue;
				const dirRes = await awaitWithContext(host.env.listDir(absDir, bound), bound).catch(() => null);
				if (!dirRes?.ok) continue;
				for (const item of dirRes.value) {
					if (item.name === ".git" || item.name === "node_modules") continue;
					if (reach.kind === "read" && item.kind !== "file" && item.kind !== "directory") continue;
					const relPath = relDir ? `${relDir}/${item.name}` : item.name;
					const kind = item.kind === "directory" ? "directory" : "file";
					entries.push({ relPath, kind });
					if (kind === "directory" && queue.length < 120) {
						queue.push(relPath);
					}
					if (entries.length >= 2_500) {
						truncated = true;
						break;
					}
				}
			}
		}

		const showHidden = query.startsWith(".") || query.includes("/.");
		const scored: Array<{ candidate: TypeaheadItem; score: number; hidden: boolean }> = [];
		for (const entry of entries) {
			const hidden = entry.relPath.startsWith(".") || entry.relPath.includes("/.");
			if (hidden && !showHidden && query.length === 0) continue;
			const m = matchFuzzyPath(query, entry.relPath);
			if (!m) continue;
			const fullPath = childPath(rootFolder, entry.relPath);
			if (!fullPath) continue;
			scored.push({
				candidate: {
					path: fullPath,
					displayPath: entry.kind === "directory" ? `${entry.relPath}/` : entry.relPath,
					kind: entry.kind,
					...(m.marks.length > 0 ? { marks: m.marks } : {}),
				},
				score: m.score + (entry.kind === "file" ? 5 : 0),
				hidden,
			});
		}

		scored.sort(
			(a, b) =>
				Number(a.hidden) - Number(b.hidden) ||
				b.score - a.score ||
				a.candidate.displayPath.localeCompare(b.candidate.displayPath),
		);

		return {
			items: await confinedItems(
				host,
				reach,
				scored.map((s) => s.candidate),
				limit,
				bound,
			),
			truncated,
		};
	} catch {
		context.abortSignal?.throwIfAborted();
		return { items: [], truncated: true };
	} finally {
		clearTimeout(timer);
		cancel();
	}
}

// Search/listing paths are relative to the already-authorised root, never its parent.
function childPath(root: string, relative: string): string | undefined {
	if (relative.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\0")))
		return undefined;
	const path = appendedPath(root, relative);
	return path && path !== root && pathBelow(root, path) !== undefined ? path : undefined;
}

async function isCanonical(host: MachineHost, path: string, context: Context): Promise<boolean> {
	const placed = await awaitWithContext(host.env.canonicalPath(path, context), context);
	return placed.ok && placed.value === path;
}

// pi-env never follows symlinks in an index or recursive listing. For Read, also hide
// links (including stale index paths replaced by a symlink) before returning any names.
async function confinedItems(
	host: MachineHost,
	reach: Exclude<PlaceReach, { readonly kind: "none" }>,
	candidates: readonly TypeaheadItem[],
	limit: number,
	context: Context,
): Promise<TypeaheadItem[]> {
	if (reach.kind === "use") return candidates.slice(0, limit);
	const checked = await Promise.all(
		candidates
			.slice(0, limit * 2)
			.map(async (item) => ((await isCanonical(host, item.path, context)) ? item : undefined)),
	);
	return checked.filter((item) => item !== undefined).slice(0, limit);
}
