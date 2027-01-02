import assert from "node:assert/strict";
import { it } from "node:test";
import { buildVaultGraph, extractGraphText, graphNeighbours, projectVaultGraph } from "../graph-index.ts";
import { compileGraphQuery } from "../graph-query.ts";
import { DEFAULT_FILTERS, DEFAULT_FORCES, GraphLayout, graphScene } from "../graph-scene.ts";
import { VaultIndex } from "../vault-index.ts";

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
