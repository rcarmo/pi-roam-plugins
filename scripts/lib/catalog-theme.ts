import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Pi Roam's primitive font tokens. The UI uses Sans, while prose keeps Serif.
export const CATALOG_FONTS = {
	serif: '"Niphra Serif", "Niphra Serif Fallback", Georgia, serif',
	sans: '"Niphra Sans", "Helvetica Neue", Arial, sans-serif',
	mono: '"Niphra Mono", "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, monospace',
} as const;

export const NIPHRA_ROOT = dirname(fileURLToPath(import.meta.resolve("@earendil-works/elanor-fonts/niphra-serif.css")));

/** Publish the original WOFF2 files and OFL notices from the pinned Pi Roam font package. */
export function publishCatalogFonts(assets: string): string {
	const { version } = JSON.parse(readFileSync(join(NIPHRA_ROOT, "package.json"), "utf8")) as { version: string };
	const folder = `fonts/niphra-${version}`;
	const out = join(assets, folder);
	mkdirSync(out, { recursive: true });
	cpSync(join(NIPHRA_ROOT, "files"), join(out, "files"), {
		recursive: true,
		filter: (src) => src === join(NIPHRA_ROOT, "files") || /[/\\]Niphra[^/\\]+\.woff2$/u.test(src),
	});
	cpSync(join(NIPHRA_ROOT, "licenses"), join(out, "licenses"), {
		recursive: true,
		filter: (src) => src === join(NIPHRA_ROOT, "licenses") || /[/\\]niphra-[^/\\]+\.txt$/u.test(src),
	});
	return ["serif", "sans", "mono"]
		.map((family) =>
			readFileSync(join(NIPHRA_ROOT, `niphra-${family}.css`), "utf8").replaceAll(
				"url('./files/",
				`url('./${folder}/files/`,
			),
		)
		.join("\n");
}

export const CATALOG_COLOURS = {
	light: { surface: "#f4f4f0", card: "#ffffff", border: "#e3e3de", fg: "#171716", muted: "#575752" },
	dark: { surface: "#1d1d1c", card: "#20201f", border: "#2e2e2c", fg: "#f2f2ee", muted: "#a8a8a2" },
} as const;
