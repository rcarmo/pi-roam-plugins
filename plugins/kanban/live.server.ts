import {
	BACKGROUND_CONTEXT,
	type Caller,
	callerKeyOf,
	invalid,
	type PiRoamPrincipal,
	parentPath,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal } from "@earendil-works/pi-roam/v1/server";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import {
	assignRevisionIds,
	type BoardDiffSummary,
	diffKanbanBoards,
	type KanbanActivityEntry,
	type KanbanBoardId,
	type KanbanGuideInput,
	type KanbanLook,
	type KanbanViewer,
	parseKanbanMarkdown,
} from "./contract.ts";

type Source = { revision: string; content: string };
export type Scope =
	| { workspace: WorkspaceId; machine: MachineId; path: string }
	| { workspace: WorkspaceId; board: KanbanBoardId };
const roomKey = (scope: Scope) =>
	"board" in scope
		? JSON.stringify(["thing", scope.workspace, scope.board])
		: JSON.stringify([scope.workspace, scope.machine, scope.path]);
export function actor(p: PiRoamPrincipal) {
	return { by: callerOfPrincipal(p), name: p.kind === "person" ? p.name.slice(0, 200) : "Agent" };
}

// One registry in the server facet, NOT inside a per-principal remote factory. No
// persisted state and no subscription carrying data past an access check.
export class Rooms {
	private rooms = new Map<string, Room>();
	private counters = new Map<string, { second: number; spent: number }>();
	budget(who: Caller, limit: number) {
		const second = Math.floor(Date.now() / 1000),
			key = callerKeyOf(who);
		const old = this.counters.get(key);
		if (!old || old.second !== second) {
			for (const [k, v] of this.counters) if (v.second !== second) this.counters.delete(k);
			this.counters.set(key, { second, spent: 1 });
		} else if (++old.spent > limit) throw invalid("args", "Too many board requests. Try again shortly.");
	}
	find(scope: Scope) {
		return this.rooms.get(roomKey(scope));
	}
	at(scope: Scope) {
		const key = roomKey(scope);
		let room = this.rooms.get(key);
		if (room) this.rooms.delete(key);
		else {
			room = new Room();
			if (this.rooms.size >= 32) {
				const first = this.rooms.keys().next().value!;
				this.rooms.get(first)?.dispose();
				this.rooms.delete(first);
			}
		}
		this.rooms.set(key, room);
		return room;
	}
}
export class Room {
	private viewers = new Map<string, { view: KanbanViewer; until: number }>();
	private ids = new Map<string, string>();
	private positions = new Map<string, string>();
	private source?: Source;
	private seq = 0;
	private idle?: ReturnType<typeof setTimeout>;
	private watch?: Awaited<ReturnType<ExecutionEnv["watch"]>>;
	private watching = false;
	private retryAt = 0;
	private watchEpoch = 0;
	private watchEnv?: ExecutionEnv;
	dispose() {
		clearTimeout(this.idle);
		this.watchEpoch++;
		this.watching = false;
		const w = this.watch;
		this.watch = undefined;
		this.watchEnv = undefined;
		if (w?.ok) void w.value.stop(BACKGROUND_CONTEXT).catch(() => {});
	}
	// The sink only invalidates. Anyone asking for bytes (including a reconnected tab)
	// resolves its own authorised machine afresh; no actor's grants are borrowed.
	touch(env: ExecutionEnv, path: string) {
		if (this.watchEnv !== env) {
			this.dispose();
			this.watchEnv = env;
			this.retryAt = 0;
		}
		clearTimeout(this.idle);
		this.idle = setTimeout(() => this.dispose(), 15000);
		this.idle.unref();
		if (this.watching || this.watch?.ok || this.retryAt > Date.now()) return;
		this.watching = true;
		const epoch = this.watchEpoch;
		const parent = parentPath(path);
		void env
			.watch(
				[{ path }, ...(parent ? [{ path: parent }] : [])],
				(event) => {
					if (epoch !== this.watchEpoch) return;
					if (event.kind !== "paths" || event.paths.some((p) => p === path || p === parent)) this.invalidate();
					if (event.kind === "failed") {
						this.dispose();
						this.watchEnv = env;
						this.retryAt = Date.now() + 5000;
					}
				},
				BACKGROUND_CONTEXT,
			)
			.then(
				(w) => {
					if (epoch !== this.watchEpoch) {
						if (w.ok) void w.value.stop(BACKGROUND_CONTEXT).catch(() => {});
						return;
					}
					this.watching = false;
					this.watch = w;
					this.retryAt = Date.now() + 5000;
				},
				() => {
					if (epoch === this.watchEpoch) {
						this.watching = false;
						this.retryAt = Date.now() + 5000;
					}
				},
			);
	}
	generation = 0;
	checked = 0;
	activity: KanbanActivityEntry[] = [];
	invalidate() {
		this.generation++;
		this.checked = 0;
	}
	get revision() {
		return this.source?.revision;
	}
	private setSource(next: Source) {
		this.source = next;
		this.generation++;
		this.checked = Date.now();
		this.ids.clear();
		this.positions.clear();
		this.viewers.clear();
		const doc = assignRevisionIds(parseKanbanMarkdown(next.content), next.revision);
		for (const [l, lane] of doc.lanes.entries()) {
			this.ids.set(lane.id, "lane");
			this.positions.set(`${l}:`, lane.id);
			for (const [c, card] of lane.cards.entries()) {
				this.ids.set(card.id, "card");
				this.positions.set(`${l}:${c}`, card.id);
			}
		}
		for (const [i, card] of doc.archive.entries()) {
			this.ids.set(card.id, "archive");
			this.positions.set(`-1:${i}`, card.id);
		}
	}
	observe(next: Source, who?: ReturnType<typeof actor>, diff?: BoardDiffSummary) {
		const before = this.source;
		if (before?.revision === next.revision) {
			this.checked = Date.now();
			return;
		}
		this.setSource(next);
		if (!before) return;
		const change = diff ?? diffKanbanBoards(parseKanbanMarkdown(before.content), parseKanbanMarkdown(next.content));
		const entry: KanbanActivityEntry = {
			seq: ++this.seq,
			at: Date.now(),
			revision: next.revision,
			previousRevision: before.revision,
			source: who ? (who.by.kind === "person" ? "person" : "agent") : "external",
			...(who ? { actorKey: callerKeyOf(who.by), actorName: who.name } : {}),
			...change,
			items: [...change.items],
		};
		this.activity = [entry, ...this.activity].slice(0, 12);
		if (who?.by.kind === "agent") {
			const last = change.items.findLast((item) => item.laneIndex !== undefined && !item.kind.endsWith("_deleted"));
			const id = last && this.positions.get(`${last.laneIndex}:${last.cardIndex ?? ""}`);
			const kind = id ? this.ids.get(id) : undefined;
			if (id && (kind === "lane" || kind === "card" || kind === "archive"))
				this.put(
					{
						...who,
						tab: "commit",
						revision: next.revision,
						cursor: { kind, targetId: id, rx: 0.6, ry: 0.5 },
						focusTargetId: id,
					},
					6000,
				);
		}
	}
	list() {
		const now = Date.now();
		for (const [key, row] of this.viewers) if (row.until <= now) this.viewers.delete(key);
		return Array.from(this.viewers.values(), (row) => row.view);
	}
	private key(by: Caller, tab: string) {
		return JSON.stringify([callerKeyOf(by), tab]);
	}
	leave(by: Caller, tab: string) {
		this.viewers.delete(this.key(by, tab));
	}
	private validate(view: KanbanLook) {
		const point = view.cursor;
		if (point && (!point.targetId || this.ids.get(point.targetId) !== point.kind))
			throw invalid("args", "Invalid cursor target.");
		for (const id of [
			view.focusTargetId,
			view.editingTargetId,
			...(view.highlights ?? []),
			...(view.callouts ?? []).map((c) => c.targetId),
		])
			if (id && !this.ids.has(id)) throw invalid("args", "Unknown board item. Read the current revision.");
	}
	private put(view: KanbanViewer, ttl: number) {
		const key = this.key(view.by, view.tab);
		if (!this.viewers.has(key) && this.list().length >= 32) throw invalid("args", "Too many board viewers.");
		this.viewers.set(key, { view, until: Date.now() + ttl });
	}
	look(who: ReturnType<typeof actor>, look: KanbanLook) {
		if (look.revision !== this.revision) {
			this.leave(who.by, look.tab);
			return;
		}
		this.validate(look);
		const { tab, revision, cursor, focusTargetId, editingTargetId } = look;
		this.put(
			{
				...who,
				tab,
				revision,
				cursor: cursor ? { kind: cursor.kind, targetId: cursor.targetId, rx: cursor.rx, ry: cursor.ry } : null,
				focusTargetId,
				editingTargetId: editingTargetId ?? null,
			},
			30000,
		);
	}
	guide(who: ReturnType<typeof actor>, guide: KanbanGuideInput) {
		if (this.revision !== guide.revision) throw invalid("args", "Stale guide revision. Read the board again.");
		if (guide.clear) {
			this.leave(who.by, "guide");
			return;
		}
		const point = guide.point;
		const view = {
			...who,
			tab: "guide",
			guideId: uuidv7(),
			revision: guide.revision,
			cursor: point ? { kind: point.kind, targetId: point.targetId, rx: point.rx, ry: point.ry } : null,
			focusTargetId: guide.focusTargetId ?? null,
			highlights: guide.highlights ?? [],
			callouts: guide.callouts ?? [],
		};
		this.validate(view);
		this.put(view, 300000);
	}
}
