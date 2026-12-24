import { cp, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** A catalog-shaped test source with one plugin. No other catalog plugin can satisfy its imports. */
export async function stagePlugin(root: string, slug: string): Promise<string> {
	const pluginDir = join(root, "plugins", slug);
	await mkdir(join(root, "plugins"), { recursive: true });
	await Promise.all([
		cp(join(repoRoot, "plugins", slug), pluginDir, {
			recursive: true,
			filter: (path) => basename(path) !== "node_modules",
		}),
		cp(join(repoRoot, "shared"), join(root, "shared"), { recursive: true }),
		writeFile(
			join(root, "package.json"),
			JSON.stringify({
				private: true,
				type: "module",
				workspaces: ["plugins/*"],
				chord: { plugins: ["plugins/*"] },
			}),
		),
	]);
	return pluginDir;
}
