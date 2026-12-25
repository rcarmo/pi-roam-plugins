import { it } from "node:test";
import { allow, constant } from "@earendil-works/pi-roam/v1";
import { assertCloseReporters } from "../../../shared/pane-close/test/close-request.tsx";
import { UsagePaneClose } from "../contract.ts";
import { UsagePane } from "../contract.web.ts";
import web from "../web.tsx";

it("closes only closable Usage tabs in each area of the requesting session", async () => {
	await assertCloseReporters<Record<string, never>>({
		contract: UsagePaneClose,
		facet: web,
		part: UsagePane.part,
		request: {},
		serve: (host, setEmit) =>
			host.serve(
				UsagePaneClose,
				(_params, _principal, _admitted, self) => {
					const event = self.events<Record<string, never>>();
					setEmit((value) => event.emit(value));
					return { requested: () => event };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	});
});
