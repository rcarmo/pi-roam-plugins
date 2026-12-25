import {
	type Ctx,
	callerKeyOf,
	defineFacet,
	keyed,
	method,
	obj,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { Gives, ServerRuntime, thingServer, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { PHOTO_MAP_SPEC } from "../../shared/system-map/examples.ts";
import { SystemMapSpecSchema } from "../../shared/system-map/schema.ts";
import { MapId, MapKind, Revision, Snapshot } from "./contract.ts";
import { Live, serveLive } from "./live.ts";
import { systemmapPlugin } from "./plugin.ts";
import { sent } from "./send.server.ts";
import { checkRevision, validateSelection, validateSpec } from "./validate.ts";

// The document key is the thing, not the workspace in which a link was opened.
const Maps = systemmapPlugin.document("maps", {
	schema: Snapshot,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): Snapshot => ({ revision: 1, spec: PHOTO_MAP_SPEC }),
	checkpointWhen: () => true,
});
const Store = systemmapPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		maps: keyed(Snapshot),
		start: method(obj({ map: MapId, spec: SystemMapSpecSchema })),
		save: method(obj({ map: MapId, next: Snapshot }), Revision),
		drop: method(obj({ map: MapId })),
	},
});

export default defineFacet((host) => {
	serveLive(host);
	host.serve(Store, (_params, self) => {
		const maps = self.document(Maps);
		return {
			maps,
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
