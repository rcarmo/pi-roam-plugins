import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { Compartment, EditorState, type Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useLayoutEffect, useRef } from "react";

interface SourceProps {
	readonly className?: string | undefined;
	readonly initialValue: string;
	readonly label: string;
	readonly writable: boolean;
	readonly focusableReadOnly?: boolean;
	readonly lineWrap?: boolean;
	readonly saveOnModEnter?: boolean;
	/** Omit when an extension owns incremental draft sync (for example Flint). */
	readonly onChange?: (text: string) => void;
	readonly onSave: (text: string) => void;
	/** Built once per buffer. Reconfigure plugin-specific settings with compartments. */
	readonly extensions: () => Extension;
	readonly onMount?: (view: EditorView) => undefined | (() => void);
	readonly [attribute: `data-${string}`]: string;
}

const baseTheme = EditorView.theme({
	"&": {
		height: "100%",
		color: "var(--semantic-color-text-code, var(--semantic-color-text-primary))",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
	"&.cm-focused": { outline: "none" },
	".cm-scroller": { overflow: "auto", fontFamily: "var(--semantic-typography-code-primary-font-family, monospace)" },
	".cm-content": { minHeight: "100%" },
	".cm-content, .cm-line": {
		caretColor: "var(--semantic-color-text-primary)",
		WebkitUserSelect: "text",
		userSelect: "text",
	},
});

const options = new Compartment();
function viewOptions(label: string, writable: boolean, lineWrap: boolean, focusableReadOnly: boolean): Extension {
	return [
		EditorState.readOnly.of(!writable),
		EditorView.editable.of(writable),
		EditorView.contentAttributes.of({
			"aria-label": label,
			...(!writable && focusableReadOnly ? { tabindex: "0" } : {}),
		}),
		lineWrap ? EditorView.lineWrapping : [],
	];
}

/** A local, uncontrolled buffer. Change the React key only when replacing the document. */
export function CodeMirrorSource({
	initialValue,
	label,
	writable,
	focusableReadOnly = false,
	lineWrap = true,
	saveOnModEnter = false,
	onChange,
	onSave,
	extensions,
	onMount,
	...hostProps
}: SourceProps) {
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const callbacks = useRef({ onChange, onSave, saveOnModEnter });
	useLayoutEffect(() => {
		callbacks.current = { onChange, onSave, saveOnModEnter };
	}, [onChange, onSave, saveOnModEnter]);

	// A shadow root lets CodeMirror adopt its stylesheets under Pi Roam's CSP.
	// biome-ignore lint/correctness/useExhaustiveDependencies: initial props seed the buffer; live options are reconfigured below.
	useLayoutEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
		const holder = host.ownerDocument.createElement("div");
		holder.style.position = "absolute";
		holder.style.inset = "0";
		shadow.append(holder);
		const view = new EditorView({
			parent: holder,
			root: shadow,
			state: EditorState.create({
				doc: initialValue,
				extensions: [
					EditorState.lineSeparator.of("\n"),
					options.of(viewOptions(label, writable, lineWrap, focusableReadOnly)),
					extensions(),
					baseTheme,
					history(),
					keymap.of([...defaultKeymap, ...historyKeymap]),
					// Run before Markdown's Mod+Enter binding, including inside the shadow root.
					Prec.highest(
						EditorView.domEventHandlers({
							keydown(event, view) {
								if (
									event.isComposing ||
									view.composing ||
									event.altKey ||
									event.shiftKey ||
									!(event.ctrlKey || event.metaKey)
								)
									return false;
								if (
									event.key.toLowerCase() !== "s" &&
									!(callbacks.current.saveOnModEnter && event.key === "Enter")
								)
									return false;
								if (!view.state.readOnly) callbacks.current.onSave(view.state.doc.toString());
								return true;
							},
						}),
					),
					EditorView.updateListener.of(({ docChanged, state }) => {
						if (docChanged) callbacks.current.onChange?.(state.doc.toString());
					}),
				],
			}),
		});
		viewRef.current = view;
		const unmount = onMount?.(view);
		return () => {
			unmount?.();
			viewRef.current = null;
			view.destroy();
			holder.remove();
		};
	}, []);

	useLayoutEffect(() => {
		viewRef.current?.dispatch({
			effects: options.reconfigure(viewOptions(label, writable, lineWrap, focusableReadOnly)),
		});
	}, [label, writable, lineWrap, focusableReadOnly]);

	return <div {...hostProps} ref={hostRef} />;
}
