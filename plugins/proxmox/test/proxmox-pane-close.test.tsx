import { it } from "node:test";
import { allow, constant } from "@earendil-works/pi-roam/v1";
import { assertCloseReporters } from "../../../shared/pane-close/test/close-request.tsx";
import { ProxmoxPaneClose } from "../contract.ts";
import { ProxmoxPane } from "../contract.web.ts";
import web from "../web.tsx";

it("closes only closable Proxmox tabs in each area of the requesting session", async ({ mock }) => {
	await assertCloseReporters<{ id: number }>({
		contract: ProxmoxPaneClose,
		facet: web,
		part: ProxmoxPane.part,
		request: { id: 1 },
		dedup: { mock, nextId: { id: 2 } },
		serve: (host, setEmit) =>
			host.serve(
				ProxmoxPaneClose,
				(_params, _principal, _admitted, self) => {
					const event = self.events<{ id: number }>();
					setEmit((value) => event.emit(value));
					return { requested: () => event };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	});
});
