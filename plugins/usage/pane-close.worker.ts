import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { UsagePaneClose, UsagePaneCloseEvent } from "./contract.ts";
import { usagePlugin } from "./plugin.ts";

export const UsagePaneCloseRequests = usagePlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(UsagePaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveUsagePaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(UsagePaneCloseRequests, (_params, self) => {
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
		UsagePaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(UsagePaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(UsagePaneClose) },
	);
}
