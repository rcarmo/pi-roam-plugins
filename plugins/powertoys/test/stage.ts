import { cp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export async function stagePowertoys(root: string) {
	const plugin = await stagePlugin(root, "powertoys");
	// Chord resolves runtime dependencies only from the staged catalogue.
	for (const name of [
		"@earendil-works/pi-images",
		"ipaddr.js",
		"image-size",
		"htmlparser2",
		"domelementtype",
		"domhandler",
		"domutils",
		"dom-serializer",
		"entities",
	]) {
		await cp(join(ROOT, "node_modules", name), join(plugin, "node_modules", name), {
			recursive: true,
			dereference: true,
		});
	}
	return plugin;
}
