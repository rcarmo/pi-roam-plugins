import { it } from "node:test";
import { allow, constant } from "@earendil-works/pi-roam/v1";
import { assertCloseReporters } from "../../../shared/pane-close/test/close-request.tsx";
import { PortainerPaneClose } from "../contract.ts";
import { PortainerPane } from "../contract.web.ts";
import web from "../web.tsx";

it("closes only closable Portainer tabs in each area of the requesting session", async ({ mock }) => {
	await assertCloseReporters<{ id: number }>({
		contract: PortainerPaneClose,
		facet: web,
		part: PortainerPane.part,
		request: { id: 1 },
		dedup: { mock, nextId: { id: 2 } },
		serve: (host, setEmit) =>
			host.serve(
				PortainerPaneClose,
				(_params, _principal, _admitted, self) => {
					const event = self.events<{ id: number }>();
					setEmit((value) => event.emit(value));
					return { requested: () => event };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	});
});
