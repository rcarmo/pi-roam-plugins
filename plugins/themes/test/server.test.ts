import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { collectedByKey, BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { PageHeadScripts } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { testPlugin } from "@earendil-works/pi-roam/v1/testing";
import {
	normaliseHexTint,
	PalettePreference,
	resolveThemePreset,
	StripedTablesPreference,
	THEME_IDS,
	TintPreference,
	WEB_THEME_PRESETS,
} from "../contract.ts";
import { deriveSemanticVariables, deriveTintVariables, themeContrast } from "../derive.ts";

import { THEME_HEAD_SCRIPT } from "../head-script.ts";
import { MAX_REMEMBERED_CHARS, REMEMBERED_KEYS, REMEMBERED_VALUE } from "../remembered.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const preferencesStub = defineFacet((host) => {
	host.serve(Preferences, {
		compose: (entries, { report }) => collectedByKey(entries, ({ name }) => name, report),
	});
});

it("includes all 56 presets with contrast-safe UI foregrounds and authored syntax roles", () => {
	assert.equal(WEB_THEME_PRESETS.length, 56);
	assert.equal(THEME_IDS.length, 56);
	assert.equal(resolveThemePreset("catpuccin").id, "catppuccin");
	assert.equal(resolveThemePreset("monokai-original").id, "monokai");
	assert.equal(resolveThemePreset("synthwave-full").id, "synthwave-84-full");
	assert.equal(resolveThemePreset("as400-green-screen").id, "as400");
	assert.equal(resolveThemePreset("unknown-theme").id, "default");
	assert.equal(normaliseHexTint("#ABC"), "#aabbcc");
	assert.equal(normaliseHexTint("#1D9BF0"), "#1d9bf0");
	assert.equal(normaliseHexTint("not-hex"), "");

	for (const preset of WEB_THEME_PRESETS) {
		if (preset.id === "default") continue;
		const modes = preset.mode === "auto" ? (["light", "dark"] as const) : ([preset.mode] as const);
		for (const mode of modes) {
			const surface = mode === "light" ? preset.light : preset.dark;
			assert.ok(surface !== undefined, `${preset.id} has ${mode} palette`);
			const vars = deriveSemanticVariables(surface, mode);
			for (const [key, value] of Object.entries(vars)) {
				assert.ok(REMEMBERED_KEYS.includes(key), key);
				assert.match(value, REMEMBERED_VALUE);
			}
			assert.equal(vars["--semantic-color-background-canvas"], surface.bgPrimary);
			const textPrimary = vars["--semantic-color-text-primary"]!;
			const textSecondary = vars["--semantic-color-text-secondary"]!;
			assert.ok(
				themeContrast(textPrimary, surface.bgPrimary) >= 4.5,
				`${preset.id} (${mode}) primary text meets 4.5:1 on canvas`,
			);
			assert.ok(
				themeContrast(textSecondary, surface.bgPrimary) >= 4.5,
				`${preset.id} (${mode}) secondary text meets 4.5:1 on canvas`,
			);
			assert.ok(vars["--semantic-color-text-code-keyword"] !== undefined);
			assert.ok(vars["--semantic-color-text-code-string"] !== undefined);
		}
	}

	const tintVars = deriveTintVariables("#1d9bf0", "dark");
	assert.equal(tintVars["--semantic-color-background-fill-selected"], "#1d9bf0");
	assert.deepEqual(deriveTintVariables("", "dark"), {});
});

it("restores only recognised tokens with bounded colour or shadow values before first paint", () => {
	const restored: Record<string, string> = {};
	const run = (raw: string) =>
		runInNewContext(THEME_HEAD_SCRIPT, {
			localStorage: { getItem: () => raw },
			document: {
				documentElement: {
					toggleAttribute() {},
					style: {
						setProperty(key: string, value: string) {
							restored[key] = value;
						},
					},
				},
			},
		});
	const raw = JSON.stringify({
		vars: {
			"--semantic-color-text-primary": "#123456",
			"--unknown": "#abcdef",
			"--semantic-color-text-secondary": "not a colour",
		},
	});
	run(raw.padEnd(MAX_REMEMBERED_CHARS + 1));
	assert.deepEqual(restored, {});
	run(raw);
	assert.deepEqual(restored, { "--semantic-color-text-primary": "#123456" });
});

it("builds and loads the server facet, registering appearance preferences and the zero-FOUC head script", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "themes-isolated-"));
	await cp(ROOT, join(isolated, "themes"), { recursive: true });
	const tested = await testPlugin(
		join(isolated, "themes"),
		{ kind: "server", stubs: [{ name: "pi.preferences", facet: preferencesStub }] },
		context,
	);
	try {
		const headSource = (await tested.host.registry(PageHeadScripts, context)).value;
		assert.ok(headSource.includes("rcarmo.themes.remembered"), "contributes head script");

		const declared = (await tested.host.registry(Preferences, context)).value;
		assert.equal(declared.get(PalettePreference.name)?.value.default, "default");
		assert.equal(declared.get(StripedTablesPreference.name)?.value.default, false);
		assert.equal(declared.get(TintPreference.name)?.value.default, "");

		assert.equal(readPreferenceValue(PalettePreference, { version: 1, value: "dracula" }), "dracula");
		assert.equal(readPreferenceValue(PalettePreference, { version: 1, value: "invalid" }), "default");
		assert.equal(readPreferenceValue(TintPreference, { version: 1, value: "#3683aa" }), "#3683aa");
		assert.equal(readPreferenceValue(TintPreference, { version: 1, value: "bad" }), "");
		assert.equal(readPreferenceValue(StripedTablesPreference, { version: 1, value: true }), true);
		assert.equal(readPreferenceValue(StripedTablesPreference, { version: 1, value: "true" }), false);
	} finally {
		await tested.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
