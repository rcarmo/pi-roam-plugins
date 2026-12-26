import { describe, expect, test } from "bun:test";
import { diffRange, selectPluginsForChangedFiles } from "./scripts/route-plugin-checks.ts";

describe("route-plugin-checks", () => {
	const slugs = ["alpha", "beta", "gamma"];

	test("routes single-plugin changes alongside catalog.json to that plugin only", () => {
		expect(selectPluginsForChangedFiles(["plugins/beta/server.ts", "catalog.json"], slugs)).toEqual(["beta"]);
	});

	test("routes shared source and script changes to all plugins", () => {
		expect(selectPluginsForChangedFiles(["shared/workspace-finder/path-typeahead.tsx"], slugs)).toEqual(slugs);
		expect(selectPluginsForChangedFiles(["scripts/sync-catalog.ts", "plugins/alpha/web.tsx"], slugs)).toEqual(slugs);
	});

	test("only direct site changes can skip the plugin suites", () => {
		const site = [
			"README.md",
			"DESIGN.md",
			"build.ts",
			"site-layout.test.ts",
			"scripts/site/previews.ts",
			"scripts/lib/catalog-order.ts",
			"shared/README.md",
			"shared/send-to-agent/README.md",
			"shared/metric-grid/preview/index.ts",
			"shared/target-picker/preview/client.ts",
			"shared/target-picker/preview/style.css",
			"assets/screenshots/demo.png",
		];
		expect(selectPluginsForChangedFiles(site, slugs)).toEqual([]);
		expect(selectPluginsForChangedFiles([...site, "plugins/alpha/web.tsx"], slugs)).toEqual(["alpha"]);
		expect(selectPluginsForChangedFiles(["plugins/beta/README.md"], slugs)).toEqual(["beta"]);
		for (const file of [
			"shared/send-to-agent/messages.ts",
			"shared/target-picker/preview.ts",
			"plugins/deleted/web.tsx",
			"bun.lock",
			"catalog.json",
			"scripts/generate-icons.ts",
			".github/workflows/build.yml",
		]) {
			expect(selectPluginsForChangedFiles([...site, file], slugs)).toEqual(slugs);
		}
		expect(selectPluginsForChangedFiles([], slugs)).toEqual(slugs);
	});

	test("uses a merge base for PRs and the full before/after range for pushes", () => {
		const a = "a".repeat(40),
			b = "b".repeat(40);
		expect(diffRange("pull_request", a, b)).toBe(`${a}...${b}`);
		expect(diffRange("push", a, b)).toBe(`${a}..${b}`);
		expect(diffRange("push", "0".repeat(40), b)).toBeUndefined();
		expect(diffRange("push", a, "")).toBeUndefined();
		expect(diffRange("workflow_dispatch", a, b)).toBeUndefined();
	});
});
