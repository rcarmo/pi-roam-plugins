// CSP-compliant Shadow-DOM CodeMirror 6 surface (`adoptedStyleSheets`) powered by:
// - `@codemirror/lang-markdown` + YAML frontmatter syntax highlighter + PiClaw-style cursor-aware
//   Live Preview (`live-preview.ts`) for Markdown files
// - Pi Roam's shared Shiki tokenizer (`useCodeColors`, 200+ languages) for all code & config files
// - Native browser caret in normal mode (`user-select: text` + `caret-color`) and `@replit/codemirror-vim` (`:w` to save).

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	highlightTrailingWhitespace,
	highlightWhitespace,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import { type ShownLines, useCodeColors, useWarmCodeColors } from "@earendil-works/pi-roam/v1/web";
import { CodeMirror, Vim, vim } from "@replit/codemirror-vim";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
	type EditorFontSize,
	type EditorProseFont,
	type EditorTabSize,
	isMarkdownLanguage,
	parseMarkdownFrontmatter,
} from "./contract.ts";
import { createMarkdownLivePreviewExtension } from "./live-preview.ts";
import { selectedExcerpt } from "./share-context.ts";
import {
	askedLineField,
	ELANOR_SHADOW_EDITOR_THEME,
	frontmatterMarkdownExtension,
	markdownFrontmatterField,
	markdownHighlightingExtension,
	setAskedLineEffect,
	setFrontmatterYamlColors,
	setShikiDecorations,
	shikiDecorationsField,
} from "./shiki-decorations.ts";

export interface CodeMirrorHandle {
	openFind(): void;
	selectedExcerpt(): ReturnType<typeof selectedExcerpt>;
	replaceDocument(nextText: string): void;
	focus(): void;
}

export interface CodeMirrorSurfaceProps {
	readonly initialValue: string;
	readonly valueRevision: number;
	readonly language: string | undefined;
	readonly label: string;
	readonly writable: boolean;
	readonly vimMode: boolean;
	readonly livePreview: boolean;
	readonly proseFont: EditorProseFont;
	readonly fontSize: EditorFontSize;
	readonly tabSize: EditorTabSize;
	readonly showWhitespace: boolean;
	readonly lineWrap: boolean;
	readonly askedLine?: number | undefined;
	readonly onChange: (next: string) => void;
	readonly onCursorChange?: (pos: { readonly line: number; readonly col: number }) => void;
	readonly onSaveShortcut: () => void;
	readonly handleRef?: React.Ref<CodeMirrorHandle>;
	readonly className?: string;
}

let vimExRegistered = false;
const saveByView = new WeakMap<EditorView, () => void>();

function ensureVimWriteEx(): void {
	if (vimExRegistered) return;
	vimExRegistered = true;
	try {
		Vim.defineEx("write", "w", (cm) => {
			if (cm instanceof CodeMirror) saveByView.get(cm.cm6)?.();
		});
	} catch {
		// Ignore duplicate registration across hot reloads.
	}
}

function readOnlyExtension(writable: boolean): Extension {
	return [EditorState.readOnly.of(!writable), EditorView.editable.of(writable)];
}

function tabSizeExtension(tabSize: EditorTabSize): Extension {
	return [EditorState.tabSize.of(tabSize), indentUnit.of(" ".repeat(tabSize))];
}

/** Set font size only on `.cm-scroller` so `.cm-content`, `.cm-gutters`, and `em`-scaled `.cm-line`s inherit cleanly! */
function fontSizeExtension(fontSize: EditorFontSize): Extension {
	return EditorView.theme({
		".cm-scroller": {
			fontSize: `${fontSize}px`,
		},
	});
}

function whitespaceExtension(show: boolean, inMarkdownLivePreview: boolean): Extension {
	if (!show || inMarkdownLivePreview) return [];
	return [highlightWhitespace(), highlightTrailingWhitespace()];
}

function languageSyntaxExtension(language: string | undefined): Extension {
	if (isMarkdownLanguage(language)) {
		return [
			markdown({ base: markdownLanguage, extensions: [frontmatterMarkdownExtension] }),
			markdownHighlightingExtension,
			markdownFrontmatterField,
		];
	}
	return [shikiDecorationsField];
}

function livePreviewCompartmentExtension(
	language: string | undefined,
	livePreview: boolean,
	proseFont: EditorProseFont,
): Extension {
	if (!isMarkdownLanguage(language) || !livePreview) return [];
	return createMarkdownLivePreviewExtension(proseFont);
}

export function CodeMirrorShikiSurface({
	initialValue,
	valueRevision,
	language,
	label,
	writable,
	vimMode,
	livePreview,
	proseFont,
	fontSize,
	tabSize,
	showWhitespace,
	lineWrap,
	askedLine,
	onChange,
	onCursorChange,
	onSaveShortcut,
	handleRef,
	className,
}: CodeMirrorSurfaceProps) {
	useWarmCodeColors();

	const isMarkdown = isMarkdownLanguage(language);
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	const onCursorRef = useRef(onCursorChange);
	const onSaveRef = useRef(onSaveShortcut);
	onChangeRef.current = onChange;
	onCursorRef.current = onCursorChange;
	onSaveRef.current = onSaveShortcut;

	const compartments = useRef({
		readOnly: new Compartment(),
		vim: new Compartment(),
		tabSize: new Compartment(),
		fontSize: new Compartment(),
		whitespace: new Compartment(),
		lineWrap: new Compartment(),
		languageSyntax: new Compartment(),
		livePreview: new Compartment(),
		ariaLabel: new Compartment(),
	});

	// Sync `docText` immediately whenever `(initialValue, valueRevision)` resets the buffer!
	const [docState, setDocState] = useState<{ rev: number; text: string }>({
		rev: valueRevision,
		text: initialValue,
	});
	if (docState.rev !== valueRevision) {
		setDocState({ rev: valueRevision, text: initialValue });
	}
	const effectiveDocText = docState.rev === valueRevision ? docState.text : initialValue;

	const [shownLines, setShownLines] = useState<ShownLines>({ from: 0, to: 128 });
	// For non-Markdown files, tokenize the visible buffer via host Shiki;
	// for Markdown files, tokenize leading YAML/TOML frontmatter via host Shiki's real `yaml`/`toml` grammar!
	const parsedFm = isMarkdown ? parseMarkdownFrontmatter(effectiveDocText.slice(0, 4096)) : null;
	const shikiTargetCode = isMarkdown ? (parsedFm?.rawBlock ?? "") : effectiveDocText;
	const shikiTargetLang = isMarkdown ? (parsedFm ? parsedFm.format : undefined) : language;
	const shikiColors = useCodeColors(shikiTargetCode, shikiTargetLang, isMarkdown ? { from: 0, to: 200 } : shownLines);
	const shikiColorsRef = useRef(shikiColors);
	shikiColorsRef.current = shikiColors;

	useImperativeHandle(
		handleRef,
		() => ({
			openFind: () => {
				const v = viewRef.current;
				if (v) {
					v.focus();
					openSearchPanel(v);
				}
			},
			selectedExcerpt: () => {
				const state = viewRef.current?.state;
				if (!state) return null;
				const { from, to } = state.selection.main;
				return selectedExcerpt(state.doc, from, to);
			},
			replaceDocument: (nextText: string) => {
				const v = viewRef.current;
				if (!v) return;
				const current = v.state.doc.toString();
				if (current === nextText) return;
				v.dispatch({
					changes: { from: 0, to: v.state.doc.length, insert: nextText },
				});
			},
			focus: () => {
				viewRef.current?.focus();
			},
		}),
		[],
	);

	// Mount CodeMirror 6 inside an open ShadowRoot (`adoptedStyleSheets` — CSP `style-src 'self'` clean!).
	// Note: `drawSelection()` is intentionally omitted in normal mode so the browser's crisp native
	// blinking caret (`caret-color: var(--semantic-color-text-primary)`) renders natively.
	// biome-ignore lint/correctness/useExhaustiveDependencies: compartments reconfigure live props without recreating EditorView
	useLayoutEffect(() => {
		const el = hostRef.current;
		if (!el) return;

		ensureVimWriteEx();
		const shadow = el.shadowRoot ?? el.attachShadow({ mode: "open" });
		shadow.replaceChildren();

		const holder = el.ownerDocument.createElement("div");
		holder.style.position = "absolute";
		holder.style.top = "0";
		holder.style.right = "0";
		holder.style.bottom = "0";
		holder.style.left = "0";
		shadow.append(holder);

		const c = compartments.current;
		const syncViewport = (v: EditorView) => {
			if (v.state.doc.lines === 0) return;
			const startLine0 = Math.max(0, v.state.doc.lineAt(v.viewport.from).number - 1 - 16);
			const endLine0 = Math.min(v.state.doc.lines, v.state.doc.lineAt(v.viewport.to).number + 32);
			setShownLines((prev) =>
				Math.abs(prev.from - startLine0) < 8 && Math.abs(prev.to - endLine0) < 8
					? prev
					: { from: startLine0, to: Math.max(startLine0 + 64, endLine0) },
			);
		};

		const view = new EditorView({
			parent: holder,
			root: shadow,
			state: EditorState.create({
				doc: initialValue,
				extensions: [
					EditorState.lineSeparator.of("\n"),
					c.vim.of(vimMode ? vim() : []),
					c.readOnly.of(readOnlyExtension(writable)),
					c.tabSize.of(tabSizeExtension(tabSize)),
					c.fontSize.of(fontSizeExtension(fontSize)),
					c.whitespace.of(whitespaceExtension(showWhitespace, isMarkdownLanguage(language) && livePreview)),
					c.lineWrap.of(lineWrap ? EditorView.lineWrapping : []),
					c.languageSyntax.of(languageSyntaxExtension(language)),
					c.livePreview.of(livePreviewCompartmentExtension(language, livePreview, proseFont)),
					c.ariaLabel.of(EditorView.contentAttributes.of({ "aria-label": label })),
					lineNumbers(),
					highlightActiveLineGutter(),
					highlightActiveLine(),
					indentOnInput(),
					bracketMatching(),
					history(),
					search({ top: true }),
					highlightSelectionMatches(),
					askedLineField,
					ELANOR_SHADOW_EDITOR_THEME,
					keymap.of([
						{
							key: "Mod-s",
							run: () => {
								onSaveRef.current();
								return true;
							},
						},
						indentWithTab,
						...defaultKeymap,
						...historyKeymap,
						...searchKeymap,
					]),
					EditorView.updateListener.of((update) => {
						if (update.docChanged) {
							const next = update.state.doc.toString();
							setDocState({ rev: valueRevision, text: next });
							onChangeRef.current(next);
						}
						if (update.viewportChanged || update.docChanged) {
							syncViewport(update.view);
						}
						if (update.selectionSet || update.docChanged) {
							const head = update.state.selection.main.head;
							const lineObj = update.state.doc.lineAt(head);
							onCursorRef.current?.({
								line: lineObj.number,
								col: head - lineObj.from + 1,
							});
						}
					}),
				],
			}),
		});

		viewRef.current = view;
		saveByView.set(view, () => onSaveRef.current());
		syncViewport(view);

		if (shikiColorsRef.current.lines.length > 0) {
			if (isMarkdownLanguage(language)) {
				view.dispatch({ effects: setFrontmatterYamlColors.of(shikiColorsRef.current) });
			} else {
				view.dispatch({ effects: setShikiDecorations.of(shikiColorsRef.current) });
			}
		}

		return () => {
			if (viewRef.current === view) viewRef.current = null;
			saveByView.delete(view);
			view.destroy();
			holder.remove();
		};
	}, [valueRevision]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.readOnly.reconfigure(readOnlyExtension(writable)),
		});
	}, [writable]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.vim.reconfigure(vimMode ? vim() : []),
		});
	}, [vimMode]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.tabSize.reconfigure(tabSizeExtension(tabSize)),
		});
	}, [tabSize]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.fontSize.reconfigure(fontSizeExtension(fontSize)),
		});
	}, [fontSize]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.whitespace.reconfigure(
				whitespaceExtension(showWhitespace, isMarkdown && livePreview),
			),
		});
	}, [isMarkdown, livePreview, showWhitespace]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.lineWrap.reconfigure(lineWrap ? EditorView.lineWrapping : []),
		});
	}, [lineWrap]);

	useLayoutEffect(() => {
		const v = viewRef.current;
		if (!v) return;
		v.dispatch({
			effects: compartments.current.languageSyntax.reconfigure(languageSyntaxExtension(language)),
		});
		if (!isMarkdownLanguage(language) && shikiColorsRef.current.lines.length > 0) {
			v.dispatch({ effects: setShikiDecorations.of(shikiColorsRef.current) });
		}
	}, [language]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.livePreview.reconfigure(
				livePreviewCompartmentExtension(language, livePreview, proseFont),
			),
		});
	}, [language, livePreview, proseFont]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.ariaLabel.reconfigure(EditorView.contentAttributes.of({ "aria-label": label })),
		});
	}, [label]);

	useLayoutEffect(() => {
		const v = viewRef.current;
		if (!v || shikiColors.lines.length === 0) return;
		if (isMarkdown) {
			v.dispatch({ effects: setFrontmatterYamlColors.of(shikiColors) });
		} else {
			v.dispatch({ effects: setShikiDecorations.of(shikiColors) });
		}
	}, [isMarkdown, shikiColors]);

	useEffect(() => {
		const v = viewRef.current;
		if (!v) return;
		if (askedLine === undefined || askedLine < 1 || v.state.doc.lines === 0) {
			v.dispatch({ effects: setAskedLineEffect.of(null) });
			return;
		}
		const clamped = Math.min(Math.max(1, askedLine), v.state.doc.lines);
		const lineObj = v.state.doc.line(clamped);
		v.dispatch({
			selection: { anchor: lineObj.from },
			effects: [setAskedLineEffect.of(clamped), EditorView.scrollIntoView(lineObj.from, { y: "center" })],
		});
	}, [askedLine]);

	return (
		<div
			className={className}
			data-editor-cm=""
			data-editor-live-preview={isMarkdown && livePreview ? "true" : "false"}
			ref={hostRef}
		/>
	);
}
