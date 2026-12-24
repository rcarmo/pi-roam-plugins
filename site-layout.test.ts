import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir);
const DOCS = join(ROOT, "docs");

function collectTextFiles(dir: string, acc: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) collectTextFiles(full, acc);
		else if (/\.(html|css|json|svg)$/i.test(entry)) acc.push(full);
	}
	return acc;
}

describe("static catalog site layout & copy hygiene", () => {
	beforeAll(() => {
		// Do not let a previous build hide a regression in the generator.
		const proc = Bun.spawnSync(["bun", "build.ts"], { cwd: ROOT, stderr: "inherit" });
		expect(proc.exitCode).toBe(0);
	});

	test("links every page to the current stylesheet digest", () => {
		const css = readFileSync(join(DOCS, "assets/style.css"), "utf8");
		const hash = createHash("sha256").update(css).digest("hex").slice(0, 10);
		expect(readFileSync(join(DOCS, `assets/style.${hash}.css`), "utf8")).toBe(css);
		for (const file of collectTextFiles(DOCS).filter((path) => path.endsWith(".html"))) {
			const href = relative(dirname(file), join(DOCS, "assets/style.css")).replaceAll("\\", "/");
			expect(readFileSync(file, "utf8")).toContain(`<link rel="stylesheet" href="${href}?v=${hash}"`);
		}
	});

	test("places the README lead and install block once above the article", () => {
		for (const slug of readdirSync(join(DOCS, "plugins"))) {
			const html = readFileSync(join(DOCS, "plugins", slug, "index.html"), "utf8");
			const lead = html.match(/<\/div>\s*<p class="hero-lead">([\s\S]*?)<\/p>/)?.[1];
			expect(lead).toBeTruthy();
			expect(html).toMatch(/<\/section>\s*<div class="cmd-box col-media">/);
			const article = html.split('<article class="prose">')[1].split("</article>")[0];
			expect(article).not.toContain(lead!);
			expect(article).not.toContain("pi-roam plugin install ");
		}
	});

	test("renders wide horizontal Pele diagrams with rounded boxes and orthogonal turns", () => {
		const css = readFileSync(join(DOCS, "assets/style.css"), "utf8");
		expect(css).toContain("--pele-radius: 8px;");
		expect(css).toMatch(/\.prose > \.diagram-wrap,[^{]*\{[^}]*var\(--col-media\)/);
		expect(css).toMatch(/\.diagram-wrap > svg\.pele\s*\{[^}]*width: 100%;[^}]*min-width: var\(--diagram-min\)/);
		for (const slug of ["subscriptions", "telemetry", "themes"]) {
			const html = readFileSync(join(DOCS, "plugins", slug, "index.html"), "utf8");
			const svg = html.match(/<figure class="diagram-wrap pele-diagram"[^>]*>(<svg [\s\S]*?<\/svg>)/)?.[1] ?? "";
			expect(svg).toContain('class="pele pele-flowchart"');
			expect(svg).toContain("rx:var(--_r)");
			expect(svg).not.toContain("<script");
			expect(html).not.toContain("language-mermaid");
			const [, width, height] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/) ?? [];
			expect(Number(width)).toBeGreaterThan(Number(height));
			const edges = Array.from(svg.matchAll(/<g class="pele-edge"[^>]*><path d="([^"]+)"/g), (m) => m[1]);
			expect(edges.some((path) => path.includes("Q"))).toBe(true);
			for (const path of edges) {
				// Include quadratic control points: each run to and from a corner must be axis-aligned.
				const points = path
					.replace(/[MLQ]/g, " ")
					.trim()
					.split(/\s+/)
					.map((p) => p.split(",").map(Number));
				for (let i = 1; i < points.length; i++) {
					const [x, y] = points[i];
					expect(x === points[i - 1][0] || y === points[i - 1][1]).toBe(true);
				}
			}
		}
	});

	test("builds ./docs with centered prose, symmetric media/grid breakouts, and full-bleed header/footer", () => {
		const css = readFileSync(join(DOCS, "assets", "style.css"), "utf8");
		expect(css).toContain("--col-prose: 42rem;");
		expect(css).toContain("--col-media: 56rem;");
		expect(css).toContain("--col-wide: 68rem;");
		expect(css).toMatch(/\.topbar\s*\{[^}]*width:\s*100%/);
		expect(css).toMatch(/\.site-footer\s*\{[^}]*width:\s*100%/);
		expect(css).toMatch(/\.col-prose\s*\{[^}]*margin-inline:\s*auto/);
		expect(css).toMatch(/\.col-wide\s*\{[^}]*margin-inline:\s*auto/);
		expect(css).toContain(".prose > .table-wrap");
		expect(css).toContain(".prose > p:has(> a:only-child > img:only-child)");

		const indexHtml = readFileSync(join(DOCS, "index.html"), "utf8");
		expect(indexHtml).toContain('<header class="topbar">');
		expect(indexHtml).toContain('<section class="hero col-prose">');
		expect(indexHtml).toContain('<div class="toolbar col-wide">');
		expect(indexHtml).toContain('<footer class="site-footer">');

		const themesHtml = readFileSync(join(DOCS, "plugins", "themes", "index.html"), "utf8");
		expect(themesHtml).toContain('<section class="hero col-prose">');
		expect(themesHtml).toContain('<article class="prose"');
		expect(themesHtml).toContain('src="../../assets/screenshots/themes-dialog.png"');
	});

	test("keeps user-facing docs free of Kintsugi and PiClaw inside-baseball references", () => {
		const files = collectTextFiles(DOCS);
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const content = readFileSync(file, "utf8");
			expect(content).not.toMatch(/kintsugi|piclaw/i);
		}
		const rootReadme = readFileSync(join(ROOT, "README.md"), "utf8");
		expect(rootReadme).not.toMatch(/kintsugi|piclaw/i);
	});

	test("never passes raw DOM nodes to assert.equal/notEqual/deepEqual in plugin tests (jsdom inspect OOM guard)", () => {
		const pluginsDir = join(ROOT, "plugins");
		const violations: string[] = [];

		const splitTopLevelArgs = (src: string): string[] => {
			const args: string[] = [];
			let depth = 0;
			let quote: string | null = null;
			let start = 0;
			for (let i = 0; i < src.length; i += 1) {
				const ch = src[i]!;
				if (quote) {
					if (ch === "\\") i += 1;
					else if (ch === quote) quote = null;
					continue;
				}
				if (ch === '"' || ch === "'" || ch === "`") {
					quote = ch;
					continue;
				}
				if (ch === "(" || ch === "[" || ch === "{") depth += 1;
				else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
				else if (ch === "," && depth === 0) {
					args.push(src.slice(start, i).trim());
					start = i + 1;
				}
			}
			const tail = src.slice(start).trim();
			if (tail) args.push(tail);
			return args;
		};

		const isRawDomNodeExpr = (expr: string): boolean => {
			if (expr.includes("===") || expr.includes("!==")) return false;
			if (
				/\.(?:length|textContent|innerHTML|outerHTML|value|id|tagName|nodeName|className|getAttribute|hasAttribute|style|dataset|disabled|checked|open|scrollTop|scrollLeft|clientWidth|clientHeight)\b/.test(
					expr,
				)
			) {
				return false;
			}
			return /\b(?:querySelector|closest|getElementById)\s*(?:<[^>]*>)?\s*\(|\.(?:parentElement|parentNode|nextElementSibling|previousElementSibling|firstElementChild|lastElementChild|activeElement)\b/.test(
				expr,
			);
		};

		for (const slug of readdirSync(pluginsDir).sort()) {
			const testDir = join(pluginsDir, slug, "test");
			if (!statSync(join(pluginsDir, slug)).isDirectory()) continue;
			let testFiles: string[] = [];
			try {
				testFiles = readdirSync(testDir).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));
			} catch {
				continue;
			}
			for (const file of testFiles.sort()) {
				const full = join(testDir, file);
				const src = readFileSync(full, "utf8");
				const assertRe = /assert\.(equal|strictEqual|notEqual|notStrictEqual|deepEqual|deepStrictEqual)\s*\(/g;
				for (const m of src.matchAll(assertRe)) {
					const openParenIdx = m.index! + m[0].length - 1;
					let depth = 1;
					let quote: string | null = null;
					let i = openParenIdx + 1;
					for (; i < src.length && depth > 0; i += 1) {
						const ch = src[i]!;
						if (quote) {
							if (ch === "\\") i += 1;
							else if (ch === quote) quote = null;
							continue;
						}
						if (ch === '"' || ch === "'" || ch === "`") quote = ch;
						else if (ch === "(") depth += 1;
						else if (ch === ")") depth -= 1;
					}
					const body = src.slice(openParenIdx + 1, i - 1);
					const args = splitTopLevelArgs(body).slice(0, 2);
					if (args.some(isRawDomNodeExpr)) {
						const line = src.slice(0, m.index!).split("\n").length;
						violations.push(
							`${slug}/test/${file}:${line}: assert.${m[1]}(${args.join(", ").replace(/\s+/g, " ")})`,
						);
					}
				}
			}
		}

		expect(violations).toEqual([]);
	});

	test("declares migrate iff preference version > 1 across all plugins", () => {
		const pluginsDir = join(ROOT, "plugins");
		const violations: string[] = [];

		for (const slug of readdirSync(pluginsDir).sort()) {
			const plugDir = join(pluginsDir, slug);
			if (!statSync(plugDir).isDirectory()) continue;
			for (const file of readdirSync(plugDir).filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))) {
				const src = readFileSync(join(plugDir, file), "utf8");
				const prefRe = /\.preference(?:<[^>]+>)?\s*\(\s*["']([^"']+)["']\s*,\s*\{([\s\S]*?)\}\s*\)/g;
				for (const m of src.matchAll(prefRe)) {
					const prefName = m[1]!;
					const body = m[2]!;
					const verMatch = body.match(/\bversion\s*:\s*(\d+)\b/);
					if (!verMatch) continue;
					const version = Number(verMatch[1]);
					const hasMigrate = /\bmigrate\s*[:(]/.test(body);
					if (version > 1 !== hasMigrate) {
						violations.push(
							`${slug}/${file}: preference "${prefName}" has version=${version} and migrate=${hasMigrate}`,
						);
					}
				}
			}
		}

		expect(violations).toEqual([]);
	});
});
