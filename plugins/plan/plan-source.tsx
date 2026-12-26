import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { Tag } from "@lezer/highlight";
import { CodeMirrorSource } from "../../shared/markdown-source/code-mirror-source.tsx";
import { markdownSource } from "../../shared/markdown-source/markdown-source.ts";
import { statusFromMarkdownMarker } from "./markdown.ts";

// GFM gives both checkbox states the same atom tag and reads [-] as a link.
// Specialise its TaskList rule, leaving the rest of each item to the normal inline parser.
const markerTags = {
	pending: Tag.define(),
	in_progress: Tag.define(),
	completed: Tag.define(),
};
const MARKDOWN = markdownSource({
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

const CHECKLIST_HIGHLIGHTING = syntaxHighlighting(
	HighlightStyle.define([
		{ tag: markerTags.pending, color: "var(--semantic-color-text-secondary)", fontWeight: "700" },
		{ tag: markerTags.in_progress, color: "var(--semantic-color-text-warning)", fontWeight: "700" },
		{ tag: markerTags.completed, color: "var(--semantic-color-text-positive)", fontWeight: "700" },
	]),
);

const SOURCE_THEME = EditorView.theme({
	".cm-content, .cm-line": {
		fontSize: "var(--semantic-typography-code-primary-font-size)",
		lineHeight: "var(--semantic-typography-code-primary-line-height)",
	},
});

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
	return (
		<CodeMirrorSource
			className={className}
			data-plan-source=""
			extensions={() => [MARKDOWN, CHECKLIST_HIGHLIGHTING, SOURCE_THEME]}
			initialValue={initialMarkdown}
			label={label}
			onChange={onChange}
			onMount={(view) => {
				view.focus();
			}}
			onSave={onSave}
			saveOnModEnter
			writable={writable}
		/>
	);
}
