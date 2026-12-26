import { obj, type Plugin, Session, SessionId, ThingId } from "@earendil-works/pi-roam/v1";

export const ThingCloseRequest = obj({ thing: ThingId });

/** Each Thing plugin owns its own session-scoped, read-only event. */
export function thingCloseContract<const P extends string>(plugin: Plugin<P>) {
	return plugin.remote("tab-close", {
		version: 1,
		params: { session: SessionId },
		hostAddress: ({ session }) => Session({ session }),
		admission: obj({}),
		state: {},
		events: { requested: ThingCloseRequest },
		ticks: { read: { gives: ["requested"] } },
	});
}
