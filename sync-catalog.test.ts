import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPureCommonMark, generateCatalog } from "./scripts/sync-catalog.ts";

describe("sync-catalog", () => {
	test("generates deterministic catalog metadata for valid plugins", async () => {
		const root = await mkdtemp(join(tmpdir(), "piroam-cat-"));
		try {
			const docs = join(root, "plugins", "alpha", "docs");
			await mkdir(docs, { recursive: true });
			const guide = join(docs, "agent-guide.md");
			await writeFile(guide, "# Alpha agent guide\n\nUse Alpha to work with fixtures.\n");
			await writeFile(join(root, "package.json"), JSON.stringify({ name: "test", private: true }));
			await writeFile(
				join(root, "plugins", "alpha", "plugin.json"),
				JSON.stringify({
					name: "rcarmo.alpha",
					version: "0.2.0",
					title: "Alpha Tool",
					description: "Alpha plugin description.",
					icon: "bolt",
					default: "off",
					requires: ["pi.harness"],
				}),
			);
			await writeFile(
				join(root, "plugins", "alpha", "package.json"),
				JSON.stringify({
					name: "@rcarmo/pi-roam-plugin-alpha",
					version: "0.2.0",
					peerDependencies: { "@earendil-works/pi-roam": "^1.10.0" },
					roam: {
						owner: "rcarmo",
						contributors: ["rcarmo", "octocat"],
						tags: ["tools", "alpha"],
					},
				}),
			);
			await writeFile(join(root, "plugins", "alpha", "README.md"), "# Alpha Tool\n\nBody.\n");
			const changelogPath = join(root, "plugins", "alpha", "CHANGELOG.md");
			await writeFile(
				changelogPath,
				"## [0.3.0] - 2026-03-01\n\n- Unshipped.\n\n## [0.2.0] - 2026-02-01\n\n- Initial.\n",
			);
			await writeFile(
				join(root, "catalog.json"),
				JSON.stringify({ plugins: [{ slug: "alpha", version: "0.2.0", updatedAt: "2026-01-31" }] }),
			);
			await writeFile(join(root, "plugins", "alpha", "icon.svg"), "<svg></svg>\n");
			await writeFile(join(root, "plugins", "alpha", "server.ts"), "export default {};\n");

			const catalog = await generateCatalog(root);
			expect(catalog.version).toBe(1);
			expect(catalog.plugins).toHaveLength(1);
			expect(catalog.plugins[0]?.updatedAt).toBe("2026-02-01");
			expect(catalog.plugins[0]?.pluginName).toBe("rcarmo.alpha");
			expect(catalog.plugins[0]?.iconSvg).toBe("plugins/alpha/icon.svg");
			expect(catalog.plugins[0]?.facets).toEqual(["server"]);
			expect(catalog.plugins[0]?.tags).toEqual(["alpha", "tools"]);
			expect(catalog.plugins[0]?.owner).toEqual({ login: "rcarmo", url: "https://github.com/rcarmo" });
			expect(catalog.plugins[0]?.contributors).toEqual([{ login: "octocat", url: "https://github.com/octocat" }]);

			await writeFile(changelogPath, "## [0.2.0]\n\n- Initial.\n");
			expect((await generateCatalog(root)).plugins[0]?.updatedAt).toBe("2026-01-31");

			await writeFile(guide, "# Alpha agent guide\n\n<p>Raw HTML</p>\n");
			await expect(generateCatalog(root)).rejects.toThrow(/agent-guide\.md: raw HTML/);
			await rm(guide);
			await expect(generateCatalog(root)).rejects.toThrow(/missing docs\/agent-guide\.md/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("rejects forbidden host packages in runtime dependencies", async () => {
		const root = await mkdtemp(join(tmpdir(), "piroam-cat-bad-"));
		try {
			const docs = join(root, "plugins", "bad", "docs");
			await mkdir(docs, { recursive: true });
			await writeFile(join(docs, "agent-guide.md"), "# Agent guide\n\nA fixture.\n");
			await writeFile(join(root, "package.json"), JSON.stringify({ name: "test", private: true }));
			await writeFile(
				join(root, "plugins", "bad", "plugin.json"),
				JSON.stringify({
					name: "rcarmo.bad",
					version: "0.1.0",
					title: "Bad",
					description: "Bad.",
					default: "off",
				}),
			);
			await writeFile(
				join(root, "plugins", "bad", "package.json"),
				JSON.stringify({
					name: "@rcarmo/bad",
					version: "0.1.0",
					dependencies: { react: "19.3.0" },
					peerDependencies: { "@earendil-works/pi-roam": "^1.10.0" },
				}),
			);
			await writeFile(join(root, "plugins", "bad", "README.md"), "# Bad\n");
			await writeFile(join(root, "plugins", "bad", "CHANGELOG.md"), "## [0.1.0]\n");
			await writeFile(join(root, "plugins", "bad", "server.ts"), "export default {};\n");

			await expect(generateCatalog(root)).rejects.toThrow(/host package "react"/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("rejects raw HTML in plugin READMEs while allowing HTML inside code spans/fences", () => {
		expect(() =>
			assertPureCommonMark(
				'# Sample counter\n\nUse `<picture>` in HTML.\n\n```html\n<img src="x"/>\n```\n',
				"ok.md",
			),
		).not.toThrow();
		expect(() =>
			assertPureCommonMark('# Sample counter\n\n<picture><img src="./icon.svg"/></picture>\n', "bad.md"),
		).toThrow(/raw HTML/);
	});

	test("allows HTML comments, rejects custom tags, accepts autolinks and code blocks", () => {
		expect(() => assertPureCommonMark("<!-- note -->", "ok.md")).not.toThrow();
		expect(() =>
			assertPureCommonMark("Keep <!-- note\nsecond line -->this.\n\n<!-- note --> Also this.", "ok.md"),
		).not.toThrow();
		expect(() => assertPureCommonMark("<!-- unfinished", "bad.md")).toThrow(/raw HTML/);
		expect(() => assertPureCommonMark("<!-- first --> <img src=x> <!-- last -->", "bad.md")).toThrow(/raw HTML/);
		expect(() => assertPureCommonMark("<!-- note --><script>alert(1)</script>", "bad.md")).toThrow(/raw HTML/);
		expect(() => assertPureCommonMark("Inline <example-card>text</example-card> markup.", "bad.md")).toThrow(
			/raw HTML/,
		);
		expect(() => assertPureCommonMark("<https://example.test/>\n\n    <example-card>\n", "ok.md")).not.toThrow();
	});

	test("enforces rcarmo.<slug> single-word plugin namespacing", async () => {
		const root = await mkdtemp(join(tmpdir(), "piroam-cat-ns-"));
		try {
			await mkdir(join(root, "plugins", "alpha"), { recursive: true });
			await writeFile(join(root, "package.json"), JSON.stringify({ name: "test", private: true }));
			await writeFile(
				join(root, "plugins", "alpha", "plugin.json"),
				JSON.stringify({
					name: "other.alpha",
					version: "0.1.0",
					title: "Alpha",
					description: "Alpha.",
					default: "off",
				}),
			);
			await writeFile(
				join(root, "plugins", "alpha", "package.json"),
				JSON.stringify({
					name: "@rcarmo/alpha",
					version: "0.1.0",
					peerDependencies: { "@earendil-works/pi-roam": "^1.10.0" },
				}),
			);
			await writeFile(join(root, "plugins", "alpha", "README.md"), "# Alpha\n");
			await writeFile(join(root, "plugins", "alpha", "CHANGELOG.md"), "## [0.1.0]\n");
			await writeFile(join(root, "plugins", "alpha", "server.ts"), "export default {};\n");

			await expect(generateCatalog(root)).rejects.toThrow(/must equal "rcarmo\.alpha"/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

test("the pane matrix records every implemented plugin exactly once, including native request exceptions", async () => {
	const matrix = await Bun.file(join(import.meta.dir, "PANE-CAPABILITIES.md")).text();
	const rows = Array.from(matrix.matchAll(/^\| \[[^\]]+\]\(plugins\/(\w+)\/\) \|/gm), ([, slug]) => slug);
	const native = matrix.split("## Native request surfaces\n")[1]?.split("\n## ")[0] ?? "";
	const exceptions = Array.from(
		native.matchAll(
			/^- \[[^\]]+\]\(plugins\/(\w+)\/\) uses the native .*\. It has no pane or workspace Thing of its own\.$/gm,
		),
		([, slug]) => slug,
	);
	const shipped = Array.from(
		new Bun.Glob("plugins/*/plugin.json").scanSync({ cwd: import.meta.dir }),
		(file) => file.split("/")[1],
	);
	expect([...rows, ...exceptions].sort()).toEqual(shipped.sort());
});

test("the root README links every shipped plugin once with its manifest title and ID", async () => {
	const readme = await Bun.file(join(import.meta.dir, "README.md")).text();
	const rows = Array.from(
		readme.matchAll(/\| \[([^\]]+)\]\(plugins\/(\w+)\/\) \| `([^`]+)` \|/g),
		([, title, slug, name]) => [slug, title, name],
	);
	const shipped = [];
	for (const file of new Bun.Glob("plugins/*/plugin.json").scanSync({ cwd: import.meta.dir })) {
		const { title, name } = await Bun.file(join(import.meta.dir, file)).json();
		shipped.push([file.split("/")[1], title, name]);
	}
	expect(rows.sort()).toEqual(shipped.sort());
});
