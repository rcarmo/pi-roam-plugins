import type { CatalogEntry } from "../sync-catalog.ts";

type Plugin = Pick<CatalogEntry, "path" | "updatedAt">;

function commitTime(root: string, path: string, diffPattern?: string): number | undefined {
	try {
		const args = ["git", "log", "-1", "--format=%ct"];
		if (diffPattern) args.push("-G", diffPattern);
		const result = Bun.spawnSync([...args, "--", path], { cwd: root, stderr: "ignore" });
		const time = result.stdout.toString().trim();
		if (result.exitCode === 0 && /^\d+$/.test(time)) return Number(time);
	} catch {
		// Git is optional when building from an exported source tree.
	}
}

export function pluginsByReadmeUpdate<T extends Plugin>(root: string, plugins: readonly T[]): T[] {
	return plugins
		.map((plugin) => ({
			plugin,
			readmeTime: commitTime(root, `${plugin.path}/README.md`) ?? (Date.parse(plugin.updatedAt) / 1000 || 0),
			// A batch documentation commit can leave many plugins with the same timestamp.
			versionTime: commitTime(root, `${plugin.path}/plugin.json`, '^[[:space:]]*"version"[[:space:]]*:') ?? 0,
		}))
		.sort((a, b) => b.readmeTime - a.readmeTime || b.versionTime - a.versionTime)
		.map(({ plugin }) => plugin);
}
