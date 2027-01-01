// Editor and Flint share the buffer, history and shortcuts. Flint signals
// changes immediately but defers full text sync for large vault notes.

import { indentWithTab } from "@codemirror/commands";
import { bracketMatching, ensureSyntaxTree, forceParsing, indentOnInput, indentUnit } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, Prec } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { useCodeColors, useMessages, useWarmCodeColors } from "@earendil-works/pi-roam/v1/web";
import { CodeMirror, Vim, vim } from "@replit/codemirror-vim";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { attachCollab, type CollabBinding, collabExtension } from "../../shared/document-editor/collab.web.ts";
import { bodyStart, propertyPrefix, replaceDocument } from "../../shared/markdown-properties/property-prefix.ts";
import { CodeMirrorSource } from "../../shared/markdown-source/code-mirror-source.tsx";
import { markdownSource } from "../../shared/markdown-source/markdown-source.ts";
import { selectedExcerpt } from "../../shared/markdown-source/share-context.ts";
import {
	askedLineField,
	ELANOR_SHADOW_EDITOR_THEME,
	frontmatterMarkdownExtension,
	markdownFrontmatterField,
	setAskedLineEffect,
	setFrontmatterYamlColors,
} from "../../shared/markdown-source/shiki-decorations.ts";
import { editableTables, focusTableAt } from "../../shared/markdown-source/table-editor.ts";
import { type FlintCommandOptions, flintWritingExtension, type InsertTable, insertTable } from "./commands.ts";
import {
	type FlintFontSize,
	type FlintProseFont,
	parseMarkdownFrontmatter,
	slugifyMarkdownHeading,
} from "./contract.ts";
import { createMarkdownLivePreviewExtension, type FlintLivePreviewHandlers, type LoadImage } from "./live-preview.ts";
import { classifyLivePreviewLinkHref } from "./markdown-links.ts";
import { messages } from "./messages.ts";

export interface FlintImageInsertion {
	isCurrent(): boolean;
	insert(text: string): boolean;
}

/** A transfer can only replace the selection that started it, in the same editor and document. */
function captureImageInsertion(viewRef: { readonly current: EditorView | null }): FlintImageInsertion | undefined {
	const view = viewRef.current;
	if (!view || view.state.readOnly) return;
	let { doc, selection } = view.state;
	const isCurrent = () =>
		viewRef.current === view && !view.state.readOnly && view.state.doc === doc && view.state.selection.eq(selection);
	return {
		isCurrent,
		insert(text) {
			if (!isCurrent()) return false;
			const { from, to } = selection.main;
			const transaction = view.state.update({
				changes: { from, to, insert: text },
				selection: { anchor: from + text.length },
				userEvent: "input",
			});
			if (!transaction.docChanged) return false;
			view.dispatch(transaction);
			view.focus();
			// A multi-file batch can append at the end of its own last insert.
			({ doc, selection } = view.state);
			return true;
		},
	};
}

export interface FlintHandle {
	openFind(): void;
	documentText(): string | undefined;
	jumpToHeading(fragment: string): void;
	jumpToLine(line: number): void;
	selectedExcerpt(): ReturnType<typeof selectedExcerpt>;
	replaceDocument(nextText: string): void;
	captureImageInsertion(): FlintImageInsertion | undefined;
	insertTable(): void;
	focus(): void;
}

export interface FlintSurfaceProps {
	readonly initialValue: string;
	readonly shikiValue?: string | undefined;
	readonly collab?: CollabBinding | undefined;
	readonly valueRevision: number;
	readonly label: string;
	readonly writable: boolean;
	readonly vimMode: boolean;
	readonly livePreview: boolean;
	readonly readableLine: boolean;
	readonly loadImage: LoadImage;
	readonly handlers: FlintLivePreviewHandlers;
	readonly commandOptions: FlintCommandOptions;
	readonly canInsertTable: () => boolean;
	readonly propertyLines: number;
	readonly proseFont: FlintProseFont;
	readonly fontSize: FlintFontSize;
	readonly lineWrap: boolean;
	readonly askedLine?: number | undefined;
	/** Debounced full-text sync for properties/outline/word count/autosave. */
	readonly onChange: (next: string) => void;
	/** Immediate, cheap dirty signal for the status bar and close protection. */
	readonly onDirty?: () => void;
	readonly onCursorChange?: (pos: { readonly line: number; readonly col: number }) => void;
	readonly onSaveShortcut: () => void;
	readonly onImageFiles?: (files: readonly File[], insertion: FlintImageInsertion) => void;
	readonly handleRef?: React.Ref<FlintHandle>;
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

export function FlintSurface(props: FlintSurfaceProps) {
	const {
		initialValue,
		collab,
		valueRevision,
		label,
		writable,
		vimMode,
		livePreview,
		readableLine,
		loadImage,
		handlers,
		commandOptions,
		canInsertTable,
		propertyLines,
		proseFont,
		fontSize,
		lineWrap,
		askedLine,
		onChange,
		onDirty,
		onCursorChange,
		onSaveShortcut,
		onImageFiles,
		handleRef,
		className,
	} = props;
	useWarmCodeColors();
	const { t } = useMessages(messages);
	const tables = useMemo(
		() =>
			editableTables({
				t,
				allowLink: classifyLivePreviewLinkHref,
				linkEvent: "rcarmo-flint-link",
				serialization: "preserve",
			}),
		[t],
	);

	const viewRef = useRef<EditorView | null>(null);
	const tableSettings = useRef({ livePreview, canInsertTable });
	useLayoutEffect(() => {
		tableSettings.current = { livePreview, canInsertTable };
	}, [livePreview, canInsertTable]);
	const runTableInsert: InsertTable = useCallback((view, token) => {
		const { livePreview, canInsertTable } = tableSettings.current;
		if (viewRef.current !== view || !canInsertTable()) return false;
		const range = insertTable(view, token);
		if (!range) return false;
		view.focus();
		if (livePreview) {
			forceParsing(view, range.to);
			if (!focusTableAt(view, range.from)) {
				// CodeMirror can defer mounting the scrolled-to widget until measurement.
				const { doc, selection } = view.state;
				requestAnimationFrame(() => {
					if (
						viewRef.current === view &&
						tableSettings.current.livePreview &&
						tableSettings.current.canInsertTable === canInsertTable &&
						canInsertTable() &&
						view.state.doc === doc &&
						view.state.selection.eq(selection) &&
						view.hasFocus
					)
						focusTableAt(view, range.from);
				});
			}
		}
		return true;
	}, []);
	const callbacks = useRef({ onChange, onDirty, onCursorChange, onSaveShortcut, onImageFiles });
	callbacks.current = { onChange, onDirty, onCursorChange, onSaveShortcut, onImageFiles };
	const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const compartments = useRef({
		vim: new Compartment(),
		fontSize: new Compartment(),
		livePreview: new Compartment(),
		properties: new Compartment(),
		writing: new Compartment(),
	});

	const parsedFm = parseMarkdownFrontmatter((props.shikiValue ?? initialValue).slice(0, 4096));
	const shikiColors = useCodeColors(parsedFm?.rawBlock ?? "", parsedFm?.format, { from: 0, to: 200 });
	const shikiRef = useRef(shikiColors);
	shikiRef.current = shikiColors;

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
				let target: number | undefined;
				ensureSyntaxTree(view.state, view.state.doc.length, 50)?.iterate({
					enter(node) {
						if (target !== undefined) return false;
						if (
							/^(ATX|Setext)Heading/.test(node.name) &&
							slugifyMarkdownHeading(
								view.state.doc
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
			jumpToLine: (line) => {
				const view = viewRef.current;
				if (!view) return;
				const clamped = Math.min(Math.max(1, line), view.state.doc.lines);
				const pos = view.state.doc.line(clamped).from;
				view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
				view.focus();
			},
			selectedExcerpt: () => {
				const state = viewRef.current?.state;
				if (!state) return null;
				const { from, to } = state.selection.main;
				return selectedExcerpt(state.doc, from, to);
			},
			replaceDocument: (text) => replaceDocument(viewRef.current, text),
			captureImageInsertion: () => captureImageInsertion(viewRef),
			insertTable: () => {
				const view = viewRef.current;
				const { livePreview, canInsertTable } = tableSettings.current;
				if (!view || !canInsertTable()) return;
				const { doc, selection } = view.state;
				// Let the host menu close and return focus before moving it to the editor.
				requestAnimationFrame(() => {
					if (
						viewRef.current === view &&
						view.state.doc === doc &&
						view.state.selection.eq(selection) &&
						tableSettings.current.livePreview === livePreview &&
						tableSettings.current.canInsertTable === canInsertTable
					)
						runTableInsert(view);
				});
			},
			focus: () => viewRef.current?.focus(),
		}),
		[runTableInsert],
	);

	const liveExtension = (): Extension =>
		livePreview ? [createMarkdownLivePreviewExtension(proseFont, loadImage, handlers, readableLine), tables] : [];

	function extensions(): Extension {
		ensureVimWriteEx();
		const c = compartments.current;
		return [
			collabExtension(collab),
			EditorView.contentAttributes.of({ spellcheck: "true" }),
			c.vim.of(vimMode ? vim() : []),
			c.fontSize.of(EditorView.theme({ ".cm-scroller": { fontSize: `${fontSize}px` } })),
			EditorState.tabSize.of(2),
			indentUnit.of("  "),
			markdownSource({ extensions: [frontmatterMarkdownExtension] }),
			markdownFrontmatterField,
			c.livePreview.of(liveExtension()),
			c.properties.of(propertyPrefix(propertyLines)),
			c.writing.of(flintWritingExtension(commandOptions, runTableInsert)),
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
			Prec.highest(
				EditorView.domEventHandlers({
					paste(event) {
						const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
						const insert = callbacks.current.onImageFiles;
						const insertion = files.length && insert ? captureImageInsertion(viewRef) : undefined;
						if (!insertion || !insert) return false;
						event.preventDefault();
						insert(files, insertion);
						return true;
					},
					drop(event) {
						const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
						const insert = callbacks.current.onImageFiles;
						const insertion = files.length && insert ? captureImageInsertion(viewRef) : undefined;
						if (!insertion || !insert) return false;
						event.preventDefault();
						insert(files, insertion);
						return true;
					},
				}),
			),
			EditorView.updateListener.of((update) => {
				if (update.docChanged && !collab) {
					callbacks.current.onDirty?.();
					if (syncTimer.current) clearTimeout(syncTimer.current);
					syncTimer.current = setTimeout(() => {
						syncTimer.current = null;
						callbacks.current.onChange(update.state.doc.toString());
					}, 250);
				}
				if (update.selectionSet || update.docChanged) {
					const head = update.state.selection.main.head;
					const lineObj = update.state.doc.lineAt(head);
					callbacks.current.onCursorChange?.({ line: lineObj.number, col: head - lineObj.from + 1 });
				}
			}),
		];
	}
	function mount(view: EditorView) {
		viewRef.current = view;
		const detach = attachCollab(view, collab);
		saveByView.set(view, () => callbacks.current.onSaveShortcut());
		if (shikiRef.current.lines.length > 0) {
			view.dispatch({ effects: setFrontmatterYamlColors.of(shikiRef.current) });
		}
		return () => {
			detach?.();
			if (syncTimer.current) {
				clearTimeout(syncTimer.current);
				syncTimer.current = null;
				callbacks.current.onChange(view.state.doc.toString());
			}
			if (viewRef.current === view) viewRef.current = null;
			saveByView.delete(view);
		};
	}
	useLayoutEffect(() => {
		viewRef.current?.dispatch({ effects: compartments.current.vim.reconfigure(vimMode ? vim() : []) });
	}, [vimMode]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.fontSize.reconfigure(
				EditorView.theme({ ".cm-scroller": { fontSize: `${fontSize}px` } }),
			),
		});
	}, [fontSize]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: liveExtension reads these props
	useLayoutEffect(() => {
		viewRef.current?.dispatch({ effects: compartments.current.livePreview.reconfigure(liveExtension()) });
	}, [livePreview, proseFont, loadImage, handlers, readableLine, tables]);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: compartments.current.writing.reconfigure(flintWritingExtension(commandOptions, runTableInsert)),
		});
	}, [commandOptions, runTableInsert]);

	useLayoutEffect(() => {
		void valueRevision;
		const v = viewRef.current;
		if (!v) return;
		const start = bodyStart(v.state.doc, propertyLines);
		v.dispatch({
			effects: compartments.current.properties.reconfigure(propertyPrefix(propertyLines)),
			...(v.state.selection.main.from < start ? { selection: { anchor: start } } : {}),
			filter: false,
		});
	}, [propertyLines, valueRevision]);

	useLayoutEffect(() => {
		const v = viewRef.current;
		if (!v || shikiColors.lines.length === 0) return;
		v.dispatch({ effects: setFrontmatterYamlColors.of(shikiColors) });
	}, [shikiColors]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: valueRevision reseeds the document; re-apply the asked line.
	useEffect(() => {
		const v = viewRef.current;
		if (!v) return;
		if (askedLine === undefined || askedLine < 1) {
			v.dispatch({ effects: setAskedLineEffect.of(null) });
			return;
		}
		const clamped = Math.min(Math.max(1, askedLine), v.state.doc.lines);
		const lineObj = v.state.doc.line(clamped);
		v.dispatch({
			selection: { anchor: lineObj.from },
			effects: [setAskedLineEffect.of(clamped), EditorView.scrollIntoView(lineObj.from, { y: "center" })],
		});
	}, [askedLine, valueRevision]);

	return (
		<CodeMirrorSource
			key={valueRevision}
			extensions={extensions}
			onMount={mount}
			onSave={onSaveShortcut}
			writable={writable}
			initialValue={initialValue}
			label={label}
			focusableReadOnly={collab !== undefined}
			lineWrap={lineWrap}
			className={className}
			data-flint-cm=""
			data-flint-live-preview={livePreview ? "true" : "false"}
		/>
	);
}
