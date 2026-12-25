import { it } from "node:test";
import { allow, constant } from "@earendil-works/pi-roam/v1";
import { assertCloseReporters } from "../../../shared/pane-close/test/close-request.tsx";
import { DreamPaneClose } from "../contract.ts";
import { DreamPane } from "../contract.web.ts";
import web from "../web.tsx";

it("closes only closable Dream tabs in each area of the requesting session", async () => {
	await assertCloseReporters<Record<string, never>>({
		contract: DreamPaneClose,
		facet: web,
		part: DreamPane.part,
		request: {},
		serve: (host, setEmit) =>
			host.serve(
				DreamPaneClose,
				(_params, _principal, _admitted, self) => {
					const event = self.events<Record<string, never>>();
					setEmit((value) => event.emit(value));
					return { requested: () => event };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	});
});
