import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkRepoIcons, validateMosaicSvg } from "./scripts/check-icons.ts";
import {
	DARK_ICON_THEME,
	ICON_ITEMS,
	LIGHT_ICON_THEME,
	renderMosaicIcon,
	renderPluginIconTsx,
} from "./scripts/generate-icons.ts";

describe("Pi Mosaic & Wire dual-theme icon specification", () => {
	test("every generated adaptive, light, and dark icon passes structural and palette rules", () => {
		const slugs = ICON_ITEMS.map((item) => item.slug);
		expect(slugs).toContain("brand");
		expect(new Set(slugs).size).toBe(slugs.length);
		for (const item of ICON_ITEMS) {
			const adaptive = renderMosaicIcon(item.slug, "adaptive");
			const light = renderMosaicIcon(item.slug, "light");
			const dark = renderMosaicIcon(item.slug, "dark");

			expect(validateMosaicSvg(adaptive, item.assetPath, "adaptive")).toEqual([]);
			expect(validateMosaicSvg(light, item.lightAssetPath, "light")).toEqual([]);
			expect(validateMosaicSvg(dark, item.darkAssetPath, "dark")).toEqual([]);

			// Light icons must explicitly have light background + dark lines
			expect(light).toContain(`fill="${LIGHT_ICON_THEME.tileBg}"`);
			expect(light).toContain(`stroke="${LIGHT_ICON_THEME.wireStroke}"`);
			expect(light).not.toContain(DARK_ICON_THEME.tileBg);

			// Dark icons must explicitly have dark background + light lines
			expect(dark).toContain(`fill="${DARK_ICON_THEME.tileBg}"`);
			expect(dark).toContain(`stroke="${DARK_ICON_THEME.wireStroke}"`);
			expect(dark).not.toContain(LIGHT_ICON_THEME.tileBg);
		}
	});

	test("rejects forbidden <defs>/id attributes, off-palette colors, and dark tiles in light scheme", () => {
		const validLight = renderMosaicIcon("sample", "light");

		const withId = validLight.replace(`<g stroke=`, `<g id="bad" stroke=`);
		expect(validateMosaicSvg(withId, "bad-id.svg", "light").some((e) => e.includes("id="))).toBe(true);

		const withOffPaletteHex = validLight.replace(LIGHT_ICON_THEME.cells.coral, "#FF00FF");
		expect(validateMosaicSvg(withOffPaletteHex, "bad-hex.svg", "light").some((e) => e.includes("#FF00FF"))).toBe(
			true,
		);

		const darkPassedAsLight = renderMosaicIcon("sample", "dark");
		expect(validateMosaicSvg(darkPassedAsLight, "wrong-scheme.svg", "light").length).toBeGreaterThan(0);
	});

	test("generates theme-adaptive React TSX icon components that omit pill outlines and corner ticks at small sizes", () => {
		const tsx = renderPluginIconTsx("sample", "SampleIcon");
		expect(tsx).toContain("export function SampleIcon");
		expect(tsx).toContain('data-sample-icon=""');
		expect(tsx).toContain('compact ? "8 8 48 48" : "0 0 64 64"');
		expect(tsx).toContain("numericSize <= 24");
		expect(tsx).toContain("--semantic-color-background-surface");
		expect(tsx).toContain("currentColor");
		expect(tsx).not.toContain("stroke-linecap=");
	});

	test("preserves the System Map component name and dedicated glyph on regeneration", () => {
		expect(renderPluginIconTsx("systemmap")).toContain("export function SystemMapIcon(");
		expect(renderMosaicIcon("systemmap")).not.toBe(renderMosaicIcon("_default"));
	});

	test.each([
		["kanban", 155, "view_column_2"],
		["mindmap", 156, "call_split"],
	] as const)(
		"keeps %s linked to its Studio spec and dedicated icons",
		(slug: "kanban" | "mindmap", issueNumber: number, roamManifestIcon: string) => {
			const item = ICON_ITEMS.find((entry) => entry.slug === slug);
			expect(item).toMatchObject({
				pluginName: `rcarmo.${slug}`,
				issueNumber,
				tierLabel: "STUDIO",
				roamManifestIcon,
			});
			for (const [scheme, path] of [
				["adaptive", item?.assetPath],
				["light", item?.lightAssetPath],
				["dark", item?.darkAssetPath],
			] as const) {
				const svg = renderMosaicIcon(slug, scheme);
				expect(svg).not.toBe(renderMosaicIcon("_default", scheme));
				expect(readFileSync(resolve(import.meta.dir, path ?? ""), "utf8")).toBe(svg);
			}
		},
	);

	test("Turnstile ships a two-pip lock tile and a monochrome native glyph", () => {
		const item = ICON_ITEMS.find((entry) => entry.slug === "turnstile");
		expect(item).toMatchObject({ pluginName: "rcarmo.turnstile", tierLabel: "INFRA", roamManifestIcon: "lock" });
		const tsx = renderPluginIconTsx("turnstile");
		expect(tsx).toContain("export function TurnstileIcon(");
		expect(tsx).toContain('viewBox={compact ? "0 0 24 24" : "0 0 64 64"}');
		expect(tsx).toMatch(/stroke=\{\s*compact\s*\? "currentColor"\s*:/);
		expect(tsx.match(/fill=\{compact \? "currentColor" :/g)).toHaveLength(2);
		expect(readFileSync(resolve(import.meta.dir, "plugins/turnstile/icon.tsx"), "utf8")).toBe(tsx);

		for (const [scheme, path] of [
			["adaptive", item?.assetPath],
			["light", item?.lightAssetPath],
			["dark", item?.darkAssetPath],
		] as const) {
			const svg = renderMosaicIcon("turnstile", scheme);
			expect(svg).not.toBe(renderMosaicIcon("keepass", scheme));
			expect(svg).toContain('<rect x="14" y="28" width="36" height="20" rx="4"/>');
			expect(svg.match(/rx="0\.8"/g)).toHaveLength(2);
			expect(readFileSync(resolve(import.meta.dir, path ?? ""), "utf8")).toBe(svg);
		}
	});

	test("repository icons and shipped plugin icons satisfy checkRepoIcons", () => {
		const repoRoot = resolve(import.meta.dir);
		expect(checkRepoIcons(repoRoot)).toEqual([]);
	});

	test("includes _default package fallback, plan checklist, isometric restic, lock keepass, subscriptions, themes, powertoys, viewer, and webterm icons", () => {
		const defaultSvg = renderMosaicIcon("_default", "light");
		const planSvg = renderMosaicIcon("plan", "light");
		const resticSvg = renderMosaicIcon("restic", "light");
		const keepassSvg = renderMosaicIcon("keepass", "light");
		const subscriptionsSvg = renderMosaicIcon("subscriptions", "light");
		const themesSvg = renderMosaicIcon("themes", "light");
		const powertoysSvg = renderMosaicIcon("powertoys", "light");
		const viewerSvg = renderMosaicIcon("viewer", "light");
		const webtermSvg = renderMosaicIcon("webterm", "light");

		expect(defaultSvg).toBe(resticSvg);

		expect(planSvg).toContain('<rect x="25" y="12" width="14" height="5" rx="2"/>');
		expect(resticSvg).toContain('<polygon points="32,13 49,22.5 49,41.5 32,51 15,41.5 15,22.5"/>');
		expect(resticSvg).toMatch(/<polygon points="[^"]+" fill="#[0-9A-F]{6}"\/>/);
		expect(keepassSvg).toContain('<path d="M22 27V21A10 10 0 0 1 42 21V27"/>');
		expect(subscriptionsSvg).toContain('<path d="M25 15V49M29 25H46M29 35H46M29 45H46"/>');
		expect(themesSvg).toContain('<path d="M14 23H50"/>');
		expect(powertoysSvg).toContain("M39.5 16.5A9.5 9.5");
		expect(viewerSvg).toContain('<polygon points="32,17 45,24.5 45,39.5 32,47 19,39.5 19,24.5"/>');
		expect(webtermSvg).toContain('<polyline points="18,29.5 23.5,34.5 18,39.5"/>');
	});
});
