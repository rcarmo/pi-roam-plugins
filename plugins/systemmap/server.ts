import { setTimeout as delay } from "node:timers/promises";
import {
	bool,
	type Ctx,
	callerKeyOf,
	contribute,
	defineFacet,
	forbidden,
	invalid,
	keyed,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	sessionOf,
	until,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Gives, ServerRuntime, thingServer, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { PHOTO_MAP_SPEC } from "../../shared/system-map/examples.ts";
import { SystemMapSpecSchema } from "../../shared/system-map/schema.ts";
import { MapId, MapKind, Revision, Snapshot } from "./contract.ts";
import {
	bindToken,
	draftSources,
	evaluate,
	Feeds,
	type Job,
	localMap,
	prepare,
	scope,
	tokenSource,
} from "./feed.server.ts";
import { FeedAction, FeedReply, Proposal, SourceChange, SourceList } from "./feed.ts";
import { Live, serveLive } from "./live.ts";
import { systemmapPlugin } from "./plugin.ts";
import { sent } from "./send.server.ts";
import { checkRevision, validateSelection, validateSpec } from "./validate.ts";

// The document key is the thing, not the workspace in which a link was opened.
const initialMap = (): Snapshot => ({ revision: 1, spec: PHOTO_MAP_SPEC });
const Maps = systemmapPlugin.document("maps", {
	schema: Snapshot,
	version: 1,
	keyed: true,
	persist: true,
	initial: initialMap,
	checkpointWhen: () => true,
});
const Store = systemmapPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		maps: keyed(Snapshot),
		manage: method(obj({ ...scope, action: FeedAction }), FeedReply),
		sources: method(obj({ ...scope, revision: Revision, set: opt(SourceChange) }), SourceList),
		suggest: method(obj({ ...scope, revision: Revision, script: Proposal })),
		scheduled: bool(),
		tick: method(obj({})),
		start: method(obj({ map: MapId, spec: SystemMapSpecSchema })),
		save: method(obj({ map: MapId, next: Snapshot }), Revision),
		drop: method(obj({ map: MapId })),
	},
});

export default defineFacet((host) => {
	serveLive(host);
	contribute(host, systemmapPlugin.id("clock"), (self) => {
		const store = self.get(Store, {});
		self.onLive(async (ctx) => {
			while (!ctx.abortSignal?.aborted) {
				await until(store.scheduled, (enabled) => enabled, ctx);
				await store.tick({}, ctx);
				await delay(1000, undefined, { signal: ctx.abortSignal, ref: false }).catch((error) => {
					if (!ctx.abortSignal?.aborted) throw error;
				});
			}
		});
	});
	host.serve(Store, (_params, self) => {
		const maps = self.document(Maps);
		const feeds = self.document(Feeds);
		const runtime = self.registry(ServerRuntime);
		const active = new Map<string, AbortController>();
		const stale = () => invalid("args", "Script changed. Reload before editing.");
		const run = async (job: Job, ctx: Ctx<PiRoamPrincipal>) => {
			if (active.has(job.config.version) || active.size >= 4) throw invalid("args", "A script is already running.");
			const abort = new AbortController();
			active.set(job.config.version, abort);
			try {
				const snapshot = (await maps.get(job.map, ctx)) ?? initialMap();
				const signals = [abort.signal, AbortSignal.timeout(15000)];
				if (ctx.abortSignal) signals.push(ctx.abortSignal);
				const result = await runtime.value.host.root(
					(root) => {
						const source = tokenSource(feeds.value.items, job);
						return evaluate(source ? { ...job, credential: source.credential } : job, snapshot, root);
					},
					withAbortSignal(AbortSignal.any(signals), ctx),
				);
				return { ...result, revision: snapshot.revision };
			} finally {
				active.delete(job.config.version);
			}
		};

		return {
			maps,
			suggest: async ({ map, workspace, by, revision, script }, ctx) => {
				const owner = await localMap({ map, workspace, by }, ctx);
				if (by.kind === "person" && !owner)
					throw forbidden("Only an owner or the session’s agents can configure sources.");
				if (by.kind === "agent" && by.session !== sessionOf(workspace))
					throw forbidden("Configure scripts from the map’s own session.");
				const source = await draftSources({ map, workspace, by }, script, ctx);
				return self.tx(async (tx) => {
					const snapshot = await tx.draft(maps, map);
					checkRevision(snapshot.revision, revision);
					const { items } = await tx.draft(feeds);
					const existing = items.filter((j) => j.map === map);
					if (existing.length >= 8 || existing.some((j) => j.config.name === script.name))
						throw invalid("args", "Use a new name (up to eight scripts per map).");
					const job: Job = {
						map,
						workspace,
						by,
						credential: "",
						folder: source.folder,
						pin: source.pin,
						due: 0,
						failures: 0,
						config: {
							name: script.name,
							code: script.code,
							seconds: script.seconds,
							...source.config,
							version: uuidv7(),
							enabled: false,
							status: "idle",
							last: 0,
						},
					};
					bindToken(items, job, script.url === undefined);
					items.push(job);
					return null;
				}, ctx);
			},
			sources: async ({ map, workspace, by, revision, set }, ctx) => {
				if (by.kind !== "agent" || by.session !== sessionOf(workspace))
					throw forbidden("Only the map session’s agents can configure sources here.");
				await localMap({ map, workspace, by }, ctx);
				const current = await maps.get(map, ctx);
				checkRevision(current?.revision ?? 1, revision);
				const local = (j: Job) => j.map === map && j.workspace === workspace;
				if (set) {
					const previous = feeds.value.items.find((j) => local(j) && j.config.name === set.name);
					if (!previous || previous.config.version !== set.version) throw stale();
					if (previous.config.enabled)
						throw forbidden("The owner must disable this script before its sources change.");
					if (set.path === undefined && set.url === undefined && set.tokenFrom === undefined)
						throw invalid("args", "Specify a source change.");
					const source = await draftSources({ map, workspace, by }, set, ctx, previous);
					await self.tx(async (tx) => {
						const snapshot = await tx.draft(maps, map);
						checkRevision(snapshot.revision, revision);
						const { items } = await tx.draft(feeds);
						const job = items.find((j) => local(j) && j.config.version === set.version);
						if (!job || job.config.enabled) throw stale();
						job.by = by;
						job.pin = source.pin;
						job.folder = source.folder;
						const { name, code, seconds } = job.config;
						job.config = {
							name,
							code,
							seconds,
							...source.config,
							version: uuidv7(),
							enabled: false,
							status: "idle",
							last: 0,
						};
						bindToken(items, job, set.url === undefined);
						return null;
					}, ctx);
					active.get(set.version)?.abort();
				}
				return {
					scripts: feeds.value.items.filter(local).map(({ config: c }) => ({
						name: c.name,
						version: c.version,
						enabled: c.enabled,
						hasUrl: !!c.url,
						hasFile: !!c.path,
						hasToken: c.hasToken,
						...(c.tokenFrom ? { tokenFrom: c.tokenFrom } : {}),
					})),
				};
			},
			manage: async ({ map, workspace, by, action }, ctx) => {
				if (by.kind !== "person" || !(await localMap({ map, workspace, by }, ctx))) return null;
				const list = () =>
					feeds.value.items
						.filter((j) => j.map === map)
						.map((j) => ({ ...j.config, folder: j.folder, proposed: j.by.kind === "agent" }));
				if (action.action === "list") return { items: list() };
				const previous = feeds.value.items.find((j) => j.map === map && j.config.name === action.name);
				if ((previous?.config.version ?? "") !== action.version) throw stale();
				if (action.action === "test") {
					if (!previous || previous.workspace !== workspace) throw stale();
					try {
						const { updates } = await run({ ...previous, by }, ctx);
						return { items: list(), preview: JSON.stringify(updates).slice(0, 1024) };
					} catch {
						throw invalid(
							"args",
							"Check the approved sources, script and returned updates. The test did not update the map.",
						);
					}
				}
				const version = uuidv7();
				let next: Job | undefined;
				if (action.action === "save") {
					const job: Job = {
						map,
						workspace,
						by,
						credential: previous?.credential ?? "",
						folder: "",
						pin: "",
						failures: 0,
						due: 0,
						config: {
							version,
							name: action.name,
							seconds: action.seconds,
							code: action.code,
							url: previous?.config.url ?? "",
							...(previous?.config.tokenFrom ? { tokenFrom: previous.config.tokenFrom } : {}),
							path: "",
							enabled: false,
							hasToken: false,
							last: 0,
							status: "idle",
						},
					};
					next = await runtime.value.host.root((root) => prepare(job, action, root), ctx);
				} else if (action.action !== "remove") {
					if (!previous || previous.workspace !== workspace) throw stale();
					next = {
						...previous,
						by,
						failures: 0,
						due: Date.now() + previous.config.seconds * 1000,
						config: { ...previous.config, version, status: "idle", enabled: action.action === "enable" },
					};
				}
				try {
					await self.tx(async (tx) => {
						await tx.draft(maps, map);
						const { items } = await tx.draft(feeds);
						const index = items.findIndex((j) => j.map === map && j.config.name === action.name);
						if ((items[index]?.config.version ?? "") !== action.version) throw stale();
						if (index >= 0) items.splice(index, 1);
						if (next) {
							if (next.config.enabled) tokenSource(items, next);
							if (items.filter((j) => j.map === map).length >= 8)
								throw invalid("args", "Eight scripts per map.");
							items.push(next);
						}
						return null;
					}, ctx);
				} catch (error) {
					if (next?.credential && next.credential !== previous?.credential)
						await (await ctx.get(Secrets, {})).remove({ thing: map, token: next.credential }, ctx);
					throw error;
				}
				active.get(action.version)?.abort();
				if (previous?.credential && previous.credential !== next?.credential)
					await (await ctx.get(Secrets, {})).remove({ thing: map, token: previous.credential }, ctx);
				return { items: list() };
			},
			scheduled: self.derive([feeds], ([state]) => state.items.some((job) => job.config.enabled)),
			tick: async (_, ctx) => {
				// One run at a time; missed periods never create a backlog. Recheck both versions in the commit.
				const due = feeds.value.items
					.filter((j) => j.config.enabled && j.due <= Date.now())
					.sort((a, b) => a.due - b.due);
				for (const job of due) {
					if (ctx.abortSignal?.aborted) break;
					if (
						!feeds.value.items.some((j) => j.config.version === job.config.version) ||
						active.has(job.config.version)
					)
						continue;
					const result = await run(job, ctx).catch(() => undefined);
					if (ctx.abortSignal?.aborted) break;
					await self.tx(async (tx) => {
						const { items } = await tx.draft(feeds);
						const current = items.find((j) => j.config.version === job.config.version);
						if (!current) return null;
						const config = current.config;
						current.due = Date.now() + config.seconds * 1000;
						if (result) {
							const snapshot = await tx.draft(maps, job.map);
							if (snapshot.revision !== result.revision) return null;
							snapshot.spec = result.spec;
							snapshot.revision++;
							current.failures = 0;
							config.status = "ok";
						} else {
							current.failures++;
							config.status = "failed";
							if (current.failures >= 3) {
								config.enabled = false;
								config.status = "paused";
								config.version = uuidv7();
							}
						}
						config.last = Date.now();
						return null;
					}, ctx);
				}
				return null;
			},
			start: ({ map, spec }, ctx) => {
				validateSpec(spec);
				return maps.change(
					map,
					(draft) => {
						draft.spec = spec;
						return null;
					},
					ctx,
				);
			},
			save: ({ map, next }, ctx) => {
				validateSpec(next.spec);
				// Compare inside the commit: two simultaneous saves can never both win.
				return maps.change(
					map,
					(draft) => {
						checkRevision(draft.revision, next.revision);
						draft.spec = next.spec;
						return ++draft.revision;
					},
					ctx,
				);
			},
			drop: ({ map }, ctx) =>
				self.tx(async (tx) => {
					const state = await tx.draft(feeds);
					for (const job of state.items) if (job.map === map) active.get(job.config.version)?.abort();
					state.items = state.items.filter((j) => j.map !== map);
					await tx.retire(maps, map);
					return null;
				}, ctx),
		};
	});
	thingServer(host, MapKind, {
		making: async ({ thing, input }, ctx) => {
			const store = await ctx.get(Store, {});
			await store.start({ map: thing, spec: input.spec ?? PHOTO_MAP_SPEC }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(Store, {})).drop({ map: thing }, ctx);
			await (await ctx.get(Secrets, {})).keepOnly({ thing }, ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const store = self.get(Store, {});
			const snapshot = store.maps.at(thing);
			const live = self.get(Live, { map: thing, workspace });
			const given = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			const place = self.get(WorkspaceKindOf, { workspace }).kind;
			const runtime = self.registry(ServerRuntime);
			const current = (ctx: Ctx<PiRoamPrincipal>) => until(snapshot, () => true, ctx);
			const actor = (ctx: Ctx<PiRoamPrincipal>) => ({
				by: caller,
				name: ctx.principal?.kind === "person" ? ctx.principal.name : "",
			});
			return {
				snapshot: () => snapshot,
				sources: ({ revision, set }, ctx) =>
					store.sources({ map: thing, workspace, by: caller, revision, ...(set ? { set } : {}) }, ctx),
				feeds: (action, ctx) => store.manage({ map: thing, workspace, by: caller, action }, ctx),
				propose: ({ revision, script }, ctx) =>
					store.suggest({ map: thing, workspace, by: caller, revision, script }, ctx),
				readMap: (_args, ctx) => current(ctx),
				write: (next, ctx) => store.save({ map: thing, next }, ctx),
				stage: async (next, ctx) => {
					if (next !== null) {
						checkRevision((await current(ctx)).revision, next.revision);
						validateSpec(next.spec);
					}
					return live.move({ who: caller, stage: next }, ctx);
				},
				here: () =>
					self.derive([live.here, snapshot], ([rows, now]) =>
						rows.filter((row) => row.tab !== "guide" || row.revision === now.revision),
					),
				motion: () => live.motion,
				look: async (view, ctx) => {
					validateSelection(await current(ctx), view);
					return live.look({ ...actor(ctx), view }, ctx);
				},
				leave: ({ tab }, ctx) => live.leave({ by: caller, tab }, ctx),
				point: (at, ctx) => live.move({ who: caller, at }, ctx),
				guide: async (guide, ctx) => {
					validateSelection(await current(ctx), {
						revision: guide.revision,
						point: guide.point ?? null,
						focus: guide.focus ?? null,
						highlights: guide.highlights ?? [],
						callouts: guide.callouts ?? [],
					});
					return live.guide({ ...actor(ctx), guide }, ctx);
				},
				send: (args, ctx) =>
					sent(
						{ host: runtime.value.host, workspace, map: thing, given, place, snapshot: () => current(ctx) },
						args,
						ctx,
					),
			};
		},
	});
});
