import { it } from "node:test";
import { allow, constant } from "@earendil-works/pi-roam/v1";
import { assertCloseReporters } from "../../../shared/pane-close/test/close-request.tsx";
import { GoalsPaneClose } from "../contract.ts";
import { GoalsPane } from "../contract.web.ts";
import web from "../web.tsx";

it("closes only closable Goals tabs in each area of the requesting session", async () => {
	await assertCloseReporters<Record<string, never>>({
		contract: GoalsPaneClose,
		facet: web,
		part: GoalsPane.part,
		request: {},
		serve: (host, setEmit) =>
			host.serve(
				GoalsPaneClose,
				(_params, _principal, _admitted, self) => {
					const event = self.events<Record<string, never>>();
					setEmit((value) => event.emit(value));
					return { requested: () => event };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	});
});
