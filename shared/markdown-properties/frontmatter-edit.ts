// Property edits to supported YAML. Each operation changes only its own source range.
import {
	calendarDate,
	datetimeParts,
	describeYamlProperty,
	editableDecimal,
	type FrontmatterEntry,
	type FrontmatterFieldKind,
} from "./frontmatter.ts";
import {
	frontmatterFence,
	hasImplicitYamlType,
	isValidFrontmatterKey,
	isYamlBoolean,
	parseYamlProperties,
	type SourceLine,
	splitFrontmatterLines,
	type YamlProperty,
} from "./frontmatter-yaml.ts";

export { isValidFrontmatterKey } from "./frontmatter-yaml.ts";

export type FrontmatterListStyle = YamlProperty["style"];
export interface EditableFrontmatterEntry extends FrontmatterEntry {
	readonly style: FrontmatterListStyle;
	readonly startLine: number;
	readonly endLine: number;
	readonly valueEditable: boolean;
}

type FrontmatterComplexReason = "complex" | "toml" | "unclosed";
export interface EditableFrontmatter {
	readonly format: "yaml" | "toml" | "none";
	readonly complex: boolean;
	readonly reason?: FrontmatterComplexReason;
	readonly entries: readonly EditableFrontmatterEntry[];
}

export type FrontmatterEdit =
	| { readonly type: "set"; readonly key: string; readonly value: string }
	| { readonly type: "set-item"; readonly key: string; readonly index: number; readonly value: string }
	| {
			readonly type: "add";
			readonly key: string;
			readonly value: string | readonly string[];
			readonly kind: FrontmatterFieldKind;
	  }
	| { readonly type: "append-items"; readonly key: string; readonly items: readonly string[] }
	| { readonly type: "remove-item"; readonly key: string; readonly index: number }
	| { readonly type: "remove"; readonly key: string }
	| { readonly type: "rename"; readonly key: string; readonly newKey: string }
	| { readonly type: "move"; readonly key: string; readonly direction: -1 | 1 }
	| { readonly type: "convert"; readonly key: string; readonly kind: FrontmatterFieldKind };

export type FrontmatterEditFailure =
	| FrontmatterComplexReason
	| "duplicate-key"
	| "invalid-key"
	| "invalid-value"
	| "number-type"
	| "not-found";
export type FrontmatterEditResult =
	| { readonly ok: true; readonly markdown: string }
	| { readonly ok: false; readonly reason: FrontmatterEditFailure };

function analyze(markdown: string) {
	const lines = splitFrontmatterLines(markdown);
	const fence = frontmatterFence(lines);
	const properties =
		fence?.format === "yaml" && fence.simple && fence.closeLine >= 0
			? parseYamlProperties(lines, fence.closeLine)
			: null;
	const reason: FrontmatterComplexReason | undefined =
		!fence || properties
			? undefined
			: fence.format === "toml"
				? "toml"
				: !fence.simple
					? "complex"
					: fence.closeLine < 0
						? "unclosed"
						: "complex";
	return { lines, fence, properties, reason };
}

export function parseEditableFrontmatter(
	markdown: string,
	registryKinds?: Readonly<Record<string, FrontmatterFieldKind>>,
): EditableFrontmatter {
	const { fence, properties, reason } = analyze(markdown);
	return {
		format: fence?.format ?? "none",
		complex: reason !== undefined,
		...(reason ? { reason } : {}),
		entries:
			properties?.map((property) => {
				const described = describeYamlProperty(property);
				// Vault-wide registry (#350) wins over per-file inference, unless
				// the value shape makes it impossible (list under a scalar type).
				const registryKind = registryKinds?.[described.key];
				const kind =
					registryKind && !(Array.isArray(described.value) && registryKind !== "list" && registryKind !== "tags")
						? registryKind
						: described.kind;
				return {
					...described,
					kind,
					style: property.style,
					startLine: property.startLine,
					endLine: property.endLine,
				};
			}) ?? [],
	};
}

// Encode YAML-specific line separators and control code points as well as JSON escapes.
function doubleQuoted(value: string): string {
	return JSON.stringify(value).replace(
		/[\u007F-\u009F\u2028\u2029\uFEFF\uFFFE\uFFFF]/g,
		(ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

function textToken(value: string, flow = false, quote?: '"' | "'"): string | null {
	if (/[\r\n]/.test(value)) return null;
	if (quote === '"') return doubleQuoted(value);
	// biome-ignore lint/suspicious/noControlCharactersInRegex: single-quoted YAML cannot represent these on one line.
	const control = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\uFEFF\uFFFE\uFFFF]/.test(value);
	if (quote === "'") return control ? null : `'${value.replaceAll("'", "''")}'`;
	return !value ||
		value !== value.trim() ||
		control ||
		/^[!&*[\]{},#|>@`%"']/.test(value) ||
		/^[-?:](\s|$)/.test(value) ||
		/:(\s|$)|[ \t]#/.test(value) ||
		(flow && /[[\]{},]/.test(value)) ||
		hasImplicitYamlType(value)
		? doubleQuoted(value)
		: value;
}

function itemTokens(items: readonly string[], flow = false): string[] | null {
	const tokens: string[] = [];
	for (const item of items) {
		const token = textToken(item, flow);
		if (token === null) return null;
		tokens.push(token);
	}
	return tokens;
}

const INTEGER = /^[-+]?\d+$/;

function valueToken(value: string, kind: FrontmatterFieldKind, quote?: '"' | "'"): string | null {
	switch (kind) {
		case "number":
			return editableDecimal(value) ? value : null;
		case "checkbox":
			return isYamlBoolean(value) ? value.toLowerCase() : null;
		case "date":
			return calendarDate(value) ? (quote ? textToken(value, false, quote) : value) : null;
		case "datetime":
			return datetimeParts(value) ? (quote ? textToken(value, false, quote) : value) : null;
		case "link":
			return /^https?:\/\/\S+$/i.test(value) ? textToken(value, false, quote) : null;
		default:
			return textToken(value, false, quote);
	}
}

function replace(line: SourceLine, from: number, to: number, text: string): SourceLine {
	return { ...line, text: line.text.slice(0, from) + text + line.text.slice(to) };
}

/** Replace a scalar without changing key spelling, separators or its comment. */
function replaceScalar(line: SourceLine, from: number, to: number, value: string): SourceLine {
	const left = line.text[from - 1] === ":" && value ? " " : "";
	const right = line.text[to] === "#" && value ? " " : "";
	return replace(line, from, to, left + value + right);
}

export function applyFrontmatterEdit(markdown: string, edit: FrontmatterEdit): FrontmatterEditResult {
	const { lines, fence, properties, reason } = analyze(markdown);
	const ending = lines.find((line) => line.ending)?.ending ?? "\n";
	const invalid = { ok: false, reason: "invalid-value" } as const;
	const ok = (text: string): FrontmatterEditResult => ({ ok: true, markdown: text });
	if (reason) return { ok: false, reason };

	if (edit.type === "add") {
		if (!isValidFrontmatterKey(edit.key)) return { ok: false, reason: "invalid-key" };
		if (properties?.some(({ key }) => key === edit.key)) return { ok: false, reason: "duplicate-key" };
		const isList = edit.kind === "tags" || edit.kind === "list";
		if (isList === (typeof edit.value === "string")) return invalid;
		const values = typeof edit.value === "string" ? null : itemTokens(edit.value);
		if (isList && !values) return invalid;
		const token = typeof edit.value === "string" ? valueToken(edit.value, edit.kind) : null;
		if (!values && token === null) return invalid;
		const texts = values?.length
			? [`${edit.key}:`, ...values.map((item) => `  - ${item}`)]
			: [`${edit.key}: ${values ? "[]" : token}`];
		if (!fence) {
			const next = ["---", ...texts, "---", ...(markdown ? [""] : [])].join(ending) + ending + markdown;
			return analyze(next).properties ? ok(next) : invalid;
		}
		lines.splice(fence.closeLine, 0, ...texts.map((text) => ({ text, ending })));
	} else {
		const entry = properties?.find(({ key }) => key === edit.key);
		if (!entry) return { ok: false, reason: "not-found" };
		const { startLine } = entry;
		const line = lines[startLine]!;
		switch (edit.type) {
			case "rename":
				if (edit.newKey === edit.key) return ok(markdown);
				if (!isValidFrontmatterKey(edit.newKey)) return { ok: false, reason: "invalid-key" };
				if (properties!.some(({ key }) => key === edit.newKey)) return { ok: false, reason: "duplicate-key" };
				lines[startLine] = replace(line, 0, edit.key.length, edit.newKey);
				break;
			case "remove":
				// Standalone comments and blank lines are not part of an item token.
				if (entry.style === "block-list") {
					for (const item of [...entry.items].reverse()) lines.splice(item.line, 1);
				}
				lines.splice(startLine, 1);
				break;
			case "set": {
				const { kind, valueEditable } = describeYamlProperty(entry);
				if (entry.style !== "scalar" || !valueEditable) return invalid;
				const { start, end, quote, value } = entry.token;
				if (edit.value === value) return ok(markdown);
				let token = valueToken(edit.value, kind, quote);
				if (token !== null && kind === "number") {
					const wasInteger = INTEGER.test(value);
					const isInteger = INTEGER.test(token);
					if (wasInteger && !isInteger) return { ok: false, reason: "number-type" };
					if (!wasInteger && isInteger) token += ".0";
				}
				if (token === null) return invalid;
				lines[startLine] = replaceScalar(line, start, end, token);
				break;
			}

			case "move": {
				const spanHasStandalone = (e: YamlProperty) =>
					e.style === "block-list" &&
					lines
						.slice(e.startLine + 1, e.endLine)
						.some((l, i) => !e.items.some((item) => item.line === e.startLine + 1 + i) && l.text.trim() !== "");
				if (spanHasStandalone(entry)) return invalid;
				const index = properties!.findIndex(({ key }) => key === edit.key);
				const other = properties![index + edit.direction];
				if (!other) return ok(markdown);
				const blockOf = (entry: YamlProperty) => lines.slice(entry.startLine, entry.endLine);
				const first = edit.direction === -1 ? other : entry;
				const second = edit.direction === -1 ? entry : other;
				// Only swap adjacent blocks with nothing but the two properties between
				// their spans; comments/blank lines between them stay where they are
				// only when the blocks are directly adjacent.
				if (first.endLine !== second.startLine) return invalid;
				const swapped = [...blockOf(second), ...blockOf(first)];
				lines.splice(first.startLine, second.endLine - first.startLine, ...swapped);
				break;
			}
			case "convert": {
				if (
					entry.style === "block-list" &&
					lines
						.slice(entry.startLine + 1, entry.endLine)
						.some(
							(l, i) =>
								!entry.items.some((item) => item.line === entry.startLine + 1 + i) && l.text.trim() !== "",
						)
				)
					return invalid;
				// Obsidian property type switch: rewrite only this property's lines,
				// preserving its key and any trailing comment on the header line.
				const described = describeYamlProperty(entry);
				const commentMatch = /\s+(#.*)$/.exec(line.text);
				const comment = commentMatch ? ` ${commentMatch[1]}` : "";
				const scalarValue = typeof described.value === "string" ? described.value : undefined;
				const listValue = Array.isArray(described.value) ? described.value : undefined;
				let texts: string[] | null = null;
				if (edit.kind === "tags" || edit.kind === "list") {
					const items =
						listValue ??
						(scalarValue
							? scalarValue
									.split(",")
									.map((v) => v.trim())
									.filter(Boolean)
							: []);
					const tokens = itemTokens(items);
					if (tokens)
						texts = tokens.length
							? [`${edit.key}:${comment}`, ...tokens.map((item) => `  - ${item}`)]
							: [`${edit.key}: []${comment}`];
				} else {
					const raw = scalarValue ?? (listValue ? listValue.join(", ") : "");
					let value = raw;
					if (edit.kind === "checkbox") value = /^(?:true|yes|on|1)$/i.test(raw.trim()) ? "true" : "false";
					if (edit.kind === "number" && !editableDecimal(raw.trim())) value = "0";
					if (edit.kind === "date" && !calendarDate(raw.trim())) value = new Date().toISOString().slice(0, 10);
					if (edit.kind === "datetime" && !datetimeParts(raw.trim()))
						value = `${new Date().toISOString().slice(0, 10)}T00:00`;
					const token = valueToken(value, edit.kind);
					if (token !== null) texts = [`${edit.key}: ${token}${comment}`];
				}
				if (!texts) return invalid;
				lines.splice(entry.startLine, entry.endLine - entry.startLine, ...texts.map((text) => ({ text, ending })));
				break;
			}
			case "append-items": {
				if (entry.style === "scalar") return invalid;
				if (!edit.items.length) return ok(markdown);
				const tokens = itemTokens(edit.items, entry.style === "inline-list");
				if (!tokens) return invalid;
				if (entry.style === "block-list") {
					const itemEnding = lines[entry.endLine - 1]!.ending || ending;
					lines.splice(
						entry.endLine,
						0,
						...tokens.map((item) => ({
							text: `${entry.indent}- ${item}`,
							ending: itemEnding,
						})),
					);
				} else {
					const last = entry.items.at(-1);
					const trailingComma = entry.commas.length === entry.items.length ? entry.commas.at(-1) : undefined;
					const at = trailingComma ?? last?.end ?? entry.open + 1;
					const text = tokens.join(", ");
					lines[startLine] = replace(line, at, at, last ? `, ${text}` : text);
				}
				break;
			}
			case "set-item":
			case "remove-item": {
				if (entry.style === "scalar") return invalid;
				const item = entry.items[edit.index];
				if (!item || !Number.isInteger(edit.index) || edit.index < 0) return invalid;
				if (edit.type === "set-item") {
					if (item.value === edit.value) return ok(markdown);
					const token = textToken(edit.value, entry.style === "inline-list", item.quote);
					if (token === null) return invalid;
					const index = entry.style === "block-list" ? entry.items[edit.index]!.line : startLine;
					const source = lines[index]!;
					// A bare block bullet has no separator before the new item.
					const space = entry.style === "block-list" && source.text[item.start - 1] === "-";
					lines[index] = replaceScalar(source, item.start, item.end, space ? ` ${token}` : token);
				} else if (entry.style === "block-list") {
					lines.splice(entry.items[edit.index]!.line, 1);
					if (entry.items.length === 1)
						lines[startLine] = replaceScalar(line, entry.header.start, entry.header.end, "[]");
				} else {
					const nextComma = entry.commas[edit.index];
					const prevComma = entry.commas[edit.index - 1];
					lines[startLine] =
						nextComma !== undefined
							? replace(line, item.start, nextComma + 1, "")
							: replace(line, prevComma ?? item.start, item.end, "");
				}
				break;
			}
		}
	}
	const next = lines.map(({ text, ending }) => text + ending).join("");
	return analyze(next).properties ? ok(next) : invalid;
}

export function frontmatterDateInputValue(value: string): string {
	return calendarDate(value) ? value : "";
}

export function frontmatterDatetimeInputValue(value: string): string {
	const m = datetimeParts(value);
	return m ? `${value.slice(0, 10)}T${m[5]}:${m[6]}` : "";
}

/** Keep the author's date separator, exact seconds/fraction, and written UTC offset. */
export function mergeFrontmatterDatetimeInput(original: string, input: string): string {
	const m = datetimeParts(original);
	const next = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(input);
	return m && next ? `${next[1]}${m[4]}${next[2]}${m[7] ?? ""}${m[8] ?? ""}` : input;
}
