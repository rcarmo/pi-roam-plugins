import assert from "node:assert/strict";
import { it } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markdownSource } from "../../../shared/markdown-source/markdown-source.ts";
import { frontmatterMarkdownExtension } from "../../../shared/markdown-source/shiki-decorations.ts";
import {
	collectTags,
	flintCompletionSource,
	insertFootnote,
	insertLink,
	insertTable,
	setHeading,
	toggleLinePrefix,
	toggleTask,
	toggleWrap,
} from "../commands.ts";

function fakeView(doc: string, anchor: number, head = anchor, writable = true) {
	let state = EditorState.create({
		doc,
		selection: EditorSelection.range(anchor, head),
		extensions: [markdownSource({ extensions: [frontmatterMarkdownExtension] }), EditorState.readOnly.of(!writable)],
	});
	const view = {
		get state() {
			return state;
		},
		dispatch(spec: TransactionSpec | Transaction) {
			state = (spec instanceof Transaction ? spec : state.update(spec)).state;
		},
	};
	return {
		view: view as unknown as EditorView,
		text: () => state.doc.toString(),
		selection: () => [state.selection.main.anchor, state.selection.main.head] as const,
	};
}

it("toggles wrapping around a selection and unwraps it", () => {
	const editor = fakeView("make this bold", 5, 9);
	assert.equal(toggleWrap("**")(editor.view), true);
	assert.equal(editor.text(), "make **this** bold");
	assert.deepEqual(editor.selection(), [7, 11]);
	assert.equal(toggleWrap("**")(editor.view), true);
	assert.equal(editor.text(), "make this bold");
});

it("wraps the word at the cursor for highlight and inline code", () => {
	const highlight = fakeView("mark word here", 6);
	toggleWrap("==")(highlight.view);
	assert.equal(highlight.text(), "mark ==word== here");
	const code = fakeView("run command now", 5);
	toggleWrap("`")(code.view);
	assert.equal(code.text(), "run `command` now");
});

it("sets and clears heading levels", () => {
	const editor = fakeView("Title", 2);
	setHeading(2)(editor.view);
	assert.equal(editor.text(), "## Title");
	setHeading(2)(editor.view);
	assert.equal(editor.text(), "Title");
	setHeading(1)(editor.view);
	assert.equal(editor.text(), "# Title");
});

it("toggles tasks and promotes bullets", () => {
	const task = fakeView("- [ ] ship", 3);
	toggleTask(task.view);
	assert.equal(task.text(), "- [x] ship");
	toggleTask(task.view);
	assert.equal(task.text(), "- [ ] ship");
	const bullet = fakeView("- item", 2);
	toggleTask(bullet.view);
	assert.equal(bullet.text(), "- [ ] item");
});

it("inserts wikilinks and Markdown links around selections", () => {
	const wiki = fakeView("see Project", 4, 11);
	insertLink(true)(wiki.view);
	assert.equal(wiki.text(), "see [[Project]]");
	const markdown = fakeView("see Project", 4, 11);
	insertLink(false)(markdown.view);
	assert.equal(markdown.text(), "see [Project]()");
});

it("inserts the next footnote reference and definition", () => {
	const editor = fakeView("Claim.\n\n[^1]: Existing.", 5);
	insertFootnote(editor.view);
	assert.equal(editor.text(), "Claim[^2].\n\n[^1]: Existing.\n\n[^2]: ");
});

it("collects inline tags without heading markers", () => {
	const state = EditorState.create({ doc: "# Heading\nText #project/active #done #project/active" });
	assert.deepEqual(collectTags(state), ["done", "project/active"]);
});

it("places the cursor in the new footnote definition", () => {
	const editor = fakeView("Claim.\n\n[^1]: Existing.", 5);
	insertFootnote(editor.view);
	assert.equal(editor.selection()[0], editor.text().length);
});

it("does not strip one asterisk from bold when toggling italic", () => {
	const editor = fakeView("**bold**", 2, 6);
	toggleWrap("*")(editor.view);
	assert.equal(editor.text(), "***bold***");
});

it("numbers each line when toggling a numbered list", () => {
	const editor = fakeView("one\ntwo\nthree", 0, 13);
	toggleLinePrefix("1. ")(editor.view);
	assert.equal(editor.text(), "1. one\n2. two\n3. three");
	toggleLinePrefix("1. ")(editor.view);
	assert.equal(editor.text(), "one\ntwo\nthree");
});

it("limits suggestions to the active Markdown context", () => {
	const source = flintCompletionSource(
		{
			notes: () => ["Other"],
			tags: () => ["review"],
			files: (image) => (image ? ["image.png"] : ["Other.md", "file.pdf"]),
		},
		(view, token) => insertTable(view, token) !== undefined,
	);
	function options(doc: string) {
		const state = EditorState.create({ doc, extensions: [markdown()] });
		return source(new CompletionContext(state, doc.length, false))?.options.map(({ label }) => label) ?? [];
	}
	for (const doc of [
		"#",
		"##",
		"# Heading",
		"[anchor](#",
		"[link](https://",
		"path/to",
		"~~~\n[[",
		"```\n#rev",
		"[[Other|display",
	])
		assert.deepEqual(options(doc), [], doc);
	assert.deepEqual(options("[link]("), ["Other.md", "file.pdf"]);
	assert.deepEqual(options("![alt]("), ["image.png"]);
	assert.deepEqual(options("Text #"), ["review"]);
	assert.ok(options("/he").includes("/heading 1"));
	assert.ok(options("> [!no").includes("note"));
	assert.deepEqual(collectTags("# Heading\n#review `[x] #code` [ref](#anchor)\n~~~\n#example\n~~~"), ["review"]);
});

it("does not offer inline tags in frontmatter or Markdown comments", () => {
	const source = flintCompletionSource(
		{ tags: () => ["review"] },
		(view, token) => insertTable(view, token) !== undefined,
	);
	for (const [type, text] of [
		["FrontMatter", "---\ntitle: #rev\n---"],
		["CommentBlock", "<!--\n #rev\n-->"],
		["Comment", "Text <!-- #rev -->"],
	]) {
		const doc = `${text}\n\nBody #rev`;
		const state = EditorState.create({
			doc,
			extensions: markdownSource({ extensions: [frontmatterMarkdownExtension] }),
		});
		const pos = doc.indexOf("#rev") + 4;
		// These are real Lezer nodes from Flint's parser, not stand-ins.
		assert.equal(syntaxTree(state).resolve(pos, -1).name, type);
		assert.equal(source(new CompletionContext(state, pos, false)), null);
		assert.equal(source(new CompletionContext(state, pos, true)), null);
		assert.equal(source(new CompletionContext(state, doc.length, false))?.options[0]?.label, "review");
	}
});

it("inserts outside surrounding blocks and refuses read-only, YAML and code contexts", () => {
	for (const [text, marker] of [
		["---\ntitle: Note\n---\n\nBody\n", "Note"],
		["```md\nexample\n```\n", "example"],
		["> ~~~md\n> example\n> ~~~\n", "example"],
		["~~~md\nexample\n", "\n"],
		["    example\n", "example"],
	]) {
		const caret = text.lastIndexOf(marker) + marker.length;
		const { view, text: current } = fakeView(text, caret);
		assert.equal(insertTable(view), undefined, text);
		assert.equal(current(), text);
	}
	const readonly = fakeView("Body", 1, 1, false);
	assert.equal(insertTable(readonly.view), undefined);
	assert.equal(readonly.text(), "Body");
	const editor = fakeView("Above\n\nBelow", 6);
	assert.ok(insertTable(editor.view));
	assert.match(editor.text(), /^Above\n\n\| Header .*\n\nBelow$/s);
	const [from, to] = editor.selection();
	assert.equal(editor.text().slice(from, to), "Header");
});
