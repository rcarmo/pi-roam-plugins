import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { GoalsPaneClose, GoalsPaneCloseEvent } from "./contract.ts";
import { goalsPlugin } from "./plugin.ts";

export const GoalsPaneCloseRequests = goalsPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(GoalsPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveGoalsPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(GoalsPaneCloseRequests, (_params, self) => {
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
		GoalsPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(GoalsPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(GoalsPaneClose) },
	);
}
