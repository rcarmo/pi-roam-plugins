import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { NotifyPaneClose, NotifyPaneCloseEvent } from "./contract.ts";
import { notifyPlugin } from "./plugin.ts";

export const NotifyPaneCloseRequests = notifyPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(NotifyPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveNotifyPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(NotifyPaneCloseRequests, (_params, self) => {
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
		NotifyPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(NotifyPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(NotifyPaneClose) },
	);
}
