// Pure mapping of Pi Roam's host Shiki `CodeColors` (`@earendil-works/elanor-code-themes`)
// AND Markdown / Obsidian-style Frontmatter syntax & line decorations onto CSP-clean CodeMirror 6
// `DecorationSet` and `HighlightStyle` inside Shadow DOM (`adoptedStyleSheets`).

import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { CodeColors } from "@earendil-works/pi-roam/v1/web";
import { tags } from "@lezer/highlight";
import { parseMarkdownFrontmatter } from "./frontmatter.ts";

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

const FM_OPEN_LINE = Decoration.line({ class: "cm-md-line-fm cm-md-line-fm-open" });
const FM_ROW_LINE = Decoration.line({ class: "cm-md-line-fm cm-md-line-fm-row" });
const FM_CLOSE_LINE = Decoration.line({ class: "cm-md-line-fm cm-md-line-fm-close" });
const FM_KEY_MARK = Decoration.mark({ class: "cm-fm-key" });
const FM_SEP_MARK = Decoration.mark({ class: "cm-fm-sep" });
const FM_VAL_MARK = Decoration.mark({ class: "cm-fm-val" });

const HEADING_LINE_DECOS: Readonly<Record<number, { normal: Decoration; first: Decoration }>> = {
	1: {
		normal: Decoration.line({ class: "cm-md-line-h1" }),
		first: Decoration.line({ class: "cm-md-line-h1 cm-md-line-heading-first" }),
	},
	2: {
		normal: Decoration.line({ class: "cm-md-line-h2" }),
		first: Decoration.line({ class: "cm-md-line-h2 cm-md-line-heading-first" }),
	},
	3: {
		normal: Decoration.line({ class: "cm-md-line-h3" }),
		first: Decoration.line({ class: "cm-md-line-h3 cm-md-line-heading-first" }),
	},
	4: {
		normal: Decoration.line({ class: "cm-md-line-h4" }),
		first: Decoration.line({ class: "cm-md-line-h4 cm-md-line-heading-first" }),
	},
	5: {
		normal: Decoration.line({ class: "cm-md-line-h5" }),
		first: Decoration.line({ class: "cm-md-line-h5 cm-md-line-heading-first" }),
	},
	6: {
		normal: Decoration.line({ class: "cm-md-line-h6" }),
		first: Decoration.line({ class: "cm-md-line-h6 cm-md-line-heading-first" }),
	},
};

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
 * Decorates leading YAML/TOML frontmatter in Obsidian horizontal-line style inside CodeMirror:
 * - Elanor horizontal hairlines on opening/closing fences and between property rows (zero box/card background)
 * - Bold property headers (`cm-fm-key`) and muted values (`cm-fm-val`) matching rendered Preview mode.
 */
export function buildFrontmatterDecorations(doc: Text): DecorationSet {
	if (doc.lines < 2) return Decoration.none;
	const headSlice = doc.sliceString(0, Math.min(doc.length, 4096));
	const parsed = parseMarkdownFrontmatter(headSlice);
	if (!parsed || parsed.endLine > doc.lines) return Decoration.none;

	const ranges: Range<Decoration>[] = [];
	const commentMark = MARK_BY_CLASS["cm-shiki-comment"]!;

	for (let ln = 1; ln <= parsed.endLine; ln += 1) {
		const line = doc.line(ln);
		const text = line.text;
		if (ln === 1) {
			ranges.push(FM_OPEN_LINE.range(line.from));
			if (line.from < line.to) ranges.push(FM_SEP_MARK.range(line.from, line.to));
			continue;
		}
		if (ln === parsed.endLine) {
			ranges.push(FM_CLOSE_LINE.range(line.from));
			if (line.from < line.to) ranges.push(FM_SEP_MARK.range(line.from, line.to));
			continue;
		}

		ranges.push(FM_ROW_LINE.range(line.from));
		if (line.from === line.to) continue;

		const trimStart = text.search(/\S/);
		if (trimStart >= 0 && text[trimStart] === "#") {
			ranges.push(commentMark.range(line.from + trimStart, line.to));
			continue;
		}
		const kvMatch = text.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/);
		if (kvMatch) {
			const keyStart = line.from + kvMatch[1]!.length;
			const keyEnd = keyStart + kvMatch[2]!.length;
			const sepEnd = keyEnd + kvMatch[3]!.length;
			ranges.push(FM_KEY_MARK.range(keyStart, keyEnd));
			ranges.push(FM_SEP_MARK.range(keyEnd, sepEnd));
			if (sepEnd < line.to) {
				ranges.push(FM_VAL_MARK.range(sepEnd, line.to));
			}
			continue;
		}
		const listMatch = text.match(/^(\s*-\s+)(.+)$/);
		if (listMatch) {
			const sepEnd = line.from + listMatch[1]!.length;
			ranges.push(FM_SEP_MARK.range(line.from, sepEnd));
			if (sepEnd < line.to) {
				ranges.push(FM_VAL_MARK.range(sepEnd, line.to));
			}
		}
	}

	return ranges.length === 0 ? Decoration.none : Decoration.set(ranges, true);
}

const HEADING_LEVEL_BY_NODE: Readonly<Record<string, number>> = {
	ATXHeading1: 1,
	SetextHeading1: 1,
	ATXHeading2: 2,
	SetextHeading2: 2,
	ATXHeading3: 3,
	ATXHeading4: 4,
	ATXHeading5: 5,
	ATXHeading6: 6,
};

function firstNonBlankLineAfter(doc: Text, afterLine: number): number {
	for (let ln = afterLine + 1; ln <= doc.lines; ln += 1) {
		if (doc.line(ln).text.trim().length > 0) return ln;
	}
	return afterLine + 1;
}

/**
 * Applies proportional vertical padding & line-level heading scale to ATX/Setext headings
 * in CodeMirror (outside frontmatter and fenced code blocks).
 */
export function buildMarkdownHeadingLineDecorations(state: EditorState): DecorationSet {
	const doc = state.doc;
	if (doc.length === 0) return Decoration.none;

	const headSlice = doc.sliceString(0, Math.min(doc.length, 4096));
	const parsedFm = parseMarkdownFrontmatter(headSlice);
	const fmEndLine = parsedFm && parsedFm.endLine <= doc.lines ? parsedFm.endLine : 0;
	const fmEndPos = fmEndLine > 0 ? doc.line(fmEndLine).to : -1;
	const firstBodyLine = firstNonBlankLineAfter(doc, fmEndLine);

	const ranges: Range<Decoration>[] = [];
	const seenLines = new Set<number>();

	syntaxTree(state).iterate({
		enter(node) {
			const level = HEADING_LEVEL_BY_NODE[node.name];
			if (level === undefined) return;
			if (node.from <= fmEndPos) return false;
			const startLine = doc.lineAt(node.from);
			const endLine = doc.lineAt(Math.max(node.from, node.to - 1));
			const decoPair = HEADING_LINE_DECOS[level];
			if (!decoPair) return false;
			for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
				if (seenLines.has(ln)) continue;
				seenLines.add(ln);
				const lineObj = doc.line(ln);
				const deco = ln === firstBodyLine ? decoPair.first : decoPair.normal;
				ranges.push(deco.range(lineObj.from));
			}
			return false;
		},
	});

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

export const markdownHeadingLinesField = StateField.define<DecorationSet>({
	create(state) {
		return buildMarkdownHeadingLineDecorations(state);
	},
	update(current, tr) {
		if (!tr.docChanged && syntaxTree(tr.state) === syntaxTree(tr.startState)) {
			return current;
		}
		return buildMarkdownHeadingLineDecorations(tr.state);
	},
	provide: (field) => EditorView.decorations.from(field),
});

/**
 * Lezer Markdown syntax highlighting for CodeMirror 6 matched to rendered View heading hierarchy
 * (`1.75em / 1.45em / 1.24em / 1.1em / 1em`) using Elanor `--semantic-color-*` tokens.
 */
export const MARKDOWN_HIGHLIGHT_STYLE = HighlightStyle.define([
	{
		tag: tags.heading1,
		color: "var(--semantic-color-text-primary)",
		fontWeight: "680",
	},
	{
		tag: tags.heading2,
		color: "var(--semantic-color-text-primary)",
		fontWeight: "650",
	},
	{
		tag: tags.heading3,
		color: "var(--semantic-color-text-primary)",
		fontWeight: "620",
	},
	{
		tag: [tags.heading4, tags.heading5, tags.heading6, tags.heading],
		color: "var(--semantic-color-text-primary)",
		fontWeight: "600",
	},
	{ tag: tags.strong, fontWeight: "650" },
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
 * Shadow-DOM CodeMirror 6 theme derived 100% from Elanor / `rcarmo.themes` CSS custom properties
 * (zero hardcoded `#hex` or `rgb(...)` literals; injected via `shadowRoot.adoptedStyleSheets`).
 */
export const ELANOR_SHADOW_EDITOR_THEME = EditorView.theme({
	"&": {
		height: "100%",
		color: "var(--semantic-color-text-code, var(--semantic-color-text-primary))",
		backgroundColor: "transparent",
	},
	"&.cm-focused": {
		outline: "none",
	},
	".cm-scroller": {
		overflow: "auto",
		fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)",
		lineHeight: "1.55",
	},
	".cm-content": {
		caretColor: "var(--semantic-color-text-primary)",
		minHeight: "100%",
		paddingBlock: "8px 28px",
	},
	".cm-gutters": {
		backgroundColor: "var(--semantic-color-background-canvas)",
		color: "var(--semantic-color-text-secondary)",
		borderRight: "1px solid color-mix(in oklch, var(--semantic-color-border-secondary) 55%, transparent)",
		paddingInline: "4px 6px",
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
	// Obsidian-style frontmatter lines in Edit mode: Elanor horizontal lines + bold keys, zero box!
	".cm-line.cm-md-line-fm": {
		fontSize: "1em",
		fontWeight: "400",
		lineHeight: "1.55",
	},
	".cm-line.cm-md-line-fm span": {
		fontSize: "1em",
		fontWeight: "inherit",
	},
	".cm-line.cm-md-line-fm-open": {
		paddingBlock: "2px 4px",
		borderBottom: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
	},
	".cm-line.cm-md-line-fm-row": {
		paddingBlock: "4px",
		borderBottom:
			"var(--semantic-dimension-border-width-default) solid color-mix(in oklch, var(--semantic-color-border-secondary) 55%, transparent)",
	},
	".cm-line.cm-md-line-fm-close": {
		paddingBlock: "3px 5px",
		marginBottom: "8px",
		borderBottom: "var(--semantic-dimension-border-width-default) solid var(--semantic-color-border-secondary)",
	},
	".cm-line.cm-md-line-fm .cm-fm-key": {
		color: "var(--semantic-color-text-primary)",
		fontWeight: "650",
	},
	".cm-line.cm-md-line-fm .cm-fm-sep": {
		color: "var(--semantic-color-text-secondary)",
		fontWeight: "400",
	},
	".cm-line.cm-md-line-fm .cm-fm-val": {
		color: "var(--semantic-color-text-secondary)",
		fontWeight: "400",
	},
	// Markdown heading scale & vertical padding in Edit mode (matched to View `1.75em / 1.45em / 1.24em / 1.1em`)
	".cm-line.cm-md-line-h1": {
		fontSize: "1.75em",
		lineHeight: "1.24",
		fontWeight: "680",
		letterSpacing: "-0.015em",
		paddingTop: "0.7em",
		paddingBottom: "0.22em",
	},
	".cm-line.cm-md-line-h2": {
		fontSize: "1.45em",
		lineHeight: "1.28",
		fontWeight: "650",
		letterSpacing: "-0.01em",
		paddingTop: "0.62em",
		paddingBottom: "0.18em",
	},
	".cm-line.cm-md-line-h3": {
		fontSize: "1.24em",
		lineHeight: "1.34",
		fontWeight: "620",
		letterSpacing: "-0.005em",
		paddingTop: "0.5em",
		paddingBottom: "0.14em",
	},
	".cm-line.cm-md-line-h4": {
		fontSize: "1.1em",
		lineHeight: "1.38",
		fontWeight: "600",
		paddingTop: "0.38em",
		paddingBottom: "0.1em",
	},
	".cm-line.cm-md-line-h5": {
		fontSize: "1em",
		lineHeight: "1.42",
		fontWeight: "620",
		paddingTop: "0.28em",
		paddingBottom: "0.08em",
	},
	".cm-line.cm-md-line-h6": {
		fontSize: "0.95em",
		lineHeight: "1.42",
		fontWeight: "600",
		color: "var(--semantic-color-text-secondary)",
		paddingTop: "0.28em",
		paddingBottom: "0.08em",
	},
	".cm-line.cm-md-line-heading-first": {
		paddingTop: "0.14em",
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
	// Vim fat-cursor & status bar inside Shadow DOM
	".cm-fat-cursor": {
		backgroundColor: "color-mix(in oklch, var(--semantic-color-text-primary) 72%, transparent)",
		color: "var(--semantic-color-background-canvas)",
	},
	"&:not(.cm-focused) .cm-fat-cursor": {
		backgroundColor: "transparent",
		outline: "1px solid var(--semantic-color-text-secondary)",
	},
});
