import {
	type Context,
	type Ctx,
	event,
	type FacetHost,
	forbidden,
	type KindName,
	Locate,
	method,
	NOT_ASKED,
	type PiRoamPrincipal,
	type Plugin,
	type Static,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess, chord } from "@earendil-works/pi-roam/v1/worker";
import { ThingCloseRequest, type thingCloseContract } from "./thing-close.ts";

/** Requests come from this session's worker; pages can only subscribe with session Read. */
export function thingCloseWorker<const P extends string>(
	plugin: Plugin<P>,
	remote: ReturnType<typeof thingCloseContract<P>>,
	kind: KindName,
) {
	const requests = plugin.local("tab-close-requests", {
		version: 1,
		params: {},
		members: { requested: event(ThingCloseRequest), request: method(ThingCloseRequest) },
	});
	return {
		serve(host: FacetHost<PiRoamPrincipal>) {
			host.serve(requests, (_params, self) => {
				const requested = self.events<Static<typeof ThingCloseRequest>>();
				return {
					requested,
					request: async (target) => {
						requested.emit(target);
						return null;
					},
				};
			});
			host.serve(
				remote,
				(_params, _principal, _admitted, self) => {
					const local = self.get(requests, {});
					return { requested: () => local.requested };
				},
				{ admit: admitBySessionAccess(remote) },
			);
		},
		async requestInScope(thing: ThingId, ctx: Ctx<PiRoamPrincipal>, required = true) {
			return requestInScope(thing, ctx, required);
		},
		async request(thing: ThingId, context: Context) {
			await chord((ctx) => requestInScope(thing, ctx, true), context);
			return { requested: true as const };
		},
	};
	async function requestInScope(thing: ThingId, ctx: Ctx<PiRoamPrincipal>, required: boolean) {
		const principal = ctx.principal;
		const refused = () => forbidden("You need read access to a Thing of this kind that lives in this session.");
		if (principal?.kind !== "worker") throw refused();
		const location = (await ctx.get(Locate, { ...NOT_ASKED, workspace: principal.session, thing })).located.value;
		if (
			location.kind !== "ready" ||
			location.placement !== "here" ||
			!location.row.letIn ||
			location.row.kind !== kind ||
			!location.row.ticks.includes("read")
		) {
			if (required) throw refused();
			return;
		}
		await (await ctx.get(requests, {})).request({ thing }, ctx);
	}
}
