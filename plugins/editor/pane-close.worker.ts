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
import { EditorPaneClose, EditorPaneCloseEvent } from "./contract.ts";
import { editorPlugin } from "./plugin.ts";

export const EditorPaneCloseRequests = editorPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(EditorPaneCloseEvent),
		close: method(obj({ target: opt(str({ min: 1, max: 2048 })) }), obj({ closed: lit(true) })),
	},
});

export function serveEditorPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(EditorPaneCloseRequests, (_params, self) => {
		const requested = self.events<Static<typeof EditorPaneCloseEvent>>();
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
		EditorPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(EditorPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(EditorPaneClose) },
	);
}
