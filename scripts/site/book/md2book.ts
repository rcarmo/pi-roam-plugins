/**
 * Turns `memo.md` (the canonical Markdown) into the `technical-manual` book inputs:
 * `book/book.css`, `book/fonts/*`, `book/summary.html`, `book/front.html`,
 * `book/cover.html`, `book/chapters/*.html` and `manual.json`.
 * Structure (Parts, sections, figures, tiers, cover text) comes from memo.md; see structure.ts.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { marked } from "marked";
import { NIPHRA_ROOT } from "../../lib/catalog-theme.ts";
import { attrs, dashes, figureOutput, IMAGE_LINE, readStructure, slug } from "./structure.ts";
import { LOGO, PLATE, PMW, partTheme, renderBrandTileSvg, THEME } from "./theme.ts";

type Source = { id: string; path: string; label?: string; origin: string; revision: string };
type Claim = { id: string; status: string; text: string; sources: { id: string; lines: [number, number] }[] };

export async function stageBookMarkup(root: string, publicationLabel: string) {
	const read = (name: string) => Bun.file(join(root, name));
	const write = (name: string, bytes: string) => Bun.write(join(root, name), bytes);
	const raw = await read("memo.md").text();
	const fail = (message: string): never => {
		throw new Error(`md2book: ${message}`);
	};

	const fm = /^---\n([\s\S]*?)\n---\n/.exec(raw) ?? fail("memo.md needs front matter");
	const meta: Record<string, string> = {};
	for (const line of fm[1]!.split("\n")) {
		const m = /^(\w+):\s*(.*)$/.exec(line);
		if (m) meta[m[1]!] = m[2]!;
	}
	const brand = meta.brand ?? meta.title!;
	let body = raw.slice(fm[0].length);
	body = body.replace(/<!--([\s\S]*?)-->/g, (all: string, inner: string) =>
		/^\s*(\/?summary|\/?front|part |sec |fig |claims:)/.test(inner) ? all : "",
	);

	const esc = (s: string) =>
		s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

	/** Convert ASCII `--` to typographic em dashes only in rendered HTML text outside code/pre/style/script tags. */
	function convertDashes(html: string): string {
		let inCode = 0;
		return html
			.split(/(<[^>]+>)/g)
			.map((tok) => {
				if (tok.startsWith("<")) {
					if (/^<(?:code|pre|script|style)\b/i.test(tok) && !tok.endsWith("/>")) inCode++;
					else if (/^<\/(?:code|pre|script|style)\b/i.test(tok)) inCode = Math.max(0, inCode - 1);
					return tok;
				}
				if (inCode > 0) return tok;
				return tok.replace(/ -- /g, " — ").replace(/([A-Za-z0-9)])--([A-Za-z0-9(])/g, "$1—$2");
			})
			.join("");
	}

	const claimsById = new Map<string, Claim>(((await read("claims.json").json()) as Claim[]).map((c) => [c.id, c]));
	const RASTER = /\.(?:png|jpe?g|webp|gif)$/i;

	/**
	 * Figures: an image alone on its line, followed by a caption paragraph that opens with a bold finding.
	 * An optional `<!-- fig ... -->` line before the image overrides any default:
	 * id (from the title), title (the alt text), tag (the image title, else "schematic"),
	 * claims (the section's claims) and source (the sources those claims cite).
	 */
	function figures(md: string, depth: number, sectionClaims: string): string {
		const up = "../".repeat(depth);
		const lines = md.split("\n");
		const out: string[] = [];
		for (let i = 0; i < lines.length; i++) {
			const img = IMAGE_LINE.exec(lines[i]!);
			if (!img) {
				out.push(lines[i]!);
				continue;
			}
			let f: Record<string, string> = {};
			const prev = out.length ? out[out.length - 1]! : "";
			const directive = /^<!-- fig ([^>]*?) -->\s*$/.exec(prev);
			if (directive) {
				f = attrs(directive[1]!);
				out.pop();
			}
			let j = i + 1;
			while (j < lines.length && !lines[j]!.trim()) j++;
			const capLines: string[] = [];
			while (j < lines.length && lines[j]!.trim()) capLines.push(lines[j++]!);
			const caption = capLines.join("\n").trim();
			if (!/^\*\*\S.*?\*\*/.test(caption))
				fail(`figure "${img[1]}" needs a caption paragraph that opens with a **bold finding**`);
			const title = dashes(f.title ?? img[1]!);
			const claims = f.claims ?? sectionClaims;
			const source =
				f.source ??
				[
					...new Set(
						claims
							.split(/\s+/)
							.flatMap((id) =>
								(claimsById.get(id) ?? fail(`figure "${title}": unknown claim ${id}`)).sources.map((s) => s.id),
							),
					),
				].join(" ");
			const id = f.id ?? `fig-${slug(title)}`;
			const tag = dashes(f.tag ?? img[3] ?? "schematic");
			const src = figureOutput(img[2]!);
			const drawing = RASTER.test(src)
				? `<div class="drawing"><img src="${esc(up + src)}" alt="${esc(img[1]!)}"></div>`
				: `<div class="drawing" data-svg="${esc(up + src)}" aria-label="${esc(img[1]!)}"></div>`;
			out.push(
				`<figure class="fig" id="${esc(id)}" data-title="${esc(title)}" data-source="${esc(source)}" data-claims="${esc(claims)}" data-tag="${esc(tag)}">${drawing}<figcaption>${marked.parseInline(caption)}</figcaption></figure>`,
			);
			i = j - 1;
		}
		return out.join("\n");
	}

	function render(md: string, depth: number, sectionClaims = ""): string {
		md = figures(md, depth, sectionClaims);
		md = md.replace(/\]\] \[\[/g, " ");
		md = md.replace(/\[\[([^\]]+)\]\]/g, (_all, ref: string) => `<cite data-ref="${esc(ref.trim())}"></cite>`);
		let html = marked.parse(md, { async: false }) as string;
		html = convertDashes(html);
		html = html.replace(/<a href="#/g, '<a class="xref" href="#');
		html = html.replace(
			/<(p|li)>([\s\S]*?)\s*<!-- claims: ([^>]*?) -->/g,
			(_all, tag: string, inner: string, ids: string) => `<${tag} data-claims="${esc(ids.trim())}">${inner}`,
		);
		if (/<!--/.test(html))
			fail(`unconsumed directive near: ${html.slice(html.indexOf("<!--"), html.indexOf("<!--") + 80)}`);
		return html.trim();
	}
	const lede = (html: string) =>
		html.replace(/^<p>/, '<p class="lede">').replace(/^<p data-claims/, '<p class="lede" data-claims');

	function block(name: string): string {
		const m = new RegExp(`<!-- ${name} -->([\\s\\S]*?)<!-- /${name} -->`).exec(body) ?? fail(`missing ${name} block`);
		body = body.replace(m[0], "");
		return m[1]!.trim();
	}

	await mkdir(join(root, "book/chapters"), { recursive: true });
	await mkdir(join(root, "book/fonts"), { recursive: true });

	// Stage self-hosted repo fonts inside `book/fonts/` for `build-book.ts` asset embedding.
	const niphraFiles = [
		"NiphraSerif.woff2",
		"NiphraSerif-Italic.woff2",
		"NiphraSans-latin.woff2",
		"NiphraSans-latin-ext.woff2",
		"NiphraSans-Italic-latin.woff2",
		"NiphraMono-latin.woff2",
		"NiphraMono-latin-ext.woff2",
		"NiphraMono-Italic-latin.woff2",
		"DepartureMono-Regular.woff2",
	];
	for (const f of niphraFiles) await copyFile(join(NIPHRA_ROOT, "files", f), join(root, "book/fonts", f));

	/**
	 * `@font-face` rules copied from the bundled `@earendil-works/elanor-fonts` stylesheets
	 * (unicode ranges intact) for the staged files only, plus the metric-adjusted
	 * `Niphra Serif Fallback` faces at book weight 400. The fallback names Georgia first and
	 * ends with the staged Niphra file so the face always loads on hosts without Georgia.
	 */
	async function niphraFontFaces(): Promise<string> {
		const staged = new Set(niphraFiles);
		const out: string[] = [];
		for (const sheet of ["niphra-serif", "niphra-sans", "niphra-mono", "departure-mono"]) {
			const css = (await Bun.file(join(NIPHRA_ROOT, `${sheet}.css`)).text()).replace(/\/\*[\s\S]*?\*\//g, "");
			for (const m of css.matchAll(/@font-face\s*\{([\s\S]*?)\}/g)) {
				const body = m[1]!.replace(/\s+/g, " ").trim();
				const file = /url\('\.\/files\/([^']+)'\)/.exec(body)?.[1];
				if (file) {
					if (staged.has(file)) out.push(`@font-face{${body.replace("url('./files/", "url('fonts/")}}`);
					continue;
				}
				if (/font-family: 'Niphra Serif Fallback'/.test(body) && /font-weight: 400;/.test(body)) {
					const italic = /font-style: italic/.test(body);
					out.push(
						`@font-face{${body.replace(/src: ([^;]+);/, (_all: string, src: string) => `src: ${src}, url('fonts/${italic ? "NiphraSerif-Italic" : "NiphraSerif"}.woff2') format('woff2');`)}}`,
					);
				}
			}
		}
		for (const f of niphraFiles)
			if (!out.some((r) => r.includes(`fonts/${f}`))) fail(`no @font-face for staged font ${f}`);
		return out.join("\n");
	}

	// Summary findings take the logo colours in turn (coral, blue, yellow); the zone is an attribute so print renderers keep it.
	const zones = ["coral", "blue", "yellow"];
	const summary = lede(render(block("summary"), 1)).replace(/<ol>([\s\S]*?)<\/ol>/g, (_all, items: string) => {
		let n = 0;
		return `<ol>${items.replace(/<li(?=[\s>])/g, () => `<li data-zone="${zones[n++ % zones.length]}"`)}</ol>`;
	});
	await write("book/summary.html", `${summary}\n`);

	const front = lede(render(block("front").replace(/^## /m, "# "), 1));
	await write("book/front.html", `<section class="front" id="memo-front">\n${front}\n</section>\n`);

	const structure = readStructure(raw);
	const parts = body.split(/^# /m).slice(1);
	const chapters: { id: string; title: string; file: string; deck: string; tier: string; index: number }[] = [];
	for (const [pi, part] of parts.entries()) {
		const info = structure.parts[pi] ?? fail(`part ${pi + 1} not found by the structure reader`);
		const sections = part.split(/^## /m).slice(1);
		let html = "";
		for (const [si, sec] of sections.entries()) {
			const sInfo = info.sections[si]!;
			const s = /<!-- sec ([^>]*?) -->/.exec(sec) ?? fail(`section without directive: ${sInfo.title}`);
			const content = lede(render(sec.slice(sec.indexOf(s[0]) + s[0].length), 2, sInfo.claims));
			html += `<section class="sec" data-part="${info.index}" id="${esc(sInfo.id)}" data-title="${esc(sInfo.title)}" data-deck="${esc(sInfo.deck)}" data-claims="${esc(sInfo.claims)}">\n${content}\n</section>\n`;
		}
		const file = `book/chapters/${String(info.index).padStart(2, "0")}-${info.id.replace(/^part-/, "")}.html`;
		await write(file, html);
		chapters.push({ id: info.id, title: info.title, file, deck: info.deck, tier: info.tier, index: info.index });
	}

	/** Per-Part CSS rules, generated for however many Parts memo.md has. */
	const darkText: Record<string, string> = {
		[PMW.badge.coral]: THEME.darkMode.secCoral,
		[PMW.badge.green]: THEME.darkMode.secGreen,
		[PMW.badge.blue]: THEME.darkMode.secBlue,
		[PMW.badge.yellow]: PMW.dark.yellow,
	};
	const perPart = (rule: (c: (typeof chapters)[number], t: ReturnType<typeof partTheme>) => string) =>
		chapters.map((c) => rule(c, partTheme(c.index))).join("\n");
	const partId = (c: (typeof chapters)[number]) => CSS_ID(c.id);
	function CSS_ID(id: string) {
		return `#${id.replace(/[^\w-]/g, (ch) => `\\${ch}`)}`;
	}

	// Stylesheet implementing rcarmo/pi-roam-plugins/DESIGN.md:
	// Niphra Serif (book weight 400 only), Niphra Sans (body, tables, running heads & tracked uppercase topicals),
	// Niphra Mono (tabular code, citations, figure tags & folios), DepartureMono (pixel badges), warm-graphite
	// surfaces, the Pi Roam logo triad (coral cap, blue stem, yellow foot) and Pi Mosaic & Wire block decorations.
	const ink = PLATE.surface; // cover and Part opener surfaces
	// DepartureMono digits are 8 pixel rows (1/11 em each) starting 0.147 em below the content box (measured in the PDF): at 12pt with 3pt top
	// padding the cap (2 rows) ends at 6.95pt and the foot (last row) starts at 12.4pt in the badge's padding box.
	const zoned = (c: { coral: string; blue: string; yellow: string }) =>
		`linear-gradient(to bottom,${c.coral} 0 6.95pt,${c.blue} 6.95pt 12.4pt,${c.yellow} 12.4pt 100%)`;
	const pageEdge = (file: string) =>
		`background:url('../diagrams/${file}.svg') left top / 612pt 792pt no-repeat,${PMW.surface.bg}`;
	const catalogCss = `
${await niphraFontFaces()}

:root,body[data-theme=cool],body[data-theme=warm]{
  --paper:${PMW.surface.bg};
  --panel:${PMW.surface.surface};
  --card:${PMW.surface.card};
  --ink:${PMW.surface.fg};
  --muted:${PMW.surface.muted};
  --faint:${PMW.surface.subtle};
  --rule:${PMW.surface.border};
  --rule-strong:${PMW.surface.borderStrong};
  --link-rule:${PMW.surface.linkRule};
  --accent:${PMW.badge.blue};
  --code:${PMW.surface.fg};
  --logo-coral:${LOGO.badge.coral};
  --logo-blue:${LOGO.badge.blue};
  --logo-yellow:${LOGO.badge.yellow};
  --tint-coral:${PMW.tint.coral};
  --tint-blue:${PMW.tint.blue};
  --tint-yellow:${PMW.tint.yellow};
  --font-serif:'Niphra Serif','Niphra Serif Fallback',Georgia,serif;
  --font-sans:'Niphra Sans','Helvetica Neue',Arial,sans-serif;
  --font-mono:'Niphra Mono','SFMono-Regular',ui-monospace,Menlo,Monaco,Consolas,monospace;
  --font-pixel:'DepartureMono','Niphra Mono',ui-monospace,monospace;
  color-scheme:light dark;
}

*{box-sizing:border-box}
html,body{background:var(--paper);color:var(--ink)}
body{
  margin:0;
  font:9.25pt/1.54 var(--font-sans);
  font-kerning:normal;
  font-variant-ligatures:common-ligatures contextual;
  font-variant-numeric:lining-nums proportional-nums;
  text-rendering:optimizeLegibility;
}
p{margin:0 0 7pt;orphans:2;widows:2}

/* Butterick book-weight serif headings (DESIGN.md §2 rule 3): Niphra Serif at 400 only */
h1,h2,h3{
  font-family:var(--font-serif);
  font-weight:400;
  font-synthesis:none;
  letter-spacing:normal;
  color:var(--ink);
  break-after:avoid;
}
h1{font-size:25pt;line-height:1.22;padding-top:3pt}
h2{font-size:20.5pt;line-height:1.22;margin:0 0 7pt;padding-top:3pt}
h3{font-size:12pt;line-height:1.25;margin:14pt 0 5pt}

code,pre,kbd,samp,.mono{
  font-family:var(--font-mono);
  font-variant-ligatures:none;
  font-variant-numeric:lining-nums tabular-nums;
}
code{
  font-size:.85em;
  color:var(--code);
  background:var(--panel);
  padding:.6pt 2.6pt;
  border-radius:2.2pt;
  box-shadow:inset 0 0 0 .4pt var(--rule);
}
pre code{background:transparent;padding:0;border-radius:0;box-shadow:none}
pre{
  font-size:7.4pt;
  line-height:1.52;
  background:var(--panel);
  border:.6pt solid var(--rule);
  border-left:1.6pt solid var(--rule-strong);
  border-radius:4pt;
  padding:8pt 10pt;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  break-inside:avoid;
}

b,strong{font-weight:600}
em,i,dfn{font-style:italic;font-family:var(--font-serif);font-weight:400}
:is(em,i,dfn) :is(b,strong),:is(b,strong) :is(em,i,dfn){font-weight:400}
h1 em,h2 em,h3 em,code em{font-family:inherit}
a{color:inherit;text-decoration:none}
a.xref{text-decoration:underline;text-decoration-color:var(--link-rule);text-decoration-thickness:.7pt;text-underline-offset:.18em}
a.xref::after{font-size:.86em;color:var(--faint);font-variant-numeric:lining-nums tabular-nums}

/* Tracked uppercase sans topicals + Pi Mosaic 2x2 block pips (DESIGN.md §2 rule 4) */
.sec-number{
  display:block;
  font:600 7.2pt/1.2 var(--font-sans);
  letter-spacing:.08em;
  text-transform:uppercase;
  color:var(--muted);
  font-variant-numeric:lining-nums tabular-nums;
  padding-left:13pt;
  margin-bottom:6pt;
  background:url('../diagrams/pip-1.svg') left center / 8.5pt 8.5pt no-repeat;
}
${perPart((c, t) => `section.sec[data-part="${c.index}"] .sec-number{background-image:url('../diagrams/pip-${c.index}.svg');color:${t.badge}}`)}

/* Block-themed horizontal separators: logo triad, then the Part's tier cells */
.deck{
  font:italic 400 10.2pt/1.44 var(--font-serif);
  color:var(--muted);
  max-width:100%;
  margin:0 0 13pt;
  padding-bottom:14pt;
  border-bottom:0;
  background:url('../diagrams/sep-neutral.svg') left bottom / 100% auto no-repeat;
}
${perPart((c) => `section.sec[data-part="${c.index}"] .deck{background-image:url('../diagrams/sep-sec-${c.index}.svg')}`)}

.lede{font-size:9.85pt;line-height:1.52}
hr{border:0;height:10pt;margin:14pt 0;background:url('../diagrams/sep-neutral.svg') left center / 100% auto no-repeat}

.sources{
  font:400 6.2pt/1.5 var(--font-mono);
  font-variant-numeric:lining-nums tabular-nums;
  font-variant-ligatures:none;
  color:var(--muted);
  padding-top:9pt;
  border-top:0;
  background:url('../diagrams/sep-foot.svg') left top / 100% auto no-repeat;
  margin-top:11pt;
  overflow-wrap:anywhere;
  break-before:avoid;
}
.sources-label{font-family:var(--font-sans);font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--muted)}
cite.source-cite{font:normal 6.7pt var(--font-mono);font-variant-numeric:lining-nums tabular-nums;font-variant-ligatures:none;color:var(--muted);margin-left:.22em}
cite.source-cite>span{white-space:nowrap}

/* Paged media geometry: Niphra Sans running heads, Niphra Mono tabular folios */
@page{
  size:Letter;
  margin:60pt 58pt 62pt;
  background:${PMW.surface.bg};
  @top-left{content:string(section);font:400 7.1pt 'Niphra Sans','Helvetica Neue',Arial,sans-serif;color:${PMW.surface.muted};vertical-align:bottom;padding-bottom:12pt}
  @top-right{content:var(--manual-short);font:400 7.1pt 'Niphra Sans','Helvetica Neue',Arial,sans-serif;color:${PMW.surface.subtle};vertical-align:bottom;padding-bottom:12pt}
  @bottom-left{content:var(--manual-mark);font:600 6pt 'Niphra Sans','Helvetica Neue',Arial,sans-serif;color:${PMW.surface.subtle};vertical-align:top;padding-top:15pt}
  @bottom-right{content:counter(page);font:400 7.2pt 'Niphra Mono','SFMono-Regular',ui-monospace,monospace;font-variant-numeric:lining-nums tabular-nums;font-variant-ligatures:none;color:${PMW.surface.fg};vertical-align:top;padding-top:14pt}
}
@page cover{margin:0;background:${ink.bg};@top-left{content:none}@top-right{content:none}@bottom-left{content:none}@bottom-right{content:none}}
@page part{margin:0;background:${ink.bg};@top-left{content:none}@top-right{content:none}@bottom-left{content:none}@bottom-right{content:none}}
.pagedjs_page{background:var(--paper)}
/* Interior pages: outer-margin Pi Mosaic constellations (right pages: right edge; left pages: left edge) */
.pagedjs_pages>.pagedjs_page.pagedjs_right_page{${pageEdge("edge-right-0")}}
.pagedjs_pages>.pagedjs_page.pagedjs_left_page{${pageEdge("edge-left-0")}}
.pagedjs_pages>.pagedjs_page.pagedjs_right_page[data-page-number$="3"],.pagedjs_pages>.pagedjs_page.pagedjs_right_page[data-page-number$="7"]{${pageEdge("edge-right-1")}}
.pagedjs_pages>.pagedjs_page.pagedjs_left_page[data-page-number$="4"],.pagedjs_pages>.pagedjs_page.pagedjs_left_page[data-page-number$="8"]{${pageEdge("edge-left-1")}}
.pagedjs_pages>.pagedjs_page.pagedjs_cover_page,.pagedjs_pages>.pagedjs_page.pagedjs_part_page{background:${ink.bg}}

/* Cover: full-bleed dark architectural plate (diagrams/cover-plate.svg) with the title block set low */
.cover{
  page:cover;
  height:792pt;
  position:relative;
  padding:0;
  overflow:hidden;
  color:${ink.fg};
  background:${ink.bg} url('../diagrams/cover-plate.svg') left top / 612pt 792pt no-repeat;
  break-after:page;
}
#memo-cover{
  height:100%;
  display:flex;
  flex-direction:column;
  padding:42pt 54pt 52pt;
}
.cover .masthead{
  display:flex;
  justify-content:space-between;
  align-items:center;
  padding:0;
  border:0;
}
.cover .brand{
  display:inline-flex;
  align-items:center;
  gap:9pt;
  font:400 16pt/1 var(--font-serif);
  color:${ink.fg};
}
.cover .brand svg{display:block}${THEME.brand?.mark === "image" ? `\n.cover .brand img{display:block;object-fit:contain}\n.cover .cover-mark{position:absolute;left:66pt;top:124pt;width:196pt;height:196pt;object-fit:contain}` : ""}
.cover .meta-right{
  text-align:right;
  font:600 6.6pt/1.62 var(--font-sans);
  letter-spacing:.08em;
  font-variant-numeric:lining-nums tabular-nums;
  color:${ink.subtle};
}
.cover .book-published{letter-spacing:normal}
.cover .meta-topical{
  display:inline-flex;
  align-items:center;
  gap:6pt;
  text-transform:uppercase;
  color:${ink.fg};
}
.cover .mosaic-pips{display:inline-flex;gap:1pt;vertical-align:middle}
.cover .mosaic-pips i{display:inline-block;width:5pt;height:5pt;border-radius:.8pt}
.cover .cover-block-sep{
  margin-top:auto;
  height:10pt;
  margin-bottom:14pt;
  background:url('../diagrams/sep-cover.svg') left center / 100% auto no-repeat;
}
.cover h1{
  font:400 44pt/1.22 var(--font-serif);
  padding-top:4pt;
  margin:0 0 4pt;
  color:${ink.fg};
}
.cover .subtitle{
  font:italic 400 15.5pt/1.34 var(--font-serif);
  color:${THEME.cover.subtitle};
  max-width:430pt;
  text-wrap:balance;
  margin:0 0 12pt;
}
.cover .description{
  max-width:440pt;
  font:400 9pt/1.54 var(--font-sans);
  color:${ink.muted};
  margin:0 0 18pt;
}
.cover .description code{white-space:nowrap;color:${ink.fg};background:${THEME.cover.codeBg};box-shadow:inset 0 0 0 .4pt ${ink.border}}
.cover .topic-band{
  display:grid;
  grid-template-columns:1fr 1fr;
  column-gap:22pt;
  border-top:.7pt solid ${ink.border};
}
.cover .tier-chip{
  display:flex;
  align-items:center;
  gap:7pt;
  font:600 6.4pt/1.3 var(--font-sans);
  letter-spacing:.07em;
  text-transform:uppercase;
  padding:7.5pt 0 7pt;
  border:0;
  border-bottom:.5pt solid ${THEME.cover.chipRule};
  border-radius:0;
  background:none;
  color:${ink.fg};
}
.cover .tier-chip i{flex:none;display:inline-block;width:6pt;height:6pt;border-radius:.8pt;box-shadow:7pt 0 0 -.5pt ${PLATE.hues.frame}}
.cover .tier-chip i{margin-right:7pt}

/* Part opener pages: dark graphite + logo-zoned Pi Mosaic pixel numeral + block-themed deck divider */
.part{
  page:part;
  height:792pt;
  padding:68pt 68pt 56pt;
  color:${ink.fg};
  background:${ink.bg} left top / 612pt 792pt no-repeat;
  position:relative;
  overflow:hidden;
  break-before:page;
  break-after:page;
}
${perPart((c) => `${partId(c)}.part{background-image:url('../diagrams/part-bg-${c.index}.svg')}`)}
.part .part-numeral{display:none}
.part>.part-eyebrow{
  font:600 7.6pt/1.2 var(--font-sans);
  letter-spacing:.09em;
  text-transform:uppercase;
  color:${ink.subtle};
  margin:0 0 14pt;
}
${perPart((c, t) => `${partId(c)}>.part-eyebrow{color:${t.platePrimary}}`)}
.part h1{
  font:400 31pt/1.22 var(--font-serif);
  padding-top:3pt;
  color:${ink.fg};
  margin:0 0 12pt;
  max-width:316pt;
  min-height:71pt;
  text-wrap:balance;
}
.part .part-deck{
  font:italic 400 12pt/1.46 var(--font-serif);
  color:${ink.muted};
  max-width:100%;
  padding-right:156pt;
  margin:0 0 18pt;
  padding-bottom:26pt;
  /* The rule stops short of the numeral column so a short deck never runs it under the Part locator. */
  background:url('../diagrams/sep-part-1.svg') left bottom / calc(100% - 160pt) auto no-repeat;
}
${perPart((c) => `${partId(c)} .part-deck{background-image:url('../diagrams/sep-part-${c.index}.svg')}`)}
.part a{
  font:400 9.8pt/1.4 var(--font-sans);
  color:${ink.fg};
  border-bottom:.6pt solid ${ink.border};
  padding:9.5pt 0;
  display:block;
  font-variant-numeric:lining-nums tabular-nums;
}
.part a::after{float:right;color:${ink.subtle};font-family:var(--font-mono);font-size:8pt;font-variant-numeric:lining-nums tabular-nums}

/* Summary, Front matter, Contents & Figures */
.front,.toc,.summary{break-before:page;break-after:page}
.summary>h1,.front>h1,.toc>h1,.reference>h1,.figure-index>h1{
  font:400 21pt/1.24 var(--font-serif);
  margin:0 0 11pt;
  padding:4pt 0 13pt;
  border-bottom:0;
  background:url('../diagrams/sep-neutral.svg') left bottom / 100% auto no-repeat;
}
/* The builder always follows the reference heading with a deck, which has its own separator. */
.reference>h1{background:none;padding-bottom:4pt}
.summary .lede{font-size:10.6pt;line-height:1.5;margin:0 0 11pt}
.summary h3,.front h3{
  font:600 6.9pt/1.2 var(--font-sans);
  letter-spacing:.08em;
  text-transform:uppercase;
  color:var(--muted);
  margin:14pt 0 3pt;
  padding-left:20pt;
  background:url('../diagrams/pip-logo.svg') left center / 14pt auto no-repeat;
}
.summary ol,.summary ul{list-style:none;margin:0 0 8pt;padding:0;counter-reset:summary}
.summary li{position:relative;padding:4.8pt 0 4.8pt 24pt;border-bottom:.5pt solid var(--rule);break-inside:avoid}
.summary ol>li{counter-increment:summary}
.summary ol>li::before{
  content:counter(summary,decimal-leading-zero);
  position:absolute;
  left:0;
  top:5.4pt;
  font:400 6.8pt/1.2 var(--font-pixel);
  font-variant-numeric:tabular-nums;
  color:var(--logo-coral);
  background:var(--tint-coral);
  padding:1pt 3pt;
  border-radius:1.6pt;
}
.summary ol>li[data-zone=blue]::before{color:var(--logo-blue);background:var(--tint-blue)}
.summary ol>li[data-zone=yellow]::before{color:var(--logo-yellow);background:var(--tint-yellow)}

.toc a,.figure-index a{
  display:flex;
  align-items:baseline;
  gap:10pt;
  border-bottom:.5pt solid var(--rule);
  padding:4.8pt 0;
  font-size:8.4pt;
}
.toc-num{font:400 6.9pt var(--font-mono);font-variant-numeric:lining-nums tabular-nums;font-variant-ligatures:none;color:var(--faint);min-width:20pt}
.toc a.toc-part{
  font:400 10.6pt var(--font-serif);
  margin-top:10pt;
  align-items:center;
  border-bottom-color:var(--rule-strong);
}
/* Part numeral badges: DepartureMono pixel digits zoned like the Pi symbol (coral cap, blue stem, yellow foot).
   A screen-blended logo gradient over black-on-white text keeps one real text run in the PDF. */
.toc a.toc-part .toc-num{
  flex:none;
  position:relative;
  isolation:isolate;
  font:400 12pt/1 var(--font-pixel);
  min-width:0;
  padding:3pt 5pt 2.6pt;
  border:.6pt solid ${PMW.light.frame};
  border-radius:2.6pt;
  color:${THEME.toc.ink};
  background:${THEME.toc.paper};
}
.toc a.toc-part .toc-num::after{
  content:'';
  position:absolute;
  inset:0;
  border-radius:2pt;
  background:${zoned(LOGO.badge)};
  mix-blend-mode:screen;
}
.page-ref::after{
  content:target-counter(attr(href url),page);
  font:400 7.1pt var(--font-mono);
  font-variant-numeric:lining-nums tabular-nums;
  color:var(--muted);
  margin-left:auto;
}

/* Sections & Figures */
.sec{break-before:page}
${meta.sections === "continuous" ? `/* front matter "sections: continuous": sections follow one another; Parts still start on a new page */\n.sec{break-before:auto;margin-top:26pt}` : ""}
figure.fig{margin:11pt 0;break-inside:avoid}
.fig-header{
  display:flex;
  justify-content:space-between;
  align-items:baseline;
  gap:12pt;
  font:600 6.6pt/1.3 var(--font-sans);
  letter-spacing:.07em;
  text-transform:uppercase;
  background:var(--panel) url('../diagrams/pip-logo.svg') 8pt 50% / 12pt auto no-repeat;
  padding:5.5pt 8pt 5.5pt 25pt;
  border:.6pt solid var(--rule-strong);
  border-bottom:.6pt solid var(--rule);
  border-radius:4pt 4pt 0 0;
  box-shadow:inset 0 1.6pt 0 var(--tier,${PMW.light.frame});
  color:var(--muted);
}
${perPart((c, t) => `section.sec[data-part="${c.index}"]{--tier:${t.primary}}`)}
.fig-label{font-weight:500}
.fig-number{font-weight:600;color:var(--ink);margin-right:3pt;font-variant-numeric:lining-nums tabular-nums}
.fig-tag{font:400 6.1pt/1.3 var(--font-mono);font-variant-ligatures:none;letter-spacing:.04em;color:var(--muted);text-align:right}
.fig>div[data-diagram],.fig>.drawing{
  padding:6.5pt;
  background:var(--card);
  border:.6pt solid var(--rule-strong);
  border-top:0;
  border-radius:0 0 4pt 4pt;
}
.fig svg{display:block;width:100%;height:auto}
figcaption{font-size:7.8pt;line-height:1.45;margin-top:6pt;color:var(--muted)}
figcaption b,figcaption strong{font-weight:600;color:var(--ink)}

/* Tables: tracked uppercase header on warm graphite, hairline rows, tabular figures */
table{
  width:100%;
  border-collapse:collapse;
  margin:9pt 0;
  font-size:7.4pt;
  font-variant-numeric:lining-nums tabular-nums;
}
th{
  font:600 6.4pt/1.3 var(--font-sans);
  letter-spacing:.07em;
  text-transform:uppercase;
  text-align:left;
  color:var(--muted);
  background:var(--panel);
  border-bottom:.7pt solid var(--rule-strong);
  box-shadow:inset 0 .7pt 0 var(--rule-strong);
  padding:4.8pt 6pt;
}
td{padding:4.8pt 6pt;border-bottom:.5pt solid var(--rule);vertical-align:top}
tbody tr:last-child td{border-bottom:.7pt solid var(--rule-strong)}
td code{font-size:.94em;color:var(--ink)}
thead{display:table-header-group}
tr{break-inside:avoid}
ul,ol{padding-left:17pt}
li{margin-bottom:3pt}
ul>li::marker{color:var(--rule-strong)}
ol>li::marker{color:var(--faint);font-family:var(--font-mono);font-variant-numeric:lining-nums tabular-nums}

/* Reference back matter */
.reference{break-before:page}
.reference table{table-layout:fixed;font-size:6.6pt;line-height:1.24}
.reference th:nth-child(1),.reference td:nth-child(1){width:31%}
.reference th:nth-child(2),.reference td:nth-child(2){width:22%}
.reference th:nth-child(3),.reference td:nth-child(3){width:9%;text-align:right}
.reference td:nth-child(3){font-family:var(--font-mono);font-size:.94em;font-variant-numeric:lining-nums tabular-nums}
.reference th:nth-child(4),.reference td:nth-child(4){width:38%;overflow-wrap:anywhere}
.reference td code{overflow-wrap:break-word;word-break:normal;background:transparent;padding:0;box-shadow:none}
.reference td{padding-top:1pt;padding-bottom:1pt}
.reference td a{text-decoration:underline;text-decoration-color:var(--link-rule);text-decoration-thickness:.6pt;text-underline-offset:.18em}
.figure-index{break-before:auto;margin-top:14pt;break-after:auto}
.figure-index>h1{break-after:avoid;margin-bottom:6pt;padding-bottom:9pt}
.figure-entry{break-inside:avoid}
.figure-index .figure-entry a{border-bottom:0;padding:1.5pt 0 0;font-weight:600;font-variant-numeric:lining-nums tabular-nums}
.figure-finding{font-size:7.1pt;line-height:1.28;color:var(--muted);margin:0;padding:0 0 1.5pt;border-bottom:.5pt solid var(--rule)}

/* Standalone screen reading & system-adaptive dark scheme (DESIGN.md §1) */
@media screen{
  body{max-width:920px;margin:auto;padding:28px;font-size:10.5pt}
  body .cover,body .part{height:auto;width:100%;max-width:612pt;aspect-ratio:612/792;margin:20px auto;border-radius:10px;border:1px solid ${ink.border};background-size:100% auto;overflow:visible}
  body .cover{padding:0}
  body .part{padding:11.1% 11.1% 9.2%}
  .sec{margin:48px 0}
  .page-ref::after{content:' · ' attr(data-page)}
  body .diagram-hint{font:400 9pt/1.45 var(--font-sans);color:var(--muted);background:var(--panel);border:1px solid var(--rule);border-radius:6px;padding:8px 12px;margin:12px 0}
  body #book-zoom{font-family:var(--font-sans);background:var(--card);color:var(--ink);border:1px solid var(--rule-strong);border-radius:10px;padding:12px}
  body #book-zoom::backdrop{background:${THEME.darkMode.backdrop}}
  body #book-zoom button{font:600 9pt/1 var(--font-sans);padding:7px 14px;margin-right:6px;border-radius:6px;border:1px solid var(--rule-strong);background:var(--panel);color:var(--ink);cursor:pointer}
  body #book-zoom button:hover{background:var(--rule)}
  body #book-zoom button:focus-visible,.fig svg:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  body #book-zoom .scroll{margin-top:10px;background:var(--card)}
}
@media screen and (max-width:700px){
  body{padding:14px}
  body .cover{aspect-ratio:auto}
  #memo-cover{padding:24px 20px 28px}
  #memo-cover .cover-block-sep{margin-top:calc((100vw - 28px) * .58)}
  .cover h1{font-size:30pt}
  .cover .topic-band{grid-template-columns:1fr}
  /* Narrow screens: keep only the numeral tile of the Part artwork, cropped into a corner, so text never runs over it */
  body .part{aspect-ratio:auto;padding:28px 20px;background-size:0 0}
  body .part::before{content:'';position:absolute;top:18px;right:16px;width:84px;height:97.4px;background-image:inherit;background-repeat:no-repeat;background-size:372.5px auto;background-position:-250.8px -29.2px}
  .part .part-deck{padding-right:0}
  .part h1{max-width:58%}
  .fig>.drawing{overflow-x:auto}
  .fig svg{min-width:720px}
}
@media screen and (prefers-color-scheme:dark){
  :root,body[data-theme=cool],body[data-theme=warm]{
    --paper:${PMW.darkSurface.bg};
    --panel:${PMW.darkSurface.surface};
    --card:${PMW.darkSurface.card};
    --ink:${PMW.darkSurface.fg};
    --muted:${PMW.darkSurface.muted};
    --faint:${PMW.darkSurface.subtle};
    --rule:${PMW.darkSurface.border};
    --rule-strong:${PMW.darkSurface.borderStrong};
    --link-rule:${PMW.darkSurface.linkRule};
    --accent:${THEME.darkMode.accent};
    --code:${PMW.darkSurface.fg};
    --logo-coral:${THEME.darkMode.logoCoral};
    --logo-blue:${THEME.darkMode.logoBlue};
    --logo-yellow:${PMW.dark.yellow};
    --tint-coral:${THEME.darkMode.tintCoral};
    --tint-blue:${THEME.darkMode.tintBlue};
    --tint-yellow:${THEME.darkMode.tintYellow};
  }
${perPart((c, t) => `  section.sec[data-part="${c.index}"] .sec-number{color:${darkText[t.badge] ?? t.darkPrimary}}`)}
  .toc a.toc-part .toc-num{color:${THEME.darkMode.tocNumInk};background:${THEME.darkMode.tocNumPaper};border-color:${PMW.dark.frame}}
  .toc a.toc-part .toc-num::after{background:${zoned(LOGO.dark)};mix-blend-mode:multiply}
${perPart((c, t) => `  section.sec[data-part="${c.index}"]{--tier:${t.darkPrimary}}`)}
}
`;
	await write("book/book.css", `${catalogCss.trim()}\n`);

	const topicChips = chapters
		.map((c) => {
			const pt = partTheme(c.index);
			return `<span class="tier-chip"><i style="background:${pt.platePrimary}"></i>${esc(c.tier)} · ${esc(c.title)}</span>`;
		})
		.join("");

	// The cover pairs memo.md front matter with the publication label. The full-bleed plate is a text-free CSS backdrop.
	await write(
		"book/cover.html",
		`<header id="memo-cover">
  <div class="masthead">
    <span class="brand">${renderBrandTileSvg(34, "plate")}<span>${esc(brand)}</span></span>
    <span class="meta-right"><span class="meta-topical"><span class="mosaic-pips" aria-hidden="true"><i style="background:${PLATE.logo.coral}"></i><i style="background:${PLATE.logo.blue}"></i><i style="background:${PLATE.logo.yellow}"></i><i style="background:${PLATE.hues.cyan}"></i></span>${esc(meta.kind!)}</span><br><span class="book-published">${esc(publicationLabel)}</span></span>
  </div>
  <div class="cover-block-sep" aria-hidden="true"></div>
  <h1>${esc(meta.title!)}</h1>
  <p class="subtitle">${esc(meta.subtitle!)}</p>
  ${meta.description ? `<p class="description">${marked.parseInline(dashes(meta.description))}</p>` : ""}
  <div class="topic-band">${topicChips}</div>
</header>\n`,
	);
	const sources: Source[] = await read("sources.json").json();
	const claims: Claim[] = await read("claims.json").json();
	const manifest = {
		title: meta.title,
		short: meta.short ?? brand,
		subtitle: meta.subtitle,
		edition: publicationLabel,
		publicationLabel,
		author: meta.author ?? `${brand} ${meta.kind ?? "manual"}`,
		kind: meta.kind,
		theme: "cool",
		stylesheet: "book/book.css",
		// Page layout chosen by skills/technical-manual/scripts/autolayout.ts for this preset (see `make`).
		layout: "layout.catalog.json",
		cover: "book/cover.html",
		summary: "book/summary.html",
		front: "book/front.html",
		chapters,
		sources: await Promise.all(
			sources.map(async (s) => ({
				...s,
				sha256: createHash("sha256")
					.update(new Uint8Array(await read(s.path).arrayBuffer()))
					.digest("hex"),
			})),
		),
		claims,
	};
	await write("manual.json", `${JSON.stringify(manifest, null, 1)}\n`);
}
