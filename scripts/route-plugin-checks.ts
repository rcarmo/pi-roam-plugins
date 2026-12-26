#!/usr/bin/env bun
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

// Only files used by the static site. Plugin Markdown also ships in Settings.
const siteFiles = new Set([
	"README.md",
	"DESIGN.md",
	"build.ts",
	"site-layout.test.ts",
	"scripts/lib/catalog-order.ts",
	"scripts/lib/catalog-theme.ts",
	"scripts/lib/social-cards.ts",
]);

function siteFile(file: string): boolean {
	return (
		siteFiles.has(file) ||
		/^(docs|assets\/screenshots|scripts\/site)\//.test(file) ||
		/^shared\/(?:[\w-]+\/)?README\.md$/.test(file) ||
		/^shared\/[a-z][a-z0-9-]*\/preview\/(?:index\.ts|client\.ts|style\.css)$/.test(file)
	);
}

export function selectPluginsForChangedFiles(changedFiles: readonly string[], allSlugs: readonly string[]): string[] {
	if (!changedFiles.length) return [...allSlugs];
	if (changedFiles.every(siteFile)) return [];
	const touched = new Set<string>();
	for (const file of changedFiles) {
		if (file === "catalog.json" || siteFile(file)) continue;
		const match = /^plugins\/([^/]+)\//.exec(file);
		if (match && allSlugs.includes(match[1]!)) {
			touched.add(match[1]!);
			continue;
		}
		return [...allSlugs];
	}
	return touched.size > 0 ? [...touched].sort() : [...allSlugs];
}

export function diffRange(event: string, base: string, head: string): string | undefined {
	const valid = (sha: string) => /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha);
	if (!valid(base) || !valid(head)) return;
	if (event === "pull_request") return `${base}...${head}`;
	if (event === "push") return `${base}..${head}`;
}

if (import.meta.main) {
	const root = resolve(import.meta.dir, "..");
	const entries = await readdir(join(root, "plugins"), { withFileTypes: true });
	const slugs = entries
		.filter((e) => e.isDirectory() && !e.name.startsWith("."))
		.map((e) => e.name)
		.sort();
	const { EVENT_NAME = "", BASE_SHA = "", HEAD_SHA = "", GITHUB_OUTPUT } = process.env;
	const range = diffRange(EVENT_NAME, BASE_SHA, HEAD_SHA);
	let files: string[] = [];
	if (range) {
		// See both ends of a rename. NUL separates paths even when a name contains a newline.
		const diff = Bun.spawnSync(["git", "diff", "--no-renames", "--name-only", "-z", range, "--"], { cwd: root });
		if (diff.exitCode === 0) files = diff.stdout.toString().split("\0").filter(Boolean);
	}
	const selected = selectPluginsForChangedFiles(files, slugs);
	const siteOnly = files.length > 0 && selected.length === 0 && files.every(siteFile);
	// Keep the full integration suite on main whenever a runtime file changes.
	const csv = (EVENT_NAME === "push" && !siteOnly ? slugs : selected).join(",");
	if (GITHUB_OUTPUT) await Bun.write(GITHUB_OUTPUT, `plugins=${csv}\nsite_only=${siteOnly}\n`);
	console.log(siteOnly ? "Site only: repository tests and static build" : `Plugin checks: ${csv}`);
}
