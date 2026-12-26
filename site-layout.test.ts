import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { JSDOM } from "jsdom";
import { validateExample } from "./scripts/site/components.ts";
import { pluginsByLastChange } from "./scripts/lib/catalog-order.ts";
import { wrapSocialDescription } from "./scripts/lib/social-cards.ts";
import type { Catalog } from "./scripts/sync-catalog.ts";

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
	}, 30_000);

	test("publishes a PNG social card for every catalogue page", () => {
		const ogDir = join(DOCS, "assets", "og");
		const base = "https://rcarmo.github.io/pi-roam-plugins/";
		const pages = [
			{ name: "index", path: "" },
			{ name: "design", path: "design/" },
			{ name: "components", path: "components/" },
			...readdirSync(join(DOCS, "plugins")).map((name) => ({ name, path: `plugins/${name}/` })),
		];
		for (const { name, path } of pages) {
			const html = readFileSync(join(DOCS, path, "index.html"), "utf8");
			const url = `${base}assets/og/${name}.png`;
			expect(html).toContain(`<meta property="og:url" content="${base}${path}"/>`);
			expect(html).toContain(`<meta property="og:image" content="${url}"/>`);
			expect(html).toContain('<meta property="og:image:type" content="image/png"/>');
			expect(html).toContain('<meta property="og:image:width" content="1280"/>');
			expect(html).toContain('<meta property="og:image:height" content="640"/>');
			expect(html).toMatch(/<meta property="og:image:alt" content="[^"]+"\/>/);
			expect(html).toContain('<meta name="twitter:card" content="summary_large_image"/>');
			expect(html).toContain(`<meta name="twitter:image" content="${url}"/>`);
			const light = readFileSync(join(ogDir, `${name}.png`));
			const dark = readFileSync(join(ogDir, `${name}-dark.png`));
			for (const png of [light, dark]) {
				expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
				expect(png.readUInt32BE(16)).toBe(1280);
				expect(png.readUInt32BE(20)).toBe(640);
			}
			expect(light.equals(dark)).toBe(false);
			const svg = readFileSync(join(ogDir, `${name}.svg`), "utf8");
			expect(svg).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)/);
			expect(svg).toContain('<desc id="card-description">');
		}
		expect(readFileSync(join(ogDir, "index.svg"), "utf8")).toContain(
			'<title id="card-title">Pi Roam plugins</title>',
		);
		expect(readFileSync(join(ogDir, "proxmox.svg"), "utf8")).toContain("Inspect Proxmox VE clusters");
	});

	test("publishes one component-owned preview, guide and index entry per shared directory", async () => {
		const folders = readdirSync(join(ROOT, "shared"), { withFileTypes: true })
			.filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
			.map(entry => entry.name).sort();
		const html = readFileSync(join(DOCS, "components/index.html"), "utf8");
		const index = JSON.parse(readFileSync(join(DOCS, "components/index.json"), "utf8"));
		expect(index.map((item: {name:string}) => item.name).sort()).toEqual(folders);
		expect([...html.matchAll(/data-example="([\w-]+)"/g)].map(([,name])=>name).sort()).toEqual(folders);
		for (const item of index) {
			const folder = join(ROOT,"shared",item.name,"preview");
			const declaration = (await import(join(folder,"index.ts"))).default;
			expect(item.summary).toBe(declaration.summary);
			expect(html).toContain(declaration.html);
			expect(item.interactive).toBe(existsSync(join(folder,"client.ts")));
			expect(html).toContain(`href="https://github.com/rcarmo/pi-roam-plugins/blob/main/${item.guide}"`);
			for (const slug of item.users) expect(existsSync(join(DOCS,"plugins",slug,"index.html"))).toBe(true);
		}
		expect(index.find((item:{name:string})=>item.name === "send-to-agent").users).toContain("proxmox");
		expect(html).toContain("<h1>Shared UX components</h1>");
		expect(html).toContain('<a href="../components/" class="active" aria-current="page">Components</a>');
		expect(html).toContain('href="https://github.com/rcarmo/pi-roam-plugins/blob/main/shared/system-map/schema.ts"');
		for (const file of collectTextFiles(DOCS).filter((path) => path.endsWith(".html"))) {
			const page=readFileSync(file, "utf8");
			const componentDir = relative(dirname(file), join(DOCS, "components")).replaceAll("\\", "/") || "../components";
			expect(page.split("</nav>")[0], file).toContain(`href="${componentDir}/"`);
			if (file !== join(DOCS,"components/index.html")) expect(page).not.toContain('assets/examples-');
		}
	});

	test("rejects an incomplete preview, an invalid task or a stale source link", () => {
		const sample = {group:"inspect",summary:"Metrics",entry:"[Path](path.ts)",caption:"Example",html:"<b>1</b>"} as const;
		expect(()=>validateExample("sparkline",{...sample,html:""})).toThrow("needs html");
		expect(()=>validateExample("sparkline",{...sample,group:"old" as never})).toThrow("Unknown task");
		expect(()=>validateExample("sparkline",{...sample,entry:"[Gone](gone.ts)"})).toThrow("Broken entry point");
	});

	test("mounts the local gallery bundle without host plugins, network or analytics", () => {
		const html=readFileSync(join(DOCS,"components/index.html"),"utf8");
		const {window}=new JSDOM(html,{runScripts:"outside-only"});
		try {
			const doc=window.document;
			const script=doc.querySelector('script[src*="examples-"]')!.getAttribute("src")!;
			window.eval(readFileSync(join(DOCS,"components",script),"utf8"));
			const search=doc.querySelector<HTMLInputElement>("#component-filter")!;
			search.value="Proxmox";
			search.dispatchEvent(new window.Event("input"));
			expect(doc.querySelector<HTMLElement>("#metric-grid")!.hidden).toBe(false);
			expect(doc.querySelector<HTMLElement>("#compact-markdown")!.hidden).toBe(true);
			doc.querySelector<HTMLButtonElement>("#reset-filter")!.click();
			expect(doc.activeElement===search).toBe(true);
			const open=doc.querySelector<HTMLButtonElement>("#send-to-agent button")!;
			open.click();
			expect(doc.activeElement?.tagName).toBe("TEXTAREA");
			expect(doc.querySelector("#review-sample button:disabled")?.textContent).toBe("Send");
			doc.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
			expect(doc.activeElement===open).toBe(true);
		} finally {window.close()}
	});

	test("puts plugin UX before the catalogue specification and links to real previews", () => {
		const design=readFileSync(join(DOCS,"design/index.html"),"utf8");
		const gallery=readFileSync(join(DOCS,"components/index.html"),"utf8");
		expect([...design.matchAll(/<h2 id="([^"]+)"/g)].map(([,id])=>id)).toEqual(["components","patterns","plugin-controls-and-themes","catalogue"]);
		expect(design.indexOf("contact-sheet.svg")).toBeGreaterThan(design.indexOf('id="catalogue"'));
		expect(design).toContain("Host controls by task");
		for (const [,name] of design.matchAll(/href="\.\.\/components\/#([\w-]+)"/g)) expect(gallery).toContain(`id="${name}"`);
	});

	test("self-hosts Pi Roam’s Niphra webfonts with their licences", () => {
		const assets = join(DOCS, "assets");
		const css = readFileSync(join(assets, "style.css"), "utf8");
		for (const [family, token] of [
			["Serif", "serif"],
			["Sans", "sans"],
			["Mono", "mono"],
		]) {
			expect(css).toContain(`--font-${token}: "Niphra ${family}"`);
			expect(css).toContain(`font-family: 'Niphra ${family}'`);
		}
		for (const rule of [
			/body\s*\{[^}]*font-family: var\(--font-sans\)/,
			/\.card-desc\s*\{[^}]*font-family: var\(--font-sans\)/,
			/\.hero h1\s*\{[^}]*font-family: var\(--font-serif\)/,
			/\.prose h6\s*\{[^}]*font-family: var\(--font-serif\)/,
		]) {
			expect(css).toMatch(rule);
		}
		const urls = [...css.matchAll(/url\('\.(\/fonts\/niphra-[^']+\.woff2)'\)/g)].map((match) => match[1]);
		expect(urls.length).toBeGreaterThanOrEqual(3);
		const fontDir = dirname(dirname(join(assets, urls[0])));
		for (const url of new Set(urls)) {
			expect(readFileSync(join(assets, url)).subarray(0, 4).toString()).toBe("wOF2");
		}
		for (const name of ["niphra-serif", "niphra-serif-extended", "niphra-sans", "niphra-mono", "niphra-arabic"]) {
			expect(readFileSync(join(fontDir, "licenses", `${name}.txt`), "utf8")).toMatch(/SIL OPEN FONT LICENSE/i);
		}
	});

	test("illustrates each plugin with a local screenshot and selects matching dark captures", () => {
		const dir = join(DOCS, "assets/screenshots");
		const files = new Set(readdirSync(dir));
		for (const slug of readdirSync(join(DOCS, "plugins"))) {
			const html = readFileSync(join(DOCS, "plugins", slug, "index.html"), "utf8");
			const article = html.split('<article class="prose">')[1].split("</article>")[0];
			const shots = [...article.matchAll(/<img [^>]*src="\.\.\/\.\.\/assets\/screenshots\/([\w-]+\.png)"[^>]*>/g)];
			expect(shots.length, slug).toBeGreaterThan(0);
			for (const [image, file] of shots) {
				expect(image).toMatch(/alt="[^"]+"/);
				expect(files.has(file), file).toBe(true);
				const dark = file.replace(/\.png$/, "-dark.png");
				if (!files.has(dark)) continue;
				expect(article).toContain(`<source media="(prefers-color-scheme: dark)" srcset="../../assets/screenshots/${dark}">`);
				const lightPng = readFileSync(join(dir, file));
				const darkPng = readFileSync(join(dir, dark));
				expect(lightPng.subarray(16, 24), file).toEqual(darkPng.subarray(16, 24));
				expect(lightPng.equals(darkPng), file).toBe(false);
			}
		}
	});

	test("wraps social card copy at word boundaries and caps overlong text", () => {
		const fits = (s: string) => s.length <= 17;
		expect(wrapSocialDescription("  First line fits.  Short finish. ", fits)).toEqual([
			"First line fits.",
			"Short finish.",
		]);
		expect(wrapSocialDescription("First line fits. Second line then another line", fits, 2)).toEqual([
			"First line fits.",
			"Second line then…",
		]);
		expect(wrapSocialDescription("💻💻💻💻", (s) => s.length <= 6)).toEqual(["💻💻…"]);
	});

	test("renders available plugins in plugin directory commit order", () => {
		const { plugins } = JSON.parse(readFileSync(join(DOCS, "catalog.json"), "utf8")) as Catalog;
		const html = readFileSync(join(DOCS, "index.html"), "utf8");
		const slugs = [...html.matchAll(/class="card-title" href="plugins\/([^/]+)\/"/g)].map(([, slug]) => slug);
		expect(slugs).toEqual(pluginsByLastChange(ROOT, plugins).map((p) => p.slug));
		expect(html).toContain("Latest plugin changes first");
	});

	test("ranks any same-day plugin change and breaks batch ties by version commit time", () => {
		const root = mkdtempSync(join(tmpdir(), "catalog-order-"));
		const alpha = { path: "plugins/alpha", updatedAt: "2026-01-03" };
		const zeta = { path: "plugins/zeta", updatedAt: "2026-01-01" };
		const mu = { path: "plugins/mu", updatedAt: "2026-01-02" };
		const plugins = [alpha, zeta, mu];
		const git = (args: string[], env = process.env) => {
			const result = Bun.spawnSync(["git", ...args], { cwd: root, env });
			expect(result.exitCode, result.stderr.toString()).toBe(0);
		};
		const commit = (time: string) => {
			git(["add", "."]);
			const date = `2026-01-03T${time}Z`;
			git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--no-gpg-sign", "-qm", time], {
				...process.env,
				GIT_AUTHOR_DATE: date,
				GIT_COMMITTER_DATE: date,
			});
		};
		const change = (plugin: typeof alpha, file: string, text: string) => writeFileSync(join(root, plugin.path, file), text);

		try {
			expect(pluginsByLastChange(root, plugins)).toEqual([alpha, mu, zeta]);
			git(["init", "-q"]);
			for (const plugin of plugins) {
				mkdirSync(join(root, plugin.path), { recursive: true });
				change(plugin, "README.md", "Initial README.\n");
				change(plugin, "plugin.json", '{\n  "version": "0.1.0"\n}\n');
			}
			commit("09:00:00");
			change(zeta, "plugin.json", '{\n  "version": "0.2.0"\n}\n');
			commit("10:00:00");
			change(alpha, "plugin.json", '{\n  "icon": "box",\n  "version": "0.1.0"\n}\n');
			commit("11:00:00");
			change(alpha, "README.md", "Batch edit.\n");
			change(zeta, "README.md", "Batch edit.\n");
			commit("12:00:00");
			change(mu, "README.md", "Later the same day.\n");
			commit("13:00:00");
			expect(pluginsByLastChange(root, plugins)).toEqual([mu, zeta, alpha]);
			change(alpha, "worker.ts", "// No README or version change.\n");
			commit("13:00:01");
			expect(pluginsByLastChange(root, plugins)).toEqual([alpha, mu, zeta]);
			mkdirSync(join(root, zeta.path, "test"));
			change(zeta, "test/view.test.tsx", "// Nested test only.\n");
			commit("13:00:02");
			expect(pluginsByLastChange(root, plugins)).toEqual([zeta, alpha, mu]);
			writeFileSync(join(root, "README.md"), "Catalogue notes.\n");
			commit("13:00:03");
			expect(pluginsByLastChange(root, plugins)).toEqual([zeta, alpha, mu]);
			rmSync(join(root, alpha.path, "worker.ts"));
			commit("13:00:04");
			expect(pluginsByLastChange(root, plugins)).toEqual([alpha, zeta, mu]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("includes the Clarity project once in each page head", () => {
		for (const file of collectTextFiles(DOCS).filter((path) => path.endsWith(".html"))) {
			const html = readFileSync(file, "utf8");
			const head = html.split("</head>")[0];
			expect(head, file).toContain("https://www.clarity.ms/tag/");
			expect(head, file).toContain('"zyux09kn2e"');
			expect(html.match(/www\.clarity\.ms\/tag\//g), file).toHaveLength(1);
		}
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

	test("keeps the install command scroll area square so it cannot clip descenders", () => {
		const css = readFileSync(join(DOCS, "assets/style.css"), "utf8");
		expect(css).toMatch(/\.cmd-box pre\s*\{[^}]*border-radius:\s*0;/);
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
