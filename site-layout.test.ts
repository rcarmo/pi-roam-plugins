import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { JSDOM } from "jsdom";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { pluginsByLastChange } from "./scripts/lib/catalog-order.ts";
import { wrapSocialDescription } from "./scripts/lib/social-cards.ts";
import { configureBookBrowserCache, findBookBrowserCache } from "./scripts/site/book/browser-cache.ts";
import { bookPublicationLabel } from "./scripts/site/book/build-pdf.ts";
import { componentConsumers, validateExample } from "./scripts/site/components.ts";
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
	let scratch: string | undefined;
	let standaloneHtml: string;
	beforeAll(async () => {
		// Use the source HTML from the same audited render we publish, not a second PDF build.
		scratch = mkdtempSync(join(tmpdir(), "catalogue-site-test-"));
		const source = join(scratch, "standalone.html");
		const proc = Bun.spawn(["bun", "build.ts"], {
			cwd: ROOT,
			env: { ...process.env, BOOK_TEST_STANDALONE: source },
			stdout: "inherit",
			stderr: "inherit",
		});
		expect(await proc.exited).toBe(0);
		standaloneHtml = readFileSync(source, "utf8");
	}, 120_000);
	afterAll(() => {
		if (scratch) rmSync(scratch, { recursive: true, force: true });
	});

	// Site-only CI still runs the repository tests, even when it skips the plugin check.
	test("checks site scripts with Biome even on site-only CI", async () => {
		const proc = Bun.spawn([process.execPath, "run", "check:site"], {
			cwd: ROOT,
			stdout: "ignore",
			stderr: "inherit",
		});
		expect(await proc.exited).toBe(0);
	}, 30_000);

	test("prefers the default Playwright cache and ignores wrong revisions or missing executables", () => {
		const root = mkdtempSync(join(tmpdir(), "book-browser-cache-test-"));
		try {
			const files = {
				shell: "chromium_headless_shell-1223/chrome-linux/headless_shell",
				chromium: "chromium-1223/chrome-linux/chrome",
			};
			const preferred = join(root, "default");
			const stale = join(root, "stale");
			const valid = join(root, "valid");
			const dirs = [preferred, stale, valid];
			const install = (cache: string, file: string) => {
				const path = join(cache, file);
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, "stand-in", { mode: 0o755 });
			};
			install(stale, files.shell.replace("1223", "1222"));
			mkdirSync(join(stale, files.shell), { recursive: true }); // A directory is not a binary.
			expect(findBookBrowserCache(dirs, files)).toBeUndefined();
			install(valid, files.chromium);
			expect(findBookBrowserCache(dirs, files)).toEqual({ dir: valid, channel: "chromium" });
			install(valid, files.shell);
			expect(findBookBrowserCache(dirs, files)).toEqual({ dir: valid });
			install(preferred, files.shell);
			expect(findBookBrowserCache(dirs, files)).toEqual({ dir: preferred });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("honours CHROMIUM_BIN and falls back to Chrome on PATH without a matching Playwright cache", () => {
		const root = mkdtempSync(join(tmpdir(), "book-system-browser-test-"));
		try {
			const unusable = join(root, "incomplete-bin");
			const bin = join(root, "bin");
			const name = process.platform === "win32" ? "google-chrome.exe" : "google-chrome";
			mkdirSync(join(unusable, name), { recursive: true });
			mkdirSync(bin);
			const chrome = join(bin, name);
			const override = join(root, process.platform === "win32" ? "selected-browser.exe" : "selected-browser");
			writeFileSync(chrome, "stand-in", { mode: 0o755 });
			writeFileSync(override, "stand-in", { mode: 0o755 });
			const cache = join(root, "no-playwright-cache");
			const env = { PATH: [unusable, bin].join(delimiter), PLAYWRIGHT_BROWSERS_PATH: cache };
			expect(configureBookBrowserCache({ ...env, CHROMIUM_BIN: override }, [cache])).toEqual({
				executablePath: override,
			});
			expect(configureBookBrowserCache({ ...env, CHROMIUM_BIN: unusable }, [cache])).toEqual({
				executablePath: chrome,
			});
			expect(configureBookBrowserCache({ PATH: bin }, [cache])).toEqual({ executablePath: chrome });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("includes the GitHub Pages marker in the validated output", () => {
		expect(existsSync(join(DOCS, ".nojekyll"))).toBe(true);
	});

	test("publishes a PNG social card for every catalogue page", () => {
		const ogDir = join(DOCS, "assets", "og");
		const base = "https://rcarmo.github.io/pi-roam-plugins/";
		const pages = [
			{ name: "index", path: "" },
			{ name: "design", path: "design/" },
			{ name: "book", path: "book/" },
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

	test("makes the book discoverable without filtering its homepage banner", () => {
		for (const file of collectTextFiles(DOCS).filter((path) => path.endsWith(".html"))) {
			const html = readFileSync(file, "utf8");
			const bookDir = relative(dirname(file), join(DOCS, "book")).replaceAll("\\", "/") || "../book";
			const active = file === join(DOCS, "book/index.html") ? ' class="active" aria-current="page"' : "";
			expect(html.split("</nav>")[0], file).toContain(`<a href="${bookDir}/"${active}>Book</a>`);
			const footer = html.split('<footer class="site-footer">')[1];
			expect(footer, file).toContain(`href="${bookDir}/">Book</a>`);
			expect(footer, file).toContain(`href="${bookDir}/pi-roam-architecture.pdf">PDF</a>`);
		}
		const { window } = new JSDOM(readFileSync(join(DOCS, "index.html"), "utf8"), { runScripts: "outside-only" });
		try {
			const doc = window.document;
			const banner = doc.querySelector(".cmd-box + .book-banner:has(+ .toolbar)")!;
			expect(banner.querySelector('a[href="book/"]')?.textContent).toBe("Pi Roam architecture");
			expect(banner.querySelector('a[href="book/pi-roam-architecture.pdf"][download]')).not.toBeNull();
			const filter = [...doc.scripts].find((script) => script.textContent?.includes("function applyFilter"))!;
			window.eval(filter.textContent!);
			const query = doc.querySelector<HTMLInputElement>("#q")!;
			query.value = "this cannot match any catalogue plugin";
			query.dispatchEvent(new window.Event("input"));
			expect(banner.matches('.card,[hidden],[style*="display: none"]')).toBe(false);
		} finally {
			window.close();
		}
	});

	test("publishes a tagged, bookmarked, Letter-size 66-page PDF", async () => {
		const file = join(DOCS, "book/pi-roam-architecture.pdf");
		expect(statSync(file).size).toBeGreaterThan(500_000);
		const bytes = readFileSync(file);
		expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
		const pdf = await PDFDocument.load(bytes);
		expect(pdf.getTitle()).toBe("Pi Roam architecture");
		expect(pdf.getPageCount()).toBe(66);
		for (const page of pdf.getPages()) {
			for (const box of [page.getMediaBox(), page.getTrimBox()]) expect([box.width, box.height]).toEqual([612, 792]);
		}
		expect(pdf.catalog.lookup(PDFName.of("Outlines"), PDFDict).has(PDFName.of("First"))).toBe(true);
		expect(pdf.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict).has(PDFName.of("K"))).toBe(true);
	});

	test("uses one UTC publication timestamp for the book without renaming its PDF", () => {
		expect(bookPublicationLabel("2027-01-01T14:04:59+02:00")).toBe("Last published at 2027-01-01 12:04 UTC");
		const standalone = new JSDOM(standaloneHtml);
		const web = new JSDOM(readFileSync(join(DOCS, "book/index.html"), "utf8"));
		try {
			const label = standalone.window.document.querySelector(".cover .masthead .book-published")?.textContent ?? "";
			const match = /^Last published at (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/u.exec(label);
			expect(match).not.toBeNull();
			if (!process.env.BOOK_PUBLISHED_AT) {
				const builtMs = Date.parse(`${match![1]}T${match![2]}:00Z`);
				expect(Math.abs(Date.now() - builtMs)).toBeLessThan(15 * 60_000);
			}
			expect(web.window.document.querySelector(".cover .masthead .book-published")?.textContent).toBe(label);
			expect(standaloneHtml).toContain(`--manual-mark:"${label}"`);
			expect(standaloneHtml).toContain("@bottom-left{content:var(--manual-mark);");
			for (const selector of [".book-bar-meta", ".book-rail-foot .book-pdf-meta", ".book-end .book-pdf-meta"]) {
				expect(web.window.document.querySelector(selector)?.textContent).toContain(label);
			}
			const links = [...web.window.document.querySelectorAll("a.book-pdf-btn")];
			expect(links).toHaveLength(3);
			for (const link of links) {
				expect(link.getAttribute("href")).toBe("pi-roam-architecture.pdf");
				expect(link.getAttribute("download")).toBe("pi-roam-architecture.pdf");
			}
		} finally {
			web.window.close();
			standalone.window.close();
		}
	});

	test("reproduces the frozen book text block for block before adding catalogue links", () => {
		const hashes = {
			"memo.md": "756127ea898818dcca6d5aab7fbf3b02268a4a0738e2abbe344ec6e0a88007bf",
			"claims.json": "a708eab4b5f46beb079f6c6a31b8173321c6b57d8da700991b61b57fbd20f7de",
			"sources.json": "f34be591bdd015124a18914319c9a420efc602814cd285abb3398929108c615b",
		};
		for (const [name, hash] of Object.entries(hashes)) {
			expect(
				createHash("sha256")
					.update(readFileSync(join(ROOT, "book", name)))
					.digest("hex"),
			).toBe(hash);
		}
		const standalone = new JSDOM(standaloneHtml);
		const webHtml = readFileSync(join(DOCS, "book/index.html"), "utf8");
		const web = new JSDOM(webHtml);
		try {
			for (const [html, page] of [
				[standaloneHtml, standalone],
				[webHtml, web],
			] as const) {
				for (const [, rule] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gu)) {
					expect(rule).not.toMatch(/&(?:amp;)*gt;/u);
				}
				const styles = [...page.window.document.querySelectorAll("svg[data-pmw-scene] > style")];
				expect(styles).toHaveLength(19);
				for (const style of styles) {
					for (const selector of [
						"[data-kind=node]>rect:first-child",
						"[data-kind=panel]>rect",
						"[data-kind=cell]>rect",
						"[data-kind=edge]>path:first-child",
					]) {
						expect(style.textContent).toContain(selector);
					}
				}
			}
			const blocks = (root: Element) =>
				[...root.querySelectorAll("h1,h2,h3,h4,p,li,th,td,figcaption,.deck,.part-deck,svg text,svg title,svg desc")]
					.filter((el) => !el.matches(".diagram-hint"))
					.map((el) => el.textContent);
			const webArticle = web.window.document.querySelector(".book-article")!;
			expect(blocks(webArticle)).toEqual(blocks(standalone.window.document.body));
			const css = readFileSync(join(DOCS, "assets/style.css"), "utf8");
			for (const [, rule] of css.matchAll(/([^{}]+\{[^{}]*var\(--font-serif\)[^{}]*\})/gu)) {
				expect(rule).not.toMatch(/font-weight:\s*[5-9]\d\d|font:\s*(?:italic\s+)?[5-9]\d\d/u);
			}
		} finally {
			web.window.close();
			standalone.window.close();
		}
	}, 120_000);

	test("links book citations, components and shipped plugins to unique real targets", () => {
		const html = readFileSync(join(DOCS, "book/index.html"), "utf8");
		const { window } = new JSDOM(html, { url: "https://catalogue.test/book/" });
		const otherPages = new Map<string, JSDOM>();
		try {
			const doc = window.document;
			const article = doc.querySelector(".book-article")!;
			const ids = [...doc.querySelectorAll("[id]")].map(({ id }) => id);
			expect(new Set(ids).size).toBe(ids.length);
			expect(article.querySelectorAll(".sec").length).toBe(17);
			expect(article.querySelectorAll("figure.fig svg[data-pmw-scene]").length).toBe(19);
			expect(article.querySelectorAll('#book-sources tbody tr[id^="source-"]').length).toBe(85);
			for (const area of [".book-bar", ".book-rail", ".book-end"]) {
				expect(doc.querySelector(`${area} a[href="pi-roam-architecture.pdf"][download]`)).not.toBeNull();
			}
			for (const cite of article.querySelectorAll("cite.source-cite")) {
				expect(cite.querySelectorAll(":scope > .cite-link > span").length).toBe(
					cite.querySelectorAll("span").length,
				);
			}
			for (const footer of article.querySelectorAll("p.sources")) {
				expect(footer.querySelectorAll('a.cite-link[href^="#source-"]').length).toBeGreaterThan(0);
			}
			for (const [token, href] of [
				["rcarmo.plan", "../plugins/plan/"],
				["Editor", "../plugins/editor/"],
				["shared/file-revision", "../components/#file-revision"],
				["plan-contract", "../components/#plan-contract"],
				["DESIGN.md", "../design/"],
			]) {
				expect(
					[...article.querySelectorAll(`a[href="${href}"] > code`)].some((code) => code.textContent === token),
				).toBe(true);
			}
			for (const code of article.querySelectorAll('.sec:not([data-part="4"]) code')) {
				if (["Editor", "Viewer"].includes(code.textContent ?? "")) expect(code.closest("a")).toBeNull();
			}
			for (const link of doc.querySelectorAll<HTMLAnchorElement>("a[href]")) {
				const href = link.getAttribute("href")!;
				const url = new URL(link.href);
				if (url.origin !== window.location.origin) continue;
				const path = join(DOCS, decodeURIComponent(url.pathname), url.pathname.endsWith("/") ? "index.html" : "");
				expect(statSync(path).isFile(), href).toBe(true);
				if (!url.hash) continue;
				let targetDoc = doc;
				if (url.pathname !== "/book/") {
					if (!otherPages.has(path)) otherPages.set(path, new JSDOM(readFileSync(path, "utf8")));
					targetDoc = otherPages.get(path)!.window.document;
				}
				expect(!!targetDoc.getElementById(decodeURIComponent(url.hash.slice(1))), href).toBe(true);
			}
		} finally {
			window.close();
			for (const page of otherPages.values()) page.window.close();
		}
	});

	test("zooms just the figure scenes, namespaces the SVG clone and restores keyboard focus", () => {
		const { window } = new JSDOM(readFileSync(join(DOCS, "book/index.html"), "utf8"), {
			runScripts: "outside-only",
			url: "https://catalogue.test/book/",
		});
		try {
			const doc = window.document;
			const clarityCalls: string[][] = [];
			(window as unknown as { clarity: (...args: string[]) => void }).clarity = (...args) => {
				clarityCalls.push(args);
			};
			const dialog = doc.querySelector<HTMLDialogElement>("#book-zoom")!;
			dialog.showModal = () => {
				dialog.open = true;
			};
			dialog.close = () => {
				dialog.open = false;
				dialog.dispatchEvent(new window.Event("close"));
			};
			window.eval(
				[...doc.scripts].find((script) => script.textContent?.includes("function bookInteractions"))!.textContent!,
			);
			expect(clarityCalls).toContainEqual(["set", "surface", "book"]);
			const feedback = doc.querySelector("#book-feedback")!;
			expect(feedback.querySelector('a[href="https://clarity.microsoft.com/"]')?.textContent).toBe(
				"Microsoft Clarity",
			);
			expect(feedback.querySelector('a[href="https://github.com/rcarmo/pi-roam-plugins/issues"]')).not.toBeNull();
			for (const svg of doc.querySelectorAll(".topbar svg, .cover svg")) {
				expect(svg.hasAttribute("tabindex")).toBe(false);
				svg.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
				expect(dialog.open).toBe(false);
			}
			const figure = doc.querySelector<SVGElement>("#fig-ia svg[data-pmw-scene]")!;
			figure.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
			expect(dialog.open).toBe(true);
			expect(clarityCalls).toContainEqual(["set", "book_diagram", "fig-ia"]);
			expect(clarityCalls).toContainEqual(["event", "book_diagram_zoom"]);
			doc.querySelector<HTMLAnchorElement>(
				'.book-bar a[href="pi-roam-architecture.pdf"][download]',
			)!.addEventListener("click", (event) => event.preventDefault());
			doc.querySelector<HTMLAnchorElement>('.book-bar a[href="pi-roam-architecture.pdf"][download]')!.click();
			expect(clarityCalls).toContainEqual(["event", "book_pdf_download"]);
			const clone = dialog.querySelector("svg")!;
			const originalIds = [...figure.querySelectorAll("[id]")].map(({ id }) => `zoom-${id}`);
			expect([...clone.querySelectorAll("[id]")].map(({ id }) => id)).toEqual(originalIds);
			const ids = [...doc.querySelectorAll("[id]")].map(({ id }) => id);
			expect(new Set(ids).size).toBe(ids.length);
			expect(clone.getAttribute("aria-labelledby")).toBe(clone.querySelector("title")!.id);
			const before = parseFloat(clone.style.width);
			dialog.querySelector<HTMLButtonElement>('[data-zoom="in"]')!.click();
			expect(parseFloat(clone.style.width)).toBeGreaterThan(before);
			dialog.querySelector<HTMLButtonElement>('[data-zoom="close"]')!.click();
			expect(doc.activeElement === figure).toBe(true);
			figure.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
			expect(dialog.open).toBe(true);
		} finally {
			window.close();
		}
	});

	test("publishes one component-owned preview, guide and index entry per shared UX component", async () => {
		const folders = readdirSync(join(ROOT, "shared"), { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isDirectory() &&
					!entry.name.startsWith(".") &&
					entry.name !== "node_modules" &&
					entry.name !== "test",
			)
			.map((entry) => entry.name)
			.sort();
		const html = readFileSync(join(DOCS, "components/index.html"), "utf8");
		const index = JSON.parse(readFileSync(join(DOCS, "components/index.json"), "utf8"));
		expect(index.map((item: { name: string }) => item.name).sort()).toEqual(folders);
		expect([...html.matchAll(/data-example="([\w-]+)"/g)].map(([, name]) => name).sort()).toEqual(folders);
		for (const item of index) {
			const folder = join(ROOT, "shared", item.name, "preview");
			const declaration = (await import(join(folder, "index.ts"))).default;
			expect(item.summary).toBe(declaration.summary);
			expect(html).toContain(declaration.html);
			expect(item.interactive).toBe(existsSync(join(folder, "client.ts")));
			expect(html).toContain(`href="https://github.com/rcarmo/pi-roam-plugins/blob/main/${item.guide}"`);
			for (const slug of item.users) expect(existsSync(join(DOCS, "plugins", slug, "index.html"))).toBe(true);
		}
		expect(index.find((item: { name: string }) => item.name === "send-to-agent").users).toContain("proxmox");
		expect(html).toContain("<h1>Shared UX components</h1>");
		expect(html).toContain('<a href="../components/" class="active" aria-current="page">Components</a>');
		expect(html).toContain('href="https://github.com/rcarmo/pi-roam-plugins/blob/main/shared/system-map/schema.ts"');
		for (const file of collectTextFiles(DOCS).filter((path) => path.endsWith(".html"))) {
			const page = readFileSync(file, "utf8");
			const componentDir =
				relative(dirname(file), join(DOCS, "components")).replaceAll("\\", "/") || "../components";
			expect(page.split("</nav>")[0], file).toContain(`href="${componentDir}/"`);
			if (file !== join(DOCS, "components/index.html")) expect(page).not.toContain("assets/examples-");
		}
	});

	test("links the map building blocks and both decision component integrations", () => {
		const { window } = new JSDOM(readFileSync(join(DOCS, "components/index.html"), "utf8"));
		try {
			const doc = window.document;
			const links = [...doc.querySelectorAll(".gallery-start a")].map((link) => link.getAttribute("href"));
			expect(links).toEqual([
				"#viewport",
				"#canvas-gestures",
				"#navigation-controls",
				"#guided-navigation",
				"#decision-form",
			]);
			for (const link of links) expect(doc.querySelector(link!)?.hasAttribute("data-component")).toBe(true);
			const consumers = (id: string) =>
				[...doc.querySelectorAll<HTMLAnchorElement>(`#${id} .consumers a`)].map((link) => [
					link.textContent,
					link.getAttribute("href"),
				]);
			expect(consumers("decision-form")).toEqual([
				["Decision requests", "../plugins/decisions/"],
				["Plan", "../plugins/plan/"],
			]);
			expect(consumers("decision-request")).toEqual([["Decision requests", "../plugins/decisions/"]]);
			expect(doc.querySelector("#decision-request [data-example='decision-request']")?.textContent).toContain(
				"Still open in Inbox",
			);
			const diagrams = [...doc.querySelectorAll("#viewport .viewport-panel svg")];
			expect(diagrams.map((diagram) => diagram.getAttribute("viewBox"))).toEqual(["0 0 220 170", "0 0 220 170"]);
			const bounds = diagrams.map((diagram) => diagram.querySelector("[data-camera-window]")!);
			const ratio = (rect: Element) => Number(rect.getAttribute("width")) / Number(rect.getAttribute("height"));
			expect(ratio(bounds[0]!)).toBeCloseTo(800 / 400);
			expect(ratio(bounds[1]!)).toBeCloseTo(320 / 480);
		} finally {
			window.close();
		}
	});

	test("rejects an incomplete preview, an invalid task or a stale source link", () => {
		const sample = {
			group: "inspect",
			summary: "Metrics",
			entry: "[Path](path.ts)",
			caption: "Example",
			html: "<b>1</b>",
		} as const;
		expect(() => validateExample("sparkline", { ...sample, html: "" })).toThrow("needs html");
		expect(() => validateExample("sparkline", { ...sample, group: "old" as never })).toThrow("Unknown task");
		expect(() => validateExample("sparkline", { ...sample, entry: "[Gone](gone.ts)" })).toThrow("Broken entry point");
	});

	test("catalogues the four existing contracts with their facet consumers and valid source links", () => {
		const index = JSON.parse(readFileSync(join(DOCS, "components/index.json"), "utf8"));
		const html = readFileSync(join(DOCS, "components/index.html"), "utf8");
		const expected = {
			"folder-terminal": ["folder-terminal.web.ts", ["daisy", "webterm"]],
			"plan-contract": ["plan-contract.ts", ["goals", "plan"]],
			"steward-contract": ["steward-contract.ts", ["steward", "subscriptions"]],
			"usage-contract": ["usage-contract.ts", ["dream", "steward", "telemetry", "usage"]],
		} as const;
		for (const [name, [file, users]] of Object.entries(expected)) {
			const entry = index.find((item: { name: string }) => item.name === name);
			expect(entry.users).toEqual([...users]);
			expect(entry.entry).toContain(`(../${file})`);
			expect(entry.interactive).toBe(false);
			expect(html).toContain(`href="https://github.com/rcarmo/pi-roam-plugins/blob/main/shared/${file}"`);
		}
		expect(index.find((item: { name: string }) => item.name === "shortcut-reference")?.users).toEqual([
			"kanban",
			"mindmap",
			"puck",
		]);
	});

	test("rejects parent traversal, URL ambiguity, directories and symlinks in entry links", () => {
		const example = { group: "integrate", summary: "Contract", caption: "Example", html: "<p>Example</p>" } as const;
		const link = (name: string, path: string) => validateExample(name, { ...example, entry: `[Source](${path})` });
		expect(() => link("folder-terminal", "../folder-terminal.web.ts#L1-L2")).not.toThrow();
		for (const path of [
			"../plan-contract.ts",
			"../README.md",
			"%2e%2e/folder-terminal.web.ts",
			".././folder-terminal.web.ts",
			"../folder-terminal.web.ts?raw=1",
			"preview",
			"https://example.test/code.ts",
			"/shared/folder-terminal.web.ts",
		])
			expect(() => link("folder-terminal", path), path).toThrow("Broken entry point");
		expect(() => link("sparkline", "../folder-terminal.web.ts")).toThrow("Broken entry point");
		const folder = join(ROOT, "shared/folder-terminal");
		const temporary = mkdtempSync(join(folder, "link-test-"));
		try {
			symlinkSync(join(ROOT, "shared/plan-contract.ts"), join(temporary, "source.ts"));
			expect(() => link("folder-terminal", `${relative(folder, temporary)}/source.ts`)).toThrow(
				"Broken entry point",
			);
		} finally {
			rmSync(temporary, { recursive: true, force: true });
		}
	});

	test("follows type-only imports, barrels and cycles without counting comments, strings or test files", async () => {
		const root = mkdtempSync(join(tmpdir(), "component-consumers-"));
		const put = (path: string, text: string) => {
			const file = join(root, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		};
		try {
			put(
				"plugins/demo/web.tsx",
				`import type { Plan } from "./barrel.ts";
				// import type { Scare } from "../../shared/steward-contract.ts";
				const text = 'export type { Scare } from "../../shared/steward-contract.ts"';
				import {type Usage} from "../../shared/usage-contract.ts";
				const dummy = <div />;`,
			);
			put(
				"plugins/demo/barrel.ts",
				`export type { Plan } from "../../shared/plan-contract.ts";
				export { value } from "../../shared/pane/service.ts";
				export * from "./cycle.ts";`,
			);
			put("plugins/demo/cycle.ts", 'export * from "./barrel.ts";');
			put("plugins/demo/demo.test.ts", 'import "../../shared/steward-contract.ts";');
			put("shared/plan-contract.ts", "export type Plan = string;");
			put("shared/usage-contract.ts", "export type Usage = string;");
			put("shared/steward-contract.ts", "throw new Error('must not execute');");
			put("shared/pane/service.ts", "export const value = 1;");
			const plugins = [{ slug: "demo", path: "plugins/demo" }];
			const users = await componentConsumers(root, plugins);
			expect([...users.keys()].sort()).toEqual(["pane", "plan-contract", "usage-contract"]);
			for (const slugs of users.values()) expect([...slugs]).toEqual(["demo"]);
			put("plugins/demo/barrel.ts", 'export type { Scare } from "../../shared/pane/preview/index.ts";');
			await expect(componentConsumers(root, plugins)).rejects.toThrow("imports site-only");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("discovers shebang facets and resolves relative JavaScript specifiers to TypeScript source", async () => {
		const root = mkdtempSync(join(tmpdir(), "component-source-"));
		const put = (path: string, text: string) => {
			const file = join(root, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		};
		try {
			put("plugins/demo/worker.ts", `#!/usr/bin/env bun\r\nexport const load = () => import("./loader.js");`);
			put(
				"plugins/demo/loader.ts",
				`export type { Plan } from "../../shared/plan-contract.js";
				export { View } from "../../shared/pane/view.jsx";
				export { Other } from "../../shared/other/view.js";`,
			);
			put("plugins/demo/loader.tsx", 'export type { Usage } from "../../shared/usage-contract.ts";');
			put("shared/plan-contract.ts", "export type Plan = string;");
			put("shared/usage-contract.ts", "export type Usage = string;");
			put("shared/pane/view.tsx", "export const View = () => <div />;");
			put("shared/other/view.tsx", "export const Other = () => <span />;");
			const users = await componentConsumers(root, [{ slug: "demo", path: "plugins/demo" }]);
			expect([...users.keys()].sort()).toEqual(["other", "pane", "plan-contract"]);
			for (const slugs of users.values()) expect([...slugs]).toEqual(["demo"]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("ships styled pane content before the gallery script runs", () => {
		const html = readFileSync(join(DOCS, "components/index.html"), "utf8");
		const { window } = new JSDOM(html);
		try {
			const doc = window.document;
			const href = doc.querySelector('link[href*="examples-"]')!.getAttribute("href")!;
			const css = readFileSync(join(DOCS, "components", href), "utf8");
			expect(css).toContain("--semantic-typography-ui-primary:");
			expect(css).toContain("prefers-color-scheme");
			// Bun resolves the declarations and bundles CSS modules in separate steps.
			for (const selector of ["#metric-grid dl", "#send-to-agent button", "#sparkline path"]) {
				const name = doc.querySelector(selector)!.classList[0];
				expect(name).toBeTruthy();
				expect(css).toContain(`.${name}`);
			}
			const ids = [...doc.querySelectorAll(".demo [id]")].map((node) => node.id);
			expect(new Set(ids).size).toBe(ids.length);
			expect(doc.querySelectorAll("#workspace-finder button:not([hidden]) mark").length).toBe(2);
			expect(doc.querySelector("#resource-dashboard .demo button:disabled")).not.toBeNull();
			expect(doc.querySelector("#resource-dashboard .demo li")?.textContent).toContain("Harbour");
			expect(doc.querySelector("#resource-dashboard figcaption strong")?.textContent).toBe("Example");
			expect(doc.querySelector("#loading-status output")?.textContent).toBe("Loading usage ledger…");
			expect(doc.querySelector("#loading-status .demo svg")).toBeNull();
		} finally {
			window.close();
		}
	});

	test("mounts the local gallery bundle without host plugins, network or analytics", () => {
		const html = readFileSync(join(DOCS, "components/index.html"), "utf8");
		const { window } = new JSDOM(html, { runScripts: "outside-only" });
		try {
			const doc = window.document;
			const script = doc.querySelector('script[src*="examples-"]')!.getAttribute("src")!;
			window.eval(readFileSync(join(DOCS, "components", script), "utf8"));
			expect(doc.querySelector("fieldset.demo:disabled")).toBeNull();
			expect(doc.querySelector("#resource-dashboard figcaption strong")?.textContent).toBe("Try it");
			const search = doc.querySelector<HTMLInputElement>("#component-filter")!;
			search.value = "Proxmox";
			search.dispatchEvent(new window.Event("input"));
			expect(doc.querySelector<HTMLElement>("#metric-grid")!.hidden).toBe(false);
			expect(doc.querySelector<HTMLElement>("#compact-markdown")!.hidden).toBe(true);
			doc.querySelector<HTMLButtonElement>("#reset-filter")!.click();
			expect(doc.activeElement === search).toBe(true);
			const type = (selector: string, value: string) => {
				const input = doc.querySelector<HTMLInputElement>(selector)!;
				input.value = value;
				input.dispatchEvent(new window.Event("input", { bubbles: true }));
				return input;
			};
			const path = type("#finder-query", "srmp");
			path.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
			expect(path.value).toBe("src/map.ts");
			expect(doc.activeElement === path).toBe(true);
			type("#repos-Available", "web");
			const [add, remove] = doc.querySelectorAll<HTMLButtonElement>("#transfer-picker button");
			add!.click(); // gateway stays selected even when the filter hides it
			const tracked = doc.querySelectorAll("#transfer-picker section")[1]!;
			expect(tracked.querySelector("output")!.value).toBe("3");
			tracked.querySelector<HTMLInputElement>("label:last-of-type input")!.click();
			expect(remove!.disabled).toBe(false);
			remove!.click();
			expect(tracked.querySelector("output")!.value).toBe("2");
			const nodes = type("#node-filter", "unlisted");
			expect(doc.querySelector("#node-cards ul + small")!.hasAttribute("hidden")).toBe(false);
			doc.querySelector<HTMLButtonElement>("[data-search] button")!.click();
			expect(nodes.value).toBe("");
			expect(doc.activeElement === nodes).toBe(true);
			const range = type("#sparkline input", "6");
			expect(range.getAttribute("aria-valuetext")).toBe("12:06 · No sample");
			expect(doc.querySelector("[data-crosshair] span")!.hasAttribute("hidden")).toBe(true);
			const open = doc.querySelector<HTMLButtonElement>("#send-to-agent button")!;
			open.click();
			expect(doc.activeElement?.tagName).toBe("TEXTAREA");
			expect(doc.querySelector("#review-sample button:disabled")?.textContent).toBe("Send");
			doc.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			expect(doc.activeElement === open).toBe(true);
		} finally {
			window.close();
		}
	});

	test("static sunburst has no inert controls and the decision preview can send private words", () => {
		const { window } = new JSDOM(readFileSync(join(DOCS, "components/index.html"), "utf8"), {
			runScripts: "outside-only",
		});
		try {
			const doc = window.document;
			expect(doc.querySelector("#sunburst svg[role=img]")).not.toBeNull();
			expect(doc.querySelector("#sunburst .demo :is(button,[role=button],[tabindex])")).toBeNull();
			const script = doc.querySelector('script[src*="examples-"]')!.getAttribute("src")!;
			window.eval(readFileSync(join(DOCS, "components", script), "utf8"));
			const host = doc.querySelector('[data-decision="checklist"]')!;
			const open = host.querySelector<HTMLButtonElement>("[data-decision-say]")!;
			open.click();
			const field = host.querySelector<HTMLTextAreaElement>("[data-df-words]:not([hidden])")!;
			expect(doc.activeElement === field).toBe(true);
			field.value = "Review with the team";
			host.querySelector<HTMLButtonElement>("[data-decision-suggested]")!.click();
			expect(field.closest("[data-question-id]")!.querySelector(":checked")).toBeNull();
			host.querySelector<HTMLFormElement>("form")!.dispatchEvent(new window.Event("submit", { cancelable: true }));
			expect(host.querySelector<HTMLOutputElement>("[data-df-out]")!.value).toContain("Review with the team");
		} finally {
			window.close();
		}
	});

	test("preserves catalogue landmarks around rendered design Markdown", () => {
		const design = readFileSync(join(DOCS, "design", "index.html"), "utf8");
		expect(design).toContain('<header class="hero col-prose">');
		expect(design).toContain('<nav class="topic-nav" aria-label="On this page">');
		expect(design).toContain('<article class="prose design-guide">');
		expect(design).toContain('<a href="#plugin-controls-and-themes">Controls and themes</a>');
	});

	test("puts plugin UX before the catalogue specification and links to real previews", () => {
		const design = readFileSync(join(DOCS, "design/index.html"), "utf8");
		const gallery = readFileSync(join(DOCS, "components/index.html"), "utf8");
		expect([...design.matchAll(/<h2 id="([^"]+)"/g)].map(([, id]) => id)).toEqual([
			"components",
			"patterns",
			"plugin-controls-and-themes",
			"catalogue",
		]);
		expect(design.indexOf("contact-sheet.svg")).toBeGreaterThan(design.indexOf('id="catalogue"'));
		expect(design).toContain("Host controls by task");
		for (const [, name] of design.matchAll(/href="\.\.\/components\/#([\w-]+)"/g))
			expect(gallery).toContain(`id="${name}"`);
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
		expect(css).toContain('--font-pixel: "DepartureMono"');
		expect(css).toMatch(/DepartureMono-Regular\.woff2/);
		const urls = [...css.matchAll(/url\('\.(\/fonts\/niphra-[^']+\.woff2)'\)/g)].map((match) => match[1]);
		expect(urls.length).toBeGreaterThanOrEqual(3);
		const fontDir = dirname(dirname(join(assets, urls[0])));
		for (const url of new Set(urls)) {
			expect(readFileSync(join(assets, url)).subarray(0, 4).toString()).toBe("wOF2");
		}
		for (const name of [
			"niphra-serif",
			"niphra-serif-extended",
			"niphra-sans",
			"niphra-mono",
			"niphra-arabic",
			"departure-mono",
		]) {
			expect(readFileSync(join(fontDir, "licenses", `${name}.txt`), "utf8")).toMatch(/SIL OPEN FONT LICENSE/i);
		}
	});

	test("illustrates plugin interfaces with local screenshots and selects matching dark captures", () => {
		const dir = join(DOCS, "assets/screenshots");
		const files = new Set(readdirSync(dir));
		for (const slug of readdirSync(join(DOCS, "plugins"))) {
			const html = readFileSync(join(DOCS, "plugins", slug, "index.html"), "utf8");
			const article = html.split('<article class="prose">')[1].split("</article>")[0];
			const shots = [...article.matchAll(/<img [^>]*src="\.\.\/\.\.\/assets\/screenshots\/([\w-]+\.png)"[^>]*>/g)];
			const workerOnly = !readdirSync(join(ROOT, "plugins", slug)).some((name) => /^web\.[cm]?tsx?$/.test(name));
			if (workerOnly) {
				// Worker-only tool plugins (Images, ast-grep) have no surface to capture.
				expect(existsSync(join(ROOT, "plugins", slug, "worker.ts")), slug).toBe(true);
			} else {
				expect(shots.length, slug).toBeGreaterThan(0);
			}
			for (const [image, file] of shots) {
				expect(image).toMatch(/alt="[^"]+"/);
				expect(files.has(file), file).toBe(true);
				const dark = file.replace(/\.png$/, "-dark.png");
				if (!files.has(dark)) continue;
				expect(article).toContain(
					`<source media="(prefers-color-scheme: dark)" srcset="../../assets/screenshots/${dark}">`,
				);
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
		const change = (plugin: typeof alpha, file: string, text: string) =>
			writeFileSync(join(root, plugin.path, file), text);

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

	test("uses the audited green tint on the plugin detail version badge", () => {
		const html = readFileSync(join(DOCS, "plugins/powertoys/index.html"), "utf8");
		const { window } = new JSDOM(html);
		try {
			expect(window.document.querySelector(".hero .hero-badges .version-pill")?.textContent).toMatch(/^v\d/);
		} finally {
			window.close();
		}
		const css = readFileSync(join(DOCS, "assets/style.css"), "utf8");
		expect(css).toMatch(
			/\.version-pill\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--pmw-green\) 15%, transparent\);\s*color:\s*var\(--badge-green\);/,
		);
	});

	test("applies hover and keyboard-focus ink after the dim contributor rule", () => {
		const html = readFileSync(join(DOCS, "plugins/powertoys/index.html"), "utf8");
		const { window } = new JSDOM(html);
		try {
			expect(window.document.querySelector(".hero-meta a.person-link.dim[href]")).not.toBeNull();
		} finally {
			window.close();
		}
		const css = readFileSync(join(DOCS, "assets/style.css"), "utf8");
		const dim = css.match(/\.person-link\.dim,\s*\.person-chip\.dim\s*\{[^}]*color:\s*var\(--subtle\);/);
		const active = css.match(/\.person-link:hover,\s*\.person-link:focus-visible\s*\{[^}]*color:\s*var\(--fg\);/);
		expect(dim?.index).toBeDefined();
		expect(active?.index ?? -1).toBeGreaterThan(dim?.index ?? -1);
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

	test("keeps table columns from collapsing to character-level min-content wraps", () => {
		const css = readFileSync(join(DOCS, "assets", "style.css"), "utf8");
		expect(css).toMatch(/body\s*\{[^}]*overflow-wrap:\s*break-word;/);
		expect(css).not.toMatch(/body\s*\{[^}]*overflow-wrap:\s*anywhere;/);
		expect(css).toMatch(/table\s*\{[^}]*overflow-wrap:\s*normal;/);
		expect(css).toMatch(/\.book-article\s+table\s*\{[^}]*overflow-wrap:\s*normal;/);
		expect(css).toMatch(/\.book-article\s+:is\(th,\s*td\)\s*\{[^}]*min-width:\s*8\.5rem;/);
	});
});
