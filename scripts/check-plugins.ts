#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import { requestedPlugins } from "./lib/plugin-selection.ts";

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
	.filter(
		(e) =>
			e.isDirectory() &&
			/^[a-z][a-z0-9]*$/u.test(e.name) &&
			existsSync(join(repoRoot, "plugins", e.name, "plugin.json")),
	)
	.map((e) => e.name)
	.sort();

const mode = process.argv[2];
if (mode !== undefined && mode !== "--repository" && mode !== "--plugin") throw new Error("Unsupported check mode");
const slugs =
	mode === "--repository"
		? []
		: requestedPlugins(
				allSlugs,
				process.env.SELECTED_PLUGINS,
				process.env.GITHUB_ACTIONS === "true" || mode === "--plugin",
			);

if (mode !== "--plugin") {
	const sourceDir = join(repoRoot, "shared/markdown-source");
	const rootDependencies = (await Bun.file(join(repoRoot, "package.json")).json()).dependencies ?? {};
	// Chord checks the manifest nearest the importer, even when node_modules already has the package.
	const transpiler = new Bun.Transpiler({ loader: "tsx" });
	for (const file of ["code-mirror-source.tsx", "markdown-source.ts"]) {
		for (const { path } of transpiler.scanImports(await Bun.file(join(sourceDir, file)).text())) {
			if (
				path.startsWith(".") ||
				path === "react" ||
				path === "react/jsx-runtime" ||
				path === "react/jsx-dev-runtime"
			)
				continue;
			const name = path
				.split("/")
				.slice(0, path.startsWith("@") ? 2 : 1)
				.join("/");
			if (!rootDependencies[name])
				throw new Error(`shared/markdown-source/${file}: declare ${name} in the root dependencies`);
		}
	}

	// npm can hoist the SDK's pinned View for @codemirror/language and give a plugin
	// a second copy. The highlighter then registers on a facet the editor never reads.
	const viewPackage = "@codemirror/view";
	const sdk = await Bun.file(join(repoRoot, "node_modules/@earendil-works/pi-roam/package.json")).json();
	const sdkView = sdk.dependencies[viewPackage];
	if (rootDependencies[viewPackage] !== sdkView) {
		throw new Error(`Root ${viewPackage} pin must match the SDK (${sdkView})`);
	}
	const shared = createRequire(join(sourceDir, "code-mirror-source.tsx"));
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
			throw new Error(
				`plugins/${slug}: share ${viewPackage} with the highlighter (SDK: ${sdkView}, plugin: ${range})`,
			);
		}
	}

	console.log(`Checking monorepo discovery with ${piRoamBin}...`);
	const repoFindings = JSON.parse(
		await runChecked([piRoamBin, "plugin", "check", repoRoot, "--json"], "monorepo plugin check"),
	);
	if (Array.isArray(repoFindings) && repoFindings.length > 0) {
		console.error("Monorepo plugin check reported findings:", repoFindings);
		process.exit(1);
	}

	await runChecked([process.execPath, "scripts/check-source-quality.ts"], "source quality");
	await runChecked([process.execPath, "scripts/vendor-inventory.ts", "--check"], "vendor inventory");
	await runChecked([process.execPath, "run", "check:site"], "biome root tests and scripts");
	await runChecked([tscBin, "-p", join(repoRoot, "tsconfig.scripts.json")], "tsc root tests and scripts");
	await runChecked([biomeBin, "check", "--error-on-warnings", join(repoRoot, "shared")], "biome shared sources");
	await runChecked([tscBin, "-p", join(repoRoot, "shared/tsconfig.json")], "tsc shared components");
}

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
