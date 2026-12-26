import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { Tag, tags } from "@lezer/highlight";
import { useLayoutEffect, useRef } from "react";
import { statusFromMarkdownMarker } from "./markdown.ts";

// GFM gives both checkbox states the same atom tag and reads [-] as a link.
// Specialise its TaskList rule, leaving the rest of each item to the normal inline parser.
const markerTags = {
	pending: Tag.define(),
	in_progress: Tag.define(),
	completed: Tag.define(),
};
const MARKDOWN = markdown({
	base: markdownLanguage,
	extensions: {
		defineNodes: Object.entries(markerTags).map(([name, style]) => ({ name, style })),
		parseBlock: [
			{
				name: "TaskList",
				leaf(context, leaf) {
					if (context.parentType().name !== "ListItem") return null;
					// Drafts may lack the space added on save. Leave explicit Markdown links alone.
					const match = /^\[([ xX-])\](?!\(|\[)/.exec(leaf.content);
					if (!match) return null;
					const status = statusFromMarkdownMarker(match[1]!);
					return {
						nextLine: () => false,
						finish(cx, { start, content }) {
							cx.addLeafElement(
								leaf,
								cx.elt("Task", start, start + content.length, [
									cx.elt(status, start, start + 3),
									...cx.parser.parseInline(content.slice(3), start + 3),
								]),
							);
							return true;
						},
					};
				},
			},
		],
	},
});

// Match Editor's raw Markdown palette and heading hierarchy. Keep this table local so Plan can be staged
// and enabled by itself. There are no Live Preview widgets or file frontmatter processing in a plan.
const SOURCE_HIGHLIGHTING = syntaxHighlighting(
	HighlightStyle.define([
		// Style marks, not the list and quote nodes that cover their entire contents.
		{
			tag: [tags.processingInstruction, tags.contentSeparator, tags.meta],
			color: "var(--semantic-color-text-code-punctuation)",
		},
		{ tag: markerTags.pending, color: "var(--semantic-color-text-secondary)", fontWeight: "700" },
		{ tag: markerTags.in_progress, color: "var(--semantic-color-text-warning)", fontWeight: "700" },
		{ tag: markerTags.completed, color: "var(--semantic-color-text-positive)", fontWeight: "700" },
		{ tag: tags.heading1, color: "var(--semantic-color-text-code-keyword)", fontWeight: "700", fontSize: "1.5em" },
		{ tag: tags.heading2, color: "var(--semantic-color-text-code-keyword)", fontWeight: "650", fontSize: "1.3em" },
		{ tag: tags.heading3, color: "var(--semantic-color-text-code-keyword)", fontWeight: "630", fontSize: "1.15em" },
		{ tag: tags.heading4, color: "var(--semantic-color-text-code-keyword)", fontWeight: "620", fontSize: "1.05em" },
		{
			tag: [tags.heading5, tags.heading6, tags.heading],
			color: "var(--semantic-color-text-code-keyword)",
			fontWeight: "600",
		},
		{ tag: tags.strong, fontWeight: "700" },
		{ tag: tags.emphasis, fontStyle: "italic" },
		{ tag: tags.strikethrough, textDecoration: "line-through", color: "var(--semantic-color-text-secondary)" },
		{ tag: [tags.link, tags.url], color: "var(--semantic-color-text-link)" },
		{ tag: [tags.monospace, tags.string], color: "var(--semantic-color-text-code-string)" },

		{ tag: tags.comment, color: "var(--semantic-color-text-code-comment)", fontStyle: "italic" },
	]),
);

const SOURCE_THEME = EditorView.theme({
	"&": {
		height: "100%",
		color: "var(--semantic-color-text-code, var(--semantic-color-text-primary))",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	"&.cm-focused": { outline: "none" },
	".cm-scroller": { overflow: "auto" },
	".cm-content, .cm-line": {
		fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
		fontSize: "var(--semantic-typography-code-primary-font-size)",
		lineHeight: "var(--semantic-typography-code-primary-line-height)",
		caretColor: "var(--semantic-color-text-primary)",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	".cm-content": { minHeight: "100%" },
});

const OPTIONS = new Compartment();

/** A single local CodeMirror buffer per Edit session. Draft changes and remote revisions never reset it. */
export function PlanSource({
	className,
	initialMarkdown,
	label,
	onChange,
	onSave,
	writable,
}: {
	readonly className: string;
	readonly initialMarkdown: string;
	readonly label: string;
	readonly onChange: (markdown: string) => void;
	readonly onSave: (markdown: string) => void;
	readonly writable: boolean;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView>(null);
	const initialDoc = useRef(initialMarkdown);
	const callbacks = useRef({ onChange, onSave });
	useLayoutEffect(() => {
		callbacks.current = { onChange, onSave };
	}, [onChange, onSave]);

	useLayoutEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		// CodeMirror uses adopted style sheets in a shadow root, avoiding inline style tags under Pi Roam's CSP.
		const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
		const view = new EditorView({
			parent: shadow,
			root: shadow,
			state: EditorState.create({
				doc: initialDoc.current,
				extensions: [
					EditorState.lineSeparator.of("\n"),
					EditorView.lineWrapping,
					MARKDOWN,
					SOURCE_HIGHLIGHTING,
					SOURCE_THEME,
					history(),
					keymap.of([...defaultKeymap, ...historyKeymap]),
					OPTIONS.of([]),
					// Handle the save chords before CodeMirror’s default Mod+Enter (insert blank line).
					Prec.highest(
						EditorView.domEventHandlers({
							keydown(event, view) {
								if (
									event.isComposing ||
									view.composing ||
									!(event.ctrlKey || event.metaKey) ||
									(event.key.toLowerCase() !== "s" && event.key !== "Enter")
								)
									return false;
								if (!view.state.readOnly) callbacks.current.onSave(view.state.doc.toString());
								return true;
							},
						}),
					),
					EditorView.updateListener.of(({ docChanged, state }) => {
						if (docChanged) callbacks.current.onChange(state.doc.toString());
					}),
				],
			}),
		});
		viewRef.current = view;
		return () => {
			viewRef.current = null;
			view.destroy();
		};
	}, []);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: OPTIONS.reconfigure([
				EditorState.readOnly.of(!writable),
				EditorView.contentAttributes.of({ "aria-label": label }),
			]),
		});
	}, [label, writable]);

	useLayoutEffect(() => {
		viewRef.current?.focus();
	}, []);

	return <div className={className} data-plan-source="" ref={hostRef} />;
}
