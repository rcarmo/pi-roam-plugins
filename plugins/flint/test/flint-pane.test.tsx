// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { allow, constant, BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { assertTableParsing } from "../../../shared/markdown-source/test/table-parsing.ts";
import { fixturePage } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import { FlintService, FlintUpdateLinksPreference } from "../contract.ts";
import flintWeb, { FlintFileViewer } from "../web.tsx";

async function openNote(content: string, initialAssets: Record<string, string> = {}, writable = true) {
	const machine = ids.thing("machine", Machine);
	const session = ids.session("flint");
	const root = "/vault";
	const path = `${root}/sub/Old.md`;
	const requests: boolean[] = [];
	const saves: { content: string; expectedSha256: string }[] = [];
	const disk = { content, hash: "a".repeat(64), pause: Promise.resolve() };
	const assets = new Map(Object.entries(initialAssets));
	const assetDisk = { pause: Promise.resolve() };
	let guard: (() => boolean) | undefined;
	const onGuardChange = (next: typeof guard) => {
		guard = next;
	};
	const writes: string[] = [];
	const indexFolders: (string | undefined)[] = [];
	const unused = async (): Promise<never> => {
		throw new Error("Unexpected request");
	};
	const page = await fixturePage(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Flint" }],
			},
			preferences: [[FlintUpdateLinksPreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							FlintService,
							() => ({
								readNote: async ({ path }) => ({
									machine,
									path,
									content: disk.content,
									size: content.length,
									mtimeMs: 123,
									sha256: disk.hash,
									writable,
								}),
								vaultIndex: async ({ folder, notePath }) => {
									assert.ok(notePath?.startsWith(`${root}/sub/`));
									indexFolders.push(folder);
									return {
										machine,
										root,
										hasObsidian: false,
										entries: [
											{
												path: `${root}/folder/Other.md`,
												title: "Other",
												aliases: ["Second"],
												headings: ["Summary"],
												tags: [],
												cssclasses: [],
											},
										],
										attachments: [`${root}/photo.png`],
										tags: ["project/active", "test"],
										propertyTypes: [],
										inferredTypes: [],
										templateFolder: "",
										dailyFolder: "",
										dailyFormat: "",
										dailyTemplate: "",
										fileCount: 1,
										truncated: false,
										builtAtMs: 1,
									};
								},
								listFolder: async () => ({
									machine,
									path: root,
									entries: [{ name: "Other.md", path: `${root}/Other.md`, kind: "file" as const }],
								}),
								renameEntry: async ({ from, to, planOnly, expectedRevision }) => {
									if (!planOnly) assert.equal(expectedRevision, "b".repeat(64));
									requests.push(planOnly);
									return {
										machine,
										from,
										to,
										kind: "file" as const,
										changes: [],
										skipped: [],
										totalReplacements: 0,
										applied: !planOnly,
										revision: "b".repeat(64),
										truncated: false,
									};
								},
								saveNote: async ({ content, expectedSha256 }) => {
									saves.push({ content, expectedSha256 });
									await disk.pause;
									if (expectedSha256 !== disk.hash)
										return {
											ok: false as const,
											conflict: true as const,
											error: "Changed",
											remoteContent: disk.content,
											remoteMtimeMs: 567,
											remoteSha256: disk.hash,
										};
									disk.content = content;
									disk.hash = String(saves.length).repeat(64);
									return { ok: true as const, path, size: content.length, mtimeMs: 456, sha256: disk.hash };
								},
								resolveTarget: unused,
								readAsset: async ({ path }) => {
									const base64 = assets.get(path);
									if (!base64) throw new Error(path);
									return { path, base64, mime: "image/png", machine, size: atob(base64).length };
								},
								writeAsset: async ({ path, base64 }) => {
									writes.push(path);
									await assetDisk.pause;
									assets.set(path, base64);
									return { path, size: atob(base64).length, sha256: "c".repeat(64) };
								},
								createNote: unused,
								resolveWikilink: unused,
								findFiles: unused,
								backlinks: unused,
								searchNotes: unused,
								deleteEntry: unused,
								createFolder: unused,
								setPropertyType: unused,
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
				"files",
			],
			facets: [{ name: "rcarmo.flint", facet: flintWeb }],
			address: "/",
			viewport: DESKTOP,
			colorScheme: "light",
		},
		ctx,
	);
	const render = (filePath = path) =>
		page.render(
			<div data-coding-session={session} style={{ display: "flex", height: "90vh", width: "95vw" }}>
				<FlintFileViewer
					explicitMachine={machine}
					explicitFolder={root}
					onGuardChange={onGuardChange}
					file={{
						path: filePath,
						name: filePath.split("/").at(-1)!,
						size: content.length,
						text: async () => "",
						url: async () => "",
						page: async () => "",
					}}
					onStatus={() => {}}
				/>
			</div>,
		);
	render();
	await waitFor(() =>
		assert.ok(Boolean(document.querySelector("[data-flint-cm]")?.shadowRoot?.querySelector(".cm-content"))),
	);
	await page.loaded();
	await waitFor(() =>
		assert.ok(
			indexFolders.length > 0 && !!document.querySelector(`[data-flint-status=${writable ? "clean" : "readonly"}]`),
		),
	);
	return { page, root, requests, indexFolders, saves, disk, assets, writes, assetDisk, render, guard: () => guard };
}

it("renders local math and Mermaid in Live preview and Reading, leaving untrusted TeX as source", async () => {
	const refused = "\\href{https://example.invalid}{link}";
	const { page } = await openNote(
		[
			"# Old",
			`Inline $a+b$ and $${refused}$`,
			"$$x^2$$",
			"```math\ny=3\n```",
			"```mermaid\nflowchart LR\nA --> B\n```",
		].join("\n\n"),
	);
	const shadow = document.querySelector("[data-flint-cm]")!.shadowRoot!;
	await waitFor(() => assert.equal(shadow.querySelectorAll(".cm-md-math math").length, 3), { timeout: 8000 });
	assert.equal(shadow.querySelectorAll(".cm-md-math-display math").length, 2);
	assert.ok(shadow.querySelector(".cm-content")?.textContent?.includes(refused));
	assert.equal(shadow.querySelectorAll(".cm-md-math a, .cm-md-diagram svg").length, 0);
	const image = shadow.querySelector<HTMLImageElement>(".cm-md-diagram img")!;
	assert.match(image.src, /^blob:/);
	await image.decode();
	await page.user.click(page.screen.getByRole("button", { name: "Note actions" }));
	await page.user.click(await page.screen.findByText("Reading"));
	const reading = document.querySelector("[data-flint-reading]")!;
	await waitFor(
		() => {
			assert.equal(reading.querySelectorAll('[data-tex][data-state="drawn"] math').length, 3);
			assert.equal(reading.querySelector('[data-tex][data-state="source"]')?.textContent, refused);
			assert.ok(Boolean(reading.querySelector('figure[role="img"] svg')));
		},
		{ timeout: 8000 },
	);
	assert.equal(reading.querySelectorAll("[data-tex] a").length, 0);
	for (const viewport of [PHONE, DESKTOP]) {
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(reading.querySelectorAll("math").length, 3);
			assert.ok(Boolean(reading.querySelector('figure[role="img"] svg')));
		}
	}
	await page.close(ctx);
});

it("keeps the rename draft across themes and applies only a current preview", async () => {
	const { page, root, requests, indexFolders } = await openNote("# Old\n");
	await page.user.click(page.screen.getByRole("button", { name: "Note actions" }));
	await page.user.click(await page.screen.findByText("Manage notes and folders…"));
	await page.user.click(await page.screen.findByRole("button", { name: "Move or rename" }));
	assert.equal(indexFolders.at(-1), root);
	const dialog = within(document.querySelector<HTMLElement>("[data-flint-rename]")!);
	const input = dialog.getByRole("textbox") as HTMLInputElement;
	const apply = () => dialog.getByRole("button", { name: "Rename and update links" }) as HTMLButtonElement;
	await page.user.clear(input);
	await page.user.type(input, "Review.md");
	for (const viewport of [PHONE, DESKTOP])
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(input.value, "Review.md");
			assert.ok(document.activeElement === input);
		}
	assert.ok(apply().disabled);
	await page.user.click(dialog.getByRole("button", { name: "Preview link updates" }));
	await waitFor(() => assert.ok(!apply().disabled));
	await page.user.type(input, "x");
	assert.ok(apply().disabled);
	await page.user.click(dialog.getByRole("button", { name: "Preview link updates" }));
	await waitFor(() => assert.ok(!apply().disabled));
	await page.user.click(apply());
	await waitFor(() => assert.deepEqual(requests, [true, true, false]));
	await page.close(ctx);
});

function editor() {
	const root = document.querySelector("[data-flint-cm]")!.shadowRoot!;
	const node = root.querySelector<HTMLElement>(".cm-content")!;
	const view = EditorView.findFromDOM(node)!;
	return { root, node, view };
}

function insertTableShortcut(node: HTMLElement) {
	fireEvent.keyDown(node, { key: "T", code: "KeyT", keyCode: 84, ctrlKey: true, shiftKey: true });
}

it("refreshes tables after delimiter, fence and parser changes", async () => {
	await openNote("");
	await assertTableParsing(editor().view);
});

it("keeps indented bare rows and CRLF on edit, undo and save", async () => {
	const markdown = "  A | B\r\n   --- | ---\r\n   x | y\r\n   bare\r\n\r\nMore\r\n";
	const { page, disk } = await openNote(markdown);
	const { root, view } = editor();
	const edit = (row: number, value: string) => {
		const cell = root.querySelector<HTMLInputElement>(`[data-table-editor] input[data-row="${row}"][data-col="0"]`)!;
		assert.ok(cell);
		cell.focus();
		fireEvent.input(cell, { target: { value } });
		assert.ok(cell.isConnected && root.activeElement === cell);
		return cell;
	};
	edit(1, "Z");
	assert.equal(view.state.doc.toString(), markdown.replaceAll("\r", "").replace("x | y", "Z | y"));
	assert.equal(undo(view), true);
	assert.equal(view.state.doc.toString(), markdown.replaceAll("\r", ""));
	const cell = edit(2, "new");
	fireEvent.keyDown(cell, { key: "s", ctrlKey: true, composed: true });
	await waitFor(() => assert.equal(disk.content, markdown.replace("bare", "new")));
	assert.deepEqual(page.errors, []);
});

function liveTableCell(row: number, col = 0) {
	return editor().root.querySelector<HTMLInputElement>(
		`[data-table-editor] input[data-row="${row}"][data-col="${col}"]`,
	)!;
}

async function reopenSavedNote(render: (filePath?: string) => void, root: string) {
	const original = editor().view;
	render(`${root}/sub/Other.md`);
	await waitFor(() => assert.ok(editor().view !== original));
	const other = editor().view;
	render();
	await waitFor(() => assert.ok(editor().view !== other));
	assert.equal(editor().node.getAttribute("aria-label"), "Old.md");
}

it("keeps heading and list markers inside bare table cells through edits and reopening", async () => {
	const markdown = "A | B\n--- | ---\nx | y\nm | n\n\nAfter the grid.\n";
	const { page, disk, render, root } = await openNote(markdown);
	const { view, root: shadow } = editor();
	const edit = (row: number, value: string) => {
		const input = liveTableCell(row);
		assert.ok(input);
		input.focus();
		fireEvent.input(input, { target: { value } });
		assert.ok(input.isConnected && shadow.activeElement === input);
		assert.equal(liveTableCell(2).value, "m");
		return input;
	};
	for (const value of ["# Topic", "1. hello"]) {
		for (const [row, from, rest] of [
			[0, "A | B", "B"],
			[1, "x | y", "y"],
		] as const) {
			edit(row, value);
			assert.equal(view.state.doc.toString(), markdown.replace(from, `| ${value} | ${rest} |`));
			assert.equal(undo(view), true);
			assert.equal(view.state.doc.toString(), markdown);
		}
	}
	const input = edit(0, "# Topic");
	fireEvent.input(input, { target: { value: "# Topic continued" } });
	assert.ok(input.isConnected && shadow.activeElement === input);
	const saved = markdown.replace("A | B", "| # Topic continued | B |");
	assert.equal(view.state.doc.toString(), saved);
	fireEvent.keyDown(input, { key: "s", ctrlKey: true, composed: true });
	await waitFor(() => assert.equal(disk.content, saved));
	await waitFor(() => assert.ok(document.querySelector("[data-flint-status=clean]")));
	await reopenSavedNote(render, root);
	assert.equal(liveTableCell(0).value, "# Topic continued");
	assert.equal(liveTableCell(2).value, "m");
	assert.equal(editor().view.state.doc.toString(), saved);
	assert.deepEqual(page.errors, []);
});

it("keeps a single-column grid after deleting either column of a bare table", async () => {
	const markdown = "A | B\n--- | ---\nx | y\n";
	const { page, disk, render, root } = await openNote(markdown);
	const { view, root: shadow } = editor();
	const remove = (column: number) => {
		liveTableCell(0, column).focus();
		shadow.querySelector<HTMLButtonElement>('[data-action="tableDeleteColumn"]')!.click();
		assert.equal(shadow.querySelectorAll("[data-table-editor] th").length, 1);
		assert.ok(shadow.activeElement === liveTableCell(0));
	};
	for (const [column, name, value] of [
		[0, "B", "y"],
		[1, "A", "x"],
	] as const) {
		remove(column);
		assert.equal(view.state.doc.toString().trimEnd(), `| ${name} |\n| --- |\n${value}`);
		assert.equal(liveTableCell(1).value, value);
		assert.equal(undo(view), true);
		assert.equal(view.state.doc.toString(), markdown);
	}

	remove(0);
	const body = liveTableCell(1);
	body.focus();
	fireEvent.input(body, { target: { value: "---" } });
	assert.ok(body.isConnected && shadow.activeElement === body);
	assert.match(view.state.doc.toString(), /\n\| --- \|\n\| --- \|\n$/);
	fireEvent.input(body, { target: { value: "revised" } });
	assert.ok(body.isConnected && shadow.activeElement === body);
	const saved = "| B |\n| --- |\n| revised |\n";
	assert.equal(view.state.doc.toString(), saved);
	fireEvent.keyDown(body, { key: "s", ctrlKey: true, composed: true });
	await waitFor(() => assert.equal(disk.content, saved));
	await waitFor(() => assert.ok(document.querySelector("[data-flint-status=clean]")));
	await reopenSavedNote(render, root);
	assert.equal(liveTableCell(0).value, "B");
	assert.equal(liveTableCell(1).value, "revised");
	assert.equal(editor().view.state.doc.toString(), saved);
	assert.deepEqual(page.errors, []);
});

it("appends tags inline, wraps within the property on phones and returns focus", async () => {
	const markdown = "---\ntags: [review, next-release, changes-needed, needs-reading]\nempty: []\n---\n\nBody\n";
	const { page } = await openNote(markdown);
	const trigger = (key = "tags") =>
		document.querySelector<HTMLButtonElement>(`[data-editor-frontmatter-edit="${key}"]`)!;
	for (const viewport of [DESKTOP, PHONE]) {
		await page.behavior.setViewport(viewport, "light");
		const add = trigger();
		await page.user.click(add);
		const group = add.parentElement!;
		const input = group.querySelector<HTMLInputElement>('[data-editor-frontmatter-input="append"]')!;
		const pill = group.querySelector<HTMLElement>("[data-editor-frontmatter-pill]")!;
		await page.user.type(input, "next");
		const { node, view } = editor();
		insertTableShortcut(node);
		assert.equal(view.state.doc.toString(), markdown);
		for (const scheme of ["light", "dark"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === input, true);
			assert.equal(input.value, "next");
			assert.equal(add.hidden && add.getBoundingClientRect().width === 0, true);
			const form = input.closest("form")!.getBoundingClientRect();
			const pillRect = pill.getBoundingClientRect();
			assert.ok(form.width > 0 && form.right <= group.getBoundingClientRect().right + 1);
			if (viewport === DESKTOP) assert.ok(form.top < pillRect.bottom && form.left >= pillRect.right);
			else assert.ok(form.top >= pillRect.bottom);
		}
		await page.user.keyboard("{Escape}");
		assert.equal(document.activeElement === add, true);
		assert.ok(!add.hidden && !input.isConnected);
		assert.equal(editor().view.state.doc.toString(), markdown);
	}
	const empty = trigger("empty");
	empty.focus();
	await page.user.keyboard("{Enter}");
	const emptyInput = () =>
		empty.parentElement?.querySelector<HTMLInputElement>('[data-editor-frontmatter-input="append"]');
	await waitFor(() => assert.equal(Boolean(emptyInput()) && document.activeElement === emptyInput(), true));
	const input = emptyInput()!;
	await page.user.type(input, "added");
	await page.user.keyboard("{Enter}");
	assert.equal(document.activeElement === empty, true);
	assert.equal(trigger("empty") === empty, true);
	await waitFor(() => assert.match(editor().view.state.doc.toString(), /empty: \[added\]/));
	assert.deepEqual(page.errors, []);
});

it("inserts one table from Note actions, shortcut and slash completion", async () => {
	const markdown = "---\ntags: [review]\n---\n\n| Existing | B |\n| --- | --- |\n| x | y |\n\nProse here\nMore text\n";
	const { page, disk } = await openNote(markdown);
	const { root, node, view } = editor();
	const actions = () => page.screen.getByRole("button", { name: "Note actions" });
	const at = (text: string) => view.state.doc.toString().indexOf(text);
	const place = (text: string) => {
		view.dispatch({ selection: { anchor: at(text) } });
		view.focus();
	};
	const tables = () => root.querySelectorAll("[data-table-editor]");
	const newCell = () => tables()[1]?.querySelector<HTMLInputElement>('input[data-row="0"][data-col="0"]');
	const menuItem = (name: string) => page.screen.findByRole("menuitem", { name });
	place("Prose here");
	actions().focus();
	await page.user.keyboard("{Enter}");
	const insert = await menuItem("Insert table");
	assert.equal(insert.previousElementSibling?.textContent?.trim(), "Insert image");
	insert.focus();
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.equal(newCell() !== undefined && root.activeElement === newCell(), true));
	assert.equal(newCell()?.selectionEnd, 6);
	assert.match(view.state.doc.toString(), /Prose here\n\n\| Header .*\n\nMore text/s);
	assert.equal(undo(view), true);
	assert.equal(view.state.doc.toString(), markdown);

	await page.user.click(actions());
	await page.user.click(await page.screen.findByRole("menuitemradio", { name: "Source" }));
	place("tags:");
	insertTableShortcut(node);
	assert.equal(view.state.doc.toString(), markdown);
	place("More text");
	insertTableShortcut(node);
	const selection = view.state.selection.main;
	assert.equal(view.state.sliceDoc(selection.from, selection.to), "Header");
	assert.equal(root.activeElement === node, true);
	assert.equal(undo(view), true);
	assert.equal(view.state.doc.toString(), markdown);
	assert.equal(editor().view === view, true);

	const slash = at("Prose here") + "Prose".length + 1;
	view.dispatch({
		changes: { from: slash, insert: "/table " },
		selection: { anchor: slash + 6 },
		userEvent: "input.type",
	});
	await waitFor(() =>
		assert.equal(root.querySelector("li[aria-selected=true] .cm-completionLabel")?.textContent, "/table"),
	);
	fireEvent.keyDown(node, { key: "Enter" });
	assert.match(view.state.doc.toString(), /\nProse {2}here\n\n\| Header .*\n\nMore text/s);
	assert.equal(undo(view), true);
	const undone = view.state.doc.toString();
	assert.match(undone, /Prose \/table here/);

	// Undo restores the slash draft, not the saved note. Let autosave settle before
	// opening the mode menu so its trigger cannot be replaced during activation.
	await waitFor(
		() => {
			assert.equal(disk.content, undone);
			assert.ok(Boolean(document.querySelector('[data-flint-status="clean"]')));
		},
		{ timeout: 5000 },
	);
	actions().focus();
	await page.user.keyboard("{Enter}");
	(await page.screen.findByRole("menuitemradio", { name: "Reading" })).focus();
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.ok(Boolean(document.querySelector("[data-flint-reading]"))));
	actions().focus();
	await page.user.keyboard("{Enter}");
	assert.equal(
		(await page.screen.findByRole("menuitemradio", { name: "Reading" })).getAttribute("aria-checked"),
		"true",
	);
	assert.equal(Boolean(page.screen.queryByRole("menuitem", { name: "Insert table" })), false);
	assert.deepEqual(page.errors, []);
});

it("keeps Insert table out of read-only notes", async () => {
	const markdown = "  A | B\n  --- | ---\n  x | y\n";
	const { page } = await openNote(markdown, {}, false);
	const { root, view, node } = editor();
	assert.ok(root.querySelector("[data-table-editor][data-readonly]"));
	assert.ok(!root.querySelector("[data-table-editor] :is(button,input)"));
	await page.user.click(page.screen.getByRole("button", { name: "Note actions" }));
	assert.equal(Boolean(page.screen.queryByRole("menuitem", { name: "Insert table" })), false);
	await page.user.keyboard("{Escape}");
	insertTableShortcut(node);
	assert.equal(view.state.doc.toString(), markdown);
});

it("separates headings, notes, attachments and tags and accepts completion before Markdown Enter or Tab", async () => {
	const { page, indexFolders } = await openNote("");
	await waitFor(() => assert.ok(indexFolders.length > 0));
	const { root, node, view } = editor();
	const type = (text: string, after = "") => {
		view.focus();
		view.dispatch({
			changes: { from: 0, to: view.state.doc.length, insert: text + after },
			selection: { anchor: text.length },
			userEvent: "input.type",
		});
	};
	const popup = () => root.querySelector<HTMLElement>(".cm-tooltip-autocomplete");
	const options = () => [...root.querySelectorAll(".cm-completionLabel")].map((e) => e.textContent);
	type("#");
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(Boolean(popup()), false);
	type("[[", "]]");
	await waitFor(() => assert.deepEqual(options().sort(), ["Second", "folder/Other"]));
	for (const viewport of [PHONE, DESKTOP]) {
		const colors = [];
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			const tip = popup()!;
			assert.ok(Boolean(tip));
			const style = getComputedStyle(tip);
			colors.push(style.backgroundColor);
			assert.notEqual(style.color, style.backgroundColor);
			assert.equal(view.hasFocus, true);
			assert.ok(tip.getBoundingClientRect().width < viewport.width);
		}
		assert.notEqual(colors[0], colors[1]);
	}
	fireEvent.keyDown(node, { key: "ArrowDown", keyCode: 40 });
	const selected = root.querySelector("[aria-selected=true] .cm-completionLabel")?.textContent;
	fireEvent.keyDown(node, { key: "Enter", keyCode: 13 });
	assert.equal(view.state.doc.toString(), `[[${selected}]]`);
	type("[[Other#", "]]");
	await waitFor(() => assert.deepEqual(options(), ["Summary"]));
	fireEvent.keyDown(node, { key: "Tab", keyCode: 9 });
	assert.equal(view.state.doc.toString(), "[[Other#Summary]]");
	type("![[ph", "]");
	await waitFor(() => assert.deepEqual(options(), ["photo.png"]));
	fireEvent.keyDown(node, { key: "Enter", keyCode: 13 });
	assert.equal(view.state.doc.toString(), "![[photo.png]]");
	type("![alt](", ")");
	await waitFor(() => assert.deepEqual(options(), ["../photo.png"]));
	fireEvent.keyDown(node, { key: "Escape", keyCode: 27 });
	assert.equal(Boolean(popup()), false);
	type("#pr");
	await waitFor(() => assert.deepEqual(options(), ["project/active"]));
	fireEvent.keyDown(node, { key: "Enter", keyCode: 13 });
	assert.equal(view.state.doc.toString(), "#project/active");
	await page.close(ctx);
});

it("shares Editor properties and keeps a pending input private across schemes; outline jumps to the body", async () => {
	const { page, saves } = await openNote("---\ntitle: Old # retain\n---\n# First\n\n## Next\n");
	const { view } = editor();
	const { user, screen } = page;
	await user.click(screen.getByRole("button", { name: "Note actions" }));
	await user.click(await screen.findByRole("menuitem", { name: "Properties" }));
	await waitFor(() => assert.ok(document.activeElement?.hasAttribute("data-editor-property-toggle")));
	await user.click(screen.getByRole("button", { name: "Edit title" }));
	const input = document.querySelector<HTMLInputElement>("[data-editor-frontmatter-input]")!;
	await user.clear(input);
	await user.type(input, "New");
	for (const viewport of [PHONE, DESKTOP])
		for (const theme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, theme);
			assert.equal(input.value, "New");
			assert.ok(document.activeElement === input);
		}
	assert.equal(saves.length, 0);
	await user.keyboard("{Enter}");
	await waitFor(() => assert.ok(view.state.doc.toString().startsWith("---\ntitle: New # retain\n---\n")));
	await user.click(screen.getByRole("button", { name: "Outline" }));
	await user.click(screen.getByRole("button", { name: "Heading 2: Next" }));
	// The cursor moves synchronously, but React paints the active row on its next commit.
	await waitFor(() => {
		assert.equal(view.state.doc.lineAt(view.state.selection.main.head).number, 6);
		assert.equal(view.hasFocus, true);
		assert.equal(screen.getByRole("button", { name: "Heading 2: Next" }).getAttribute("aria-current"), "location");
	});
	const more = screen.getByRole("button", { name: "Note actions" });
	const bar = more.closest("header")!;
	await checkPaneChrome(page, bar, [screen.getByRole("button", { name: "Outline" }), more]);
	await page.close(ctx);
});

it("keeps focus, scroll, selection and undo while autosaving; preserves newer edits on conflict", async () => {
	const { page, saves, disk } = await openNote(`---\ntitle: Draft\n---\n${"Paragraph\n\n".repeat(220)}`);
	const { view, node } = editor();
	const at = view.state.doc.line(250).from;
	let release!: () => void;
	disk.pause = new Promise<void>((resolve) => {
		release = resolve;
	});
	view.focus();
	view.dispatch({
		changes: { from: at, insert: "added" },
		selection: { anchor: at, head: at + 5 },
		scrollIntoView: true,
		userEvent: "input.type",
	});
	await waitFor(() => assert.ok(view.scrollDOM.scrollTop > 100));
	const top = view.scrollDOM.scrollTop;
	const y = node.getBoundingClientRect().top;
	await waitFor(() => assert.equal(saves.length, 1), { timeout: 4000 });
	const saving = view.state.doc;
	insertTableShortcut(node);
	assert.equal(view.state.doc === saving, true);
	assert.ok(Math.abs(y - node.getBoundingClientRect().top) < 2);
	assert.ok(view.hasFocus);
	release();
	await waitFor(() => assert.ok(Boolean(document.querySelector("[data-flint-status=clean]"))));
	assert.equal(view.scrollDOM.scrollTop, top);
	assert.ok(view.hasFocus);
	assert.ok(editor().view === view);
	assert.equal(view.state.selection.main.head, at + 5);
	assert.equal(view.state.selection.main.anchor, at);
	assert.ok(undo(view));
	assert.notEqual(view.state.doc.toString(), disk.content);
	disk.hash = "b".repeat(64);
	disk.content = "other";
	fireEvent.keyDown(node, { key: "s", ctrlKey: true, keyCode: 83 });
	await waitFor(() => assert.ok(Boolean(document.querySelector("[data-flint-conflict]"))));
	assert.equal(saves[1]?.expectedSha256, "1".repeat(64));
	assert.notEqual(view.state.doc.toString(), "other");
	await page.close(ctx);
});

function openImageChooser(input: HTMLInputElement) {
	// Let the input capture its insertion point, without opening a native dialog in the fixture.
	document.addEventListener("click", (event) => event.preventDefault(), { once: true });
	fireEvent.click(input);
}

async function pngFile(name: string) {
	const canvas = document.createElement("canvas");
	canvas.width = 100;
	canvas.height = 80;
	return new File([await (await fetch(canvas.toDataURL())).blob()], name, { type: "image/png" });
}

function pasteImage(node: HTMLElement, file: File) {
	const clipboardData = new DataTransfer();
	clipboardData.items.add(file);
	assert.equal(
		node.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true, composed: true }),
		),
		false,
	);
}

it("reports a refused second image paste and does not replace a late selection", async () => {
	const text = "Original selection\nUnrelated text\n";
	const { page, assetDisk, assets, writes } = await openNote(text);
	const { view, node } = editor();
	const first = await pngFile("first.png");
	const second = await pngFile("second.png");
	const delayed = Promise.withResolvers<void>();
	assetDisk.pause = delayed.promise;
	const startOfUnrelated = text.indexOf("Unrelated");
	view.focus();
	view.dispatch({ selection: { anchor: 0, head: 8 } });
	try {
		pasteImage(node, first);
		await waitFor(() => assert.deepEqual(writes, ["/vault/sub/first.png"]));
		view.dispatch({ selection: { anchor: startOfUnrelated, head: startOfUnrelated + 9 } });
		insertTableShortcut(node);
		assert.equal(view.state.doc.toString(), text);
		pasteImage(node, second);
		await waitFor(() =>
			assert.match(page.screen.getByRole("alert").textContent ?? "", /This image was not accepted/),
		);
		assert.equal(writes.length, 1);
	} finally {
		delayed.resolve();
	}
	await waitFor(() =>
		assert.match(
			page.screen.getByRole("alert").textContent ?? "",
			/Saved image to \/vault\/sub\/first\.png, but did not insert it/,
		),
	);
	assert.equal(view.state.doc.toString(), text);
	assert.equal(view.state.selection.main.from, startOfUnrelated);
	assert.equal(view.state.selection.main.to, startOfUnrelated + 9);
	assert.equal(assets.has("/vault/sub/first.png"), true);
	assert.equal(assets.has("/vault/sub/second.png"), false);
	// The refusal is retryable; an unchanged, intentional selection still accepts the image.
	view.dispatch({ selection: { anchor: text.length } });
	pasteImage(node, second);
	await waitFor(() => assert.equal(view.state.doc.toString(), `${text}![[second.png]]\n`));
	assert.deepEqual(writes, ["/vault/sub/first.png", "/vault/sub/second.png"]);
	await page.close(ctx);
});

it("binds a file chooser to the selection at opening and refuses to replace text after a deferred write", async () => {
	const text = "Original selection\nUnrelated text\n";
	const { page, assetDisk, assets, writes } = await openNote(text);
	const { view } = editor();
	const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
	const file = await pngFile("chosen.png");
	const chosenFile = () => fireEvent.change(input, { target: { files: [file] } });
	const range = { anchor: 0, head: 8 };
	view.focus();
	view.dispatch({ selection: range });
	openImageChooser(input);
	view.dispatch({ selection: { anchor: text.indexOf("Unrelated") } });
	chosenFile();
	await waitFor(() => assert.match(page.screen.getByRole("alert").textContent ?? "", /not saved or inserted/));
	assert.deepEqual(writes, []);
	assert.equal(view.state.doc.toString(), text);

	view.dispatch({ selection: range });
	openImageChooser(input);
	const delayed = Promise.withResolvers<void>();
	assetDisk.pause = delayed.promise;
	try {
		chosenFile();
		await waitFor(() => assert.deepEqual(writes, ["/vault/sub/chosen.png"]));
		view.dispatch({ changes: { from: text.indexOf("Unrelated"), insert: "New " }, selection: range });
	} finally {
		delayed.resolve();
	}
	await waitFor(() =>
		assert.match(
			page.screen.getByRole("alert").textContent ?? "",
			/Saved image to \/vault\/sub\/chosen\.png, but did not insert it/,
		),
	);
	assert.equal(assets.has("/vault/sub/chosen.png"), true);
	assert.equal(view.state.doc.toString(), "Original selection\nNew Unrelated text\n");
	assert.equal(view.state.selection.main.from, range.anchor);
	assert.equal(view.state.selection.main.to, range.head);
	await page.close(ctx);
});

it("inserts, resizes and repaints a replaced crop immediately without changing the note or reloading", async () => {
	const { page, writes } = await openNote("");
	const { view, root } = editor();
	view.focus();
	const file = await pngFile("example.png");
	const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
	openImageChooser(input);
	fireEvent.change(input, { target: { files: [file] } });
	const image = () => root.querySelector<HTMLImageElement>(".cm-md-image img");
	await waitFor(() => assert.equal(image()?.naturalWidth, 100));
	const grip = root.querySelector<HTMLElement>(".cm-md-image-resize")!;
	fireEvent.pointerDown(grip, { clientX: 0 });
	fireEvent.pointerUp(window, { clientX: 40 });
	await waitFor(() => assert.equal(image()?.getAttribute("width"), "140"));
	const source = view.state.doc.toString();
	const url = image()!.src;
	const cropWidth = () => document.querySelector<HTMLImageElement>("[data-flint-crop-dialog] img")?.naturalWidth;
	root.querySelector<HTMLButtonElement>(".cm-md-image-crop")!.click();
	await waitFor(() => assert.equal(cropWidth(), 100));
	await page.user.click(page.screen.getByRole("checkbox", { name: "Replace the original file" }));
	await page.user.click(page.screen.getByRole("button", { name: "Save cropped image" }));
	await waitFor(() => assert.equal(image()?.naturalWidth, 80));
	assert.notEqual(image()!.src, url);
	assert.equal(image()?.getAttribute("width"), "140");
	assert.equal(view.state.doc.toString(), source);
	assert.equal(writes.length, 2);
	assert.equal(writes[0], writes[1]);
	assert.ok(editor().view === view);
	assert.match(source, /example\.png\|140/);
	// Save a copy next. The new embed must render without reloading the note either.
	root.querySelector<HTMLButtonElement>(".cm-md-image-crop")!.click();
	await waitFor(() => assert.equal(cropWidth(), 80));
	await page.user.click(page.screen.getByRole("button", { name: "Save cropped image" }));
	await waitFor(() => assert.equal(image()?.naturalWidth, 64));
	assert.match(view.state.doc.toString(), /example-cropped\.png\|140/);
	assert.notEqual(writes[1], writes[2]);
	assert.ok(editor().view === view);
	await page.close(ctx);
});

it("keeps the editor, selection, scroll and undo through Reading and opens Source Find", async () => {
	const content = "---\ntitle: Draft\n---\n" + "Paragraph\n\n".repeat(180);
	const { page } = await openNote(content);
	const { screen, user } = page;
	const choose = async (label: string) => {
		await user.click(screen.getByRole("button", { name: "Note actions" }));
		await user.click(await screen.findByRole("menuitemradio", { name: label }));
	};
	await choose("Source");
	const { view, node, root } = editor();
	const position = view.state.doc.line(240).from;
	view.focus();
	view.dispatch({
		changes: { from: position, insert: "needle " },
		selection: { anchor: position, head: position + 6 },
		scrollIntoView: true,
		userEvent: "input.type",
	});
	await waitFor(() => assert.ok(view.scrollDOM.scrollTop > 100));
	const top = view.scrollDOM.scrollTop;
	const toggle = (target: HTMLElement) => fireEvent.keyDown(target, { key: "E", ctrlKey: true, shiftKey: true });
	toggle(node);
	const reading = () => document.querySelector<HTMLElement>("[data-flint-reading]");
	await waitFor(() => {
		assert.ok(reading()?.textContent?.includes("needle"));
		assert.equal(document.activeElement === reading(), true);
		assert.equal(node.getBoundingClientRect().width > 0, true);
		assert.equal(getComputedStyle(node).visibility, "hidden");
	});
	toggle(reading()!);
	await waitFor(() => {
		assert.equal(Boolean(reading()), false);
		assert.equal(view.hasFocus, true);
		assert.equal(view.scrollDOM.scrollTop, top);
	});
	assert.equal(editor().view === view, true);
	assert.equal(view.state.selection.main.anchor, position);
	assert.equal(view.state.selection.main.head, position + 6);
	assert.equal(root.host.getAttribute("data-flint-live-preview"), "false");
	assert.equal(undo(view), true);
	assert.equal(view.state.doc.toString(), content);

	await choose("Live preview");
	await choose("Reading");
	await user.click(screen.getByRole("button", { name: "Find in source" }));
	const search = () => root.querySelector<HTMLInputElement>(".cm-search input[name=search]");
	await waitFor(() => {
		assert.equal(Boolean(reading()), false);
		assert.equal(Boolean(search() && root.activeElement === search()), true);
	});
	assert.equal(editor().view === view, true);
	assert.equal(root.host.getAttribute("data-flint-live-preview"), "false");
	fireEvent.change(search()!, { target: { value: "Paragraph" } });
	await waitFor(() => assert.ok(root.querySelectorAll(".cm-searchMatch").length > 0));
	await page.close(ctx);
});

it("does not cancel a pending crop write or apply its reply to a different target", async () => {
	const canvas = document.createElement("canvas");
	canvas.width = 100;
	canvas.height = 80;
	const content = "# Note\n\n![sample](example.png)\n";
	const cropped = content.replace("example.png", "example-cropped.png");
	const { page, root, assetDisk, assets, writes, render, guard } = await openNote(content, {
		"/vault/sub/example.png": canvas.toDataURL("image/png").split(",")[1]!,
	});
	const { view, root: shadow } = editor();
	const { screen, user } = page;
	const dialog = () => document.querySelector("[data-flint-crop-dialog]");
	const imageWidth = () => shadow.querySelector<HTMLImageElement>(".cm-md-image img")?.naturalWidth;
	const cropWidth = () => dialog()?.querySelector("img")?.naturalWidth;
	const isClean = () => Boolean(document.querySelector("[data-flint-status=clean]"));
	const openCrop = async (width: number) => {
		await waitFor(() => assert.equal(imageWidth(), width));
		shadow.querySelector<HTMLButtonElement>(".cm-md-image-crop")!.click();
		await waitFor(() => assert.equal(cropWidth(), width));
	};
	const cancel = () => screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
	const save = () => screen.getByRole("button", { name: "Save cropped image" });
	await openCrop(100);
	await user.click(cancel());
	assert.equal(Boolean(dialog()), false);
	assert.deepEqual(writes, []);
	assert.equal(view.state.doc.toString(), content);

	await openCrop(100);
	const writing = Promise.withResolvers<void>();
	assetDisk.pause = writing.promise;
	try {
		await user.click(save());
		await waitFor(() => assert.equal(writes.length, 1));
		assert.equal(cancel().disabled, true);
		fireEvent.click(cancel());
		assert.equal(dialog()?.querySelector("[role=dialog]")?.getAttribute("aria-busy"), "true");
		assert.equal(guard()?.(), true);
		assert.equal(view.state.doc.toString(), content);
	} finally {
		writing.resolve();
	}
	await waitFor(() => assert.equal(Boolean(dialog()), false));
	assert.equal(view.state.doc.toString(), cropped);
	await waitFor(() => assert.equal(imageWidth(), 80));

	// Clean the draft, then force a host target change despite the local navigation guard.
	// The second note contains the same embed, so checking just the source slice is not enough.
	await waitFor(() => assert.equal(isClean(), true), {
		timeout: 4000,
	});
	await openCrop(80);
	const delayed = Promise.withResolvers<void>();
	assetDisk.pause = delayed.promise;
	try {
		await user.click(save());
		await waitFor(() => assert.equal(writes.length, 2));
		const next = `${root}/sub/New.md`;
		render(next);
		await waitFor(() => assert.equal(Boolean(dialog()), false));
		assert.equal(editor().view === view, true);
	} finally {
		delayed.resolve();
	}
	await waitFor(() => assert.equal(editor().node.getAttribute("aria-label"), "New.md"));
	assert.equal(assets.has(writes[1]!), true);
	assert.equal(editor().view.state.doc.toString(), cropped);
	assert.equal(view.state.doc.toString(), cropped);
	await page.close(ctx);
});
