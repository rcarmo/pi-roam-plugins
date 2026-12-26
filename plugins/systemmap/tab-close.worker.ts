import { lit, obj } from "@earendil-works/pi-roam/v1";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { thingCloseWorker } from "../../shared/pane-close/thing-close.worker.ts";
import { MapId, MapKind, MapTabClose } from "./contract.ts";
import { systemmapPlugin } from "./plugin.ts";

const worker = thingCloseWorker(systemmapPlugin, MapTabClose, MapKind.name);
export const serveTabClose = worker.serve;

export function closeTab() {
	return defineTool({
		name: "close",
		description:
			"Request closing the mounted System Map tab for this Thing in the current Coding session. The Thing must live in this session. Skips maps with an open editor, unsaved draft or Send preview. Returns {requested:true}, without confirming a tab closed. Never deletes the Thing.",
		parameters: obj({ map: MapId }),
		structuredOutputSchema: obj({ requested: lit(true) }),
		subject: ({ map }) => ({ map }),
		replay: "unsafe",
		execute: async ({ map }, _api, context) => answered(await worker.request(map, context)),
	});
}
