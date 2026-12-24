import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { PortainerPaneClose, PortainerPaneCloseEvent } from "./contract.ts";
import { portainerPlugin } from "./plugin.ts";

export const PortainerPaneCloseRequests = portainerPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(PortainerPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function servePortainerPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	let sequence = 0;
	host.serve(PortainerPaneCloseRequests, (_params, self) => {
		const requested = self.events<{ id: number }>();
		return {
			requested,
			close: async () => {
				requested.emit({ id: ++sequence });
				return { closed: true as const };
			},
		};
	});
	host.serve(
		PortainerPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(PortainerPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(PortainerPaneClose) },
	);
}
