import { constants } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
const host = new Set(["react", "react-dom", "@earendil-works/pi-roam"]);
type Manifest = {
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
};
async function copyRuntime(root: string) {
	const copied = new Set<string>();
	async function add(at: string, name: string, optional = false): Promise<void> {
		if (host.has(name)) return;
		let found: { path: string; manifest: Manifest } | undefined;
		for (let here = at; here.startsWith(repo); here = dirname(here)) {
			const path = join(here, "node_modules", name);
			try {
				found = { path, manifest: JSON.parse(await readFile(join(path, "package.json"), "utf8")) };
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		if (!found) {
			if (optional) return;
			throw new Error(`Missing installed test package ${name}`);
		}
		const { path, manifest } = found;
		if (copied.has(path)) return;
		copied.add(path);
		await cp(path, join(root, relative(repo, path)), {
			recursive: true,
			mode: constants.COPYFILE_FICLONE,
			filter: (entry) => basename(entry) !== "node_modules",
		});
		await Promise.all([
			...Object.keys(manifest.dependencies ?? {}).map((dependency) => add(path, dependency)),
			...Object.keys({ ...manifest.optionalDependencies, ...manifest.peerDependencies }).map((dependency) =>
				add(path, dependency, true),
			),
		]);
	}
	await add(repo, "@puckeditor/core");
	await add(repo, "saxes");
}

export async function stagePuck(browser = false) {
	const root = await mkdtemp(join(tmpdir(), "puck-stage-"));
	const close = () => rm(root, { force: true, recursive: true });
	try {
		const plugin = await stagePlugin(root, "puck", browser ? [] : ["saxes", "xmlchars"]);
		// Chord refuses dependencies linked out of the installation. Stage physical copies from the lock.
		if (browser) await copyRuntime(root);
		return { root, plugin, close };
	} catch (error) {
		await close();
		throw error;
	}
}
