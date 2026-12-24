import {
	event,
	type FacetHost,
	lit,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { ViewerPaneClose, ViewerPaneCloseEvent } from "./contract.ts";
import { viewerPlugin } from "./plugin.ts";

export const ViewerPaneCloseRequests = viewerPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(ViewerPaneCloseEvent),
		close: method(obj({ target: opt(str({ min: 1, max: 2048 })) }), obj({ closed: lit(true) })),
	},
});

export function serveViewerPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ViewerPaneCloseRequests, (_params, self) => {
		const requested = self.events<Static<typeof ViewerPaneCloseEvent>>();
		let sequence = 0;
		return {
			requested,
			close: async (args) => {
				requested.emit({ id: ++sequence, ...args });
				return { closed: true as const };
			},
		};
	});
	host.serve(
		ViewerPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(ViewerPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(ViewerPaneClose) },
	);
}
