import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { Text } from "@codemirror/state";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	ThingsList,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	builtInPlugin,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { boundedExcerpt, mayShareExcerpt, selectedExcerpt } from "../../../shared/markdown-source/share-context.ts";
import {
	buildFrontmatterDecorations,
	buildShikiDecorations,
} from "../../../shared/markdown-source/shiki-decorations.ts";
import {
	classifyLivePreviewLinkHref,
	decodeSentinelImagePath,
	EDITOR_FILE_EXTENSIONS,
	EDITOR_MAX_BYTES,
	EDITOR_SAVE_PART_CHARS,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorLivePreviewPreference,
	EditorProseFontPreference,
	EditorService,
	encodeSentinelImagePath,
	extractMachineFromAddress,
	inferMarkdownImageMime,
	LruQueryCache,
	matchFuzzyPath,
	narrowCachedCandidates,
	parseMarkdownFrontmatter,
	parseMarkdownLinkTarget,
	resolveRelativeMarkdownImagePath,
	slugifyMarkdownHeading,
	splitHighlightedLabel,
	tokenizeFrontmatterSpans,
} from "../contract.ts";
import { editorPaneRoute, encodeShowPartSpot } from "../contract.web.ts";
import { computeContentSha256, decodeEditableUtf8, readEditorSnapshot } from "../file-ops.ts";
import { SaveParts, saveInParts, savePartsOf } from "../save-parts.ts";

it("bounds excerpts to an explicit primary range and omits common credential text", () => {
	const doc = Text.of(["hidden", "selected", "tail"]);
	assert.equal(selectedExcerpt(doc, 0, 0), null);
	assert.equal(selectedExcerpt(doc, 0, doc.length), null);
	assert.deepEqual(selectedExcerpt(doc, 7, 15), { text: "selected", firstLine: 2, lastLine: 2, truncated: false });
	const long = Text.of([`${"a".repeat(1199)}🚀${"b".repeat(40)}`, "tail"]);
	assert.deepEqual(selectedExcerpt(long, 0, long.length - 4), {
		text: "a".repeat(1199),
		firstLine: 1,
		lastLine: 1,
		truncated: true,
	});
	assert.equal(mayShareExcerpt("/work/.env.local", "anything"), false);
	assert.equal(mayShareExcerpt("/work/conf.yml", "password: not-for-sharing"), false);
	assert.equal(mayShareExcerpt("/work/app.ts", "const value = 42;"), true);
});

it("keeps the parts of a long save in order, whole characters and apart by caller", () => {
	const text = `${"a".repeat(EDITOR_SAVE_PART_CHARS - 1)}🚀${"b".repeat(EDITOR_SAVE_PART_CHARS)}`;
	const parts = savePartsOf(text);
	assert.equal(parts.length, 3);
	assert.equal(parts.join(""), text);
	assert.ok(parts.every((part) => part.length <= EDITOR_SAVE_PART_CHARS && part.isWellFormed()));
	assert.deepEqual(savePartsOf(""), [""]);

	const kept = new SaveParts();
	const target = {
		workspace: ids.workspace("upload"),
		machine: ids.thing("upload-machine", Machine),
		path: "/file.txt",
		expectedSha256: "initial-revision",
	};
	const upload = { id: "fixture-upload-1", parts: 2 };
	const add = (index: number, chunk = "part") => kept.add("ann", target, upload, index, chunk);
	const finish = (tail = "tail") => kept.take("ann", target, upload, tail);
	add(0, "one ");
	add(1, "two ");
	assert.throws(() => kept.take("bob", target, upload, "tail"), /did not arrive/);
	assert.equal(finish(), "one two tail");
	assert.throws(() => finish(), /did not arrive/, "parts are used once");
	add(0);
	assert.throws(() => finish(), /did not arrive/, "a valid prefix missing its last staged part is refused");
	assert.throws(() => add(1), /did not arrive/, "refused finalization discards its staged parts");
	add(0);
	assert.throws(() => add(0), /did not arrive/, "duplicate index invalidates the upload");
	add(0);
	assert.throws(() => add(2), /did not arrive/, "gaps and indexes beyond the declared count are refused");
	add(0);
	add(1);
	assert.throws(() => add(2), /did not arrive/, "an extra part invalidates a complete upload");
	add(0);
	assert.throws(() => kept.take("ann", target, { ...upload, parts: 1 }, "tail"), /did not arrive/);
	add(0);
	assert.throws(
		() => kept.add("ann", { ...target, expectedSha256: "another-revision" }, upload, 1, "part"),
		/did not arrive/,
	);
	add(0);
	add(1);
	assert.throws(() => finish("a".repeat(EDITOR_SAVE_PART_CHARS + 1)), /did not arrive/);

	for (let n = 2; n <= 6; n++) kept.add("ann", target, { id: `fixture-upload-${n}`, parts: 1 }, 0, "kept");
	assert.throws(() => kept.take("ann", target, { id: "fixture-upload-2", parts: 1 }, "tail"), /did not arrive/);
	assert.equal(kept.take("ann", target, { id: "fixture-upload-6", parts: 1 }, "tail"), "kepttail");

	const large = { id: "fixture-upload-bytes", parts: 6 };
	const chunk = "界".repeat(EDITOR_SAVE_PART_CHARS);
	for (let index = 0; index < 5; index++) kept.add("ann", target, large, index, chunk);
	assert.throws(() => kept.add("ann", target, large, 5, chunk), /2 MiB/, "staging is capped by bytes");
	const tailLimit = { ...large, parts: 5 };
	for (let index = 0; index < 5; index++) kept.add("ann", target, tailLimit, index, chunk);
	assert.throws(() => kept.take("ann", target, tailLimit, chunk), /2 MiB/, "the tail shares the byte budget");
});

it("expires an incomplete upload even if more parts keep arriving", (test) => {
	test.mock.timers.enable({ apis: ["setTimeout"] });
	const kept = new SaveParts();
	const target = {
		workspace: ids.workspace("upload"),
		machine: ids.thing("upload-machine", Machine),
		path: "/file.txt",
		expectedSha256: "initial-revision",
	};
	const upload = { id: "fixture-expired-upload", parts: 2 };
	kept.add("ann", target, upload, 0, "first");
	test.mock.timers.tick(59_000);
	kept.add("ann", target, upload, 1, "second");
	test.mock.timers.tick(1_000);
	assert.throws(() => kept.take("ann", target, upload, "end"), /did not arrive/);
});

it("bounds excerpts to the visible body without changing file line numbers", () => {
	const doc = Text.of(["---", "title: hidden", "---", "body", "more", "tail"]);
	const floor = doc.line(4).from;
	assert.equal(selectedExcerpt(doc, 0, doc.length, floor), null);
	assert.equal(selectedExcerpt(doc, floor, doc.length, floor), null);
	assert.equal(selectedExcerpt(doc, 0, floor, floor), null);
	assert.equal(selectedExcerpt(doc, floor, floor + 1, doc.length + 1), null);
	assert.equal(selectedExcerpt(doc, -1, floor + 1, floor), null);
	assert.equal(selectedExcerpt(doc, floor, doc.length + 1, floor), null);
	assert.deepEqual(selectedExcerpt(doc, doc.line(2).from, doc.line(6).from, floor), {
		text: "body\nmore\n",
		firstLine: 4,
		lastLine: 5,
		truncated: false,
	});
	assert.deepEqual(selectedExcerpt(doc, 4, 17), {
		text: "title: hidden",
		firstLine: 2,
		lastLine: 2,
		truncated: false,
	});
});

it("bounds raw cell excerpts without splitting a surrogate at the cap", () => {
	const text = `${"a".repeat(1199)}🚀${"b".repeat(40)}`;
	assert.deepEqual(boundedExcerpt(text, 0, text.length), { text: "a".repeat(1199), truncated: true });
	assert.deepEqual(boundedExcerpt(text, 1199, 1201), { text: "🚀", truncated: false });
	assert.equal(boundedExcerpt(text, 1201, 1201), null);
	assert.equal(boundedExcerpt(text, NaN, 1), null);
	assert.equal(boundedExcerpt("  ", 0, 2), null);
});

it("bounds snapshot reads, rejects size changes and closes the reader on every path", async () => {
	let size = 2 * 1024 * 1024 + 1;
	let closed = 0;
	const lengths: number[] = [];
	const env = {
		openBinaryReader: async () => ({
			ok: true,
			value: {
				info: async () => ({ ok: true, value: { size, mtimeMs: 123 } }),
				read: async (_offset: number, length: number) => {
					lengths.push(length);
					return { ok: true, value: new Uint8Array(3) };
				},
				close: async () => {
					closed++;
				},
			},
		}),
	} as unknown as Parameters<typeof readEditorSnapshot>[0];
	await assert.rejects(readEditorSnapshot(env, "fixture", context), /2 MiB/);
	assert.deepEqual(lengths, []);
	size = 2;
	await assert.rejects(readEditorSnapshot(env, "fixture", context), /changed/);
	size = 3;
	assert.equal((await readEditorSnapshot(env, "fixture", context))?.mtimeMs, 123);
	assert.deepEqual(lengths, [3, 4]);
	assert.equal(closed, 3);
});

it("validates UTF-8 text, maps Shiki tokens to CM6 decorations, and parses FilePane routes", () => {
	const bytes = new TextEncoder().encode("export const x = 42;\n");
	assert.equal(EDITOR_FILE_EXTENSIONS.includes("csv"), false, "csv defaults to Office Grid viewer");
	assert.equal(EDITOR_FILE_EXTENSIONS.includes("tsv"), false, "tsv defaults to Office Grid viewer");
	assert.equal(EditorLineWrapPreference.default, true, "soft line wrapping is enabled by default");
	assert.equal(EditorLineWrapPreference.migrate?.(false, 1), false, "migrates saved v1 boolean");
	assert.equal(EditorLineWrapPreference.migrate?.("bad", 1), true, "falls back to v2 default");
	assert.equal(EditorLivePreviewPreference.default, true, "Markdown live preview is enabled by default");
	assert.equal(
		EditorFontSizePreference.default,
		14,
		"consistent 14px (0.875rem) default font size across view/edit/source",
	);
	assert.equal(EditorFontSizePreference.migrate?.(16, 3), 16, "migrates valid saved font size");
	assert.equal(EditorFontSizePreference.migrate?.(99, 1), 14, "falls back to 14px for out-of-range legacy font size");
	assert.equal(EditorProseFontPreference.default, "sans", "rendered prose defaults to sans-serif");

	// Parses YAML & TOML frontmatter and decorates frontmatter keys/values in CodeMirror
	const mdSample = [
		"---",
		'title: "Practical Typography Notes"',
		"date: 2026-12-24",
		"tags: [typography, markdown, roam]",
		"aliases:",
		"  - butterick",
		"  - prose",
		"---",
		"",
		"# Heading One",
		"Body paragraph.",
	].join("\n");
	const fm = parseMarkdownFrontmatter(mdSample);
	assert.ok(fm !== null);
	assert.equal(fm.format, "yaml");
	assert.equal(fm.entries.length, 4);
	assert.deepEqual(fm.entries[2], { key: "tags", value: ["typography", "markdown", "roam"], kind: "tags" });
	assert.deepEqual(fm.entries[3], { key: "aliases", value: ["butterick", "prose"], kind: "list" });
	assert.match(fm.body, /^# Heading One/);

	const fmDeco = buildFrontmatterDecorations(Text.of(mdSample.split("\n")));
	let fmSpans = 0;
	fmDeco.between(0, mdSample.length, () => {
		fmSpans += 1;
	});
	assert.ok(fmSpans >= 10, "highlights YAML frontmatter fences, keys, punctuation, and scalar/list values");

	const tokenizedFm = tokenizeFrontmatterSpans(mdSample);
	assert.ok(tokenizedFm !== null);
	assert.ok(
		tokenizedFm.spans.some((s) => s.role === "variable"),
		"tokenizes YAML keys as Shiki variable",
	);
	assert.ok(
		tokenizedFm.spans.some((s) => s.role === "number"),
		"tokenizes ISO dates/numbers",
	);
	assert.equal(decodeEditableUtf8(bytes), "export const x = 42;\n");

	// Rejects binary NUL bytes
	assert.throws(() => decodeEditableUtf8(new Uint8Array([0x89, 0x50, 0x00, 0x0a])), /Binary file/);

	// Maps host Shiki `CodeColors` onto sorted CodeMirror 6 `DecorationSet` classes
	const doc = Text.of(["const answer = 42;", "// done"]);
	const deco = buildShikiDecorations(doc, {
		from: 0,
		lines: [
			[
				{ content: "const", color: "var(--semantic-color-text-code-keyword)" },
				{ content: " ", color: undefined },
				{ content: "answer", color: "var(--semantic-color-text-code-variable)" },
				{ content: " = ", color: "var(--semantic-color-text-code-punctuation)" },
				{ content: "42", color: "var(--semantic-color-text-code-number)" },
			],
			[{ content: "// done", color: "var(--semantic-color-text-code-comment)" }],
		],
	});
	let count = 0;
	deco.between(0, doc.length, () => {
		count += 1;
	});
	assert.equal(count, 5);

	// Extracts machine from `~side/pi.files.file/<machine>/<path…>`
	const mach = ids.thing("dev-box", Machine);
	const found = extractMachineFromAddress(
		`https://roam.local/s/123~side/pi.files.file/${mach}/home/pi/app.ts`,
		"/home/pi/app.ts",
	);
	assert.equal(found, mach);
	const other = ids.thing("other-host", Machine);
	assert.equal(
		extractMachineFromAddress(
			`https://roam.local/s/123~side/pi.files.file/${other}/tmp/file.ts~side/pi.files.file/${mach}/home/pi/app.ts`,
			"/home/pi/app.ts",
		),
		mach,
	);

	assert.equal(
		extractMachineFromAddress(
			`~side/pi.files.file/${other}/home/pi/app.ts~side/pi.files.file/${mach}/home/pi/app.ts`,
			"/home/pi/app.ts",
		),
		undefined,
	);
	assert.equal(
		extractMachineFromAddress(`~side/pi.files.file/${mach}/home/pi/app.ts/extra`, "/home/pi/app.ts"),
		undefined,
	);
	// Round-trips `Shows.showPart` spot encoding
	const encoded = encodeShowPartSpot({ machine: mach, path: "/home/pi/Makefile", line: 18 });
	const parsed = editorPaneRoute.parse([encoded]);
	assert.deepEqual(parsed?.value, { machine: mach, path: "/home/pi/Makefile", line: 18 });
	assert.deepEqual(editorPaneRoute.format(parsed?.value), [encoded]);

	// Fuzzy path matcher ranks basename matches highest, emits UTF-16 marks, narrows cached lists, and evicts LRU entries.
	const mBase = matchFuzzyPath("edview", "plugins/editor/editor-view.tsx");
	const mDeep = matchFuzzyPath("edview", "docs/archive/ed-old-review-notes.txt");
	assert.ok(mBase !== null && mDeep !== null);
	assert.ok(mBase.score > mDeep.score);
	const segs = splitHighlightedLabel("editor-view.tsx", [0, 1, 7, 8, 9, 10]);
	assert.equal(segs[0]?.highlighted, true);
	assert.equal(segs[0]?.text, "ed");

	const narrowed = narrowCachedCandidates(
		[
			{ path: "/ws/Makefile", displayPath: "Makefile", kind: "file" },
			{ path: "/ws/src/main.ts", displayPath: "src/main.ts", kind: "file" },
		],
		"make",
	);
	assert.equal(narrowed.length, 1);
	assert.equal(narrowed[0]?.displayPath, "Makefile");

	const cache = new LruQueryCache<number>(2, 1000);
	cache.set("a", 1, 100);
	cache.set("b", 2, 100);
	assert.equal(cache.get("a", 200), 1); // refreshes "a"
	cache.set("c", 3, 200); // evicts "b"
	assert.equal(cache.get("b", 250), undefined);
	assert.equal(cache.get("a", 250), 1);
	assert.equal(cache.get("a", 1500), undefined); // TTL expired

	// Relative Markdown link & image resolution + scheme/escape guards
	assert.deepEqual(parseMarkdownLinkTarget("/workspace/docs/guide.md", "../src/app.ts#L42"), {
		kind: "workspace",
		path: "/workspace/src/app.ts",
		line: 42,
	});
	assert.deepEqual(parseMarkdownLinkTarget("/workspace/docs/guide.md", "#Section Heading"), {
		kind: "anchor",
		fragment: "Section Heading",
	});
	assert.deepEqual(parseMarkdownLinkTarget("/workspace/docs/guide.md", "https://example.com/a"), {
		kind: "external",
		href: "https://example.com/a",
	});
	assert.equal(parseMarkdownLinkTarget("/workspace/docs/guide.md", "javascript:alert(1)"), null);
	assert.equal(parseMarkdownLinkTarget("/workspace/docs/guide.md", "../../../../outside.md"), null);
	assert.equal(
		resolveRelativeMarkdownImagePath("/workspace/docs/guide.md", "./assets/arch.svg"),
		"/workspace/docs/assets/arch.svg",
	);
	assert.equal(resolveRelativeMarkdownImagePath("/workspace/docs/guide.md", "https://example.com/a.png"), null);
	assert.equal(inferMarkdownImageMime("/workspace/docs/assets/arch.svg"), "image/svg+xml");
	assert.equal(decodeSentinelImagePath(encodeSentinelImagePath("/workspace/a.png")), "/workspace/a.png");
	assert.equal(slugifyMarkdownHeading("How It Works!"), "how-it-works");
	assert.deepEqual(classifyLivePreviewLinkHref("./SPEC.md"), { kind: "local", raw: "./SPEC.md" });
	assert.equal(classifyLivePreviewLinkHref("javascript:void(0)"), null);
});

it("exposes rcarmo__editor__open in Code Mode and opens workspace files cleanly", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "editor-isolated-"));
	const pluginDir = await stagePlugin(isolated, "editor", ["vscode-jsonrpc"]);
	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const admin = await server.client(await owner(server, context), context);
		const machine = await admin.root(async (call) => {
			const things = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
			const held = await things.list.watch(call);
			try {
				const id = held.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
				assert.ok(id);
				return id;
			} finally {
				await held.stop();
			}
		}, context);
		const folder = join(server.home, "editor-workspace");
		await mkdir(folder);
		await writeFile(join(folder, "Makefile"), "all:\n\techo ok\n");
		const harness = await testHarness(
			server,
			{
				plugins: [pluginDir, TEST_PLACES, builtInPlugin("environments")],
				settings: "agent thing",
				location: { machine, folder: folder as FolderPath },
			},
			context,
		);
		try {
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const opened = await tools.rcarmo__editor__open({
									path: "Makefile",
									line: 2,
									machine: "${machine}"
								});
								const closed = await tools.rcarmo__editor__close({
									path: "Makefile"
								});
								return { opened, closed };
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Opened and closed Makefile in Editor.");
				},
			]);

			const turn = await harness.ask("Open Makefile in editor", context);
			assert.equal(turn.status, "done");
			assert.match(toolOutput, /\\"opened\\":true/);
			assert.match(toolOutput, /\\"closed\\":true/);
			assert.match(toolOutput, /\/editor-workspace\/Makefile/);
			const declared = (await server.host.registry(Preferences, context)).value;
			assert.ok(declared.has(EditorFontSizePreference.name), "registers EditorFontSizePreference v4 cleanly");
			assert.ok(declared.has(EditorLineWrapPreference.name), "registers EditorLineWrapPreference v2 cleanly");

			const { name: key, version } = EditorProseFontPreference;
			assert.ok(declared.has(key), "registers the prose font so Pi Roam can save it");
			await admin.root(async (call) => {
				const preference = await call.get(MyPreferences, { key });
				await preference.set({ version, value: "serif" }, call);
				await assert.rejects(() => preference.set({ version, value: "monospace" }, call));
			}, context);
			assert.deepEqual(
				await admin.root(async (call) => {
					const preference = await call.get(MyPreferences, { key });
					const current = await preference.current.watch(call);
					try {
						return current.value;
					} finally {
						await current.stop();
					}
				}, context),
				{ version, value: "serif" },
			);
			const path = join(folder, "shared-source.txt");
			await writeFile(path, "original version");
			await admin.root(async (call) => {
				const target = { workspace: harness.workspace, machine, path };
				const editor = await call.get(EditorService, {});
				const opened = await editor.readFile(target, call);
				assert.equal(opened.sha256, computeContentSha256("original version"));
				await writeFile(path, "newer version");
				const draft = { ...target, content: "local draft", expectedSha256: opened.sha256, force: true };
				const conflict = await editor.saveFile(draft, call);
				assert.equal(conflict.ok, false, "legacy force cannot bypass the revision check");
				assert.equal(conflict.remoteContent, "newer version");
				await writeFile(path, "latest version");
				const stale = await editor.saveFile({ ...draft, expectedSha256: conflict.remoteSha256 }, call);
				assert.equal(stale.ok, false);
				assert.equal(stale.remoteContent, "latest version");
				assert.equal(await readFile(path, "utf8"), "latest version");
				const current = { ...draft, expectedSha256: stale.remoteSha256 };
				const result = await editor.saveFile(current, call);
				assert.equal(result.ok, true);
				assert.equal(await readFile(path, "utf8"), "local draft");

				// Pi Roam closes the connection on a message over 1 MiB, so longer saves travel in parts.
				let revision = result.sha256;
				for (const content of ["line of text\n".repeat(150_000), "🚀é\n ".repeat(EDITOR_MAX_BYTES / 8)]) {
					assert.ok(
						Buffer.byteLength(content) > 1.7 * 1024 * 1024 && Buffer.byteLength(content) <= EDITOR_MAX_BYTES,
					);
					const large = await saveInParts(editor, { ...target, content, expectedSha256: revision }, call);
					assert.equal(large.ok, true);
					revision = large.sha256;
					assert.ok((await readFile(path, "utf8")) === content, "a large save arrives whole");
				}
				await assert.rejects(
					saveInParts(editor, { ...target, content: "é".repeat(1_100_000), expectedSha256: revision }, call),
					/2 MiB/,
				);
				const stagedTarget = { ...target, expectedSha256: revision };
				const partial = { id: "missing-final-staged-part", parts: 2 };
				await editor.savePart({ ...stagedTarget, upload: partial, index: 0, text: "valid prefix" }, call);
				await assert.rejects(
					editor.saveFile({ ...stagedTarget, content: "end", upload: partial }, call),
					/did not arrive/,
				);
				const otherPath = join(folder, "other-target.txt");
				await writeFile(otherPath, await readFile(path));
				const crossed = { id: "cross-target-fixture-upload", parts: 1 };
				await editor.savePart({ ...stagedTarget, upload: crossed, index: 0, text: "prefix" }, call);
				await assert.rejects(
					editor.saveFile({ ...stagedTarget, path: otherPath, content: "end", upload: crossed }, call),
					/did not arrive/,
				);
				assert.equal(computeContentSha256(await readFile(otherPath)), revision);
				assert.equal(computeContentSha256(await readFile(path)), revision, "refused saves change nothing");

				if (process.platform !== "win32" && process.getuid?.() !== 0) {
					const permissionPath = join(folder, "permissions.txt");
					await writeFile(permissionPath, "unchanged");
					const before = await stat(permissionPath);
					const permissionTarget = { workspace: harness.workspace, machine, path: permissionPath };
					assert.equal((await editor.readFile(permissionTarget, call)).writable, true);
					await chmod(permissionPath, 0o444);
					const readOnly = await editor.readFile(permissionTarget, call);
					assert.equal(readOnly.writable, false, "refresh notices filesystem write permission loss");
					assert.equal(readOnly.content, "unchanged");
					assert.equal(
						(await stat(permissionPath)).mtimeMs,
						before.mtimeMs,
						"the write probe does not touch the file",
					);
					await chmod(permissionPath, 0o644);
					assert.equal(
						(await editor.readFile(permissionTarget, call)).writable,
						true,
						"refresh clears read-only after write permission returns",
					);
				}

				await unlink(path);
				await assert.rejects(editor.saveFile({ ...draft, expectedSha256: result.sha256 }, call));
				await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" });
			}, context);

			assert.deepEqual(harness.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
