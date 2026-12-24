import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { PlanPaneClose, PlanPaneCloseEvent } from "./contract.ts";
import { planPlugin } from "./plugin.ts";

export const PlanPaneCloseRequests = planPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(PlanPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function servePlanPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PlanPaneCloseRequests, (_params, self) => {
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
		PlanPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(PlanPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(PlanPaneClose) },
	);
}
