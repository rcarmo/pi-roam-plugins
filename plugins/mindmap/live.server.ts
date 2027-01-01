import {
	allow,
	arr,
	BACKGROUND_CONTEXT,
	Caller,
	type Context,
	type Ctx,
	callerKeyOf,
	checkValue,
	constant,
	deny,
	event,
	type FacetHost,
	forbidden,
	int,
	invalid,
	isFullPath,
	method,
	nul,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	pathBelow,
	SessionId,
	type Static,
	str,
	until,
	uuidv7,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import {
	foldersNow,
	PlaceFoldersOf,
	placeAccess,
	placeReachNow,
	reachablePath,
} from "@earendil-works/pi-roam/v1/server/files";
import { readRevisionText } from "../../shared/file-revision/server.ts";
import {
	diffMindmapDocuments,
	isMindmapPath,
	MINDMAP_MAX_BYTES,
	type MindmapActor,
	type MindmapChangeRecord,
	MindmapChangeRecordSchema,
	type MindmapDiff,
	type MindmapDocument,
	MindmapGuidance,
	type MindmapGuide,
	MindmapGuideSchema,
	type MindmapLook,
	MindmapLookSchema,
	type MindmapMotion,
	MindmapMotionSchema,
	MindmapRoom,
	type MindmapRoomStateSnapshot,
	MindmapRoomStateSnapshotSchema,
	MindmapTabIdSchema,
	type MindmapViewer,
	MindmapViewerSchema,
	parseMindmapYaml,
} from "./contract.ts";
import { collectNodeIds } from "./mindmap-model.ts";
import { mindmapPlugin } from "./plugin.ts";
import { assertWorkerToolPolicy } from "./policy.server.ts";

export const VIEW_TTL_MS = 30_000;
export const GUIDE_TTL_MS = 5 * 60_000;
export const ROOM_LINGER_MS = 5 * 60_000;
export const MOTION_PER_SECOND = 60;
export const MAX_ROOM_ACTIVITY = 40;
const GUIDE_TAB = "guide";
const STAGE_PREFIX = "guide-";
const STAGE_TTL_MS = 30_000;

export function createMotionBudget(): (who: Caller) => boolean {
	const spent = new Map<string, { second: number; count: number }>();
	return (who) => {
		const nowSec = Math.floor(Date.now() / 1000);
		for (const [k, row] of spent) {
			if (row.second !== nowSec) spent.delete(k);
		}
		const key = callerKeyOf(who);
		const entry = spent.get(key) ?? { second: nowSec, count: 0 };
		entry.count += 1;
		spent.set(key, entry);
		return entry.count <= MOTION_PER_SECOND;
	};
}

export class MindmapViews {
	private readonly rows = new Map<string, { view: MindmapViewer; until: number }>();

	private key(by: Caller, tab: string): string {
		return JSON.stringify([callerKeyOf(by), tab]);
	}

	list(currentRevision?: string): MindmapViewer[] {
		const out: MindmapViewer[] = [];
		for (const { view } of this.rows.values()) {
			if (view.tab === GUIDE_TAB && currentRevision !== undefined && view.revision !== currentRevision) {
				continue;
			}
			out.push(view);
		}
		return out;
	}

	nextExpiry(): number {
		let next = Number.POSITIVE_INFINITY;
		for (const row of this.rows.values()) {
			next = Math.min(next, row.until);
		}
		return next;
	}

	expire(now: number, currentRevision?: string): boolean {
		let changed = false;
		for (const [k, row] of this.rows) {
			const staleGuide =
				row.view.tab === GUIDE_TAB && currentRevision !== undefined && row.view.revision !== currentRevision;
			if (row.until <= now || staleGuide) {
				this.rows.delete(k);
				changed = true;
			}
		}
		return changed;
	}

	private put(view: MindmapViewer, now: number, ttl: number): void {
		const k = this.key(view.by, view.tab);
		if (!this.rows.has(k)) {
			this.expire(now);
			const callerKey = callerKeyOf(view.by);
			const callerCount = [...this.rows.values()].filter((r) => callerKeyOf(r.view.by) === callerKey).length;
			if (this.rows.size >= 128 || callerCount >= 12) {
				throw invalid("args", "Close another mind map view before opening more tabs.");
			}
		}
		this.rows.set(k, { view, until: now + ttl });
	}

	look(by: Caller, name: string, look: MindmapLook, now: number): void {
		if (look.tab === GUIDE_TAB) {
			throw invalid("args", "Reserved mind map tab identifier.");
		}
		this.put({ ...look, by, name }, now, VIEW_TTL_MS);
	}

	leave(by: Caller, tab: string): boolean {
		return this.rows.delete(this.key(by, tab));
	}

	leaveAllForCaller(callerKey: string): boolean {
		let removed = false;
		for (const [k, row] of this.rows) {
			if (callerKeyOf(row.view.by) === callerKey) {
				this.rows.delete(k);
				removed = true;
			}
		}
		return removed;
	}

	guide(by: Caller, name: string, guide: MindmapGuide, now: number): void {
		if (guide.clear) {
			this.leave(by, GUIDE_TAB);
			return;
		}
		const k = this.key(by, GUIDE_TAB);
		const existing = this.rows.get(k);
		const prev =
			existing && existing.until > now && existing.view.revision === guide.revision ? existing.view : undefined;

		const point = guide.point !== undefined ? guide.point : (prev?.point ?? null);
		const selectedNodeId = guide.selectedNodeId !== undefined ? guide.selectedNodeId : (prev?.selectedNodeId ?? null);
		const highlights = guide.highlights !== undefined ? guide.highlights : (prev?.highlights ?? []);
		const highlightedLinks = guide.highlightedLinks !== undefined ? guide.highlightedLinks : prev?.highlightedLinks;
		const callouts = guide.callouts !== undefined ? guide.callouts : (prev?.callouts ?? []);

		if (
			point === null &&
			selectedNodeId === null &&
			highlights.length === 0 &&
			(!highlightedLinks || highlightedLinks.length === 0) &&
			callouts.length === 0
		) {
			this.leave(by, GUIDE_TAB);
			return;
		}

		// Re-insert so the most recent active guide renders last.
		this.leave(by, GUIDE_TAB);
		this.put(
			{
				by,
				name,
				tab: GUIDE_TAB,
				guideId: uuidv7(),
				revision: guide.revision,
				cursor: null,
				viewport: null,
				selectedNodeId,
				point,
				highlights,
				...(highlightedLinks ? { highlightedLinks } : {}),
				...(callouts.length > 0 ? { callouts } : {}),
			},
			now,
			GUIDE_TTL_MS,
		);
	}
}

export interface CommitBroadcast {
	readonly originWorkspace: WorkspaceId | null;
	readonly actor: MindmapActor;
	readonly summary?: string | undefined;
	readonly snapshot: NonNullable<MindmapRoomStateSnapshot>;
	readonly parsedDoc: MindmapDocument | null;
	readonly diff?: MindmapDiff | undefined;
	readonly previousRevision?: string | undefined;
	readonly idRemaps?: readonly { readonly from: string; readonly to: string }[] | undefined;
}

// A positional shorthand ID is not a durable identity across externally supplied YAML revisions.
function diffWithoutLineage(before: MindmapDocument | null, after: MindmapDocument): MindmapDiff | undefined {
	if (before?.format?.hasImplicitIds || after.format?.hasImplicitIds) return undefined;
	return diffMindmapDocuments(before, after);
}

type HostResolver = (ctx: Context) => Promise<MachineHost | undefined>;

type HubListener = (event: {
	readonly snapshot: MindmapRoomStateSnapshot;
	readonly document: MindmapDocument | null;
	readonly commit?: CommitBroadcast | undefined;
}) => void;

interface FileHubEntry {
	readonly key: string;
	readonly machine: MachineId;
	readonly path: string;
	snapshot: MindmapRoomStateSnapshot;
	lastValidDoc: MindmapDocument | null;
	generation: number;
	writes: number;
	starting: Promise<void> | null;
	readonly listeners: Map<HubListener, HostResolver>;
	watchOwner: HubListener | null;
	watchEnv: MachineHost["env"] | null;
	avoidOwner: HubListener | null;
	retry: ReturnType<typeof setTimeout> | null;
	backoff: number;
	watcher: { stop(ctx: Context): Promise<void> } | null;
	watchAbort: AbortController | null;
	debounceTimer: ReturnType<typeof setTimeout> | null;
	idleTimer: ReturnType<typeof setTimeout> | null;
	refreshing: boolean;
	pendingRefresh: boolean;
}

/**
 * Shared in-process file hub keyed by `(machine, canonicalPath)`.
 * Uses `ExecutionEnv.watch` strictly as an invalidation signal to re-read via `readRevisionText`;
 * never uses watcher events for authorization or actor attribution.
 */
export class MindmapLiveCoordinator {
	private readonly hubs = new Map<string, FileHubEntry>();
	private closed = false;

	private hubKey(machine: MachineId, canonicalPath: string): string {
		return `${machine}\0${canonicalPath}`;
	}

	/** Serialize watcher invalidation with the write's actor attribution, not file I/O itself. */
	beginWrite(machine: MachineId, path: string): () => void {
		const entry = this.hubs.get(this.hubKey(machine, path));
		if (!entry) return () => {};
		entry.generation += 1;
		entry.writes += 1;
		return () => {
			entry.writes -= 1;
			if (entry.writes === 0 && entry.pendingRefresh && !this.closed) void this.refreshFromDisk(entry, true);
		};
	}

	recordCommittedWrite(args: {
		readonly machine: MachineId;
		readonly path: string;
		readonly size: number;
		readonly mtimeMs: number;
		readonly revision: string;
		readonly parsedDoc: MindmapDocument;
		readonly previousDoc: MindmapDocument;
		readonly diff?: MindmapDiff | undefined;
		readonly previousRevision: string;
		readonly idRemaps?: CommitBroadcast["idRemaps"];
		readonly originWorkspace: WorkspaceId;
		readonly actor: MindmapActor;
		readonly summary?: string | undefined;
	}): void {
		const key = this.hubKey(args.machine, args.path);
		const entry = this.hubs.get(key);
		const nextSnapshot: NonNullable<MindmapRoomStateSnapshot> = {
			machine: args.machine,
			path: args.path,
			size: args.size,
			mtimeMs: args.mtimeMs,
			revision: args.revision,
			valid: true,
			diagnostics: [],
		};

		if (!entry) return;

		const previousRevision = args.previousRevision;
		const diff = args.diff ?? diffWithoutLineage(args.previousDoc, args.parsedDoc);
		entry.generation += 1;
		entry.snapshot = nextSnapshot;
		entry.lastValidDoc = args.parsedDoc;

		const commit: CommitBroadcast = {
			originWorkspace: args.originWorkspace,
			actor: args.actor,
			...(args.summary ? { summary: args.summary } : {}),
			snapshot: nextSnapshot,
			parsedDoc: args.parsedDoc,
			diff,
			idRemaps: args.idRemaps,
			...(previousRevision ? { previousRevision } : {}),
		};
		for (const listener of entry.listeners.keys()) {
			listener({
				snapshot: nextSnapshot,
				document: args.parsedDoc,
				...(previousRevision !== args.revision ? { commit } : {}),
			});
		}
	}

	async subscribe(options: {
		readonly workspace: WorkspaceId;
		readonly machine: MachineId;
		readonly path: string;
		readonly resolveHost: HostResolver;
		readonly listener: HubListener;
		readonly ctx: Context;
	}): Promise<{
		readonly initial: MindmapRoomStateSnapshot;
		readonly document: MindmapDocument | null;
		readonly unsubscribe: () => void;
	}> {
		const key = this.hubKey(options.machine, options.path);
		let entry = this.hubs.get(key);
		if (!entry) {
			entry = {
				key,
				machine: options.machine,
				path: options.path,
				snapshot: null,
				lastValidDoc: null,
				generation: 0,
				writes: 0,
				starting: null,
				listeners: new Map(),
				watchOwner: null,
				watchEnv: null,
				avoidOwner: null,
				retry: null,
				backoff: 250,
				watcher: null,
				watchAbort: null,
				debounceTimer: null,
				idleTimer: null,
				refreshing: false,
				pendingRefresh: false,
			};
			this.hubs.set(key, entry);
		}

		if (entry.idleTimer !== null) {
			clearTimeout(entry.idleTimer);
			entry.idleTimer = null;
		}
		entry.listeners.set(options.listener, options.resolveHost);
		// Initial read follows watch installation; a second subscription shares the opening work.
		await this.ensureWatch(entry, options.ctx);

		const hubEntry = entry;
		return {
			initial: hubEntry.snapshot,
			document: hubEntry.snapshot?.valid ? hubEntry.lastValidDoc : null,
			unsubscribe: () => {
				hubEntry.listeners.delete(options.listener);
				if (hubEntry.avoidOwner === options.listener) hubEntry.avoidOwner = null;
				if (hubEntry.watchOwner === options.listener) {
					this.stopWatcher(hubEntry);
					this.scheduleRetry(hubEntry, true);
				}
				if (hubEntry.listeners.size === 0 && !this.closed) {
					hubEntry.idleTimer = setTimeout(() => {
						if (hubEntry.listeners.size === 0) {
							this.teardownEntry(hubEntry);
						}
					}, 15_000);
				}
			},
		};
	}

	private async resolveActiveHost(
		entry: FileHubEntry,
		ctx: Context,
	): Promise<{ owner: HubListener; host: MachineHost } | undefined> {
		const resolvers = [...entry.listeners];
		const preferred = resolvers.findIndex(([listener]) => listener === entry.watchOwner);
		if (preferred > 0) resolvers.unshift(...resolvers.splice(preferred, 1));
		if (entry.avoidOwner && !entry.watchOwner) {
			const i = resolvers.findIndex(([listener]) => listener === entry.avoidOwner);
			if (i !== -1) resolvers.push(...resolvers.splice(i, 1));
		}
		for (const [owner, resolve] of resolvers) {
			if (ctx.abortSignal?.aborted || this.closed) return undefined;
			const host = await resolve(ctx).catch(() => undefined);
			if (host && entry.listeners.has(owner)) return { owner, host };
		}
		return undefined;
	}

	private stopWatcher(entry: FileHubEntry): void {
		const watcher = entry.watcher;
		entry.watcher = null;
		entry.watchOwner = null;
		entry.watchEnv = null;
		entry.watchAbort?.abort();
		entry.watchAbort = null;
		if (watcher) void watcher.stop(BACKGROUND_CONTEXT).catch(() => {});
	}

	private scheduleRetry(entry: FileHubEntry, immediate = false): void {
		if (entry.retry || this.closed || entry.listeners.size === 0) return;
		entry.retry = setTimeout(
			() => {
				entry.retry = null;
				void this.ensureWatch(entry, BACKGROUND_CONTEXT);
			},
			immediate ? 0 : entry.backoff,
		);
		entry.retry.unref?.();
		entry.backoff = Math.min(8_000, entry.backoff * 2);
	}

	private async ensureWatch(entry: FileHubEntry, ctx: Context): Promise<void> {
		if (entry.watcher || this.closed || entry.listeners.size === 0) return;
		entry.starting ??= this.startWatch(entry, ctx).finally(() => {
			entry.starting = null;
			if (!entry.watcher) this.scheduleRetry(entry);
		});
		await entry.starting;
	}

	private async startWatch(entry: FileHubEntry, ctx: Context): Promise<void> {
		try {
			const selected = await this.resolveActiveHost(
				entry,
				withAbortSignal(
					ctx.abortSignal
						? AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(5_000)])
						: AbortSignal.timeout(5_000),
					ctx,
				),
			);
			if (selected && !this.closed) {
				const watchAbort = new AbortController();
				entry.watchAbort = watchAbort;
				entry.watchOwner = selected.owner;
				entry.watchEnv = selected.host.env;
				const watchRes = await selected.host.env.watch(
					[{ path: entry.path }],
					(change) => {
						if (this.closed || watchAbort.signal.aborted) return;
						if (change.kind === "failed") {
							entry.avoidOwner = selected.owner;
							this.stopWatcher(entry);
							this.scheduleRetry(entry);
							return;
						}
						if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
						entry.debounceTimer = setTimeout(() => {
							entry.debounceTimer = null;
							void this.refreshFromDisk(entry, true);
						}, 100);
					},
					withAbortSignal(watchAbort.signal, BACKGROUND_CONTEXT),
				);
				if (watchRes.ok) {
					if (this.closed || watchAbort.signal.aborted || !entry.listeners.has(selected.owner)) {
						await watchRes.value.stop(BACKGROUND_CONTEXT).catch(() => {});
					} else {
						entry.watcher = watchRes.value;
						if (entry.avoidOwner === selected.owner) entry.avoidOwner = null;
						entry.backoff = 250;
					}
				} else {
					entry.avoidOwner = selected.owner;
					this.stopWatcher(entry);
				}
			}
		} catch {
			entry.avoidOwner = entry.watchOwner;
			this.stopWatcher(entry);
			// Environments without a watcher still re-read on the bounded retry interval.
		}
		await this.refreshFromDisk(entry, entry.snapshot !== null || entry.lastValidDoc !== null);
	}

	private invalidate(entry: FileHubEntry): void {
		if (entry.snapshot === null) return;
		entry.snapshot = null;
		for (const listener of entry.listeners.keys()) listener({ snapshot: null, document: null });
	}

	private async refreshFromDisk(entry: FileHubEntry, emitExternalActivity: boolean): Promise<void> {
		if (this.closed || entry.listeners.size === 0) return;
		if (entry.refreshing || entry.writes > 0) {
			entry.pendingRefresh = true;
			return;
		}
		entry.refreshing = true;
		try {
			do {
				entry.pendingRefresh = false;
				const generation = entry.generation;
				const ctx = withAbortSignal(AbortSignal.timeout(5_000), BACKGROUND_CONTEXT);
				const selected = await this.resolveActiveHost(entry, ctx);
				if (this.closed || entry.listeners.size === 0) return;
				if (!selected) {
					if (generation === entry.generation && entry.writes === 0) this.invalidate(entry);
					this.stopWatcher(entry);
					this.scheduleRetry(entry);
					return;
				}
				const machineHost = selected.host;
				if (entry.watchOwner && (selected.owner !== entry.watchOwner || entry.watchEnv !== machineHost.env)) {
					this.stopWatcher(entry);
					this.scheduleRetry(entry, true);
				}

				// Verify canonical path has not been swapped for a symlink pointing elsewhere.
				const canon = await machineHost.env.canonicalPath(entry.path, ctx).catch(() => undefined);
				if (generation !== entry.generation || entry.writes > 0) {
					entry.pendingRefresh = true;
					continue;
				}
				if (!canon || !canon.ok || canon.value !== entry.path) {
					this.invalidate(entry);
					continue;
				}

				const snap = await readRevisionText(machineHost.env, entry.path, MINDMAP_MAX_BYTES, ctx).catch(
					() => undefined,
				);
				if (generation !== entry.generation || entry.writes > 0) {
					entry.pendingRefresh = true;
					continue;
				}
				const current = await this.resolveActiveHost(entry, ctx);
				const resolved = await current?.host.env.canonicalPath(entry.path, ctx).catch(() => undefined);
				if (generation !== entry.generation || entry.writes > 0) {
					entry.pendingRefresh = true;
					continue;
				}
				if (!current || current.host.env !== machineHost.env || !resolved?.ok || resolved.value !== entry.path) {
					this.invalidate(entry);
					this.stopWatcher(entry);
					this.scheduleRetry(entry);
					return;
				}

				if (!snap) {
					this.invalidate(entry);
					continue;
				}

				if (entry.snapshot?.revision === snap.revision) {
					continue;
				}

				const parsed = parseMindmapYaml(snap.content);
				const nextSnapshot: NonNullable<MindmapRoomStateSnapshot> = {
					machine: entry.machine,
					path: entry.path,
					size: snap.size,
					mtimeMs: snap.mtimeMs,
					revision: snap.revision,
					valid: parsed.ok,
					diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
				};

				const previousRevision = entry.snapshot?.revision;
				const prevValidDoc = entry.lastValidDoc;

				entry.snapshot = nextSnapshot;
				if (parsed.ok) {
					entry.lastValidDoc = parsed.document;
				}

				if (emitExternalActivity) {
					const diff = parsed.ok ? diffWithoutLineage(prevValidDoc, parsed.document) : undefined;
					const externalCommit: CommitBroadcast = {
						originWorkspace: null,
						actor: {
							kind: "external",
							identity: "external",
							name: "External file update",
						},
						snapshot: nextSnapshot,
						parsedDoc: parsed.ok ? parsed.document : null,
						...(diff ? { diff } : {}),
						...(previousRevision ? { previousRevision } : {}),
					};
					for (const listener of entry.listeners.keys()) {
						listener({ snapshot: nextSnapshot, document: externalCommit.parsedDoc, commit: externalCommit });
					}
				} else {
					for (const listener of entry.listeners.keys()) {
						listener({ snapshot: nextSnapshot, document: parsed.ok ? parsed.document : null });
					}
				}
			} while (entry.pendingRefresh && entry.writes === 0 && !this.closed);
		} finally {
			entry.refreshing = false;
		}
	}

	private teardownEntry(entry: FileHubEntry): void {
		this.hubs.delete(entry.key);
		if (entry.debounceTimer !== null) {
			clearTimeout(entry.debounceTimer);
			entry.debounceTimer = null;
		}
		if (entry.idleTimer !== null) {
			clearTimeout(entry.idleTimer);
			entry.idleTimer = null;
		}
		if (entry.retry) clearTimeout(entry.retry);
		entry.retry = null;
		this.stopWatcher(entry);
		entry.listeners.clear();
	}

	closeAll(): void {
		this.closed = true;
		for (const entry of [...this.hubs.values()]) {
			this.teardownEntry(entry);
		}
	}
}

const identitySchema = { by: Caller, name: str({ max: 120 }) };
const guideOrderSchema = obj({ seq: int({ min: 1 }), until: num({ min: 0 }) });
type GuideOrder = Static<typeof guideOrderSchema>;
const LiveRoom = mindmapPlugin.local("live-room", {
	version: 1,
	params: { workspace: WorkspaceId, machine: MachineId, path: str() },
	members: {
		snapshot: MindmapRoomStateSnapshotSchema,
		here: arr(MindmapViewerSchema),
		activity: arr(MindmapChangeRecordSchema),
		motion: event(MindmapMotionSchema),
		look: method(obj({ ...identitySchema, look: MindmapLookSchema }), nul()),
		leave: method(obj({ ...identitySchema, tab: MindmapTabIdSchema }), nul()),
		point: method(MindmapMotionSchema, nul()),
		stageGuide: method(obj({ ...identitySchema, revision: str(), order: guideOrderSchema }), MindmapTabIdSchema),
		abandonStage: method(obj({ ...identitySchema, tab: MindmapTabIdSchema }), nul()),
		guide: method(obj({ ...identitySchema, guide: MindmapGuideSchema, order: opt(guideOrderSchema) }), nul()),
	},
});

export function serveMindmapRooms(host: FacetHost<PiRoamPrincipal>, coordinator: MindmapLiveCoordinator): void {
	// Number requests on entry, before asynchronously checking live permissions. Only an authorised
	// request can advance its room/actor watermark, so a denied request cannot displace a guide.
	let nextGuideSeq = 0;
	const guideOrder = (): GuideOrder => ({ seq: ++nextGuideSeq, until: performance.now() + STAGE_TTL_MS });
	const tickets = new Map<string, { workspace: WorkspaceId; order: GuideOrder }>();
	function requireTicketCaller(workspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) {
		if (ctx.principal?.kind !== "worker" || ctx.principal.session !== workspace)
			throw forbidden("Mind map guidance requires its own session worker.");
	}
	function takeGuideOrder(workspace: WorkspaceId, request: string | undefined, ctx: Ctx<PiRoamPrincipal>): GuideOrder {
		if (!request) return guideOrder();
		requireTicketCaller(workspace, ctx);
		const ticket = tickets.get(request);
		if (ticket?.workspace !== workspace || ticket.order.until <= performance.now())
			throw invalid("args", "Mind map guidance request is unavailable or expired.");
		tickets.delete(request);
		return ticket.order;
	}
	host.serve(
		MindmapGuidance,
		({ workspace }, _principal, _grant, self) => {
			const things = self.get(Things, {});
			return {
				reserve: async (_args, ctx) => {
					requireTicketCaller(workspace, ctx);
					const order = guideOrder();
					await assertWorkerToolPolicy(things, workspace, "guide", false, ctx);
					ctx.abortSignal?.throwIfAborted();
					const now = performance.now();
					let sessionCount = 0;
					for (const [request, entry] of tickets) {
						if (entry.order.until <= now) tickets.delete(request);
						else if (entry.workspace === workspace) sessionCount++;
					}
					if (order.until <= now) throw invalid("args", "Mind map guidance request expired.");
					if (sessionCount >= 32 || tickets.size >= 1024)
						throw invalid("args", "Too many pending Mindmap guidance requests.");
					const request = uuidv7();
					tickets.set(request, { workspace, order });
					return request;
				},
				discard: async ({ request }, ctx) => {
					requireTicketCaller(workspace, ctx);
					if (tickets.get(request)?.workspace === workspace) tickets.delete(request);
					return null;
				},
			};
		},
		{
			admit: ({ workspace }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === workspace
						? allow({})
						: deny("Mind map guidance requires its own session worker."),
				),
		},
	);

	host.serve(
		LiveRoom,
		({ workspace, machine, path }, self) => {
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);

			const views = new MindmapViews();
			const snapshotState = self.writable<MindmapRoomStateSnapshot>(null);
			const hereState = self.writable<MindmapViewer[]>([]);
			const activityState = self.writable<MindmapChangeRecord[]>([]);
			const motionEvents = self.events<MindmapMotion>();
			const budget = createMotionBudget();
			// Do not rebroadcast arbitrary clears: only an emitted stream on that revision can be cleared.
			const streams = new Map<string, string>();

			const stages = new Map<string, { by: Caller; name: string; tab: string; revision: string; until: number }>();
			const guideOrders = new Map<string, GuideOrder>();
			function acceptGuideOrder(by: Caller, order: GuideOrder) {
				const now = performance.now();
				const key = callerKeyOf(by);
				for (const [actor, prior] of guideOrders) if (prior.until <= now) guideOrders.delete(actor);
				if (order.until <= now || order.seq <= (guideOrders.get(key)?.seq ?? 0))
					throw invalid("args", "Mind map guidance was replaced, cleared or expired.");
				if (guideOrders.size >= 128 && !guideOrders.has(key))
					throw invalid("args", "Too many active guidance requests.");
				guideOrders.set(key, order);
			}
			function checkStage(by: Caller, tab: string, revision: string) {
				const pending = stages.get(callerKeyOf(by));
				if (pending?.tab !== tab || pending.revision !== revision || pending.until <= performance.now())
					throw invalid("args", "Mind map guidance was replaced, cleared or expired.");
			}
			const stageStream = (by: Caller, tab: string) => JSON.stringify([callerKeyOf(by), tab]);

			function abandonStage(by: Caller, name: string, tab: string) {
				const key = callerKeyOf(by);
				const staged = stages.get(key);
				if (staged?.tab !== tab) return;
				stages.delete(key);
				views.leave(by, tab);
				if (streams.delete(stageStream(by, tab)))
					motionEvents.emit({ who: by, name, tab, revision: staged.revision, at: null });
				publishViews();
			}

			let changeSeq = 0;
			let flushTimer: ReturnType<typeof setTimeout> | undefined;
			let expiryTimer: ReturnType<typeof setTimeout> | undefined;
			let unsubscribeHub: (() => void) | undefined;
			let nodeIds = new Set<string>();
			let edgeIds = new Set<string>();
			const refreshIds = (doc: MindmapDocument | null) => {
				nodeIds = doc ? collectNodeIds(doc.root) : new Set();
				edgeIds = new Set(doc?.links.map(({ from, to }) => JSON.stringify([from, to])));
			};

			function validateReferences(value: Partial<MindmapLook> | MindmapGuide): void {
				const snap = snapshotState.value;
				if (!snap?.valid || snap.revision !== value.revision) {
					throw invalid(
						"args",
						"Mind map revision changed; read the latest map before guiding or publishing a view.",
					);
				}
				for (const id of [
					value.selectedNodeId,
					value.point,
					...(value.highlights ?? []),
					...(value.callouts?.map((c) => c.nodeId) ?? []),
					...("cursor" in value ? [value.cursor?.nodeId] : []),
				]) {
					if (id != null && !nodeIds.has(id)) throw invalid("args", `Unknown mind map node "${id}".`);
				}
				for (const { from, to } of value.highlightedLinks ?? []) {
					if (!edgeIds.has(JSON.stringify([from, to])))
						throw invalid("args", "A highlighted cross-reference does not exist on this revision.");
				}
			}

			function publishViews(): void {
				clearTimeout(flushTimer);
				flushTimer = undefined;
				clearTimeout(expiryTimer);
				const now = Date.now();
				const curRev = snapshotState.value?.revision;
				views.expire(now, curRev);
				hereState.set(views.list(curRev));
				const next = views.nextExpiry();
				if (Number.isFinite(next)) {
					expiryTimer = setTimeout(publishViews, Math.max(10, next - now));
				}
			}

			function activityLink({ from, to, label }: NonNullable<MindmapDiff["addedLinks"][number]>) {
				return { from, to, ...(label !== undefined ? { label: label.slice(0, 1_024) } : {}) };
			}

			function appendActivity(commit: CommitBroadcast): void {
				const sameWorkspace = commit.originWorkspace !== null && commit.originWorkspace === workspace;
				const actor: MindmapActor = sameWorkspace
					? commit.actor
					: {
							kind: "external",
							identity: "external",
							name: "External file update",
						};
				const diff = commit.diff;
				const capped = <T>(items: readonly T[]) => items.slice(0, 128);
				changeSeq += 1;
				const record: MindmapChangeRecord = {
					id: uuidv7(),
					seq: changeSeq,
					revision: commit.snapshot.revision,
					...(commit.previousRevision ? { previousRevision: commit.previousRevision } : {}),
					...(sameWorkspace && commit.idRemaps ? { idRemaps: [...commit.idRemaps] } : {}),
					at: Date.now(),
					actor,
					summary: (sameWorkspace && commit.summary) || diff?.summary || "Updated mind map",
					addedNodeIds: diff ? capped(diff.addedNodeIds) : [],
					updatedNodeIds: diff ? capped(diff.updatedNodeIds) : [],
					movedNodeIds: diff ? capped(diff.movedNodeIds) : [],
					deletedNodes: diff ? capped(diff.deletedNodes).map((d) => ({ ...d })) : [],
					addedLinks: diff ? capped(diff.addedLinks).map(activityLink) : [],
					updatedLinks: diff ? capped(diff.updatedLinks).map(activityLink) : [],
					removedLinks: diff ? capped(diff.removedLinks).map((l) => ({ ...l })) : [],
					...(diff?.layoutChanged ? { layoutChanged: { ...diff.layoutChanged } } : {}),
				};
				const prevList = activityState.value;
				const nextList = [...prevList, record];
				activityState.set(
					nextList.length > MAX_ROOM_ACTIVITY ? nextList.slice(nextList.length - MAX_ROOM_ACTIVITY) : nextList,
				);
			}

			self.open(
				async (openCtx) => {
					const resolveHost = async (ctx: Context) =>
						await reachMachine(things, (keep as { readonly value: MachineKeep }).value, workspace, machine, ctx);

					const sub = await coordinator.subscribe({
						workspace,
						machine,
						path,
						resolveHost,
						ctx: openCtx,
						listener: ({ snapshot, document, commit }) => {
							const prevRev = snapshotState.value?.revision;
							if (prevRev !== snapshot?.revision) refreshIds(document);
							snapshotState.set(snapshot);
							if (commit) {
								appendActivity(commit);
							}
							if (prevRev !== snapshot?.revision) {
								publishViews();
							}
						},
					});
					if (snapshotState.value?.revision !== sub.initial?.revision) refreshIds(sub.document);
					snapshotState.set(sub.initial);
					unsubscribeHub = sub.unsubscribe;
					return null;
				},
				() => {
					clearTimeout(flushTimer);
					clearTimeout(expiryTimer);
					unsubscribeHub?.();
					unsubscribeHub = undefined;
				},
			);

			return {
				snapshot: self.derive([snapshotState], ([snap]) => snap),
				here: self.derive([hereState], ([list]) => [...list]),
				activity: self.derive([activityState], ([items]) => [...items]),
				motion: motionEvents,
				look: async ({ by, name, look }) => {
					if (look.tab.startsWith(STAGE_PREFIX)) checkStage(by, look.tab, look.revision);
					validateReferences(look);
					views.look(by, name, look, Date.now());
					flushTimer ??= setTimeout(publishViews, 80);
					return null;
				},
				leave: async ({ by, name, tab }) => {
					if (tab === GUIDE_TAB)
						throw invalid("args", "The guidance tab is reserved; use the guide method to clear guidance.");
					if (tab.startsWith(STAGE_PREFIX)) abandonStage(by, name, tab);
					if (views.leave(by, tab)) publishViews();
					return null;
				},
				point: async (value) => {
					if (value.at && value.tab.startsWith(STAGE_PREFIX)) checkStage(value.who, value.tab, value.revision);
					if (value.at && (!snapshotState.value?.valid || value.revision !== snapshotState.value.revision))
						throw invalid("args", "Mind map revision changed; refusing stale cursor motion.");
					if (value.at?.nodeId && !nodeIds.has(value.at.nodeId)) {
						throw invalid("args", "The cursor node no longer exists on this mind map.");
					}
					const stream = stageStream(value.who, value.tab);
					if (value.at === null) {
						if (streams.get(stream) === value.revision) {
							streams.delete(stream);
							motionEvents.emit(value);
						}
					} else if (budget(value.who)) {
						streams.delete(stream);
						if (streams.size >= 128) {
							const oldest = streams.keys().next();
							if (!oldest.done) streams.delete(oldest.value);
						}
						streams.set(stream, value.revision);
						motionEvents.emit(value);
					}
					return null;
				},
				stageGuide: async ({ by, name, revision, order }) => {
					validateReferences({ revision });
					acceptGuideOrder(by, order);
					// Expired browsing rows also expire on their own timer. Only keep stage tokens
					// while their actor's ordered request remains eligible to publish.
					for (const value of stages.values())
						if (value.until <= performance.now()) abandonStage(value.by, value.name, value.tab);
					const key = callerKeyOf(by);
					const prior = stages.get(key);
					if (prior) abandonStage(by, name, prior.tab);
					const tab = `${STAGE_PREFIX}${uuidv7()}`;
					stages.set(key, { by, name, tab, revision, until: order.until });
					return tab;
				},
				abandonStage: async ({ by, name, tab }) => {
					abandonStage(by, name, tab);
					return null;
				},
				guide: async ({ by, name, guide, order }) => {
					if (!guide.clear) validateReferences(guide);
					if (guide.stage) checkStage(by, guide.stage, guide.revision);
					else if (order) acceptGuideOrder(by, order);
					else throw invalid("args", "Missing mind map guidance order.");
					const prior = stages.get(callerKeyOf(by));
					if (prior) abandonStage(by, name, prior.tab);
					views.guide(by, name, guide, Date.now());
					publishViews();
					return null;
				},
			};
		},
		{ linger: ROOM_LINGER_MS },
	);

	host.serve(
		MindmapRoom,
		({ workspace, machine, path }, principal, _admitted, self) => {
			const live = self.get(LiveRoom, { workspace, machine, path });
			const things = self.get(Things, {});
			const by = callerOfPrincipal(principal);
			const keep = self.registry(MachineConnections);
			async function checkWorker(ctx: Ctx<PiRoamPrincipal>, tool: "read" | "guide") {
				await assertWorkerToolPolicy(things, workspace, tool, false, ctx);
				const place = await ctx.get(PlaceFoldersOf, { workspace, machine });
				const folders = await foldersNow(place, ctx).finally(() => place.release());
				if (!folders.some((folder) => pathBelow(folder, path) !== undefined))
					throw invalid("args", "Mind map is outside this session's folders.");
				if ((await placeReachNow(things, { workspace, machine }, by, ctx)).kind !== "use")
					throw invalid("args", "Mind map machine Work access was lost.");
				const host = await reachMachine(things, keep.value, workspace, machine, ctx);
				if (!host || (await reachablePath(host, { kind: "read", folders }, workspace, path, ctx)) !== path)
					throw invalid("args", "Mind map canonical target changed.");
				const current = await reachMachine(things, keep.value, workspace, machine, ctx);
				if (!current || current.env !== host.env) throw invalid("args", "Mind map machine connection changed.");
				const nextPlace = await ctx.get(PlaceFoldersOf, { workspace, machine });
				const liveFolders = await foldersNow(nextPlace, ctx).finally(() => nextPlace.release());
				if (!liveFolders.some((folder) => pathBelow(folder, path) !== undefined))
					throw invalid("args", "Mind map is outside this session's folders.");
				await assertWorkerToolPolicy(things, workspace, tool, false, ctx);
				if ((await placeReachNow(things, { workspace, machine }, by, ctx)).kind !== "use")
					throw invalid("args", "Mind map machine Work access was lost.");
				ctx.abortSignal?.throwIfAborted();
			}
			const name = principal.kind === "person" ? principal.name.slice(0, 120) || "Viewer" : "Agent";
			const checkGuidance = async (ctx: Ctx<PiRoamPrincipal>, tab?: string) => {
				if (principal.kind !== "worker") return;
				try {
					await checkWorker(ctx, "guide");
				} catch (err) {
					if (tab?.startsWith(STAGE_PREFIX))
						await live
							.abandonStage({ by, name, tab }, withAbortSignal(AbortSignal.timeout(2_000), BACKGROUND_CONTEXT))
							.catch(() => null);
					throw err;
				}
			};

			return {
				snapshot: () => live.snapshot,
				here: () => live.here,
				activity: () => live.activity,
				motion: () => live.motion,
				inspect: async (_args, ctx) => {
					await checkWorker(ctx, "read");
					const [here, activity] = await Promise.all([
						until(live.here, () => true, ctx),
						until(live.activity, () => true, ctx),
					]);
					await checkWorker(ctx, "read");
					return { here, activity };
				},
				look: async (look, ctx) => {
					await checkGuidance(ctx, look.tab);
					return live.look({ by, name, look }, ctx);
				},
				leave: async ({ tab }, ctx) => live.leave({ by, name, tab }, ctx),
				point: async (point, ctx) => {
					await checkGuidance(ctx, point.tab);
					return live.point({ who: by, name, ...point }, ctx);
				},
				stageGuide: async ({ revision, request }, ctx) => {
					const order = takeGuideOrder(workspace, request, ctx);
					await checkWorker(ctx, "guide");
					return live.stageGuide({ by, name, revision, order }, ctx);
				},
				guide: async ({ request, ...guide }, ctx) => {
					if (request && guide.stage)
						throw invalid("args", "Mind map guidance cannot combine a request and a stage.");
					const order = guide.stage ? undefined : takeGuideOrder(workspace, request, ctx);
					await checkGuidance(ctx, guide.stage);
					return live.guide({ by, name, guide, ...(order ? { order } : {}) }, ctx);
				},
			};
		},
		{
			admit: ({ workspace, machine, path }, principal, self) => {
				const denied = deny("Mindmap room requires access to the session and the canonical mind map file.");
				if (
					(principal.kind !== "person" && principal.kind !== "worker") ||
					!isFullPath(path) ||
					!isMindmapPath(path) ||
					checkValue(SessionId, workspace) !== undefined
				)
					return constant(denied);
				if (principal.kind === "worker" && principal.session !== workspace) return constant(denied);
				const caller = callerOfPrincipal(principal);
				const access = placeAccess({ workspace, machine }, caller, self);
				const folders = self.get(PlaceFoldersOf, { workspace, machine }).folders;
				const sessionAccess = self.get(SessionAccess, {
					session: workspace as SessionId,
					callerKey: callerKeyOf(caller),
				}).answer;
				return self.derive([access, folders, sessionAccess], ([acc, roots, sessionAnswer]) => {
					if (!sessionAnswer?.ticks.includes("read")) return denied;
					const writable = acc.kind === "use";
					if (!writable && (acc.kind !== "read" || !roots.some((folder) => pathBelow(folder, path) !== undefined)))
						return denied;
					if (principal.kind === "worker")
						return writable && roots.some((folder) => pathBelow(folder, path) !== undefined)
							? allow({ writable: false, granted: ["worker"] as const })
							: denied;
					return allow({ writable, granted: writable ? (["read", "edit"] as const) : (["read"] as const) });
				});
			},
		},
	);
}
