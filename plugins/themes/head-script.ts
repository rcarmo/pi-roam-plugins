// Synchronous `<head>` script (`PageHeadScripts`) that applies the remembered palette,
// explicit light/dark scheme, table stripes, theme colour, and cached custom properties before first paint.

import { THEME_IDS } from "./catalogue.ts";
import {
	MAX_REMEMBERED_CHARS,
	REMEMBERED_KEY,
	REMEMBERED_KEYS,
	REMEMBERED_VALUE,
	THEMES_META_ATTR,
} from "./remembered.ts";

export const THEME_HEAD_SCRIPT = `(() => {
	let raw;
	try {
		raw = localStorage.getItem(${JSON.stringify(REMEMBERED_KEY)});
	} catch {
		return;
	}
	if (!raw || raw.length > ${MAX_REMEMBERED_CHARS}) return;
	let state;
	try {
		state = JSON.parse(raw);
	} catch {
		return;
	}
	if (!state || typeof state !== "object") return;
	const root = document.documentElement;
	root.toggleAttribute("data-rcarmo-striped-tables", state.stripedTables === true);
	if (typeof state.palette === "string" && state.palette !== "default" && ${JSON.stringify(THEME_IDS)}.includes(state.palette)) {
		root.dataset.piTheme = state.palette;
	}
	if (state.explicitScheme === "light" || state.explicitScheme === "dark") {
		root.dataset.colorScheme = state.explicitScheme;
	}
	if (typeof state.themeColor === "string" && /^#[0-9a-fA-F]{6}$/.test(state.themeColor)) {
		const attr = ${JSON.stringify(THEMES_META_ATTR)};
		const existing = document.head.querySelector("meta[" + attr + "]");
		const meta = existing ?? document.createElement("meta");
		meta.name = "theme-color";
		meta.content = state.themeColor;
		if (!existing) {
			meta.setAttribute(attr, "");
			document.head.prepend(meta);
		}
	}
	if (state.vars && typeof state.vars === "object") {
		const accepted = ${REMEMBERED_VALUE.toString()};
		for (const key of ${JSON.stringify(REMEMBERED_KEYS)}) {
			const val = state.vars[key];
			if (typeof val === "string" && val.length <= 120 && accepted.test(val)) {
				root.style.setProperty(key, val);
			}
		}
	}
})();`;
