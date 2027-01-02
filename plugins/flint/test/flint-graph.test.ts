import assert from "node:assert/strict";
import { it } from "node:test";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { flintGraphCloseTabs } from "../contract.web.ts";
import {
	buildVaultGraph,
	buildVaultGraphAsync,
	extractGraphText,
	graphNeighbours,
	projectVaultGraph,
	projectVaultGraphAsync,
} from "../graph-index.ts";
import { retainedPick, retainedTransform } from "../graph-motion.ts";
import { compileGraphQuery } from "../graph-query.ts";
import { DEFAULT_FILTERS, DEFAULT_FORCES, GraphLayout, graphScene } from "../graph-scene.ts";
import { VaultIndex } from "../vault-index.ts";
import { patchVaultFiles } from "../vault-refresh.ts";

const input = { query: "", exclude: "", groups: [], refresh: false };
function synthetic(entries: Record<string, string>) {
	const index = new VaultIndex("/vault");
	for (const [path, text] of Object.entries(entries))
		index.upsert(`/vault/${path}`, text, Buffer.byteLength(text), 1234);
	return index;
}
it("extracts only saved graph references, links and nested tags", () => {
	const parsed = extractGraphText(
		`---\ntags: [Work/Today, other]\nrelated: "[[Property]]"\nhidden: private frontmatter value\n---\n[[Target|Alias]] ![[image.png|300x240]] [file](<With Space.md>) [file](A%2520.md#Heading) [file](Two%23Words.md#Heading)\n\\[[Escaped]] \\#escape \`[[Code]]\` %%[[Comment]]\n#comment [[More]]%% <!-- [[HTML]] -->\n\n    [[Indented]]\n\n\`\`\`\n[[Fenced]]\n\`\`\`\n\n# Heading\n#work/daily #unicode/会議 [out](https://example.invalid/no) [[#same-note]]`,
	);
	assert.deepEqual(parsed.tags, ["other", "unicode/会議", "work/daily", "work/today"]);
	assert.deepEqual(
		parsed.refs.map(({ target }) => target).sort(),
		["A%20.md", "Property", "Target", "Two#Words.md", "With Space.md", "image.png"].sort(),
	);
	assert.equal(parsed.refs.find(({ target }) => target === "image.png")?.embed, true);
	const references = extractGraphText("[one][ref] ![two][asset] [[Ref]]\n\n[ref]: <Other Here.md>\n[asset]: song.mp3");
	assert.deepEqual(references.refs.map(({ target }) => target).sort(), ["Other Here.md", "Ref", "song.mp3"]);
});
it("builds a deterministic directed graph without sharing note text or absolute paths", () => {
	const index = synthetic({
		"Folder/A.md":
			"[[B]] ![[B]] [[Alias]] [[Folder/Dup]] [[Dup]] [[Absent]] [relative](../B.md) [no](../../Outside.md) ![[clip.mp4]] #Work/Today SUPER SECRET BODY",
		"B.md": "---\naliases: [Alias]\n---\n[[Folder/A]]",
		"Folder/Dup.md": "",
		"Other/Dup.md": "",
		"A%20.md": "",
		"Two#Words.md": "",
		"Orphan.md": "",
	});
	const graph = buildVaultGraph(index, ["/vault/Media/clip.mp4"]);
	const result = projectVaultGraph(graph, 4, {
		...input,
		query: "tag:work OR file:B.md",
		groups: ["file:B.md", "tag:work"],
	});
	assert.deepEqual(result.matches, ["note:B.md", "note:Folder/A.md", "tag:work/today"]);
	assert.deepEqual(result.groups, [["note:B.md"], ["note:Folder/A.md", "tag:work/today"]]);
	assert.deepEqual(
		result.edges.find((edge) => edge.from === "note:Folder/A.md" && edge.to === "note:B.md"),
		{ from: "note:Folder/A.md", to: "note:B.md", count: 4, embed: true },
	);
	assert.ok(result.edges.some((edge) => edge.from === "note:B.md" && edge.to === "note:Folder/A.md"));
	assert.ok(result.nodes.some((node) => node.kind === "ambiguous" && node.label === "Dup"));
	assert.ok(result.nodes.some((node) => node.kind === "attachment" && node.path === "Media/clip.mp4"));
	assert.doesNotMatch(JSON.stringify(result), /SUPER SECRET|\/vault\/|Outside/);
	assert.deepEqual(graphNeighbours(graph, "Folder/A.md", 1), {
		path: "Folder/A.md",
		incoming: ["B.md"],
		outgoing: ["B.md"],
		truncated: true,
	});
	const noOrphans = graphScene(projectVaultGraph(graph, 4, input), {
		...DEFAULT_FILTERS,
		orphans: false,
		existing: true,
	});
	assert.ok(!noOrphans.nodes.some(({ label }) => label === "Orphan"));
	const local = graphScene(projectVaultGraph(graph, 4, input), {
		...DEFAULT_FILTERS,
		center: "note:Folder/A.md",
		direction: "incoming",
	});
	assert.deepEqual(
		local.nodes.map(({ id }) => id),
		["note:B.md", "note:Folder/A.md"],
	);
	assert.equal(local.edges.length, 1);
	const layout = new GraphLayout();
	layout.update(noOrphans);
	assert.ok(layout.positions.size);
	for (let i = 0; i < 3; i++) layout.step(DEFAULT_FORCES, 1);
	assert.ok([...layout.positions.values()].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});
it("uses case-insensitive literal query operators, bounded depth and nested tag prefixes", () => {
	const row = { file: "plan.md", path: "work/plan.md", content: "hello world more", tags: ["work/daily", "misc"] };
	assert.ok(compileGraphQuery('content:"Hello world" (file:plan OR file:test) -tag:other')(row));
	assert.ok(compileGraphQuery("tag:work")(row));
	assert.ok(!compileGraphQuery("tag:daily")(row));
	assert.ok(!compileGraphQuery("path:work -content:more")(row));
	for (const text of [
		"property:test",
		"/regex/",
		"[property]",
		"()",
		"tag:",
		"OR foo",
		"foo OR",
		'"unclosed',
		"((((((((((((a))))))))))))",
		"x".repeat(513),
	])
		assert.throws(() => compileGraphQuery(text), /Unsupported/);
});
it("rebuilds the changed links from forked cached entries even at matching mtime and size", () => {
	const prior = synthetic({ "A.md": "[[B]]", "B.md": "", "C.md": "" });
	const old = buildVaultGraph(prior, []);
	const next = prior.fork();
	assert.ok(next.upsert("/vault/A.md", "[[C]]", 5, 1234));
	assert.equal(next.parseCount - prior.parseCount, 1);
	assert.equal(old.outgoing.get("note:A.md")?.has("note:B.md"), true);
	assert.equal(buildVaultGraph(next, []).outgoing.get("note:A.md")?.has("note:C.md"), true);
});

it("does not promote an unavailable local centre or bring an excluded context node back", () => {
	const index = synthetic({ "A.md": "[[B]] [[Baked missing]] ![[file.mkv]] #work/today", "B.md": "" });
	const graph = buildVaultGraph(index, ["/vault/file.mkv"]);
	const data = projectVaultGraph(graph, 4, {
		...input,
		query: "file:A.md",
		exclude: 'file:"#work/today" OR file:file.mkv OR path:"baked missing"',
	});
	const filtered = graphScene(data, { ...DEFAULT_FILTERS, tags: true, attachments: true });
	assert.deepEqual(
		filtered.nodes.map(({ id }) => id),
		["note:A.md"],
	);
	assert.equal(filtered.edges.length, 0);
	const empty = graphScene(data, { ...DEFAULT_FILTERS, center: "note:Deleted.md" });
	assert.equal(empty.localMissing, true);
	assert.equal(empty.nodes.length, 0);
	assert.equal(empty.edges.length, 0);
});

it("uses qualified vault fallback uniquely; ignores external wiki-like URLs and normalises dangling targets", () => {
	const index = synthetic({
		"src/A.md":
			"[B](Projects/B.md) [[projects/b.md]] [[Note]] [[Note.md]] [[/secret/home/Private.md]] [x](https://example.invalid/[[NOT-INTERNAL]]) ![[video.3gp]]",
		"Projects/B.md": "",
	});
	const data = projectVaultGraph(buildVaultGraph(index, ["/vault/Media/video.3gp"]), 1, input);
	assert.equal(data.edges.find(({ to }) => to === "note:Projects/B.md")?.count, 2);
	assert.deepEqual(
		data.nodes.filter(({ kind }) => kind === "missing").map(({ id }) => id),
		["missing:note"],
	);
	assert.equal(data.edges.find(({ to }) => to === "missing:note")?.count, 2);
	assert.ok(data.edges.some(({ to }) => to === "attachment:Media/video.3gp"));
	assert.doesNotMatch(JSON.stringify(data), /NOT-INTERNAL|secret\/home/);
});

it("graph close reporter targets the exact closable singleton tab, including when inactive", () => {
	const tabs = [
		{ pane: "side:rcarmo.flint.pane/M/vault/A.md" as PaneId, closable: true, current: true },
		{ pane: "side:rcarmo.flint.graph" as PaneId, closable: true, current: false },
		{ pane: "side:rcarmo.flint.graph/M/vault" as PaneId, closable: true, current: false },
	];
	assert.deepEqual(flintGraphCloseTabs(tabs), ["side:rcarmo.flint.graph"]);
	assert.deepEqual(flintGraphCloseTabs(tabs.map((tab) => ({ ...tab, closable: false }))), []);
});

it("cooperatively cancels dense adjacency and projection and bounds legacy references before rewrite", async () => {
	const index = synthetic(
		Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`N${i}.md`, "[[N0]] content"] as const)),
	);
	const dense = "[[N0]] ".repeat(3500);
	assert.ok(index.upsert("/vault/Dense.md", dense, Buffer.byteLength(dense), 1));
	assert.equal(index.get("/vault/Dense.md")?.links.length, 2048);
	assert.equal(index.referencesTruncated, true);
	const a = new AbortController();
	setImmediate(() => a.abort());
	await assert.rejects(
		buildVaultGraphAsync(index, [], () => a.signal.throwIfAborted()),
		{ name: "AbortError" },
	);
	const graph = await buildVaultGraphAsync(index, [], () => {});
	assert.ok(graph.partial.includes("references"));
	const b = new AbortController();
	setImmediate(() => b.abort());
	await assert.rejects(
		projectVaultGraphAsync(graph, 1, { ...input, query: "content:content" }, true, () => b.signal.throwIfAborted()),
		{ name: "AbortError" },
	);
});

it("retained movement keeps picking at the same graph point without repaints", () => {
	const base = { x: -5, y: 10, zoom: 2 },
		moved = { x: 12, y: -6, zoom: 4 };
	const transform = retainedTransform(base, moved);
	assert.deepEqual(transform, { x: -68, y: 64, scale: 2 });
	assert.deepEqual(retainedPick({ x: 32, y: 108 }, transform), { x: 50, y: 22 });
});

it("cuts a large projection at the wire limit without publishing dangling edges", () => {
	const index = new VaultIndex("/vault");
	for (let i = 0; i < 2300; i++) index.upsert(`/vault/${String(i).padStart(4, "0")}-${"x".repeat(3000)}.md`, "", 0, 1);
	const data = projectVaultGraph(buildVaultGraph(index, []), 1, input);
	assert.ok(data.partial.includes("response"));
	assert.ok(data.nodes.length < 2300);
	assert.ok(Buffer.byteLength(JSON.stringify(data)) < 12 * 1024 * 1024);
	assert.deepEqual(data.edges, []);
});

it("file save refresh inspects and rereads only one changed note, even with unchanged metadata", async () => {
	const first = synthetic(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`N${i}.md`, "[[AA]]"] as const)));
	const index = first.fork();
	const path = "/vault/N12.md";
	const info: string[] = [];
	const reads: string[] = [];
	const assets = await patchVaultFiles({
		index,
		root: index.root,
		paths: new Set([path]),
		attachments: [],
		noteLimit: 20_000,
		noteBytes: 4 * 1024 * 1024,
		totalBytes: 128 * 1024 * 1024,
		inspect: async (path) => {
			info.push(path);
			return { kind: "file", size: 6, mtimeMs: 1234 };
		},
		read: async (file) => {
			reads.push(file.path);
			index.upsert(file.path, "[[BB]]", file.size, file.mtimeMs);
			return true;
		},
	});
	assert.deepEqual(assets, []);
	assert.deepEqual(info, [path]);
	assert.deepEqual(reads, [path]);
	assert.equal(index.entries().length, 50);
	assert.equal(index.get(path)?.content, "[[BB]]");
});

it("qualified wiki links prefer the vault root while Markdown stays source-relative", () => {
	const index = synthetic({
		"src/A.md": "[[Projects/B]] [B](Projects/B.md)",
		"Projects/B.md": "",
		"src/Projects/B.md": "",
	});
	const graph = projectVaultGraph(buildVaultGraph(index, []), 1, input);
	assert.deepEqual(
		graph.edges.map(({ to, count }) => [to, count]),
		[
			["note:Projects/B.md", 1],
			["note:src/Projects/B.md", 1],
		],
	);
});
