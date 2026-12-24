// Worker facet for `rcarmo.themes`: exposes `rcarmo__themes__catalog__list` in Code Mode so agents
// can introspect all 56 UI/syntax/terminal palettes and Default accent tint options.

import { arr, bool, contribute, defineFacet, obj, oneOf, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { DEFAULT_TINT_OPTIONS, WEB_THEME_PRESETS } from "./catalogue.ts";
import { themesPlugin } from "./plugin.ts";

const ThemeCatalogEntrySchema = obj({
	id: str(),
	label: str(),
	mode: oneOf("light", "dark", "auto"),
	hasLight: bool(),
	hasDark: bool(),
	glow: bool(),
});

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	contribute(host, themesPlugin.id("tools"), (self) => {
		const catalogListTool = defineTool({
			name: "rcarmo__themes__catalog__list",
			description: "List all 56 curated light/dark/auto colour palettes and Default accent tint swatches.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				palettes: arr(ThemeCatalogEntrySchema),
				defaultTints: arr(obj({ label: str(), hex: str() })),
			}),
			replay: "safe",
			execute: async () =>
				answered({
					palettes: WEB_THEME_PRESETS.map((p) => ({
						id: p.id,
						label: p.label,
						mode: p.mode,
						hasLight: p.light !== undefined,
						hasDark: p.dark !== undefined,
						glow: p.glow === true,
					})),
					defaultTints: DEFAULT_TINT_OPTIONS.map((t) => ({ label: t.label, hex: t.value })),
				}),
		});

		const extension = defineExtension({
			name: themesPlugin.id("extension"),
			namespace: {
				name: "rcarmo__themes",
				description: "Themes catalogue: inspect all 56 light/dark colour palettes and Default accent tint presets.",
			},
			tools: [catalogListTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
