// Pure mapping of Pi Roam's host Shiki `CodeColors` (`@earendil-works/elanor-code-themes`)
// AND Markdown / YAML Frontmatter syntax highlighting onto CSP-clean CodeMirror 6 `DecorationSet`
// and `HighlightStyle` inside Shadow DOM (`adoptedStyleSheets`).

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { type Extension, type Range, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { CodeColors } from "@earendil-works/pi-roam/v1/web";
import { tags } from "@lezer/highlight";
import { type FrontmatterTokenRole, tokenizeFrontmatterSpans } from "./frontmatter.ts";

const COLOR_VAR_TO_CLASS: Readonly<Record<string, string>> = {
	"var(--semantic-color-text-code-comment)": "cm-shiki-comment",
	"var(--semantic-color-text-code-punctuation)": "cm-shiki-punctuation",
	"var(--semantic-color-text-code-keyword)": "cm-shiki-keyword",
	"var(--semantic-color-text-code-function)": "cm-shiki-function",
	"var(--semantic-color-text-code-variable)": "cm-shiki-variable",
	"var(--semantic-color-text-code-string)": "cm-shiki-string",
	"var(--semantic-color-text-code-number)": "cm-shiki-number",
	"var(--semantic-color-text-code-type)": "cm-shiki-type",
};

const MARK_BY_CLASS: Readonly<Record<string, Decoration>> = {
	"cm-shiki-comment": Decoration.mark({ class: "cm-shiki-comment" }),
	"cm-shiki-punctuation": Decoration.mark({ class: "cm-shiki-punctuation" }),
	"cm-shiki-keyword": Decoration.mark({ class: "cm-shiki-keyword" }),
	"cm-shiki-function": Decoration.mark({ class: "cm-shiki-function" }),
	"cm-shiki-variable": Decoration.mark({ class: "cm-shiki-variable" }),
	"cm-shiki-string": Decoration.mark({ class: "cm-shiki-string" }),
	"cm-shiki-number": Decoration.mark({ class: "cm-shiki-number" }),
	"cm-shiki-type": Decoration.mark({ class: "cm-shiki-type" }),
};

const FM_ROLE_TO_CLASS: Readonly<Record<FrontmatterTokenRole, string>> = {
	punctuation: "cm-shiki-punctuation",
	keyword: "cm-shiki-keyword",
	string: "cm-shiki-string",
	number: "cm-shiki-number",
	type: "cm-shiki-type",
	comment: "cm-shiki-comment",
};

const FM_YAML_LINE = Decoration.line({ class: "cm-md-fm-yaml-line" });

export function shikiColorToClass(color: string | undefined): string | undefined {
	if (!color) return undefined;
	return COLOR_VAR_TO_CLASS[color];
}

/**
 * Converts a host `CodeColors` slice (`from` 0-based line + `lines` tokens) into a CodeMirror `DecorationSet`
 * aligned to `doc`'s character positions.
 */
export function buildShikiDecorations(doc: Text, colors: CodeColors): DecorationSet {
	if (colors.lines.length === 0 || doc.length === 0) {
		return Decoration.none;
	}

	const ranges: Range<Decoration>[] = [];
	for (let i = 0; i < colors.lines.length; i += 1) {
		const lineNumber1 = colors.from + i + 1;
		if (lineNumber1 < 1 || lineNumber1 > doc.lines) continue;
		const docLine = doc.line(lineNumber1);
		const tokens = colors.lines[i]!;
		let pos = docLine.from;

		for (const tok of tokens) {
			const len = tok.content.length;
			if (len <= 0) continue;
			const start = pos;
			const end = Math.min(docLine.to, pos + len);
			pos += len;
			if (end <= start) continue;

			const cls = shikiColorToClass(tok.color);
			const mark = cls ? MARK_BY_CLASS[cls] : undefined;
			if (mark) {
				ranges.push(mark.range(start, end));
			}
			if (pos >= docLine.to) break;
		}
	}

	return ranges.length === 0 ? Decoration.none : Decoration.set(ranges);
}

/**
 * Syntax-highlights leading YAML/TOML frontmatter in Edit view using Elanor's code token palette,
 * while neutralizing Lezer Markdown's Setext H2 inflation on `---` blocks.
 */
export function buildFrontmatterDecorations(doc: Text): DecorationSet {
	if (doc.lines < 2) return Decoration.none;
	const headSlice = doc.sliceString(0, Math.min(doc.length, 4096));
	const tokenized = tokenizeFrontmatterSpans(headSlice);
	if (!tokenized || tokenized.endLine > doc.lines) return Decoration.none;

	const ranges: Range<Decoration>[] = [];
	for (let ln = 1; ln <= tokenized.endLine; ln += 1) {
		ranges.push(FM_YAML_LINE.range(doc.line(ln).from));
	}
	for (const span of tokenized.spans) {
		if (span.line < 1 || span.line > doc.lines) continue;
		const lineObj = doc.line(span.line);
		const from = Math.min(lineObj.to, lineObj.from + span.startCol);
		const to = Math.min(lineObj.to, lineObj.from + span.endCol);
		if (to <= from) continue;
		const mark = MARK_BY_CLASS[FM_ROLE_TO_CLASS[span.role]];
		if (mark) ranges.push(mark.range(from, to));
	}

	return ranges.length === 0 ? Decoration.none : Decoration.set(ranges, true);
}

export const markdownFrontmatterField = StateField.define<DecorationSet>({
	create(state) {
		return buildFrontmatterDecorations(state.doc);
	},
	update(current, tr) {
		if (!tr.docChanged) return current;
		return buildFrontmatterDecorations(tr.state.doc);
	},
	provide: (field) => EditorView.decorations.from(field),
});

/**
 * Lezer Markdown syntax highlighting for CodeMirror 6 (raw Markdown & active-line marks).
 */
export const MARKDOWN_HIGHLIGHT_STYLE = HighlightStyle.define([
	{
		tag: tags.heading1,
		color: "var(--semantic-color-text-code-keyword)",
		fontWeight: "700",
		fontSize: "1.35em",
	},
	{
		tag: tags.heading2,
		color: "var(--semantic-color-text-code-keyword)",
		fontWeight: "650",
		fontSize: "1.22em",
	},
	{
		tag: tags.heading3,
		color: "var(--semantic-color-text-code-keyword)",
		fontWeight: "630",
		fontSize: "1.12em",
	},
	{
		tag: [tags.heading4, tags.heading5, tags.heading6, tags.heading],
		color: "var(--semantic-color-text-code-keyword)",
		fontWeight: "600",
	},
	{ tag: tags.strong, fontWeight: "700" },
	{ tag: tags.emphasis, fontStyle: "italic" },
	{ tag: tags.strikethrough, textDecoration: "line-through", color: "var(--semantic-color-text-secondary)" },
	{ tag: [tags.link, tags.url], color: "var(--semantic-color-text-link)" },
	{ tag: [tags.monospace, tags.string], color: "var(--semantic-color-text-code-string)" },
	{
		tag: [tags.processingInstruction, tags.contentSeparator, tags.list, tags.quote, tags.meta],
		color: "var(--semantic-color-text-code-punctuation)",
	},
	{ tag: tags.comment, color: "var(--semantic-color-text-code-comment)", fontStyle: "italic" },
]);

export const markdownHighlightingExtension: Extension = syntaxHighlighting(MARKDOWN_HIGHLIGHT_STYLE);

export const setShikiDecorations = StateEffect.define<CodeColors>();

export const shikiDecorationsField = StateField.define<DecorationSet>({
	create() {
		return Decoration.none;
	},
	update(current, tr) {
		let next = tr.docChanged ? current.map(tr.changes) : current;
		for (const effect of tr.effects) {
			if (effect.is(setShikiDecorations)) {
				next = buildShikiDecorations(tr.state.doc, effect.value);
			}
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

export const setAskedLineEffect = StateEffect.define<number | null>();

const ASKED_LINE_DECORATION = Decoration.line({
	attributes: { class: "cm-asked-line", "data-files-line-mark": "" },
});

export const askedLineField = StateField.define<DecorationSet>({
	create() {
		return Decoration.none;
	},
	update(current, tr) {
		let next = tr.docChanged ? current.map(tr.changes) : current;
		for (const effect of tr.effects) {
			if (effect.is(setAskedLineEffect)) {
				const lineNum = effect.value;
				if (lineNum === null || lineNum < 1 || tr.state.doc.lines === 0) {
					next = Decoration.none;
				} else {
					const clamped = Math.min(Math.max(1, lineNum), tr.state.doc.lines);
					const line = tr.state.doc.line(clamped);
					next = Decoration.set([ASKED_LINE_DECORATION.range(line.from)]);
				}
			}
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

/**
 * Shadow-DOM CodeMirror 6 theme derived 100% from Elanor / `rcarmo.themes` CSS custom properties.
 * Explicitly sets `-webkit-user-select: text; user-select: text` and `caret-color` inside ShadowRoot
 * so Pi Roam's `body { user-select: none }` never suppresses WebKit/Blink caret rendering.
 */
export const ELANOR_SHADOW_EDITOR_THEME = EditorView.theme({
	"&": {
		height: "100%",
		color: "var(--semantic-color-text-code, var(--semantic-color-text-primary))",
		backgroundColor: "transparent",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	"&.cm-focused": {
		outline: "none",
	},
	".cm-scroller": {
		overflow: "auto",
		fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
		lineHeight: "var(--semantic-typography-code-primary-line-height, 1.5)",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	".cm-content": {
		caretColor: "var(--semantic-color-text-primary)",
		minHeight: "100%",
		paddingBlock: "8px 28px",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	".cm-line": {
		caretColor: "var(--semantic-color-text-primary)",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	// Ensure drawn cursors (e.g. Vim mode / drop cursor) are always high-contrast on light & dark themes!
	".cm-cursor, .cm-dropCursor": {
		borderLeftColor: "var(--semantic-color-text-primary)",
		borderLeftWidth: "2px",
	},
	".cm-gutters": {
		backgroundColor: "var(--semantic-color-background-canvas)",
		color: "var(--semantic-color-text-secondary)",
		borderRight: "1px solid color-mix(in oklch, var(--semantic-color-border-secondary) 55%, transparent)",
		paddingInline: "4px 6px",
		WebkitUserSelect: "none",
		userSelect: "none",
	},
	".cm-activeLineGutter": {
		backgroundColor: "transparent",
		color: "var(--semantic-color-text-primary)",
		fontWeight: "550",
	},
	".cm-activeLine": {
		backgroundColor:
			"color-mix(in oklch, var(--semantic-color-background-fill-ghost-neutral-hover) 55%, transparent)",
	},
	".cm-asked-line": {
		backgroundColor: "color-mix(in oklch, var(--semantic-color-background-fill-secondary-warning) 65%, transparent)",
	},
	"&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
		backgroundColor: "color-mix(in oklch, var(--semantic-color-background-fill-selected) 32%, transparent)",
	},
	".cm-matchingBracket": {
		backgroundColor: "color-mix(in oklch, var(--semantic-color-border-primary) 45%, transparent)",
		outline: "1px solid var(--semantic-color-border-primary)",
	},
	".cm-panels": {
		backgroundColor: "var(--semantic-color-background-surface)",
		color: "var(--semantic-color-text-primary)",
		borderBlock: "1px solid var(--semantic-color-border-secondary)",
		fontFamily: "var(--semantic-font-family-ui)",
	},
	".cm-search": {
		padding: "6px 10px",
		display: "flex",
		flexWrap: "wrap",
		alignItems: "center",
		gap: "6px",
		fontSize: "12.5px",
	},
	".cm-textfield, .cm-button": {
		backgroundImage: "none",
		backgroundColor: "var(--semantic-color-background-canvas)",
		color: "var(--semantic-color-text-primary)",
		border: "1px solid var(--semantic-color-border-primary)",
		borderRadius: "var(--semantic-dimension-radius-small)",
		padding: "3px 8px",
		fontFamily: "var(--semantic-font-family-ui)",
		fontSize: "12px",
	},
	// YAML/TOML frontmatter lines in Edit mode: monospace + neutral 1em size (defeating Setext H2 inflation)
	".cm-line.cm-md-fm-yaml-line": {
		fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
		fontSize: "0.94em",
		lineHeight: "1.5",
		fontWeight: "400",
	},
	".cm-line.cm-md-fm-yaml-line span": {
		fontSize: "inherit",
		fontWeight: "400",
	},
	// Elanor / Shiki token classes (`@earendil-works/elanor-code-themes`)
	".cm-shiki-comment": {
		color: "var(--semantic-color-text-code-comment)",
		fontStyle: "italic",
	},
	".cm-shiki-punctuation": {
		color: "var(--semantic-color-text-code-punctuation)",
	},
	".cm-shiki-keyword": {
		color: "var(--semantic-color-text-code-keyword)",
	},
	".cm-shiki-function": {
		color: "var(--semantic-color-text-code-function)",
	},
	".cm-shiki-variable": {
		color: "var(--semantic-color-text-code-variable)",
	},
	".cm-shiki-string": {
		color: "var(--semantic-color-text-code-string)",
	},
	".cm-shiki-number": {
		color: "var(--semantic-color-text-code-number)",
	},
	".cm-shiki-type": {
		color: "var(--semantic-color-text-code-type)",
	},
	// Vim fat-cursor inside Shadow DOM
	".cm-fat-cursor": {
		backgroundColor: "color-mix(in oklch, var(--semantic-color-text-primary) 72%, transparent)",
		color: "var(--semantic-color-background-canvas)",
	},
	"&:not(.cm-focused) .cm-fat-cursor": {
		backgroundColor: "transparent",
		outline: "1px solid var(--semantic-color-text-secondary)",
	},
});
