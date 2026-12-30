import { EditorSelection, EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
// Keep the full document, line numbers and undo history in one CodeMirror instance.
// Live preview edits the body; only the property form may change the hidden prefix.
export function bodyStart(doc: Text, lines: number) {
	return lines === 0 ? 0 : lines < doc.lines ? doc.line(lines + 1).from : doc.length;
}

export function propertyPrefix(lines: number): Extension {
	if (!lines) return [];
	return [
		EditorView.decorations.compute(["doc"], (state) => {
			const end = bodyStart(state.doc, lines);
			return end
				? Decoration.set([Decoration.replace({ block: true, inclusive: false }).range(0, end)])
				: Decoration.none;
		}),
		EditorState.transactionFilter.of((tr) => {
			const start = bodyStart(tr.startState.doc, lines);
			let protectedEdit = false;
			tr.changes.iterChangedRanges((from) => {
				if (from < start) protectedEdit = true;
			});
			if (protectedEdit) return [];
			// A file ending at the closing fence has no line break for the first body text.
			if (tr.docChanged && tr.startState.doc.lines === lines && tr.newDoc.line(lines).to > start) {
				return [tr, { changes: { from: start, insert: "\n" }, sequential: true }];
			}
			if (!tr.selection?.ranges.some((r) => r.from < start)) return tr;
			return [
				tr,
				{
					selection: EditorSelection.create(
						tr.selection.ranges.map((r) =>
							EditorSelection.range(Math.max(start, r.anchor), Math.max(start, r.head)),
						),
						tr.selection.mainIndex,
					),
					sequential: true,
				},
			];
		}),
	];
}

/** Replace just the changed range, including protected frontmatter, after viewer approval. */
export function replaceDocument(v: EditorView | null, nextText: string) {
	if (!v) return;
	const current = v.state.doc.toString();
	if (current === nextText) return;
	// Retain the selection and scroll anchor in the untouched body.
	let from = 0;
	while (from < current.length && current[from] === nextText[from]) from++;
	let tail = 0;
	while (tail < Math.min(current.length, nextText.length) - from && current.at(-tail - 1) === nextText.at(-tail - 1))
		tail++;
	v.dispatch({
		changes: { from, to: current.length - tail, insert: nextText.slice(from, nextText.length - tail) },
		filter: false,
	});
}
