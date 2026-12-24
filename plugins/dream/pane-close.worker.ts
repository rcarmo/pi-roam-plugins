import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { DreamPaneClose, DreamPaneCloseEvent } from "./contract.ts";
import { dreamPlugin } from "./plugin.ts";

export const DreamPaneCloseRequests = dreamPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(DreamPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveDreamPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(DreamPaneCloseRequests, (_params, self) => {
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
		DreamPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(DreamPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(DreamPaneClose) },
	);
}
