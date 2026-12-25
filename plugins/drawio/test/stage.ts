import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";

/** Test-server builds require plugin-local dependencies, as Pi Roam installs them. */
export async function stageDrawio() {
	const root = await mkdtemp(join(tmpdir(), "drawio-stage-"));
	const close = () => rm(root, { force: true, recursive: true });
	try {
		const plugin = await stagePlugin(root, "drawio");
		const repoModules = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
		await mkdir(join(plugin, "node_modules"));
		for (const name of ["saxes", "yauzl", "xmlchars", "pend"]) {
			await cp(join(repoModules, name), join(plugin, "node_modules", name), { recursive: true, dereference: true });
		}
		return { root, plugin, close };
	} catch (error) {
		await close();
		throw error;
	}
}
