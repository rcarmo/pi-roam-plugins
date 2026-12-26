import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { CounterKind } from "./contract.ts";
import { closeTab, serveTabClose } from "./tab-close.worker.ts";

export default defineFacet((host, self) => {
	serveTabClose(host);
	thingTools(self, CounterKind, {
		description: "Shared counters. Open a counter with pi__things__workspace__open; close only its own session tab.",
		tools: () => [closeTab()],
	});
});
