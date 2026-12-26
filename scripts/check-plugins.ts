#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const localPiRoam = resolve(repoRoot, "node_modules/.bin/pi-roam");
const piRoamBin = existsSync(localPiRoam) ? localPiRoam : "pi-roam";
const tscBin = resolve(repoRoot, "node_modules/.bin/tsc");
const biomeBin = resolve(repoRoot, "node_modules/.bin/biome");

async function runChecked(cmd: string[], label: string, cwd = repoRoot): Promise<string> {
	const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		console.error(`FAIL: ${label}\n${stdout}\n${stderr}`);
		process.exit(code);
	}
	return stdout;
}

const entries = await readdir(join(repoRoot, "plugins"), { withFileTypes: true });
const allSlugs = entries
	.filter((e) => e.isDirectory() && !e.name.startsWith("."))
	.map((e) => e.name)
	.sort();

// npm can hoist the SDK's pinned View for @codemirror/language and give a plugin
// a second copy. The highlighter then registers on a facet the editor never reads.
const viewPackage = "@codemirror/view";
const sdk = await Bun.file(join(repoRoot, "node_modules/@earendil-works/pi-roam/package.json")).json();
const sdkView = sdk.dependencies[viewPackage];
const shared = createRequire(join(repoRoot, "shared/markdown-source/code-mirror-source.tsx"));
const sharedView = shared.resolve(viewPackage);
for (const slug of allSlugs) {
	const manifest = join(repoRoot, "plugins", slug, "package.json");
	const range = (await Bun.file(manifest).json()).dependencies?.[viewPackage];
	if (!range) continue;
	const plugin = createRequire(manifest);
	const language = createRequire(plugin.resolve("@codemirror/language"));
	if (
		!Bun.semver.satisfies(sdkView, range) ||
		plugin.resolve(viewPackage) !== sharedView ||
		language.resolve(viewPackage) !== sharedView ||
		createRequire(shared.resolve("@codemirror/language")).resolve(viewPackage) !== sharedView
	) {
		throw new Error(`plugins/${slug}: share ${viewPackage} with the highlighter (SDK: ${sdkView}, plugin: ${range})`);
	}
}

const filterEnv = (process.env.SELECTED_PLUGINS ?? "")
	.split(",")
	.map((s) => s.trim())
	.filter(Boolean);

const slugs = filterEnv.length > 0 ? allSlugs.filter((s) => filterEnv.includes(s)) : allSlugs;

console.log(`Checking monorepo discovery with ${piRoamBin}...`);
const repoFindings = JSON.parse(
	await runChecked([piRoamBin, "plugin", "check", repoRoot, "--json"], "monorepo plugin check"),
);
if (Array.isArray(repoFindings) && repoFindings.length > 0) {
	console.error("Monorepo plugin check reported findings:", repoFindings);
	process.exit(1);
}

await runChecked([biomeBin, "check", "--error-on-warnings", join(repoRoot, "shared")], "biome shared sources");

for (const slug of slugs) {
	const dir = join(repoRoot, "plugins", slug);
	console.log(`Checking plugins/${slug}...`);
	const findings = JSON.parse(await runChecked([piRoamBin, "plugin", "check", dir, "--json"], `plugin check ${slug}`));
	if (Array.isArray(findings) && findings.length > 0) {
		console.error(`plugins/${slug} reported findings:`, findings);
		process.exit(1);
	}
	await runChecked([tscBin, "-p", join(dir, "tsconfig.json")], `tsc plugins/${slug}`);
	await runChecked([biomeBin, "check", "--error-on-warnings", dir], `biome plugins/${slug}`);
}

console.log(`All checks passed (${slugs.length} plugin(s)).`);
