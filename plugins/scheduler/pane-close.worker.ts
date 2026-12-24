import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { SchedulerPaneClose, SchedulerPaneCloseEvent } from "./pane-close.ts";
import { schedulerPlugin } from "./plugin.ts";

export const SchedulerPaneCloseRequests = schedulerPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(SchedulerPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveSchedulerPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SchedulerPaneCloseRequests, (_params, self) => {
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
		SchedulerPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(SchedulerPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(SchedulerPaneClose) },
	);
}
