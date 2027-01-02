import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	ThingsList,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import {
	builtInPlugin,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { FLINT_MAX_BYTES, FlintService, resolveRelativeMarkdownImagePath } from "../contract.ts";
import { FlintGraph } from "../graph-contract.ts";

it("builds the web facet and runs vault operations through the native machine", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "flint-isolated-"));
	try {
		const pluginDir = await stagePlugin(isolated, "flint", [
			"@codemirror",
			"@lezer",
			"@marijn",
			"@replit",
			"crelt",
			"katex",
			"pele",
			"style-mod",
			"w3c-keyname",
		]);
		const server = await testServer({ plugins: [isolated, TEST_PLACES, TEST_MODEL_PROVIDER] }, ctx);
		try {
			// Requesting the page builds the web facet with Chord's production import and asset rules.
			// A failed plugin can be omitted from an otherwise successful page.
			const page = await fetch(`http://127.0.0.1:${server.port}/`);
			await page.text();
			assert.deepEqual(server.errors, []);
			assert.equal(page.status, 200);
			const admin = await server.client(await owner(server, ctx), ctx);
			const root = join(server.home, "vault");
			await mkdir(join(root, ".obsidian"), { recursive: true });
			await mkdir(join(root, "sub"));
			const machine = await admin.root(async (call) => {
				const things = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
				const held = await things.list.watch(call);
				const machine = held.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
				await held.stop();
				assert.ok(machine);
				return machine;
			}, ctx);
			const harness = await testHarness(
				server,
				{
					plugins: [pluginDir, TEST_PLACES, builtInPlugin("environments")],
					settings: "agent thing",
					location: { machine, folder: root as FolderPath },
				},
				ctx,
			);
			try {
				await admin.root(async (call) => {
					const flint = await call.get(FlintService, {});
					const at = { workspace: harness.workspace, machine, folder: root };
					const nested = { ...at, folder: join(root, "sub") };
					assert.equal((await flint.vaultIndex(nested, call)).root, root);
					// An explicit bound scope keeps a plain nested folder and ignores its parent's config.
					const selected = { ...nested, exactFolder: true };
					const ancestorConfig = join(root, ".obsidian", "daily-notes.json");
					await writeFile(ancestorConfig, '{"folder":"ParentJournal","format":"YYYY"}');
					const outsideNote = await flint.createNote(
						{ ...at, path: "Outside.md", content: "indexed elsewhere [[Inside]]" },
						call,
					);
					const insideNote = await flint.createNote(
						{ ...selected, path: "Inside.md", content: "indexed here" },
						call,
					);
					assert.equal(insideNote.path, join(selected.folder, "Inside.md"));
					const selectedIndex = await flint.vaultIndex({ ...selected, notePath: insideNote.path }, call);
					assert.equal(selectedIndex.root, selected.folder);
					assert.equal(selectedIndex.hasObsidian, false);
					assert.equal(selectedIndex.dailyFolder, "");
					assert.equal(selectedIndex.dailyFormat, "YYYY-MM-DD");
					assert.deepEqual(
						selectedIndex.entries.map((entry) => entry.path),
						[insideNote.path],
					);
					assert.equal((await flint.searchNotes({ ...selected, query: "indexed" }, call)).hits.length, 1);
					assert.deepEqual((await flint.backlinks({ ...selected, path: insideNote.path }, call)).hits, []);
					assert.equal((await flint.resolveWikilink({ ...selected, note: "Outside" }, call)).kind, "missing");
					assert.equal(
						(await flint.resolveWikilink({ ...nested, note: "Outside" }, call)).resolvedPath,
						outsideNote.path,
					);
					assert.equal((await flint.setPropertyType({ ...selected, key: "title", type: "text" }, call)).ok, false);
					await assert.rejects(flint.listFolder({ ...selected, path: root }, call), /outside the vault/);
					await assert.rejects(flint.createNote({ ...selected, path: "../Escaped.md" }, call), /inside the vault/);
					await assert.rejects(flint.vaultIndex({ ...selected, machine: ids.thing("missing", Machine) }, call));
					await assert.rejects(flint.vaultIndex({ ...selected, machine: undefined }, call), /requires a machine/);
					await mkdir(join(selected.folder, ".obsidian"));
					await writeFile(join(selected.folder, ".obsidian", "daily-notes.json"), '{"folder":"LocalJournal"}');
					assert.equal((await flint.vaultIndex(selected, call)).dailyFolder, "LocalJournal");
					assert.equal((await flint.vaultIndex(nested, call)).root, selected.folder);
					await rm(join(selected.folder, ".obsidian"), { recursive: true });

					// Folder and template names from the picker and disk are not text-entry paths.
					const spaced = { ...selected, folder: `${selected.folder} ` };
					await mkdir(join(spaced.folder, ".obsidian"), { recursive: true });
					await writeFile(
						join(spaced.folder, ".obsidian", "daily-notes.json"),
						'{"folder":" Journal","template":" Template"}',
					);
					await writeFile(join(spaced.folder, " Template.md"), "Exact template");
					await writeFile(join(selected.folder, "Template.md"), "Trimmed sibling template");
					const spacedTarget = { ...at, folder: spaced.folder };
					const scoped = await flint.vaultIndex(spaced, call);
					assert.equal(scoped.root, spaced.folder);
					assert.equal(scoped.dailyFolder, " Journal");
					assert.equal(scoped.dailyTemplate, " Template");
					const template = await flint.readNote(
						{ ...spacedTarget, path: `${scoped.dailyTemplate}.md`, vaultOnly: true },
						call,
					);
					assert.equal(template.content, "Exact template");
					const daily = await flint.createNote(
						{ ...spaced, path: `${scoped.dailyFolder}/Today.md`, content: template.content },
						call,
					);
					assert.equal(daily.path, join(spaced.folder, " Journal", "Today.md"));
					assert.equal(
						(await flint.resolveTarget({ ...spacedTarget, path: daily.path }, call)).resolvedPath,
						daily.path,
					);
					assert.equal((await flint.listFolder({ ...spaced, path: spaced.folder }, call)).path, spaced.folder);
					await assert.rejects(readFile(join(selected.folder, " Journal", "Today.md")), { code: "ENOENT" });
					await assert.rejects(flint.vaultIndex({ ...spaced, folder: "" }, call), /requires a machine and folder/);

					const plain = join(server.home, "plain");
					const sub = join(plain, "chapter");
					await mkdir(sub, { recursive: true });
					const notePath = join(sub, "Page.md");
					await writeFile(notePath, "[[Sibling]]");
					await writeFile(join(plain, "Sibling.md"), "sibling");
					assert.equal(
						(await flint.readNote({ ...at, folder: plain, path: "Sibling.md", vaultOnly: true }, call)).content,
						"sibling",
					);
					await assert.rejects(flint.readNote({ ...at, path: "../plain/Sibling.md", vaultOnly: true }, call));
					await assert.rejects(flint.readNote({ ...at, path: notePath, vaultOnly: true }, call));
					const scope = { ...at, folder: plain, notePath };
					const plainIndex = await flint.vaultIndex(scope, call);
					assert.equal(plainIndex.root, plain);
					assert.equal(plainIndex.fileCount, 2);
					await mkdir(join(sub, ".obsidian"));
					const marked = await flint.vaultIndex(scope, call);
					assert.equal(marked.root, sub);
					assert.equal(marked.hasObsidian, true);
					assert.equal(marked.fileCount, 1);
					assert.equal((await flint.resolveWikilink({ ...at, note: "Old" }, call)).kind, "missing");
					await flint.createFolder({ ...at, path: "Notes" }, call);
					const old = await flint.createNote(
						{ ...at, path: "Notes/Old.md", content: "[out](../Other.md)\r\n" },
						call,
					);
					await assert.rejects(flint.createNote({ ...at, path: old.path }, call), /already exists/);
					await flint.createNote({ ...at, path: "Other.md", content: "[[Old|a]] [in](Notes/Old.md)\n" }, call);
					const rename = {
						...at,
						from: old.path,
						to: "Archive/2026/New Name.md",
						updateLinks: true,
						planOnly: false,
					};
					const third = join(root, "Third.md");
					const fixedTime = new Date("2026-01-01T00:00:00Z");
					// Preserve size and timestamps across both the preview and the checked apply.
					await writeFile(third, "[[Old]]");
					await utimes(third, fixedTime, fixedTime);
					assert.equal((await flint.renameEntry({ ...rename, planOnly: true }, call)).totalReplacements, 4);
					await writeFile(third, "[[Xxx]]");
					await utimes(third, fixedTime, fixedTime);
					const preview = await flint.renameEntry({ ...rename, planOnly: true }, call);
					assert.equal(preview.totalReplacements, 3);
					await assert.rejects(readFile(join(root, "Archive")), { code: "ENOENT" });
					await writeFile(third, "[[Old]]");
					await utimes(third, fixedTime, fixedTime);
					await assert.rejects(
						flint.renameEntry({ ...rename, expectedRevision: preview.revision }, call),
						/preview changed/,
					);
					const refreshed = await flint.renameEntry({ ...rename, planOnly: true }, call);
					assert.equal(refreshed.totalReplacements, 4);
					const applied = await flint.renameEntry({ ...rename, expectedRevision: refreshed.revision }, call);
					assert.deepEqual(applied.skipped, []);
					assert.equal(await readFile(third, "utf8"), "[[New Name]]");
					assert.equal(await readFile(applied.to, "utf8"), "[out](../../Other.md)\r\n");
					assert.equal(
						await readFile(join(root, "Other.md"), "utf8"),
						"[[New Name|a]] [in](./Archive/2026/New%20Name.md)\n",
					);
					await flint.renameEntry({ ...rename, from: "Archive", to: "Moved" }, call);
					assert.match(await readFile(join(root, "Other.md"), "utf8"), /Moved\/2026/);
					const note = await flint.readNote({ ...at, path: "Other.md" }, call);
					await writeFile(note.path, "external");
					assert.equal(
						(
							await flint.saveNote(
								{
									workspace: at.workspace,
									machine,
									path: note.path,
									expectedSha256: note.sha256,
									content: "stale",
								},
								call,
							)
						).ok,
						false,
					);
					assert.equal(await readFile(note.path, "utf8"), "external");
					const other = join(root, "OTHER.md");
					if (process.platform === "linux") {
						await writeFile(other, "different");
						await assert.rejects(
							flint.renameEntry({ ...rename, from: note.path, to: other }, call),
							/already exists/,
						);
						assert.equal(await readFile(other, "utf8"), "different");
						await rm(other);
					}
					await flint.renameEntry({ ...rename, from: note.path, to: other }, call);
					assert.equal(await readFile(other, "utf8"), "external");
					const image = { ...at, path: join(root, "media", "one.png"), base64: "AQID" };
					await flint.writeAsset(image, call);
					await assert.rejects(flint.writeAsset(image, call), /already exists/);
					const embeds = await flint.createNote(
						{ ...at, path: "Images.md", content: "![[one.png|200]] ![[media/one.png]]" },
						call,
					);
					await flint.renameEntry({ ...rename, from: image.path, to: "media/two.png" }, call);
					assert.equal(await readFile(embeds.path, "utf8"), "![[two.png|200]] ![[media/two.png]]");
					await flint.writeAsset({ ...image, path: join(root, "new.png") }, call);
					await flint.renameEntry({ ...rename, from: "media/two.png", to: "media/new.png" }, call);
					assert.equal(await readFile(embeds.path, "utf8"), "![[media/new.png|200]] ![[media/new.png]]");
					assert.equal(
						(await flint.resolveWikilink({ ...at, note: "media/new.png" }, call)).resolvedPath,
						join(root, "media/new.png"),
					);
					// Live preview tries paths relative to the source before vault paths.
					const refs = await flint.createNote(
						{ ...at, path: "refs/Images.md", content: "![[old.png|200]] ![[assets/inserted.png]]" },
						call,
					);
					for (const path of ["pictures/old.png", "refs/assets/inserted.png"])
						await flint.writeAsset({ ...image, path: join(root, path) }, call);
					for (const path of ["refs/pictures/new.png", "assets/inserted.png"])
						await flint.writeAsset({ ...image, path: join(root, path), base64: "BAUG" }, call);
					const variant = await flint.createNote(
						{ ...at, path: "Case.md", content: "![[Pictures/Old.png]]" },
						call,
					);
					const loadVariant = async () => {
						const embed = await readFile(variant.path, "utf8");
						const target = await flint.resolveWikilink({ ...at, note: embed.slice(3, -2) }, call);
						assert.equal(target.kind, "file");
						assert.equal(
							(await flint.readAsset({ ...at, path: target.resolvedPath }, call)).base64,
							image.base64,
						);
						return embed;
					};
					assert.equal(await loadVariant(), "![[Pictures/Old.png]]");
					await flint.renameEntry({ ...rename, from: "pictures/old.png", to: "pictures/new.png" }, call);
					assert.equal(await loadVariant(), "![[pictures/new.png]]");
					await flint.renameEntry(
						{ ...rename, from: "refs/assets/inserted.png", to: "refs/assets/renamed.png" },
						call,
					);
					const content = await readFile(refs.path, "utf8");
					const targets = [...content.matchAll(/!\[\[([^|\]]+)/g)].map((match) =>
						resolveRelativeMarkdownImagePath(refs.path, match[1]!),
					);
					assert.deepEqual(targets, [join(root, "pictures/new.png"), join(root, "refs/assets/renamed.png")]);
					for (const path of targets)
						assert.equal((await flint.readAsset({ ...at, path: path! }, call)).base64, image.base64);
					assert.equal(content, "![[../pictures/new.png|200]] ![[assets/renamed.png]]");
					// The viewer can load a local image even when its folder is not indexed.
					const hidden = await flint.createNote(
						{ ...at, path: "refs/Local.md", content: "![[.attachments/diagram.png]]" },
						call,
					);
					const hiddenPath = join(root, "refs/.attachments/diagram.png");
					await mkdir(join(root, "refs/.attachments"));
					await writeFile(hiddenPath, Buffer.from("BAUG", "base64"));
					await flint.writeAsset({ ...image, path: join(root, "shared/diagram.png") }, call);
					const checkLocalImage = async () => {
						const embed = await readFile(hidden.path, "utf8");
						assert.equal(embed, "![[.attachments/diagram.png]]");
						const path = resolveRelativeMarkdownImagePath(hidden.path, embed.slice(3, -2));
						assert.equal(path, hiddenPath);
						assert.equal((await flint.readAsset({ ...at, path }, call)).base64, "BAUG");
					};
					await checkLocalImage();
					await flint.renameEntry({ ...rename, from: "shared/diagram.png", to: "shared/renamed.png" }, call);
					await checkLocalImage();
					assert.equal((await flint.setPropertyType({ ...nested, key: "cost", type: "number" }, call)).ok, true);
					const types = join(root, ".obsidian/types.json");
					await writeFile(types, "[]");
					assert.equal((await flint.setPropertyType({ ...at, key: "cost", type: "text" }, call)).ok, false);
					assert.equal(await readFile(types, "utf8"), "[]");
					await assert.rejects(flint.createNote({ ...at, path: "../outside.md" }, call));
					const del = { ...at, path: other, mode: "trash" as const, recursive: false };
					if (process.platform !== "win32") {
						await symlink(other, join(root, "link.md"));
						await assert.rejects(flint.deleteEntry({ ...del, path: "link.md", mode: "permanent" }, call));
						await symlink(server.home, join(root, ".trash"));
						await assert.rejects(flint.deleteEntry(del, call));
						await assert.rejects(flint.createNote({ ...at, path: ".trash/outside.md" }, call));
						await rm(join(root, ".trash"));
					}
					await mkdir(join(root, ".trash"));
					await writeFile(join(root, ".trash/OTHER.md"), "older");
					const deleted = await flint.deleteEntry(del, call);
					assert.equal(await readFile(join(root, ".trash/OTHER.md"), "utf8"), "older");
					assert.equal(await readFile(deleted.trashedTo!, "utf8"), "external");
					await writeFile(join(root, "huge.md"), Buffer.alloc(FLINT_MAX_BYTES + 1));
					await flint.createNote({ ...at, path: "Small.md" }, call);
					await assert.rejects(
						flint.renameEntry({ ...rename, from: "Small.md", to: "Next.md" }, call),
						/truncated/,
					);
					await flint.renameEntry({ ...rename, from: "Small.md", to: "Next.md", updateLinks: false }, call);
				}, ctx);
				await rm(join(root, "huge.md"));
				await writeFile(join(server.home, "OutsideAgent.md"), "flint-agent-marker");
				const graphVault = join(root, "Graph");
				await mkdir(graphVault);
				await writeFile(join(graphVault, "A.md"), "[[B]] PRIVATE GRAPH BODY");
				const graphStamp = new Date("2026-01-01T00:00:00Z");
				await utimes(join(graphVault, "A.md"), graphStamp, graphStamp);
				await writeFile(join(graphVault, "B.md"), "");
				await writeFile(join(graphVault, "C.md"), "");
				const graphAt = { session: harness.session, machine, folder: graphVault };
				const graphInput = { query: "", exclude: "", groups: [], refresh: false };
				await admin.root(async (call) => {
					const graph = await call.get(FlintGraph, graphAt);
					const revisions = await graph.revision.watch(call);
					try {
						const first = await graph.snapshot(graphInput, call);
						assert.deepEqual(
							first.nodes.map(({ path }) => path),
							["A.md", "B.md", "C.md"],
						);
						assert.deepEqual(first.edges, [{ from: "note:A.md", to: "note:B.md", count: 1, embed: false }]);
						assert.doesNotMatch(JSON.stringify(first), /PRIVATE GRAPH BODY|Outside|\/vault\//);
						assert.deepEqual(await graph.note({ path: "B.md" }, call), { path: "B.md" });
						await assert.rejects(graph.note({ path: "../AgentTemplate.md" }, call), { code: "forbidden" });
						const seen = Promise.withResolvers<void>();
						const before = revisions.value;
						revisions.start(async (frame) => {
							if (frame.kind === "value" && frame.value > before) seen.resolve();
						});
						await writeFile(join(graphVault, "A.md"), "[[C]] PRIVATE GRAPH BODY");
						await utimes(join(graphVault, "A.md"), graphStamp, graphStamp);
						await Promise.race([
							seen.promise,
							new Promise<never>((_, reject) => {
								const timer = setTimeout(() => reject(new Error("Graph watch did not invalidate")), 10_000);
								timer.unref();
							}),
						]);
						const after = await graph.snapshot(graphInput, call);
						assert.deepEqual(after.edges, [{ from: "note:A.md", to: "note:C.md", count: 1, embed: false }]);
						const filtered = await graph.snapshot({ ...graphInput, query: 'content:"private graph body"' }, call);
						assert.deepEqual(filtered.matches, ["note:A.md"]);
						assert.doesNotMatch(JSON.stringify(filtered), /PRIVATE GRAPH BODY/);
						const beforeUnrelated = await graph.revision.watch(call);
						try {
							const editor = await call.get(FlintService, {});
							await editor.createNote(
								{
									workspace: harness.workspace,
									machine,
									folder: root,
									exactFolder: true,
									path: "UnrelatedGraphWrite.md",
									content: "outside graph",
								},
								call,
							);
							await delay(450);
							const current = await graph.revision.watch(call);
							try {
								assert.equal(
									current.value,
									beforeUnrelated.value,
									"unrelated writes do not advance this graph's revision",
								);
							} finally {
								await current.stop();
							}
						} finally {
							await beforeUnrelated.stop();
						}
						assert.equal(await until(graph.watching, (value) => value, within("native graph watch", call)), true);
						const releases: (() => Promise<void>)[] = [];
						try {
							for (let i = 0; i < 5; i++) {
								const folder = join(root, `GraphScope${i}`);
								await mkdir(folder);
								const other = await call.get(FlintGraph, { ...graphAt, folder });
								const watch = await other.revision.watch(call);
								releases.push(async () => {
									await watch.stop();
									other.release();
								});
								await other.snapshot(graphInput, call);
							}
							assert.equal(
								await until(graph.watching, (value) => !value, within("evicted graph enables fallback", call)),
								false,
							);
						} finally {
							await Promise.all(releases.map((release) => release()));
						}
						assert.equal((await graph.snapshot(graphInput, call)).watching, true);
					} finally {
						await revisions.stop();
						graph.release();
					}
				}, ctx);
				await server.host.root(
					async (call) => {
						await assert.rejects(async () => {
							const graph = await call.get(FlintGraph, graphAt);
							await graph.snapshot(graphInput, call);
						});
					},
					ctx,
					{ principal: { kind: "worker", session: harness.session } },
				);

				const viewer = await person(server, { name: "Graph viewer", in: [harness.session], role: "viewer" }, ctx);
				const guest = await person(server, { name: "Graph outsider" }, ctx);
				const reader = await server.client(viewer, ctx);
				const denied = await server.client(guest, ctx);
				await assert.rejects(
					denied.root(async (call) => {
						const graph = await call.get(FlintGraph, graphAt);
						return graph.snapshot(graphInput, call);
					}, ctx),
				);
				await reader.root(async (call) => {
					const graph = await call.get(FlintGraph, graphAt);
					const rev = await graph.revision.watch(call);
					try {
						assert.equal(
							(await graph.snapshot(graphInput, call)).nodes.length,
							3,
							"session and machine Read are sufficient",
						);
						await assert.rejects(async () => {
							const outside = await call.get(FlintGraph, { ...graphAt, folder: server.home });
							return outside.snapshot(graphInput, call);
						});
						await admin.root(async (ownerCall) => {
							const workspace = await ownerCall.get(Workspace, { workspace: harness.workspace });
							await workspace.unsetRole!({ party: { kind: "person", person: viewer.person } }, ownerCall);
						}, ctx);
						await until(
							graph.state,
							(state) => state.kind === "failed" || state.kind === "ended",
							within("graph permission withdrawn", call),
						);
						await assert.rejects(graph.snapshot(graphInput, call));
					} finally {
						await rev.stop();
						graph.release();
					}
				}, ctx);

				const densePath = join(graphVault, "Dense.md");
				await writeFile(densePath, `${"[[Unrelated]]\n".repeat(2051)}[[B]]\n`);
				await admin.root(async (call) => {
					const flint = await call.get(FlintService, {});
					const scope = { workspace: harness.workspace, machine, folder: graphVault, exactFolder: true };
					const backlinks = await flint.backlinks({ ...scope, path: join(graphVault, "B.md") }, call);
					assert.equal(backlinks.truncated, true);
					const plan = await flint.renameEntry(
						{ ...scope, from: "B.md", to: "Renamed B.md", planOnly: true, updateLinks: true },
						call,
					);
					assert.equal(plan.truncated, false);
					assert.equal(
						plan.changes.find(({ path }) => path === densePath)?.replacements,
						1,
						"rename reads uncapped saved text",
					);
				}, ctx);
				await rm(densePath);

				await writeFile(join(root, "AgentTemplate.md"), "# {{title}}\nflint-agent-marker\n");
				await writeFile(join(root, "AgentLink.md"), "[[AgentDraft]]");
				if (process.platform !== "win32")
					await symlink(join(root, "AgentTemplate.md"), join(root, "AgentAlias.md"));
				await server.host.root(
					async (call) => {
						const flint = await call.get(FlintService, {});
						const at = { workspace: harness.workspace, machine, folder: root };
						const selected = { ...at, exactFolder: true };
						const path = join(root, "AgentTemplate.md");
						const target = { ...at, path };
						const denied = { code: "forbidden", message: /requires a signed-in person/ };
						await assert.rejects(flint.findFiles({ ...at, query: "AgentTemplate" }, call), denied);
						await assert.rejects(flint.resolveTarget(target, call), denied);
						await assert.rejects(flint.readAsset({ ...at, path: "diagram.png" }, call), denied);
						await assert.rejects(
							flint.saveNote(
								{ workspace: at.workspace, machine, path, content: "No", expectedSha256: "1".repeat(64) },
								call,
							),
							denied,
						);
						await assert.rejects(flint.resolveWikilink({ ...selected, note: "AgentTemplate" }, call), denied);
						await assert.rejects(
							flint.writeAsset({ ...selected, path: "diagram.png", base64: "AQID" }, call),
							denied,
						);
						await assert.rejects(flint.listFolder({ ...selected, path: "." }, call), denied);
						await assert.rejects(flint.vaultIndex(selected, call), denied);
						await assert.rejects(
							flint.setPropertyType({ ...selected, key: "title", type: "text" }, call),
							denied,
						);
						await assert.rejects(
							flint.deleteEntry({ ...selected, path, mode: "trash", recursive: false }, call),
							denied,
						);
						await assert.rejects(flint.createFolder({ ...selected, path: "No" }, call), denied);
						await assert.rejects(flint.readNote(target, call), { code: "forbidden" });
						await assert.rejects(flint.backlinks({ ...at, path }, call), { code: "forbidden" });
						for (const path of [join(server.home, "OutsideAgent.md"), "sub/../AgentTemplate.md"])
							await assert.rejects(flint.backlinks({ ...selected, path }, call), /inside the vault/);
						if (process.platform !== "win32")
							await assert.rejects(
								flint.backlinks({ ...selected, path: "AgentAlias.md" }, call),
								/symbolic links/,
							);
					},
					ctx,
					{ principal: { kind: "worker", session: harness.session } },
				);
				harness.respond([
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
						const search = await tools.rcarmo__flint__notes__search({ query: "flint-agent-marker" });
						const made = await tools.rcarmo__flint__notes__from_template({ template: "AgentTemplate.md", path: "AgentDraft.md" });
						const links = await tools.rcarmo__flint__notes__backlinks({ path: "AgentDraft.md" });
						const graph = await tools.rcarmo__flint__graph__neighbours({ path: "AgentDraft.md" });
						let graphOutside = false;
						try { await tools.rcarmo__flint__graph__neighbours({ path: "../Outside.md" }); } catch { graphOutside = true; }
						const graphOpened = await tools.rcarmo__flint__graph__open({});
						const graphClosed = await tools.rcarmo__flint__graph__close({});
						const args = { from: "AgentDraft.md", to: "AgentRenamed.md" };
						const rename = tools.rcarmo__flint__notes__rename;
						const preview = await rename(args);
						let stale = false, outside = false;
						try { await rename({...args, expectedRevision: "1".repeat(64)}); } catch { stale = true; }
						try { await tools.rcarmo__flint__notes__backlinks({ path: ${JSON.stringify(join(server.home, "OutsideAgent.md"))} }); } catch { outside = true; }
						const saved = await rename({...args, expectedRevision: preview.revision});
						return { matches: search.hits.map(h => h.path), made: made.path, links: links.hits.length, previewOnly: !preview.applied, saved: saved.applied, stale, outside, graph, graphOutside, graphOpened, graphClosed };
					`,
						}),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Checked."),
				]);
				assert.equal((await harness.ask("Test the Flint tool scope", ctx)).status, "done");
				const result = harness.results().at(-1);
				assert.ok(result && !result.isError, result?.text);
				assert.deepEqual(JSON.parse(result.text.slice(result.text.indexOf("{"))), {
					matches: [join(root, "AgentTemplate.md")],
					made: join(root, "AgentDraft.md"),
					links: 1,
					previewOnly: true,
					saved: true,
					stale: true,
					outside: true,
					graph: { path: "AgentDraft.md", incoming: ["AgentLink.md"], outgoing: [], truncated: false },
					graphOutside: true,
					graphOpened: { requested: true },
					graphClosed: { requested: true },
				});
				assert.equal(await readFile(join(root, "AgentRenamed.md"), "utf8"), "# AgentDraft\nflint-agent-marker\n");
				assert.equal(await readFile(join(root, "AgentLink.md"), "utf8"), "[[AgentRenamed]]");
				assert.deepEqual(server.errors, []);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await server.close(ctx);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});
