import { lit, obj } from "@earendil-works/pi-roam/v1";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { thingCloseWorker } from "../../shared/pane-close/thing-close.worker.ts";
import { CounterId, CounterKind, CounterTabClose } from "./contract.ts";
import { samplePlugin } from "./plugin.ts";

const worker = thingCloseWorker(samplePlugin, CounterTabClose, CounterKind.name);
export const serveTabClose = worker.serve;

export function closeTab() {
	return defineTool({
		name: "close",
		description:
			"Request closing the mounted Sample counter tab for this Thing in the current Coding session. The Thing must live in this session. Returns {requested:true}, without confirming a tab closed. Never deletes the Thing.",
		parameters: obj({ thing: CounterId }),
		structuredOutputSchema: obj({ requested: lit(true) }),
		subject: ({ thing }) => ({ thing }),
		replay: "unsafe",
		execute: async ({ thing }, _api, context) => answered(await worker.request(thing, context)),
	});
}
