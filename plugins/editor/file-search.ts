// Server-side workspace file typeahead engine for `rcarmo.editor`:
// - Keeps an LRU pool of lingering `pi-env` `FileSearch` handles (`openFileSearch`) so workspace trees
//   are walked once in native daemon code and subsequent fuzzy queries answer in < 1ms in RAM.
// - Supports shell-style `/dir/prefix` and `~/dir/prefix` step completion via bounded `openDirReader`.
// - Falls back cleanly to bounded `listFiles` / `openDirReader` walks on environments without `openFileSearch`.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	appendedPath,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { type PlaceReach, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { matchFuzzyPath, TYPEAHEAD_LIMIT_DEFAULT, type TypeaheadCandidate } from "./typeahead.ts";

type OpenFileSearchRes = Awaited<ReturnType<NonNullable<ExecutionEnv["openFileSearch"]>>>;
type FileSearchHandle = Extract<OpenFileSearchRes, { readonly ok: true }>["value"];

const MAX_POOLED_SEARCHES = 8;
const IDLE_EVICT_MS = 90_000;
const STALE_REFRESH_MS = 45_000;
const WALK_WAIT_BUDGET_MS = 180;
const FALLBACK_MAX_ENTRIES = 15_000;
const FALLBACK_DEADLINE_MS = 1_200;
const COMPLETE_MAX_ENTRIES = 3_000;
const COMPLETE_DEADLINE_MS = 900;

const EXCLUDED_DIRS = ["node_modules", ".git"] as const;
const DEFERRED_DIRS = ["dist", "build", "target", ".next", ".cache", "coverage", ".turbo"] as const;

interface PooledSearch {
	readonly key: string;
	readonly env: ExecutionEnv;
	readonly rootFolder: string;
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
				},
				BACKGROUND_CONTEXT,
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
					await nextHandle.query("", { limit: 1 }, BACKGROUND_CONTEXT).catch(() => {});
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
			key,
			env,
			rootFolder,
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
	}): Promise<{ readonly items: TypeaheadCandidate[]; readonly rootFolder: string; readonly truncated: boolean }> {
		const { host, reach, workspace, rootFolder, query, context } = opts;
		const limit = Math.max(1, Math.min(50, opts.limit ?? TYPEAHEAD_LIMIT_DEFAULT));
		const trimmed = query.trim();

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

		// Mode B: Daemon-accelerated fuzzy workspace search (`openFileSearch`)
		if (host.env.openFileSearch) {
			const pooled = this.#acquire(host.env, placedRoot);
			const handle = await pooled.handlePromise;
			if (handle) {
				const waitUntil = Date.now() + WALK_WAIT_BUDGET_MS;
				let res = await handle.query(trimmed, { limit: limit * 2 }, context);
				while (res.ok && !res.value.complete && res.value.matches.length < limit && Date.now() < waitUntil) {
					await awaitWithContext(new Promise((r) => setTimeout(r, 25)), context);
					res = await handle.query(trimmed, { limit: limit * 2 }, context);
				}
				if (res.ok) {
					const items: TypeaheadCandidate[] = [];
					// Prefer files first when query is empty, else preserve daemon fzf rank!
					const ordered =
						trimmed === ""
							? [...res.value.matches].sort((a, b) => Number(a.dir) - Number(b.dir))
							: res.value.matches;
					for (const m of ordered) {
						if (items.length >= limit) break;
						const fullPath = appendedPath(placedRoot, m.path) ?? `${placedRoot.replace(/\/+$/, "")}/${m.path}`;
						items.push({
							path: fullPath,
							displayPath: m.dir ? `${m.path}/` : m.path,
							kind: m.dir ? "directory" : "file",
							...(m.marks && m.marks.length > 0 ? { marks: m.marks } : {}),
						});
					}
					return {
						items,
						rootFolder: placedRoot,
						truncated: res.value.truncated || !res.value.complete,
					};
				}
			}
		}

		// Mode C: Bounded fallback (`listFiles` or shallow BFS `openDirReader`)
		const fallback = await fallbackFuzzyWalk(host, placedRoot, trimmed, limit, context);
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
}): Promise<{ readonly items: TypeaheadCandidate[]; readonly truncated: boolean }> {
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

		const scored: Array<{ candidate: TypeaheadCandidate; score: number; hidden: boolean }> = [];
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
					totalRead += 1;
					const hidden = entry.name.startsWith(".");
					if (hidden && !showHidden && prefix.length > 0) continue;
					const m = matchFuzzyPath(prefix, entry.name);
					if (!m) continue;
					const kind = entry.kind === "directory" ? "directory" : "file";
					const fullPath = placedDir === "/" ? `/${entry.name}` : `${placedDir.replace(/\/+$/, "")}/${entry.name}`;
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
			items: scored.slice(0, limit).map((s) => s.candidate),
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
	rootFolder: string,
	query: string,
	limit: number,
	context: Context,
): Promise<{ readonly items: TypeaheadCandidate[]; readonly truncated: boolean }> {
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
				for (const e of listed.value.entries) {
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
				const absDir = relDir ? (appendedPath(rootFolder, relDir) ?? `${rootFolder}/${relDir}`) : rootFolder;
				const dirRes = await awaitWithContext(host.env.listDir(absDir, bound), bound).catch(() => null);
				if (!dirRes?.ok) continue;
				for (const item of dirRes.value) {
					if (item.name === ".git" || item.name === "node_modules") continue;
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
		const scored: Array<{ candidate: TypeaheadCandidate; score: number; hidden: boolean }> = [];
		for (const entry of entries) {
			const hidden = entry.relPath.startsWith(".") || entry.relPath.includes("/.");
			if (hidden && !showHidden && query.length === 0) continue;
			const m = matchFuzzyPath(query, entry.relPath);
			if (!m) continue;
			const fullPath =
				appendedPath(rootFolder, entry.relPath) ?? `${rootFolder.replace(/\/+$/, "")}/${entry.relPath}`;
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
			items: scored.slice(0, limit).map((s) => s.candidate),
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
