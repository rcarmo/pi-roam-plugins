// CSP-compliant Shadow-DOM CodeMirror 6 surface (`adoptedStyleSheets`) powered by:
// - `@codemirror/lang-markdown` + YAML frontmatter syntax highlighter + PiClaw-style cursor-aware
//   Live Preview (`live-preview.ts`) for Markdown files
// - Pi Roam's shared Shiki tokenizer (`useCodeColors`, 200+ languages) for all code & config files
// - Native browser caret in normal mode (`user-select: text` + `caret-color`) and `@replit/codemirror-vim` (`:w` to save).

import { indentWithTab } from "@codemirror/commands";
import { bracketMatching, ensureSyntaxTree, indentOnInput, indentUnit } from "@codemirror/language";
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
import { type ShownLines, useCodeColors, useMessages, useWarmCodeColors } from "@earendil-works/pi-roam/v1/web";
import { CodeMirror, Vim, vim } from "@replit/codemirror-vim";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { attachCollab, type CollabBinding, collabExtension } from "../../shared/document-editor/collab.web.ts";
import { bodyStart, propertyPrefix, replaceDocument } from "../../shared/markdown-properties/property-prefix.ts";
import { CodeMirrorSource } from "../../shared/markdown-source/code-mirror-source.tsx";
import { markdownSource } from "../../shared/markdown-source/markdown-source.ts";
import { boundedExcerpt, selectedExcerpt } from "../../shared/markdown-source/share-context.ts";
import {
	askedLineField,
	ELANOR_SHADOW_EDITOR_THEME,
	frontmatterMarkdownExtension,
	markdownFrontmatterField,
	setAskedLineEffect,
	setFrontmatterYamlColors,
	setShikiDecorations,
	shikiDecorationsField,
} from "../../shared/markdown-source/shiki-decorations.ts";
import { editableTables } from "../../shared/markdown-source/table-editor.ts";
import {
	type EditorFontSize,
	type EditorProseFont,
	type EditorTabSize,
	isMarkdownLanguage,
	parseMarkdownFrontmatter,
	slugifyMarkdownHeading,
} from "./contract.ts";
import { createMarkdownLivePreviewExtension, type LoadImage } from "./live-preview.ts";
import { classifyLivePreviewLinkHref } from "./markdown-links.ts";
import { messages } from "./messages.ts";

export interface CodeMirrorHandle {
	openFind(): void;
	documentText(): string | undefined;
	jumpToHeading(fragment: string): void;
	selectedExcerpt(): ReturnType<typeof selectedExcerpt>;
	replaceDocument(nextText: string): void;
	focus(): void;
}

export interface CodeMirrorSurfaceProps {
	readonly copilot: Extension;
	readonly initialValue: string;
	readonly collab?: CollabBinding | undefined;
	readonly valueRevision: number;
	readonly language: string | undefined;
	readonly label: string;
	readonly writable: boolean;
	readonly vimMode: boolean;
	readonly livePreview: boolean;
	readonly loadImage: LoadImage;
	readonly propertyLines: number;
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
		return [markdownSource({ extensions: [frontmatterMarkdownExtension] }), markdownFrontmatterField];
	}
	return [shikiDecorationsField];
}

function livePreviewCompartmentExtension(
	language: string | undefined,
	livePreview: boolean,
	loadImage: LoadImage,
	tables: Extension,
	proseFont: EditorProseFont,
): Extension {
	if (!isMarkdownLanguage(language) || !livePreview) return [];
	return [createMarkdownLivePreviewExtension(proseFont, loadImage), tables];
}

export function CodeMirrorShikiSurface({
	copilot,
	initialValue,
	collab,
	valueRevision,
	language,
	label,
	writable,
	vimMode,
	livePreview,
	loadImage,
	propertyLines,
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
	const { t } = useMessages(messages);
	const tables = useMemo(
		() =>
			editableTables({
				t,
				allowLink: classifyLivePreviewLinkHref,
				linkEvent: "rcarmo-editor-link",
				serialization: "normalized",
			}),
		[t],
	);

	const isMarkdown = isMarkdownLanguage(language);
	const excerptMode = useRef({ liveMarkdown: isMarkdown && livePreview, propertyLines });
	excerptMode.current = { liveMarkdown: isMarkdown && livePreview, propertyLines };
	const viewRef = useRef<EditorView | null>(null);
	const onCursorRef = useRef(onCursorChange);
	const onSaveRef = useRef(onSaveShortcut);
	onCursorRef.current = onCursorChange;
	onSaveRef.current = onSaveShortcut;

	const compartments = useRef({
		copilot: new Compartment(),
		vim: new Compartment(),
		tabSize: new Compartment(),
		fontSize: new Compartment(),
		whitespace: new Compartment(),
		languageSyntax: new Compartment(),
		livePreview: new Compartment(),
		properties: new Compartment(),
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
			documentText: () => viewRef.current?.state.doc.toString(),
			openFind: () => {
				const v = viewRef.current;
				if (v) {
					v.focus();
					openSearchPanel(v);
				}
			},
			jumpToHeading: (fragment) => {
				const view = viewRef.current;
				const slug = slugifyMarkdownHeading(fragment);
				if (!view || !slug) return;
				const { state } = view;
				let target: number | undefined;
				ensureSyntaxTree(state, state.doc.length, 50)?.iterate({
					enter(node) {
						if (target !== undefined) return false;
						if (
							/^(ATX|Setext)Heading/.test(node.name) &&
							slugifyMarkdownHeading(
								state.doc
									.lineAt(node.from)
									.text.replace(/^#+\s*/, "")
									.replace(/\s+#+\s*$/, ""),
							) === slug
						)
							target = node.from;
					},
				});
				if (target !== undefined) view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
			},
			selectedExcerpt: () => {
				const view = viewRef.current;
				if (!view) return null;
				const { doc, selection } = view.state;
				const { liveMarkdown, propertyLines } = excerptMode.current;
				const active = view.root.activeElement;
				const table = liveMarkdown && active?.closest("[data-table-editor]");
				if (table && view.contentDOM.contains(table)) {
					if (!(active instanceof HTMLInputElement)) return null;
					const row = Number(active.dataset.row);
					const excerpt = boundedExcerpt(active.value, active.selectionStart ?? 0, active.selectionEnd ?? 0);
					if (!excerpt || !Number.isSafeInteger(row) || row < 0) return null;
					// The header is row zero; body rows follow the delimiter line.
					const line = Math.min(doc.lines, doc.lineAt(view.posAtDOM(table)).number + (row === 0 ? 0 : row + 1));
					return { ...excerpt, firstLine: line, lastLine: line };
				}
				const { from, to } = selection.main;
				return selectedExcerpt(doc, from, to, liveMarkdown ? bodyStart(doc, propertyLines) : 0);
			},
			replaceDocument: (text) => replaceDocument(viewRef.current, text),
			focus: () => {
				viewRef.current?.focus();
			},
		}),
		[],
	);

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

	function extensions(): Extension {
		ensureVimWriteEx();
		const c = compartments.current;
		return [
			collabExtension(collab),
			c.copilot.of(copilot),
			c.vim.of(vimMode ? vim() : []),
			c.tabSize.of(tabSizeExtension(tabSize)),
			c.fontSize.of(fontSizeExtension(fontSize)),
			c.whitespace.of(whitespaceExtension(showWhitespace, isMarkdownLanguage(language) && livePreview)),
			c.languageSyntax.of(languageSyntaxExtension(language)),
			c.livePreview.of(livePreviewCompartmentExtension(language, livePreview, loadImage, tables, proseFont)),
			c.properties.of(propertyPrefix(propertyLines)),
			lineNumbers(),
			highlightActiveLineGutter(),
			highlightActiveLine(),
			indentOnInput(),
			bracketMatching(),
			search({ top: true }),
			highlightSelectionMatches(),
			askedLineField,
			ELANOR_SHADOW_EDITOR_THEME,
			keymap.of([indentWithTab, ...searchKeymap]),
			EditorView.updateListener.of((update) => {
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
		];
	}

	function mount(view: EditorView) {
		viewRef.current = view;
		const detach = attachCollab(view, collab);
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
			detach?.();
			if (viewRef.current === view) viewRef.current = null;
			saveByView.delete(view);
		};
	}

	useLayoutEffect(() => {
		viewRef.current?.dispatch({ effects: compartments.current.copilot.reconfigure(copilot) });
	}, [copilot]);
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
		const v = viewRef.current;
		if (!v) return;
		if (docState.rev !== valueRevision) return;
		const start = bodyStart(v.state.doc, propertyLines);
		v.dispatch({
			effects: compartments.current.properties.reconfigure(propertyPrefix(propertyLines)),
			...(v.state.selection.main.from < start ? { selection: { anchor: start } } : {}),
			filter: false,
		});
	}, [propertyLines, valueRevision, docState.rev]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.livePreview.reconfigure(
				livePreviewCompartmentExtension(language, livePreview, loadImage, tables, proseFont),
			),
		});
	}, [language, livePreview, loadImage, tables, proseFont]);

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
		<CodeMirrorSource
			className={className}
			data-editor-cm=""
			data-editor-live-preview={isMarkdown && livePreview ? "true" : "false"}
			extensions={extensions}
			initialValue={initialValue}
			key={valueRevision}
			label={label}
			focusableReadOnly={collab !== undefined}
			lineWrap={lineWrap}
			onChange={(text) => {
				setDocState({ rev: valueRevision, text });
				onChange(text);
			}}
			onMount={mount}
			onSave={onSaveShortcut}
			writable={writable}
		/>
	);
}
