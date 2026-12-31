import assert from "node:assert/strict";
import { forceParsing, syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { waitFor } from "@testing-library/dom";

/** Exercise a mounted Live preview in each consumer. */
export async function assertTableParsing(view: EditorView) {
	const hasTable = () => Boolean(view.contentDOM.querySelector("[data-table-editor]"));
	// Let the parser run in slices; a loaded browser can exhaust one time budget.
	const parseWholeDocument = () =>
		waitFor(() => assert.equal(forceParsing(view, view.state.doc.length, 100), true), { timeout: 10000 });
	const pending = "| A | B |\n| --- |  |\n| x | y |\n";
	const set = (text: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
	set(pending);
	assert.equal(hasTable(), false);
	const at = pending.indexOf("|  |") + 2;
	view.dispatch({ changes: { from: at, insert: "---" } });
	await waitFor(() => assert.equal(hasTable(), true));
	view.dispatch({ changes: { from: 0, insert: "```md\n" } });
	await waitFor(() => assert.equal(hasTable(), false));
	view.dispatch({ changes: { from: 0, to: 6 } });
	await waitFor(() => assert.equal(hasTable(), true));

	const complete = view.state.doc.toString();
	for (const unsupported of [
		complete
			.split("\n")
			.map((line) => `> ${line}`)
			.join("\n"),
		`- item\n\n${complete
			.split("\n")
			.map((line) => `  ${line}`)
			.join("\n")}`,
		`A | B\n--- | ---\n${"a | b\n".repeat(2048)}`,
	]) {
		set(unsupported);
		await parseWholeDocument();
		assert.equal(hasTable(), false);
	}

	set(`${"Long paragraph.".repeat(2)}\n\n`.repeat(6875) + complete);
	assert.ok(syntaxTree(view.state).length < view.state.doc.length, "fixture must outlast the initial parser budget");
	await parseWholeDocument();
	view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
	await waitFor(() => assert.equal(hasTable(), true));
}
