#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scope = "tracked third-party files under plugins/*/vendor/";
const output = "vendor-inventory.json";
// These files explain or recreate vendor inputs. They are maintained in this repo, not vendor payloads.
const localFiles = new Set([
	"plugins/drawio/vendor/PROVENANCE.md",
	"plugins/images/vendor/PROVENANCE.md",
	"plugins/images/vendor/corresponding-source.md",
	"plugins/images/vendor/fonts/derive-niphra.py",
]);

export function inventory(root: string) {
	root = realpathSync(root);
	const git = spawnSync("git", ["ls-files", "--cached", "-z", "--", ":(glob)plugins/*/vendor/**"], {
		cwd: root,
		encoding: "utf8",
	});
	if (git.error || git.status !== 0)
		throw new Error("Cannot list tracked vendor files", { cause: git.error ?? git.stderr });
	const paths = [...new Set(git.stdout.split("\0").filter((path) => path && !localFiles.has(path)))].sort();
	const files = paths.map((path) => {
		const file = resolve(root, path);
		if (!existsSync(file) || !lstatSync(file).isFile() || realpathSync(file) !== file) {
			throw new Error(`${path}: expected a tracked regular file without symbolic links`);
		}
		const data = readFileSync(file);
		return { path, bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") };
	});
	return { schemaVersion: 1, scope, files };
}

export function syncVendor(root: string, mode: "--check" | "--write") {
	const expected = `${JSON.stringify(inventory(root), null, 2)}\n`;
	const file = resolve(root, output);
	if (mode === "--write") {
		writeFileSync(file, expected);
	} else if (!existsSync(file) || readFileSync(file, "utf8") !== expected) {
		throw new Error(
			`${output} differs from tracked vendor files. Inspect the changes, then run bun run sync:vendor.`,
		);
	}
}

const file = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === file) {
	const mode = process.argv[2];
	if ((mode !== "--check" && mode !== "--write") || process.argv.length !== 3) {
		throw new Error("Use bun scripts/vendor-inventory.ts --check or --write");
	}
	syncVendor(fileURLToPath(new URL("../", import.meta.url)), mode);
	console.log(mode === "--check" ? "Tracked vendor inventory matches." : "Updated vendor-inventory.json.");
}
