import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { SubscriptionsPaneClose, SubscriptionsPaneCloseEvent } from "./contract.ts";
import { subscriptionsPlugin } from "./plugin.ts";

export const SubscriptionsPaneCloseRequests = subscriptionsPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(SubscriptionsPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveSubscriptionsPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SubscriptionsPaneCloseRequests, (_params, self) => {
		const requested = self.events<Record<string, never>>();
		return {
			requested,
			close: async () => {
				requested.emit({});
				return { closed: true as const };
			},
		};
	});
	host.serve(
		SubscriptionsPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(SubscriptionsPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(SubscriptionsPaneClose) },
	);
}
