// Server facet for `rcarmo.flint`: serves `FlintService` across local and remote `pi-env` machines,
// maintaining a 90s-lingering `WorkspaceSearchPool` (`openFileSearch` in-RAM fuzzy index), enforcing
// `placeReachNow` RBAC (`Use` required to save; `Read` receives `writable: false`), and guarding saves
// with SHA-256 optimistic concurrency.

import {
	allow,
	appendedPath,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Caller,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	isChordError,
	isFullPath,
	type PiRoamPrincipal,
	parentPath,
	pathBelow,
	type Reference,
	type SessionId,
	untilAborted,
	type Watchable,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, Gives, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	machineAccess,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { inFolders, PlaceFoldersOf, placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { WorkspaceSearchPool } from "../../shared/workspace-finder/file-search.ts";
import { resolveWorkspaceMachine } from "../../shared/workspace-finder/machine-target.ts";
import {
	FLINT_MAX_BYTES,
	FLINT_MAX_IMAGE_BYTES,
	FlintAttachmentFolderPreference,
	FlintAutosavePreference,
	FlintCalloutsPreference,
	FlintDefaultModePreference,
	FlintDocumentViewPreference,
	FlintFontSizePreference,
	FlintLineWrapPreference,
	FlintPanePreference,
	FlintProseFontPreference,
	FlintReadableLinePreference,
	FlintService,
	FlintTemplateFolderPreference,
	FlintTrashPreference,
	FlintUpdateLinksPreference,
	FlintVaultPreference,
	FlintVimPreference,
	FlintWikilinksPreference,
	inferMarkdownImageMime,
} from "./contract.ts";
import { computeContentSha256, decodeEditableUtf8, inspectVaultEntry, readFlintSnapshot } from "./file-ops.ts";
import { FlintGraph, FlintGraphAgent, type GraphQueryInput } from "./graph-contract.ts";
import {
	buildVaultGraphAsync,
	graphAttachment,
	graphNeighbours,
	graphNote,
	graphVisibleName,
	projectVaultGraphAsync,
} from "./graph-index.ts";
import { compileGraphFilters, GraphQueryError } from "./graph-query.ts";
import { planLinkRewrite } from "./link-rewrite.ts";
import { folderOf, uniqueFileName } from "./note-model.ts";
import { parseTypesJson, serializeTypesJson } from "./obsidian-model.ts";
import { flintPlugin } from "./plugin.ts";
import { VaultIndex } from "./vault-index.ts";

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function connectMachineInWorkspace(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	ctx: Context,
): Promise<MachineHost> {
	const host = await reachMachine(things, keep, workspace, machine, ctx);
	if (!host) {
		throw invalid("args", `rcarmo.flint: machine ${machine} cannot be reached in workspace ${workspace}`);
	}
	return host;
}

async function resolveWorkspaceRootFolder(
	workspace: WorkspaceId,
	machine: MachineId,
	explicitFolder: string | undefined,
	machineHost: MachineHost,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	// File pickers supply a placed path, where a space can be part of a name.
	if (explicitFolder) return explicitFolder;
	try {
		const placeRef = await callCtx.get(PlaceFoldersOf, { workspace, machine });
		const folders = await valueOnce(placeRef.folders, callCtx).finally(() => placeRef.release());
		if (folders.length > 0 && folders[0]) {
			return folders[0];
		}
	} catch {
		// Fall back to machine home.
	}
	return machineHost.home;
}

function expandPathAgainstRoot(rawPath: string, rootFolder: string, homeFolder: string, literal = false): string {
	const path = literal ? rawPath : rawPath.trim();
	if (path === "~") return homeFolder;
	if (path.startsWith("~/")) return `${homeFolder.replace(/\/+$/, "")}/${path.slice(2)}`;
	if (isFullPath(path)) return path;
	return appendedPath(rootFolder, path) ?? `${rootFolder.replace(/\/+$/, "")}/${path}`;
}

// Files canonicalises only existing paths. Only its explicit not-found reply is a miss.
function missingPath(error: unknown): boolean {
	if (!isChordError(error)) return false;
	const message = (error.details as { message?: { namespace: string; key: string } } | undefined)?.message;
	return message?.namespace === "pi.files" && message.key === "notFound";
}

function personCaller(ctx: Ctx<PiRoamPrincipal>): Caller {
	if (ctx.principal?.kind !== "person") throw forbidden("This Flint operation requires a signed-in person.");
	return callerOfPrincipal(ctx.principal);
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		FlintDocumentViewPreference,
		FlintPanePreference,
		FlintVimPreference,
		FlintFontSizePreference,
		FlintProseFontPreference,
		FlintDefaultModePreference,
		FlintAutosavePreference,
		FlintLineWrapPreference,
		FlintReadableLinePreference,
		FlintWikilinksPreference,
		FlintAttachmentFolderPreference,
		FlintTemplateFolderPreference,
		FlintTrashPreference,
		FlintUpdateLinksPreference,
		FlintVaultPreference,
		FlintCalloutsPreference,
	]);

	const searchPool = new WorkspaceSearchPool();
	// Vault indexes (#353), partitioned by machine + root + workspace + reach
	// kind so a `use`-built index is never served to a narrower `read` caller.
	interface PooledIndex {
		index: VaultIndex;
		readonly root: string;
		readonly scopeKey: string;
		readonly machine: MachineId;
		readonly life: AbortController;
		attachments: string[];
		graphAttachments: string[];
		graph?: Awaited<ReturnType<typeof buildVaultGraphAsync>>;
		graphBuilding?: Promise<Awaited<ReturnType<typeof buildVaultGraphAsync>>>;
		lastUsedMs: number;
		revision: number;
		generation: number;
		dirty: boolean;
		fresh: boolean;
		paths: Set<string>;
		watchReady: boolean;
		watchNative: boolean;
		ordinary: boolean;
		refreshing: Promise<void> | null;
		watching: Promise<void> | null;
		stopWatch: (() => Promise<void>) | null;
	}
	const indexPool = new Map<string, PooledIndex>();
	const envKeys = new WeakMap<MachineHost["env"], number>();
	const graphListeners = new Map<string, Set<(event: "changed" | "evicted") => void>>();
	const graphNotify = new Map<string, ReturnType<typeof setTimeout>>();
	const scopeKeyOf = (workspace: WorkspaceId, machine: MachineId, root: string) =>
		JSON.stringify([workspace, machine, root]);
	let envSequence = 0;
	const MAX_INDEXES = 4;
	const INDEX_MAX_FILES = 20_000;
	const INDEX_MAX_BYTES = 128 * 1024 * 1024;
	const INDEX_MAX_ENTRIES = 100_000;
	const INDEX_REFRESH_MS = 30_000;
	const DIRTY_PATHS_MAX = 512;
	const invalidate = (pooled: PooledIndex, full = false) => {
		pooled.revision++;
		if (full) {
			pooled.dirty = true;
			pooled.fresh = true;
			pooled.paths.clear();
		}
		const key = pooled.scopeKey;
		if (!graphListeners.has(key) || graphNotify.has(key)) return;
		graphNotify.set(
			key,
			setTimeout(() => {
				graphNotify.delete(key);
				for (const notify of graphListeners.get(key) ?? []) notify("changed");
			}, 200),
		);
	};
	const evict = (key: string, pooled: PooledIndex, tell = true) => {
		indexPool.delete(key);
		pooled.life.abort();
		if (tell) for (const notify of graphListeners.get(pooled.scopeKey) ?? []) notify("evicted");
		return pooled.stopWatch?.().catch(() => {});
	};
	contribute(host, flintPlugin.id("graph-lifetime"), (life) => {
		life.onLive(async (ctx) => {
			try {
				await untilAborted(ctx);
			} finally {
				for (const timer of graphNotify.values()) clearTimeout(timer);
				graphNotify.clear();
				graphListeners.clear();
				await Promise.allSettled([...indexPool].map(([key, entry]) => evict(key, entry, false)));
			}
		});
	});
	const markIndexesDirty = (machine: MachineId, ...paths: readonly string[]) => {
		for (const pooled of indexPool.values()) {
			if (
				pooled.machine === machine &&
				paths.some(
					(path) => pathBelow(pooled.root, path) !== undefined || pathBelow(path, pooled.root) !== undefined,
				)
			)
				invalidate(pooled, true);
		}
	};

	// One guard across clients of this service, keyed by canonical machine and path.
	const saving = new Set<string>();
	// A directory rename/delete also owns the paths below it.
	const isSaving = (key: string) =>
		Array.from(saving).some((lock) => lock === key || lock.startsWith(`${key}/`) || key.startsWith(`${lock}/`));

	const vaultAccess = (things: Reference<typeof Things>, keep: () => MachineKeep) => {
		const resolveMachineAndReach = async (
			workspace: WorkspaceId,
			explicitMachine: MachineId | undefined,
			caller: Caller,
			callCtx: Ctx<PiRoamPrincipal>,
		) => {
			const machine = await resolveWorkspaceMachine(workspace, explicitMachine, callCtx);
			const reach = await placeReachNow(things, { workspace, machine }, caller, callCtx);
			if (reach.kind === "none") {
				throw forbidden(reach.denial.text, { message: reach.denial.message });
			}
			const machineHost = await connectMachineInWorkspace(things, keep(), workspace, machine, callCtx);
			return { machine, reach, machineHost };
		};

		const resolveVaultPath = async (
			workspace: WorkspaceId,
			explicitMachine: MachineId | undefined,
			folder: string | undefined,
			path: string,
			caller: Caller,
			callCtx: Ctx<PiRoamPrincipal>,
			literal: boolean,
		) => {
			const { machine, reach, machineHost } = await resolveMachineAndReach(
				workspace,
				explicitMachine,
				caller,
				callCtx,
			);
			const rootFolder = isFullPath(literal ? path : path.trim())
				? machineHost.home
				: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
			const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home, literal);
			const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);
			return { machine, reach, machineHost, rootFolder, resolvedPath };
		};

		const requireUse = (reach: { kind: string }) => {
			if (reach.kind !== "use") throw forbidden("rcarmo.flint: machine Use access is required to write files.");
		};

		/** Walk up from `start` looking for a `.obsidian/` vault marker (bounded, confined). */
		const detectVaultRoot = async (
			workspace: WorkspaceId,
			reach: Exclude<Awaited<ReturnType<typeof placeReachNow>>, { readonly kind: "none" }>,
			machineHost: MachineHost,
			start: string,
			callCtx: Ctx<PiRoamPrincipal>,
		): Promise<{ root: string; hasObsidian: boolean }> => {
			let dir = start.replace(/\/+$/, "") || "/";
			for (let depth = 0; depth < 12; depth++) {
				try {
					await reachablePath(machineHost, reach, workspace, dir, callCtx);
					const marker = `${dir}/.obsidian`;
					const info = await machineHost.env.fileInfo(marker, callCtx);
					if (info.ok && info.value.kind === "directory") return { root: dir, hasObsidian: true };
				} catch {
					break;
				}
				const parent = folderOf(dir);
				if (!parent || parent === dir) break;
				dir = parent;
			}
			return { root: start.replace(/\/+$/, "") || "/", hasObsidian: false };
		};

		// Validate both before creating parents and immediately before the write.
		const prepareTarget = async (
			{ env }: MachineHost,
			root: string,
			path: string,
			overwrite: boolean,
			ctx: Context,
		) => {
			const parent = parentPath(path)!;
			const made = await env.createDir(parent, { recursive: true }, ctx);
			if (!made.ok) throw invalid("args", made.error.message);
			const { info } = await inspectVaultEntry(env, root, path, ctx);
			if (info && (!overwrite || info.kind !== "file"))
				throw invalid("args", `"${path}" already exists. Refusing to overwrite it.`);
		};

		const refreshIndex = async (
			pooled: PooledIndex,
			{ env }: MachineHost,
			callerContext: Ctx<PiRoamPrincipal>,
			freshText: boolean,
			paths: ReadonlySet<string>,
			full: boolean,
		): Promise<void> => {
			const { root } = pooled;
			const ctx = withAbortSignal(AbortSignal.any([pooled.life.signal, AbortSignal.timeout(60_000)]), callerContext);
			const existing = pooled.index;
			const index = existing.fork();
			const read = async (file: { path: string; size: number; mtimeMs: number }, force: boolean) => {
				ctx.abortSignal?.throwIfAborted();
				if (!force && index.isCurrent(file.path, file.size, file.mtimeMs)) return true;
				try {
					const snapshot = await readFlintSnapshot(env, file.path, ctx);
					if (!snapshot || snapshot.bytes.byteLength !== file.size) return false;
					index.upsert(file.path, decodeEditableUtf8(snapshot.bytes), file.size, snapshot.mtimeMs);
					return true;
				} catch {
					return false;
				}
			};
			const commit = (attachments: string[], graphAttachments: string[], truncated: boolean) => {
				ctx.abortSignal?.throwIfAborted();
				index.truncated = truncated || index.referencesTruncated;
				index.builtAtMs = Date.now();
				pooled.index = index;
				pooled.generation++;
				pooled.attachments = attachments;
				pooled.graphAttachments = graphAttachments;
				delete pooled.graph;
				delete pooled.graphBuilding;
			};
			if (!full && paths.size && !existing.truncated) {
				const assets = new Set(pooled.graphAttachments);
				let bytes = existing.entries().reduce((total, entry) => total + entry.size, 0);
				let fallback = false;
				for (const path of [...paths].sort()) {
					const names = pathBelow(root, path);
					if (!names?.length || !names.every(graphVisibleName)) {
						fallback = true;
						break;
					}
					const info = await inspectVaultEntry(env, root, path, ctx)
						.then((entry) => entry.info)
						.catch(() => null);
					const former = index.get(path);
					if (
						info === null ||
						info?.kind === "directory" ||
						(info === undefined && !former && !assets.has(path))
					) {
						fallback = true;
						break;
					}
					if (former) bytes -= former.size;
					if (info?.kind === "file" && graphNote(path)) {
						if (
							(!former && index.size >= INDEX_MAX_FILES) ||
							info.size > FLINT_MAX_BYTES ||
							bytes + info.size > INDEX_MAX_BYTES ||
							!(await read({ path, size: info.size, mtimeMs: info.mtimeMs }, true))
						) {
							fallback = true;
							break;
						}
						bytes += info.size;
					} else index.remove(path);
					if (info?.kind === "file" && graphAttachment(path)) assets.add(path);
					else assets.delete(path);
					if (assets.size > INDEX_MAX_FILES * 2) {
						fallback = true;
						break;
					}
				}
				if (!fallback) {
					const all = [...assets].sort();
					commit(
						all.filter((path) => inferMarkdownImageMime(path) || /\.pdf$/i.test(path)),
						all,
						false,
					);
					return;
				}
			}
			const seen = new Set<string>();
			const attachments: string[] = [];
			const graphAttachments: string[] = [];
			let truncated = false;
			let bytes = 0;
			const queue = [root];
			const files: { path: string; size: number; mtimeMs: number }[] = [];
			let examined = 0;
			for (let cursor = 0; cursor < queue.length; cursor++) {
				ctx.abortSignal?.throwIfAborted();
				if (examined >= INDEX_MAX_ENTRIES) {
					truncated = true;
					break;
				}
				const dir = queue[cursor]!;
				const canonical = await env.canonicalPath(dir, ctx);
				if (!canonical.ok || canonical.value !== dir) {
					truncated = true;
					continue;
				}
				const opened = await env.openDirReader(dir, ctx);
				if (!opened.ok) {
					truncated = true;
					continue;
				}
				const reader = opened.value;
				const entries: { name: string; kind: string; size: number; mtimeMs: number }[] = [];
				try {
					while (examined < INDEX_MAX_ENTRIES) {
						ctx.abortSignal?.throwIfAborted();
						const batch = await reader.next(Math.min(512, INDEX_MAX_ENTRIES - examined), ctx);
						if (!batch.ok) {
							truncated = true;
							break;
						}
						examined += batch.value.entries.length;
						entries.push(...batch.value.entries);
						if (batch.value.done) break;
						if (!batch.value.entries.length || examined >= INDEX_MAX_ENTRIES) {
							truncated = true;
							break;
						}
					}
				} finally {
					await reader.close(BACKGROUND_CONTEXT);
				}
				for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
					if (!graphVisibleName(entry.name)) continue;
					const child = appendedPath(dir, entry.name);
					if (!child) {
						truncated = true;
						continue;
					}
					if (entry.kind === "directory") {
						if (queue.length < 4000) queue.push(child);
						else truncated = true;
					} else if (entry.kind === "file" && graphNote(child)) {
						if (
							files.length >= INDEX_MAX_FILES ||
							entry.size > FLINT_MAX_BYTES ||
							bytes + entry.size > INDEX_MAX_BYTES
						) {
							truncated = true;
							continue;
						}
						bytes += entry.size;
						files.push({ path: child, size: entry.size, mtimeMs: entry.mtimeMs });
					} else if (entry.kind === "file" && graphAttachment(child)) {
						if (graphAttachments.length >= INDEX_MAX_FILES * 2) {
							truncated = true;
							continue;
						}
						graphAttachments.push(child);
						if (inferMarkdownImageMime(child) || /\.pdf$/i.test(child)) attachments.push(child);
					}
				}
			}
			const reread = (file: string) => {
				if (freshText) return true;
				if (!paths.size) return false;
				for (let at: string | undefined = file; at; at = parentPath(at)) {
					if (paths.has(at)) return true;
					if (at === root) break;
				}
				return false;
			};
			let cursor = 0;
			const worker = async () => {
				while (cursor < files.length && !ctx.abortSignal?.aborted) {
					const file = files[cursor++]!;
					const canonical = await env.canonicalPath(parentPath(file.path)!, ctx);
					if (canonical.ok && canonical.value === parentPath(file.path) && (await read(file, reread(file.path))))
						seen.add(file.path);
					else truncated = true;
				}
			};
			await Promise.all(Array.from({ length: 8 }, () => worker()));
			index.retainOnly(seen);
			commit(attachments, graphAttachments, truncated);
		};

		const getVault = async (
			workspace: WorkspaceId,
			explicitMachine: MachineId | undefined,
			folder: string | undefined,
			caller: Caller,
			callCtx: Ctx<PiRoamPrincipal>,
			{ notePath, exactFolder }: { notePath?: string | undefined; exactFolder?: boolean | undefined } = {},
		) => {
			const worker = callCtx.principal?.kind === "worker" ? callCtx.principal : undefined;
			if (worker && (worker.session !== workspace || !exactFolder))
				throw forbidden("Flint agent operations need an exact folder in their own session.");
			if (exactFolder && (!explicitMachine || !folder || !isFullPath(folder) || folder.includes("\0")))
				throw invalid("args", "A selected vault requires a machine and folder.");
			const { machine, reach, machineHost } = await resolveMachineAndReach(
				workspace,
				explicitMachine,
				caller,
				callCtx,
			);
			const startFolder = await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
			if (worker && reach.kind !== "use") throw forbidden("Flint agent operations need Work on the machine.");
			const folders = worker ? await callCtx.get(PlaceFoldersOf, { workspace, machine }) : undefined;
			const allowed = folders
				? await valueOnce(folders.folders, callCtx).finally(() => folders.release())
				: undefined;
			const start = await reachablePath(
				machineHost,
				allowed ? { kind: "read", folders: allowed } : reach,
				workspace,
				startFolder,
				callCtx,
			);
			if (exactFolder) {
				const marker = await inspectVaultEntry(machineHost.env, start, ".obsidian", callCtx).catch(() => null);
				return { machine, reach, machineHost, root: start, hasObsidian: marker?.info?.kind === "directory" };
			}
			// Walk from the active note to find the nearest marker. A plain Markdown
			// folder keeps its siblings in scope, even when the note is nested.
			const parent = notePath && parentPath(notePath);
			const probe =
				parent && parent !== start ? await reachablePath(machineHost, reach, workspace, parent, callCtx) : start;
			const detected = await detectVaultRoot(workspace, reach, machineHost, probe, callCtx);
			const root = !detected.hasObsidian && pathBelow(start, probe) !== undefined ? start : detected.root;
			return { machine, reach, machineHost, root, hasObsidian: detected.hasObsidian };
		};
		const getIndex = async (
			workspace: WorkspaceId,
			explicitMachine: MachineId | undefined,
			folder: string | undefined,
			caller: Caller,
			callCtx: Ctx<PiRoamPrincipal>,
			{
				refresh = false,
				graph = false,
				backlinkPath,
				...scope
			}: Parameters<typeof getVault>[5] & { refresh?: boolean; backlinkPath?: string; graph?: boolean } = {},
		) => {
			const { machine, reach, machineHost, root, hasObsidian } = await getVault(
				workspace,
				explicitMachine,
				folder,
				caller,
				callCtx,
				scope,
			);
			let backlinkTarget: string | undefined;
			if (backlinkPath !== undefined) {
				if (callCtx.principal?.kind === "worker") {
					// Validate the named entry inside the authorised root before indexing or resolving it.
					const entry = await inspectVaultEntry(machineHost.env, root, backlinkPath, callCtx);
					if (entry.info?.kind !== "file") throw invalid("args", "The backlink target is not a saved file.");
					backlinkTarget = entry.path;
				} else {
					backlinkTarget = await reachablePath(machineHost, reach, workspace, backlinkPath, callCtx);
				}
			}
			if (graph && root !== folder) throw forbidden("The selected Flint folder must be canonical.");
			let envKey = envKeys.get(machineHost.env);
			if (envKey === undefined) {
				envKey = ++envSequence;
				envKeys.set(machineHost.env, envKey);
			}
			const scopeKey = scopeKeyOf(workspace, machine, root);
			const key = JSON.stringify([envKey, scopeKey, reach.kind, callCtx.principal?.kind]);
			let pooled = indexPool.get(key);
			if (!pooled) {
				pooled = {
					index: new VaultIndex(root),
					root,
					scopeKey,
					machine,
					life: new AbortController(),
					attachments: [],
					graphAttachments: [],
					lastUsedMs: Date.now(),
					revision: 0,
					generation: 0,
					dirty: true,
					fresh: false,
					paths: new Set(),
					watchReady: false,
					watchNative: false,
					ordinary: !graph,
					refreshing: null,
					watching: null,
					stopWatch: null,
				};
				indexPool.set(key, pooled);
				while (indexPool.size > MAX_INDEXES) {
					const oldest = [...indexPool.entries()]
						.filter(([, entry]) => entry !== pooled)
						.sort((a, b) => a[1].lastUsedMs - b[1].lastUsedMs)[0];
					if (!oldest) break;
					void evict(...oldest);
				}
			}
			// Tool-only indexes have no ongoing reader. Existing editor or graph holds still watch.
			if (
				!pooled.watchReady &&
				!pooled.watching &&
				(!graph || callCtx.principal?.kind === "person") &&
				!pooled.stopWatch
			) {
				const created = pooled;
				const watchContext = withAbortSignal(
					AbortSignal.any([created.life.signal, AbortSignal.timeout(5_000)]),
					BACKGROUND_CONTEXT,
				);
				let settled = false;
				const started = machineHost.env
					.watch(
						[{ path: root, recursive: true, exclude: { hidden: true, names: ["node_modules"] } }],
						(change) => {
							if (created.life.signal.aborted || (settled && !created.watchReady)) return;
							if (change.kind !== "paths") {
								if (change.kind === "failed") {
									created.watchReady = false;
									created.watchNative = false;
								}
								invalidate(created, true);
								return;
							}
							for (const path of change.paths) {
								if (created.paths.size >= DIRTY_PATHS_MAX) {
									invalidate(created, true);
									return;
								}
								created.paths.add(path);
							}
							invalidate(created);
						},
						watchContext,
					)
					.then(async (res) => {
						if (!res.ok) return;
						if (watchContext.abortSignal?.aborted || settled) {
							await res.value.stop(BACKGROUND_CONTEXT);
							return;
						}
						created.stopWatch = () => res.value.stop(BACKGROUND_CONTEXT);
						created.watchReady = true;
						created.watchNative = res.value.mode === "native";
					});
				created.watching = awaitWithContext(started, watchContext)
					.catch(() => {})
					.finally(() => {
						settled = true;
						created.watching = null;
					});
			}

			pooled.ordinary ||= !graph;
			pooled.lastUsedMs = Date.now();
			if (pooled.watching) await awaitWithContext(pooled.watching, callCtx);
			if (refresh && pooled.refreshing) await awaitWithContext(pooled.refreshing, callCtx);
			for (let attempt = 0; attempt < (graph ? 2 : 1); attempt++) {
				const elapsed = (!graph || !pooled.watchNative) && Date.now() - pooled.index.builtAtMs > INDEX_REFRESH_MS;
				const force = refresh && attempt === 0;
				if (!pooled.refreshing && (force || pooled.dirty || pooled.paths.size || elapsed)) {
					const paths = pooled.paths;
					const full = force || pooled.dirty || elapsed;
					const needText = force || pooled.fresh || (graph && full && !pooled.watchNative);
					const current = pooled;
					pooled.paths = new Set();
					pooled.dirty = false;
					pooled.fresh = false;
					pooled.refreshing = refreshIndex(current, machineHost, callCtx, needText, paths, full)
						.catch((error) => {
							current.dirty = true;
							current.fresh = true;
							throw error;
						})
						.finally(() => {
							current.refreshing = null;
						});
				}
				if (pooled.refreshing) await awaitWithContext(pooled.refreshing, callCtx);
				if (!pooled.dirty && !pooled.paths.size) break;
			}
			if (graph && (pooled.dirty || pooled.paths.size))
				throw invalid("args", "The vault changed during graph indexing. Refresh and try again.");
			if (graph || callCtx.principal?.kind === "worker") {
				const live = await getVault(workspace, machine, folder, caller, callCtx, scope);
				callCtx.abortSignal?.throwIfAborted();
				if (
					live.root !== root ||
					live.machineHost.env !== machineHost.env ||
					live.reach.kind !== reach.kind ||
					pooled.life.signal.aborted
				)
					throw forbidden("The Flint vault connection changed during indexing.");
			}

			return { machine, reach, machineHost, pooled, root, hasObsidian, backlinkTarget };
		};

		const readVaultConfigText = async (
			machineHost: MachineHost,
			root: string,
			name: string,
			callCtx: Ctx<PiRoamPrincipal>,
		): Promise<string | null> => {
			const config = await inspectVaultEntry(machineHost.env, root, `.obsidian/${name}`, callCtx).catch(() => null);
			if (config?.info?.kind !== "file") return null;
			const snapshot = await readFlintSnapshot(machineHost.env, config.path, callCtx).catch(() => undefined);
			if (!snapshot) return null;
			try {
				return decodeEditableUtf8(snapshot.bytes);
			} catch {
				return null;
			}
		};

		const vaultConfig = async (machineHost: MachineHost, root: string, callCtx: Ctx<PiRoamPrincipal>) => {
			const parse = (text: string | null): Record<string, unknown> => {
				if (!text) return {};
				try {
					const data = JSON.parse(text) as unknown;
					return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
				} catch {
					return {};
				}
			};
			const templates = parse(await readVaultConfigText(machineHost, root, "templates.json", callCtx));
			const daily = parse(await readVaultConfigText(machineHost, root, "daily-notes.json", callCtx));
			const str = (value: unknown) => (typeof value === "string" ? value : "");
			return {
				templateFolder: str(templates.folder),
				dailyFolder: str(daily.folder),
				dailyFormat: str(daily.format) || "YYYY-MM-DD",
				dailyTemplate: str(daily.template),
			};
		};

		return {
			resolveMachineAndReach,
			resolveVaultPath,
			requireUse,
			prepareTarget,
			getVault,
			getIndex,
			readVaultConfigText,
			vaultConfig,
		};
	};

	const checkGraphRun = (pooled: PooledIndex, epoch: number, generation: number, ctx: Context) => {
		ctx.abortSignal?.throwIfAborted();
		if (pooled.life.signal.aborted || pooled.revision !== epoch || pooled.generation !== generation)
			throw forbidden("The vault changed. Refresh the graph.");
	};
	const graphFor = async (pooled: PooledIndex, check: () => void, ctx: Context) => {
		check();
		if (pooled.graph) return pooled.graph;
		if (!pooled.graphBuilding) {
			const pending = buildVaultGraphAsync(pooled.index, pooled.graphAttachments, check)
				.then((graph) => {
					check();
					pooled.graph = graph;
					return graph;
				})
				.finally(() => {
					if (pooled.graphBuilding === pending) delete pooled.graphBuilding;
				});
			pooled.graphBuilding = pending;
		}
		const graph = await awaitWithContext(pooled.graphBuilding, ctx);
		check();
		return graph;
	};

	const verifyGraphSession = async (session: SessionId, caller: Caller, ctx: Ctx<PiRoamPrincipal>) => {
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(caller) });
		const answer = await valueOnce(access.answer, ctx).finally(() => access.release());
		if (!answer?.ticks.includes("read")) throw forbidden("Flint graph requires session Read.");
		ctx.abortSignal?.throwIfAborted();
	};

	host.serve(
		FlintGraph,
		({ session, machine, folder }, principal, _admitted, svc) => {
			const things = svc.get(Things, {});
			const keep = svc.registry(MachineConnections);
			const { getIndex, getVault } = vaultAccess(things, () => keep.value);
			const key = scopeKeyOf(session, machine, folder);
			const revision = svc.writable(0);
			const watching = svc.writable(false);
			let notified = 0;
			svc.onLive(async (ctx) => {
				const listeners = graphListeners.get(key) ?? new Set<(event: "changed" | "evicted") => void>();
				const notify = (event: "changed" | "evicted") => {
					if (event === "evicted") watching.set(false);
					else revision.set(++notified);
				};
				listeners.add(notify);
				graphListeners.set(key, listeners);
				try {
					await untilAborted(ctx);
				} finally {
					listeners.delete(notify);
					if (!listeners.size) {
						graphListeners.delete(key);
						clearTimeout(graphNotify.get(key));
						graphNotify.delete(key);
						for (const [poolKey, entry] of indexPool)
							if (entry.scopeKey === key && !entry.ordinary) void evict(poolKey, entry, false);
					}
				}
			});
			const caller = callerOfPrincipal(principal);
			const authorize = async (ctx: Ctx<PiRoamPrincipal>) => {
				if (
					ctx.principal?.kind !== "person" ||
					callerKeyOf(callerOfPrincipal(ctx.principal)) !== callerKeyOf(caller)
				)
					throw forbidden("Flint graph requires a signed-in person.");
				await verifyGraphSession(session, caller, ctx);
			};
			return {
				revision: svc.derive([revision], ([value]) => value),
				watching: svc.derive([watching], ([value]) => value),
				snapshot: async (input: GraphQueryInput, ctx: Ctx<PiRoamPrincipal>) => {
					try {
						await authorize(ctx);
						compileGraphFilters(input.query, input.exclude, input.groups);
						const { pooled, machineHost, reach, root } = await getIndex(session, machine, folder, caller, ctx, {
							exactFolder: true,
							graph: true,
							refresh: input.refresh,
						});
						const epoch = pooled.revision;
						const generation = pooled.generation;
						const check = () => checkGraphRun(pooled, epoch, generation, ctx);
						const graph = await graphFor(pooled, check, ctx);
						const result = await projectVaultGraphAsync(graph, generation, input, pooled.watchNative, check);
						await authorize(ctx);
						const live = await getVault(session, machine, folder, caller, ctx, { exactFolder: true });
						if (
							epoch !== pooled.revision ||
							generation !== pooled.generation ||
							pooled.life.signal.aborted ||
							live.root !== root ||
							live.reach.kind !== reach.kind ||
							live.machineHost.env !== machineHost.env
						)
							throw forbidden("Flint graph scope changed.");
						ctx.abortSignal?.throwIfAborted();
						watching.set(pooled.watchNative);
						return result;
					} catch (error) {
						if (error instanceof GraphQueryError) throw invalid("args", error.message);
						throw forbidden("The Flint graph is unavailable. Check the vault and refresh.");
					}
				},
				note: async ({ path }: { path: string }, ctx: Ctx<PiRoamPrincipal>) => {
					try {
						if (!graphNote(path) || !path.split("/").every(graphVisibleName)) throw new Error();
						await authorize(ctx);
						const { machineHost, reach, root } = await getVault(session, machine, folder, caller, ctx, {
							exactFolder: true,
						});
						if (root !== folder) throw new Error();
						const entry = await inspectVaultEntry(machineHost.env, root, path, ctx);
						const placed = await reachablePath(machineHost, reach, session, entry.path, ctx);
						if (placed !== entry.path || entry.info?.kind !== "file") throw new Error();
						await authorize(ctx);
						const live = await getVault(session, machine, folder, caller, ctx, { exactFolder: true });
						if (live.root !== root || live.machineHost.env !== machineHost.env || live.reach.kind !== reach.kind)
							throw new Error();
						ctx.abortSignal?.throwIfAborted();
						return { path };
					} catch {
						throw forbidden("The selected Flint note is unavailable.");
					}
				},
			};
		},
		{
			admit: ({ session, machine, folder }, principal, self) => {
				const no = deny("Flint graph needs access to the session, machine and folder.");
				if (principal.kind !== "person" || !isFullPath(folder) || folder.includes("\0")) return constant(no);
				const caller = callerOfPrincipal(principal);
				const callerKey = callerKeyOf(caller);
				const { answer } = self.get(SessionAccess, { session, callerKey });
				const { answers } = self.get(Gives, { workspace: session, callerKey });
				const { folders } = self.get(PlaceFoldersOf, { workspace: session, machine });
				return self.derive([answer, answers, folders], ([given, machines, roots]) => {
					const machineAnswer = machines[machine];
					const reach = machineAccess(
						caller,
						machineAnswer?.implements === Machine.name ? machineAnswer : undefined,
					);
					return given?.ticks.includes("read") &&
						(reach === "use" || (reach === "read" && inFolders(roots, folder)))
						? allow({})
						: no;
				});
			},
		},
	);

	host.serve(
		FlintGraphAgent,
		(_params, _principal, _admitted, svc) => {
			const things = svc.get(Things, {});
			const keep = svc.registry(MachineConnections);
			const { getIndex, getVault } = vaultAccess(things, () => keep.value);
			return {
				neighbours: async ({ session, machine, folder, path, limit }, ctx) => {
					try {
						if (
							ctx.principal?.kind !== "worker" ||
							ctx.principal.session !== session ||
							!graphNote(path) ||
							!path.split("/").every(graphVisibleName)
						)
							throw new Error();
						const caller = callerOfPrincipal(ctx.principal);
						const scope = { exactFolder: true, graph: true, backlinkPath: path } as const;
						const { pooled, machineHost, root, backlinkTarget } = await getIndex(
							session,
							machine,
							folder,
							caller,
							ctx,
							scope,
						);
						const names = backlinkTarget ? pathBelow(root, backlinkTarget) : undefined;
						if (!names?.length) throw new Error();
						const epoch = pooled.revision;
						const generation = pooled.generation;
						const check = () => checkGraphRun(pooled, epoch, generation, ctx);
						const graph = await graphFor(pooled, check, ctx);
						const result = graphNeighbours(graph, names.join("/"), limit);
						const live = await getVault(session, machine, folder, caller, ctx, scope);
						if (
							!result ||
							pooled.life.signal.aborted ||
							epoch !== pooled.revision ||
							generation !== pooled.generation ||
							live.root !== root ||
							live.machineHost.env !== machineHost.env
						)
							throw new Error();
						ctx.abortSignal?.throwIfAborted();
						return result;
					} catch {
						throw forbidden(
							"Flint graph neighbours require a saved note and Work in this conversation's folder.",
						);
					}
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "worker" ? allow({}) : deny("Worker only.")) },
	);

	host.serve(
		FlintService,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);
			const {
				resolveMachineAndReach,
				resolveVaultPath,
				requireUse,
				prepareTarget,
				getVault,
				getIndex,
				readVaultConfigText,
				vaultConfig,
			} = vaultAccess(things, () => keep.value);
			return {
				findFiles: async ({ workspace, machine: explicitMachine, folder, query, limit }, callCtx) => {
					const caller = personCaller(callCtx);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);

					const rootFolder = await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);

					const found = await searchPool.searchWorkspace({
						host: machineHost,
						reach,
						workspace,
						rootFolder,
						query,
						...(limit !== undefined ? { limit } : {}),
						context: callCtx,
					});

					return { machine, ...found };
				},

				readNote: async ({ workspace, machine: explicitMachine, folder, path, vaultOnly }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.flint: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);

					let resolvedPath: string;
					if (callCtx.principal.kind === "worker") {
						if (!vaultOnly) throw forbidden("Flint agents can read templates only from an exact session folder.");
						const scoped = await getVault(workspace, explicitMachine, folder, caller, callCtx, {
							exactFolder: true,
						});
						if (scoped.machineHost.env !== machineHost.env)
							throw forbidden("The Flint vault connection changed while reading the template.");
						const entry = await inspectVaultEntry(scoped.machineHost.env, scoped.root, path, callCtx);
						if (entry.info?.kind !== "file") throw invalid("args", "The template was not found.");
						resolvedPath = entry.path;
					} else if (vaultOnly) {
						if (!folder) throw invalid("args", "A vault folder is required for templates.");
						const root = await reachablePath(machineHost, reach, workspace, folder, callCtx);
						const entry = await inspectVaultEntry(machineHost.env, root, path, callCtx);
						resolvedPath = await reachablePath(machineHost, reach, workspace, entry.path, callCtx);
						if (entry.path !== resolvedPath) throw invalid("args", "The template must be inside the vault.");
					} else {
						const rootFolder = isFullPath(path.trim())
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
						const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
						resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);
					}
					const snapshot = await readFlintSnapshot(machineHost.env, resolvedPath, callCtx);
					if (!snapshot) throw invalid("args", `File not found: "${resolvedPath}".`);
					let content: string;
					try {
						content = decodeEditableUtf8(snapshot.bytes);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}

					return {
						machine,
						path: resolvedPath,
						content,
						size: snapshot.bytes.byteLength,
						mtimeMs: snapshot.mtimeMs,
						sha256: computeContentSha256(snapshot.bytes),
						writable: reach.kind === "use",
					};
				},

				resolveTarget: async ({ workspace, machine: explicitMachine, folder, path }, callCtx) => {
					const caller = personCaller(callCtx);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx).catch(
						(error) => {
							if (missingPath(error)) return null;
							throw error;
						},
					);
					if (!resolvedPath) return { machine, resolvedPath: candidatePath, kind: "missing" as const };
					const infoRes = await machineHost.env.fileInfo(resolvedPath, callCtx);
					if (!infoRes.ok) {
						if (infoRes.error.code === "not_found") {
							return { machine, resolvedPath, kind: "missing" as const };
						}
						throw invalid("args", `Cannot inspect "${resolvedPath}": ${infoRes.error.message}`);
					}
					if (infoRes.value.kind === "symlink") return { machine, resolvedPath, kind: "missing" as const };
					return {
						machine,
						resolvedPath,
						kind: infoRes.value.kind === "directory" ? ("directory" as const) : ("file" as const),
					};
				},

				readAsset: async ({ workspace, machine: explicitMachine, folder, path }, callCtx) => {
					const caller = personCaller(callCtx);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);

					const mime = inferMarkdownImageMime(resolvedPath);
					if (!mime) {
						throw invalid("args", `Unsupported image extension for "${resolvedPath}".`);
					}

					const readerRes = await machineHost.env.openBinaryReader(resolvedPath, { noFollow: true }, callCtx);
					if (!readerRes.ok) {
						throw invalid("args", `Cannot open image "${resolvedPath}": ${readerRes.error.message}`);
					}
					const reader = readerRes.value;
					try {
						const infoRes = await reader.info(callCtx);
						if (!infoRes.ok) {
							throw invalid("args", `Cannot stat image "${resolvedPath}": ${infoRes.error.message}`);
						}
						const size = infoRes.value.size;
						if (size > FLINT_MAX_IMAGE_BYTES) {
							throw invalid("args", `Image "${resolvedPath}" (${size} bytes) exceeds 16 MiB image limit.`);
						}
						const chunks: Uint8Array[] = [];
						let offset = 0;
						while (offset < size) {
							const want = Math.min(256 * 1024, size - offset);
							const chunkRes = await reader.read(offset, want, callCtx);
							if (!chunkRes.ok) {
								throw invalid("args", `Failed reading image "${resolvedPath}": ${chunkRes.error.message}`);
							}
							if (chunkRes.value.byteLength === 0) break;
							chunks.push(chunkRes.value);
							offset += chunkRes.value.byteLength;
						}
						const merged = new Uint8Array(offset);
						let ptr = 0;
						for (const chunk of chunks) {
							merged.set(chunk, ptr);
							ptr += chunk.byteLength;
						}
						if (offset !== size)
							throw invalid("args", `Image "${resolvedPath}" changed while reading. Try again.`);
						return {
							machine,
							path: resolvedPath,
							mime,
							size: merged.byteLength,
							base64: Buffer.from(merged).toString("base64"),
						};
					} finally {
						await reader.close(callCtx).catch(() => {});
					}
				},

				saveNote: async ({ workspace, machine, path, content, expectedSha256 }, callCtx) => {
					const caller = personCaller(callCtx);
					const {
						machine: resolvedMachine,
						reach,
						machineHost,
					} = await resolveMachineAndReach(workspace, machine, caller, callCtx);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, path, callCtx);

					if (reach.kind !== "use") {
						throw forbidden("rcarmo.flint: machine Use access is required to save files.");
					}

					if (resolvedPath !== path) throw invalid("args", "The note path changed. Reopen it before saving.");
					const encoded = new TextEncoder().encode(content);
					if (encoded.byteLength > FLINT_MAX_BYTES)
						throw invalid("args", "File exceeds the 4 MiB note size limit.");
					const key = `${machineHost.env.id}\0${resolvedPath}`;
					if (isSaving(key)) throw invalid("args", "A save is already in progress for this file. Try again.");
					saving.add(key);
					try {
						const current = await readFlintSnapshot(machineHost.env, resolvedPath, callCtx);
						if (!current) throw invalid("args", "The file was removed. The draft was not saved.");
						const currentSha256 = computeContentSha256(current.bytes);
						if (currentSha256 !== expectedSha256) {
							let remoteContent: string;
							try {
								remoteContent = decodeEditableUtf8(current.bytes);
							} catch {
								throw invalid(
									"args",
									"The file changed and is no longer editable UTF-8. The draft was not saved.",
								);
							}
							return {
								ok: false as const,
								conflict: true as const,
								error: "File changed on disk since it was opened.",
								remoteContent,
								remoteMtimeMs: current.mtimeMs,
								remoteSha256: currentSha256,
							};
						}

						// Environment writes have no compare-and-swap against processes outside this service.
						const writeRes = await machineHost.env.writeFile(resolvedPath, encoded, callCtx);
						if (!writeRes.ok) {
							throw invalid("args", `Failed to save "${resolvedPath}": ${writeRes.error.message}`);
						}

						const afterInfo = await machineHost.env.fileInfo(resolvedPath, callCtx);
						return {
							ok: true as const,
							path: resolvedPath,
							size: encoded.byteLength,
							mtimeMs: afterInfo.ok ? afterInfo.value.mtimeMs : Date.now(),
							sha256: computeContentSha256(encoded),
						};
					} finally {
						saving.delete(key);
						markIndexesDirty(resolvedMachine, resolvedPath);
					}
				},

				resolveWikilink: async ({ workspace, machine: explicitMachine, folder, exactFolder, note }, callCtx) => {
					const caller = personCaller(callCtx);
					// Index first: titles and aliases (#350/#353) resolve without a walk.
					if (!/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|pdf)$/i.test(note.trim())) {
						const indexed = await getIndex(workspace, explicitMachine, folder, caller, callCtx, {
							exactFolder,
						}).catch(() => null);
						const hit = indexed?.pooled.index.resolveNote(note);
						if (indexed && hit) return { machine: indexed.machine, resolvedPath: hit, kind: "file" as const };
					}
					const {
						machine,
						reach,
						machineHost,
						root: rootFolder,
					} = await getVault(workspace, explicitMachine, folder, caller, callCtx, { exactFolder });
					const clean = note.trim().replace(/^\/+/, "");
					if (!clean || clean.startsWith("~/") || clean.split(/[\\/]/).includes(".."))
						throw invalid("args", "Invalid vault link.");
					const withExt = /\.(?:md|markdown|mdx|mdown|mkd|png|jpe?g|gif|webp|svg|avif|bmp|ico|pdf)$/i.test(clean)
						? clean
						: `${clean}.md`;
					// Exact vault-relative path first, then Obsidian's shortest-path basename search.
					for (const candidate of [...new Set([withExt, `${clean}.md`, clean])]) {
						const candidatePath = appendedPath(rootFolder, candidate);
						if (!candidatePath) continue;
						const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx).catch(
							(error) => {
								if (missingPath(error)) return null;
								throw error;
							},
						);
						if (!resolvedPath) continue;
						if (!pathBelow(rootFolder, resolvedPath)) throw invalid("args", "Link points outside the vault.");
						const info = await machineHost.env.fileInfo(resolvedPath, callCtx);
						if (info.ok && info.value.kind !== "symlink") {
							return {
								machine,
								resolvedPath,
								kind: info.value.kind === "directory" ? ("directory" as const) : ("file" as const),
							};
						}
					}
					const base = withExt.split("/").at(-1)!.toLowerCase();
					const found = await searchPool.searchWorkspace({
						host: machineHost,
						reach,
						workspace,
						rootFolder,
						query: base.replace(/\.md$/i, ""),
						limit: 50,
						context: callCtx,
					});
					const items = (found as { items?: readonly { path: string }[] }).items ?? [];
					const exact = items
						.map((item) => item.path)
						.filter((path) => path.split("/").at(-1)?.toLowerCase() === base)
						.sort((a, b) => a.length - b.length);
					if (exact[0]) return { machine, resolvedPath: exact[0], kind: "file" as const };
					// Fuzzy search is capped at 50: walk (bounded) for an exact basename before
					// reporting the note missing and offering to create a duplicate.
					{
						const root = await reachablePath(machineHost, reach, workspace, rootFolder, callCtx);
						const queue: string[] = [root];
						let dirs = 0;
						let entriesSeen = 0;
						const matches: string[] = [];
						while (queue.length > 0 && dirs < 2000 && entriesSeen < 20000) {
							const dir = queue.shift()!;
							dirs++;
							const listed = await machineHost.env.listDir(dir, callCtx);
							if (!listed.ok) continue;
							for (const entry of listed.value) {
								entriesSeen++;
								if (entry.name.startsWith(".") || entry.kind === "symlink") continue;
								const child = `${dir.replace(/\/+$/, "")}/${entry.name}`;
								if (entry.kind === "directory") queue.push(child);
								else if (entry.name.toLowerCase() === base) matches.push(child);
							}
						}
						matches.sort((a, b) => a.length - b.length);
						if (matches[0]) return { machine, resolvedPath: matches[0], kind: "file" as const };
					}
					const candidatePath = appendedPath(rootFolder, withExt);
					if (!candidatePath) throw invalid("args", "Invalid vault link.");
					return { machine, resolvedPath: candidatePath, kind: "missing" as const };
				},

				writeAsset: async ({ workspace, machine, folder, exactFolder, path, base64, overwrite }, callCtx) => {
					const caller = personCaller(callCtx);
					const {
						machine: resolvedMachine,
						reach,
						machineHost,
						root,
					} = await getVault(workspace, machine, folder, caller, callCtx, {
						exactFolder,
					});
					requireUse(reach);
					const { path: resolvedPath } = await inspectVaultEntry(machineHost.env, root, path, callCtx);
					if (!inferMarkdownImageMime(resolvedPath))
						throw invalid("args", `Unsupported image extension for "${path}".`);
					const bytes = Buffer.from(base64, "base64");
					if (bytes.byteLength === 0 || bytes.byteLength > FLINT_MAX_IMAGE_BYTES)
						throw invalid("args", "Image is empty or exceeds the 16 MiB limit.");
					const key = `${machineHost.env.id}\0${resolvedPath}`;
					if (isSaving(key)) throw invalid("args", "A write is already in progress for this file. Try again.");
					saving.add(key);
					try {
						await prepareTarget(machineHost, root, resolvedPath, overwrite === true, callCtx);
						const writeRes = await machineHost.env.writeFile(resolvedPath, bytes, callCtx);
						if (!writeRes.ok)
							throw invalid("args", `Failed to write "${resolvedPath}": ${writeRes.error.message}`);
						return { path: resolvedPath, size: bytes.byteLength, sha256: computeContentSha256(bytes) };
					} finally {
						saving.delete(key);
						markIndexesDirty(resolvedMachine, resolvedPath);
					}
				},

				createNote: async (
					{ workspace, machine: explicitMachine, folder, exactFolder, path, content },
					callCtx,
				) => {
					if (!callCtx.principal) throw forbidden("rcarmo.flint: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost, root } = await getVault(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{ exactFolder },
					);
					requireUse(reach);
					const { path: resolvedPath } = await inspectVaultEntry(machineHost.env, root, path, callCtx);
					if (!/\.(?:md|markdown|mdx|mdown|mkd)$/i.test(resolvedPath))
						throw invalid("args", "Flint only creates Markdown notes.");
					const text = content ?? "";
					const encoded = new TextEncoder().encode(text);
					if (encoded.byteLength > FLINT_MAX_BYTES) throw invalid("args", "Note exceeds the 4 MiB limit.");
					const key = `${machineHost.env.id}\0${resolvedPath}`;
					if (isSaving(key)) throw invalid("args", "A write is already in progress for this file. Try again.");
					saving.add(key);
					try {
						await prepareTarget(machineHost, root, resolvedPath, false, callCtx);
						const writeRes = await machineHost.env.writeFile(resolvedPath, encoded, callCtx);
						if (!writeRes.ok)
							throw invalid("args", `Failed to create "${resolvedPath}": ${writeRes.error.message}`);
						const afterInfo = await machineHost.env.fileInfo(resolvedPath, callCtx);
						return {
							machine,
							path: resolvedPath,
							content: text,
							size: encoded.byteLength,
							mtimeMs: afterInfo.ok ? afterInfo.value.mtimeMs : Date.now(),
							sha256: computeContentSha256(encoded),
							writable: true,
						};
					} finally {
						saving.delete(key);
						markIndexesDirty(machine, resolvedPath);
					}
				},

				listFolder: async ({ workspace, machine: explicitMachine, folder, exactFolder, path }, callCtx) => {
					const caller = personCaller(callCtx);
					const { machine, machineHost, resolvedPath } = await resolveVaultPath(
						workspace,
						explicitMachine,
						folder,
						path || ".",
						caller,
						callCtx,
						exactFolder === true,
					);
					if (exactFolder) {
						const { root } = await getVault(workspace, explicitMachine, folder, caller, callCtx, { exactFolder });
						if (pathBelow(root, resolvedPath) === undefined)
							throw invalid("args", "Folder is outside the vault.");
					}
					const listed = await machineHost.env.listDir(resolvedPath, callCtx);
					if (!listed.ok) throw invalid("args", `Cannot list "${resolvedPath}": ${listed.error.message}`);
					const entries = listed.value
						.filter((entry) => !entry.name.startsWith(".") && entry.kind !== "symlink")
						.map((entry) => ({
							name: entry.name,
							path: `${resolvedPath.replace(/\/+$/, "")}/${entry.name}`,
							kind: entry.kind === "directory" ? ("directory" as const) : ("file" as const),
						}))
						.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1))
						.slice(0, 2000);
					return { machine, path: resolvedPath, entries };
				},

				searchNotes: async (
					{ workspace, machine: explicitMachine, folder, exactFolder, query, limit },
					callCtx,
				) => {
					if (!callCtx.principal) throw forbidden("rcarmo.flint: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, pooled } = await getIndex(workspace, explicitMachine, folder, caller, callCtx, {
						exactFolder,
					});
					const { hits, truncated } = pooled.index.search(query, limit ?? 100);
					return { machine, hits, truncated };
				},

				vaultIndex: async ({ workspace, machine: explicitMachine, folder, exactFolder, notePath }, callCtx) => {
					const caller = personCaller(callCtx);
					const { machine, machineHost, pooled, root, hasObsidian } = await getIndex(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{ notePath, exactFolder },
					);
					const typesText = hasObsidian
						? await readVaultConfigText(machineHost, root, "types.json", callCtx)
						: null;
					const registry = typesText ? parseTypesJson(typesText) : {};
					const config = hasObsidian
						? await vaultConfig(machineHost, root, callCtx)
						: { templateFolder: "", dailyFolder: "", dailyFormat: "YYYY-MM-DD", dailyTemplate: "" };
					return {
						machine,
						root,
						hasObsidian,
						entries: pooled.index.entries().map((entry) => ({
							path: entry.path,
							title: entry.title,
							aliases: [...entry.aliases],
							tags: [...entry.tags],
							headings: [...entry.headings],
							cssclasses: [...entry.cssclasses],
						})),
						tags: pooled.index.tags(),
						attachments: pooled.attachments,
						propertyTypes: Object.entries(registry).map(([key, type]) => ({ key, type })),
						inferredTypes: Object.entries(pooled.index.inferredPropertyTypes()).map(([key, kind]) => ({
							key,
							kind,
						})),
						...config,
						fileCount: pooled.index.size,
						truncated: pooled.index.truncated,
						builtAtMs: pooled.index.builtAtMs,
					};
				},

				backlinks: async ({ workspace, machine: explicitMachine, folder, exactFolder, path, limit }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.flint: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, pooled, backlinkTarget } = await getIndex(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{
							exactFolder,
							backlinkPath: path,
						},
					);
					const { hits, truncated } = pooled.index.backlinks(backlinkTarget!, limit ?? 200);
					return { machine, hits, truncated };
				},

				setPropertyType: async (
					{ workspace, machine: explicitMachine, folder, exactFolder, key, type },
					callCtx,
				) => {
					const caller = personCaller(callCtx);
					const { reach, machineHost, root, hasObsidian } = await getVault(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{ exactFolder },
					);
					requireUse(reach);
					if (!hasObsidian) {
						return {
							ok: false,
							root,
							error: exactFolder
								? "The selected folder has no .obsidian directory. The property type was not persisted vault-wide."
								: "No .obsidian vault was found above this folder, so the property type was not persisted vault-wide.",
						};
					}
					const { path: typesPath } = await inspectVaultEntry(
						machineHost.env,
						root,
						".obsidian/types.json",
						callCtx,
					);
					const lockKey = `${machineHost.env.id}\0${typesPath}`;
					if (isSaving(lockKey)) return { ok: false, root, error: "A write is already in progress. Try again." };
					saving.add(lockKey);
					try {
						const existing = await readFlintSnapshot(machineHost.env, typesPath, callCtx);
						const existingText = existing ? decodeEditableUtf8(existing.bytes) : null;
						if (existingText !== null) {
							try {
								const parsed = JSON.parse(existingText);
								if (
									!parsed ||
									typeof parsed !== "object" ||
									Array.isArray(parsed) ||
									("types" in parsed &&
										(!parsed.types || typeof parsed.types !== "object" || Array.isArray(parsed.types)))
								)
									throw new Error("Invalid registry");
							} catch {
								return {
									ok: false,
									root,
									error: ".obsidian/types.json is not valid JSON; Flint will not rewrite it.",
								};
							}
						}
						const registry = { [key]: type };
						// Re-check the file did not change under us before writing.
						const recheck = await readFlintSnapshot(machineHost.env, typesPath, callCtx);
						if (
							Boolean(existing) !== Boolean(recheck) ||
							computeContentSha256(recheck?.bytes ?? "") !== computeContentSha256(existing?.bytes ?? "")
						) {
							return { ok: false, root, error: ".obsidian/types.json changed on disk. Try again." };
						}
						const written = await machineHost.env.writeFile(
							typesPath,
							new TextEncoder().encode(serializeTypesJson(existingText, registry)),
							callCtx,
						);
						if (!written.ok) return { ok: false, root, error: written.error.message };
						return { ok: true, root };
					} finally {
						saving.delete(lockKey);
					}
				},

				renameEntry: async (
					{
						workspace,
						machine: explicitMachine,
						folder,
						exactFolder,
						from,
						to,
						updateLinks,
						planOnly,
						expectedRevision,
					},
					callCtx,
				) => {
					if (!callCtx.principal) throw forbidden("rcarmo.flint: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost, pooled, root } = await getIndex(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{ refresh: updateLinks, exactFolder },
					);
					requireUse(reach);
					const { env } = machineHost;
					const { path: fromPath, info: fromInfo } = await inspectVaultEntry(env, root, from, callCtx);
					if (!fromInfo) throw invalid("args", "The entry no longer exists.");
					const { path: toPath } = await inspectVaultEntry(env, root, to, callCtx);
					if (fromPath === toPath) throw invalid("args", "The new name is the same as the old name.");
					if (toPath.startsWith(`${fromPath}/`)) throw invalid("args", "A folder cannot be moved inside itself.");
					const kind = fromInfo.kind === "directory" ? ("directory" as const) : ("file" as const);
					const agent = callCtx.principal.kind === "worker";
					if (agent && (fromInfo.kind !== "file" || !/\.md$/i.test(fromPath) || !/\.md$/i.test(toPath)))
						throw invalid("args", "Flint agents can rename Markdown notes, not folders or attachments.");
					if (agent && (!updateLinks || (!planOnly && expectedRevision === undefined)))
						throw invalid("args", "Preview link updates and provide the reviewed revision before renaming.");
					const checkDestination = async () => {
						const { info } = await inspectVaultEntry(env, root, toPath, callCtx);
						if (!info) return;
						// A case-sensitive vault can contain both Foo.md and foo.md. Allow the
						// same entry under a different spelling only when the listing proves it.
						if (folderOf(fromPath) === folderOf(toPath) && fromPath.toLowerCase() === toPath.toLowerCase()) {
							const listed = await env.listDir(folderOf(fromPath), callCtx);
							const source = fromPath.split("/").at(-1)!;
							if (listed.ok) {
								const matches = listed.value.filter(
									(entry) => entry.name.toLowerCase() === source.toLowerCase(),
								);
								if (matches.length === 1 && matches[0]?.name === source) return;
							}
						}
						throw invalid("args", `"${toPath}" already exists. Refusing to overwrite it.`);
					};
					await checkDestination();
					const mapPath = (path: string): string | null => {
						if (path === fromPath) return toPath;
						if (kind === "directory" && path.startsWith(`${fromPath}/`))
							return `${toPath}${path.slice(fromPath.length)}`;
						return null;
					};
					const files = updateLinks ? pooled.index.entries() : [];
					const plan = updateLinks
						? planLinkRewrite(files, {
								vaultRoot: root,
								mapPath,
								attachments: pooled.attachments,
								resolveNote: (note) => pooled.index.resolveNoteStrict(note),
								isAlias: (note, path) => pooled.index.isAliasFor(note, path),
							})
						: { changes: [], totalReplacements: 0 };
					if (agent && plan.changes.length > 50)
						throw invalid("args", "More than 50 notes need link updates. Review this move in the Flint pane.");
					// Bind confirmation to the source and exact set of rewrites, not just the count.
					const revision = computeContentSha256(
						JSON.stringify([
							machine,
							root,
							fromPath,
							toPath,
							kind,
							fromInfo.size,
							fromInfo.mtimeMs,
							plan.changes
								.map((change) => [
									change.path,
									computeContentSha256(change.original),
									computeContentSha256(change.content),
								])
								.sort(),
						]),
					);
					if (expectedRevision !== undefined && expectedRevision !== revision)
						throw invalid("args", "The rename preview changed. Preview link updates again.");
					const preview = {
						revision,
						machine,
						from: fromPath,
						to: toPath,
						kind,
						changes: plan.changes.map((change) => ({
							path: change.path,
							replacements: change.replacements,
							samples: [...change.samples],
						})),
						skipped: [] as { path: string; reason: string }[],
						totalReplacements: plan.totalReplacements,
						truncated: pooled.index.truncated,
						applied: false,
					};
					if (planOnly) return preview;
					if (updateLinks && pooled.index.truncated) {
						throw invalid(
							"args",
							"The vault index is truncated, so link updating would be incomplete. Rename refused; nothing was changed.",
						);
					}

					const locks = [`${machineHost.env.id}\0${fromPath}`, `${machineHost.env.id}\0${toPath}`];
					for (const lock of locks) {
						if (isSaving(lock)) throw invalid("args", "A write is already in progress for this file. Try again.");
					}
					for (const lock of locks) saving.add(lock);
					const skipped: { path: string; reason: string }[] = [];
					try {
						const parent = parentPath(toPath)!;
						const made = await env.createDir(parent, { recursive: true }, callCtx);
						if (!made.ok) throw invalid("args", made.error.message);
						const source = await inspectVaultEntry(env, root, fromPath, callCtx);
						if (source.info?.kind !== fromInfo.kind) throw invalid("args", "The source changed. Try again.");
						await checkDestination();
						let renamed = await env.renameFile(fromPath, toPath, callCtx);
						// Only cross-device moves warrant a copy. Never fall back on a permission or collision error.
						if (!renamed.ok && kind === "file" && /\bEXDEV\b|cross-device/i.test(renamed.error.message)) {
							const snapshot = await readFlintSnapshot(env, fromPath, callCtx);
							if (snapshot) {
								await prepareTarget(machineHost, root, toPath, false, callCtx);
								const written = await env.writeFile(toPath, snapshot.bytes, callCtx);
								if (!written.ok) throw invalid("args", written.error.message);
								const verify = await readFlintSnapshot(env, toPath, callCtx);
								const original = await readFlintSnapshot(env, fromPath, callCtx);
								const hash = computeContentSha256(snapshot.bytes);
								if (
									!verify ||
									!original ||
									computeContentSha256(verify.bytes) !== hash ||
									computeContentSha256(original.bytes) !== hash
								)
									throw invalid("args", "File changed during copy. Both paths were left in place.");
								renamed = await env.remove(fromPath, { force: false }, callCtx);
								if (!renamed.ok)
									throw invalid("args", `Copied, but removing the original failed: ${renamed.error.message}`);
							}
						}
						if (!renamed.ok) throw invalid("args", `Failed to rename "${fromPath}": ${renamed.error.message}`);

						// Apply link rewrites, each re-read and hash-checked so an
						// external edit mid-operation is skipped, never clobbered.
						for (const change of plan.changes) {
							const effectivePath = mapPath(change.path) ?? change.path;
							const lock = `${machineHost.env.id}\0${effectivePath}`;
							const owned = locks.some((held) => lock === held || lock.startsWith(`${held}/`));
							if (!owned && isSaving(lock)) {
								skipped.push({ path: change.path, reason: "A save was already in progress." });
								continue;
							}
							if (!owned) saving.add(lock);
							try {
								const { info } = await inspectVaultEntry(env, root, effectivePath, callCtx);
								const current = info?.kind === "file" && (await readFlintSnapshot(env, effectivePath, callCtx));

								if (!current || computeContentSha256(current.bytes) !== computeContentSha256(change.original)) {
									skipped.push({ path: change.path, reason: "Changed on disk during rename." });
									continue;
								}
								const bytes = new TextEncoder().encode(change.content);
								if (bytes.byteLength > FLINT_MAX_BYTES)
									throw invalid("args", "Updated note would exceed 4 MiB.");
								const written = await env.writeFile(effectivePath, bytes, callCtx);
								if (!written.ok) skipped.push({ path: change.path, reason: written.error.message });
							} catch (err) {
								skipped.push({
									path: change.path,
									reason: err instanceof Error ? err.message : String(err),
								});
							} finally {
								if (!owned) saving.delete(lock);
							}
						}
					} finally {
						for (const lock of locks) saving.delete(lock);
						markIndexesDirty(machine, fromPath, toPath, ...plan.changes.map(({ path }) => path));
					}
					return { ...preview, skipped, applied: true };
				},

				deleteEntry: async (
					{ workspace, machine: explicitMachine, folder, exactFolder, path, mode, recursive },
					callCtx,
				) => {
					const caller = personCaller(callCtx);
					const { machine, reach, machineHost, root } = await getVault(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{ exactFolder },
					);
					requireUse(reach);
					const { path: resolvedPath, info } = await inspectVaultEntry(machineHost.env, root, path, callCtx);
					if (!info) throw invalid("args", "The entry no longer exists.");
					if (info.kind === "directory" && !recursive)
						throw invalid("args", "Deleting a folder needs explicit recursive confirmation.");
					const lock = `${machineHost.env.id}\0${resolvedPath}`;
					if (isSaving(lock)) throw invalid("args", "A write is already in progress for this file. Try again.");
					saving.add(lock);
					try {
						if (mode === "trash") {
							const { path: trashDir } = await inspectVaultEntry(machineHost.env, root, ".trash", callCtx);
							const made = await machineHost.env.createDir(trashDir, { recursive: true }, callCtx);
							if (!made.ok) throw invalid("args", made.error.message);
							const listed = await machineHost.env.listDir(trashDir, callCtx);
							if (!listed.ok) throw invalid("args", listed.error.message);
							const taken = new Set(listed.value.map((entry) => entry.name));
							const name = uniqueFileName(resolvedPath.split("/").at(-1) ?? "note", taken);
							const trashedTo = `${trashDir}/${name}`;
							const destLock = `${machineHost.env.id}\0${trashedTo}`;
							if (isSaving(destLock)) throw invalid("args", "Trash is busy. Try again.");
							saving.add(destLock);
							try {
								await prepareTarget(machineHost, root, trashedTo, false, callCtx);
								const moved = await machineHost.env.renameFile(resolvedPath, trashedTo, callCtx);
								if (!moved.ok)
									throw invalid("args", `Failed to trash "${resolvedPath}": ${moved.error.message}`);
							} finally {
								saving.delete(destLock);
							}
							return { machine, path: resolvedPath, trashedTo };
						}
						const removed = await machineHost.env.remove(
							resolvedPath,
							{ recursive: info.kind === "directory", force: false },
							callCtx,
						);
						if (!removed.ok)
							throw invalid("args", `Failed to delete "${resolvedPath}": ${removed.error.message}`);
						return { machine, path: resolvedPath };
					} finally {
						saving.delete(lock);
						markIndexesDirty(machine, resolvedPath);
					}
				},

				createFolder: async ({ workspace, machine: explicitMachine, folder, exactFolder, path }, callCtx) => {
					const caller = personCaller(callCtx);
					const { machine, reach, machineHost, root } = await getVault(
						workspace,
						explicitMachine,
						folder,
						caller,
						callCtx,
						{ exactFolder },
					);
					requireUse(reach);
					const { path: resolvedPath, info } = await inspectVaultEntry(machineHost.env, root, path, callCtx);
					if (info) throw invalid("args", `"${resolvedPath}" already exists.`);
					const created = await machineHost.env.createDir(resolvedPath, { recursive: true }, callCtx);
					if (!created.ok) throw invalid("args", `Failed to create folder: ${created.error.message}`);
					markIndexesDirty(machine, resolvedPath);
					return { machine, path: resolvedPath };
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal !== undefined ? constant(allow({})) : constant(deny("rcarmo.flint: authentication required")),
		},
	);
});
