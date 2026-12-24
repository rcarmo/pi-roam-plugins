import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Test-server builds require plugin-local dependencies, as Pi Roam installs them. */
export async function stageDrawio() {
	const root = await mkdtemp(join(tmpdir(), "drawio-stage-"));
	const plugin = join(root, "drawio");
	const close = () => rm(root, { force: true, recursive: true });
	try {
		const repoModules = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
		await cp(fileURLToPath(new URL("../", import.meta.url)), plugin, {
			recursive: true,
			filter: (path) => basename(path) !== "node_modules",
		});
		await mkdir(join(plugin, "node_modules"));
		for (const name of ["saxes", "yauzl", "xmlchars", "pend"]) {
			await cp(join(repoModules, name), join(plugin, "node_modules", name), { recursive: true, dereference: true });
		}
		return { plugin, close };
	} catch (error) {
		await close();
		throw error;
	}
}
