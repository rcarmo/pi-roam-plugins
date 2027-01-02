#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
function scriptSources(dir: string): string[] {
	return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return path === join("scripts", "site") ? [path] : scriptSources(path);
		return entry.isFile() && /\.(?:tsx?|mts)$/.test(entry.name) ? [path] : [];
	});
}
const write = process.argv[2] === "--write";
if (process.argv.length > 3 || (process.argv.length === 3 && !write))
	throw new Error("Use bun scripts/source-format.ts [--write]");
const tests = readdirSync(root).filter((file) => file.endsWith(".test.ts"));
const scopes = ["build.ts", ...tests, ...scriptSources("scripts")];
const biome = join(root, "node_modules/.bin/biome");
const result = spawnSync(
	biome,
	["check", ...(write ? ["--write", "plugins", "shared"] : ["--error-on-warnings"]), ...scopes],
	{
		cwd: root,
		stdio: "inherit",
	},
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
