import { event, type FacetHost, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { WebtermPaneClose, WebtermPaneCloseEvent } from "./contract.ts";
import { webtermPlugin } from "./plugin.ts";

export const WebtermPaneCloseRequests = webtermPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(WebtermPaneCloseEvent),
		close: method(obj({}), obj({ closed: lit(true) })),
	},
});

export function serveWebtermPaneClose(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WebtermPaneCloseRequests, (_params, self) => {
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
		WebtermPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(WebtermPaneCloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(WebtermPaneClose) },
	);
}
