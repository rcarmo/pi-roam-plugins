#!/usr/bin/env bun
/**
 * Generates the static GitHub Pages catalog site into ./docs.
 *
 * Preserves the Pi Mosaic & Wire visual identity (DESIGN.md) while using a
 * multi-measure responsive column grid:
 *  - Cache-busted stylesheet link (`assets/style.css?v=<hash>`) so browsers never pair new HTML with stale CSS.
 *  - Full-width (`100%`) top navigation bar and footer bands.
 *  - Centered reading column (`--col-prose: 42rem`) with a single flush left axis for mastheads and running prose.
 *  - Symmetric outset columns (`--col-media: 56rem` for code blocks, Pele Mermaid diagrams, screenshots & tables;
 *    `--col-wide: 68rem` for multi-column plugin grids and the icon contact sheet) centered on the same axis.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { marked, type Tokens } from "marked";
import { render as renderPele } from "pele";
import {
	DARK_ICON_THEME,
	DEFAULT_ICON_SLUG,
	ICON_ITEMS,
	LIGHT_ICON_THEME,
	renderMosaicGlyphInner,
	renderMosaicIconInner,
	TIER_COLOR_TOKEN,
} from "./scripts/generate-icons.ts";
import { CATALOG_COLOURS, CATALOG_FONTS, publishCatalogFonts } from "./scripts/lib/catalog-theme.ts";
import { OG_HEIGHT, OG_WIDTH, type SocialCard, writeSocialCards } from "./scripts/lib/social-cards.ts";
import type { Catalog, CatalogEntry, CatalogPerson } from "./scripts/sync-catalog.ts";

const ROOT = resolve(import.meta.dir);
const OUT = join(ROOT, "docs");
const SITE_URL = "https://rcarmo.github.io/pi-roam-plugins";
const REPO_URL = "https://github.com/rcarmo/pi-roam-plugins";
const OG_DIR = join(OUT, "assets", "og");

const catalog = JSON.parse(readFileSync(join(ROOT, "catalog.json"), "utf8")) as Catalog;
const shippedSlugs = new Set(catalog.plugins.map((p) => p.slug));
const iconBySlug = new Map(ICON_ITEMS.map((i) => [i.slug, i]));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "plugins"), { recursive: true });
mkdirSync(join(OUT, "design"), { recursive: true });
mkdirSync(join(OUT, "components"), { recursive: true });
mkdirSync(OG_DIR, { recursive: true });
writeFileSync(join(OUT, ".nojekyll"), "");
writeFileSync(join(OUT, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);

cpSync(join(ROOT, "assets", "icons"), join(OUT, "assets", "icons"), { recursive: true });
if (existsSync(join(ROOT, "assets", "screenshots"))) {
	cpSync(join(ROOT, "assets", "screenshots"), join(OUT, "assets", "screenshots"), { recursive: true });
}

function esc(text: string): string {
	return String(text ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/** Inlines an adaptive SVG using `--pmw-*` CSS variables set on `:root` (frameless at `<= 24px`). */
function inlineIcon(slug: string, size: number, cls = "icon-svg"): string {
	const targetSlug = ICON_ITEMS.some((i) => i.slug === slug) ? slug : DEFAULT_ICON_SLUG;
	const compact = size <= 24;
	const vb = compact ? "8 8 48 48" : "0 0 64 64";
	const inner = compact
		? renderMosaicGlyphInner(targetSlug, "adaptive")
		: renderMosaicIconInner(targetSlug, "adaptive");
	return `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${size}" height="${size}" fill="none" aria-hidden="true">\n${inner}\n</svg>`;
}

/** Rewrites site-absolute asset URLs to relative paths and wraps Markdown tables in `.table-wrap`. */
function postProcessMarkdownHtml(html: string, rootRel: string): string {
	return html
		.replaceAll(`${SITE_URL}/assets/`, `${rootRel}assets/`)
		.replace(/<table>([\s\S]*?)<\/table>/g, '<div class="table-wrap"><table>$1</table></div>');
}

const diagramFontSize = 14;
let diagramCounter = 0;

marked.use({
	renderer: {
		image(token) {
			// READMEs stay CommonMark. A paired 2× capture can follow the reader's scheme on the site.
			const prefix = `${SITE_URL}/assets/screenshots/`;
			if (!token.href.startsWith(prefix)) return false;
			const file = token.href.slice(prefix.length);
			if (!/^[a-z0-9-]+\.png$/.test(file)) return false;
			const dark = file.replace(/\.png$/, "-dark.png");
			if (!existsSync(join(OUT, "assets/screenshots", dark))) return false;
			const png = readFileSync(join(OUT, "assets/screenshots", file));
			const width = Math.round(png.readUInt32BE(16) / 2);
			const height = Math.round(png.readUInt32BE(20) / 2);
			const image = marked.Renderer.prototype.image.call(this, token);
			return `<picture><source media="(prefers-color-scheme: dark)" srcset="${prefix}${dark}">${image.replace("<img ", `<img width="${width}" height="${height}" `)}</picture>`;
		},
		code({ text, lang }) {
			if (lang?.trim().toLowerCase() !== "mermaid") return false;
			diagramCounter += 1;
			const { svg, width } = renderPele(text, {
				fontSize: diagramFontSize,
				idPrefix: `pele-${diagramCounter}-`,
				config: {
					flowchart: { curve: "step", nodeSpacing: 30, rankSpacing: 36, wrappingWidth: 220 },
					state: { curve: "step" },
					class: { curve: "step" },
					er: { curve: "step" },
				},
			});
			// Keep labels at least 12px tall when the viewport is narrower than the diagram.
			const minWidth = Math.ceil((width * 12) / diagramFontSize);
			return `<figure class="diagram-wrap pele-diagram" style="--diagram-min: ${minWidth}px">${svg}</figure>\n`;
		},
	},
});

/** Extracts the opening `<p>...</p>` paragraph from rendered README HTML so the plugin description appears once. */
function splitLeadParagraph(html: string): { lead: string; rest: string } {
	const match = html.match(/^\s*(<p>[\s\S]*?<\/p>)\s*([\s\S]*)$/);
	if (!match) return { lead: "", rest: html };
	return { lead: match[1].replace(/^<p>/, '<p class="hero-lead">'), rest: match[2] };
}

const OCTOCAT_SVG = `<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;

function personLink(p: CatalogPerson, dim = false): string {
	return `<a href="${esc(p.url)}" target="_blank" rel="noopener" class="person-link${dim ? " dim" : ""}">${OCTOCAT_SVG}@${esc(p.login)}</a>`;
}

function personChip(p: CatalogPerson, dim = false): string {
	return `<span class="person-chip${dim ? " dim" : ""}">${OCTOCAT_SVG}@${esc(p.login)}</span>`;
}

function ownerChipsRow(entry: CatalogEntry): string {
	if (!entry.owner) return "";
	const parts = [personChip(entry.owner)];
	for (const c of entry.contributors ?? []) parts.push(personChip(c, true));
	return `<div class="owner-row">${parts.join("")}</div>`;
}

// Keep short, reader-facing card copy here when the manifest description is too technical at feed size.
const SOCIAL_DESCRIPTIONS = new Map([
	["powertoys", "Customise Pi Roam with Quick Actions, pane controls, host meters and a session timing waterfall."],
	["proxmox", "Inspect Proxmox VE clusters and manage QEMU VMs, LXC containers, snapshots and backups."],
]);

const socialCards = new Map<string, SocialCard>();
function social(slug: string, card: SocialCard) {
	socialCards.set(slug, card);
	return {
		url: `${SITE_URL}/assets/og/${slug}.png`,
		alt: `${card.title} — ${card.description}`,
	};
}

const CSS = `${publishCatalogFonts(join(OUT, "assets"))}

:root {
  color-scheme: light dark;

  --font-serif: ${CATALOG_FONTS.serif};
  --font-sans: ${CATALOG_FONTS.sans};
  --font-mono: ${CATALOG_FONTS.mono};

  /* Symmetric centered tracks: central reading prose, outset media/code/tables, and wide tile grids */
  --gutter: clamp(1.25rem, 4.5vw, 3rem);
  --col-prose: 42rem;
  --col-media: 56rem;
  --col-wide: 68rem;

  /* Light baseline (warm paper + crisp graphite ink) */
  --bg: #fcfcfa;
  --surface: ${CATALOG_COLOURS.light.surface};
  --card: ${CATALOG_COLOURS.light.card};
  --border: ${CATALOG_COLOURS.light.border};
  --border-strong: #c5c5bd;
  --fg: ${CATALOG_COLOURS.light.fg};
  --muted: ${CATALOG_COLOURS.light.muted};
  --subtle: #767670;
  --link-rule: #b8c7d4;
  --link-hover: #2c6785;
  --pele-node-bg: #f6f6f2;
  --pele-cluster-bg: #eaeae3;

  --pmw-bg: ${LIGHT_ICON_THEME.tileBg};
  --pmw-frame: ${LIGHT_ICON_THEME.tileStroke};
  --pmw-wire: ${LIGHT_ICON_THEME.wireStroke};
  --pmw-coral: ${LIGHT_ICON_THEME.cells.coral};
  --pmw-blue: ${LIGHT_ICON_THEME.cells.blue};
  --pmw-yellow: ${LIGHT_ICON_THEME.cells.yellow};
  --pmw-cyan: ${LIGHT_ICON_THEME.cells.cyan};
  --pmw-green: ${LIGHT_ICON_THEME.cells.green};
  --pmw-violet: ${LIGHT_ICON_THEME.cells.violet};
  --pmw-claw: ${LIGHT_ICON_THEME.cells.claw};
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161615;
    --surface: ${CATALOG_COLOURS.dark.surface};
    --card: ${CATALOG_COLOURS.dark.card};
    --border: ${CATALOG_COLOURS.dark.border};
    --border-strong: #484844;
    --fg: ${CATALOG_COLOURS.dark.fg};
    --muted: ${CATALOG_COLOURS.dark.muted};
    --subtle: #7e7e78;
    --link-rule: #3c5263;
    --link-hover: #83ccd2;
    --pele-node-bg: #292927;
    --pele-cluster-bg: #131312;

    --pmw-bg: ${DARK_ICON_THEME.tileBg};
    --pmw-frame: ${DARK_ICON_THEME.tileStroke};
    --pmw-wire: ${DARK_ICON_THEME.wireStroke};
    --pmw-coral: ${DARK_ICON_THEME.cells.coral};
    --pmw-blue: ${DARK_ICON_THEME.cells.blue};
    --pmw-yellow: ${DARK_ICON_THEME.cells.yellow};
    --pmw-cyan: ${DARK_ICON_THEME.cells.cyan};
    --pmw-green: ${DARK_ICON_THEME.cells.green};
    --pmw-violet: ${DARK_ICON_THEME.cells.violet};
    --pmw-claw: ${DARK_ICON_THEME.cells.claw};
  }
}

*, *::before, *::after { box-sizing: border-box; }

html {
  font-size: 16px;
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  font-family: var(--font-sans);
  font-size: 1.125rem;
  line-height: 1.54;
  background: var(--bg);
  color: var(--fg);
  font-kerning: normal;
  font-variant-ligatures: common-ligatures contextual;
  font-variant-numeric: lining-nums proportional-nums;
  overflow-wrap: anywhere;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

a {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: var(--link-rule);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.18em;
  transition: color 0.14s ease, text-decoration-color 0.14s ease;
}
a:hover {
  color: var(--link-hover);
  text-decoration-color: currentColor;
}

pre, code {
  font-family: var(--font-mono);
  font-variant-numeric: lining-nums tabular-nums;
}
code {
  font-size: 0.83em;
  background: var(--surface);
  padding: 0.1rem 0.34rem;
  border-radius: 4px;
}
pre code {
  background: transparent;
  padding: 0;
  font-size: 0.83rem;
}
pre {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 0.9rem 1.1rem;
  overflow-x: auto;
  line-height: 1.48;
  margin: 1.25rem auto;
}

/* Full-bleed header & footer bars */
.topbar {
  width: 100%;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.topbar-inner {
  width: min(var(--col-wide), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
  padding-block: 0.85rem;
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  align-items: center;
  justify-content: space-between;
}
.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  font-family: var(--font-serif);
  font-size: 1.12rem;
  font-weight: 400;
  text-decoration: none;
}
.brand-link:hover { color: var(--fg); }
.nav-links {
  display: flex;
  flex-wrap: wrap;
  gap: 1.35rem;
  font-family: var(--font-sans);
  font-size: 0.76rem;
  font-weight: 600;
  letter-spacing: 0.065em;
  text-transform: uppercase;
}
.nav-links-aux {
  display: flex;
  gap: inherit;
}
.nav-links a {
  color: var(--muted);
  text-decoration: none;
}
.nav-links a:hover, .nav-links a.active {
  color: var(--fg);
}

main {
  flex: 1;
  width: 100%;
  padding-block: 2.25rem 4.25rem;
}

/* Centered responsive column tracks */
.col-prose {
  width: min(var(--col-prose), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
}
.col-media {
  width: min(var(--col-media), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
}
.col-wide {
  width: min(var(--col-wide), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
}

.topical {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  font-family: var(--font-sans);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--subtle);
  margin-bottom: 0.6rem;
}
.topical a {
  color: var(--muted);
  text-decoration: none;
}
.topical a:hover { color: var(--fg); }
.mosaic-pips {
  display: inline-flex;
  gap: 2px;
}
.mosaic-pips span {
  width: 7px;
  height: 7px;
  border-radius: 1.2px;
  display: inline-block;
}

/* Flush-left hero inside --col-prose so titles, lead copy, and prose share one clean left edge */
.hero-title-row {
  display: flex;
  align-items: center;
  gap: 0.85rem;
}
.hero h1 {
  margin: 0;
  font-family: var(--font-serif);
  font-size: clamp(1.85rem, 3vw, 2.35rem);
  font-weight: 400;
  line-height: 1.15;
}
.hero-badges {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  margin-left: 0.15rem;
}
.hero-lead {
  margin: 0.85rem 0 0;
  color: var(--muted);
  font-size: 1.08rem;
  line-height: 1.5;
}
.hero-meta {
  margin-top: 0.75rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}

/* Outset install command box (--col-media, matching code blocks & screenshots) */
.cmd-box {
  margin-block: 1.35rem 1.85rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.85rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 0.7rem 0.95rem;
}
.cmd-box pre {
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0; /* Rounded scroll corners clip the first glyph without padding. */
  background: transparent;
  font-size: 0.81rem;
  line-height: 1.5;
  white-space: pre;
  overflow-x: auto;
  min-width: 0;
  flex: 1;
}
.copy-btn {
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.065em;
  text-transform: uppercase;
  padding: 0.32rem 0.68rem;
  border-radius: 6px;
  cursor: pointer;
  flex-shrink: 0;
}
.copy-btn:hover { border-color: var(--border-strong); }

.stat-pill {
  font-family: var(--font-sans);
  font-size: 0.71rem;
  font-weight: 550;
  letter-spacing: 0.03em;
  color: var(--subtle);
  font-variant-numeric: lining-nums tabular-nums;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.14rem 0.62rem;
}

/* Outset search & filter controls (--col-wide) */
.toolbar {
  margin-block: 1.85rem 1.4rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  align-items: center;
  justify-content: space-between;
}
.search {
  flex: 1;
  min-width: min(240px, 100%);
  padding: 0.6rem 0.88rem;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 0.88rem;
}
.search:focus {
  outline: 1.5px solid var(--border-strong);
  outline-offset: 1px;
}
.filter-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
}
.filter-pill {
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--muted);
  font-family: var(--font-sans);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.065em;
  text-transform: uppercase;
  font-variant-numeric: lining-nums tabular-nums;
  padding: 0.38rem 0.64rem;
  border-radius: 7px;
  cursor: pointer;
}
.filter-pill.active, .filter-pill:hover {
  color: var(--fg);
  border-color: var(--border-strong);
  background: var(--surface);
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  margin-block: 2.25rem 1rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--border);
}
.section-head h2 {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 1.5rem;
  font-weight: 400;
  line-height: 1.2;
}
.section-head .section-note {
  font-family: var(--font-sans);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.065em;
  text-transform: uppercase;
  color: var(--subtle);
}

/* Outset catalog tile grid (--col-wide) */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr));
  gap: 1rem;
}
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1.15rem 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.62rem;
  min-width: 0;
  transition: border-color 0.14s ease;
}
.card:hover {
  border-color: var(--border-strong);
}
.card.roadmap-card {
  border-style: dashed;
}
.card-top {
  display: flex;
  gap: 0.8rem;
  align-items: flex-start;
  min-width: 0;
}
.icon-svg {
  flex-shrink: 0;
  display: block;
}
.card-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.42rem;
}
.card-title {
  font-family: var(--font-serif);
  font-size: 1.16rem;
  font-weight: 400;
  line-height: 1.22;
  text-decoration: none;
}
.card-title:hover {
  text-decoration: underline;
}
.version-pill, .tier-badge, .facet-pill, .tag {
  font-family: var(--font-sans);
  font-size: 0.67rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  font-variant-numeric: lining-nums tabular-nums;
  padding: 0.11rem 0.42rem;
  border-radius: 4px;
}
.tier-badge {
  text-transform: uppercase;
}
.version-pill {
  font-family: var(--font-mono);
  letter-spacing: 0;
  background: color-mix(in srgb, var(--pmw-green) 15%, transparent);
  color: var(--pmw-green);
}
.facet-pill {
  font-family: var(--font-mono);
  letter-spacing: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--muted);
  text-decoration: none;
}
.tag {
  letter-spacing: 0.02em;
  background: color-mix(in srgb, var(--pmw-blue) 13%, transparent);
  color: var(--pmw-blue);
}
.card-sub {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--subtle);
  margin-top: 0.12rem;
  overflow-wrap: anywhere;
}
.card-desc {
  font-family: var(--font-sans);
  font-size: 0.96rem;
  line-height: 1.44;
  color: var(--muted);
  margin: 0;
}
.meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
  align-items: center;
  margin-top: auto;
}

.owner-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.38rem;
  margin-top: 0.32rem;
}
.person-link, .person-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.28rem;
  font-family: var(--font-sans);
  font-size: 0.71rem;
  font-weight: 550;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.12rem 0.52rem;
  text-decoration: none;
}
.person-link:hover {
  color: var(--fg);
  border-color: var(--border-strong);
  text-decoration: none;
}
.person-link.dim, .person-chip.dim {
  opacity: 0.75;
}

/* Editorial prose stream: central --col-prose column, symmetric --col-media breakouts */
.prose {
  width: 100%;
}
.prose > * {
  width: min(var(--col-prose), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
}
.prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6 {
  font-family: var(--font-serif);
  font-weight: 400;
  line-height: 1.2;
  margin-top: 1.9em;
  margin-bottom: 0.45em;
}
.prose h1 { font-size: 2rem; margin-top: 0.2em; }
.prose h2 { font-size: 1.45rem; border-bottom: 1px solid var(--border); padding-bottom: 0.28rem; }
.prose h3 { font-size: 1.18rem; font-style: italic; }
.prose p, .prose ul, .prose ol {
  line-height: 1.54;
  margin-block: 0.85rem;
}
.prose ul, .prose ol {
  padding-inline-start: 1.3em;
}
.prose li + li {
  margin-top: 0.35rem;
}
.prose hr {
  border: 0;
  border-top: 1px solid var(--border);
  margin-block: 2rem;
}

/* Symmetric outset code blocks, Pele diagrams, figures, screenshots & tables (--col-media) */
.prose > pre,
.prose > figure,
.prose > .diagram-wrap,
.prose > .table-wrap,
.prose > p:has(> picture:only-child),
.prose > p:has(> a:only-child > picture:only-child),
.prose > p:has(> img:only-child),
.prose > p:has(> a:only-child > img:only-child) {
  width: min(var(--col-media), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
  margin-block: 1.5rem;
}
.diagram-wrap {
  --pele-bg: var(--card);
  --pele-fg: var(--fg);
  --pele-fg-on-light: #171716;
  --pele-fg-on-dark: #f2f2ee;
  --pele-muted: var(--muted);
  --pele-line: var(--muted);
  --pele-surface: var(--pele-node-bg);
  --pele-surface-alt: var(--pele-cluster-bg);
  --pele-border: var(--border-strong);
  --pele-accent: var(--pmw-blue);
  --pele-critical: var(--pmw-coral);
  --pele-error: var(--pmw-coral);
  --pele-series-1: var(--pmw-blue);
  --pele-series-2: var(--pmw-cyan);
  --pele-series-3: var(--pmw-green);
  --pele-series-4: var(--pmw-coral);
  --pele-series-5: var(--pmw-yellow);
  --pele-series-6: var(--pmw-violet);
  --pele-series-7: var(--pmw-claw);
  --pele-series-8: var(--pmw-blue);
  --pele-font: var(--font-sans);
  --pele-font-mono: var(--font-mono);
  --pele-radius: 8px;
  --pele-title-weight: 600;
  --pele-heading-weight: 600;
  --pele-bold-weight: 600;

  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1.15rem 1.25rem;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.diagram-wrap > svg.pele {
  display: block;
  width: 100%;
  min-width: var(--diagram-min);
  height: auto;
}
.prose img {
  display: block;
  max-width: 100%;
  height: auto;
  margin-inline: auto;
  border-radius: 12px;
  border: 1px solid var(--border);
}

/* Contact sheet specimen breaks out to --col-wide */
.prose > .sheet-preview,
.sheet-preview {
  display: block;
  width: min(var(--col-wide), calc(100% - 2 * var(--gutter)));
  max-width: none;
  height: auto;
  margin: 1.65rem auto 2.2rem;
  border-radius: 14px;
  border: 1px solid var(--border);
}

.table-wrap {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.prose table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-sans);
  font-size: 0.84rem;
  line-height: 1.42;
  font-variant-numeric: lining-nums tabular-nums;
}
.prose th, .prose td {
  border-bottom: 1px solid var(--border);
  padding: 0.5rem 0.65rem;
  text-align: left;
  vertical-align: top;
}
.prose th {
  font-size: 0.7rem;
  font-weight: 650;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--subtle);
  background: var(--surface);
}

/* Full-bleed footer matching .topbar */
.site-footer {
  width: 100%;
  border-top: 1px solid var(--border);
  background: var(--surface);
  margin-top: auto;
}
.site-footer-inner {
  width: min(var(--col-wide), calc(100% - 2 * var(--gutter)));
  margin-inline: auto;
  padding-block: 1.4rem 2rem;
  font-family: var(--font-sans);
  color: var(--subtle);
  font-size: 0.78rem;
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  justify-content: space-between;
}

@media (max-width: 640px) {
  body { font-size: 1.0625rem; }
  .nav-links { gap: 0.75rem; font-size: 0.7rem; }
  .hero-title-row { flex-wrap: wrap; }
  .prose > .diagram-wrap {
    width: 100%;
    border-inline: 0;
    border-radius: 0;
    padding: 0.5rem;
  }
  .cmd-box { flex-direction: column; align-items: stretch; }
  .copy-btn { align-self: flex-end; }
}
`;

const cssHash = createHash("sha256").update(CSS).digest("hex").slice(0, 10);
writeFileSync(join(OUT, "assets", "style.css"), CSS);
writeFileSync(join(OUT, "assets", `style.${cssHash}.css`), CSS);

const indexImage = social("index", {
	title: "Pi Roam plugins",
	description: "Browse the catalogue, install plugins and see what’s on the roadmap.",
	kicker: "PLUGIN CATALOG",
	identifier: "rcarmo/pi-roam-plugins",
	icon: "brand",
});
const designImage = social("design", {
	title: "Pi Mosaic & Wire",
	description: "Light and dark palettes, editorial typography and the 64×64 plugin icon system.",
	kicker: "DESIGN SYSTEM",
	identifier: "rcarmo/pi-roam-plugins",
	icon: "brand",
});

const componentTitle = "Shared UX components";
const componentDescription = "Find reusable controls, renderers and helpers from the Pi Roam plugin catalogue.";
const componentImage = social("components", {
	title: componentTitle,
	description: componentDescription,
	kicker: "PLUGIN DEVELOPMENT",
	identifier: "rcarmo/pi-roam-plugins/shared",
	icon: "brand",
});

function renderShell(opts: {
	title: string;
	description: string;
	path: string;
	ogImage: ReturnType<typeof social>;
	rootRel: string;
	activeNav: "catalog" | "design" | "components";
	body: string;
}): string {
	const r = opts.rootRel;
	const canonical = `${SITE_URL}/${opts.path}`;
	return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${esc(opts.title)}</title>
  <meta name="description" content="${esc(opts.description)}"/>
  <link rel="canonical" href="${esc(canonical)}"/>
  <meta property="og:type" content="website"/>
  <meta property="og:site_name" content="pi-roam-plugins"/>
  <meta property="og:url" content="${esc(canonical)}"/>
  <meta property="og:title" content="${esc(opts.title)}"/>
  <meta property="og:description" content="${esc(opts.description)}"/>
  <meta property="og:image" content="${esc(opts.ogImage.url)}"/>
  <meta property="og:image:type" content="image/png"/>
  <meta property="og:image:width" content="${OG_WIDTH}"/>
  <meta property="og:image:height" content="${OG_HEIGHT}"/>
  <meta property="og:image:alt" content="${esc(opts.ogImage.alt)}"/>
  <meta name="twitter:card" content="summary_large_image"/>
  <meta name="twitter:title" content="${esc(opts.title)}"/>
  <meta name="twitter:description" content="${esc(opts.description)}"/>
  <meta name="twitter:image" content="${esc(opts.ogImage.url)}"/>
  <meta name="twitter:image:alt" content="${esc(opts.ogImage.alt)}"/>
  <link rel="icon" type="image/svg+xml" href="${r}assets/icons/brand.svg"/>
  <link rel="stylesheet" href="${r}assets/style.css?v=${cssHash}"/>
  <script type="text/javascript">
    (function(c,l,a,r,i,t,y){
        c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
        t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
        y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
    })(window, document, "clarity", "script", "zyux09kn2e");
  </script>
</head>
<body>
  <header class="topbar">
    <nav class="topbar-inner" aria-label="Site navigation">
      <a class="brand-link" href="${r}">
        ${inlineIcon("brand", 30)}
        <span>pi-roam-plugins</span>
      </a>
      <div class="nav-links">
        <a href="${r}" class="${opts.activeNav === "catalog" ? "active" : ""}">Catalog</a>
        <a href="${r}#roadmap">Roadmap</a>
        <a href="${r}design/" class="${opts.activeNav === "design" ? "active" : ""}">Design</a>
        <a href="${r}components/"${opts.activeNav === "components" ? ' class="active" aria-current="page"' : ""}>Components</a>
        <div class="nav-links-aux">
          <a href="${r}catalog.json">JSON</a>
          <a href="${REPO_URL}">GitHub</a>
        </div>
      </div>
    </nav>
  </header>
  <main>
${opts.body}
  </main>
  <footer class="site-footer">
    <div class="site-footer-inner">
      <span>Community &amp; operator plugins for Pi Roam · <a href="${r}design/">Design</a></span>
      <span><a href="${REPO_URL}">rcarmo/pi-roam-plugins</a> · MIT License</span>
    </div>
  </footer>
  <script>
    for (const img of document.querySelectorAll('a > picture > img')) {
      const link = img.closest('a');
      if (link.href !== img.src) continue;
      const sync = () => { if (img.currentSrc) link.href = img.currentSrc; };
      img.addEventListener('load', sync);
      sync();
    }
    for (const btn of document.querySelectorAll('[data-copy]')) {
      btn.addEventListener('click', async () => {
        const text = btn.getAttribute('data-copy') || '';
        try {
          await navigator.clipboard.writeText(text);
          const prev = btn.textContent;
          btn.textContent = 'Copied';
          setTimeout(() => { btn.textContent = prev; }, 1400);
        } catch {}
      });
    }
  </script>
</body>
</html>
`;
}

function renderPluginPage(entry: CatalogEntry): string {
	const pluginSrcDir = join(ROOT, entry.path);
	const outPluginDir = join(OUT, "plugins", entry.slug);
	mkdirSync(outPluginDir, { recursive: true });

	const srcIconPath = join(pluginSrcDir, "icon.svg");
	if (existsSync(srcIconPath)) {
		cpSync(srcIconPath, join(outPluginDir, "icon.svg"));
	}

	const installCmdLines = `pi-roam plugin install ${entry.install.source} --yes\n${entry.install.enable}`;
	const rawReadme = readFileSync(join(pluginSrcDir, "README.md"), "utf8")
		.replace(/^# .+\r?\n+/, "")
		.replace(/^<picture>[\s\S]*?<\/picture>\r?\n+/, "")
		.replace(/^<p><img[^>]+icon\.svg[^>]*><\/p>\r?\n+/, "")
		.replace(/\r?\n## Installation\r?\n+```(?:sh|bash)?\r?\n([^`]+)```\s*$/, (section, commands: string) =>
			commands.trim().replaceAll("\r\n", "\n") === installCmdLines ? "\n" : section,
		);
	const changelogMd = readFileSync(join(pluginSrcDir, "CHANGELOG.md"), "utf8").replace(/^# Changelog\r?\n+/, "");
	const htmlBody = postProcessMarkdownHtml(marked.parse(rawReadme) as string, "../../");
	const { lead, rest } = splitLeadParagraph(htmlBody);
	const changelogHtml = postProcessMarkdownHtml(marked.parse(changelogMd) as string, "../../");

	const installCmdCopy = `pi-roam plugin install ${entry.install.source} --yes && ${entry.install.enable}`;
	const metaItem = iconBySlug.get(entry.slug);
	const tierToken = metaItem ? TIER_COLOR_TOKEN[metaItem.tier] : "blue";
	const tierVar = `var(--pmw-${tierToken})`;
	const tierLabel = metaItem?.tierLabel ?? "PLUGIN";
	const image = social(entry.slug, {
		title: entry.title,
		description: SOCIAL_DESCRIPTIONS.get(entry.slug) ?? entry.description,
		kicker: metaItem ? `${metaItem.tierLabel} · PI ROAM PLUGIN` : "PI ROAM PLUGIN",
		identifier: `${entry.pluginName} · v${entry.version}`,
		icon: entry.slug,
		tier: metaItem?.tier,
	});

	const ownerLinks: string[] = [];
	if (entry.owner) ownerLinks.push(personLink(entry.owner));
	for (const c of entry.contributors ?? []) ownerLinks.push(personLink(c, true));

	const body = `    <section class="hero col-prose">
      <div class="topical">
        <a href="../../">← All plugins</a>
        <span>·</span>
        <span>${esc(entry.pluginName)}</span>
      </div>
      <div class="hero-title-row">
        ${inlineIcon(entry.slug, 48)}
        <h1>${esc(entry.title)}</h1>
        <span class="hero-badges">
          <span class="version-pill">v${esc(entry.version)}</span>
          <span class="tier-badge" style="background:color-mix(in srgb, ${tierVar} 14%, transparent);color:${tierVar}">${esc(tierLabel)}</span>
        </span>
      </div>
      ${lead || `<p class="hero-lead">${esc(entry.description)}</p>`}
      <div class="hero-meta">
        ${ownerLinks.join("")}
        <span class="stat-pill">Pi Roam ${esc(entry.compatibleVersions)}</span>
        <span class="stat-pill">Facets: ${esc(entry.facets.join(", "))}</span>
        <span class="stat-pill">Default: ${esc(entry.default)}</span>
      </div>
    </section>

    <div class="cmd-box col-media">
      <pre><code>${esc(installCmdLines)}</code></pre>
      <button class="copy-btn" type="button" data-copy="${esc(installCmdCopy)}">Copy</button>
    </div>

    <article class="prose">${rest}</article>
    <section class="prose">
      <h2>Changelog</h2>
      ${changelogHtml}
    </section>`;

	return renderShell({
		title: `${entry.title} — pi-roam-plugins`,
		description: entry.description,
		path: `plugins/${entry.slug}/`,
		ogImage: image,
		rootRel: "../../",
		activeNav: "catalog",
		body,
	});
}

for (const plugin of catalog.plugins) {
	writeFileSync(join(OUT, "plugins", plugin.slug, "index.html"), renderPluginPage(plugin));
}

// Render Design System page (`docs/design/index.html`)
const designMd = readFileSync(join(ROOT, "DESIGN.md"), "utf8");
const rawDesignHtml = postProcessMarkdownHtml(marked.parse(designMd) as string, "../");
const sheetImgHtml = `<img class="sheet-preview" src="../assets/icons/contact-sheet.svg" alt="Pi Mosaic &amp; Wire icon sheet"/>`;
const designHtml = rawDesignHtml.replace(/(<\/p>)/, `$1\n${sheetImgHtml}`);
writeFileSync(
	join(OUT, "design", "index.html"),
	renderShell({
		title: "Pi Mosaic & Wire — Design System",
		description: "Dual-scheme design rules, typography, and 64×64 SVG icon specification for pi-roam-plugins.",
		path: "design/",
		ogImage: designImage,
		rootRel: "../",
		activeNav: "design",
		body: `    <div class="col-prose"><div class="topical"><a href="../">← All plugins</a><span>·</span><span>Visual Specification</span></div></div>
    <article class="prose">${designHtml}</article>`,
	}),
);

// Build the component index from the adoption guides in shared/.
const sharedRoot = join(ROOT, "shared");
const sharedSource = `${REPO_URL}/blob/main/shared`;
const componentList = readdirSync(sharedRoot, { withFileTypes: true })
	.filter((entry) => entry.isDirectory() && existsSync(join(sharedRoot, entry.name, "README.md")))
	.map(({ name }) => {
		const tokens = marked.lexer(readFileSync(join(sharedRoot, name, "README.md"), "utf8"));
		const headingIndex = tokens.findIndex((token) => token.type === "heading" && token.depth === 1);
		if (headingIndex < 0) throw new Error(`shared/${name}/README.md needs an H1 title`);
		const heading = tokens[headingIndex] as Tokens.Heading;
		const intro = tokens.slice(headingIndex + 1).find((token) => token.type !== "space");
		const guide = `${sharedSource}/${encodeURIComponent(name)}/README.md`;
		let summary = "";
		if (intro?.type === "paragraph") {
			marked.walkTokens([intro], (token) => {
				if (token.type === "link") token.href = new URL(token.href, guide).href;
			});
			summary = marked.parser([intro]);
		}
		return { title: heading.text, guide, summary };
	})
	.sort((a, b) => a.title.localeCompare(b.title, "en"))
	.map(({ title, guide, summary }) => `<h2><a href="${esc(guide)}">${esc(title)}</a></h2>\n${summary}`)
	.join("\n");

writeFileSync(
	join(OUT, "components", "index.html"),
	renderShell({
		title: `${componentTitle} — Pi Roam plugins`,
		description: componentDescription,
		path: "components/",
		ogImage: componentImage,
		rootRel: "../",
		activeNav: "components",
		body: `    <section class="hero col-prose">
      <h1>${componentTitle}</h1>
      <p class="hero-lead">Import these components from <code>shared/</code> without enabling another plugin. Each component links to its adoption guide on GitHub.</p>
      <p>Start with a <a href="${sharedSource}/README.md#host-controls">Pi Roam or Elanor control</a> when it already handles the interaction.</p>
    </section>
    <article class="prose" aria-label="Shared component index">
${componentList}
    </article>`,
	}),
);

// Build Catalog Index (`docs/index.html`)
const plannedItems = ICON_ITEMS.filter((i) => i.slug !== "brand" && !shippedSlugs.has(i.slug));

const shippedCardsHtml = [...catalog.plugins]
	.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, "en") || a.slug.localeCompare(b.slug))
	.map((p) => {
		const meta = iconBySlug.get(p.slug);
		const tierLabel = meta?.tierLabel ?? "SEED";
		const tierToken = meta ? TIER_COLOR_TOKEN[meta.tier] : "cyan";
		const tierVar = `var(--pmw-${tierToken})`;
		const ownerLogin = p.owner?.login ?? "";
		const searchBlob =
			`${p.slug} ${p.title} ${p.pluginName} ${p.description} ${tierLabel} ${ownerLogin} ${p.tags.join(" ")}`.toLowerCase();
		return `      <article class="card" data-status="shipped" data-tier="${esc(tierLabel)}" data-search="${esc(searchBlob)}">
        <div class="card-top">
          <a href="plugins/${esc(p.slug)}/" aria-label="${esc(p.title)}">${inlineIcon(p.slug, 48)}</a>
          <div style="min-width:0">
            <div class="card-title-row">
              <a class="card-title" href="plugins/${esc(p.slug)}/">${esc(p.title)}</a>
              <span class="version-pill">v${esc(p.version)}</span>
              <span class="tier-badge" style="background:color-mix(in srgb, ${tierVar} 14%, transparent);color:${tierVar}">${esc(tierLabel)}</span>
            </div>
            <div class="card-sub">${esc(p.pluginName)}</div>
            ${ownerChipsRow(p)}
          </div>
        </div>
        <p class="card-desc">${esc(p.description)}</p>
        <div class="meta-row">
          ${p.facets.map((f) => `<span class="facet-pill">${esc(f)}</span>`).join("")}
          ${p.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
        </div>
      </article>`;
	})
	.join("\n");

const roadmapCardsHtml = plannedItems
	.map((item) => {
		const tierToken = TIER_COLOR_TOKEN[item.tier];
		const tierVar = `var(--pmw-${tierToken})`;
		const issueHref = item.issueNumber !== null ? `${REPO_URL}/issues/${item.issueNumber}` : REPO_URL;
		const searchBlob =
			`${item.slug} ${item.title} ${item.pluginName ?? ""} ${item.subtitle} ${item.summary} ${item.tierLabel}`.toLowerCase();
		return `      <article class="card roadmap-card" data-status="roadmap" data-tier="${esc(item.tierLabel)}" data-search="${esc(searchBlob)}">
        <div class="card-top">
          ${inlineIcon(item.slug, 46)}
          <div style="min-width:0">
            <div class="card-title-row">
              <a class="card-title" href="${esc(issueHref)}">${esc(item.title)}</a>
              <span class="tier-badge" style="background:color-mix(in srgb, ${tierVar} 14%, transparent);color:${tierVar}">${esc(item.tierLabel)}</span>
              ${item.issueNumber !== null ? `<a class="facet-pill" href="${esc(issueHref)}">#${item.issueNumber}</a>` : ""}
            </div>
            <div class="card-sub">${esc(item.pluginName ?? `rcarmo.${item.slug}`)} · ${esc(item.subtitle)}</div>
          </div>
        </div>
        <p class="card-desc">${esc(item.summary)}</p>
      </article>`;
	})
	.join("\n");

const installRootCmd = `pi-roam plugin install ${catalog.source} --yes`;

const indexBody = `    <section class="hero col-prose">
      <div class="topical">
        <span class="mosaic-pips" aria-hidden="true">
          <span style="background:var(--pmw-coral)"></span>
          <span style="background:var(--pmw-yellow)"></span>
          <span style="background:var(--pmw-blue)"></span>
          <span style="background:var(--pmw-cyan)"></span>
        </span>
        <span>Pi Roam Plugin Suite</span>
      </div>
      <div class="hero-title-row">
        ${inlineIcon("brand", 48)}
        <h1>pi-roam-plugins</h1>
      </div>
      <p class="hero-lead">Community and operator plugins for <strong>Pi Roam</strong>. Point your server once at this multi-plugin Git repository—every plugin ships with <code>"default": "off"</code> so you can inspect documentation and switch individual capabilities on or off without restarting.</p>
      <div class="hero-meta">
        <span class="stat-pill">${catalog.plugins.length} Available</span>
        <span class="stat-pill">${plannedItems.length} Planned</span>
      </div>
    </section>

    <div class="cmd-box col-media">
      <pre><code>${esc(installRootCmd)}</code></pre>
      <button class="copy-btn" type="button" data-copy="${esc(installRootCmd)}">Copy</button>
    </div>

    <div class="toolbar col-wide">
      <input class="search" id="q" type="search" placeholder="Filter plugins by name, capability, maintainer, or tier…"/>
      <div class="filter-pills" id="filters">
        <button class="filter-pill active" type="button" data-filter="ALL">All (${catalog.plugins.length + plannedItems.length})</button>
        <button class="filter-pill" type="button" data-filter="SHIPPED">Available (${catalog.plugins.length})</button>
        <button class="filter-pill" type="button" data-filter="CORE">Core</button>
        <button class="filter-pill" type="button" data-filter="OBS">Obs</button>
        <button class="filter-pill" type="button" data-filter="STUDIO">Studio</button>
        <button class="filter-pill" type="button" data-filter="INFRA">Infra</button>
        <button class="filter-pill" type="button" data-filter="LABS">Bridge &amp; Lab</button>
      </div>
    </div>

    <section class="col-wide" id="available-section">
      <div class="section-head">
        <h2>Available Plugins</h2>
        <span class="section-note">Newest releases first</span>
      </div>
      <div class="grid" id="shipped-grid">
${shippedCardsHtml}
      </div>
    </section>

    <section class="col-wide" id="roadmap">
      <div class="section-head">
        <h2>Planned Roadmap</h2>
        <span class="section-note">Tracked in GitHub Issues</span>
      </div>
      <div class="grid" id="roadmap-grid">
${roadmapCardsHtml}
      </div>
    </section>

    <script>
      const q = document.getElementById('q');
      const cards = [...document.querySelectorAll('.card')];
      const filterBtns = [...document.querySelectorAll('#filters .filter-pill')];
      let activeFilter = 'ALL';

      function applyFilter() {
        const term = q.value.trim().toLowerCase();
        for (const c of cards) {
          const matchesText = !term || (c.dataset.search || '').includes(term);
          const tier = c.dataset.tier || '';
          const status = c.dataset.status || '';
          let matchesPill = true;
          if (activeFilter === 'SHIPPED') matchesPill = status === 'shipped';
          else if (activeFilter === 'LABS') matchesPill = ['BRIDGE', 'DEV', 'LAB'].includes(tier);
          else if (activeFilter !== 'ALL') matchesPill = tier === activeFilter;
          c.style.display = matchesText && matchesPill ? '' : 'none';
        }
      }

      q.addEventListener('input', applyFilter);
      for (const b of filterBtns) {
        b.addEventListener('click', () => {
          activeFilter = b.dataset.filter || 'ALL';
          for (const x of filterBtns) x.classList.toggle('active', x === b);
          applyFilter();
        });
      }
    </script>`;

writeFileSync(
	join(OUT, "index.html"),
	renderShell({
		title: "pi-roam-plugins — Plugin Catalog & Roadmap",
		description: "Community and operator plugins for Pi Roam.",
		path: "",
		ogImage: indexImage,
		rootRel: "",
		activeNav: "catalog",
		body: indexBody,
	}),
);

await writeSocialCards(OG_DIR, socialCards);

console.log(
	`Built light/dark system-adaptive catalog site in ./docs (v=${cssHash}, ${catalog.plugins.length} available, ${plannedItems.length} roadmap).`,
);
