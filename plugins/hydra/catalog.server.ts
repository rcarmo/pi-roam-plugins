import {
	arr,
	bool,
	CallerKey,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	type FacetHost,
	type FollowObserver,
	foldName,
	int,
	nul,
	obj,
	ordered,
	type PiRoamPrincipal,
	type Reference,
	type Static,
	sortedSplices,
	ThingId,
	ThingKindsView,
	ThingPlace,
	ThingsList,
	union,
	untilAborted,
	type Watchable,
	Workspace,
	WorkspaceId,
	whileFollowed,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Gives, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { CatalogRow, Hydra, HydraDashboard, type HydraId } from "./contract.ts";
import { hydraPlugin } from "./plugin.ts";

const PAGE = 50;
const PARALLEL = 8;
const CatalogOrder = ordered(CatalogRow, { key: ["machine"], order: ["sortName", "machine"] });
const Child = obj({ workspace: WorkspaceId, leaf: bool() });
const Slice = union([
	nul(),
	obj({
		parent: union([WorkspaceId, nul()]),
		children: arr(Child),
		rows: arr(obj({ row: CatalogRow, depth: int({ min: 0 }) })),
	}),
]);
type Slice = Static<typeof Slice>;
type Child = Static<typeof Child>;

// Both objects are local. Only the dashboard Thing's admitted Read builder can construct a catalogue for a person.
const CatalogPlace = hydraPlugin.local("catalog-place", {
	version: 1,
	params: { workspace: WorkspaceId, leaf: bool(), caller: CallerKey },
	members: { slice: whileFollowed(Slice) },
});
const CatalogRows = hydraPlugin.local("catalog-rows", {
	version: 1,
	params: { dashboard: ThingId, at: WorkspaceId, caller: CallerKey },
	members: { rows: CatalogOrder },
});

export function serveHydraDashboard(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CatalogPlace, ({ workspace, leaf, caller }, self) => {
		const line = self.get(Workspace, { workspace });
		const gives = self.get(Gives, { workspace, callerKey: caller });
		const kinds = self.get(ThingKindsView, {}).workspaceKinds;
		// The server's leaf list only proves provenance. It never gives the viewer permission or supplies a name.
		const above = leaf ? self.get(ThingsList, { workspace, kind: Hydra.name, from: "above" }) : undefined;
		return {
			slice: self.derive(
				[
					line.state,
					line.info,
					line.children,
					gives.state,
					gives.answers,
					kinds,
					above?.state ?? constant(null),
					above?.list ?? constant(null),
				],
				([lineState, info, children, access, answers, kinds, inheritedState, inherited]): Slice => {
					if (lineState.kind !== "live" || access.kind !== "live" || info.workspace !== workspace) return null;
					const isLeaf = kinds[info.kind]?.leaf !== false;
					const admitsLocal = !isLeaf || info.kind === SessionWorkspace.name;
					const present = Object.hasOwn(answers, workspace);
					const ancestors =
						inheritedState?.kind === "live"
							? new Set(
									inherited?.rows
										.filter(({ hidden, from }) => !hidden && from !== null)
										.map(({ thing }) => thing),
								)
							: undefined;
					const rows: NonNullable<Slice>["rows"] = [];
					for (const [machine, answer] of Object.entries(answers)) {
						if (answer.kind !== Hydra.name || !answer.ticks.includes("read")) continue;
						if (answer.depth === 0 ? !admitsLocal : !present || (isLeaf && !ancestors?.has(machine as HydraId)))
							continue;
						rows.push({
							depth: answer.depth,
							row: {
								workspace,
								machine: machine as HydraId,
								name: answer.name,
								sortName: foldName(answer.name),
								canPair: answer.ticks.includes("pair"),
							},
						});
					}
					return {
						parent: info.parent,
						children: children.rows.map(({ workspace, leaf }) => ({ workspace, leaf })),
						rows,
					};
				},
			),
		};
	});
	host.serve(CatalogRows, ({ dashboard, at, caller }, self) => {
		// The opened address can be an inherited view; the live ThingPlace on the server is the sole root selector.
		const place = self.get(ThingPlace, { thing: dashboard });
		const permission = self.get(Gives, { workspace: at, callerKey: caller });
		const home = self.derive(
			[place.state, place.workspace, permission.state, permission.answers],
			([where, workspace, access, answers]) => {
				const answer = Object.hasOwn(answers, dashboard) ? answers[dashboard] : undefined;
				return where.kind === "live" &&
					access.kind === "live" &&
					answer?.kind === HydraDashboard.name &&
					answer.ticks.includes("read") &&
					workspace
					? workspace
					: null;
			},
		);
		// Dynamic acquisitions belong to this local attempt. Each detached branch releases its own references early.
		const entered = Promise.withResolvers<Ctx<PiRoamPrincipal>>();
		self.onLive(async (ctx) => {
			entered.resolve(ctx);
			await untilAborted(ctx);
		});
		return {
			rows: self.ordered(async (observer, ctx) => followSubtree(home, caller, await entered.promise, observer, ctx)),
		};
	});
	thingServer(host, HydraDashboard, {
		implement: ({ caller, self, thing, workspace }) => {
			let more: ((ctx: Context) => Promise<null>) | undefined;
			return {
				ready: () => constant(true),
				machines: () => {
					if (caller.kind !== "person") return constant({ rows: [], moreAfter: false });
					const source = self.get(CatalogRows, { dashboard: thing, at: workspace, caller: callerKeyOf(caller) });
					const list = self.list("machines", source.rows, { first: PAGE });
					more = list.more;
					return list.value;
				},
				moreMachines: (ctx) => more?.(ctx) ?? Promise.resolve(null),
			};
		},
	});
}

type Branch = Child & {
	life: AbortController;
	ref?: Reference<typeof CatalogPlace>;
	value?: Slice;
	started?: boolean;
	failed?: boolean;
};

/** Follow only the live subtree. Chord owns the paged windows; these leases only join the native local reads. */
async function followSubtree(
	home: Watchable<WorkspaceId | null>,
	caller: CallerKey,
	server: Ctx<PiRoamPrincipal>,
	observer: FollowObserver<unknown>,
	ctx: Context,
) {
	const life = new AbortController();
	const context = withAbortSignal(life.signal, ctx);
	const root = await home.watch(context);
	const known = new Map<WorkspaceId, Branch>();
	let top: WorkspaceId | null = null;
	let before: CatalogRow[] = [];
	let working = 0;
	let queued = false;
	let rootFailed = false;
	const initial = Promise.withResolvers<CatalogRow[]>();
	let first = true;
	const stop = (entry: Branch) => {
		entry.life.abort();
		entry.ref?.release();
	};
	const detach = () => {
		life.abort();
		for (const entry of known.values()) stop(entry);
		known.clear();
		if (first) initial.resolve([]);
	};
	if (ctx.abortSignal?.aborted) detach();
	else ctx.abortSignal?.addEventListener("abort", detach, { once: true, signal: life.signal });

	function schedule() {
		if (queued || life.signal.aborted) return;
		queued = true;
		queueMicrotask(update);
	}
	async function open(entry: Branch) {
		const { workspace, leaf } = entry;
		const current = () => !entry.life.signal.aborted && known.get(workspace) === entry;
		try {
			const ref = await server.get(CatalogPlace, { workspace, leaf, caller }, { readyTimeout: 5000 });
			if (!current()) {
				ref.release();
				return;
			}
			entry.ref = ref;
			const watch = await ref.slice.watch(withAbortSignal(entry.life.signal, context));
			if (!current()) {
				await watch.stop();
				return;
			}
			entry.value = watch.value;
			watch.start(async (call) => {
				if (!current()) return;
				entry.value = call.kind === "value" ? call.value : null;
				entry.failed = call.kind === "failed";
				schedule();
			});
			void watch.closed.then(() => {
				if (!current()) return;
				entry.value = null;
				entry.failed = true;
				schedule();
			});
		} catch {
			if (current()) {
				entry.value = null;
				entry.failed = true;
			}
		} finally {
			working--;
			schedule();
		}
	}
	function update() {
		queued = false;
		if (life.signal.aborted) return;
		const start = rootFailed ? null : root.value;
		if (start !== top) {
			for (const branch of known.values()) stop(branch);
			known.clear();
			top = start;
		}
		const reached = new Set<WorkspaceId>();
		const chosen = new Map<HydraId, NonNullable<Slice>["rows"][number]>();
		let waiting = false;
		let unavailable = rootFailed;
		const pending: { child: Child; parent: WorkspaceId | null; distance: number }[] = start
			? [{ child: { workspace: start, leaf: false }, parent: null, distance: 0 }]
			: [];
		for (const { child, parent, distance } of pending) {
			const { workspace, leaf } = child;
			if (reached.has(workspace)) continue;
			reached.add(workspace);
			let entry = known.get(workspace);
			if (!entry || entry.leaf !== leaf) {
				if (entry) stop(entry);
				entry = { ...child, life: new AbortController() };
				known.set(workspace, entry);
			}
			if (entry.failed) unavailable = true;
			if (entry.value === undefined) waiting = true;
			if (!entry.value || (parent !== null && entry.value.parent !== parent)) continue;
			for (const item of entry.value.rows) {
				if (item.depth > distance) continue;
				const existing = chosen.get(item.row.machine);
				if (
					!existing ||
					item.depth < existing.depth ||
					(item.depth === existing.depth && workspace < existing.row.workspace)
				) {
					chosen.set(item.row.machine, item);
				}
			}
			for (const child of entry.value.children) pending.push({ child, parent: workspace, distance: distance + 1 });
		}
		for (const [id, branch] of known)
			if (!reached.has(id)) {
				known.delete(id);
				stop(branch);
			}
		for (const entry of known.values()) {
			if (working >= PARALLEL) break;
			if (entry.started) continue;
			entry.started = true;
			working++;
			void open(entry);
		}
		if (first && waiting && !unavailable) return;
		if (unavailable) {
			// Do not keep a stale window through a failed read. Chord retries a failed attachment.
			const error = new Error("Could not read the Hydra dashboard.");
			if (first) initial.reject(error);
			else {
				observer.advance({ kind: "value", value: [], ops: [["r", []]], retired: false }, context);
				observer.end({ kind: "failed", error });
			}
			detach();
			return;
		}
		const after = Array.from(chosen.values(), ({ row }) => row).sort((a, b) =>
			a.sortName < b.sortName ? -1 : a.sortName > b.sortName ? 1 : a.machine < b.machine ? -1 : 1,
		);
		if (first) {
			first = false;
			before = after;
			initial.resolve(after);
			return;
		}
		const ops = sortedSplices(before, after, CatalogOrder);
		if (ops.length) observer.advance({ kind: "value", value: after, ops, retired: false }, context);
		before = after;
	}
	root.start(async (call) => {
		rootFailed = call.kind === "failed";
		schedule();
	});
	void root.closed.then(() => {
		if (!life.signal.aborted) {
			rootFailed = true;
			schedule();
		}
	});
	schedule();
	const value = await initial.promise;
	return { value, detach };
}
