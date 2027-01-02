#!/usr/bin/env bun
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { requestedPlugins } from "./lib/plugin-selection.ts";
import { stagePlugin } from "./lib/stage-plugin.ts";
import { stageTestPreferences } from "./lib/stage-test-preferences.ts";

const repoRoot = resolve(import.meta.dir, "..");

function resolveNodeBin(): string {
	if (process.env.PI_NODE_BIN && existsSync(process.env.PI_NODE_BIN)) {
		return process.env.PI_NODE_BIN;
	}
	const piRoamOnPath = Bun.which("pi-roam");
	if (piRoamOnPath) {
		try {
			const releaseDir = dirname(dirname(realpathSync(piRoamOnPath)));
			const siblingNode = join(releaseDir, "node", "bin", "node");
			if (existsSync(siblingNode)) return siblingNode;
			const currentNode = join(dirname(dirname(releaseDir)), "current", "node", "bin", "node");
			if (existsSync(currentNode)) return currentNode;
		} catch {
			// Fall back to system node on PATH.
		}
	}
	return "node";
}

const nodeBin = resolveNodeBin();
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
const slugs = requestedPlugins(allSlugs, process.env.SELECTED_PLUGINS, process.env.GITHUB_ACTIONS === "true");

const pattern = process.env.COMPONENT_NAME;
let matchedFiles = 0;
for (const slug of slugs) {
	const testDir = join(repoRoot, "plugins", slug, "test");
	if (!existsSync(testDir)) continue;
	const files = await readdir(testDir);
	const serverTests = files.filter((f) => f.endsWith(".test.ts")).map((f) => join(testDir, f));
	const pageTests = files.filter((f) => f.endsWith(".test.tsx")).map((f) => join(testDir, f));

	if (serverTests.length > 0 && !process.env.COMPONENT_TEST && !pattern) {
		// Run staged offline editor proofs when Chromium is available. The host driver still needs its opt-in.
		const chromium =
			slug === "drawio" || slug === "puck"
				? (process.env.CHROMIUM_BIN ?? Bun.which("chromium") ?? Bun.which("chromium-browser"))
				: undefined;
		const env =
			chromium && process.env.PI_ROAM_BROWSER_TESTS !== "0"
				? { ...process.env, CHROMIUM_BIN: chromium, PI_ROAM_BROWSER_TESTS: "1" }
				: process.env;
		console.log(`Running server tests for plugins/${slug}...`);
		const proc = Bun.spawn(
			[
				nodeBin,
				"--disable-warning=ExperimentalWarning",
				"--import",
				"@earendil-works/pi-roam/v1/testing/register",
				"--test",
				"--test-timeout=120000",
				...serverTests,
			],
			{ cwd: repoRoot, env, stdout: "inherit", stderr: "inherit" },
		);
		if ((await proc.exited) !== 0) process.exit(1);
	}

	const selected = pageTests.filter(
		(file) => !process.env.COMPONENT_TEST || basename(file).includes(process.env.COMPONENT_TEST),
	);
	if (selected.length > 0) {
		matchedFiles += selected.length;
		console.log(`Running Chromium component tests for plugins/${slug}...`);
		// See shared/test/README.md. The SDK treats a nested entry as a standalone plugin,
		// losing shared/ and loading its web facet twice. Only explicit tests opt into its server.
		const root = await mkdtemp(join(tmpdir(), `catalogue-${slug}-`));
		try {
			const wrappers: string[] = [];
			const catalogue = join(root, "catalogue");
			for (const file of selected) {
				const source = await readFile(file, "utf8");
				const directives: string[] = source.match(/^\/\/ roam-test: .+$/gm) ?? [];
				const preferences = /^\/\/ catalogue-test: preferences(?: ([a-z0-9]+))?$/m.exec(source);
				if (preferences) {
					if (/^\/\/ catalogue-test: server$/m.test(source))
						throw new Error(`${file}: choose either preferences or server`);
					const roots: string[] = [];
					for (const name of preferences[1] ? [slug, preferences[1]] : [slug]) {
						const folder = join(root, `preferences-${name}`);
						if (!existsSync(folder)) await stageTestPreferences(folder, name);
						roots.push(folder);
					}
					directives.push(`// roam-test: plugins ${roots.join(" ")}`);
				} else if (/^\/\/ catalogue-test: server$/m.test(source)) {
					if (!existsSync(catalogue)) await stagePlugin(catalogue, slug);
					directives.push(`// roam-test: plugins ${catalogue}`);
				}
				const entry = join(root, basename(file));
				await writeFile(
					entry,
					[
						...directives,
						'import "@earendil-works/pi-roam/v1/testing/component";',
						`import ${JSON.stringify(file)};`,
					].join("\n"),
				);
				wrappers.push(entry);
			}
			const proc = Bun.spawn(
				[
					nodeBin,
					"--disable-warning=ExperimentalWarning",
					"--import",
					"@earendil-works/pi-roam/v1/testing/register",
					"--test",
					"--test-force-exit",
					"--test-concurrency=1",
					...(pattern ? [`--test-name-pattern=${pattern}`] : []),
					...wrappers,
				],
				{ cwd: repoRoot, stdout: "inherit", stderr: "inherit" },
			);
			if ((await proc.exited) !== 0) throw new Error(`Component tests failed for ${slug}`);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}
}

if ((process.env.COMPONENT_TEST || pattern) && !matchedFiles) throw new Error("No component test file matched");
