import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMarkdownTableLines, serializeMarkdownTable } from "../../../shared/markdown-source/table-model.ts";
import { planLinkRewrite, resolveMarkdownTarget } from "../link-rewrite.ts";
import {
	calloutStyle,
	effectivePropertyKind,
	footnoteDefinitions,
	indexNote,
	parseCustomCallouts,
	parseTypesJson,
	renderTemplate,
	sanitiseCssClasses,
	serializeTypesJson,
	sliceTransclusion,
} from "../obsidian-model.ts";
import { VaultIndex } from "../vault-index.ts";

const NOTE = `---
aliases: [Alpha, A]
tags: [project/flint]
cssclasses: [wide, "bad class!", wide]
rating: 5
---
# Heading One
Body with [[Other#Section|label]] and #inline/tag and a footnote.[^1]

## Sub
Sub body. ^block1

\`\`\`
[[NotALink]] #notatag
\`\`\`

[^1]: Footnote text
  continued.
`;

it("indexes aliases, tags, headings, blocks, links and property types", () => {
	const entry = indexNote("/vault/Alpha Note.md", NOTE);
	assert.equal(entry.title, "Alpha Note");
	assert.deepEqual(entry.aliases, ["Alpha", "A"]);
	assert.ok(entry.tags.includes("project/flint"));
	assert.ok(entry.tags.includes("inline/tag"));
	assert.ok(!entry.tags.includes("notatag"));
	assert.deepEqual(entry.headings, ["Heading One", "Sub"]);
	assert.deepEqual(entry.blockIds, ["block1"]);
	assert.equal(entry.links.length, 1);
	assert.equal(entry.links[0]?.note, "Other");
	assert.equal(entry.propertyTypes.rating, "number");
	assert.deepEqual(entry.cssclasses, ["wide", "bad"]);
});

it("slices transclusions by heading and block, fence-aware", () => {
	const byHeading = sliceTransclusion(NOTE, { heading: "Sub" });
	assert.equal(byHeading.found, true);
	assert.match(byHeading.markdown, /Sub body/);
	assert.doesNotMatch(byHeading.markdown, /aliases/);
	const byBlock = sliceTransclusion(NOTE, { blockId: "block1" });
	assert.equal(byBlock.found, true);
	assert.match(byBlock.markdown, /Sub body/);
	assert.doesNotMatch(byBlock.markdown, /\^block1/);
	assert.equal(sliceTransclusion(NOTE, { heading: "Missing" }).found, false);
	assert.equal(sliceTransclusion(NOTE, {}).found, true);
});

it("collects footnote definitions with continuations", () => {
	const defs = footnoteDefinitions(NOTE);
	assert.equal(defs.get("1")?.text, "Footnote text continued.");
});

it("parses and serialises the Obsidian property registry preserving unknown keys", () => {
	const text = JSON.stringify({ types: { rating: "number", bogus: "nope" }, other: { keep: true } });
	assert.deepEqual(parseTypesJson(text), { rating: "number" });
	const out = serializeTypesJson(text, { rating: "text", due: "date" });
	const parsed = JSON.parse(out) as { types: Record<string, string>; other: unknown };
	assert.deepEqual(parsed.types, { due: "date", rating: "text", bogus: "nope" });
	assert.deepEqual(parsed.other, { keep: true });
	assert.deepEqual(parseTypesJson("not json"), {});
});

it("registry type wins over inference unless the value shape forbids it", () => {
	assert.equal(effectivePropertyKind("rating", "5", "number", { rating: "text" }), "text");
	assert.equal(effectivePropertyKind("rating", ["a"], "list", { rating: "number" }), "list");
	assert.equal(effectivePropertyKind("aliases", "Alpha", "list", { aliases: "aliases" }), "tags");
	assert.equal(effectivePropertyKind("rating", "5", "number", {}), "number");
});

it("sanitises cssclasses", () => {
	assert.deepEqual(sanitiseCssClasses(["wide", "bad class!", "wide", "-ok", "9bad", "a".repeat(100)]), [
		"wide",
		"bad",
		"-ok",
	]);
});

it("resolves callout styles, custom definitions and unknown types", () => {
	assert.equal(calloutStyle("warning", {}).icon, "warning");
	assert.notEqual(calloutStyle("bug", {}).hue, calloutStyle("success", {}).hue);
	const custom = parseCustomCallouts('{"recipe":{"icon":"tip","hue":2},"bad":{"icon":"nope","hue":99}}');
	assert.deepEqual(custom.recipe, { icon: "tip", hue: 2 });
	assert.deepEqual(custom.bad, { icon: "info", hue: 11 }); // invalid icon/hue are clamped, not fatal
	assert.equal(calloutStyle("recipe", custom).hue, 2);
	const unknown = calloutStyle("something-new", {});
	assert.ok(unknown.hue >= 0 && unknown.hue <= 11);
	assert.deepEqual(parseCustomCallouts("not json"), {});
});

it("renders template variables and leaves unknown ones literal", () => {
	const date = new Date(2026, 11, 29, 1, 35, 0);
	assert.equal(
		renderTemplate("# {{title}} {{date}} {{time}} {{date:YYYY/MM/DD}} {{unknown}}", { title: "X", date }),
		"# X 2026-12-29 01:35 2026/12/29 {{unknown}}",
	);
});

it("rewrites wikilinks preserving alias, heading, block, embed and path style", () => {
	const files = [
		{
			path: "/vault/Index.md",
			content: "[[Old]] [[Folder/Old#Head|label]] ![[Old#^b1]] [[Old.md]] [[Alias]]\n`[[Old]]`\n```\n[[Old]]\n```\n",
		},
		{ path: "/vault/Folder/Old.md", content: "---\naliases: [Alias]\n---\n# Old\n" },
	];
	const index = new VaultIndex("/vault");
	for (const file of files) index.upsert(file.path, file.content, file.content.length, 1);
	const plan = planLinkRewrite(files, {
		vaultRoot: "/vault",
		mapPath: (path) => (path === "/vault/Folder/Old.md" ? "/vault/Archive/New Name.md" : null),
		resolveNote: (note) => index.resolveNoteStrict(note),
		isAlias: (note, path) => index.isAliasFor(note, path),
	});
	assert.equal(plan.totalReplacements, 4);
	const changed = plan.changes.find((change) => change.path === "/vault/Index.md");
	assert.ok(changed);
	assert.match(changed.content, /\[\[New Name\]\]/);
	assert.match(changed.content, /\[\[Archive\/New Name#Head\|label\]\]/);
	assert.match(changed.content, /!\[\[New Name#\^b1\]\]/);
	assert.match(changed.content, /\[\[New Name\.md\]\]/);
	assert.match(changed.content, /\[\[Alias\]\]/);
	assert.match(changed.content, /`\[\[Old\]\]`/);
});

it("rewrites Markdown links with relative recomputation and encoding style", () => {
	const files = [
		{
			path: "/vault/a/Linker.md",
			content: '[x](../Old%20Name.md#anchor "title") [y](<../Old Name.md>) [z](https://example.com/Old%20Name.md)\n',
		},
		{ path: "/vault/Old Name.md", content: "# Old\n[self](Other.md)\n" },
		{ path: "/vault/Other.md", content: "# Other\n" },
	];
	const plan = planLinkRewrite(files, {
		vaultRoot: "/vault",
		mapPath: (path) => (path === "/vault/Old Name.md" ? "/vault/a/b/New.md" : null),
		resolveNote: () => null,
	});
	const linker = plan.changes.find((change) => change.path === "/vault/a/Linker.md");
	assert.ok(linker);
	assert.match(linker.content, /\[x\]\(\.\/b\/New\.md#anchor "title"\)/);
	assert.match(linker.content, /\[y\]\(<\.\/b\/New\.md>\)/);
	assert.match(linker.content, /https:\/\/example\.com/);
	// The moved file's own outgoing relative link is recomputed.
	const moved = plan.changes.find((change) => change.path === "/vault/Old Name.md");
	assert.ok(moved);
	assert.match(moved.content, /\[self\]\(\.\.\/\.\.\/Other\.md\)/);
});

it("never rewrites ambiguous bare titles", () => {
	const index = new VaultIndex("/vault");
	index.upsert("/vault/a/Same.md", "# A\n", 4, 1);
	index.upsert("/vault/b/Same.md", "# B\n", 4, 1);
	assert.equal(index.resolveNoteStrict("Same"), null);
	assert.equal(index.resolveNoteStrict("a/Same"), "/vault/a/Same.md");
});

it("resolves Markdown targets and rejects schemes/anchors", () => {
	assert.equal(resolveMarkdownTarget("/vault/a/B.md", "../C.md"), "/vault/C.md");
	assert.equal(resolveMarkdownTarget("/vault/a/B.md", "/C.md"), "/C.md");
	assert.equal(resolveMarkdownTarget("/vault/a/B.md", "https://x.test/C.md"), null);
	assert.equal(resolveMarkdownTarget("/vault/a/B.md", "#anchor"), null);
});

it("index serves backlinks, aliases, tags and completions without rescanning", () => {
	const index = new VaultIndex("/vault");
	index.upsert("/vault/Target.md", "---\naliases: [T]\n---\n# Target\n", 30, 1);
	index.upsert("/vault/Linker.md", "[[T]] and [[Target]] and [md](Target.md) #taggy\n", 40, 1);
	index.upsert("/vault/Other.md", "nothing here\n", 13, 1);
	const backlinks = index.backlinks("/vault/Target.md");
	assert.equal(backlinks.hits.length, 3);
	assert.equal(index.resolveNote("T"), "/vault/Target.md");
	assert.deepEqual(index.tags(), ["taggy"]);
	assert.ok(index.completions("t").some((candidate) => candidate.kind === "alias"));
	// Incremental: unchanged upsert does not reparse.
	const before = index.parseCount;
	assert.equal(index.upsert("/vault/Other.md", "nothing here\n", 13, 1), false);
	assert.equal(index.parseCount, before);
	index.remove("/vault/Linker.md");
	assert.equal(index.backlinks("/vault/Target.md").hits.length, 0);
});

it("index queries are far cheaper than rescanning a large vault", () => {
	const index = new VaultIndex("/vault");
	const files: { path: string; content: string }[] = [];
	for (let i = 0; i < 2000; i++) {
		const content = `---\naliases: [Alias ${i}]\ntags: [t${i % 50}]\n---\n# Note ${i}\nLinks [[Note ${(i + 1) % 2000}]] #tag${i % 20}\n${"body ".repeat(40)}\n`;
		files.push({ path: `/vault/folder${i % 40}/Note ${i}.md`, content });
		index.upsert(files[i]!.path, content, content.length, 1);
	}
	const queries = 100;
	const indexStart = performance.now();
	for (let q = 0; q < queries; q++) {
		index.backlinks(`/vault/folder${q % 40}/Note ${q}.md`);
		index.completions(`note ${q}`, 20);
		index.tags();
	}
	const indexMs = performance.now() - indexStart;
	// Naive baseline: reparse every note per query, like the old scan.
	const scanStart = performance.now();
	for (let q = 0; q < 10; q++) {
		for (const file of files) indexNote(file.path, file.content);
	}
	const scanMsPerQuery = (performance.now() - scanStart) / 10;
	console.log(
		`vault index: ${queries} backlink+completion+tag queries over 2000 notes in ${indexMs.toFixed(1)}ms; ` +
			`naive reparse ${(scanMsPerQuery).toFixed(1)}ms/query`,
	);
	assert.ok(indexMs / queries < scanMsPerQuery / 5, "index queries should be at least 5x cheaper than rescanning");
});

it("table serialisation preserves untouched formatting byte for byte", () => {
	const lines = ["| Name   |  Value |", "| :----- | -----: |", "| alpha  |     1  |", "| beta   |     22 |"];
	const model = parseMarkdownTableLines(lines);
	assert.ok(model);
	// No-op serialise is identical.
	assert.equal(serializeMarkdownTable(model, lines), lines.join("\n"));
	// One-cell edit touches one line and keeps column widths.
	const edited = { ...model, rows: model.rows.map((row, i) => (i === 0 ? [row[0]!, "9"] : row)) };
	const out = serializeMarkdownTable(edited, lines).split("\n");
	assert.equal(out[0], lines[0]);
	assert.equal(out[1], lines[1]);
	assert.equal(out[3], lines[3]);
	assert.match(out[2]!, /\| alpha {2}\| +9 \|/);
	// Missing outer pipes and indent survive.
	const bare = ["  a | b", "  -- | --", "  1 | 2"];
	const bareModel = parseMarkdownTableLines(bare.map((line) => line.trim()));
	assert.ok(bareModel);
	assert.equal(serializeMarkdownTable(bareModel, bare), bare.join("\n"));
});

it("does not guess between unequal-length or root-level duplicates", () => {
	const index = new VaultIndex("/v");
	for (const path of ["/v/X.md", "/v/long/folder/X.md", "/v/ABC.md", "/v/else/New.md"]) index.upsert(path, "", 0, 1);
	assert.equal(index.resolveNoteStrict("X"), null);
	assert.equal(index.resolveNoteStrict("long/folder/X"), "/v/long/folder/X.md");
	const plan = planLinkRewrite([...index.entries(), { path: "/v/L.md", content: "[[ABC]] [[X]]" }], {
		vaultRoot: "/v",
		mapPath: (path) => (path === "/v/ABC.md" ? "/v/sub/New.md" : null),
		resolveNote: (note) => index.resolveNoteStrict(note),
	});
	assert.equal(plan.changes[0]?.content, "[[sub/New]] [[X]]");
});

it("keeps spacing, mixed endings, long fences and code intact while updating URL paths", () => {
	const prefix = "\ufeff`[[Old]]`  ``a ` [[Old]]``  %% [[Old]] %%  ";
	const suffix = "\n````md\r\n```\n[[Old]]\n````\r";
	const plan = planLinkRewrite(
		[{ path: "/v/S.md", content: `${prefix}[[Old]]\r\n[see](Old.md?q=1#title)${suffix}` }],
		{
			vaultRoot: "/v",
			mapPath: (path) => (path === "/v/Old.md" ? "/v/New (2).md" : null),
			resolveNote: () => "/v/Old.md",
		},
	);
	assert.equal(plan.changes[0]?.content, `${prefix}[[New (2)]]\r\n[see](./New%20%282%29.md?q=1#title)${suffix}`);
});

it("excludes indented and quoted code from link updates but rewrites adjacent prose", () => {
	const literals = [
		"    [[Old]] [literal](Old.md)",
		"\t![[Old]]",
		"",
		"> ```md",
		"> [[Old]]",
		"> ```",
		"",
		"> > ~~~",
		"> > [literal](Old.md)",
		"> > ~~~",
		"",
	].join("\r\n");
	const plan = planLinkRewrite([{ path: "/v/S.md", content: `${literals}\r\n> [[Old]]\n[see](Old.md)` }], {
		vaultRoot: "/v",
		mapPath: (path) => (path === "/v/Old.md" ? "/v/New.md" : null),
		resolveNote: () => "/v/Old.md",
	});
	assert.equal(plan.changes[0]?.content, `${literals}\r\n> [[New]]\n[see](./New.md)`);
	assert.equal(plan.totalReplacements, 2);
});

it("uses machine-absolute Markdown paths and leaves unaffected links byte-identical", () => {
	const content = "[absolute](/home/me/reference.md#frag) [local](Other.md) [self](/v/Old.md?q=1#h)";
	for (const destination of ["/v/New.md", "/v/sub/New.md"]) {
		const plan = planLinkRewrite([{ path: "/v/Old.md", content }], {
			vaultRoot: "/v",
			mapPath: (path) => (path === "/v/Old.md" ? destination : null),
			resolveNote: () => null,
		});
		const other = destination.includes("sub/") ? "../Other.md" : "Other.md";
		assert.equal(
			plan.changes[0]?.content,
			`[absolute](/home/me/reference.md#frag) [local](${other}) [self](${destination}?q=1#h)`,
		);
	}
});

for (const [description, literal, line] of [
	["a BOM-prefixed fence", "\ufeff```md\r\n[[Old]] [literal](Old.md)\r\n```\r\n", 4],
	["multiline inline code", "\ufeff``begin [[Old]]\r\n[[Old]]\n[literal](Old.md) end`` ", 3],
] as const) {
	it(`protects ${description} without hiding adjacent links`, () => {
		const plan = planLinkRewrite([{ path: "/v/S.md", content: `${literal}[[Old]] [see](Old.md)` }], {
			vaultRoot: "/v",
			mapPath: (path) => (path === "/v/Old.md" ? "/v/New.md" : null),
			resolveNote: () => "/v/Old.md",
		});
		assert.equal(plan.changes[0]?.content, `${literal}[[New]] [see](./New.md)`);
		assert.equal(plan.changes[0]?.samples[0], `line ${line}: [[Old]] → [[New]]`);
		assert.equal(plan.totalReplacements, 2);
	});
}

it("updates qualified image paths on folder moves without touching still-valid relative embeds", () => {
	const plan = planLinkRewrite(
		[
			{ path: "/v/Index.md", content: "![[refs/assets/image.png]]" },
			{ path: "/v/refs/Page.md", content: "![[assets/image.png]]" },
		],
		{
			vaultRoot: "/v",
			attachments: ["/v/refs/assets/image.png"],
			mapPath: (path) => (path.startsWith("/v/refs/") ? path.replace("/refs/", "/archive/") : null),
			resolveNote: () => null,
		},
	);
	assert.equal(plan.totalReplacements, 1);
	assert.equal(plan.changes[0]?.content, "![[archive/assets/image.png]]");
});

it("does not guess between case-insensitive attachment matches or rewrite unrelated embeds", () => {
	const plan = planLinkRewrite(
		[{ path: "/v/Page.md", content: "![[Pictures/Old.png]] ![[pictures/old.png]] ![[Pictures/Other.png]]" }],
		{
			vaultRoot: "/v",
			attachments: ["/v/pictures/old.png", "/v/second/OLD.PNG", "/v/pictures/other.png"],
			mapPath: (path) => (path === "/v/pictures/old.png" ? "/v/pictures/new.png" : null),
			resolveNote: () => null,
		},
	);
	assert.equal(plan.changes[0]?.content, "![[Pictures/Old.png]] ![[pictures/new.png]] ![[Pictures/Other.png]]");
	assert.equal(plan.totalReplacements, 1);
});

it("requires a full local or vault path for qualified case recovery", () => {
	const plan = planLinkRewrite(
		[{ path: "/v/refs/Page.md", content: "![[Assets/Old.png]] ![[Refs/Assets/Old.png]] ![[elsewhere/Old.png]]" }],
		{
			vaultRoot: "/v",
			attachments: ["/v/refs/assets/old.png"],
			mapPath: (path) => (path === "/v/refs/assets/old.png" ? "/v/refs/assets/new.png" : null),
			resolveNote: () => null,
		},
	);
	assert.equal(plan.totalReplacements, 2);
	assert.equal(plan.changes[0]?.content, "![[refs/assets/new.png]] ![[refs/assets/new.png]] ![[elsewhere/Old.png]]");
});
