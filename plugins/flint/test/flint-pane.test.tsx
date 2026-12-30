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
import { fixturePage } from "../../../shared/test/component.ts";
import { FlintService, FlintUpdateLinksPreference } from "../contract.ts";
import flintWeb, { FlintFileViewer } from "../web.tsx";

async function openNote(content: string) {
	const machine = ids.thing("machine", Machine);
	const session = ids.session("flint");
	const root = "/vault";
	const path = `${root}/sub/Old.md`;
	const requests: boolean[] = [];
	const saves: { content: string; expectedSha256: string }[] = [];
	const disk = { content, hash: "a".repeat(64), pause: Promise.resolve() };
	const assets = new Map<string, string>();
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
								readNote: async () => ({
									machine,
									path,
									content: disk.content,
									size: content.length,
									mtimeMs: 123,
									sha256: disk.hash,
									writable: true,
								}),
								vaultIndex: async ({ folder, notePath }) => {
									assert.equal(notePath, path);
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
	page.render(
		<div data-coding-session={session} style={{ display: "flex", height: "90vh", width: "95vw" }}>
			<FlintFileViewer
				explicitMachine={machine}
				explicitFolder={root}
				file={{
					path,
					name: "Old.md",
					size: content.length,
					text: async () => "",
					url: async () => "",
					page: async () => "",
				}}
				onStatus={() => {}}
			/>
		</div>,
	);
	await waitFor(() =>
		assert.ok(Boolean(document.querySelector("[data-flint-cm]")?.shadowRoot?.querySelector(".cm-content"))),
	);
	await page.loaded();
	await waitFor(() => assert.ok(indexFolders.length > 0 && !!document.querySelector("[data-flint-status=clean]")));
	return { page, root, requests, indexFolders, saves, disk, assets, writes };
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

it("inserts, resizes and repaints a replaced crop immediately without changing the note or reloading", async () => {
	const { page, writes } = await openNote("");
	const { view, root } = editor();
	view.focus();
	const canvas = document.createElement("canvas");
	canvas.width = 100;
	canvas.height = 80;
	const file = new File([await (await fetch(canvas.toDataURL())).blob()], "example.png", { type: "image/png" });
	fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [file] } });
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
