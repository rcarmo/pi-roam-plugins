import assert from "node:assert/strict";
import { it } from "node:test";
import {
	applyFrontmatterEdit,
	parseEditableFrontmatter,
} from "../../../shared/markdown-properties/frontmatter-edit.ts";
import {
	deleteTableColumn,
	deleteTableRow,
	insertTableColumn,
	insertTableRow,
	parseMarkdownTableLines,
	serializeMarkdownTable,
	setTableColumnAlignment,
} from "../../../shared/markdown-source/table-model.ts";
import {
	attachmentFileName,
	clampCrop,
	countWords,
	dominantLineEnding,
	extractOutline,
	fromBufferText,
	relativePathFrom,
	toBufferText,
	uniqueFileName,
} from "../note-model.ts";
import {
	parseBlockId,
	parseComments,
	parseFootnoteRefs,
	parseHighlights,
	parseImageAltSize,
	parseInlineMath,
	parseTags,
	parseWikilinks,
	withImageSize,
} from "../obsidian-syntax.ts";
import { toReadingMarkdown } from "../reading.ts";

const NASTY = [
	"---",
	"# keep this comment",
	"title: 'Quoted: title' # trailing comment",
	"aliases:",
	"  - Project Flint",
	"tags: [vault, editor]",
	"created: 2026-12-29",
	"done: false",
	"rating: 4.50",
	"---",
	"",
	"# Heading [[Other Note|alias]]",
	"",
	"> [!warning]- Folded callout",
	"> Body with ==highlight==, %%hidden%%, $x^2$, #project/active and a footnote[^1].",
	"",
	"![[diagram.png|300x200]]",
	"![[Embedded note#Section]]",
	"",
	"| Name | Value |",
	"| :--- | ---: |",
	"| a \\| b | 42 |",
	"",
	'```ts title="example"',
	"const untouched = '[[not a link]] #notatag';",
	"```",
	"",
	'<div data-note="raw">HTML stays raw</div>',
	"",
	"Paragraph with a block id. ^block-1",
	"",
	"[^1]: Footnote definition.",
	"",
].join("\n");

it("round-trips untouched LF and CRLF notes byte for byte", () => {
	for (const original of [NASTY, NASTY.replaceAll("\n", "\r\n"), "no trailing newline", "trailing spaces  \n\n"]) {
		const ending = dominantLineEnding(original);
		assert.equal(fromBufferText(toBufferText(original), ending), original);
	}
});

it("parses Obsidian wikilinks, embeds, sizes and fragments", () => {
	const links = parseWikilinks(
		"[[Folder/Note#Heading|Label]] ![[img.png|300x200]] [[#Local]] [[Note#^abc]] ![[Other]]",
	);
	assert.deepEqual(
		links.map(({ embed, note, heading, blockId, alias, width, height, display }) => ({
			embed,
			note,
			heading,
			blockId,
			alias,
			width,
			height,
			display,
		})),
		[
			{
				embed: false,
				note: "Folder/Note",
				heading: "Heading",
				blockId: undefined,
				alias: "Label",
				width: undefined,
				height: undefined,
				display: "Label",
			},
			{
				embed: true,
				note: "img.png",
				heading: undefined,
				blockId: undefined,
				alias: undefined,
				width: 300,
				height: 200,
				display: "img.png",
			},
			{
				embed: false,
				note: "",
				heading: "Local",
				blockId: undefined,
				alias: undefined,
				width: undefined,
				height: undefined,
				display: "Local",
			},
			{
				embed: false,
				note: "Note",
				heading: undefined,
				blockId: "abc",
				alias: undefined,
				width: undefined,
				height: undefined,
				display: "Note",
			},
			{
				embed: true,
				note: "Other",
				heading: undefined,
				blockId: undefined,
				alias: undefined,
				width: undefined,
				height: undefined,
				display: "Other",
			},
		],
	);
});

it("parses highlights, comments, math, footnotes, tags and block ids without treating headings as tags", () => {
	assert.equal(parseHighlights("a ==marked text== b")[0]?.text, "marked text");
	assert.equal(parseComments("a %%private%% b")[0]?.text, "private");
	assert.equal(parseInlineMath("value $x + y$ end")[0]?.text, "x + y");
	assert.equal(parseFootnoteRefs("claim[^note-1]")[0]?.id, "note-1");
	assert.deepEqual(
		parseTags("Text #project/active and (#done).").map((tag) => tag.tag),
		["project/active", "done"],
	);
	assert.equal(parseBlockId("A paragraph. ^abc-123")?.id, "abc-123");
});

it("rewrites only image size syntax", () => {
	assert.equal(withImageSize("![[a.png]]", 320), "![[a.png|320]]");
	assert.equal(withImageSize("![[a.png|300x200]]", 320, 180), "![[a.png|320x180]]");
	assert.equal(withImageSize("![[a.png|300]]", undefined), "![[a.png]]");
	assert.equal(withImageSize("![Diagram|300](a.png)", 480), "![Diagram|480](a.png)");
	assert.equal(withImageSize("![Diagram](a.png)", undefined), "![Diagram](a.png)");
	assert.deepEqual(parseImageAltSize("Diagram|300x200"), { alt: "Diagram", width: 300, height: 200 });
});

it("extracts outline and counts outside frontmatter and fenced code", () => {
	const note = "---\ntitle: Test\n---\n# One\n\n```md\n# Not a heading\n```\n\n## Two [[Note|label]]\n\nSetext\n---\n";
	assert.deepEqual(
		extractOutline(note).map(({ level, text, line }) => ({ level, text, line })),
		[
			{ level: 1, text: "One", line: 4 },
			{ level: 2, text: "Two label", line: 10 },
			{ level: 2, text: "Setext", line: 12 },
		],
	);
	assert.equal(countWords("---\ntitle: ignored words\n---\nOne two, three.").words, 3);
});

it("names attachments safely and uniquely", () => {
	assert.equal(attachmentFileName("My Screenshot (1).PNG", new Date()), "My-Screenshot-1-.PNG");
	assert.match(
		attachmentFileName("image", new Date("2026-12-29T01:02:03Z")),
		/^Pasted image 2026-12-29T01-02-03\.png$/,
	);
	assert.equal(uniqueFileName("a.png", new Set(["a.png", "a 1.png"])), "a 2.png");
	assert.deepEqual(clampCrop({ x: -10, y: 90, width: 500, height: 50 }, 200, 100), {
		x: 0,
		y: 90,
		width: 200,
		height: 10,
	});
});

it("moves and converts properties without disturbing neighbouring YAML", () => {
	const moved = applyFrontmatterEdit(NASTY, { type: "move", key: "created", direction: -1 });
	assert.ok(moved.ok);
	assert.match(moved.markdown, /created: 2026-12-29\ntags: \[vault, editor\]\ndone: false/);
	assert.match(moved.markdown, /# keep this comment/);
	assert.match(moved.markdown, /title: 'Quoted: title' # trailing comment/);

	const converted = applyFrontmatterEdit(NASTY, { type: "convert", key: "rating", kind: "text" });
	assert.ok(converted.ok);
	assert.match(converted.markdown, /rating: "4\.50"/);

	const listed = applyFrontmatterEdit("---\npeople: Ada, Grace # keep\n---\nBody\n", {
		type: "convert",
		key: "people",
		kind: "list",
	});
	assert.ok(listed.ok);
	assert.equal(listed.markdown, "---\npeople: # keep\n  - Ada\n  - Grace\n---\nBody\n");

	const scalar = applyFrontmatterEdit(listed.markdown, { type: "convert", key: "people", kind: "text" });
	assert.ok(scalar.ok);
	assert.match(scalar.markdown, /people: Ada, Grace/);
});

it("refuses property moves and conversions that would lose standalone comments", () => {
	const doc = "---\nitems:\n  - one\n  # keep with items\n  - two\nother: value\n---\n";
	assert.equal(applyFrontmatterEdit(doc, { type: "move", key: "items", direction: 1 }).ok, false);
	assert.equal(applyFrontmatterEdit(doc, { type: "convert", key: "items", kind: "text" }).ok, false);
	assert.equal(parseEditableFrontmatter(doc).complex, false);
});

it("transforms Obsidian constructs for reading without touching fenced code", () => {
	const reading = toReadingMarkdown(NASTY);
	assert.doesNotMatch(reading, /title: 'Quoted/);
	assert.match(reading, /\[alias\]\(#flint-wiki:Other%20Note\)/);
	assert.match(reading, /!\[\\|300x200\]\(diagram\.png\)/);
	assert.match(reading, /<mark>highlight<\/mark>/);
	assert.doesNotMatch(reading, /hidden/);
	assert.match(reading, /\[#project\/active\]\(#flint-tag:project%2Factive\)/);
	assert.match(reading, /\[\[not a link\]\] #notatag/);
	assert.doesNotMatch(reading, /\^block-1/);
});

it("edits table shape and alignment while preserving escaped pipes", () => {
	const model = parseMarkdownTableLines(["| Name | Value |", "| :--- | ---: |", "| a \\| b | 42 |"]);
	assert.ok(model);
	assert.equal(model.rows[0]?.[0], "a | b");
	const grown = insertTableColumn(insertTableRow(model, 0), 1);
	assert.equal(grown.header.length, 3);
	assert.equal(grown.rows.length, 2);
	const aligned = setTableColumnAlignment(grown, 1, "center");
	assert.match(serializeMarkdownTable(aligned), /:---:/);
	const shrunk = deleteTableColumn(deleteTableRow(aligned, 1), 2);
	assert.equal(shrunk.header.length, 2);
	assert.equal(shrunk.rows.length, 1);
});

it("handles a 10k-line note model without quadratic blow-up", () => {
	const note = Array.from({ length: 10_000 }, (_, i) =>
		i % 100 === 0 ? `## Heading ${i}` : `Line ${i} with [[Note ${i % 50}]] and #tag${i % 20}.`,
	).join("\n");
	const started = performance.now();
	const outline = extractOutline(note);
	const counts = countWords(note);
	const links = parseWikilinks(note);
	const elapsed = performance.now() - started;
	assert.equal(outline.length, 100);
	assert.ok(counts.words > 50_000);
	assert.equal(links.length, 9_900);
	assert.ok(elapsed < 2_000, `10k-line model pass took ${elapsed.toFixed(1)}ms`);
});

it("round-trips nastier notes: BOM, unicode, math block, nested callout, duplicate headings", () => {
	const nasty = [
		"\uFEFF# Título \u{1F525}",
		"",
		"$$",
		"\\int_0^1 x^2 dx",
		"$$",
		"",
		"> [!note] Outer",
		"> > [!tip] Inner",
		"> %% multi",
		"line comment %%",
		"",
		"## Repeat",
		"## Repeat",
		"",
		"> | quoted | table |",
		"> | --- | --- |",
		"> | a | b |",
		"",
		"- item with [[Note.v2]] and ![[a b.png|200]]",
	].join("\n");
	assert.equal(fromBufferText(toBufferText(nasty), dominantLineEnding(nasty)), nasty);
	assert.equal(extractOutline(nasty).filter((h) => h.text === "Repeat").length, 2);
});

it("computes note-relative paths for cropped images", () => {
	assert.equal(relativePathFrom("/vault/notes", "/vault/notes/img-cropped.png"), "img-cropped.png");
	assert.equal(relativePathFrom("/vault/notes", "/vault/notes/att/img.png"), "att/img.png");
	assert.equal(relativePathFrom("/vault/notes", "/vault/assets/img.png"), "../assets/img.png");
	assert.equal(relativePathFrom("", "img.png"), "img.png");
});
