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
import { MindmapId, MindmapPaneClose, MindmapPaneCloseEvent } from "./contract.ts";
import { mindmapPlugin } from "./plugin.ts";

export const MindmapPaneCloseRequests = mindmapPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(MindmapPaneCloseEvent),
		close: method(
			obj({
				machine: opt(MachineId),
				map: opt(MindmapId),
				path: opt(str({ min: 1, max: 2048 })),
			}),
			obj({ requested: lit(true) }),
		),
	},
});

export function serveMindmapPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(MindmapPaneCloseRequests, (_params, self) => {
		const requested = self.events<Static<typeof MindmapPaneCloseEvent>>();
		let sequence = 0;
		return {
			requested,
			close: async (args) => {
				requested.emit({ id: ++sequence, ...args });
				return { requested: true as const };
			},
		};
	});
	host.serve(
		MindmapPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(MindmapPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(MindmapPaneClose) },
	);
}
