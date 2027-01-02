// Pure state and logic for editable theme Things (`rcarmo.themes.theme`, issue #436).
//
// A theme Thing stores tokens, never CSS: every colour is `#rrggbb`, syntax and
// terminal maps use fixed role vocabularies, and derivation (`derive.ts`) stays
// the single path from a palette to `--semantic-color-*` properties. Everything
// in this module is facet-neutral so server, web, worker and tests share it.

import {
	resolveThemePreset,
	THEME_IDS,
	type ThemeId,
	type ThemeMode,
	type ThemePalette,
	type ThemePreset,
	WEB_THEME_PRESETS,
} from "./catalogue.ts";
import { completeSyntaxPalette, deriveSemanticVariables, mixHex, SYNTAX_ROLES, themeContrast } from "./derive.ts";

import { convertVSCodeTheme, parseThemeJsonc } from "./vscode-theme.ts";

export { SYNTAX_ROLES };
export type { SyntaxRole } from "./derive.ts";

/** Fixed ANSI vocabulary for the terminal token group. */
export const TERMINAL_ROLES = [
	"black",
	"bright-black",
	"red",
	"bright-red",
	"green",
	"bright-green",
	"yellow",
	"bright-yellow",
	"blue",
	"bright-blue",
	"magenta",
	"bright-magenta",
	"cyan",
	"bright-cyan",
	"white",
	"bright-white",
] as const;
export type TerminalRole = (typeof TERMINAL_ROLES)[number];

/** The only colour shape a theme Thing may store. */
export const HEX_COLOUR = /^#[0-9a-f]{6}$/;
export const isHexColour = (value: unknown): value is string => typeof value === "string" && HEX_COLOUR.test(value);

/** A complete, editable palette: every token present, every value `#rrggbb`. */
export type EditablePalette = {
	bgPrimary: string;
	bgSecondary: string;
	bgHover: string;
	textPrimary: string;
	textSecondary: string;
	borderColor: string;
	accent: string;
	accentHover: string;
	danger: string;
	success: string;
	warning: string;
	codeBackground: string;
	codeForeground: string;
	syntax: Record<string, string>;
	terminal: Record<string, string>;
	monochrome: boolean;
};

/** Scalar (non-map) colour tokens of an editable palette. */
export const PALETTE_TOKENS = [
	"bgPrimary",
	"bgSecondary",
	"bgHover",
	"textPrimary",
	"textSecondary",
	"borderColor",
	"accent",
	"accentHover",
	"danger",
	"success",
	"warning",
	"codeBackground",
	"codeForeground",
] as const;
export type PaletteToken = (typeof PALETTE_TOKENS)[number];

export type ThemeThingMode = ThemeMode | "auto";

/**
 * Stored theme Thing state, version 1. `base` is the built-in it was duplicated
 * from (`""` = from scratch / imported), kept only for reset and diff: base
 * inheritance is copy-on-duplicate, so a plugin upgrade never mutates a theme.
 * `stripedTables: null` follows the person's own preference. The server
 * projects the folder choice into `active` and includes switches in `revision`.
 */
export type ThemeThingState = {
	base: string;
	mode: ThemeThingMode;
	light: EditablePalette | null;
	dark: EditablePalette | null;
	glow: boolean;
	stripedTables: boolean | null;
	active: boolean;
	revision: number;
	updatedAt: number;
};

/** What agents may learn about a folder theme: name is on the list row; this is the rest. */
export type ThemeSummary = {
	mode: ThemeThingMode;
	active: boolean;
};

export const MAX_THEME_IMPORT_CHARS = 64 * 1024;
export const MAX_THEME_NAME_CHARS = 200;

// --- Colour helpers -----------------------------------------------------------

function channels(hex: string): [number, number, number] {
	return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}
function toHex(rgb: readonly [number, number, number]): string {
	return `#${rgb
		.map((c) =>
			Math.round(Math.max(0, Math.min(255, c)))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

/**
 * Reduce a built-in catalogue colour to `#rrggbb`. The catalogue contains one
 * `#rrggbbaa` value; alpha is composited over `over` so the duplicate looks
 * like the original. Anything else is refused (returns `null`): this is only
 * for trusted catalogue data, never for import — import is strict.
 */
export function catalogueColour(value: string, over: string): string | null {
	const lower = value.trim().toLowerCase();
	if (HEX_COLOUR.test(lower)) return lower;
	const alpha = /^#([0-9a-f]{6})([0-9a-f]{2})$/.exec(lower);
	if (alpha !== null && isHexColour(over)) {
		const a = parseInt(alpha[2]!, 16) / 255;
		return mixHex(over, `#${alpha[1]}`, a);
	}
	return null;
}

/** Fill every optional token of a catalogue palette using derivation's own fallbacks. */
export function materialisePalette(palette: ThemePalette, mode: ThemeMode): EditablePalette {
	const bgPrimary = catalogueColour(palette.bgPrimary, mode === "dark" ? "#000000" : "#ffffff") ?? "#000000";
	const bgSecondary = catalogueColour(palette.bgSecondary, bgPrimary) ?? bgPrimary;
	const codeBackground = catalogueColour(palette.codeBackground ?? bgSecondary, bgPrimary) ?? bgSecondary;
	const pick = (value: string | undefined, fallback: string): string =>
		(value !== undefined ? catalogueColour(value, codeBackground) : null) ?? fallback;
	const textPrimary = pick(palette.textPrimary, mode === "dark" ? "#ffffff" : "#000000");
	const accent = pick(palette.accent, textPrimary);
	const syntaxComplete = completeSyntaxPalette(palette.syntax, palette.codeForeground ?? textPrimary);
	const syntax: Record<string, string> = {};
	for (const role of SYNTAX_ROLES) syntax[role] = pick(syntaxComplete[role], textPrimary);
	const terminalSeed: Record<string, string> = {
		black: mode === "dark" ? bgSecondary : textPrimary,
		"bright-black": pick(palette.textSecondary, textPrimary),
		red: pick(palette.danger, textPrimary),
		"bright-red": pick(palette.danger, textPrimary),
		green: pick(palette.success, textPrimary),
		"bright-green": pick(palette.success, textPrimary),
		yellow: pick(palette.warning, "#f0b429"),
		"bright-yellow": pick(palette.warning, "#f0b429"),
		blue: accent,
		"bright-blue": accent,
		magenta: syntax.keyword ?? accent,
		"bright-magenta": syntax.keyword ?? accent,
		cyan: syntax.type ?? accent,
		"bright-cyan": syntax.type ?? accent,
		white: mode === "dark" ? textPrimary : bgSecondary,
		"bright-white": mode === "dark" ? "#ffffff" : bgPrimary,
	};
	const terminal: Record<string, string> = {};
	for (const role of TERMINAL_ROLES) terminal[role] = pick(palette.terminal?.[role], terminalSeed[role]!);
	return {
		bgPrimary,
		bgSecondary,
		bgHover: pick(palette.bgHover, mixHex(bgSecondary, mode === "dark" ? "#ffffff" : "#000000", 0.06)),
		textPrimary,
		textSecondary: pick(palette.textSecondary, textPrimary),
		borderColor: pick(palette.borderColor, bgSecondary),
		accent,
		accentHover: pick(palette.accentHover, mixHex(accent, mode === "dark" ? "#ffffff" : "#000000", 0.1)),
		danger: pick(palette.danger, textPrimary),
		success: pick(palette.success, textPrimary),
		warning: pick(palette.warning, "#f0b429"),
		codeBackground,
		codeForeground: pick(palette.codeForeground, textPrimary),
		syntax,
		terminal,
		monochrome: palette.monochrome === true,
	};
}

/** A fresh, inactive theme state copied from a built-in preset. */
export function themeStateFromPreset(preset: ThemePreset): ThemeThingState {
	return {
		base: preset.id,
		mode: preset.mode,
		light: preset.light ? materialisePalette(preset.light, "light") : null,
		dark: preset.dark ? materialisePalette(preset.dark, "dark") : null,
		glow: preset.glow === true,
		stripedTables: null,
		active: false,
		revision: 0,
		updatedAt: 0,
	};
}

export function themeStateFromBase(base: string): ThemeThingState {
	const preset = WEB_THEME_PRESETS.find((p) => p.id === base) ?? resolveThemePreset("default");
	return themeStateFromPreset(preset);
}

/** The state a theme Thing made with no input starts from: Default, auto, inactive. */
export const defaultThemeState = (): ThemeThingState => themeStateFromBase("default");

// --- Validation (explicit reconstruction) --------------------------------------
//
// Turnstile discipline: reconstruct field by field from fixed vocabularies,
// drop and report unknown fields, refuse anything malformed, fail closed on
// data from a newer version. Input keys are never assigned dynamically, so
// `__proto__`/`constructor` payloads are inert dropped fields.

export type Validation =
	| { readonly ok: true; readonly state: ThemeThingState; readonly dropped: readonly string[] }
	| {
			readonly ok: false;
			readonly error: string;
			readonly dropped: readonly string[];
	  };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

function validatePalette(value: unknown, path: string, dropped: string[]): EditablePalette | string {
	if (!isRecord(value)) return `${path} must be an object`;
	const known = new Set<string>([...PALETTE_TOKENS, "syntax", "terminal", "monochrome"]);
	for (const key of Object.keys(value)) if (!known.has(key)) dropped.push(`${path}.${key}`);
	const out = {} as EditablePalette;
	for (const token of PALETTE_TOKENS) {
		const colour = value[token];
		if (!isHexColour(colour)) return `${path}.${token} must be a #rrggbb colour`;
		out[token] = colour;
	}
	for (const [group, roles] of [
		["syntax", SYNTAX_ROLES],
		["terminal", TERMINAL_ROLES],
	] as const) {
		const map = value[group];
		if (!isRecord(map)) return `${path}.${group} must be an object`;
		const roleSet = new Set<string>(roles);
		for (const key of Object.keys(map)) if (!roleSet.has(key)) dropped.push(`${path}.${group}.${key}`);
		const rebuilt: Record<string, string> = {};
		for (const role of roles) {
			const colour = map[role];
			if (!isHexColour(colour)) return `${path}.${group}.${role} must be a #rrggbb colour`;
			rebuilt[role] = colour;
		}
		out[group] = rebuilt;
	}
	if (typeof value.monochrome !== "boolean") return `${path}.monochrome must be a boolean`;
	out.monochrome = value.monochrome;
	return out;
}

/** Validate and reconstruct a theme state; unknown fields are dropped and reported. */
export function validateThemeState(value: unknown): Validation {
	const dropped: string[] = [];
	const fail = (error: string): Validation => ({ ok: false, error, dropped });
	if (!isRecord(value)) return fail("theme must be an object");
	const known = new Set(["base", "mode", "light", "dark", "glow", "stripedTables", "active", "revision", "updatedAt"]);
	for (const key of Object.keys(value)) if (!known.has(key)) dropped.push(key);
	if (typeof value.base !== "string" || value.base.length > 64) return fail("base must be a short string");
	if (value.base !== "" && !(THEME_IDS as readonly string[]).includes(value.base)) {
		return fail(`base "${value.base}" is not a built-in palette`);
	}
	if (value.mode !== "light" && value.mode !== "dark" && value.mode !== "auto") {
		return fail("mode must be light, dark or auto");
	}
	const light = value.light === null ? null : validatePalette(value.light, "light", dropped);
	if (typeof light === "string") return fail(light);
	const dark = value.dark === null ? null : validatePalette(value.dark, "dark", dropped);
	if (typeof dark === "string") return fail(dark);
	if (value.mode === "light" && light === null) return fail("a light theme needs a light palette");
	if (value.mode === "dark" && dark === null) return fail("a dark theme needs a dark palette");
	if (value.mode === "auto" && (light === null || dark === null)) {
		return fail("an auto theme needs both light and dark palettes");
	}
	if (typeof value.glow !== "boolean") return fail("glow must be a boolean");
	if (value.stripedTables !== null && typeof value.stripedTables !== "boolean") {
		return fail("stripedTables must be true, false or null");
	}
	if (typeof value.active !== "boolean") return fail("active must be a boolean");
	if (typeof value.revision !== "number" || !Number.isInteger(value.revision) || value.revision < 0) {
		return fail("revision must be a non-negative integer");
	}
	if (typeof value.updatedAt !== "number" || !Number.isInteger(value.updatedAt) || value.updatedAt < 0) {
		return fail("updatedAt must be a non-negative integer");
	}
	return {
		ok: true,
		dropped,
		state: {
			base: value.base,
			mode: value.mode,
			light,
			dark,
			glow: value.glow,
			stripedTables: value.stripedTables,
			active: value.active,
			revision: value.revision,
			updatedAt: value.updatedAt,
		},
	};
}

/**
 * Stored-state migration. Version 1 is current; its step reconstructs
 * explicitly (dropping unknown fields) so nothing unchecked reaches the new
 * document. Any other stored version — older unknown or newer — fails closed:
 * never edit a shipped step, add one per version when v2 lands.
 */
export function migrateThemeState(value: unknown, from: number): ThemeThingState {
	if (from !== 1) throw new Error(`Unrecognised theme state version ${from}`);
	const result = validateThemeState(value);
	if (!result.ok) throw new Error(`Unrecognised theme state: ${result.error}`);
	return result.state;
}

// --- Token groups, diff and reset ----------------------------------------------

export interface TokenGroup {
	readonly id: string;
	readonly label: string;
	readonly tokens: readonly PaletteToken[];
	readonly map?: "syntax" | "terminal";
	readonly collapsed: boolean;
}

export const TOKEN_GROUPS: readonly TokenGroup[] = [
	{
		id: "surfaces",
		label: "Surfaces",
		tokens: ["bgPrimary", "bgSecondary", "bgHover", "borderColor"],
		collapsed: false,
	},
	{ id: "text", label: "Text", tokens: ["textPrimary", "textSecondary"], collapsed: false },
	{ id: "accent", label: "Accent", tokens: ["accent", "accentHover"], collapsed: false },
	{ id: "status", label: "Status", tokens: ["danger", "success", "warning"], collapsed: false },
	{ id: "code", label: "Code", tokens: ["codeBackground", "codeForeground"], collapsed: false },
	{ id: "syntax", label: "Syntax", tokens: [], map: "syntax", collapsed: true },
	{ id: "terminal", label: "Terminal", tokens: [], map: "terminal", collapsed: true },
];

export const TOKEN_LABELS: Record<string, string> = {
	bgPrimary: "Background",
	bgSecondary: "Surface",
	bgHover: "Surface hover",
	borderColor: "Border",
	textPrimary: "Primary text",
	textSecondary: "Secondary text",
	accent: "Accent",
	accentHover: "Accent hover",
	danger: "Danger",
	success: "Success",
	warning: "Warning",
	codeBackground: "Code background",
	codeForeground: "Code foreground",
};

/** Every editable colour path of a palette, e.g. `accent`, `syntax.keyword`. */
export function palettePaths(): string[] {
	return [
		...PALETTE_TOKENS,
		...SYNTAX_ROLES.map((role) => `syntax.${role}`),
		...TERMINAL_ROLES.map((role) => `terminal.${role}`),
	];
}

export function paletteColour(palette: EditablePalette, path: string): string {
	const dot = path.indexOf(".");
	if (dot === -1) return palette[path as PaletteToken];
	const group = path.slice(0, dot) as "syntax" | "terminal";
	return palette[group][path.slice(dot + 1)] ?? "#000000";
}

export function withPaletteColour(palette: EditablePalette, path: string, colour: string): EditablePalette {
	const dot = path.indexOf(".");
	if (dot === -1) return { ...palette, [path]: colour };
	const group = path.slice(0, dot) as "syntax" | "terminal";
	return { ...palette, [group]: { ...palette[group], [path.slice(dot + 1)]: colour } };
}

/** Paths whose colour differs from the base built-in's materialised palette. */
export function diffPaths(state: ThemeThingState, variant: ThemeMode): string[] {
	const palette = variant === "light" ? state.light : state.dark;
	if (palette === null || state.base === "") return [];
	const base = themeStateFromBase(state.base);
	const basePalette = variant === "light" ? base.light : base.dark;
	if (basePalette === null) return palettePaths();
	return palettePaths().filter((path) => paletteColour(palette, path) !== paletteColour(basePalette, path));
}

export function resetPalettePaths(
	state: ThemeThingState,
	variant: ThemeMode,
	paths: readonly string[],
): ThemeThingState {
	const palette = variant === "light" ? state.light : state.dark;
	if (palette === null || state.base === "") return state;
	const base = themeStateFromBase(state.base);
	const basePalette = variant === "light" ? base.light : base.dark;
	if (basePalette === null) return state;
	let next = palette;
	for (const path of paths) next = withPaletteColour(next, path, paletteColour(basePalette, path));
	return variant === "light" ? { ...state, light: next } : { ...state, dark: next };
}

// --- Derive a variant -----------------------------------------------------------

function rgbToHsl([r, g, b]: [number, number, number]): [number, number, number] {
	const [rn, gn, bn] = [r / 255, g / 255, b / 255];
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
	return [h / 6, s, l];
}
function hslToRgb([h, s, l]: [number, number, number]): [number, number, number] {
	if (s === 0) return [l * 255, l * 255, l * 255];
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	const hue = (t: number) => {
		let x = t;
		if (x < 0) x += 1;
		if (x > 1) x -= 1;
		if (x < 1 / 6) return p + (q - p) * 6 * x;
		if (x < 1 / 2) return q;
		if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
		return p;
	};
	return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255];
}

/**
 * Derive the opposite variant by inverting HSL lightness (hue kept, saturation
 * eased toward the middle so neon light colours do not clip). Explicit editor
 * action only — never applied silently.
 */
export function deriveVariant(palette: EditablePalette): EditablePalette {
	const flip = (hex: string): string => {
		const [h, s, l] = rgbToHsl(channels(hex));
		return toHex(hslToRgb([h, s * 0.92, 1 - l]));
	};
	const out = { ...palette, syntax: {}, terminal: {} } as EditablePalette;
	for (const token of PALETTE_TOKENS) out[token] = flip(palette[token]);
	for (const role of SYNTAX_ROLES) out.syntax[role] = flip(palette.syntax[role]!);
	for (const role of TERMINAL_ROLES) out.terminal[role] = flip(palette.terminal[role]!);
	return out;
}

// --- Contrast (WCAG + APCA) ------------------------------------------------------
//
// APCA 0.1.9 constants ported from `scripts/lib/apca.ts` (#296/#361 anchors:
// Lc 75 body/secondary, Lc 60 labels/badges, Lc 24 non-text; black on white
// Lc 106.0, white on black Lc -107.9). Warnings only — derivation already
// lifts UI text to WCAG 4.5:1.

const APCA = {
	trc: 2.4,
	sr: 0.2126729,
	sg: 0.7151522,
	sb: 0.072175,
	normBg: 0.56,
	normTxt: 0.57,
	revTxt: 0.62,
	revBg: 0.65,
	blkThrs: 0.022,
	// biome-ignore lint/suspicious/noApproximativeNumericConstant: published APCA 0.1.9 constant
	blkClmp: 1.414,
	scale: 1.14,
	offset: 0.027,
	deltaYMin: 0.0005,
	loClip: 0.1,
} as const;

function apcaY(hex: string): number {
	const [r, g, b] = channels(hex);
	let y = APCA.sr * (r / 255) ** APCA.trc + APCA.sg * (g / 255) ** APCA.trc + APCA.sb * (b / 255) ** APCA.trc;
	if (y < APCA.blkThrs) y += (APCA.blkThrs - y) ** APCA.blkClmp;
	return y;
}

/** Signed APCA Lc for `text` on `background` (both `#rrggbb`). */
export function apcaLc(text: string, background: string): number {
	const txtY = apcaY(text);
	const bgY = apcaY(background);
	if (Math.abs(bgY - txtY) < APCA.deltaYMin) return 0;
	if (bgY > txtY) {
		const sapc = (bgY ** APCA.normBg - txtY ** APCA.normTxt) * APCA.scale;
		return sapc < APCA.loClip ? 0 : (sapc - APCA.offset) * 100;
	}
	const sapc = (bgY ** APCA.revBg - txtY ** APCA.revTxt) * APCA.scale;
	return sapc > -APCA.loClip ? 0 : (sapc + APCA.offset) * 100;
}

export interface ContrastPair {
	readonly label: string;
	readonly foreground: string;
	/** The colour derivation will actually paint, when it lifts the authored one. */
	readonly derivedForeground: string;
	readonly background: string;
	readonly wcag: number;
	readonly derivedWcag: number;
	readonly lc: number;
	readonly derivedLc: number;
	/** APCA target: 75 body, 60 labels, 24 non-text. */
	readonly targetLc: number;
	readonly warn: boolean;
}

/** Contrast readouts for a palette variant, authored vs derived. */
export function contrastPairs(palette: EditablePalette, mode: ThemeMode): ContrastPair[] {
	const vars = deriveSemanticVariables(palette, mode);
	const pair = (
		label: string,
		foreground: string,
		derivedForeground: string,
		background: string,
		targetLc: number,
	): ContrastPair => {
		const lc = apcaLc(foreground, background);
		const derivedLc = apcaLc(derivedForeground, background);
		return {
			label,
			foreground,
			derivedForeground,
			background,
			wcag: themeContrast(foreground, background),
			derivedWcag: themeContrast(derivedForeground, background),
			lc,
			derivedLc,
			targetLc,
			warn: Math.abs(derivedLc) < targetLc,
		};
	};
	const derivedText = vars["--semantic-color-text-primary"] ?? palette.textPrimary;
	const derivedSecondary = vars["--semantic-color-text-secondary"] ?? palette.textSecondary;
	const derivedLink = vars["--semantic-color-text-link"] ?? palette.accent;
	return [
		pair("Primary text on background", palette.textPrimary, derivedText, palette.bgPrimary, 75),
		pair("Primary text on surface", palette.textPrimary, derivedText, palette.bgSecondary, 75),
		pair("Secondary text on background", palette.textSecondary, derivedSecondary, palette.bgPrimary, 75),
		pair("Accent link on background", palette.accent, derivedLink, palette.bgPrimary, 75),
		pair("Code text on code background", palette.codeForeground, palette.codeForeground, palette.codeBackground, 75),
		pair("Border on background", palette.borderColor, palette.borderColor, palette.bgPrimary, 24),
		pair(
			"Danger on background",
			palette.danger,
			vars["--semantic-color-text-negative"] ?? palette.danger,
			palette.bgPrimary,
			60,
		),
		pair(
			"Success on background",
			palette.success,
			vars["--semantic-color-text-positive"] ?? palette.success,
			palette.bgPrimary,
			60,
		),
	];
}

// --- Assignment resolution ---------------------------------------------------------

/** One candidate row as the apply component (or a test tree) sees it. */
export interface ThemeCandidate {
	readonly thing: string;
	readonly name: string;
	/** Depth of the home folder on the path to here; nearest is highest. */
	readonly level: number;
	readonly hidden: boolean;
	readonly letIn: boolean;
	readonly archived?: boolean;
	readonly state: ThemeThingState | null;
}

/**
 * Nearest-ancestor resolution: the active, let-in, not-hidden, not-archived
 * theme at the greatest level wins. Use a stable ID for ties while the page
 * receives updates to separate holds. Saving colours never changes precedence.
 */
export function resolveFolderTheme(candidates: readonly ThemeCandidate[]): ThemeCandidate | null {
	const eligible = candidates.filter(
		(c) => c.letIn && !c.hidden && c.archived !== true && c.state !== null && c.state.active,
	);
	if (eligible.length === 0) return null;
	return [...eligible].sort((a, b) => b.level - a.level || (a.thing < b.thing ? -1 : a.thing > b.thing ? 1 : 0))[0]!;
}

// --- Export / import -----------------------------------------------------------------

/** Plain-JSON export. Activation and revision never travel: import never auto-activates. */
export function exportTheme(state: ThemeThingState, name: string): string {
	return `${JSON.stringify(
		{
			kind: "rcarmo.themes.theme",
			version: 1,
			name: name.slice(0, MAX_THEME_NAME_CHARS),
			theme: {
				base: state.base,
				mode: state.mode,
				light: state.light,
				dark: state.dark,
				glow: state.glow,
				stripedTables: state.stripedTables,
			},
		},
		null,
		2,
	)}\n`;
}

export type ImportRefusal = "size" | "json" | "external" | "vscode-colours" | "native-format" | "native-state";

export type ImportResult =
	| {
			readonly ok: true;
			readonly state: ThemeThingState;
			readonly name: string;
			readonly dropped: readonly string[];
	  }
	| {
			readonly ok: false;
			readonly error: string;
			readonly reason: ImportRefusal;
			readonly dropped: readonly string[];
	  };

/**
 * Import plain JSON (an export envelope, or a bare theme object). Size-capped,
 * strictly `#rrggbb`, fixed vocabularies, unknown fields dropped with a
 * report. Also maps a self-contained VS Code JSON/JSONC colour theme. The result is always inactive.
 */
export function importTheme(text: string): ImportResult {
	if (text.length > MAX_THEME_IMPORT_CHARS) {
		return { ok: false, reason: "size", error: `import is over ${MAX_THEME_IMPORT_CHARS} characters`, dropped: [] };
	}
	let parsed: unknown;
	let jsonc = false;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = parseThemeJsonc(text);
		jsonc = true;
	}
	if (
		isRecord(parsed) &&
		!("kind" in parsed || "theme" in parsed || "mode" in parsed) &&
		("colors" in parsed || "tokenColors" in parsed || "include" in parsed)
	) {
		const converted = convertVSCodeTheme(parsed);
		if ("error" in converted) return { ok: false, reason: converted.reason, error: converted.error, dropped: [] };
		const { mode, palette, name, dropped } = converted;
		const normalized = materialisePalette(palette, mode);
		return {
			ok: true,
			name: name.slice(0, MAX_THEME_NAME_CHARS),
			dropped,
			state: {
				base: "",
				mode,
				light: mode === "light" ? normalized : null,
				dark: mode === "dark" ? normalized : null,
				glow: false,
				stripedTables: null,
				active: false,
				revision: 0,
				updatedAt: 0,
			},
		};
	}
	if (jsonc) return { ok: false, reason: "json", error: "import is not valid JSON or a VS Code theme", dropped: [] };
	if (!isRecord(parsed)) return { ok: false, reason: "json", error: "import must be a JSON object", dropped: [] };
	const dropped: string[] = [];
	let name = "";
	let theme: unknown = parsed;
	if ("theme" in parsed || "kind" in parsed) {
		if (parsed.kind !== undefined && parsed.kind !== "rcarmo.themes.theme") {
			return { ok: false, reason: "native-format", error: "unrecognised theme export kind", dropped };
		}
		if (parsed.version !== undefined && parsed.version !== 1) {
			return { ok: false, reason: "native-format", error: "unsupported theme export version", dropped };
		}
		for (const key of Object.keys(parsed)) {
			if (!["kind", "version", "name", "theme"].includes(key)) dropped.push(key);
		}
		if (typeof parsed.name === "string") name = parsed.name.slice(0, MAX_THEME_NAME_CHARS);
		theme = parsed.theme;
	}
	if (!isRecord(theme)) return { ok: false, reason: "native-state", error: "import has no theme object", dropped };
	const result = validateThemeState({ ...theme, active: false, revision: 0, updatedAt: 0 });
	if (!result.ok)
		return { ok: false, reason: "native-state", error: result.error, dropped: [...dropped, ...result.dropped] };
	return {
		ok: true,
		name,
		dropped: [...dropped, ...result.dropped.filter((d) => !["active", "revision", "updatedAt"].includes(d))],
		state: { ...result.state, active: false, revision: 0, updatedAt: 0 },
	};
}

/** The palette a state paints in `mode`, or null when it has no such variant. */
export function paletteForMode(state: ThemeThingState, mode: ThemeMode): EditablePalette | null {
	return mode === "light" ? state.light : state.dark;
}

/** Effective light/dark for a state given the person's chrome scheme. */
export function effectiveMode(state: ThemeThingState, chromeMode: ThemeMode): ThemeMode {
	return state.mode === "auto" ? chromeMode : state.mode;
}

export type { ThemeId };
