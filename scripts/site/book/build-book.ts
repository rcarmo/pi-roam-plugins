/** Bind the frozen evidence and paginate the offline architecture reference. */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseHTML } from "linkedom";
import type { Browser } from "playwright";
import { finishPDF, inspectBook } from "./book-audit.ts";
import type { BookBrowserOptions } from "./browser-cache.ts";
import { restoreBookStyleCombinators } from "./html.ts";

export type Source = { id: string; path: string; sha256: string; origin: string; revision: string; label?: string };
type Claim = {
	id: string;
	text: string;
	status: "source-stated" | "observed" | "inferred";
	sources: { id: string; lines: [number, number] }[];
};
type Manifest = {
	title: string;
	short?: string;
	kind?: string;
	subtitle: string;
	publicationLabel: string;
	author: string;
	theme: "cool" | "warm";
	stylesheet?: string;
	cover?: string;
	front?: string;
	summary?: string;
	layout?: string;
	chapters: { file: string; title: string; id: string; deck?: string }[];
	sources: Source[];
	claims: Claim[];
};
const require = createRequire(import.meta.url);
const fail = (s: string): never => {
	throw new Error(s);
};
const words = (s: string | null) => (s || "").trim().split(/\s+/).filter(Boolean);
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const escapeHtml = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const mime: Record<string, string> = {
	".ttf": "font/ttf",
	".otf": "font/otf",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".svg": "image/svg+xml",
};
async function within(root: string, base: string, name: string) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: resource paths must reject control characters.
	if (!name || /[?#\u0000-\u001f]/.test(name) || /^(?:[a-z][\w+.-]*:|\/|\\)/i.test(name))
		fail(`Unsafe resource path: ${name}`);
	let decoded: string;
	try {
		decoded = decodeURIComponent(name);
	} catch {
		return fail(`Bad path encoding: ${name}`);
	}
	if (decoded.includes("\\") || isAbsolute(decoded)) fail(`Unsafe path: ${name}`);
	const file = await realpath(resolve(base, decoded)),
		rel = relative(await realpath(root), file);
	if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) fail(`Resource escapes root: ${name}`);
	return file;
}
function range(lines: string[], pair: unknown, context: string) {
	if (
		!Array.isArray(pair) ||
		pair.length !== 2 ||
		typeof pair[0] !== "number" ||
		typeof pair[1] !== "number" ||
		!pair.every(Number.isSafeInteger) ||
		pair[0] < 1 ||
		pair[1] < pair[0] ||
		pair[1] > lines.length
	)
		return fail(`Invalid line range ${JSON.stringify(pair)}: ${context} (${lines.length} lines)`);
	return lines.slice(pair[0] - 1, pair[1]).join("\n");
}
/** Reader-facing source name: explicit label, else the repository path after /blob|tree/<rev>/, else the ID. */
export function sourceLabel(s: Source): string {
	if (s.label) return s.label;
	const m = /\/(?:blob|tree|raw)\/[^/]+\/(.+)$/.exec(s.origin || "");
	return m ? decodeURIComponent(m[1]) : s.id;
}
export const shortRevision = (r: string) => (/^[0-9a-f]{12,64}$/i.test(r) ? r.slice(0, 7) : r);
const spans = (pairs: [number, number][]) =>
	pairs
		.sort((a, b) => a[0] - b[0])
		.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`))
		.join(", ");
/** CSS string literal without backslashes (the stylesheet gate refuses escapes). */
function cssText(s: string) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: running heads appear inside CSS strings.
	if (/["\\\u0000-\u001f]/.test(s)) fail(`Running-head text may not contain quotes, backslashes or controls: ${s}`);
	return `"${s}"`;
}
function pointer(value: unknown, path: string) {
	if (path === "") return value;
	if (!path.startsWith("/") || /~(?![01])/.test(path)) fail(`Invalid RFC6901 pointer: ${path}`);
	for (const raw of path.slice(1).split("/")) {
		const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
		if (
			value === null ||
			typeof value !== "object" ||
			!Object.hasOwn(value, key) ||
			(Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))
		)
			fail(`Missing JSON pointer: ${path}`);
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}
const zoom = `<style>@media screen{svg{cursor:zoom-in}body{max-width:960px;margin:auto;padding:24px}.part,.cover{padding:40px}.diagram-hint{font:14px sans-serif}}@media print{#book-zoom,.diagram-hint{display:none!important}}#book-zoom{width:94vw;max-width:none;height:90vh;background:#faf8f3;color:#161d27}#book-zoom::backdrop{background:#0e1826dd}#book-zoom .scroll{overflow:auto;height:calc(100% - 48px);touch-action:pan-x pan-y pinch-zoom}#book-zoom button{padding:8px 16px}#book-zoom svg{height:auto;max-width:none;cursor:default}</style><p class="diagram-hint">Select a diagram to enlarge it. Use +/− or touch zoom; Escape closes the view.</p><dialog id="book-zoom" aria-label="Enlarged diagram"><button data-zoom="close">Close</button><button data-zoom="in" aria-label="Zoom in">+</button><button data-zoom="out" aria-label="Zoom out">−</button><div class="scroll"></div></dialog><script>(()=>{const d=document.getElementById('book-zoom'),s=d.querySelector('.scroll');let trigger;function open(svg){trigger=svg;const c=svg.cloneNode(true),ids=new Map;[c,...c.querySelectorAll('[id]')].forEach(e=>{if(e.id){ids.set(e.id,'zoom-'+e.id);e.id='zoom-'+e.id}});[c,...c.querySelectorAll('*')].forEach(e=>{for(const a of [...e.attributes]){let v=a.value.replace(/url\\(#([^)]*)\\)/g,(m,id)=>'url(#'+(ids.get(id)||id)+')');if((a.name==='href'||a.name==='xlink:href')&&v.startsWith('#'))v='#'+(ids.get(v.slice(1))||v.slice(1));if(a.name.startsWith('aria-'))v=v.split(' ').map(id=>ids.get(id)||id).join(' ');e.setAttribute(a.name,v)}});c.removeAttribute('tabindex');c.style.width=Math.max(960,innerWidth-100)+'px';s.replaceChildren(c);d.showModal()}document.querySelectorAll('svg').forEach(svg=>{svg.setAttribute('tabindex','0');svg.setAttribute('role','img');svg.setAttribute('aria-label',(svg.querySelector('title')?.textContent||'Diagram')+'. Select to enlarge');svg.addEventListener('click',()=>open(svg));svg.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open(svg)}})});d.addEventListener('close',()=>trigger?.focus());d.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.zoom==='close')d.close();else{const svg=s.querySelector('svg');if(svg)svg.style.width=Math.max(320,parseFloat(svg.style.width)*(b.dataset.zoom==='in'?1.25:.8))+'px'}}))})()</script>`;
const layout = `@page{size:Letter;margin:54pt 58pt 48pt;@top-left{content:string(section);font-size:7pt}@bottom-right{content:counter(page);font-size:8pt}}body{font-size:10pt;line-height:1.5;color:#161d27;background:var(--paper,#faf8f3)}body[data-theme=warm]{--paper:#faf8f3;--accent:#8a5a18}body[data-theme=cool]{--paper:#f5f8fb;--accent:#2a5f88}.cover,.part{break-before:page;break-after:page}.part{background:#0e1826;color:#eef1f6;padding:24pt}.sec{break-before:page}.sec-open{break-inside:avoid}.sec[data-layout-break]{break-before:page}[data-running]{string-set:section attr(data-running)}h1,h2,h3{break-after:avoid}figure,.fig{break-inside:avoid;margin:16pt 0}svg,img{max-width:100%;height:auto}figcaption,.sources{font-size:8.5pt}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:8pt}thead{display:table-header-group}tr{break-inside:avoid}.toc,.figure-index{break-before:page;break-after:page}.toc a,.figure-index a,.part a{display:block}.page-ref::after{content:target-counter(attr(href url),page)}a.xref::after{content:' (p. ' target-counter(attr(href url),page) ')'}.sec-number,.fig-number{color:var(--accent)}.deck{font-size:11pt}.pagedjs_page{background:var(--paper,#faf8f3)}`;

// The Paged.js polyfill injects these globals into the isolated browser document.
type PagedHandler = new () => object;
type PagedWindow = Window & {
	PagedConfig: { auto: boolean };
	Paged: {
		Handler: PagedHandler;
		Previewer: new () => { preview(): Promise<unknown> };
		registerHandlers(...handlers: PagedHandler[]): void;
		registeredHandlers: PagedHandler[];
	};
};

export async function buildBook(input: string, browserOptions: BookBrowserOptions = {}) {
	const started = new Date().toISOString();
	const warnings: string[] = [];
	let layoutFile: { path: string; sha256: string } | undefined;
	let browser: Browser | undefined;
	try {
		const manifestPath = await realpath(resolve(input)),
			root = dirname(manifestPath);
		const m: Manifest = JSON.parse(await Bun.file(manifestPath).text());
		for (const key of ["title", "subtitle", "publicationLabel", "author"] as const)
			if (typeof m[key] !== "string") fail(`Missing manifest ${key}`);
		// Document kind names the work in the generated reference matter.
		if (m.kind !== undefined && (typeof m.kind !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N} -]{0,39}$/u.test(m.kind)))
			fail("Manifest kind must be 1–40 letters, digits, spaces or hyphens");
		if (
			!["cool", "warm"].includes(m.theme) ||
			!Array.isArray(m.chapters) ||
			!m.chapters.length ||
			!Array.isArray(m.sources) ||
			!Array.isArray(m.claims)
		)
			fail("Invalid manifest theme/chapters/sources/claims");
		// Optional page layout (written by scripts/autolayout.ts): figure positions within their sections and
		// sections that start a page. Ids that no longer exist only warn, so a stale layout never blocks a build.
		let layoutPlan: { figures?: Record<string, { after: number }>; sections?: Record<string, { break?: string }> } =
			{};
		if (m.layout !== undefined) {
			if (typeof m.layout !== "string") fail("Manifest layout must name a JSON file");
			const lp = resolve(root, m.layout);
			if (await Bun.file(lp).exists()) {
				layoutPlan = JSON.parse(await Bun.file(lp).text());
				layoutFile = {
					path: m.layout,
					sha256: createHash("sha256")
						.update(await Bun.file(lp).text())
						.digest("hex"),
				};
			}
		}
		const layoutSeen = new Set<string>();
		const sources = new Map<string, { meta: Source; bytes: Uint8Array; lines: string[] }>(),
			claims = new Map<string, Claim>();
		for (const s of m.sources) {
			if (
				!s.id ||
				sources.has(s.id) ||
				typeof s.origin !== "string" ||
				typeof s.revision !== "string" ||
				!s.revision ||
				!s.origin
			)
				fail(`Invalid/duplicate source: ${s.id}`);
			const file = await within(root, root, s.path),
				bytes = new Uint8Array(await Bun.file(file).arrayBuffer());
			if (!/^[a-f0-9]{64}$/i.test(s.sha256) || hash(bytes) !== s.sha256.toLowerCase())
				fail(`SHA256 mismatch: ${s.id}`);
			let text: string;
			try {
				text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} catch {
				return fail(`Source is not UTF-8: ${s.id}`);
			}
			const lines = text.replace(/\r\n/g, "\n").split("\n");
			if (lines.at(-1) === "") lines.pop();
			sources.set(s.id, { meta: s, bytes, lines });
		}
		for (const c of m.claims) {
			if (
				!c.id ||
				claims.has(c.id) ||
				!c.text ||
				!["source-stated", "observed", "inferred"].includes(c.status) ||
				!Array.isArray(c.sources) ||
				!c.sources.length
			)
				fail(`Invalid/duplicate claim: ${c.id}`);
			for (const ref of c.sources) {
				const s = sources.get(ref.id);
				if (!s) fail(`Unknown source ${ref.id} in claim ${c.id}`);
				range(s!.lines, ref.lines, c.id);
			}
			claims.set(c.id, c);
		}
		const { document: doc } = parseHTML(
			'<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
		);
		doc.title = m.title;
		doc.documentElement.lang = "en";
		doc.body.setAttribute("data-theme", m.theme);
		const usedClaims = new Set<string>(),
			inlineCites = new Set<string>();
		const claimRefs = (el: Element, required = false): Claim[] => {
			const ids = words(el.getAttribute("data-claims"));
			if (required && !ids.length) fail(`Missing data-claims: ${el.id || el.tagName}`);
			return ids.map((id) => {
				const c = claims.get(id);
				if (!c) return fail(`Unknown claim ${id}`);
				usedClaims.add(id);
				return c;
			});
		};
		async function css(text: string, base: string, allowed: string) {
			// Refuse obfuscated CSS rather than trying to implement a CSS security parser.
			text = text.replace(/\/\*[\s\S]*?\*\//g, "");
			if (/@import|@namespace|expression\s*\(|-moz-binding|behavior\s*:|<\/style|\\/i.test(text))
				fail(`Unsupported/unsafe CSS in ${base}`);
			const matches = [...text.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)];
			for (const match of matches) {
				if (match[2].startsWith("#")) continue;
				text = text.replace(match[0], `url("${await asset(match[2], base, allowed)}")`);
			}
			return text;
		}
		async function asset(name: string, base: string, allowed: string): Promise<string> {
			if (name.startsWith("data:")) {
				if (!/^data:(?:image\/(?:png|jpeg|webp|gif)|font\/(?:woff2?|ttf|otf));base64,[a-z0-9+/=]+$/i.test(name))
					fail("Unsupported inline data resource");
				return name;
			}
			const file = await within(allowed, base, name),
				type = mime[extname(file).toLowerCase()];
			if (!type) fail(`Unsupported asset: ${file}`);
			if (type === "image/svg+xml") {
				const { document: d } = parseHTML(await Bun.file(file).text());
				const svg = d.querySelector("svg");
				if (!svg) throw new Error(`No SVG: ${file}`);
				await bind(svg, dirname(file), allowed);
				return `data:image/svg+xml;base64,${Buffer.from(svg!.outerHTML).toString("base64")}`;
			}
			return `data:${type};base64,${Buffer.from(await Bun.file(file).arrayBuffer()).toString("base64")}`;
		}
		let nesting = 0;
		async function bind(container: Element, base: string, allowed: string) {
			if (++nesting > 24) fail("Asset nesting/cycle limit exceeded");
			for (const el of [container, ...container.querySelectorAll("*")]) {
				if (
					/^(script|iframe|object|embed|base|form|input|button|textarea|video|audio|source|foreignobject|animate|animatetransform|set)$/i.test(
						el.tagName,
					)
				)
					fail(`Forbidden element: ${el.tagName}`);
				if (el.tagName?.toLowerCase() === "meta" && el.hasAttribute("http-equiv")) fail("Meta refresh forbidden");
				for (const a of [...(el.attributes || [])]) {
					if (
						/^on/i.test(a.name) ||
						["srcdoc", "srcset", "ping", "action", "formaction"].includes(a.name.toLowerCase())
					)
						fail(`Forbidden attribute: ${a.name}`);
					if (/url\s*\(/i.test(a.value) && a.name !== "style" && !/^url\(#[\w:.-]+\)$/.test(a.value))
						fail(`Unsafe SVG/CSS reference: ${a.value}`);
				}
				if (el.hasAttribute?.("data-value")) {
					const spec = el.getAttribute("data-value")!,
						split = spec.indexOf("#");
					if (split < 1) fail(`Invalid data-value: ${spec}`);
					const s = sources.get(spec.slice(0, split));
					if (!s) fail(`Unknown source: ${spec}`);
					const value = pointer(JSON.parse(new TextDecoder().decode(s!.bytes)), spec.slice(split + 1));
					if (value === null || typeof value === "object") fail(`data-value must select a scalar: ${spec}`);
					el.textContent = String(value);
					el.removeAttribute("data-value");
				}
				if (el.hasAttribute?.("data-include")) {
					const id = el.getAttribute("data-include")!,
						s = sources.get(id),
						match = /^(\d+)-(\d+)$/.exec(el.getAttribute("data-lines") || "");
					if (!s || !match) fail(`Invalid source include: ${id}`);
					el.textContent = range(s!.lines, [Number(match![1]), Number(match![2])], id);
					el.removeAttribute("data-include");
				}
				if (el.tagName?.toLowerCase() === "cite" && el.hasAttribute?.("data-ref")) {
					// <cite data-ref="op:209-236,240-250 kernel:10">: validated against frozen sources.
					const parts = words(el.getAttribute("data-ref")).map((token) => {
						const match = /^([^:\s]+):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/.exec(token);
						if (!match) fail(`Invalid cite data-ref: ${token}`);
						const s = sources.get(match![1]);
						if (!s) fail(`Unknown cite source: ${match![1]}`);
						inlineCites.add(match![1]);
						const pairs = match![2].split(",").map((p) => {
							const [a, b = a] = p.split("-").map(Number);
							range(s!.lines, [a, b], `cite ${token}`);
							return [a, b] as [number, number];
						});
						return `${sourceLabel(s!.meta)}:${spans(pairs)}`;
					});
					if (!parts.length) fail("Empty cite data-ref");
					el.innerHTML = parts.map((x) => `<span>${escapeHtml(x)}</span>`).join("; ");
					el.removeAttribute("data-ref");
					el.setAttribute("class", `${el.getAttribute("class") || ""} source-cite`.trim());
				}
				if (el.hasAttribute?.("data-svg")) {
					const file = await within(allowed, base, el.getAttribute("data-svg")!);
					const { document: d } = parseHTML(await Bun.file(file).text());
					const svg = d.querySelector("svg");
					if (!svg) throw new Error(`No SVG: ${file}`);
					await bind(svg, dirname(file), allowed);
					el.replaceChildren(doc.importNode(svg, true));
					el.removeAttribute("data-svg");
				}
				if (el.hasAttribute?.("data-claims")) claimRefs(el);
				if (el.hasAttribute?.("data-source"))
					for (const id of words(el.getAttribute("data-source")))
						if (!sources.has(id)) fail(`Unknown data-source: ${id}`);
				if (el.tagName?.toLowerCase() === "link") {
					if (el.getAttribute("rel") !== "stylesheet") fail("Only stylesheet links supported");
					const file = await within(allowed, base, el.getAttribute("href")!);
					const style = doc.createElement("style");
					style.textContent = await css(await Bun.file(file).text(), dirname(file), allowed);
					el.replaceWith(style);
					continue;
				}
				if (el.tagName?.toLowerCase() === "style") el.textContent = await css(el.textContent ?? "", base, allowed);
				if (el.hasAttribute?.("style"))
					el.setAttribute("style", await css(el.getAttribute("style")!, base, allowed));
				for (const attr of ["src", "href", "xlink:href", "poster", "background"])
					if (el.hasAttribute?.(attr)) {
						const value = el.getAttribute(attr)!;
						if (value.startsWith("#")) continue;
						if (el.tagName?.toLowerCase() === "a" && attr === "href" && /^https?:\/\//i.test(value)) {
							new URL(value);
							el.setAttribute("rel", "noopener noreferrer");
							continue;
						}
						el.setAttribute(attr, await asset(value, base, allowed));
					}
			}
			nesting--;
		}
		async function fragment(name: string) {
			const file = await within(root, root, name),
				{ document: d } = parseHTML(await Bun.file(file).text());
			const box = doc.createElement("div");
			const nodes = d.querySelector("html")
				? [...d.querySelectorAll("head style,head link"), ...d.body.childNodes]
				: [...d.childNodes];
			for (const n of nodes) if (n.nodeType !== 10) box.appendChild(doc.importNode(n, true));
			await bind(box, dirname(file), root);
			return box;
		}
		const style = doc.createElement("style");
		if (!m.stylesheet) return fail("Missing book stylesheet");
		const sheet = await within(root, root, m.stylesheet);
		style.textContent = `${layout}\n${await css(await Bun.file(sheet).text(), dirname(sheet), root)}`;
		const short = m.short || m.title;
		// Paged.js merges same-named margin boxes and keeps only the last rule's declarations, so the
		// stylesheet owns the boxes and the build supplies their text through custom properties.
		style.textContent += `\n:root{--manual-short:${cssText(short)};--manual-mark:${cssText(m.publicationLabel)}}`;
		doc.head.appendChild(style);
		const append = (box: Element) => {
			while (box.firstChild) doc.body.appendChild(box.firstChild);
		};
		if (m.cover) {
			const cover = doc.createElement("div");
			cover.className = "cover";
			const f = await fragment(m.cover);
			cover.append(...f.childNodes);
			doc.body.appendChild(cover);
		} else
			doc.body.insertAdjacentHTML(
				"beforeend",
				`<header class="cover" id="book-cover"><h1>${escapeHtml(m.title)}</h1><p>${escapeHtml(m.subtitle)}</p><p>${escapeHtml(m.author)} · ${escapeHtml(m.publicationLabel)}</p></header>`,
			);
		// Summary: the findings a reader needs first, on one page directly after the cover.
		if (m.summary !== undefined) {
			if (typeof m.summary !== "string" || !m.summary) fail("Manifest summary must be an HTML fragment path");
			const box = await fragment(m.summary);
			if (box.querySelector("h1,h2,section,figure,.part"))
				fail(
					"Summary fragment may not contain h1/h2 headings, sections, figures or parts; the builder supplies its heading",
				);
			if (!box.querySelector("p,li")) fail("Summary needs at least one paragraph or list item");
			for (const el of box.querySelectorAll("[data-claims]")) claimRefs(el, true);
			const sum = doc.createElement("section");
			sum.className = "summary";
			sum.id = "book-summary";
			sum.setAttribute("aria-labelledby", "book-summary-title");
			sum.innerHTML = '<h1 id="book-summary-title" data-running="Summary">Summary</h1>';
			sum.append(...[...box.childNodes]);
			doc.body.appendChild(sum);
		} else warnings.push('No summary: set manifest "summary" to an HTML fragment stating the main findings');
		// Front matter and contents carry no running head of their own; an empty value stops the
		// summary's head from running on to them.
		if (m.front) {
			const box = await fragment(m.front),
				first = [...box.children].find((e) => !/^(style|link)$/i.test(e.tagName));
			if (first && !box.querySelector("[data-running]")) first.setAttribute("data-running", "");
			append(box);
		}
		const toc = doc.createElement("nav");
		toc.className = "toc";
		toc.id = "book-contents";
		toc.setAttribute("aria-label", "Contents");
		toc.innerHTML = '<h1 data-running="">Contents</h1>';
		doc.body.appendChild(toc);
		const entries: { id: string; num: string; title: string; part?: boolean }[] = [],
			figures: { id: string; title: string; finding: string }[] = [];
		if (m.summary) entries.push({ id: "book-summary", num: "", title: "Summary" });
		for (const [ci, ch] of m.chapters.entries()) {
			if (!ch.id || !ch.title) fail("Chapter needs id/title");
			const box = await fragment(ch.file),
				sections = [...box.querySelectorAll("section.sec")];
			if (!sections.length) fail(`No semantic sections: ${ch.file}`);
			const part = doc.createElement("header");
			part.className = "part";
			part.id = ch.id;
			if (ch.deck !== undefined && typeof ch.deck !== "string") fail(`Chapter deck must be text: ${ch.id}`);
			part.innerHTML = `<p class="part-eyebrow">PART ${ci + 1}</p><h1>${escapeHtml(ch.title)}</h1>${ch.deck ? `<p class="part-deck">${escapeHtml(ch.deck)}</p>` : ""}<span class="part-numeral" aria-hidden="true">${ci + 1}</span>`;
			doc.body.appendChild(part);
			entries.push({ id: ch.id, num: String(ci + 1), title: ch.title, part: true });
			let fi = 0;
			for (const [si, sec] of sections.entries()) {
				if (!sec.id || !sec.getAttribute("data-title") || !sec.hasAttribute("data-deck"))
					fail(`Section missing id/title/deck: ${ch.file}`);
				const refs = claimRefs(sec, true),
					title = `${ci + 1}.${si + 1} ${sec.getAttribute("data-title")}`;
				if (layoutPlan.sections?.[sec.id]?.break === "page") {
					sec.setAttribute("data-layout-break", "page");
					layoutSeen.add(sec.id);
				}
				for (const fig of [...sec.children].filter((e) => e.matches?.("figure.fig"))) {
					const want = layoutPlan.figures?.[fig.id];
					if (!want || !Number.isInteger(want.after) || want.after < 0) continue;
					layoutSeen.add(fig.id);
					fig.remove();
					const flow = [...sec.children].filter((e) => !e.matches?.("figure.fig"));
					const k = Math.min(want.after, flow.length);
					if (k === 0) sec.insertBefore(fig, sec.firstChild);
					else flow[k - 1].after(fig);
				}
				sec.insertAdjacentHTML(
					"afterbegin",
					`<h2 data-running="${escapeHtml(sec.getAttribute("data-title")!)}"><span class="sec-number">${ci + 1}.${si + 1}</span> ${escapeHtml(sec.getAttribute("data-title")!)}</h2><p class="deck">${escapeHtml(sec.getAttribute("data-deck")!)}</p>`,
				);
				// Keep the heading, deck and lede on one page: Paged.js ignores break-after on a heading when the
				// next block overflows line by line, which leaves a heading alone at the foot of a page.
				{
					const open = doc.createElement("div");
					open.setAttribute("class", "sec-open");
					const h = sec.firstElementChild!,
						d = h.nextElementSibling!,
						l = d.nextElementSibling;
					sec.insertBefore(open, h);
					open.append(h, d);
					if (l?.tagName?.toLowerCase() === "p" && /\blede\b/.test(l.getAttribute("class") || "")) open.append(l);
				}
				// One entry per source: "core/ir/op.go:1–62, 193–275". Revisions live once in the
				// generated Sources and versions table; non-source-stated evidence is marked.
				const grouped = new Map<string, { pairs: [number, number][]; status: Set<string> }>();
				for (const c of refs)
					for (const s of c.sources) {
						const g = grouped.get(s.id) || { pairs: [], status: new Set() };
						if (!g.pairs.some((p) => p[0] === s.lines[0] && p[1] === s.lines[1]))
							g.pairs.push([...s.lines] as [number, number]);
						g.status.add(c.status);
						grouped.set(s.id, g);
					}
				const evidence = [...grouped].map(([id, g]) => {
					const meta = sources.get(id)!.meta,
						marks = [...g.status].filter((x) => x !== "source-stated");
					return `${sourceLabel(meta)}:${spans(g.pairs)}${marks.length ? ` (${marks.join(", ")})` : ""}`;
				});
				sec.insertAdjacentHTML(
					"beforeend",
					`<p class="sources"><span class="sources-label">Sources:</span> ${escapeHtml(evidence.join("; "))}</p>`,
				);
				entries.push({ id: sec.id, num: `${ci + 1}.${si + 1}`, title: sec.getAttribute("data-title")! });
				part.insertAdjacentHTML(
					"beforeend",
					`<a class="page-ref" href="#${encodeURIComponent(sec.id)}">${escapeHtml(title)}</a>`,
				);
			}
			for (const fig of box.querySelectorAll(".fig")) {
				const refs = claimRefs(fig, true),
					ids = words(fig.getAttribute("data-source")),
					cap = fig.querySelector("figcaption"),
					tag = (fig.getAttribute("data-tag") || "").trim();
				if (!fig.id || !fig.getAttribute("data-title") || !ids.length || !cap?.querySelector("b,strong"))
					fail(`Figure requires id/title/source/claims/bold finding: ${fig.id}`);
				if (!fig.closest("section.sec"))
					fail(`Figure must be inside a section (running heads, Sources lines): ${fig.id}`);
				if (!tag)
					fail(
						`Figure requires data-tag stating kind and provenance, e.g. "captured bytes" or "source-derived · schematic": ${fig.id}`,
					);
				for (const id of ids)
					if (!sources.has(id) || !refs.some((c) => c.sources.some((s) => s.id === id)))
						fail(`Figure source not backed by claims: ${fig.id}/${id}`);
				const number = `${ci + 1}.${++fi}`,
					title = `Figure ${number} — ${fig.getAttribute("data-title")}`;
				fig.insertAdjacentHTML(
					"afterbegin",
					`<div class="fig-header" id="${escapeHtml(fig.id)}--label"><span class="fig-label"><span class="fig-number">Fig. ${number}</span> ${escapeHtml(fig.getAttribute("data-title")!)}</span><span class="fig-tag">${escapeHtml(tag)}</span></div>`,
				);
				fig.setAttribute("aria-labelledby", `${fig.id}--label`);
				figures.push({ id: fig.id, title, finding: cap!.querySelector("b,strong")!.textContent.trim() });
			}
			append(box);
		}
		for (const e of entries)
			toc.insertAdjacentHTML(
				"beforeend",
				`<a class="page-ref${e.part ? " toc-part" : ""}" href="#${encodeURIComponent(e.id)}"><span class="toc-num">${escapeHtml(e.num)}</span><span class="toc-title">${escapeHtml(e.title)}</span></a>`,
			);
		// Generated reference matter: every cited source once, with its frozen revision and origin.
		const cited = new Set<string>(inlineCites);
		for (const c of usedClaims) for (const s of claims.get(c)!.sources) cited.add(s.id);
		const reference = doc.createElement("section");
		reference.className = "reference";
		reference.id = "book-sources";
		for (const id of [...Object.keys(layoutPlan.figures ?? {}), ...Object.keys(layoutPlan.sections ?? {})])
			if (!layoutSeen.has(id)) warnings.push(`Layout names unknown id: ${id}`);
		reference.innerHTML = `<h1 data-running="Sources and versions">Sources and versions</h1><p class="deck">The claims in this ${escapeHtml(m.kind ? m.kind.toLowerCase() : "manual")} cite these files by line range. Each file was copied at the listed revision, and its SHA-256 hash was checked when this edition was built.</p><table><thead><tr><th>Source</th><th>Revision</th><th>Lines in copy</th><th>Origin</th></tr></thead><tbody>${m.sources
			.filter((s) => cited.has(s.id))
			.map(
				(s) =>
					`<tr><td><code>${escapeHtml(sourceLabel(s))}</code></td><td><code>${escapeHtml(shortRevision(s.revision))}</code></td><td>${sources.get(s.id)!.lines.length}</td><td>${/^https?:\/\//i.test(s.origin) ? `<a href="${escapeHtml(s.origin)}" rel="noopener noreferrer">${escapeHtml(s.origin.replace(/^https?:\/\//, "").replace(/\/(?:blob|tree|raw)\/[^/]+\/.*$/, ""))}</a>` : escapeHtml(s.origin)}</td></tr>`,
			)
			.join("")}</tbody></table>`;
		doc.body.appendChild(reference);
		const index = doc.createElement("nav");
		index.className = "figure-index";
		index.id = "book-figures";
		index.innerHTML = '<h1 data-running="Figures">Figures</h1>';
		for (const f of figures)
			index.insertAdjacentHTML(
				"beforeend",
				`<div class="figure-entry"><a class="page-ref" href="#${encodeURIComponent(f.id)}">${escapeHtml(f.title)}</a><p class="figure-finding">${escapeHtml(f.finding)}</p></div>`,
			);
		if (figures.length) doc.body.appendChild(index);
		// Inline cross-references: <a class="xref" href="#id">Figure 2.1</a> gains "(p. N)".
		for (const a of doc.querySelectorAll("a.xref"))
			if (!(a.getAttribute("href") || "").startsWith("#"))
				fail(`xref must point inside the book: ${a.getAttribute("href")}`);
		for (const sec of doc.querySelectorAll("section.sec")) claimRefs(sec, true);
		for (const fig of doc.querySelectorAll(".fig")) {
			claimRefs(fig, true);
			if (
				!fig.id ||
				!fig.getAttribute("data-title") ||
				!words(fig.getAttribute("data-source")).length ||
				!fig.querySelector("figcaption b,figcaption strong")
			)
				fail(`Invalid figure: ${fig.id}`);
		}
		const ids = new Set<string>();
		for (const el of doc.querySelectorAll("[id]")) {
			if (!el.id || ids.has(el.id) || el.id === "book-zoom") fail(`Duplicate/reserved ID: ${el.id}`);
			ids.add(el.id);
		}
		for (const el of doc.querySelectorAll("*"))
			for (const attr of ["href", "xlink:href", "aria-labelledby", "aria-describedby"]) {
				const v = el.getAttribute(attr);
				if (!v) continue;
				const refs = attr.startsWith("aria-")
					? words(v)
					: v.startsWith("#")
						? [decodeURIComponent(v.slice(1))]
						: [];
				for (const id of refs) if (!ids.has(id)) fail(`Unresolved reference: ${id}`);
			}
		for (const el of doc.querySelectorAll("*")) {
			for (const attr of [...el.attributes])
				for (const match of attr.value.matchAll(/url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)/g))
					if (!ids.has(match[1])) fail(`Unresolved SVG/CSS reference: ${match[1]}`);
		}
		for (const c of claims.keys()) if (!usedClaims.has(c)) warnings.push(`Unused claim: ${c}`);
		const serialize = () => `<!doctype html>\n${restoreBookStyleCombinators(doc.documentElement.outerHTML)}`;
		const html = serialize();
		const versions: Record<string, string> = { bun: Bun.version };
		for (const name of ["playwright", "pagedjs", "linkedom", "pdf-lib"])
			versions[name] = JSON.parse(await Bun.file(require.resolve(`${name}/package.json`)).text()).version;
		const pw = await import("playwright");
		browser = await pw.chromium.launch({ headless: true, timeout: 30000, ...browserOptions });
		const page = await browser.newPage();
		page.setDefaultTimeout(30000);
		page.setDefaultNavigationTimeout(30000);
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.route("**/*", (route) => {
			errors.push(`Network blocked: ${route.request().url()}`);
			return route.abort();
		});
		// Paged.js sizes its virtual pages in screen media; Chromium print rules
		// collapse them to viewport height if audited in print media.
		await page.emulateMedia({ media: "screen", colorScheme: "light" });
		await page.setContent(html, { waitUntil: "load", timeout: 30000 });
		await page.evaluate(() => {
			(window as Partial<PagedWindow>).PagedConfig = { auto: false };
		});
		await page.addScriptTag({
			path: resolve(dirname(require.resolve("pagedjs/package.json")), "dist/paged.polyfill.js"),
		});
		await page.evaluate(async () => {
			const bounded = (p: Promise<unknown>, ms: number, label: string) =>
				Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms))]);
			await bounded(Promise.all([...document.fonts].map((f) => f.load())), 30000, "Font load timeout");
			await bounded(document.fonts.ready, 30000, "Fonts ready timeout");
			await bounded(Promise.all([...document.images].map((i) => i.decode())), 30000, "Image decode timeout");
			// Paged.js 0.4.3 rebuilds a split table without its <thead>. Repeat the header on every continuation
			// during layout (not afterwards), so the rows that follow are measured below it and cannot overflow.
			const P = (window as Partial<PagedWindow>).Paged;
			if (!P) throw new Error("Paged.js did not initialise");
			P.registerHandlers(
				class extends P.Handler {
					renderNode(clone: Element | undefined, node: Element | undefined) {
						if (clone?.nodeName !== "TR") return;
						const table = clone.closest?.("table[data-split-from]");
						if (!table || table.querySelector(":scope>thead")) return;
						const head = node?.closest?.("table")?.querySelector(":scope>thead");
						if (!head) return;
						const copy = head.cloneNode(true) as Element;
						copy.setAttribute("data-repeated-header", "");
						for (const el of [copy, ...copy.querySelectorAll("[data-ref]")]) el.removeAttribute("data-ref");
						table.insertBefore(copy, table.firstChild);
					}
				},
			);
			// A section can start at the foot of a page with nothing of it rendered there; Paged.js keeps the id
			// on that empty fragment, so contents and cross-references would name the wrong page. Move the id to
			// the fragment where the section's content begins.
			// It must run before Paged.js resolves target-counter() for that page, so it goes first in the handler list.
			const movedIds = new Map<string, string>();
			P.registeredHandlers.unshift(
				class extends P.Handler {
					afterPageLayout(pageElement: Element) {
						for (const el of pageElement.querySelectorAll<HTMLElement>("[id][data-ref]")) {
							const empty = !el.textContent?.trim() && !el.querySelector("img,svg,table,figure");
							if (empty && el.nextElementSibling === null && el.dataset.ref) {
								movedIds.set(el.dataset.ref, el.id);
								el.removeAttribute("id");
							}
						}
					}
					renderNode(clone: Element | undefined) {
						const host = clone?.closest?.("[data-split-from]");
						const ref = host?.getAttribute("data-split-from");
						if (host && ref && movedIds.has(ref) && !host.id) {
							host.id = movedIds.get(ref)!;
							host.removeAttribute("data-id");
							movedIds.delete(ref);
						}
					}
				},
			);
			const previewer = new P.Previewer();
			await bounded(previewer.preview(), 90000, "Pagination timeout");
			await bounded(document.fonts.ready, 30000, "Paged fonts timeout");
			// Running heads name the matter in force at the top of the page. Paged.js 0.4.3 shows the
			// first data-running value on the page, so a heading that starts below carried-over content (the
			// figure index sharing the last Sources page) would relabel the continuation. Its pixel-based
			// `start` keyword is unreliable, so decide by document order: any text, image, SVG or table
			// before the page's first [data-running] means the previous string still applies.
			let carry = "";
			for (const page of document.querySelectorAll<HTMLElement>(".pagedjs_page")) {
				const content = page.querySelector(".pagedjs_page_content"),
					heads = content ? [...content.querySelectorAll("[data-running]")] : [];
				if (!content || !heads.length) continue;
				const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
				let before = false;
				while (walker.nextNode()) {
					const n = walker.currentNode;
					if (n === heads[0]) break;
					if (n.nodeType === 3 ? n.textContent?.trim() : /^(img|svg|table)$/i.test(n.nodeName)) {
						before = true;
						break;
					}
				}
				if (before) {
					page.setAttribute("data-running-carried", "");
					page.style.setProperty("--pagedjs-string-first-section", `"${carry.replace(/["\\]/g, "\\$&")}"`);
				}
				carry = heads[heads.length - 1].getAttribute("data-running") || "";
			}
			await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
		});
		const audit = await page.evaluate(inspectBook);
		const runningHeadCarried = await page.evaluate(() =>
			[...document.querySelectorAll(".pagedjs_page")].flatMap((p, i) =>
				p.hasAttribute("data-running-carried") ? [i + 1] : [],
			),
		);
		const summaryPages = await page.evaluate(() =>
			[...document.querySelectorAll(".pagedjs_page")].flatMap((p, i) =>
				p.querySelector(".summary") ? [i + 1] : [],
			),
		);
		if (summaryPages.length > 1) fail(`Summary must fit on one page; it spans pages ${summaryPages.join(", ")}`);
		if (errors.length || audit.errors.length) {
			fail(JSON.stringify({ browser: errors, layout: audit.errors }));
		}
		for (const a of doc.querySelectorAll("a.page-ref, a.xref")) {
			const id = decodeURIComponent(a.getAttribute("href")!.slice(1));
			a.setAttribute("data-page", String(audit.anchorPages[id]));
		}
		const screen = serialize()
			.replace(
				"</head>",
				'<style>@media screen{.page-ref::after{content:" · " attr(data-page)}a.xref::after{content:" (p. " attr(data-page) ")"}}</style></head>',
			)
			.replace("</body>", `${zoom}</body>`);
		await page.emulateMedia({ media: "print" });
		const bytes = await page.pdf({
			preferCSSPageSize: true,
			printBackground: true,
			tagged: true,
			outline: true,
		});
		const finished = await finishPDF(
			bytes,
			entries.map((e) => ({
				id: e.id,
				title: e.part ? `${e.num}. ${e.title}` : e.num ? `${e.num} ${e.title}` : e.title,
			})),
			audit.anchorPages,
			m,
			audit.pages.length,
		);
		const receipt = {
			schema: 1,
			started,
			errors,
			warnings,
			layoutFile,
			versions,
			layout: audit,
			runningHeadCarried,
			summaryPages,
			passed: true,
			finished: new Date().toISOString(),
			pages: audit.pages.length,
			claims: m.claims,
			sources: m.sources,
			manifestSHA256: hash(new Uint8Array(await Bun.file(manifestPath).arrayBuffer())),
			anchorPages: audit.anchorPages,
			diagramMinimumPt: audit.diagramMinimumPt,
			outline: finished.outline,
			tagged: finished.tagged,
			limitations: ["Automated gates do not replace all-page visual, contrast, reading-order and evidence review."],
		};
		return {
			pdfBytes: finished.bytes,
			standaloneHtml: screen,
			audit: receipt,
			sourcesManifest: { sources: m.sources, claims: m.claims, versions, anchorPages: audit.anchorPages },
			citedSources: m.sources.filter((s) => cited.has(s.id)),
		};
	} finally {
		await browser?.close();
	}
}
