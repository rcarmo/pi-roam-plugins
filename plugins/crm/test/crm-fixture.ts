// Stage CRM with its shared loading control in a catalogue-shaped test source.
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

export async function stageCrm(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "roam-crm-plugin-"));
	try {
		await mkdir(join(root, "plugins"), { recursive: true });
		const tasks = await Promise.allSettled([
			writeFile(
				join(root, "package.json"),
				JSON.stringify({
					private: true,
					type: "module",
					workspaces: ["plugins/*"],
					chord: { plugins: ["plugins/*"] },
				}),
			),
			cp(join(REPO, "plugins", "crm"), join(root, "plugins", "crm"), {
				recursive: true,
				filter: (path) => !path.endsWith("node_modules"),
			}),
			cp(join(REPO, "shared"), join(root, "shared"), { recursive: true }),
			...["postal-mime", "parse5", "entities"].map((name) =>
				cp(join(REPO, "node_modules", name), join(root, "node_modules", name), {
					recursive: true,
					dereference: true,
				}),
			),
		]);
		for (const task of tasks) if (task.status === "rejected") throw task.reason;
		return root;
	} catch (error) {
		await rm(root, { force: true, recursive: true });
		throw error;
	}
}
