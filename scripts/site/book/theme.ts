/** Pi Mosaic & Wire artwork and diagram styling for the architecture book. */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import catalogTheme from "../../../book/themes/catalog.json" with { type: "json" };
import { palette as R, renderDiagram, type Scene } from "./diagram.ts";
import { figureOutput, type Structure } from "./structure.ts";

type Hues = Record<
	"tileBg" | "frame" | "wire" | "coral" | "blue" | "yellow" | "cyan" | "green" | "violet" | "claw",
	string
>;
type SchemeLogo = Record<"coral" | "blue" | "yellow", string>;
type Theme = typeof catalogTheme & {
	brand: typeof catalogTheme.brand & { image?: string };
	plate?: typeof catalogTheme.palette.darkSurface;
	plateHues?: Hues;
	plateLogo?: SchemeLogo;
};
export const THEME: Theme = catalogTheme;

/** Palette tokens: light and dark accent hues, surfaces, badge (text-safe) and tint (fill) colours. */
export const PMW = THEME.palette as {
	light: Hues;
	dark: Hues;
	surface: Record<
		| "bg"
		| "surface"
		| "card"
		| "border"
		| "borderStrong"
		| "fg"
		| "muted"
		| "subtle"
		| "linkRule"
		| "linkHover"
		| "peleNode"
		| "peleCluster",
		string
	>;
	darkSurface: Record<
		"bg" | "surface" | "card" | "border" | "borderStrong" | "fg" | "muted" | "subtle" | "linkRule" | "linkHover",
		string
	>;
	badge: Record<"coral" | "blue" | "yellow" | "cyan" | "green" | "violet" | "claw", string>;
	tint: Record<"neutral" | "blue" | "cyan" | "violet" | "yellow" | "green" | "coral", string>;
};
/** Artwork tones for the cover and Part opener plates. */
export const ART = THEME.art as Record<string, string>;

/**
 * Part colour signatures, assigned to Parts in order and repeated after the fourth.
 * Tier labels come from each Part's `tier=` attribute in memo.md, never from here.
 */
export const PART_THEMES = [
	{
		index: 1,
		primary: PMW.light.coral,
		secondary: PMW.light.cyan,
		darkPrimary: PMW.dark.coral,
		darkSecondary: PMW.dark.cyan,
		hues: ["coral", "cyan"] as const,
		badge: PMW.badge.coral,
		tint: PMW.tint.coral,
		// intro-blocks.ts piece silhouette (4 cells)
		piece: [
			[0, 0],
			[0, 1],
			[0, 2],
			[1, 0],
		] as const,
	},
	{
		index: 2,
		primary: PMW.light.green,
		secondary: PMW.light.blue,
		darkPrimary: PMW.dark.green,
		darkSecondary: PMW.dark.blue,
		hues: ["green", "blue"] as const,
		badge: PMW.badge.green,
		tint: PMW.tint.green,
		piece: [
			[0, 0],
			[0, 1],
			[1, 1],
			[1, 2],
		] as const,
	},
	{
		index: 3,
		primary: PMW.light.blue,
		secondary: PMW.light.violet,
		darkPrimary: PMW.dark.blue,
		darkSecondary: PMW.dark.violet,
		hues: ["blue", "violet"] as const,
		badge: PMW.badge.blue,
		tint: PMW.tint.blue,
		piece: [
			[0, 0],
			[0, 1],
			[0, 2],
			[1, 2],
		] as const,
	},
	{
		index: 4,
		primary: PMW.light.yellow,
		secondary: PMW.light.violet,
		darkPrimary: PMW.dark.yellow,
		darkSecondary: PMW.dark.violet,
		hues: ["yellow", "violet"] as const,
		badge: PMW.badge.yellow,
		tint: PMW.tint.yellow,
		piece: [
			[0, 0],
			[1, 0],
			[1, 1],
			[1, 2],
		] as const,
	},
] as const;

/** Colour signature of Part `n` (1-based); signatures repeat after the fourth Part. */
export const partTheme = (n: number) => {
	const base = PART_THEMES[(n - 1) % PART_THEMES.length]!;
	return { ...base, index: n, platePrimary: PLATE.hues[base.hues[0]], plateSecondary: PLATE.hues[base.hues[1]] };
};

/** Pi symbol's 10 lit cells on its 4×4 grid (from Pi Roam `plugins/home/intro-blocks.ts` & `brand.svg`). */
export const PI_SYMBOL_CELLS: readonly (readonly [number, number, "coral" | "blue" | "yellow"])[] = [
	[0, 0, "coral"],
	[0, 1, "coral"],
	[0, 2, "coral"],
	[1, 0, "blue"],
	[1, 2, "coral"],
	[2, 0, "blue"],
	[2, 1, "blue"],
	[2, 3, "yellow"],
	[3, 0, "blue"],
	[3, 3, "yellow"],
];

/**
 * Pi Roam / Earendil logo palette (the Pi symbol's coral cap, blue stem and yellow foot).
 * `dark` and `light` are the `--pmw-*` cell tokens; `badge` holds the APCA-audited text
 * derivatives from `catalog-theme.ts` for small text on light surfaces.
 */
/** The brand's three logo colours (cap, stem, foot) in light, dark and text-safe variants. */
export const LOGO = THEME.logo as Record<"dark" | "light" | "badge", Record<"coral" | "blue" | "yellow", string>>;

/**
 * Cover and Part opener plates. They default to the dark tokens (the catalog look); a theme sets
 * "plate", "plateHues" and "plateLogo" to give the plates their own scheme without touching dark mode.
 */
export const PLATE = {
	surface: (THEME.plate ?? PMW.darkSurface) as typeof PMW.darkSurface,
	hues: (THEME.plateHues ?? PMW.dark) as Hues,
	logo: (THEME.plateLogo ?? LOGO.dark) as Record<"coral" | "blue" | "yellow", string>,
};

/** Full DESIGN.md cell palette in a fixed scatter order (logo colours first, then the wider palette). */
export function scatterPalette(scheme: "light" | "dark" | "plate"): string[] {
	const t = scheme === "plate" ? PLATE.hues : PMW[scheme];
	return [t.coral, t.blue, t.yellow, t.cyan, t.green, t.violet, t.claw, t.frame];
}

/** Render the static Pi Mosaic & Wire brand mark (`64×64` viewBox, zero IDs) in the light or dark icon variant. */
export function renderBrandTileSvg(size = 36, scheme: "light" | "dark" | "plate" = "light"): string {
	// A theme with an image brand mark ({"mark": "image", "image": "<repo path>"}) uses the image; paths resolve from book/.
	if (THEME.brand.mark === "image" && THEME.brand.image)
		return `<img class="brand-mark" src="../${THEME.brand.image}" width="${size}" height="${size}" alt="" aria-hidden="true">`;
	const t = scheme === "plate" ? PLATE.hues : PMW[scheme];
	const cells = PI_SYMBOL_CELLS.map(([r, c, color]) => {
		const x = 20 + c * 6;
		const y = 20 + r * 6;
		return `<rect x="${x}" y="${y}" width="5" height="5" rx="0.8" fill="${t[color]}"/>`;
	}).join("");
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="14" fill="${t.tileBg}" stroke="${t.frame}" stroke-width="1.5"/><path d="M10 13V10H13M54 13V10H51M10 51V54H13M54 51V54H51" stroke="${t.frame}" stroke-width="1.2" stroke-linecap="round"/><g stroke="${t.wire}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"><rect x="14" y="14" width="36" height="36" rx="6"/><path d="M26 14V10M38 14V10M50 26H54M50 38H54"/></g>${cells}</svg>`;
}

/**
 * Pi Mosaic cluster shapes for scattered edge decorations. Letters name colour slots
 * (`a` first, `b` second ...), `o` is a ghost cell in the frame colour and `.` is empty.
 */
const CLUSTER_SHAPES: readonly (readonly string[])[] = [
	["ab.", ".co"],
	["a.", "bc", ".o"],
	["ab", "oc", ".d"],
	["a", "o", "b", "c"],
	["a.b", "oc."],
	["abo", "..c"],
	[".a", "bc", "o."],
	["ab", ".c"],
];

export type ClusterPlacement = {
	readonly shape: number;
	readonly x: number;
	readonly y: number;
	/** Offset into the scatter palette for slot `a`. */
	readonly hue: number;
	/** Flip the shape horizontally (mirrored page edges). */
	readonly flip?: boolean;
	/** Rotate the shape 90° (top and bottom edges). */
	readonly turn?: boolean;
};

/** Width and height of a cluster in units, for placement checks. */
export function clusterSize(p: ClusterPlacement, cell: number): { w: number; h: number } {
	const rows = CLUSTER_SHAPES[p.shape % CLUSTER_SHAPES.length]!;
	const cols = Math.max(...rows.map((r) => r.length));
	const pitch = cell + 1;
	const [nc, nr] = p.turn ? [rows.length, cols] : [cols, rows.length];
	return { w: nc * pitch - 1, h: nr * pitch - 1 };
}

/** Draw clusters of 1px-gapped `rx="0.8"` Pi Mosaic cells (DESIGN.md §3 pitch = cell + 1). */
export function renderClusters(
	placements: readonly ClusterPlacement[],
	colours: readonly string[],
	frame: string,
	cell = 4.5,
): string {
	const pitch = cell + 1;
	const out: string[] = [];
	for (const p of placements) {
		const rows = CLUSTER_SHAPES[p.shape % CLUSTER_SHAPES.length]!;
		const cols = Math.max(...rows.map((r) => r.length));
		rows.forEach((row, r) => {
			[...row].forEach((ch, c) => {
				if (ch === ".") return;
				let cc = p.flip ? cols - 1 - c : c;
				let rr = r;
				if (p.turn) [cc, rr] = [rr, cc];
				const fill = ch === "o" ? frame : colours[(p.hue + ch.charCodeAt(0) - 97) % colours.length]!;
				out.push(
					`<rect x="${(p.x + cc * pitch).toFixed(1)}" y="${(p.y + rr * pitch).toFixed(1)}" width="${cell}" height="${cell}" rx="0.8" fill="${fill}"/>`,
				);
			});
		});
	}
	return out.join("");
}

/** Blueprint registration crosshairs inset `d` units from each page corner. */
function cornerMarks(w: number, h: number, d: number, arm: number, stroke: string, width: number): string {
	return `<path d="M${d} ${d + arm}V${d}H${d + arm}M${w - d} ${d + arm}V${d}H${w - d - arm}M${d} ${h - d - arm}V${h - d}H${d + arm}M${w - d} ${h - d - arm}V${h - d}H${w - d - arm}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" fill="none"/>`;
}

/**
 * Block-themed horizontal separator (`960×14`) for sections, front matter and cover:
 * 1px-gapped `rx="0.8"` Pi Mosaic cells on the left, precision monoline wireframe across
 * the column, and a blueprint registration notch + twin alignment cells on the right.
 */
export function renderBlockSeparatorSvg(
	colors: readonly string[],
	wire = PMW.surface.borderStrong,
	frame = PMW.light.frame,
): string {
	const cell = 5;
	const pitch = 6; // 5px cell + 1px gap (DESIGN.md §3)
	const leftCells = colors
		.map((fill, i) => `<rect x="${i * pitch}" y="4.5" width="${cell}" height="${cell}" rx="0.8" fill="${fill}"/>`)
		.join("");
	const ghostStart = colors.length * pitch;
	const ghostCells = [0, 1]
		.map(
			(i) =>
				`<rect x="${ghostStart + i * pitch}" y="4.5" width="${cell}" height="${cell}" rx="0.8" fill="${frame}"/>`,
		)
		.join("");
	const lineStart = ghostStart + 2 * pitch + 6;
	const lineEnd = 934;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="14" viewBox="0 0 960 14" fill="none">${leftCells}${ghostCells}<path d="M${lineStart} 7H${lineEnd}" stroke="${wire}" stroke-width="1.1"/><path d="M940 3.5H944.5V10.5H940" stroke="${frame}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/><rect x="949" y="4.5" width="${cell}" height="${cell}" rx="0.8" fill="${frame}"/><rect x="955" y="4.5" width="${cell}" height="${cell}" rx="0.8" fill="${colors[0] ?? frame}"/></svg>\n`;
}

/** Quiet 2-cell mosaic hairline (`960×8`) for section `Sources:` footers. */
export function renderFooterSeparatorSvg(dark = false): string {
	const surface = dark ? PMW.darkSurface : PMW.surface;
	const frame = (dark ? PMW.dark : PMW.light).frame;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="8" viewBox="0 0 960 8" fill="none"><rect x="0" y="2" width="4" height="4" rx="0.7" fill="${surface.borderStrong}"/><rect x="5.2" y="2" width="4" height="4" rx="0.7" fill="${frame}"/><path d="M14 4H960" stroke="${surface.border}" stroke-width="0.9"/></svg>\n`;
}

/** Small 2×2 mosaic pip badge (`13×13`, 1px gap) used beside section numbers. */
export function renderPartPipSvg(primary: string, secondary: string, frame = PMW.light.frame): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 13 13" fill="none"><rect x="0.5" y="0.5" width="5.5" height="5.5" rx="0.9" fill="${primary}"/><rect x="7" y="0.5" width="5.5" height="5.5" rx="0.9" fill="${secondary}"/><rect x="0.5" y="7" width="5.5" height="5.5" rx="0.9" fill="${frame}"/><rect x="7" y="7" width="5.5" height="5.5" rx="0.9" fill="${primary}"/></svg>\n`;
}

/** Pixel-grid digits 1–9 (`7×9` matrix) for the dark Part opener pages. */
const PIXEL_DIGITS: Record<number, readonly string[]> = {
	1: ["..###..", ".####..", "...##..", "...##..", "...##..", "...##..", "...##..", "...##..", ".######"],
	2: [".#####.", "##...##", ".....##", "....##.", "..###..", ".##....", "##.....", "##...##", "#######"],
	3: [".#####.", "##...##", ".....##", "..####.", ".....##", ".....##", ".....##", "##...##", ".#####."],
	4: ["....##.", "...###.", "..####.", ".##.##.", "##..##.", "#######", "....##.", "....##.", "...####"],
	5: ["#######", "##.....", "##.....", "######.", ".....##", ".....##", ".....##", "##...##", ".#####."],
	6: [".#####.", "##...##", "##.....", "######.", "##...##", "##...##", "##...##", "##...##", ".#####."],
	7: ["#######", "##...##", ".....##", "....##.", "...##..", "..##...", "..##...", "..##...", "..##..."],
	8: [".#####.", "##...##", "##...##", ".#####.", "##...##", "##...##", "##...##", "##...##", ".#####."],
	9: [".#####.", "##...##", "##...##", "##...##", ".######", ".....##", ".....##", "##...##", ".#####."],
};

/** Dark-mode block-themed horizontal separator (`960×14`) for Part opener decks: logo triad, then the Part's tier cells. */
export function renderDarkBlockSeparatorSvg(partIndex: number): string {
	const p = partTheme(partIndex);
	return renderBlockSeparatorSvg(
		[PLATE.logo.coral, PLATE.logo.blue, PLATE.logo.yellow, p.platePrimary, p.plateSecondary],
		PLATE.surface.border,
		PLATE.hues.frame,
	);
}

/**
 * Logo zones for each pixel digit, mirroring the Pi symbol: rows up to `cap` are the coral cap,
 * rows from `foot` are the yellow foot, and the rows between are the blue stem.
 */
const DIGIT_ZONES: Record<number, { cap: number; foot: number }> = {
	1: { cap: 1, foot: 8 },
	2: { cap: 2, foot: 7 },
	3: { cap: 2, foot: 7 },
	4: { cap: 2, foot: 8 },
	5: { cap: 2, foot: 7 },
	6: { cap: 2, foot: 7 },
	7: { cap: 1, foot: 7 },
	8: { cap: 2, foot: 7 },
	9: { cap: 2, foot: 7 },
};

/** Logo colour of a lit pixel-digit cell (`row` 0–8). */
export function digitZone(digit: number, row: number): "coral" | "blue" | "yellow" {
	const z = DIGIT_ZONES[digit]!;
	return row <= z.cap ? "coral" : row >= z.foot ? "yellow" : "blue";
}

/** Part opener edge constellations (dark): clusters stay in the outer 50pt band, clear of text at x 68..544. */
export const PART_CLUSTERS: readonly (readonly ClusterPlacement[])[] = [
	[
		{ shape: 0, x: 14, y: 118, hue: 0 },
		{ shape: 3, x: 22, y: 330, hue: 3 },
		{ shape: 6, x: 16, y: 566, hue: 5 },
		{ shape: 1, x: 580, y: 262, hue: 1, flip: true },
		{ shape: 7, x: 584, y: 486, hue: 4, flip: true },
		{ shape: 5, x: 196, y: 14, hue: 2, turn: true },
		{ shape: 2, x: 452, y: 768, hue: 6, turn: true },
	],
	[
		{ shape: 2, x: 16, y: 150, hue: 1 },
		{ shape: 7, x: 20, y: 402, hue: 4 },
		{ shape: 4, x: 14, y: 612, hue: 6 },
		{ shape: 3, x: 590, y: 280, hue: 0 },
		{ shape: 0, x: 578, y: 548, hue: 3, flip: true },
		{ shape: 1, x: 262, y: 14, hue: 5, turn: true },
		{ shape: 6, x: 380, y: 766, hue: 2, turn: true },
	],
	[
		{ shape: 5, x: 14, y: 132, hue: 2 },
		{ shape: 1, x: 18, y: 368, hue: 5 },
		{ shape: 3, x: 22, y: 590, hue: 0 },
		{ shape: 6, x: 584, y: 300, hue: 3, flip: true },
		{ shape: 2, x: 580, y: 520, hue: 6, flip: true },
		{ shape: 0, x: 230, y: 16, hue: 4, turn: true },
		{ shape: 4, x: 300, y: 766, hue: 1, turn: true },
	],
	[
		{ shape: 7, x: 16, y: 164, hue: 3 },
		{ shape: 0, x: 14, y: 430, hue: 6 },
		{ shape: 2, x: 18, y: 640, hue: 1 },
		{ shape: 4, x: 578, y: 254, hue: 5, flip: true },
		{ shape: 3, x: 590, y: 506, hue: 2 },
		{ shape: 6, x: 168, y: 14, hue: 0, turn: true },
		{ shape: 5, x: 420, y: 766, hue: 4, turn: true },
	],
];

/**
 * Text-free precision wireframe vignette for the lower half of each Part opener
 * (`x 68..544`, `y 456..690`), below the section links: a blueprint frame with
 * dimension ticks and an abstract drawing of the Part's subject.
 */
function partVignette(art: string): string {
	const d = PLATE.hues;
	const box = ART.vignetteBox;
	const fill = ART.vignetteFill;
	const skel = ART.vignetteSkel;
	const wire = ART.vignetteWire;
	const o: string[] = [];
	const x0 = 68,
		x1 = 544,
		y0 = 456,
		y1 = 690;
	// Blueprint frame corners and dimension ticks
	o.push(
		`<path d="M${x0} ${y0 + 10}V${y0}H${x0 + 10}M${x1} ${y0 + 10}V${y0}H${x1 - 10}M${x0} ${y1 - 10}V${y1}H${x0 + 10}M${x1} ${y1 - 10}V${y1}H${x1 - 10}" stroke="${d.frame}" stroke-width="1" stroke-linecap="round"/>`,
	);
	const ticks: string[] = [];
	for (let x = x0 + 34; x < x1 - 20; x += 34) ticks.push(`M${x} ${y1}V${y1 - ((x - x0) % 136 === 0 ? 6 : 3)}`);
	o.push(`<path d="${ticks.join("")}" stroke="${d.frame}" stroke-width="0.8"/>`);
	const node = (x: number, y: number, w: number, h: number, pip: string, lines = 2) => {
		o.push(
			`<rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="4" fill="${fill}" stroke="${box}" stroke-width="1.1"/>`,
		);
		o.push(
			`<rect x="${x + 7}" y="${y + 7}" width="4" height="4" rx="0.8" fill="${pip}"/><rect x="${x + 12}" y="${y + 7}" width="4" height="4" rx="0.8" fill="${d.frame}"/>`,
		);
		const ls: string[] = [];
		for (let i = 0; i < lines; i++) ls.push(`M${x + 8} ${y + 19 + i * 6}H${x + 8 + (w - 16) * (i ? 0.55 : 0.8)}`);
		if (lines) o.push(`<path d="${ls.join("")}" stroke="${skel}" stroke-width="1.6" stroke-linecap="round"/>`);
	};
	const arrow = (path: string, tip: [number, number], dir: "r" | "l" | "d" | "u", colour = wire, dash = "") => {
		o.push(
			`<path d="${path}" stroke="${colour}" stroke-width="1.1"${dash ? ` stroke-dasharray="${dash}"` : ""} fill="none"/>`,
		);
		const [x, y] = tip;
		const pts =
			dir === "r"
				? `${x},${y} ${x - 6},${y - 3} ${x - 6},${y + 3}`
				: dir === "l"
					? `${x},${y} ${x + 6},${y - 3} ${x + 6},${y + 3}`
					: dir === "d"
						? `${x},${y} ${x - 3},${y - 6} ${x + 3},${y - 6}`
						: `${x},${y} ${x - 3},${y + 6} ${x + 3},${y + 6}`;
		o.push(`<polygon points="${pts}" fill="${colour}"/>`);
	};
	if (art === "containment") {
		// Containment: Global ⊃ Project ⊃ Session with things, and a typing ladder on the right.
		o.push(
			`<rect x="96.5" y="476.5" width="243" height="191" rx="10" fill="none" stroke="${box}" stroke-width="1.1"/>`,
		);
		o.push(
			`<rect x="116.5" y="508.5" width="203" height="141" rx="8" fill="none" stroke="${box}" stroke-width="1.1" stroke-dasharray="4 3"/>`,
		);
		o.push(
			`<rect x="136.5" y="540.5" width="163" height="91" rx="6" fill="${fill}" stroke="${wire}" stroke-width="1.2"/>`,
		);
		const cells: [number, number, string][] = [
			[104, 484, d.cyan],
			[124, 516, d.cyan],
			[144, 548, d.coral],
			[150, 548, d.coral],
			[156, 548, d.blue],
			[144, 554, d.blue],
			[156, 554, d.yellow],
		];
		for (const [x, y, f] of cells) o.push(`<rect x="${x}" y="${y}" width="5" height="5" rx="0.8" fill="${f}"/>`);
		o.push(
			`<path d="M150 576H260M150 588H232M150 600H246" stroke="${skel}" stroke-width="1.6" stroke-linecap="round"/>`,
		);
		node(388, 480, 128, 40, d.blue);
		node(388, 548, 128, 40, d.blue);
		node(388, 616, 128, 40, d.violet);
		arrow("M452 520V542", [452, 548], "d");
		arrow("M452 588V610", [452, 616], "d");
		arrow("M388 636H306", [300, 636], "l", d.blue, "1.5 3");
	} else if (art === "commit") {
		// State machine over a serial commit rail.
		const xs = [92, 184, 276, 368, 460];
		const pips = [d.cyan, d.blue, d.yellow, d.green, d.coral];
		for (const [i, x] of xs.entries()) node(x, 488, 64, 40, pips[i]!);
		for (let i = 0; i < xs.length - 1; i++) arrow(`M${xs[i]! + 64} 508H${xs[i + 1]! - 6}`, [xs[i + 1]!, 508], "r");
		arrow("M492 528V556H124V534", [124, 528], "u", wire, "4 3");
		o.push(`<path d="M92 624H516" stroke="${wire}" stroke-width="1.2"/>`);
		o.push(`<polygon points="524,624 515,620 515,628" fill="${wire}"/>`);
		[124, 216, 308, 400, 492].forEach((x, i) => {
			o.push(
				`<path d="M${x} 528V${i === 0 ? 556 : 618}" stroke="${box}" stroke-width="0.9" stroke-dasharray="2 3"/>`,
			);
			o.push(`<rect x="${x - 4}" y="620" width="8" height="8" rx="0.8" fill="${pips[i]}"/>`);
		});
		for (let i = 0; i < 20; i++)
			o.push(
				`<rect x="${92 + i * 11}" y="648" width="10" height="10" rx="0.8" fill="${i % 6 === 2 ? d.green : i % 7 === 4 ? d.blue : ART.quietCell}"/>`,
			);
	} else if (art === "host") {
		// Browser host wireframe: title bar, rail, pane grid and transcript, over a harness band.
		o.push(
			`<rect x="96.5" y="474.5" width="419" height="171" rx="8" fill="${fill}" stroke="${wire}" stroke-width="1.2"/>`,
		);
		o.push(`<path d="M97 494H515" stroke="${box}" stroke-width="1"/>`);
		for (const [i, f] of [d.coral, d.yellow, d.green].entries())
			o.push(`<rect x="${106 + i * 7}" y="482" width="5" height="5" rx="0.8" fill="${f}"/>`);
		o.push(`<path d="M196 494V645M410 494V645" stroke="${box}" stroke-width="1"/>`);
		o.push(
			`<path d="M106 508H178M106 520H160M106 532H170M106 544H150" stroke="${skel}" stroke-width="1.6" stroke-linecap="round"/>`,
		);
		o.push(
			`<rect x="208.5" y="506.5" width="93" height="61" rx="4" fill="none" stroke="${box}"/><rect x="307.5" y="506.5" width="93" height="61" rx="4" fill="none" stroke="${box}"/><rect x="208.5" y="573.5" width="192" height="61" rx="4" fill="none" stroke="${box}" stroke-dasharray="4 3"/>`,
		);
		o.push(
			`<rect x="216" y="514" width="4" height="4" rx="0.8" fill="${d.blue}"/><rect x="315" y="514" width="4" height="4" rx="0.8" fill="${d.violet}"/><rect x="216" y="581" width="4" height="4" rx="0.8" fill="${d.cyan}"/>`,
		);
		o.push(
			`<path d="M420 512H500M428 528H506M420 544H486M428 560H500" stroke="${skel}" stroke-width="1.6" stroke-linecap="round"/>`,
		);
		o.push(
			`<rect x="420.5" y="616.5" width="85" height="19" rx="4" fill="none" stroke="${wire}"/><rect x="494" y="622" width="7" height="7" rx="0.8" fill="${d.coral}"/>`,
		);
		o.push(
			`<rect x="96.5" y="656.5" width="419" height="21" rx="4" fill="none" stroke="${box}" stroke-dasharray="4 3"/>`,
		);
		for (let i = 0; i < 6; i++)
			o.push(
				`<rect x="${106 + i * 7}" y="664" width="5" height="5" rx="0.8" fill="${[d.coral, d.blue, d.yellow, d.cyan, d.green, d.violet][i]}"/>`,
			);
	} else if (art === "plain") {
		// Subject-neutral mosaic field: a sparse grid of tiles with a few lit cells.
		const lit = [d.coral, d.blue, d.yellow, d.cyan, d.green, d.violet];
		for (let r = 0; r < 5; r++)
			for (let c = 0; c < 20; c++) {
				const k = (r * 7 + c * 3) % 11;
				o.push(
					`<rect x="${96 + c * 21}" y="${484 + r * 36}" width="14" height="14" rx="2" fill="${k === 0 ? lit[(r + c) % lit.length] : ART.quietCell}"/>`,
				);
			}
	} else {
		// Plugin tiles on a host contract bus.
		const tierFills = [
			d.coral,
			d.blue,
			d.yellow,
			d.green,
			d.cyan,
			d.violet,
			d.claw,
			d.blue,
			d.coral,
			d.yellow,
			d.green,
			d.violet,
		];
		for (let i = 0; i < 12; i++) {
			const x = 92 + (i % 6) * 72;
			const y = i < 6 ? 476 : 548;
			o.push(
				`<rect x="${x + 0.5}" y="${y + 0.5}" width="51" height="51" rx="12" fill="${d.tileBg}" stroke="${d.frame}" stroke-width="1.2"/>`,
			);
			o.push(
				`<rect x="${x + 13}" y="${y + 13}" width="26" height="26" rx="5" fill="none" stroke="${wire}" stroke-width="1.4"/>`,
			);
			o.push(
				`<rect x="${x + 18}" y="${y + 18}" width="5" height="5" rx="0.8" fill="${tierFills[i]}"/><rect x="${x + 24}" y="${y + 18}" width="5" height="5" rx="0.8" fill="${tierFills[(i + 3) % 12]}"/><rect x="${x + 18}" y="${y + 24}" width="5" height="5" rx="0.8" fill="${d.frame}"/>`,
			);
		}
		o.push(`<path d="M92 640H516" stroke="${wire}" stroke-width="1.2"/>`);
		for (let i = 0; i < 6; i++)
			o.push(
				`<path d="M${118 + i * 72} 600V634" stroke="${box}" stroke-width="0.9" stroke-dasharray="2 3"/><rect x="${114 + i * 72}" y="636" width="8" height="8" rx="0.8" fill="${tierFills[i]}"/>`,
			);
		o.push(`<rect x="92.5" y="656.5" width="423" height="21" rx="4" fill="${fill}" stroke="${box}"/>`);
		o.push(`<path d="M104 667H220" stroke="${skel}" stroke-width="1.6" stroke-linecap="round"/>`);
		for (const [i, f] of [PLATE.logo.coral, PLATE.logo.blue, PLATE.logo.yellow].entries())
			o.push(`<rect x="${494 + i * 6}" y="664" width="5" height="5" rx="0.8" fill="${f}"/>`);
	}
	return o.join("");
}

/**
 * Full-page (`612×792` Letter) dark graphite Part opener artwork:
 * - Blueprint corner registration crosshairs inset from page edges
 * - Squircle instrument tile with a 1px-gapped Pi Mosaic pixel numeral zoned in the
 *   Pi Roam logo colours (coral cap, blue stem, yellow foot)
 * - Scattered full-palette mosaic clusters in the outer margin band
 * - A four-step Part locator and hairline footer rule
 */
export function renderPartBackdropSvg(partIndex: number, totalParts: number, art: string): string {
	const p = partTheme(partIndex);
	if (!PIXEL_DIGITS[partIndex]) throw new Error(`no pixel numeral for Part ${partIndex}`);
	const bg = PLATE.surface.bg;
	const tile = PLATE.hues.tileBg;
	const frame = PLATE.hues.frame;
	const quiet = ART.quietCell;

	// Mosaic numeral tile in upper-right (`x=406..544, y=48..208`), right-aligned with the text column
	const gridCols = 11;
	const gridRows = 13;
	const cellSize = 9.5;
	const pitch = 10.5; // 1pt gap
	const gx = 417.5;
	const gy = 59.5;
	const bitmap = PIXEL_DIGITS[partIndex]!;
	const cells: string[] = [];
	for (let r = 0; r < gridRows; r++) {
		for (let c = 0; c < gridCols; c++) {
			const dr = r - 2;
			const dc = c - 2;
			const on = dr >= 0 && dr < 9 && dc >= 0 && dc < 7 && bitmap[dr]?.[dc] === "#";
			const fill = on ? PLATE.logo[digitZone(partIndex, dr)] : quiet;
			cells.push(
				`<rect x="${(gx + c * pitch).toFixed(1)}" y="${(gy + r * pitch).toFixed(1)}" width="${cellSize}" height="${cellSize}" rx="0.8" fill="${fill}"/>`,
			);
		}
	}

	// Part locator: one 2×2 group per Part; the current Part is lit in the Pi symbol's zoning.
	const locator = Array.from({ length: totalParts }, (_, i) => i)
		.map((i) => {
			const x = 68 + i * 17;
			const lit = i === partIndex - 1;
			const fills = lit
				? [PLATE.logo.coral, PLATE.logo.coral, PLATE.logo.blue, PLATE.logo.yellow]
				: [frame, frame, frame, frame];
			return fills
				.map(
					(f, k) =>
						`<rect x="${x + (k % 2) * 6}" y="${716 + Math.floor(k / 2) * 6}" width="5" height="5" rx="0.8" fill="${f}"/>`,
				)
				.join("");
		})
		.join("");

	const edge = renderClusters(
		PART_CLUSTERS[(partIndex - 1) % PART_CLUSTERS.length]!,
		scatterPalette("plate"),
		frame,
		5,
	);
	const slot = 138 / totalParts;
	const ruleStart = Math.max(142, 68 + totalParts * 17 + 6);

	return `<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792" viewBox="0 0 612 792" fill="none">
  <rect width="612" height="792" fill="${bg}"/>
  ${cornerMarks(612, 792, 36, 14, frame, 1.4)}
  <rect x="406" y="48" width="138" height="160" rx="14" fill="${tile}" stroke="${frame}" stroke-width="1.2"/>
  <path d="M414 59V54H419M536 59V54H531M414 197V202H419M536 197V202H531" stroke="${frame}" stroke-width="1.1" stroke-linecap="round"/>
  <path d="M406 228H544M406 224V232M544 224V232" stroke="${frame}" stroke-width="0.8" stroke-linecap="round"/>
  <rect x="${(406 + (partIndex - 1) * slot).toFixed(2)}" y="226" width="${slot.toFixed(2)}" height="4" rx="0.8" fill="${p.platePrimary}"/>
  ${cells.join("")}
  ${partVignette(art)}
  ${edge}
  ${locator}
  <path d="M${ruleStart} 724.5H544" stroke="${ART.partRule}" stroke-width="0.8"/>
</svg>\n`;
}

/** Interior page edge constellations for right-hand pages (left pages mirror them). */
export const PAGE_EDGE_CLUSTERS: readonly (readonly ClusterPlacement[])[] = [
	[
		{ shape: 2, x: 584, y: 46, hue: 0 },
		{ shape: 3, x: 592, y: 372, hue: 3 },
		{ shape: 1, x: 586, y: 724, hue: 5 },
	],
	[
		{ shape: 6, x: 586, y: 62, hue: 1 },
		{ shape: 0, x: 578, y: 300, hue: 4, turn: true },
		{ shape: 7, x: 588, y: 528, hue: 6 },
		{ shape: 5, x: 584, y: 712, hue: 2, turn: true },
	],
];

/**
 * Transparent `612×792` page overlay for interior pages: registration crosshairs in the
 * outer corners and small full-palette Pi Mosaic clusters in the outer margin only
 * (x ≥ 576 on right pages, x ≤ 36 on left pages), clear of the 58..554 text,
 * running-head and folio boxes.
 */
export function renderPageEdgeSvg(side: "left" | "right", variant: 0 | 1): string {
	const cell = 4;
	const placements = PAGE_EDGE_CLUSTERS[variant]!.map((pl) => {
		if (side === "right") return pl;
		const { w } = clusterSize(pl, cell);
		return { ...pl, x: 612 - pl.x - w, flip: !pl.flip, hue: pl.hue + 2 };
	});
	const clusters = renderClusters(placements, scatterPalette("light"), PMW.light.frame, cell);
	const x = side === "right" ? 594 : 18;
	const dx = side === "right" ? -10 : 10;
	const marks = `<path d="M${x} 28V18H${x + dx}M${x} 764V774H${x + dx}" stroke="${PMW.light.frame}" stroke-width="0.9" stroke-linecap="round" fill="none"/>`;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792" viewBox="0 0 612 792" fill="none">${marks}${clusters}</svg>\n`;
}

/** Cover edge constellations (dark), in the outer 32pt band on all four edges. */
export const COVER_CLUSTERS: readonly ClusterPlacement[] = [
	{ shape: 0, x: 10, y: 150, hue: 0 },
	{ shape: 3, x: 16, y: 318, hue: 3 },
	{ shape: 6, x: 10, y: 486, hue: 5 },
	{ shape: 2, x: 12, y: 640, hue: 1 },
	{ shape: 1, x: 586, y: 176, hue: 2, flip: true },
	{ shape: 7, x: 586, y: 362, hue: 6, flip: true },
	{ shape: 4, x: 584, y: 540, hue: 4, flip: true },
	{ shape: 3, x: 592, y: 676, hue: 1 },
	{ shape: 5, x: 132, y: 10, hue: 4, turn: true },
	{ shape: 0, x: 318, y: 12, hue: 1, turn: true },
	{ shape: 6, x: 474, y: 10, hue: 6, turn: true },
	{ shape: 1, x: 98, y: 772, hue: 3, turn: true },
	{ shape: 4, x: 284, y: 770, hue: 0, turn: true },
	{ shape: 2, x: 452, y: 770, hue: 5, turn: true },
];

/**
 * Full-bleed `612×792` dark cover artwork, free of `<text>`: blueprint grid and
 * registration marks, the Pi Mosaic & Wire instrument tile with the Pi symbol,
 * a precision wireframe schematic of places, things and authority over a serial
 * commit rail, and scattered full-palette mosaic clusters on the outer edges.
 */
export function renderCoverBackdropSvg(): string {
	const d = PLATE.hues;
	const bg = PLATE.surface.bg;
	const grid = ART.coverGrid;
	const gridMajor = ART.coverGridMajor;
	const box = ART.coverBox;
	const skeleton = ART.coverSkeleton;
	const out: string[] = [];
	out.push(`<rect width="612" height="792" fill="${bg}"/>`);
	// Blueprint grid inside the hero frame (x 36..576, y 96..428).
	const minor: string[] = [];
	const major: string[] = [];
	for (let x = 60; x < 576; x += 24) ((x - 36) % 96 === 0 ? major : minor).push(`M${x} 96V428`);
	for (let y = 120; y < 428; y += 24) ((y - 96) % 96 === 0 ? major : minor).push(`M36 ${y}H576`);
	out.push(`<path d="${minor.join("")}" stroke="${grid}" stroke-width="0.6"/>`);
	out.push(`<path d="${major.join("")}" stroke="${gridMajor}" stroke-width="0.7"/>`);
	out.push(`<rect x="36.5" y="96.5" width="539" height="331" stroke="${d.frame}" stroke-width="0.9"/>`);
	// Dimension ticks along the frame's top and bottom edges.
	const ticks: string[] = [];
	for (let x = 36; x <= 576; x += 12) {
		const long = (x - 36) % 48 === 0;
		ticks.push(`M${x} 96V${long ? 89 : 92}M${x} 428V${long ? 435 : 432}`);
	}
	out.push(`<path d="${ticks.join("")}" stroke="${d.frame}" stroke-width="0.7"/>`);
	out.push(cornerMarks(612, 792, 18, 12, d.frame, 1.2));

	// Instrument tile (DESIGN.md §3 geometry, scaled 220/60) with the Pi symbol.
	out.push(
		`<rect x="54" y="112" width="220" height="220" rx="51" fill="${d.tileBg}" stroke="${d.frame}" stroke-width="1.6"/>`,
	);
	out.push(
		`<path d="M83 152V141H94M245 152V141H234M83 292V303H94M245 292V303H234" stroke="${d.frame}" stroke-width="1.3" stroke-linecap="round"/>`,
	);
	// The Pi symbol is drawn only for the Pi brand; an image brand mark is laid over the empty tile by the cover HTML.
	if (THEME.brand?.mark !== "image") {
		out.push(
			`<g stroke="${d.wire}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="98" y="156" width="132" height="132" rx="22"/><path d="M142 156V141M186 156V141M230 200H245M230 244H245"/></g>`,
		);
		for (const [r, c, colour] of PI_SYMBOL_CELLS) {
			out.push(
				`<rect x="${120 + c * 22}" y="${178 + r * 22}" width="21" height="21" rx="0.8" fill="${PLATE.logo[colour]}"/>`,
			);
		}
	}

	// Wireframe schematic: three columns (places, types and things, authority).
	const cols = [
		{ x: 300, pips: [d.cyan, d.cyan, d.cyan] },
		{ x: 396, pips: [d.blue, d.blue, d.violet] },
		{ x: 492, pips: [d.yellow, d.yellow, d.blue] },
	];
	const rows = [120, 178, 236];
	for (const col of cols) {
		rows.forEach((y, i) => {
			out.push(
				`<rect x="${col.x + 0.5}" y="${y + 0.5}" width="63" height="33" rx="4" fill="${ART.nodeFill}" stroke="${box}" stroke-width="1.1"/>`,
			);
			out.push(`<rect x="${col.x + 7}" y="${y + 7}" width="4" height="4" rx="0.8" fill="${col.pips[i]}"/>`);
			out.push(`<rect x="${col.x + 12}" y="${y + 7}" width="4" height="4" rx="0.8" fill="${d.frame}"/>`);
			out.push(
				`<path d="M${col.x + 8} ${y + 20}H${col.x + 50}M${col.x + 8} ${y + 26}H${col.x + 36}" stroke="${skeleton}" stroke-width="1.6" stroke-linecap="round"/>`,
			);
		});
		const cx = col.x + 32;
		out.push(`<path d="M${cx} 154V174M${cx} 212V232" stroke="${d.wire}" stroke-width="1.1"/>`);
		out.push(`<path d="M${cx} 178L${cx - 3} 172H${cx + 3}ZM${cx} 236L${cx - 3} 230H${cx + 3}Z" fill="${d.wire}"/>`);
	}
	// Cross-column references on the bottom row and a dotted typed reference on the middle row.
	out.push(`<path d="M396 253H368M492 253H464" stroke="${d.wire}" stroke-width="1.1"/>`);
	out.push(`<path d="M364 253L370 250V256ZM460 253L466 250V256Z" fill="${d.wire}"/>`);
	out.push(
		`<path d="M460 195H488" stroke="${d.blue}" stroke-width="1.2" stroke-dasharray="1.5 3" stroke-linecap="round"/>`,
	);
	out.push(`<path d="M492 195L486 192V198Z" fill="${d.blue}"/>`);

	// Serial commit rail fed by the tile and the three columns.
	out.push(
		`<path d="M164 332V364M332 270V364M428 270V364M524 270V364" stroke="${box}" stroke-width="1" stroke-dasharray="3 3"/>`,
	);
	out.push(`<path d="M54 370H548" stroke="${d.wire}" stroke-width="1.2"/>`);
	out.push(`<path d="M556 370L547 366V374Z" fill="${d.wire}"/>`);
	const stops = [d.coral, d.blue, d.yellow, d.cyan, d.green, d.violet];
	[96, 164, 250, 332, 428, 524].forEach((x, i) => {
		out.push(`<rect x="${x - 4}" y="366" width="8" height="8" rx="0.8" fill="${stops[i]}"/>`);
	});
	// Mosaic data strip: 46 cells, deterministic sparse lighting from the full palette.
	const strip = scatterPalette("plate");
	for (let i = 0; i < 46; i++) {
		const lit = (i * 7) % 11 < 3;
		const fill = lit ? strip[(i * 5) % (strip.length - 1)]! : ART.quietCell;
		out.push(`<rect x="${54 + i * 11}" y="392" width="10" height="10" rx="0.8" fill="${fill}"/>`);
	}

	out.push(renderClusters(COVER_CLUSTERS, scatterPalette("plate"), d.frame, 5));
	return `<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792" viewBox="0 0 612 792" fill="none" aria-hidden="true">\n${out.join("\n")}\n</svg>\n`;
}

/** Light-scheme values for each diagram colour and their dark-scheme counterparts (screen only). */
const SCENE_TOKENS: readonly [name: string, light: string, dark: string][] = [
	["card", PMW.surface.card, PMW.darkSurface.card],
	["surface", PMW.surface.surface, PMW.darkSurface.surface],
	["border", PMW.surface.border, PMW.darkSurface.border],
	["border-strong", PMW.surface.borderStrong, PMW.darkSurface.borderStrong],
	["fg", PMW.surface.fg, PMW.darkSurface.fg],
	["muted", PMW.surface.muted, PMW.darkSurface.muted],
	["subtle", PMW.surface.subtle, PMW.darkSurface.subtle],
	["frame", PMW.light.frame, PMW.dark.frame],
	["wire", PMW.light.wire, PMW.dark.wire],
	["blue", PMW.badge.blue, THEME.scene.dark.blue],
	["cyan", PMW.badge.cyan, THEME.scene.dark.cyan],
	["violet", PMW.badge.violet, THEME.scene.dark.violet],
	["yellow", PMW.badge.yellow, THEME.scene.dark.yellow],
	["green", PMW.badge.green, THEME.scene.dark.green],
	["coral", PMW.badge.coral, THEME.scene.dark.coral],
	["tint-blue", PMW.tint.blue, THEME.scene.dark["tint-blue"]],
	["tint-cyan", PMW.tint.cyan, THEME.scene.dark["tint-cyan"]],
	["tint-violet", PMW.tint.violet, THEME.scene.dark["tint-violet"]],
	["tint-yellow", PMW.tint.yellow, THEME.scene.dark["tint-yellow"]],
	["tint-green", PMW.tint.green, THEME.scene.dark["tint-green"]],
	["tint-coral", PMW.tint.coral, THEME.scene.dark["tint-coral"]],
	["logo-coral", LOGO.light.coral, LOGO.dark.coral],
	["logo-blue", LOGO.light.blue, LOGO.dark.blue],
	["logo-yellow", LOGO.light.yellow, LOGO.dark.yellow],
];

/** Scoped `<style>` for a restyled scene: Niphra faces, numerals, crisp strokes and light/dark tokens. */
function sceneStyle(): string {
	const S = "svg[data-pmw-scene]";
	const vars = (i: 1 | 2) => SCENE_TOKENS.map((t) => `--pmw-d-${t[0]}:${t[i]}`).join(";");
	const paint = SCENE_TOKENS.flatMap(([name, light]) => [
		`${S} [fill="${light}"]{fill:var(--pmw-d-${name})}`,
		`${S} [stroke="${light}"]{stroke:var(--pmw-d-${name})}`,
	]).join("");
	return `<style>${S}{${vars(1)};fill:var(--pmw-d-fg);font-family:'Niphra Sans','Helvetica Neue',Arial,sans-serif;font-kerning:normal;font-variant-ligatures:common-ligatures contextual;font-variant-numeric:lining-nums proportional-nums;text-rendering:geometricPrecision}${S} text[font-family*="Niphra Mono"]{font-variant-ligatures:none;font-variant-numeric:lining-nums tabular-nums}${S} text[font-family*="Niphra Serif"]{font-weight:400}${S} [data-kind=node]>rect:first-child{stroke-width:1.2px}${S} [data-kind=panel]>rect{stroke-width:1px}${S} [data-kind=cell]>rect{stroke-width:1px}${S} [data-kind=edge]>path:first-child{stroke-width:1.7px;stroke-linecap:round;stroke-linejoin:round}${S} [data-kind=arrowhead]{stroke-linejoin:round}${paint}@media screen and (prefers-color-scheme:dark){${S}{${vars(2)}}}</style>`;
}

/** Map `skills/technical-manual/scripts/diagram.ts` output to the `rcarmo/pi-roam-plugins` visual system. */
export function restyleSceneSvg(rawSvg: string, partTierColor: string): string {
	// 0. Bar charts (before `data-value` is stripped): white tracks with hairline borders behind each bar.
	let svg = rawSvg.replace(/<g data-kind="bar" ([^>]*)>/g, (all, attrs: string) => {
		const a = Object.fromEntries([...attrs.matchAll(/data-([\w-]+)="([^"]*)"/g)].map((m) => [m[1]!, Number(m[2])]));
		if (!a.value) return all;
		const area = (a.w! * a.max!) / a.value;
		return `${all}<rect x="${a.x}" y="${a.y}" width="${Math.round(area * 100) / 100}" height="${a.h}" rx="2" fill="${THEME.scene.barTrack}" stroke="${THEME.scene.barTrackStroke}"/>`;
	});
	svg = svg.replace(
		/(<g data-kind="bar" [^>]*>(?:<rect [^>]*\/>)?<text [^>]*>[^<]*<\/text>)<rect ([^>]*?)rx="0"/g,
		'$1<rect $2rx="2"',
	);
	svg = svg.replace(/ data-value="[^"]*"/g, "");

	// 1. Typography: Niphra Sans for UI/labels, Niphra Mono for code/tables/bars, Niphra Serif for italic notes
	svg = svg
		.replaceAll("'Source Sans 3', Arial, sans-serif", "'Niphra Sans', 'Helvetica Neue', Arial, sans-serif")
		.replaceAll(
			"'JetBrains Mono', ui-monospace, monospace",
			"'Niphra Mono', 'SFMono-Regular', ui-monospace, monospace",
		)
		.replaceAll("'Source Serif 4', Georgia, serif", "'Niphra Serif', 'Niphra Serif Fallback', Georgia, serif");

	// 2. Surfaces, wireframes & Pi Mosaic & Wire semantic role colours
	// Keys are the scene renderer's own colours (skills/technical-manual/scripts/diagram.ts `palette`).
	const colorMap: readonly [string, string][] = [
		// Outer diagram canvas, table rows and label chips -> card; panels and table headers -> surface
		[R.paper, PMW.surface.card],
		[R.panel, PMW.surface.surface],
		[R.header, PMW.surface.surface],
		[R.rule, PMW.surface.borderStrong],
		[R.ink, PMW.surface.fg],
		[R.muted, PMW.surface.muted],
		[R.faint, PMW.surface.muted], // panel titles and caps eyebrows sit on panels: muted keeps WCAG ≥ 4.5
		// Semantic strokes and fills -> the theme's badge and tint tokens
		[R.code.stroke, PMW.badge.blue],
		[R.code.fill, PMW.tint.blue],
		[R.storage.stroke, PMW.badge.cyan],
		[R.storage.fill, PMW.tint.cyan],
		[R.value.stroke, PMW.badge.violet],
		[R.value.fill, PMW.tint.violet],
		[R.control.stroke, PMW.badge.yellow],
		[R.control.fill, PMW.tint.yellow],
		[R.effect.stroke, PMW.badge.green],
		[R.effect.fill, PMW.tint.green],
		[R.error.stroke, PMW.badge.coral],
		[R.error.fill, PMW.tint.coral],
	];
	for (const [from, to] of colorMap) {
		svg = svg.replaceAll(from, to);
	}

	// 3. Panels: hairline frame plus a 3-cell logo pip in the top-right corner of each panel.
	svg = svg.replace(
		/<g data-kind="panel" data-x="([\d.]+)" data-y="([\d.]+)" data-w="([\d.]+)" data-h="([\d.]+)"><rect ([^>]*?)stroke="[^"]*"\/>/g,
		(_all, x: string, y: string, w: string, h: string, rest: string) => {
			const right = Number(x) + Number(w);
			const top = Number(y);
			const pip = [LOGO.light.coral, LOGO.light.blue, LOGO.light.yellow]
				.map((f, i) => `<rect x="${right - 26 + i * 6}" y="${top + 4}" width="5" height="5" rx="0.8" fill="${f}"/>`)
				.join("");
			return `<g data-kind="panel" data-x="${x}" data-y="${y}" data-w="${w}" data-h="${h}"><rect ${rest}stroke="${PMW.surface.border}"/>${pip}`;
		},
	);

	// 4. Nodes: semantic top accent bar (inside the frame, clear of the title) after the frame rect.
	svg = svg.replace(
		/(<g id="[^"]*" data-kind="node" data-role="[^"]*" data-x="([\d.]+)" data-y="([\d.]+)" data-w="([\d.]+)" data-h="[\d.]+"><rect [^>]*?stroke="([^"]*)"\/>)/g,
		(_all, head: string, x: string, y: string, w: string, stroke: string) =>
			`${head}<rect x="${Number(x) + 6}" y="${Number(y) + 0.6}" width="${Number(w) - 12}" height="3" rx="1.2" fill="${stroke}"/>`,
	);

	// 5. Tables: hairline cell rules, a strong header rule and a strong closing rule.
	svg = svg.replace(
		/(<g data-kind="cell" [^>]*><rect [^>]*?)stroke="[^"]*"\/>/g,
		`$1stroke="${PMW.surface.border}"/>`,
	);
	svg = svg.replace(
		/<g data-kind="table" data-x="([\d.]+)" data-y="([\d.]+)" data-w="([\d.]+)" data-h="([\d.]+)">((?:<g data-kind="cell" [^>]*><rect [^>]*\/><text [^>]*>[^<]*<\/text><\/g>)+)<\/g>/g,
		(_all, x: string, y: string, w: string, h: string, inner: string) => {
			const x0 = Number(x);
			const x1 = x0 + Number(w);
			const y0 = Number(y);
			const y1 = y0 + Number(h);
			return `<g data-kind="table" data-x="${x}" data-y="${y}" data-w="${w}" data-h="${h}">${inner}<path d="M${x0} ${y0}H${x1}M${x0} ${y0 + 36}H${x1}M${x0} ${y1}H${x1}" stroke="${PMW.surface.borderStrong}" stroke-width="1.4"/></g>`;
		},
	);

	// 7. Edge label chips: rounded hairline tags.
	svg = svg.replace(
		/(<g data-kind="edge-label" [^>]*><rect [^>]*?)rx="0" fill="([^"]*)" stroke="none"\/>/g,
		`$1rx="3" fill="$2" stroke="${PMW.surface.border}"/>`,
	);

	// 8. Root: scoped style, blueprint corner crosshairs and a multi-colour registration pip (logo triad + tier).
	svg = svg.replace(/^<svg /, '<svg data-pmw-scene="" ');
	svg = svg.replace(/(<desc id="[^"]*">[\s\S]*?<\/desc>)/, `$1${sceneStyle()}`);
	const wMatch = /\bwidth="(\d+)"/.exec(svg);
	const hMatch = /\bheight="(\d+)"/.exec(svg);
	if (wMatch && hMatch) {
		const w = Number(wMatch[1]);
		const h = Number(hMatch[1]);
		const pipColours = [LOGO.light.coral, LOGO.light.blue, LOGO.light.yellow, partTierColor];
		const pip = pipColours
			.map((f, i) => `<rect x="${w - 30 + i * 5.8 - 5.8 * 2}" y="8" width="4.8" height="4.8" rx="0.8" fill="${f}"/>`)
			.join("");
		const marks = `<g fill="none" stroke="${PMW.light.frame}" stroke-width="1.3" stroke-linecap="round"><path d="M2 8V2H8M${w - 2} 8V2H${w - 8}M2 ${h - 8}V${h - 2}H8M${w - 2} ${h - 8}V${h - 2}H${w - 8}"/></g><g>${pip}</g>`;
		svg = svg.replace(/<\/svg>$/, `${marks}</svg>`);
	}
	return svg;
}

/** Stage print artwork and scenes; return only the decorative assets used on the web. */
export async function stageBookGraphics(root: string, structure: Structure) {
	const decorations = new Map<string, string>([["cover-plate.svg", renderCoverBackdropSvg()]]);
	const sep = (name: string, colours: string[], scheme: "light" | "dark") => {
		const logo = LOGO[scheme];
		const surface = scheme === "dark" ? PMW.darkSurface : PMW.surface;
		decorations.set(
			name,
			renderBlockSeparatorSvg(
				[logo.coral, logo.blue, logo.yellow, ...colours],
				surface.borderStrong,
				PMW[scheme].frame,
			),
		);
	};
	decorations.set(
		"sep-cover.svg",
		renderBlockSeparatorSvg(
			[PLATE.logo.coral, PLATE.logo.blue, PLATE.logo.yellow, PLATE.hues.cyan, PLATE.hues.green, PLATE.hues.violet],
			PLATE.surface.border,
			PLATE.hues.frame,
		),
	);
	for (const scheme of ["light", "dark"] as const) {
		const suffix = scheme === "dark" ? "-dark" : "";
		const { coral, blue, yellow } = LOGO[scheme];
		decorations.set(
			`pip-logo${suffix}.svg`,
			`<svg xmlns="http://www.w3.org/2000/svg" width="17" height="5" viewBox="0 0 17 5" fill="none">${[coral, blue, yellow].map((f, i) => `<rect x="${i * 6}" y="0" width="5" height="5" rx="0.8" fill="${f}"/>`).join("")}</svg>\n`,
		);
		decorations.set(`sep-foot${suffix}.svg`, renderFooterSeparatorSvg(scheme === "dark"));
		sep(`sep-neutral${suffix}.svg`, [PMW[scheme].cyan], scheme);
		for (const part of structure.parts) {
			const t = partTheme(part.index);
			const [primary, secondary] = scheme === "dark" ? [t.darkPrimary, t.darkSecondary] : [t.primary, t.secondary];
			sep(`sep-sec-${part.index}${suffix}.svg`, [primary, secondary], scheme);
			decorations.set(`pip-${part.index}${suffix}.svg`, renderPartPipSvg(primary, secondary, PMW[scheme].frame));
		}
	}
	for (const part of structure.parts) {
		decorations.set(`part-bg-${part.index}.svg`, renderPartBackdropSvg(part.index, structure.parts.length, part.art));
		decorations.set(`sep-part-${part.index}.svg`, renderDarkBlockSeparatorSvg(part.index));
	}
	await mkdir(join(root, "diagrams"), { recursive: true });
	for (const [name, svg] of decorations) await Bun.write(join(root, "diagrams", name), svg);
	for (const side of ["left", "right"] as const) {
		for (const variant of [0, 1] as const)
			await Bun.write(join(root, "diagrams", `edge-${side}-${variant}.svg`), renderPageEdgeSvg(side, variant));
	}
	for (const figure of structure.figures) {
		const scene: Scene = await Bun.file(join(root, figure.src)).json();
		await Bun.write(
			join(root, figureOutput(figure.src)),
			restyleSceneSvg(renderDiagram(scene), partTheme(figure.part).primary),
		);
	}
	return decorations;
}
