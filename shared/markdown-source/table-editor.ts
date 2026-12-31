// Adapted from rcarmo/piclaw@95f16013cdc39c86ba20a7af0ed96a3c189eaa7c
// runtime/extensions/viewers/editor/markdown/{table-editor,table-keymap}.ts.
// MIT, copyright (c) 2026 Rui Carmo. See LICENSE.
// Native inputs inside CodeMirror's shadow root keep composition, selection and paste
// local to a cell. Only a checked replacement of the current table changes the draft.
import { redo, undo } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, Prec, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { keepDraft } from "../draft-keys/draft-keys.ts";
import type { tableLabels } from "./table-messages.ts";
import {
	deleteTableColumn,
	deleteTableRow,
	type EditableTableModel,
	insertTableColumn,
	insertTableRow,
	parseMarkdownTableLines,
	parseTableCellInlineMarkdown,
	serializeMarkdownTable,
	setTableColumnAlignment,
	type TableCellInlineToken,
} from "./table-model.ts";

const actions = [
	"tableInsertRow",
	"tableDeleteRow",
	"tableInsertColumn",
	"tableDeleteColumn",
	"tableLeft",
	"tableCenter",
	"tableRight",
] as const;
type Action = (typeof actions)[number];
interface TableOptions {
	readonly t: (key: keyof typeof tableLabels) => string;
	readonly allowLink: (url: string) => unknown;
	readonly linkEvent: string;
	readonly serialization: "normalized" | "preserve";
}
// Limit the rectangular expansion of ragged tables. Oversized tables stay editable as source.
const maxCells = 4096;

function renderTokens(parent: HTMLElement, tokens: TableCellInlineToken[], allowLink: TableOptions["allowLink"]) {
	const doc = parent.ownerDocument;
	for (const token of tokens) {
		if (token.type === "text" || token.type === "entity") {
			parent.append(token.text);
			continue;
		}
		if (token.type === "image") {
			parent.append(token.alt || token.raw);
			continue;
		}
		if (token.type === "code") {
			const code = doc.createElement("code");
			code.textContent = token.text;
			parent.append(code);
			continue;
		}
		const el = doc.createElement(
			token.type === "link" ? "span" : token.type === "emphasis" ? "em" : token.type === "strike" ? "s" : "strong",
		);
		if (token.type === "link" && allowLink(token.url)) {
			el.className = "cm-md-link";
			el.dataset.href = token.url;
		}
		renderTokens(el, token.children, allowLink);
		parent.append(el);
	}
}

// Track the Markdown represented by this DOM, not a document offset or a global focus target.
// A user edit keeps the native input mounted. Undo, reload and read-only transitions rebuild it.
const rendered = new WeakMap<HTMLElement, string>();
class EditableTableWidget extends WidgetType {
	readonly source: string;
	readonly model: EditableTableModel;
	readonly locked: boolean;
	readonly options: TableOptions;
	constructor(source: string, model: EditableTableModel, locked: boolean, options: TableOptions) {
		super();
		this.source = source;
		this.model = model;
		this.locked = locked;
		this.options = options;
	}
	override eq(other: EditableTableWidget) {
		return this.source === other.source && this.locked === other.locked && this.options === other.options;
	}
	override updateDOM(dom: HTMLElement, _view: EditorView, previous: WidgetType) {
		return (
			previous instanceof EditableTableWidget &&
			previous.options === this.options &&
			rendered.get(dom) === this.source &&
			dom.hasAttribute("data-readonly") === this.locked
		);
	}
	override toDOM(view: EditorView) {
		const doc = view.dom.ownerDocument;
		const wrapper = doc.createElement("div");
		wrapper.className = "cm-md-editable-table-wrap";
		wrapper.dataset.tableEditor = this.options.serialization;
		wrapper.toggleAttribute("data-readonly", this.locked);
		rendered.set(wrapper, this.source);
		const bar = doc.createElement("div");
		bar.className = "cm-md-table-tools";
		bar.setAttribute("role", "group");
		bar.setAttribute("aria-label", this.options.t("tableActions"));
		const scroll = doc.createElement("div");
		scroll.className = "cm-md-table-scroll";
		const table = doc.createElement("table");
		scroll.append(table);
		if (!this.locked) wrapper.append(bar);
		wrapper.append(scroll);
		const eol = this.source.includes("\r\n") ? "\r\n" : "\n";
		let model = this.model;
		let activeRow = 0,
			activeCol = 0;
		const cells: HTMLInputElement[] = [];
		const focusCell = (row: number, col: number) => {
			const cell = cells[row * model.header.length + col];
			if (cell) {
				cell.focus();
				cell.select();
			}
		};
		const commit = (next: EditableTableModel) => {
			if (this.locked || view.state.readOnly || !view.dom.contains(wrapper)) return false;
			const previous = rendered.get(wrapper)!;
			const from = view.posAtDOM(wrapper),
				to = from + previous.length;
			if (to > view.state.doc.length || view.state.sliceDoc(from, to) !== previous) return false;
			const finalCR = previous.endsWith("\r");
			const lines =
				this.options.serialization === "preserve"
					? (finalCR ? previous.slice(0, -1) : previous).split(/\r?\n/)
					: undefined;
			const markdown = serializeMarkdownTable(next, lines).replaceAll("\n", eol) + (finalCR ? "\r" : "");
			if (previous !== markdown) {
				rendered.set(wrapper, markdown);
				view.dispatch({ changes: { from, to, insert: markdown }, userEvent: "input.table" });
				if (view.state.sliceDoc(from, from + markdown.length) !== markdown) {
					rendered.set(wrapper, previous);
					return false;
				}
			}
			model = next;
			return true;
		};
		const mutate = (next: EditableTableModel, row: number, col: number) => {
			if ((next.rows.length + 1) * next.header.length > maxCells || !commit(next)) return;
			drawTable();
			focusCell(Math.min(row, model.rows.length), Math.min(col, model.header.length - 1));
		};
		const commands: Record<Action, () => void> = {
			tableInsertRow: () => mutate(insertTableRow(model, activeRow - 1), activeRow + 1, activeCol),
			tableDeleteRow: () => mutate(deleteTableRow(model, activeRow - 1), Math.max(1, activeRow - 1), activeCol),
			tableInsertColumn: () => mutate(insertTableColumn(model, activeCol), activeRow, activeCol + 1),
			tableDeleteColumn: () => mutate(deleteTableColumn(model, activeCol), activeRow, Math.max(0, activeCol - 1)),
			tableLeft: () => mutate(setTableColumnAlignment(model, activeCol, "left"), activeRow, activeCol),
			tableCenter: () => mutate(setTableColumnAlignment(model, activeCol, "center"), activeRow, activeCol),
			tableRight: () => mutate(setTableColumnAlignment(model, activeCol, "right"), activeRow, activeCol),
		};
		const buttons = actions.map((action, i) => {
			const button = doc.createElement("button");
			button.type = "button";
			button.dataset.action = action;
			button.textContent = [
				`+ ${this.options.t("tableRow")}`,
				`− ${this.options.t("tableRow")}`,
				`+ ${this.options.t("tableColumn")}`,
				`− ${this.options.t("tableColumn")}`,
				"←",
				"↔",
				"→",
			][i]!;
			button.title = this.options.t(action);
			button.setAttribute("aria-label", this.options.t(action));
			button.addEventListener("mousedown", (e) => e.preventDefault());
			button.addEventListener("click", commands[action]);
			bar.append(button);
			return button;
		});
		const markActive = (row: number, col: number) => {
			activeRow = row;
			activeCol = col;
			buttons[0]!.disabled = (model.rows.length + 2) * model.header.length > maxCells;
			buttons[1]!.disabled = !row || model.rows.length <= 1;
			buttons[2]!.disabled = (model.header.length + 1) * (model.rows.length + 1) > maxCells;
			buttons[3]!.disabled = model.header.length <= 1;
			for (const [i, align] of ["left", "center", "right"].entries())
				buttons[i + 4]!.setAttribute("aria-pressed", String(model.alignments[col] === align));
		};
		const { t, allowLink, linkEvent } = this.options;
		const makeCell = (row: number, col: number, text: string) => {
			const cell = doc.createElement(row ? "td" : "th");
			cell.dataset.align = model.alignments[col];
			const display = doc.createElement("span");
			cell.append(display);
			const show = (value: string) => {
				display.replaceChildren();
				if (value.length > 4096) display.textContent = value;
				else renderTokens(display, parseTableCellInlineMarkdown(value), allowLink);
			};
			show(text);
			cell.addEventListener("click", (event) => {
				const href =
					event.target instanceof Element
						? event.target.closest<HTMLElement>("[data-href]")?.dataset.href
						: undefined;
				if (href && (this.locked || event.ctrlKey || event.metaKey)) {
					cell.dispatchEvent(
						new CustomEvent(linkEvent, {
							detail: { rawUrl: href, modKey: event.ctrlKey || event.metaKey },
							bubbles: true,
							composed: true,
						}),
					);
					return;
				}
				if (event.target !== input) focusCell(row, col);
			});
			const input = doc.createElement("input");
			if (this.locked) return cell;
			input.type = "text";
			input.value = text;
			input.spellcheck = false;
			input.autocomplete = "off";
			input.dataset.row = String(row);
			input.dataset.col = String(col);
			input.setAttribute(
				"aria-label",
				`${row ? `${t("tableRow")} ${row}` : t("tableHeader")}, ${t("tableColumn")} ${col + 1}`,
			);
			cells.push(input);
			cell.append(input);
			input.addEventListener("focus", () => markActive(row, col));
			const change = () => {
				const current = row ? model.rows[row - 1]! : model.header;
				if (input.value === current[col]) return;
				const values = current.slice();
				values[col] = input.value;
				const next = row
					? { ...model, rows: model.rows.map((r, i) => (i === row - 1 ? values : r)) }
					: { ...model, header: values };
				if (!commit(next)) {
					input.value = current[col]!;
					return;
				}
				show(input.value);
			};
			input.addEventListener("input", (event) => {
				if (!(event as InputEvent).isComposing) change();
			});
			input.addEventListener("compositionend", change);
			input.addEventListener("paste", (event) => {
				event.preventDefault();
				const pasted = event.clipboardData?.getData("text/plain");
				if (!pasted) return;
				input.setRangeText(
					pasted.replace(/[\r\n\t]+/g, " "),
					input.selectionStart ?? 0,
					input.selectionEnd ?? 0,
					"end",
				);
				change();
			});
			cell.addEventListener("contextmenu", (event) => {
				event.preventDefault();
				markActive(row, col);
				buttons.find((b) => !b.disabled)?.focus();
			});
			input.addEventListener("keydown", (event) => {
				if (event.isComposing) return;
				if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
					event.preventDefault();
					if (!view.state.readOnly) (event.shiftKey ? redo : undo)(view);
					return;
				}
				if (event.key !== "Tab" && event.key !== "Enter") return;
				const index = row * model.header.length + col;
				if (index === 0 && event.shiftKey) return;
				event.preventDefault();
				const next = cells[index + (event.shiftKey ? -1 : 1)];
				if (next) {
					next.focus();
					next.select();
				} else mutate(insertTableRow(model, model.rows.length - 1), model.rows.length + 1, 0);
			});
			return cell;
		};
		function drawTable() {
			table.replaceChildren();
			cells.length = 0;
			const header = table.createTHead().insertRow();
			model.header.forEach((value, col) => {
				header.append(makeCell(0, col, value));
			});
			const body = table.createTBody();
			model.rows.forEach((values, row) => {
				const tr = body.insertRow();
				values.forEach((value, col) => {
					tr.append(makeCell(row + 1, col, value));
				});
			});
			markActive(0, 0);
		}
		drawTable();
		wrapper.addEventListener("keydown", (event) => {
			if (event.key !== "Escape" || keepDraft(event)) return;
			event.preventDefault();
			event.stopPropagation();
			if (bar.contains(event.target as Node)) {
				focusCell(activeRow, activeCol);
				return;
			}
			const to = view.posAtDOM(wrapper) + rendered.get(wrapper)!.length;
			view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, to + 1) }, scrollIntoView: true });
			view.focus();
		});
		return wrapper;
	}
	override ignoreEvent() {
		return true;
	}
}

function buildTables(state: EditorState, options: TableOptions) {
	const ranges: Range<Decoration>[] = [];
	syntaxTree(state).iterate({
		enter(node) {
			if (node.name === "Document") return;
			// Do not descend into lists, quotes, code, properties or other nested blocks.
			if (node.name !== "Table" && node.name !== "Paragraph") return false;
			const first = state.doc.lineAt(node.from);
			const from = first.from;
			if (!/^ {0,3}$/.test(first.text.slice(0, node.from - from))) return false;
			// The lossless editor keeps CR bytes. Lezer recognises some CRLF tables as paragraphs;
			// only accept a paragraph if its LF projection parses as one complete table.
			if (node.name === "Paragraph" && !first.text.endsWith("\r")) return false;
			const source = state.sliceDoc(from, node.to);
			if (node.name === "Paragraph") {
				if (!source.includes("|") || !source.includes("\r\n")) return false;
				const lf = source.replace(/\r(?=\n|$)/g, "");
				const table = markdownLanguage.parser.parse(lf).topNode.firstChild;
				if (table?.name !== "Table" || !/^ {0,3}$/.test(lf.slice(0, table.from)) || table.to !== lf.length)
					return false;
			}
			const model = parseMarkdownTableLines(source.split(/\r?\n/), maxCells);
			if (model)
				ranges.push(
					Decoration.replace({
						widget: new EditableTableWidget(source, model, state.readOnly, options),
						block: true,
					}).range(from, node.to),
				);
			return false;
		},
	});
	return Decoration.set(ranges, true);
}

export function editableTables(options: TableOptions): Extension {
	const field = StateField.define<DecorationSet>({
		create: (state) => buildTables(state, options),
		update(value, tr) {
			if (
				!tr.docChanged &&
				tr.startState.readOnly === tr.state.readOnly &&
				syntaxTree(tr.startState) === syntaxTree(tr.state)
			)
				return value;
			return buildTables(tr.state, options);
		},
		provide: (field) => EditorView.decorations.from(field),
	});
	return [
		field,
		EditorView.atomicRanges.of((view) => view.state.field(field)),
		Prec.high(
			keymap.of([
				{
					key: "Backspace",
					run: (view) => {
						const sel = view.state.selection.main;
						if (!sel.empty || !sel.head || view.state.readOnly) return false;
						let selected = false;
						view.state.field(field).between(Math.max(0, sel.head - 2), sel.head, (from, to) => {
							if (sel.head === to || sel.head === to + 1) {
								view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
								selected = true;
							}
						});
						return selected;
					},
				},
			]),
		),
		tableTheme,
	];
}

/** Focus only the widget at the inserted block, never another matching table. */
export function focusTableAt(view: EditorView, from: number): boolean {
	for (const widget of view.contentDOM.querySelectorAll<HTMLElement>("[data-table-editor]")) {
		if (view.posAtDOM(widget) !== from) continue;
		const first = widget.querySelector<HTMLInputElement>('input[data-row="0"][data-col="0"]');
		if (!first) return false;
		first.focus();
		first.select();
		return true;
	}
	return false;
}

const tableTheme = EditorView.theme({
	".cm-md-editable-table-wrap": {
		marginBlock: "0.5em",
		maxWidth: "100%",
		color: "var(--semantic-color-text-primary)",
		fontSize: "1em",
	},
	".cm-md-table-scroll": { overflowX: "auto", maxWidth: "100%" },
	".cm-md-editable-table-wrap table": { borderCollapse: "collapse", width: "100%", tableLayout: "auto" },
	".cm-md-editable-table-wrap :is(th,td)": {
		border: "1px solid var(--semantic-color-border-secondary)",
		padding: "4px 8px",
		position: "relative",
		minWidth: "6em",
		textAlign: "left",
		whiteSpace: "normal",
		overflowWrap: "anywhere",
		lineHeight: "1.5",
	},
	".cm-md-editable-table-wrap th": {
		background: "var(--semantic-color-background-fill-secondary)",
		fontWeight: "600",
	},
	".cm-md-editable-table-wrap [data-align=center]": { textAlign: "center" },
	".cm-md-editable-table-wrap [data-align=right]": { textAlign: "right" },
	".cm-md-editable-table-wrap :is(td,th)>span": { display: "block", minHeight: "1.5em" },
	".cm-md-editable-table-wrap :is(td,th):focus-within>span": { visibility: "hidden" },
	".cm-md-editable-table-wrap input": {
		position: "absolute",
		inset: "0",
		width: "100%",
		height: "100%",
		boxSizing: "border-box",
		font: "inherit",
		color: "inherit",
		textAlign: "inherit",
		background: "var(--semantic-color-background-surface)",
		border: "none",
		opacity: "0",
		pointerEvents: "none",
		padding: "4px 8px",
	},
	".cm-md-editable-table-wrap input:focus": {
		pointerEvents: "auto",
		opacity: "1",
		outline: "2px solid var(--semantic-color-text-link)",
		outlineOffset: "-2px",
	},
	".cm-md-table-tools": {
		display: "flex",
		gap: "var(--semantic-dimension-space-gap-x-small)",
		flexWrap: "wrap",
		paddingBlock: "var(--semantic-dimension-space-padding-xx-small)",
	},
	".cm-md-table-tools button": {
		font: "var(--semantic-typography-ui-secondary)",
		background: "var(--semantic-color-background-fill-ghost)",
		color: "var(--semantic-color-text-information)",
		border: "none",
		borderRadius: "var(--semantic-dimension-radius-small)",
		paddingBlock: "0",
		paddingInline: "var(--semantic-dimension-space-control-padding-inline-x-small)",
		minInlineSize: "var(--semantic-dimension-size-small)",
		minBlockSize: "var(--semantic-dimension-size-small)",
		cursor: "pointer",
	},
	".cm-md-table-tools button:disabled": { opacity: "var(--semantic-number-opacity-disabled)", cursor: "not-allowed" },
	".cm-md-table-tools button:enabled:hover": { background: "var(--semantic-color-background-fill-ghost-hover)" },
	".cm-md-table-tools button:enabled:active": { background: "var(--semantic-color-background-fill-ghost-active)" },
	".cm-md-table-tools button[aria-pressed=true]": {
		boxShadow: "inset 0 0 0 var(--semantic-dimension-border-width-default) var(--semantic-color-border-information)",
	},
	".cm-md-table-tools button:focus-visible": {
		outline: "var(--semantic-dimension-border-width-focus-halo) solid var(--semantic-color-focus-halo)",
	},
});
