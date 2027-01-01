import { Annotation, ChangeSet, type Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import type { CollabText } from "@earendil-works/pi-roam/v1/web";

export type TextSession = Extract<CollabText, { kind: "open" }>["session"];
type Cursor = ReturnType<TextSession["cursors"]>[number];
const remote = Annotation.define<boolean>();
const placeCursors = StateEffect.define<DecorationSet>();
const cursors = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, transaction) {
		for (const effect of transaction.effects) if (effect.is(placeCursors)) return effect.value;
		return transaction.docChanged ? value.map(transaction.changes) : value;
	},
	provide: (field) => EditorView.decorations.from(field),
});

export interface CollabBinding {
	readonly session: TextSession;
	readonly agentLabel: string;
	readonly onView: (view: EditorView | undefined) => void;
	readonly onRefused: (error?: unknown) => void;
	readonly onSelection: (hasSelection: boolean) => void;
}

class RemoteCaret extends WidgetType {
	readonly name: string;
	readonly color: number;
	constructor(name: string, color: number) {
		super();
		this.name = name;
		this.color = color;
	}
	override eq(other: RemoteCaret) {
		return this.name === other.name && this.color === other.color;
	}
	override toDOM(view: EditorView) {
		const el = view.dom.ownerDocument.createElement("span");
		el.className = `cm-document-caret cm-document-cursor-${this.color}`;
		const label = view.dom.ownerDocument.createElement("span");
		label.className = "cm-document-caret-name";
		label.textContent = this.name;
		el.append(label);
		el.setAttribute("aria-label", this.name);
		return el;
	}
}

const COLORS = 6;
const theme = EditorView.theme({
	...Object.fromEntries(
		Array.from({ length: COLORS }, (_, index) => [
			`.cm-document-cursor-${index + 1}`,
			{ "--document-caret": `var(--semantic-color-text-message-sender-${index + 1})` },
		]),
	),
	".cm-document-caret": {
		position: "relative",
		borderInlineStart: "2px solid var(--document-caret)",
		marginInlineEnd: "-2px",
		pointerEvents: "none",
	},
	".cm-document-caret-name": {
		position: "absolute",
		insetBlockEnd: "100%",
		insetInlineStart: "-2px",
		paddingInline: "var(--semantic-dimension-space-padding-xx-small)",
		backgroundColor: "var(--document-caret)",
		color: "var(--semantic-color-text-on-primary-fill)",
		font: "var(--semantic-typography-ui-tertiary)",
		whiteSpace: "nowrap",
		userSelect: "none",
	},
	".cm-document-selection": {
		backgroundColor: "color-mix(in srgb, var(--document-caret) 20%, transparent)",
	},
});

function cursorDecorations(positions: readonly Cursor[], label: string, length: number): DecorationSet {
	return Decoration.set(
		positions.flatMap((position) => {
			if (position.anchor < 0 || position.head < 0 || position.anchor > length || position.head > length) return [];
			const color = (position.client % COLORS) + 1;
			const range = Decoration.widget({
				widget: new RemoteCaret(position.kind === "person" ? position.name : label, color),
				side: 1,
			}).range(position.head);
			return position.anchor === position.head
				? [range]
				: [
						range,
						Decoration.mark({ class: `cm-document-selection cm-document-cursor-${color}` }).range(
							Math.min(position.anchor, position.head),
							Math.max(position.anchor, position.head),
						),
					];
		}),
		true,
	);
}

/** A host ChangeSet is from the host's CM bundle. Import its JSON into the editor's bundle before dispatch. */
function apply(view: EditorView, changes: ReturnType<TextSession["edit"]>) {
	if (changes === undefined) return;
	view.dispatch({
		changes: ChangeSet.fromJSON(changes.toJSON()),
		annotations: [remote.of(true), Transaction.addToHistory.of(false)],
		filter: false,
	});
}

export function collabExtension(binding: CollabBinding | undefined): Extension {
	if (!binding) return [];
	return [
		cursors,
		theme,
		EditorView.updateListener.of((update) => {
			const { session } = binding;
			for (const transaction of update.transactions) {
				if (!transaction.docChanged || transaction.annotation(remote) === true) continue;
				binding.onRefused();
				// TextSession consumes the changes structurally via iterChanges. No host instanceof check on this edge.
				const correction = session.edit(transaction.changes as unknown as Parameters<TextSession["edit"]>[0]);
				if (correction)
					queueMicrotask(() => {
						if (attached.has(update.view)) apply(update.view, correction);
					});
			}
			if (update.selectionSet || update.docChanged) {
				const { anchor, head, empty } = update.state.selection.main;
				if (anchor <= session.text.length && head <= session.text.length) session.select(anchor, head);
				binding.onSelection(!empty);
			}
		}),
	];
}

const attached = new WeakSet<EditorView>();

/** The hook owns the session; the surface only attaches its listener for this editor's lifetime. */
export function attachCollab(view: EditorView, binding: CollabBinding | undefined): (() => void) | undefined {
	if (!binding) return;
	const { session } = binding;
	const updateCursors = () =>
		view.dispatch({
			effects: placeCursors.of(cursorDecorations(session.cursors(), binding.agentLabel, view.state.doc.length)),
		});
	// A live edit can arrive between React’s render and this layout effect. Seed from
	// the session again before installing the incremental listener, with no history entry.
	const initial = session.text.toString();
	if (view.state.doc.toString() !== initial) {
		view.dispatch({
			changes: { from: 0, to: view.state.doc.length, insert: initial },
			annotations: [remote.of(true), Transaction.addToHistory.of(false)],
			filter: false,
		});
	}
	attached.add(view);
	binding.onView(view);
	session.listen({
		changes: (changes) => {
			apply(view, changes);
			updateCursors();
		},
		cursors: updateCursors,
		refused: binding.onRefused,
	});
	updateCursors();
	return () => {
		attached.delete(view);
		session.listen(undefined);
		binding.onView(undefined);
	};
}
