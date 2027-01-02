// catalogue-test: server
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, Locate, withTicks } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
import { WEB_THEME_PRESETS } from "../catalogue.ts";
import { IgnoreFolderThemesPreference, PalettePreference, ThemeEditorView, ThemeKind } from "../contract.ts";
import { ThemeEditor } from "../editor.tsx";
import { previewTheme } from "../preview.ts";
import { REMEMBERED_KEY } from "../remembered.ts";
import { exportTheme, themeStateFromBase } from "../theme-state.ts";
import themesWeb from "../web.tsx";

async function openEditor() {
	const page = await componentPage({
		as: "editor",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const theme = await page.make(ThemeKind, { name: "Dracula theme", input: { base: "dracula" } });
	page.show(theme, ThemeEditorView);
	return page;
}

it("edits a token, saves, activates, previews in folder and rejects bad import", async () => {
	const page = await openEditor();
	await waitFor(() => assert.ok(document.querySelector("[data-theme-editor]") !== null, "editor renders"));
	assert.ok(document.querySelector('[data-theme-token="accent"]') !== null, "accent token row");
	assert.ok(document.querySelector('[data-theme-token="syntax.keyword"]') !== null, "syntax token row");
	assert.ok(document.querySelector('[data-theme-token="terminal.red"]') !== null, "terminal token row");

	const accentHex = document.querySelector<HTMLInputElement>('[data-theme-token="accent"] input[aria-label$="hex"]');
	assert.ok(accentHex !== null);
	fireEvent.change(accentHex, { target: { value: "#123456" } });
	const save = document.querySelector<HTMLButtonElement>("[data-theme-save]");
	assert.ok(save !== null && !save.disabled, "save enabled after edit");
	const pending = page.calls.hold(ThemeKind.contract, "save");
	try {
		await page.user.click(save);
		await pending.made;
		assert.ok(accentHex.disabled, "edits cannot be lost while saving");
	} finally {
		pending.release();
	}
	await waitFor(() => assert.ok(document.body.textContent?.includes("Saved.")));

	const activate = document.querySelector<HTMLButtonElement>("[data-theme-activate]");
	assert.ok(activate !== null);
	await page.user.click(activate);
	await waitFor(() =>
		assert.equal(document.querySelector("[data-theme-active]")?.getAttribute("data-theme-active"), "true"),
	);

	// Preview in folder applies the draft to the page and reverts on toggle off.
	const preview = await page.screen.findByRole("checkbox", { name: "Preview in this folder" });
	await page.user.click(preview);
	await waitFor(() => assert.equal(preview.getAttribute("aria-checked"), "true", "preview toggles on"));
	await waitFor(() => assert.equal(document.documentElement.dataset.piTheme, "custom"));
	await page.user.click(preview);
	await waitFor(() => assert.equal(preview.getAttribute("aria-checked"), "false", "preview toggles off"));

	// Import of a CSS-injection payload is refused and leaves the draft alone.
	await page.user.click(page.screen.getByRole("button", { name: "Import VS Code or JSON…" }));
	const importBox = document.querySelector<HTMLTextAreaElement>("[data-theme-import]");
	assert.ok(importBox !== null);
	fireEvent.change(importBox, {
		target: { value: '{"theme":{"mode":"dark","dark":{"accent":"url(evil)"}}}' },
	});
	assert.ok(
		page.screen
			.getByRole<HTMLButtonElement>("button", { name: "Import into draft" })
			.getAttribute("aria-disabled") === "true",
	);
	await page.screen.findByText(/^This Pi Roam theme is missing required settings/);
	assert.equal(accentHex.value, "#123456");
	assert.deepEqual(page.errors, []);
});

it("viewer reads the editor without configure controls enabled", async () => {
	const page = await openEditor();
	await waitFor(() => assert.ok(document.querySelector("[data-theme-editor]") !== null));
	await page.setRole("viewer");
	await page.loaded();
	await waitFor(() => {
		const save = document.querySelector<HTMLButtonElement>("[data-theme-save]");
		assert.ok(save === null || save.disabled, "viewer cannot save");
		assert.ok(page.screen.getByRole<HTMLButtonElement>("combobox", { name: /^Starting template/ }).disabled);
		assert.ok(page.screen.getByRole<HTMLButtonElement>("button", { name: "Apply to draft" }).disabled);
	});
	assert.deepEqual(page.errors, []);
});

it("follows a moved theme from above, respects Disable here and falls back when removed", async () => {
	const page = await componentPage({
		as: "owner",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const thing = await page.make(ThemeKind, { input: { base: "dracula" } });
	const other = await page.make(ThemeKind, { input: { base: "github" } });
	page.show(other, ThemeEditorView);
	const editor = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.team, thing }, context),
		"configure",
	)!;
	await editor.setActive({ active: true, expectedRevision: 0 }, context);
	const canvas = () => document.documentElement.style.getPropertyValue("--semantic-color-background-canvas");
	await waitFor(() => assert.equal(canvas(), "#282a36"));
	await page.things.move({ thing, from: page.team, workspace: page.pi });
	await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing }, shown: true });
	await page.loaded();
	assert.notEqual(canvas(), "#282a36", "a move does not select the theme in the parent");
	const parent = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.pi, thing }, context),
		"configure",
	)!;
	await parent.setActive({ active: true, expectedRevision: 1 }, context);
	await page.loaded();
	assert.equal(canvas(), "#282a36", "inherits from the parent");
	// Host navigation normally loads Locate before the view. Mount the actual editor
	// with its own hold to exercise a delayed placement independently of that gate.
	function DirectEditor() {
		const hold = useHeld(ThemeKind.contract, { thing, workspace: page.team }, ["theme"]);
		return hold.kind === "ready" ? (
			<ThemeEditor
				workspace={page.team}
				thing={thing}
				held={hold.held}
				route={{ value: undefined, inner: [], go() {}, replace() {} }}
			/>
		) : null;
	}
	page.frames.gate(Locate.name);
	try {
		page.render(<DirectEditor />);
		await waitFor(() => assert.ok(page.frames.held().some((f) => f.kind === "hold" && f.contract === Locate.name)));
		const pending = await page.screen.findByRole<HTMLButtonElement>(
			"button",
			{ name: "Activation" },
			{ timeout: 3500 },
		);
		const field = page.screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
		fireEvent.change(field, { target: { value: "#123456" } });
		assert.ok(pending.disabled);
		assert.ok(page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled);
		assert.equal(page.screen.queryByRole("button", { name: "Stop using in this folder" }) === null, true);
	} finally {
		page.frames.release();
	}
	await page.loaded();
	assert.match(document.body.textContent ?? "", /Inherited from Global/);
	assert.ok(!page.screen.getByRole<HTMLButtonElement>("button", { name: "Stop using in parent folder" }).disabled);
	assert.ok(!page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled);
	page.show(other, ThemeEditorView);
	await page.loaded();
	const personal = await page.host.get(MyPreferences, { key: PalettePreference.name }, context);
	const ignore = await page.host.get(MyPreferences, { key: IgnoreFolderThemesPreference.name }, context);
	const nord = themeStateFromBase("nord").dark!.bgPrimary;
	await personal.set({ version: 1, value: "nord" }, context);
	await ignore.set({ version: 1, value: true }, context);
	await page.loaded();
	assert.equal(canvas(), nord);
	await ignore.set({ version: 1, value: false }, context);
	await page.loaded();
	assert.equal(canvas(), "#282a36");
	await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing }, shown: false });
	await page.loaded();
	assert.equal(canvas(), nord);
	await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing }, shown: true });
	await waitFor(() => assert.equal(canvas(), "#282a36"));
	await page.things.remove({ workspace: page.pi, thing });
	await page.loaded();
	assert.equal(canvas(), nord);
	assert.deepEqual(page.errors, []);
});

it("pins the displayed parent when a theme moves before activation reaches the server", async () => {
	const page = await componentPage({
		as: "owner",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const current = await page.make(ThemeKind, { input: { base: "dracula" } });
	const thing = await page.make(ThemeKind, { input: { base: "github" } });
	const local = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.team, thing: current }, context),
		"configure",
	)!;
	await local.setActive({ active: true, expectedRevision: 0 }, context);
	await page.things.move({ from: page.team, workspace: page.pi, thing });
	await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing }, shown: true });
	page.show(thing, ThemeEditorView);
	const activate = await page.screen.findByRole("button", { name: "Use in parent folder" });
	assert.match(document.body.textContent ?? "", /Inherited from Global/);
	const pending = page.calls.hold(ThemeKind.contract, "setActive");
	try {
		await page.user.click(activate);
		assert.deepEqual((await pending.made).args, [{ active: true, expectedRevision: 0, expectedHome: page.pi }]);
		await page.things.move({ from: page.pi, workspace: page.team, thing });
	} finally {
		pending.release();
	}
	await page.loaded();
	assert.match(document.body.textContent ?? "", /home folder changed/);
	assert.equal(local.theme.value.active, true);
	assert.equal(document.querySelector("[data-theme-active]")?.getAttribute("data-theme-active"), "false");
	assert.deepEqual(page.errors, []);
});

it("follows clean updates and never rebases a conflicting draft through activation", async () => {
	const page = await componentPage({
		as: "editor",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const thing = await page.make(ThemeKind, { input: { base: "dracula" } });
	page.show(thing, ThemeEditorView);
	const editor = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.team, thing }, context),
		"configure",
	)!;
	const accent = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	const updated = await editor.save({ theme: themeStateFromBase("nord"), expectedRevision: 0 }, context);
	await page.loaded();
	assert.equal(accent.value, updated.dark!.accent);
	fireEvent.change(accent, { target: { value: "#123456" } });
	const reload = page.screen.getByRole("button", { name: "Reload saved theme" });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	const activation = page.screen.getByRole<HTMLButtonElement>("button", { name: "Use in this folder" });
	await page.user.click(reload);
	const confirm = await page.screen.findByRole("button", { name: "Discard edits" });
	await editor.save({ theme: themeStateFromBase("solarized-light"), expectedRevision: 1 }, context);
	await page.screen.findByText(/This theme was changed elsewhere/);
	assert.equal(accent.value, "#123456");
	assert.ok(save.disabled && activation.disabled);
	fireEvent.click(confirm);
	await page.screen.findByText(/The saved theme changed again/);
	assert.equal(accent.value, "#123456", "a stale confirmation cannot discard the draft");
	await waitFor(() => assert.equal(document.activeElement === reload, true));
	await page.user.click(reload);
	await page.user.click(await page.screen.findByRole("button", { name: "Discard edits" }));
	await waitFor(() =>
		assert.equal(
			page.screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" }).value,
			themeStateFromBase("solarized-light").light!.accent,
		),
	);
	assert.deepEqual(page.errors, []);
});

it("unmounting an inactive editor cancels its preview without saving colours or preferences", async () => {
	const page = await openEditor();
	const accent = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	const previous = localStorage.getItem(REMEMBERED_KEY);
	fireEvent.change(accent, { target: { value: "#123456" } });
	const preview = page.screen.getByRole("checkbox", { name: "Preview in this folder" });
	preview.focus();
	await page.user.keyboard("[Space]");
	const root = document.documentElement;
	assert.equal(root.style.getPropertyValue("--semantic-color-background-fill-primary"), "#123456");
	assert.equal(localStorage.getItem(REMEMBERED_KEY), previous);
	page.render(null);
	await page.loaded();
	assert.equal(root.dataset.piTheme, undefined);
	assert.equal(root.style.getPropertyValue("--semantic-color-background-fill-primary"), "");
	assert.ok(!page.calls.log.some(({ method }) => ["save", "setActive", "set"].includes(method)));
	assert.deepEqual(page.errors, []);
});

it("lists all starting templates and applies them only to the draft until Save", async () => {
	const page = await componentPage({
		as: "editor",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const name = "Team colours";
	const thing = await page.make(ThemeKind, {
		name,
		input: { theme: { ...themeStateFromBase("github"), stripedTables: true, glow: true } },
	});
	const held = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.team, thing }, context),
		"configure",
	)!;
	const original = await held.setActive({ active: true, expectedRevision: 0 }, context);
	page.show(thing, ThemeEditorView);
	const picker = await page.screen.findByRole<HTMLButtonElement>("combobox", { name: /^Starting template/ });
	const apply = page.screen.getByRole<HTMLButtonElement>("button", { name: "Apply to draft" });
	assert.ok(!page.screen.queryByRole("textbox", { name: "Theme JSON" }));
	await page.user.click(page.screen.getByRole("button", { name: "Export JSON" }));
	const exported = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Theme JSON" });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	const canvas = () => document.documentElement.style.getPropertyValue("--semantic-color-background-canvas");
	await waitFor(() => assert.ok(canvas() !== "", "active theme applies"));
	const savedCanvas = canvas();
	const setupCalls = page.calls.log.length;
	assert.ok(apply.disabled && save.disabled);
	await page.user.click(picker);
	const search = await page.screen.findByRole<HTMLInputElement>("combobox", { name: "Search templates" });
	const options = page.screen.getAllByRole("option");
	assert.equal(options.length, 56);
	assert.deepEqual(
		options.map((option) => option.textContent),
		WEB_THEME_PRESETS.map(({ label, mode }) => `${label} (${mode[0]!.toUpperCase()}${mode.slice(1)})`),
	);
	await page.user.type(search, "(light)");
	await waitFor(() =>
		assert.equal(
			page.screen.getAllByRole("option").length,
			WEB_THEME_PRESETS.filter(({ mode }) => mode === "light").length,
		),
	);
	await page.user.click(page.screen.getByRole("option", { name: "Solarized Light (Light)" }));
	assert.equal(exported.value, exportTheme(original, name));
	assert.ok(save.disabled);
	assert.equal(canvas(), savedCanvas);
	assert.equal(previewTheme(), null);
	await page.user.click(apply);
	const expected = {
		...themeStateFromBase("solarized-light"),
		stripedTables: true,
		active: original.active,
		revision: original.revision,
		updatedAt: original.updatedAt,
	};
	assert.equal(exported.value, exportTheme(expected, name));
	assert.equal(page.screen.queryByText("Replace unsaved changes?") === null, true);
	const notice = document.querySelector('[data-theme-editor] [aria-live="polite"]')!;
	assert.match(notice.textContent ?? "", /Solarized Light applied to the draft/);
	const firstAnnouncement = notice.firstElementChild;
	assert.equal(document.activeElement === apply, true);
	assert.equal(canvas(), savedCanvas, "only the editor sample changes when folder preview is off");
	assert.equal(previewTheme(), null);
	assert.deepEqual(held.theme.value, original);
	assert.ok(page.screen.getAllByRole<HTMLButtonElement>("button", { name: /^Dark$/ }).every((item) => item.disabled));
	assert.ok(page.screen.getByRole("button", { name: "Derive dark from light" }));

	await page.user.click(page.screen.getByRole("checkbox", { name: "Preview in this folder" }));
	assert.deepEqual(previewTheme()?.state, expected);
	const accent = page.screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	fireEvent.change(accent, { target: { value: "#123456" } });
	const edited = exported.value;
	const editedPreview = previewTheme();
	await page.user.click(apply); // Reapply the same selection; no preset selection is needed.
	const cancel = await page.screen.findByRole("button", { name: "Cancel" });
	await waitFor(() => assert.equal(document.activeElement === cancel, true));
	await page.user.click(cancel);
	await waitFor(() => assert.equal(document.activeElement === apply, true));
	assert.equal(exported.value, edited);
	assert.equal(previewTheme() === editedPreview, true);

	await page.user.click(apply);
	await page.user.click(await page.screen.findByRole("button", { name: "Replace draft" }));
	await waitFor(() => assert.equal(document.activeElement === apply, true));
	assert.equal(exported.value, exportTheme(expected, name));
	assert.deepEqual(previewTheme()?.state, expected);
	assert.equal(notice.firstElementChild !== firstAnnouncement, true, "reapplying announces the result again");
	assert.deepEqual(held.theme.value, original);
	assert.ok(!page.calls.log.slice(setupCalls).some(({ method }) => ["save", "setActive", "set"].includes(method)));

	const pending = page.calls.hold(ThemeKind.contract, "save");
	try {
		await page.user.click(save);
		assert.deepEqual((await pending.made).args, [{ theme: expected, expectedRevision: original.revision }]);
		assert.ok(picker.disabled && apply.disabled);
	} finally {
		pending.release();
	}
	await page.loaded();
	const committed = held.theme.value;
	assert.equal(committed.revision, original.revision + 1);
	assert.equal(committed.active, original.active);
	const callsAfterSave = page.calls.log.length;
	const previewAfterSave = previewTheme();
	await page.user.click(apply);
	assert.equal(notice.textContent, "Matches the saved theme.");
	assert.equal(previewTheme() === previewAfterSave, true, "applying an exact match leaves preview alone");
	assert.ok(save.disabled);

	fireEvent.change(accent, { target: { value: "#123456" } });
	assert.ok(!save.disabled);
	await page.user.click(apply);
	await page.user.click(await page.screen.findByRole("button", { name: "Replace draft" }));
	assert.equal(notice.textContent, "Matches the saved theme.");
	assert.equal(exported.value, exportTheme(committed, name));
	assert.deepEqual(previewTheme()?.state, committed);
	assert.ok(save.disabled);
	assert.ok(!page.calls.log.slice(callsAfterSave).some(({ method }) => ["save", "setActive", "set"].includes(method)));
	assert.deepEqual(page.errors, []);
});

it("rechecks pending work, conflicts and Edit theme permission at confirmation", async () => {
	const page = await componentPage({
		as: "editor",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const thing = await page.make(ThemeKind, { input: { base: "dracula" } });
	page.show(thing, ThemeEditorView);
	const picker = await page.screen.findByRole<HTMLButtonElement>("combobox", { name: /^Starting template/ });
	const apply = page.screen.getByRole<HTMLButtonElement>("button", { name: "Apply to draft" });
	const field = page.screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	const confirm = () => page.screen.findByRole("button", { name: "Replace draft" });
	await page.user.click(picker);
	await page.user.click(await page.screen.findByRole("option", { name: "Nord (Dark)" }));
	fireEvent.change(field, { target: { value: "#123456" } });
	await page.user.click(apply);
	const pending = page.calls.hold(ThemeKind.contract, "save");
	try {
		// Simulate an action starting while the confirmation remains open.
		fireEvent.click(save);
		await pending.made;
		assert.ok(picker.disabled && apply.disabled);
		fireEvent.click(await confirm());
		assert.equal(field.value, "#123456");
	} finally {
		pending.release();
	}
	await page.loaded();
	fireEvent.change(field, { target: { value: "#654321" } });
	await page.user.click(apply);
	const editor = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.team, thing }, context),
		"configure",
	)!;
	await editor.save({ theme: themeStateFromBase("github"), expectedRevision: 1 }, context);
	await page.screen.findByText(/This theme was changed elsewhere/);
	assert.ok(picker.disabled && apply.disabled);
	fireEvent.click(await confirm());
	assert.equal(field.value, "#654321");
	await page.user.click(await page.screen.findByRole("button", { name: "Reload saved theme" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Discard edits" }));

	fireEvent.change(field, { target: { value: "#abcdef" } });
	await page.user.click(apply);
	await confirm();
	await page.setRole("viewer");
	await page.loaded();
	assert.ok(picker.disabled && apply.disabled);
	const replace = page.screen.queryByRole("button", { name: "Replace draft" });
	if (replace) fireEvent.click(replace);
	assert.equal(field.value, "#abcdef");
	assert.deepEqual(page.errors, []);
});

it("cancels or discards unsaved edits without writing, changing selection or turning off preview", async () => {
	const page = await componentPage({
		as: "editor",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});
	const name = "Team colours";
	const base = themeStateFromBase("github");
	const thing = await page.make(ThemeKind, {
		name,
		input: { theme: { ...base, dark: { ...base.dark!, accent: "#3050c0" }, stripedTables: true, glow: true } },
	});
	const held = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.team, thing }, context),
		"configure",
	)!;
	const saved = await held.setActive({ active: true, expectedRevision: 0 }, context);
	page.show(thing, ThemeEditorView);
	const picker = await page.screen.findByRole<HTMLButtonElement>("combobox", { name: /^Starting template/ });
	const preview = page.screen.getByRole("checkbox", { name: "Preview in this folder" });
	const reload = page.screen.getByRole("button", { name: "Reload saved theme" });
	const apply = page.screen.getByRole<HTMLButtonElement>("button", { name: "Apply to draft" });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	assert.ok(!page.screen.queryByRole("textbox", { name: "Theme JSON" }));
	await page.user.click(page.screen.getByRole("button", { name: "Export JSON" }));
	const exported = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Theme JSON" });
	const before = page.calls.log.length;
	assert.equal(reload.getAttribute("aria-disabled"), "true");
	reload.focus();
	await page.user.keyboard("[Enter]");
	assert.equal(reload.getAttribute("aria-expanded"), "false");
	await page.user.click(preview);
	const savedPreview = previewTheme();
	assert.deepEqual(savedPreview?.state, saved);
	await page.user.click(picker);
	await page.user.click(await page.screen.findByRole("option", { name: "Solarized Light (Light)" }));
	await page.user.click(apply);
	await page.user.click(page.screen.getByRole("button", { name: "Off" }));
	const dirtyPreview = previewTheme();
	const edited = exported.value;
	assert.deepEqual(dirtyPreview?.state, {
		...saved,
		...themeStateFromBase("solarized-light"),
		stripedTables: false,
		active: saved.active,
		revision: saved.revision,
		updatedAt: saved.updatedAt,
	});
	assert.ok(!save.disabled);
	assert.notEqual(reload.getAttribute("aria-disabled"), "true");

	await page.user.click(reload);
	const cancel = await page.screen.findByRole("button", { name: "Cancel" });
	await waitFor(() => assert.equal(document.activeElement === cancel, true));
	await page.user.keyboard("[Escape]");
	await waitFor(() => assert.equal(document.activeElement === reload, true));
	assert.equal(exported.value, edited);
	assert.equal(previewTheme() === dirtyPreview, true);

	await page.user.keyboard("[Enter]");
	await page.user.click(await page.screen.findByRole("button", { name: "Discard edits" }));
	await page.screen.findByText("Saved theme reloaded.");
	await waitFor(() => assert.equal(document.activeElement === reload, true));
	assert.equal(exported.value, exportTheme(saved, name));
	assert.deepEqual(previewTheme(), savedPreview);
	assert.equal(preview.getAttribute("aria-checked"), "true");
	assert.equal(reload.getAttribute("aria-disabled"), "true");
	assert.ok(save.disabled);
	assert.ok(!apply.disabled);
	assert.match(picker.textContent ?? "", /Solarized Light/);
	assert.deepEqual(held.theme.value, saved);
	assert.ok(!page.calls.log.slice(before).some(({ method }) => ["save", "setActive", "set"].includes(method)));
	assert.deepEqual(page.errors, []);
});

it("refuses to discard if editing permission is revoked or a save is pending", async () => {
	const page = await openEditor();
	const field = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	const reload = page.screen.getByRole("button", { name: "Reload saved theme" });
	const discard = () => page.screen.findByRole("button", { name: "Discard edits" });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	fireEvent.change(field, { target: { value: "#123456" } });
	await page.user.click(reload);
	const pending = page.calls.hold(ThemeKind.contract, "save");
	try {
		fireEvent.click(save);
		await pending.made;
		assert.equal(reload.getAttribute("aria-disabled"), "true");
		fireEvent.click(await discard());
		assert.equal(field.value, "#123456");
	} finally {
		pending.release();
	}
	await page.loaded();
	fireEvent.change(field, { target: { value: "#654321" } });
	await page.user.click(reload);
	await discard();
	await page.setRole("viewer");
	await page.loaded();
	assert.equal(reload.getAttribute("aria-disabled"), "true");
	const confirm = page.screen.queryByRole("button", { name: "Discard edits" });
	if (confirm) fireEvent.click(confirm);
	assert.equal((await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Accent hex" })).value, "#654321");
	assert.deepEqual(page.errors, []);
});

it("imports a previewed palette into a dirty draft only after confirmation and preserves saved activation", async () => {
	const page = await openEditor();
	const accent = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	const activate = page.screen.getByRole("button", { name: "Use in this folder" });
	await page.user.click(activate);
	await page.screen.findByRole("button", { name: "Stop using in this folder" });
	await waitFor(() => assert.ok(!accent.disabled));
	const before = page.calls.log.length;
	fireEvent.change(accent, { target: { value: "#123456" } });
	await page.screen.findByText(/^Unsaved changes/);
	assert.equal(accent.value, "#123456");
	await page.user.click(page.screen.getByRole("button", { name: "Import VS Code or JSON…" }));
	const paste = await page.screen.findByRole("textbox", { name: "Paste theme JSON or VS Code JSONC" });
	fireEvent.change(paste, {
		target: {
			value: '{"name":"Colour fixture","type":"dark","colors":{"editor.background":"#282a36","editor.foreground":"#ffffff","focusBorder":"#3080aa"}}',
		},
	});
	await page.screen.findByText("Colour fixture");
	const apply = page.screen.getByRole("button", { name: "Import into draft" });
	await page.user.click(apply);
	await page.user.click(await page.screen.findByRole("button", { name: "Cancel" }));
	assert.equal(accent.value, "#123456");
	await waitFor(() => assert.ok(document.activeElement === apply));
	await page.user.click(apply);
	await page.user.click(await page.screen.findByRole("button", { name: "Replace draft" }));
	await page.screen.findByText(/^Imported into the draft/);
	assert.notEqual(accent.value, "#123456");
	assert.equal(document.querySelector("[data-theme-active]")?.getAttribute("data-theme-active"), "true");
	assert.ok(!page.calls.log.slice(before).some(({ method }) => ["save", "setActive", "makeThing"].includes(method)));
	assert.deepEqual(page.errors, []);
});
