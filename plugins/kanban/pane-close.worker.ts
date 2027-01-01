import {
	event,
	type FacetHost,
	lit,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { KanbanBoardId, KanbanCloseTargetSchema, KanbanPaneClose, KanbanPaneCloseEvent } from "./contract.ts";
import { kanbanPlugin } from "./plugin.ts";

export const KanbanPaneCloseRequests = kanbanPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(KanbanPaneCloseEvent),
		close: method(
			obj({ target: opt(KanbanCloseTargetSchema), board: opt(KanbanBoardId) }),
			obj({ requested: lit(true) }),
		),
	},
});

export function serveKanbanPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(KanbanPaneCloseRequests, (_params, self) => {
		const requested = self.events<Static<typeof KanbanPaneCloseEvent>>();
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
		KanbanPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(KanbanPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(KanbanPaneClose) },
	);
}
