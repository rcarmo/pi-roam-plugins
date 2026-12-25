// Browser-local remembered theme state for zero-flash first paint before Chord's WebSocket connects.

import { normaliseHexTint, resolveThemePreset, THEME_IDS, type ThemeId, type ThemeMode } from "./catalogue.ts";
import { deriveSemanticVariables } from "./derive.ts";
import { themesPlugin } from "./plugin.ts";

export const REMEMBERED_KEY = themesPlugin.id("remembered");
export const THEMES_META_ATTR = "data-rcarmo-themes-color";

export interface RememberedThemeState {
	readonly palette: ThemeId;
	readonly tint: string;
	readonly stripedTables: boolean;
	readonly explicitScheme: ThemeMode | null;
	readonly themeColor: string | null;
	readonly vars: Readonly<Record<string, string>>;
}

const VALID_IDS: ReadonlySet<string> = new Set(THEME_IDS);

// Every palette and tint uses the same fixed token vocabulary. Keep both restore paths in sync.
export const MAX_REMEMBERED_CHARS = 16 * 1024;
export const REMEMBERED_KEYS = Object.keys(deriveSemanticVariables(resolveThemePreset("dracula").dark!, "dark"));
export const REMEMBERED_VALUE =
	/^(?:#[0-9a-f]{6}(?:[0-9a-f]{2})?|rgba?\([0-9.,% /]+\)|(?:[0-9]+px ){4}rgb\([0-9.% /]+\))$/i;

function safeStorage(): Storage | undefined {
	try {
		return localStorage;
	} catch {
		return undefined;
	}
}

export function readRememberedTheme(): RememberedThemeState {
	const fallback: RememberedThemeState = {
		palette: "default",
		tint: "",
		stripedTables: false,
		explicitScheme: null,
		themeColor: null,
		vars: {},
	};
	try {
		const raw = safeStorage()?.getItem(REMEMBERED_KEY);
		if (!raw || raw.length > MAX_REMEMBERED_CHARS) return fallback;
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const palette =
			typeof parsed.palette === "string" && VALID_IDS.has(parsed.palette) ? (parsed.palette as ThemeId) : "default";
		const tint = typeof parsed.tint === "string" ? normaliseHexTint(parsed.tint) : "";
		const explicitScheme =
			parsed.explicitScheme === "light" || parsed.explicitScheme === "dark" ? parsed.explicitScheme : null;
		const themeColor =
			typeof parsed.themeColor === "string" && /^#[0-9a-f]{6}$/i.test(parsed.themeColor) ? parsed.themeColor : null;
		const vars: Record<string, string> = {};
		if (parsed.vars !== null && typeof parsed.vars === "object" && !Array.isArray(parsed.vars)) {
			for (const k of REMEMBERED_KEYS) {
				const v = (parsed.vars as Record<string, unknown>)[k];
				if (typeof v === "string" && v.length <= 120 && REMEMBERED_VALUE.test(v)) vars[k] = v;
			}
		}
		return { palette, tint, stripedTables: parsed.stripedTables === true, explicitScheme, themeColor, vars };
	} catch {
		return fallback;
	}
}

export function writeRememberedTheme(state: RememberedThemeState): void {
	try {
		if (state.palette === "default" && state.tint === "" && !state.stripedTables) {
			safeStorage()?.removeItem(REMEMBERED_KEY);
			return;
		}
		safeStorage()?.setItem(REMEMBERED_KEY, JSON.stringify(state));
	} catch {
		// Ignore quota or sandboxed-storage refusals.
	}
}
