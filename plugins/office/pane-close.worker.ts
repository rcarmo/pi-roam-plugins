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
import { OfficePaneClose, OfficePaneCloseEvent } from "./contract.ts";
import { officePlugin } from "./plugin.ts";

export const OfficePaneCloseRequests = officePlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(OfficePaneCloseEvent),
		close: method(obj({ target: opt(str({ min: 1, max: 2048 })) }), obj({ closed: lit(true) })),
	},
});

export function serveOfficePaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(OfficePaneCloseRequests, (_params, self) => {
		const requested = self.events<Static<typeof OfficePaneCloseEvent>>();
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
		OfficePaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(OfficePaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(OfficePaneClose) },
	);
}
