import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMarkdownFrontmatter } from "../../../shared/markdown-properties/frontmatter.ts";
import {
	applyFrontmatterEdit,
	type FrontmatterEdit,
	frontmatterDateInputValue,
	frontmatterDatetimeInputValue,
	mergeFrontmatterDatetimeInput,
	parseEditableFrontmatter,
} from "../../../shared/markdown-properties/frontmatter-edit.ts";

function edited(markdown: string, edit: FrontmatterEdit): string {
	const result = applyFrontmatterEdit(markdown, edit);
	assert.ok(result.ok, `expected edit to succeed, got ${result.ok ? "" : result.reason}`);
	const editable = parseEditableFrontmatter(result.markdown);
	assert.equal(editable.complex, false);
	assert.deepEqual(
		parseMarkdownFrontmatter(result.markdown)?.entries,
		editable.entries.map(({ key, value, kind }) => ({ key, value, kind })),
	);
	return result.markdown;
}

function refused(markdown: string, edit: FrontmatterEdit, reason: string): void {
	assert.deepEqual(applyFrontmatterEdit(markdown, edit), { ok: false, reason });
}

const DOC = [
	"---",
	"# Note metadata",
	"title  :  'Ada''s note'   # title comment",
	'created: "2026-07-07"',
	"updated: '2026-07-07  21:48:00.001200000+0230' # precision",
	"rating: +4.50",
	"code: '014'",
	'draft: "false"',
	"done: False",
	"---",
	"",
	"# Heading",
	"",
	"Body  ",
].join("\n");

it("updates the scalar token, keeps its quote style, and distinguishes quoted booleans and numbers from native types", () => {
	assert.deepEqual(
		parseEditableFrontmatter(DOC).entries.map(({ kind }) => kind),
		["text", "date", "datetime", "number", "text", "text", "checkbox"],
	);
	assert.equal(
		edited(DOC, { type: "set", key: "title", value: "Ada's result" }),
		DOC.replace("Ada''s note", "Ada''s result"),
	);
	assert.equal(
		edited(DOC, { type: "set", key: "draft", value: "true" }),
		DOC.replace('draft: "false"', 'draft: "true"'),
	);
	assert.equal(edited(DOC, { type: "set", key: "code", value: "015" }), DOC.replace("'014'", "'015'"));
	assert.equal(edited(DOC, { type: "set", key: "rating", value: "+4.50" }), DOC);
	assert.equal(edited(DOC, { type: "set", key: "done", value: "False" }), DOC);
	assert.equal(edited(DOC, { type: "set", key: "done", value: "true" }), DOC.replace("done: False", "done: true"));
});

it("uses exact YAML boolean spellings and keeps mixed-case and quoted strings editable", () => {
	const tokens = ["true", "True", "TRUE", "false", "False", "FALSE", "tRuE", "FaLsE", '"true"', "'FaLsE'"];
	const doc = ["---", ...tokens.map((token, index) => `item${index}: ${token}`), "---", ""].join("\n");
	assert.deepEqual(
		parseEditableFrontmatter(doc).entries.map(({ kind, valueEditable }) => [kind, valueEditable]),
		[...tokens.slice(0, 6).map(() => ["checkbox", true]), ...tokens.slice(6).map(() => ["text", true])],
	);
	assert.equal(edited(doc, { type: "set", key: "item1", value: "True" }), doc);
	assert.equal(edited(doc, { type: "set", key: "item7", value: "TrUe" }), doc.replace("item7: FaLsE", "item7: TrUe"));
	assert.equal(
		edited(doc, { type: "set", key: "item7", value: "True" }),
		doc.replace("item7: FaLsE", 'item7: "True"'),
	);
	assert.equal(
		edited(doc, { type: "set", key: "item9", value: "True" }),
		doc.replace("item9: 'FaLsE'", "item9: 'True'"),
	);
	refused(doc, { type: "set", key: "item1", value: "tRuE" }, "invalid-value");
});

it("treats omitted values as null and leaves quoted empty strings editable", () => {
	const doc = `---\nmissing:\ncommented:  # no value\nexplicit: null\nshorthand: ~\nempty: ''\nblank: ""\n---\n`;
	assert.deepEqual(
		parseEditableFrontmatter(doc).entries.map(({ kind, valueEditable }) => [kind, valueEditable]),
		[
			["text", false],
			["text", false],
			["text", false],
			["text", false],
			["text", true],
			["text", true],
		],
	);
	for (const key of ["missing", "commented", "explicit", "shorthand"]) {
		refused(doc, { type: "set", key, value: "Note" }, "invalid-value");
	}
	assert.equal(edited(doc, { type: "set", key: "empty", value: "Note" }), doc.replace("empty: ''", "empty: 'Note'"));
	assert.equal(edited(doc, { type: "set", key: "blank", value: "Note" }), doc.replace('blank: ""', 'blank: "Note"'));
});

it("quotes strings that would be parsed as YAML syntax or implicit types", () => {
	const doc = "---\ntitle: old\n---\nBody\n";
	for (const value of [
		"true",
		"42",
		"1_200",
		"0x12",
		".inf",
		"~",
		"2026-07-07",
		"#hashtag",
		"- list item",
		"a # comment",
		"key: value",
		" a ",
		"",
	]) {
		const next = edited(doc, { type: "set", key: "title", value });
		assert.equal(next, doc.replace("old", JSON.stringify(value)));
		assert.equal(parseEditableFrontmatter(next).entries[0]?.value, value);
	}
	const scalarTags = "---\ntags: 'one, two'\n---\n";
	assert.equal(
		edited(scalarTags, { type: "set", key: "tags", value: "one, three" }),
		scalarTags.replace("two", "three"),
	);
	refused(scalarTags, { type: "append-items", key: "tags", items: ["new"] }, "invalid-value");
});

it("preserves mixed flow tokens, exact spacing, empty strings, duplicate occurrences and trailing comma", () => {
	const doc = `---\nvalues: [ true,  "true", 'same', same,  '', 'a, b]', null, 5, ]  # note\n---\nBody`;
	const appended = edited(doc, { type: "append-items", key: "values", items: ["true", ""] });
	assert.equal(appended, doc.replace("null, 5, ]", 'null, 5, "true", "", ]'));
	const removed = edited(appended, { type: "remove-item", key: "values", index: 3 });
	assert.equal(removed, appended.replace("'same', same,", "'same', "));
	assert.deepEqual(parseEditableFrontmatter(removed).entries[0]?.value, [
		"true",
		"true",
		"same",
		"",
		"a, b]",
		"null",
		"5",
		"true",
		"",
	]);
	for (const [source, expected] of [
		["[a, b]", "[a]"],
		["[ a, b, ]", "[ a,  ]"],
		["[b,]", "[]"],
	]) {
		const list = `---\nitems: ${source}\n---\n`;
		const { value } = parseEditableFrontmatter(list).entries[0]!;
		assert.equal(
			edited(list, { type: "remove-item", key: "items", index: value.length - 1 }),
			list.replace(source!, expected!),
		);
	}
});

it("treats non-breaking spaces as scalar content, not YAML list padding", () => {
	const doc = "---\nitems: [\u00a0]\nlabel: \u00a0[words]\n---\n";
	assert.equal(
		edited(doc, { type: "append-items", key: "items", items: ["added"] }),
		doc.replace("[\u00a0]", "[\u00a0, added]"),
	);
	assert.equal(parseEditableFrontmatter(doc).entries[1]?.value, "\u00a0[words]");
});

it("patches block list items by position through comments, null bullets and duplicates, preserving mixed endings", () => {
	const doc =
		"---\r\nitems:  # list\r\n  # before\n  - TRUE # boolean\r\n  - 'TRUE' # string\n  - # null\r\n  - '' # empty string\n\r\n  # keep\n  - TRUE # duplicate\r\n---\r\n\r\nBody";
	const removed = edited(doc, { type: "remove-item", key: "items", index: 4 });
	assert.equal(removed, doc.replace("  - TRUE # duplicate\r\n", ""));
	const appended = edited(removed, { type: "append-items", key: "items", items: ["TRUE", "word"] });
	assert.equal(
		appended,
		removed.replace("  - '' # empty string\n", "  - '' # empty string\n  - \"TRUE\"\n  - word\n"),
	);
	const one = "---\nitems: # comment\n  # keep\n  -     # null item\n---\n";
	assert.equal(
		edited(one, { type: "remove-item", key: "items", index: 0 }),
		"---\nitems: [] # comment\n  # keep\n---\n",
	);
	assert.equal(edited(one, { type: "remove", key: "items" }), "---\n  # keep\n---\n");
});

it("validates typed edits, preserves quoted dates and full timestamp suffixes, and removes whole fields", () => {
	assert.equal(frontmatterDateInputValue("2026-07-07"), "2026-07-07");
	assert.equal(frontmatterDateInputValue("2026-02-30"), "");
	assert.equal(frontmatterDatetimeInputValue("2026-07-07  21:48:00.001200000+0230"), "2026-07-07T21:48");
	const raw = "2026-07-07  21:48:00.001200000+0230";
	const merged = mergeFrontmatterDatetimeInput(raw, "2026-07-08T10:00");
	assert.equal(merged, "2026-07-08  10:00:00.001200000+0230");
	assert.equal(edited(DOC, { type: "set", key: "updated", value: merged }), DOC.replace(raw, merged));
	assert.equal(
		edited(DOC, { type: "set", key: "created", value: "2028-02-29" }),
		DOC.replace('"2026-07-07"', '"2028-02-29"'),
	);
	assert.equal(edited(DOC, { type: "remove", key: "created" }), DOC.replace('created: "2026-07-07"\n', ""));
	assert.equal(edited(DOC, { type: "remove", key: "rating" }), DOC.replace("rating: +4.50\n", ""));
	for (const [key, value] of [
		["rating", ""],
		["rating", "1e999"],
		["rating", "1e-"],
		["created", "2026-02-30"],
		["updated", "2026-08-01T10:30:02+26:00"],
		["done", "yes"],
	] as const) {
		refused(DOC, { type: "set", key, value }, "invalid-value");
	}
});

it("preserves numeric YAML subtypes on edit", () => {
	const doc = "---\ninteger: +4  # count\nfloat: +4.50 # score\n---\n";
	assert.equal(edited(doc, { type: "set", key: "float", value: "5" }), doc.replace("+4.50", "5.0"));
	assert.equal(edited(doc, { type: "set", key: "integer", value: "5" }), doc.replace("+4  # count", "5  # count"));
	assert.equal(edited(doc, { type: "set", key: "integer", value: "+4" }), doc);
	assert.equal(edited(doc, { type: "set", key: "float", value: "+4.50" }), doc);
	refused(doc, { type: "set", key: "integer", value: "4.5" }, "number-type");
	refused(doc, { type: "set", key: "integer", value: "4e0" }, "number-type");
});

it("adds, removes and renames a single property and leaves the body untouched", () => {
	const added = edited(DOC, { type: "add", key: "status", value: "in progress", kind: "text" });
	assert.equal(added, DOC.replace("done: False\n", "done: False\nstatus: in progress\n"));
	refused(DOC, { type: "add", key: "title", value: "x", kind: "text" }, "duplicate-key");
	refused(DOC, { type: "add", key: "true", value: "x", kind: "text" }, "invalid-key");
	assert.equal(
		edited(DOC, { type: "rename", key: "title", newKey: "headline" }),
		DOC.replace("title  :", "headline  :"),
	);
	assert.equal(edited(DOC, { type: "remove", key: "rating" }), DOC.replace("rating: +4.50\n", ""));
	assert.equal(
		edited("\n# Heading\r\n", { type: "add", key: "tags", value: ["alpha", "beta"], kind: "tags" }),
		"---\ntags:\n  - alpha\n  - beta\n---\n\n\n# Heading\r\n",
	);
	assert.equal(edited("", { type: "add", key: "title", value: "Note", kind: "text" }), "---\ntitle: Note\n---\n");
});

it("refuses unsupported but legitimate YAML constructs and TOML", () => {
	for (const doc of [
		"---\nauthor:\n  name: Ada\n---\nBody\n",
		"---\nsummary: |\n  multi\n  ---\n  line\n---\nBody\n",
		"---\nbase: &base value\ncopy: *base\n---\nBody\n",
		"---\nmeta: {a: 1}\n---\nBody\n",
		"---\ntags: [alpha,\n  beta]\n---\nBody\n",
		"---\nitems:\n  - name: first\n---\nBody\n",
		"---\ntitle: 'a\n  multi-line quoted scalar'\n---\n",
		'---\ntitle: "YAML escape: \\N"\n---\n',
	]) {
		assert.equal(parseEditableFrontmatter(doc).complex, true);
		refused(doc, { type: "add", key: "status", value: "x", kind: "text" }, "complex");
	}
	const toml = '+++\ntitle = "Note"\ntags = ["alpha"]\n+++\nBody\n';
	assert.equal(parseMarkdownFrontmatter(toml)?.entries[0]?.key, "title");
	refused(toml, { type: "set", key: "title", value: "Other" }, "toml");
	refused("---\ntitle: unclosed\n", { type: "add", key: "status", value: "x", kind: "text" }, "unclosed");
});

it("shares fences, line breaks and long frontmatter with the read-only extractor", () => {
	for (const ending of ["\r", "\r\n", "\n"]) {
		const header = ["---", ...Array.from({ length: 205 }, (_, i) => `prop${i}: note`), "...", ""].join(ending);
		const doc = `${header}Body without newline`;
		const next = edited(doc, { type: "add", key: "status", kind: "text", value: "new" });
		assert.equal(next, doc.replace(`${ending}...`, `${ending}status: new${ending}...`));
		assert.equal(parseMarkdownFrontmatter(next)?.body, "Body without newline");
	}
});

it("edits one list token in place without rewriting duplicates, quotes, comments or bare bullets", () => {
	const doc = "---\r\ntags: [one, 'one', one, ] # tail\r\nitems:\n  -\n  - two # note\n---\r\nBody";
	const edit = { type: "set-item", key: "tags", index: 1, value: "that's it" } as const;
	assert.equal(edited(doc, edit), doc.replace("'one'", "'that''s it'"));
	assert.equal(edited(doc, { ...edit, index: 0, value: "a,b" }), doc.replace("[one,", '["a,b",'));
	assert.equal(edited(doc, { ...edit, key: "items", index: 0, value: "added" }), doc.replace("  -\n", "  - added\n"));
	assert.equal(edited(doc, { ...edit, key: "items", value: "true" }), doc.replace("two", '"true"'));
	refused(doc, { ...edit, index: 8 }, "invalid-value");
	refused(doc, { ...edit, value: "a\nb" }, "invalid-value");
});
