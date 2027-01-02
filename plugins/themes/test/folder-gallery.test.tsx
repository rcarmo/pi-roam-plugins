// catalogue-test: server
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, withTicks } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { ThemeKind } from "../contract.ts";
import { exportTheme, MAX_THEME_IMPORT_CHARS, themeStateFromBase } from "../theme-state.ts";
import themesWeb from "../web.tsx";

function Root() {
	const Page = useRegistry(PageRoot);
	return Page ? <Page /> : null;
}

const fixture = (as: "owner" | "editor" = "owner") =>
	componentPage({
		as,
		builtIns: ["things", "chrome", "commands", "preferences"],
		facets: [{ name: "rcarmo.themes", facet: themesWeb }],
	});

type Page = Awaited<ReturnType<typeof fixture>>;
const address = (page: Page) =>
	`${targetPath([page.pi, page.team], { kind: "workspace", workspace: page.team })}?modal=pi.chrome.me/themes`;
const folder = () => within(document.querySelector("[data-themes-folder-themes]")!);
const selection = () => document.querySelector("[data-themes-folder-selection]")?.textContent ?? "";
const vscode = (name: string) =>
	JSON.stringify({
		name,
		type: "dark",
		colors: {
			"editor.background": "#282a36",
			"editor.foreground": "#f8f8f2",
			"unmapped.example": "#abc123",
		},
	});

it("switches local themes in one pinned action and copies an inherited theme without changing the original or personal palette", async () => {
	const page = await fixture();
	const parent = await page.make(ThemeKind, { name: "Ancestor", input: { base: "nord" } });
	const local = await page.make(ThemeKind, { name: "Local", input: { base: "dracula" } });
	await page.things.move({ thing: parent, from: page.team, workspace: page.pi });
	await page.things.setSwitch({ workspace: page.team, item: { kind: "thing", thing: parent }, shown: true });
	const ancestor = withTicks(
		await page.host.get(ThemeKind.contract, { workspace: page.pi, thing: parent }, context),
		"configure",
	)!;
	await ancestor.setActive(
		{ active: true, expectedRevision: ancestor.theme.value.revision, expectedHome: page.pi },
		context,
	);
	page.render(<Root />);
	navigate(address(page));
	await page.screen.findByRole("heading", { name: /^Folder theme · / });
	await waitFor(() => assert.match(selection(), /Inherited: Ancestor from Global/));
	assert.ok(!folder().queryByRole("button", { name: /Use Ancestor/ }));
	const before = page.calls.log.length;
	const useLocal = folder().getByRole<HTMLButtonElement>("button", { name: "Use Local in this folder" });
	const pending = page.calls.hold(ThemeKind.contract, "setActive");
	try {
		await page.user.click(useLocal);
		assert.deepEqual((await pending.made).args, [{ active: true, expectedRevision: 0, expectedHome: page.team }]);
		fireEvent.click(useLocal);
		assert.equal(page.calls.log.slice(before).filter((call) => call.method === "setActive").length, 1);
	} finally {
		pending.release();
	}
	await waitFor(() => assert.equal(selection(), "Selected here: Local."));
	assert.equal(ancestor.theme.value.active, true);
	assert.ok(!document.querySelector("[data-theme-editor]"));
	await page.user.click(folder().getByRole("button", { name: "Copy Ancestor here" }));
	const useCopy = await folder().findByRole<HTMLButtonElement>("button", { name: "Use Ancestor copy in this folder" });
	const copyRow = useCopy.closest("[data-folder-theme]");
	assert.ok(copyRow !== null);
	await waitFor(() => assert.ok(document.activeElement === copyRow));
	await waitFor(() => assert.equal(selection(), "Selected here: Local."));
	assert.ok(
		!page.calls.log.slice(before).some(({ contract, method }) => contract === MyPreferences.name && method === "set"),
	);
	await page.user.click(useCopy);
	await waitFor(() => assert.equal(selection(), "Selected here: Ancestor copy."));
	await page.user.click(folder().getByRole("button", { name: "Stop using Ancestor copy in this folder" }));
	await waitFor(() => assert.match(selection(), /Inherited: Ancestor from Global/));
	assert.equal(ancestor.theme.value.active, true);
	const finder = page.screen.getByRole("searchbox", { name: "Palette name or ID…" });
	await page.user.click(folder().getByRole("button", { name: "Choose from palettes" }));
	assert.ok(document.activeElement === finder);
	assert.deepEqual(page.errors, []);
	ancestor.release();
	const selected = await page.host.get(ThemeKind.contract, { workspace: page.team, thing: local }, context);
	assert.equal(selected.theme?.value.active, false);
	selected.release();
});

it("makes only a validated inactive import and ignores a superseded local file read", async () => {
	const page = await fixture();
	page.render(<Root />);
	navigate(address(page));
	await page.screen.findByText("No saved themes here. Import one or copy a palette below.");
	await page.user.click(folder().getByRole("button", { name: "Import VS Code or JSON…" }));
	const paste = folder().getByRole<HTMLTextAreaElement>("textbox", { name: "Paste theme JSON or VS Code JSONC" });
	const file = document.querySelector<HTMLInputElement>('[data-themes-folder-themes] input[type="file"]')!;
	const create = folder().getByRole<HTMLButtonElement>("button", { name: "Create theme" });
	const set = (text: string) => fireEvent.change(paste, { target: { value: text } });
	const before = page.calls.log.length;
	set('{"kind":{"toString":null},"theme":{"private":"needle-not-for-output"}}');
	await folder().findByText(/^This Pi Roam theme uses an unsupported format/);
	for (const [raw, notice] of [
		["{not JSON", /^Could not read this theme as JSON/],
		['{"include":"secret-path.json"}', /^This VS Code theme uses another file/],
		['{"tokenColors":"private-absolute-file.json"}', /^This VS Code theme uses another file/],
		['{"colors":{"editor.foreground":"#123456"}}', /^This VS Code theme needs an editor background/],
		['{"theme":{}}', /^This Pi Roam theme is missing required settings/],
	] as const) {
		set(raw);
		await folder().findByText(notice);
		assert.doesNotMatch(folder().getByRole("alert").textContent ?? "", /secret-path|private-absolute-file|123456/);
	}
	set('{"kind":{"toString":null},"theme":{"private":"needle-not-for-output"}}');
	assert.equal(paste.value.includes("needle-not-for-output"), true);
	assert.doesNotMatch(folder().getByRole("alert").textContent ?? "", /needle-not-for-output/);
	set("x".repeat(MAX_THEME_IMPORT_CHARS + 1));
	await folder().findByText("Paste at most 65,536 characters.");
	assert.equal(paste.value.length, MAX_THEME_IMPORT_CHARS + 1);
	assert.ok(create.disabled);

	let oversizedReads = 0;
	const oversized = new File(["x".repeat(MAX_THEME_IMPORT_CHARS + 1)], "private-file.json");
	Object.defineProperty(oversized, "text", {
		value: () => {
			oversizedReads += 1;
			return Promise.resolve(vscode("oversize"));
		},
	});
	fireEvent.change(file, { target: { files: [oversized] } });
	await folder().findByText("Choose a JSON file of 64 KiB or less.");
	assert.equal(oversizedReads, 0);
	const delayed = Promise.withResolvers<string>();
	const reading = new File(["{}"], "late.jsonc");
	Object.defineProperty(reading, "text", { value: () => delayed.promise });
	fireEvent.change(file, { target: { files: [reading] } });
	await folder().findByText("Reading theme file…");
	set(vscode("New theme"));
	delayed.resolve(vscode("Late theme"));
	const name = await folder().findByRole<HTMLInputElement>("textbox", { name: "Theme name" });
	assert.equal(name.value, "New theme");
	assert.ok(folder().getByText("1 field not imported"));
	await waitFor(() => assert.ok(!create.disabled));
	set(exportTheme({ ...themeStateFromBase("github"), mode: "light" }, "Light fixed, with dark retained"));
	const preview = document.querySelector<HTMLElement>("[data-theme-import-preview]")!;
	assert.ok(!within(preview).queryByText(/^One variant/));
	assert.equal(preview.querySelector<HTMLElement>("[style]")?.style.backgroundColor, "rgb(255, 255, 255)");
	fireEvent.change(name, { target: { value: "My imported palette" } });
	await page.user.click(create);
	const use = await folder().findByRole("button", { name: "Use My imported palette in this folder" });
	const row = use.closest("[data-folder-theme]");
	assert.ok(row);
	await waitFor(() =>
		assert.equal(row.querySelector<HTMLElement>("[style]")?.style.backgroundColor, "rgb(255, 255, 255)"),
	);
	await waitFor(() => assert.match(selection(), /No folder theme applies/));
	assert.ok(
		!page.calls.log
			.slice(before)
			.some(
				({ contract, method }) =>
					(contract === MyPreferences.name && method === "set") || ["setActive", "save"].includes(method),
			),
	);
	assert.ok(!JSON.stringify(page.calls.log.slice(before)).includes("needle-not-for-output"));
	assert.ok(!JSON.stringify(page.calls.log.slice(before)).includes("unmapped.example"));
	assert.deepEqual(page.errors, []);
});

it("does not commit a pending selection after losing Configure or dispatch another write", async () => {
	const page = await fixture("editor");
	const thing = await page.make(ThemeKind, { name: "Local", input: { base: "dracula" } });
	page.render(<Root />);
	navigate(address(page));
	const use = await page.screen.findByRole("button", { name: "Use Local in this folder" });
	await page.loaded();
	const pending = page.calls.hold(ThemeKind.contract, "setActive");
	try {
		await page.user.click(use);
		assert.deepEqual((await pending.made).args, [{ active: true, expectedRevision: 0, expectedHome: page.team }]);
		await page.setRole("viewer");
	} finally {
		pending.release();
	}
	await page.loaded();
	assert.equal(use.getAttribute("aria-disabled"), "true");
	fireEvent.click(use);
	assert.equal(page.calls.log.filter(({ method }) => method === "setActive").length, 1);
	const held = await page.host.get(ThemeKind.contract, { workspace: page.team, thing }, context);
	assert.equal(held.theme?.value.active, false);
	held.release();
	assert.deepEqual(page.errors, []);
});
