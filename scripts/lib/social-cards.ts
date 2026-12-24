import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Resvg, type ResvgRenderOptions } from "@resvg/resvg-js";
import {
	ADAPTIVE_SVG_STYLE,
	DARK_ICON_THEME,
	LIGHT_ICON_THEME,
	renderMosaicIconInner,
	TIER_COLOR_TOKEN,
} from "../generate-icons.ts";
import { CATALOG_COLOURS, CATALOG_FONTS, NIPHRA_ROOT } from "./catalog-theme.ts";

export const OG_WIDTH = 1280;
export const OG_HEIGHT = 640;

export type SocialCard = {
	title: string;
	description: string;
	kicker: string;
	identifier: string;
	icon: string;
	tier?: keyof typeof TIER_COLOR_TOKEN;
};

type Scheme = "light" | "dark" | "adaptive";
const TEXT_X = 464;
// Leave breathing room before the right end of the footer rule.
const TEXT_WIDTH = 680;
const DESC_SIZE = 33;
const DESC_FONT = "sans";
const SVG_NS = "http://www.w3.org/2000/svg";
const RASTER_FONTS = ["NiphraSerif", "NiphraSans-latin", "NiphraMono-latin"];
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function xml(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function textSvg(text: string, font: keyof typeof CATALOG_FONTS, size: number, x: number, y: number, attrs = "") {
	// resvg resolves multi-word family names in SVG presentation attributes without CSS quotes.
	const family = CATALOG_FONTS[font].replaceAll('"', "");
	return `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" ${attrs}>${xml(text)}</text>`;
}

function width(
	text: string,
	size: number,
	options: ResvgRenderOptions,
	font: keyof typeof CATALOG_FONTS = "serif",
): number {
	const probe = `<svg xmlns="${SVG_NS}" width="${OG_WIDTH}" height="${OG_HEIGHT}">${textSvg(text, font, size, 20, 200)}</svg>`;
	const bounds = new Resvg(probe, options).getBBox();
	return bounds ? bounds.x + bounds.width - 20 : 0;
}

function ellipsize(text: string, fits: (text: string) => boolean, wholeWords = false): string {
	const pieces = [...graphemes.segment(text)].map(({ segment }) => segment);
	let low = 0;
	let high = pieces.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (fits(`${pieces.slice(0, mid).join("").trimEnd()}…`)) low = mid;
		else high = mid - 1;
	}
	let prefix = pieces.slice(0, low).join("");
	if (wholeWords && low < pieces.length && /\S$/u.test(prefix) && /\S/u.test(pieces[low])) {
		const complete = prefix.replace(/\s+\S+$/u, "");
		if (complete !== prefix) prefix = complete;
	}
	return `${prefix.trimEnd()}…`;
}

/** Wrap at rendered glyph widths. Keep prose whole where possible; clamp only the last line. */
export function wrapSocialDescription(description: string, fits: (text: string) => boolean, maxLines = 4): string[] {
	const words = description.trim().split(/\s+/).filter(Boolean);
	const lines: string[] = [];
	let line = "";
	for (const word of words) {
		const candidate = line ? `${line} ${word}` : word;
		if (fits(candidate)) {
			line = candidate;
			continue;
		}
		if (lines.length === maxLines - 1 || !line) return [...lines, ellipsize(candidate, fits, true)];
		lines.push(line);
		if (!fits(word)) return [...lines, ellipsize(word, fits)];
		line = word;
	}
	return line ? [...lines, line] : lines;
}

function layout(card: SocialCard, options: ResvgRenderOptions) {
	let titleSize = 84;
	while (titleSize > 40 && width(card.title, titleSize, options) > TEXT_WIDTH) titleSize -= 2;
	return {
		titleSize,
		title:
			width(card.title, titleSize, options) <= TEXT_WIDTH
				? card.title
				: ellipsize(card.title, (text) => width(text, titleSize, options) <= TEXT_WIDTH),
		lines: wrapSocialDescription(
			card.description,
			(text) => width(text, DESC_SIZE, options, DESC_FONT) <= TEXT_WIDTH,
		),
		identifier:
			width(card.identifier, 23, options, "mono") <= TEXT_WIDTH
				? card.identifier
				: ellipsize(card.identifier, (text) => width(text, 23, options, "mono") <= TEXT_WIDTH),
	};
}

function svg(card: SocialCard, placed: ReturnType<typeof layout>, scheme: Scheme, options: ResvgRenderOptions): string {
	const theme = scheme === "dark" ? "dark" : "light";
	const colours = CATALOG_COLOURS[theme];
	const token = card.tier ? TIER_COLOR_TOKEN[card.tier] : "claw";
	const accent = (theme === "dark" ? DARK_ICON_THEME : LIGHT_ICON_THEME).cells[token];
	const dark = CATALOG_COLOURS.dark;
	const adaptive =
		scheme === "adaptive"
			? `${ADAPTIVE_SVG_STYLE}
  <style>@media (prefers-color-scheme: dark) {
    .surface { fill: ${dark.surface}; } .plate { fill: ${dark.card}; stroke: ${dark.border}; }
    .rule { stroke: ${dark.border}; } #og-headline path { fill: ${dark.fg}; }
    #og-kicker path, #og-identifier path, [id^="og-line-"] path { fill: ${dark.muted}; }
    .pip { fill: ${DARK_ICON_THEME.cells[token]}; }
  }</style>`
			: "";
	const letters = [
		textSvg(card.kicker, "sans", 22, 490, 187, `id="og-kicker" fill="${colours.muted}" letter-spacing="1.6"`),
		textSvg(
			placed.title,
			"serif",
			placed.titleSize,
			TEXT_X,
			278,
			`id="og-headline" fill="${colours.fg}" font-weight="400"`,
		),
		...placed.lines.map((line, i) =>
			textSvg(line, DESC_FONT, DESC_SIZE, TEXT_X, 334 + i * 41, `id="og-line-${i}" fill="${colours.muted}"`),
		),
		textSvg(placed.identifier, "mono", 23, TEXT_X, 521, `id="og-identifier" fill="${colours.muted}"`),
	].join("\n  ");
	let lettering = letters;
	if (scheme === "adaptive") {
		// Browsers restrict external fonts inside SVG images. Outline the same glyphs as the PNG;
		// the outer title and description still provide the accessible text.
		const outlines = new Resvg(
			`<svg xmlns="${SVG_NS}" width="${OG_WIDTH}" height="${OG_HEIGHT}">${letters}</svg>`,
			options,
		).toString();
		lettering = outlines.slice(outlines.indexOf(">") + 1, outlines.lastIndexOf("</svg>"));
	}
	return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="${SVG_NS}" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}" role="img" aria-labelledby="card-title card-description">
  <title id="card-title">${xml(card.title)}</title>
  <desc id="card-description">${xml(card.description)}</desc>
  ${adaptive}
  <rect class="surface" width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${colours.surface}"/>
  <rect class="plate" x="80" y="80" width="1120" height="480" rx="24" fill="${colours.card}" stroke="${colours.border}" stroke-width="2"/>
  <g transform="translate(112 176) scale(4.5)" fill="none">
${renderMosaicIconInner(card.icon, scheme)}
  </g>
  <circle class="pip" cx="471" cy="179" r="7" fill="${accent}"/>
  <path class="rule" d="M${TEXT_X} 481H1158" stroke="${colours.border}" stroke-width="2"/>
  ${lettering}
</svg>
`;
}

export async function writeSocialCards(dir: string, cards: ReadonlyMap<string, SocialCard>): Promise<void> {
	// resvg reads OpenType files; the browser uses the original WOFF2 assets.
	const { decompress } = (await import("wawoff2")) as { decompress(bytes: Uint8Array): Promise<Uint8Array> };
	const scratch = mkdtempSync(join(tmpdir(), "pi-roam-social-fonts-"));
	try {
		const fontFiles: string[] = [];
		for (const name of RASTER_FONTS) {
			const file = join(scratch, `${name}.ttf`);
			writeFileSync(file, await decompress(readFileSync(join(NIPHRA_ROOT, "files", `${name}.woff2`))));
			fontFiles.push(file);
		}
		const options: ResvgRenderOptions = { font: { fontFiles, loadSystemFonts: true } };
		for (const [slug, card] of cards) {
			const placed = layout(card, options);
			writeFileSync(join(dir, `${slug}.svg`), svg(card, placed, "adaptive", options));
			for (const [scheme, name] of [
				["light", slug],
				["dark", `${slug}-dark`],
			] as const) {
				const rendered = new Resvg(svg(card, placed, scheme, options), options).render();
				writeFileSync(join(dir, `${name}.png`), rendered.asPng());
			}
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
