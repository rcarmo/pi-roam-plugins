// catalogue-test: server
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, invalid, ThingsList, withTicks } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate, useHeld, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { fireEvent, waitFor } from "@testing-library/dom";
import { changeScheme } from "../../../shared/test/scheme.node.ts";
import { PalettePreference, resolveThemePreset, ThemeEditorView, ThemeKind, TintPreference } from "../contract.ts";
import { deriveSemanticVariables } from "../derive.ts";
import { readRememberedFolderTheme, readRememberedTheme, writeRememberedTheme } from "../remembered.ts";
import themesWeb from "../web.tsx";

const CANVAS = "--semantic-color-background-canvas";
const ACCENT = "--semantic-color-background-fill-selected";
const GITHUB_LIGHT = "#ffffff";
const GITHUB_DARK = "#0d1117";
const DRACULA = "#282a36";
const NORD = "#2e3440";
const root = document.documentElement;
const computed = (token: string) => getComputedStyle(root).getPropertyValue(token).trim();
const paint = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

function watchAppearance(sample: () => string = () => computed(CANVAS)) {
	const frames: string[] = [];
	const mutations: string[] = [];
	let records = 0;
	let pending: number;
	const append = (samples: string[]) => {
		const current = sample();
		if (samples.at(-1) !== current) samples.push(current);
	};
	const onFrame = () => {
		append(frames);
		pending = requestAnimationFrame(onFrame);
	};
	onFrame();
	append(mutations);
	const observer = new MutationObserver((batch) => {
		records += batch.length;
		append(mutations);
	});
	observer.observe(root, {
		attributes: true,
		attributeFilter: ["style", "data-color-scheme", "data-pi-theme", "data-pi-tint"],
	});
	return {
		stop() {
			cancelAnimationFrame(pending);
			observer.disconnect();
			return { frames, mutations, records };
		},
	};
}

const open = (options?: Parameters<typeof componentPage>[0]) =>
	componentPage({
		as: "editor",
		colorScheme: "light",
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
		...options,
	});

function Root() {
	const Page = useRegistry(PageRoot);
	return Page ? <Page /> : null;
}

async function openGallery() {
	const page = await open({ address: "/?modal=pi.chrome.me/themes" });
	page.render(<Root />);
	await page.screen.findByRole("searchbox", { name: "Palette name or ID…" });
	return page;
}

async function choosePersonal(page: ComponentPage, palette: string) {
	const personal = await page.host.get(MyPreferences, { key: PalettePreference.name }, context);
	await personal.set({ version: PalettePreference.version, value: palette }, context);
}

async function activate(page: ComponentPage, thing: Parameters<ComponentPage["show"]>[0], workspace = page.team) {
	const held = await page.host.get(ThemeKind.contract, { workspace, thing }, context);
	try {
		const configure = withTicks(held, "configure")!;
		await configure.setActive({ active: true, expectedRevision: configure.theme.value.revision }, context);
	} finally {
		held.release();
	}
}

const waitCanvas = (color: string) => waitFor(() => assert.equal(computed(CANVAS), color));
function isThemeHold(frame: ReturnType<ComponentPage["frames"]["held"]>[number]) {
	return frame.kind === "hold" && frame.contract === ThemeKind.contract.name;
}

it(
	"does not resurrect a warm folder theme after deactivation while a duplicate's hold loads",
	{ timeout: 45000 },
	async () => {
		const page = await open();
		await choosePersonal(page, "github");
		const thing = await page.make(ThemeKind, { input: { base: "dracula" } });
		await activate(page, thing);
		page.show(thing, ThemeEditorView);
		await waitCanvas(DRACULA);
		assert.equal(readRememberedFolderTheme(page.team, "light")?.vars[CANVAS], DRACULA);
		navigate("/");
		await waitCanvas(GITHUB_LIGHT);
		page.show(thing, ThemeEditorView);
		await page.loaded();
		await waitCanvas(DRACULA);
		const transition = watchAppearance();
		await page.user.click(await page.screen.findByRole("button", { name: "Stop using in this folder" }));
		await waitCanvas(GITHUB_LIGHT);
		await paint();
		assert.equal(readRememberedFolderTheme(page.team, "light"), null);

		const unchanged = watchAppearance();
		page.frames.gate(ThemeKind.contract.name);
		try {
			// The same make input as Duplicate as theme Thing; only the new hold is gated.
			await page.make(ThemeKind, { name: "Inactive duplicate", input: { base: "dracula" } });
			await waitFor(() => assert.ok(page.frames.held().some(isThemeHold)), { timeout: 5000 });
			await paint();
		} finally {
			page.frames.release();
		}
		await page.loaded();
		await paint();
		assert.deepEqual(unchanged.stop(), { frames: [GITHUB_LIGHT], mutations: [GITHUB_LIGHT], records: 0 });
		const observed = transition.stop();
		assert.deepEqual(observed.frames, [DRACULA, GITHUB_LIGHT]);
		assert.deepEqual(observed.mutations, [DRACULA, GITHUB_LIGHT]);
		assert.ok(observed.records > 0, "an actual colour change still notifies root observers");
		assert.deepEqual(page.errors, []);
	},
);

it("switches a settled Auto folder theme directly while a duplicate's hold loads", { timeout: 45000 }, async () => {
	const page = await open({ viewport: { ...PHONE, width: 320 } });
	await choosePersonal(page, "nord");
	const thing = await page.make(ThemeKind, { input: { base: "github" } });
	await activate(page, thing);
	page.show(thing, ThemeEditorView);
	await page.loaded();
	await waitCanvas(GITHUB_LIGHT);
	assert.equal(readRememberedFolderTheme(page.team, "dark"), null);

	const transition = watchAppearance();
	page.frames.gate(ThemeKind.contract.name);
	try {
		await page.make(ThemeKind, { name: "Inactive duplicate", input: { base: "github" } });
		await waitFor(() => assert.ok(page.frames.held().some(isThemeHold)), { timeout: 5000 });
		await changeScheme("dark");
		await waitFor(() => assert.equal(root.dataset.colorScheme, "dark"));
		await paint();
	} finally {
		page.frames.release();
	}
	await page.loaded();
	await waitCanvas(GITHUB_DARK);
	await paint();
	const observed = transition.stop();
	assert.deepEqual(observed.frames, [GITHUB_LIGHT, GITHUB_DARK]);
	assert.deepEqual(observed.mutations, [GITHUB_LIGHT, GITHUB_DARK]);
	assert.deepEqual(page.errors, []);
});

it("stores a saved Nord selection under an enabled preview, not the next draft", { timeout: 45000 }, async () => {
	const page = await open({ viewport: { ...PHONE, width: 320 } });

	await choosePersonal(page, "github");
	const thing = await page.make(ThemeKind, { input: { base: "dracula" } });
	await activate(page, thing);
	page.show(thing, ThemeEditorView);
	await waitCanvas(DRACULA);

	const remembered = () => readRememberedFolderTheme(page.team, "light")?.vars[CANVAS];
	assert.equal(remembered(), DRACULA);
	const preview = await page.screen.findByRole("checkbox", { name: "Preview in this folder" });
	await page.user.click(preview);

	await page.user.click(page.screen.getByRole("combobox", { name: /^Starting template/ }));
	await page.user.click(await page.screen.findByRole("option", { name: "Nord (Dark)" }));
	await page.user.click(page.screen.getByRole("button", { name: "Apply to draft" }));
	await waitCanvas(NORD);

	assert.equal(remembered(), DRACULA, "an applied draft is not remembered");
	const savedPaint = watchAppearance();
	await page.user.click(page.screen.getByRole("button", { name: "Save" }));
	await page.screen.findByText("Saved.");

	assert.equal(preview.getAttribute("aria-checked"), "true");
	assert.equal(remembered(), NORD);

	await paint();

	assert.deepEqual(savedPaint.stop(), { frames: [NORD], mutations: [NORD], records: 0 });

	const field = page.screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
	fireEvent.change(field, { target: { value: "#123456" } });
	await waitFor(() => assert.equal(computed(ACCENT), "#123456"));
	assert.notEqual(readRememberedFolderTheme(page.team, "light")?.vars[ACCENT], "#123456");
	navigate("/");
	await waitCanvas(GITHUB_LIGHT);

	const returning = watchAppearance();
	page.show(thing, ThemeEditorView);
	await waitCanvas(NORD);
	assert.notEqual(computed(ACCENT), "#123456");
	await page.loaded();

	await paint();
	const observed = returning.stop();
	assert.deepEqual(observed.frames, [GITHUB_LIGHT, NORD]);
	assert.deepEqual(observed.mutations, [GITHUB_LIGHT, NORD]);
	assert.deepEqual(page.errors, []);
});

it(
	"keeps a cached nearer Auto theme ahead of a partial ancestor and clears after removal or hiding",
	{ timeout: 45000 },
	async () => {
		const page = await open({ as: "owner", viewport: DESKTOP });
		await choosePersonal(page, "nord");
		const parent = await page.make(ThemeKind, { name: "Ancestor", input: { base: "dracula" } });
		const near = await page.make(ThemeKind, { name: "Near", input: { base: "github" } });
		await page.things.move({ thing: parent, from: page.team, workspace: page.pi });
		await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing: parent }, shown: true });
		await activate(page, parent, page.pi);
		await activate(page, near);
		function AncestorProbe() {
			const held = useHeld(ThemeKind.contract, { workspace: page.team, thing: parent }, ["theme"]);
			return held.kind === "ready" ? (
				<output>{held.held.data.theme.active ? "Ancestor ready" : "Ancestor inactive"}</output>
			) : null;
		}
		page.render(<AncestorProbe />);
		await page.screen.findByText("Ancestor ready");
		await waitCanvas(DRACULA);
		// Seed the last light rendering for this workspace without first mounting its list.
		const github = resolveThemePreset("github").light!;
		writeRememberedTheme(readRememberedTheme(), {
			workspace: page.team,
			entry: {
				thing: near,
				name: "Near",
				mode: "auto",
				renderedScheme: "light",
				explicitScheme: null,
				vars: deriveSemanticVariables(github, "light"),
				themeColor: github.bgPrimary,
				stripedTables: false,
				glow: false,
				updatedAt: Date.now(),
			},
		});

		const approach = watchAppearance();
		page.frames.gate(ThingsList.name);
		try {
			navigate(`/w/${page.pi}/${page.team}`);
			await waitFor(
				() =>
					assert.ok(
						page.frames.held().some((frame) => frame.kind === "hold" && frame.contract === ThingsList.name),
					),
				{ timeout: 5000 },
			);
			await waitCanvas(GITHUB_LIGHT);
			await paint();
			page.frames.release();
			page.frames.gate(near);
			await waitFor(() => assert.ok(page.frames.held().some(isThemeHold)), { timeout: 5000 });
			await waitCanvas(GITHUB_LIGHT);
			await paint();
			assert.equal(computed(CANVAS), GITHUB_LIGHT);
			await changeScheme("dark");
			await waitCanvas(NORD);
			assert.equal(readRememberedFolderTheme(page.team, "dark"), null, "light cache is not valid for dark Auto");
		} finally {
			page.frames.release();
		}
		await page.loaded();
		await waitCanvas(GITHUB_DARK);
		await paint();
		assert.deepEqual(approach.stop().frames, [DRACULA, GITHUB_LIGHT, NORD, GITHUB_DARK]);
		assert.equal(readRememberedFolderTheme(page.team, "dark")?.vars[CANVAS], GITHUB_DARK);

		await page.things.remove({ workspace: page.team, thing: near });
		await waitCanvas(DRACULA);
		assert.equal(readRememberedFolderTheme(page.team, "dark")?.thing, parent);
		await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing: parent }, shown: false });
		await waitCanvas(NORD);
		assert.equal(readRememberedFolderTheme(page.team, "dark"), null);
		assert.deepEqual(page.errors, []);
	},
);

it("clears the last folder colours when the person loses access", { timeout: 45000 }, async () => {
	const page = await open();
	await choosePersonal(page, "github");
	const thing = await page.make(ThemeKind, { input: { base: "dracula" } });
	await activate(page, thing);
	page.show(thing, ThemeEditorView);
	await waitCanvas(DRACULA);
	assert.equal(readRememberedFolderTheme(page.team, "light")?.thing, thing);
	// Keep the route and page hold mounted while its reads lose access.
	page.render(null);
	await page.loaded();
	const observed = watchAppearance();
	await page.setRole("none");
	await waitCanvas(GITHUB_LIGHT);
	await paint();
	assert.equal(readRememberedFolderTheme(page.team, "light"), null);
	assert.deepEqual(observed.stop().frames, [DRACULA, GITHUB_LIGHT]);
	assert.deepEqual(page.errors, []);
});

it("paints only the old palette and the final tint for both tint controls", { timeout: 45000 }, async () => {
	const page = await openGallery();
	for (const [viewport, tint, control] of [
		[DESKTOP, "#469b6e", '[data-themes-tint-swatch="#469b6e"]'],
		[{ ...PHONE, width: 320 }, "#3050c0", undefined],
	] as const) {
		await page.setViewport(viewport);
		await choosePersonal(page, "dracula");
		await waitCanvas(DRACULA);
		if (!control) {
			const input = page.screen.getByRole<HTMLInputElement>("textbox", { name: /Custom hex/ });
			fireEvent.change(input, { target: { value: tint } });
		}
		const label = () => `${root.dataset.piTheme ?? "default"}:${computed(ACCENT)}`;
		const start = label();
		const observed = watchAppearance(label);
		const first = page.calls.hold(MyPreferences, "set");
		const second = page.calls.hold(MyPreferences, "set");
		let writes: unknown[];
		try {
			await page.user.click(
				control
					? document.querySelector<HTMLElement>(control)!
					: page.screen.getByRole("button", { name: "Apply" }),
			);
			const one = await first.made;
			first.release();
			const two = await second.made;
			writes = [one.params, two.params];
			await paint();
		} finally {
			first.release();
			second.release();
		}
		await page.loaded();
		await paint();
		const allowed = [start, `default:${tint}`];
		const seen = observed.stop();
		assert.deepEqual(seen.frames, allowed);
		assert.deepEqual(seen.mutations, allowed);
		assert.deepEqual(writes, [{ key: TintPreference.name }, { key: PalettePreference.name }]);
	}
	assert.deepEqual(page.errors, []);
});

it(
	"reports a saved tint when switching to Default is refused, with no transient Default",
	{ timeout: 45000 },
	async () => {
		const page = await openGallery();
		await choosePersonal(page, "dracula");
		await waitCanvas(DRACULA);
		const first = page.calls.hold(MyPreferences, "set");
		const second = page.calls.hold(MyPreferences, "set");
		const seen = watchAppearance();
		try {
			await page.user.click(document.querySelector<HTMLElement>('[data-themes-tint-swatch="#469b6e"]')!);
			assert.deepEqual((await first.made).params, { key: TintPreference.name });
			first.release();
			assert.deepEqual((await second.made).params, { key: PalettePreference.name });
			second.refuse(invalid("args", "Palette switch refused"));
		} finally {
			first.release();
			second.release();
		}
		await page.screen.findByText("Tint saved. The palette did not switch to Default, so the tint is not in use.");
		await paint();
		assert.deepEqual(seen.stop(), { frames: [DRACULA], mutations: [DRACULA], records: 0 });
		const tint = await page.host.get(MyPreferences, { key: TintPreference.name }, context);
		assert.equal(tint.current.value?.value, "#469b6e");
		assert.deepEqual(page.errors, []);
	},
);
