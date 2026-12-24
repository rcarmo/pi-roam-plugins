import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { ProxmoxPaneClose, ProxmoxPaneCloseEvent } from "./contract.ts";
import { proxmoxPlugin } from "./plugin.ts";

export const ProxmoxPaneCloseRequests = proxmoxPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(ProxmoxPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveProxmoxPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	let sequence = 0;
	host.serve(ProxmoxPaneCloseRequests, (_params, self) => {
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
		ProxmoxPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(ProxmoxPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(ProxmoxPaneClose) },
	);
}
