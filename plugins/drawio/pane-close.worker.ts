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
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { DrawioDiagramId, DrawioPaneClose, DrawioPaneCloseEvent } from "./contract.ts";
import { drawioPlugin } from "./plugin.ts";

export const DrawioPaneCloseRequests = drawioPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(DrawioPaneCloseEvent),
		close: method(
			obj({ target: opt(str({ min: 1, max: 4096 })), machine: opt(MachineId), diagram: opt(DrawioDiagramId) }),
			obj({ closed: lit(true) }),
		),
	},
});

export function serveDrawioPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(DrawioPaneCloseRequests, (_params, self) => {
		const requested = self.events<Static<typeof DrawioPaneCloseEvent>>();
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
		DrawioPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(DrawioPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(DrawioPaneClose) },
	);
}
