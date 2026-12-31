// Adapted from rcarmo/piclaw@95f16013cdc39c86ba20a7af0ed96a3c189eaa7c
// runtime/extensions/viewers/editor/markdown/table-editor.ts. MIT, copyright (c) 2026 Rui Carmo. See LICENSE.
import { markdownLanguage } from "@codemirror/lang-markdown";

export type TableAlign = "left" | "center" | "right";

export interface EditableTableModel {
	header: string[];
	alignments: TableAlign[];
	rows: string[][];
}

function stripOuterPipes(line: string): string {
	let value = line.trim();
	if (value.startsWith("|")) value = value.slice(1);
	if (value.endsWith("|") && (value.slice(0, -1).match(/\\+$/)?.[0].length ?? 0) % 2 === 0) value = value.slice(0, -1);
	return value;
}

export function splitMarkdownTableRow(line: string): string[] {
	const value = stripOuterPipes(line);
	const cells: string[] = [];
	let buffer = "";
	for (let index = 0; index < value.length; index++) {
		const char = value[index]!;
		if (char === "\\") {
			let end = index + 1;
			while (value[end] === "\\") end++;
			const count = end - index;
			// An odd run quotes the pipe. Preserve backslashes before other Markdown syntax.
			if (value[end] === "|" && count % 2 === 1) {
				buffer += `${"\\".repeat((count - 1) / 2)}|`;
				index = end;
			} else {
				buffer += value.slice(index, end);
				index = end - 1;
			}
			continue;
		}
		if (char === "|") {
			cells.push(buffer.trim());
			buffer = "";
			continue;
		}
		buffer += char;
	}
	cells.push(buffer.trim());
	return cells;
}

export function parseTableAlignments(line: string): TableAlign[] {
	return splitMarkdownTableRow(line).map((cell) => {
		const value = cell.trim();
		const starts = value.startsWith(":");
		const ends = value.endsWith(":");
		if (starts && ends) return "center";
		if (ends) return "right";
		return "left";
	});
}

function delimiterForAlignment(align: TableAlign | undefined): string {
	if (align === "center") return ":---:";
	if (align === "right") return "---:";
	return "---";
}

export function escapeMarkdownTableCell(value: string): string {
	return value
		.replace(/\r?\n/g, " ")
		.replace(/(\\*)\|/g, (_, slashes: string) => `${slashes}${slashes}\\|`)
		.trim();
}

function normalizeRow(row: readonly string[], width: number): string[] {
	const normalized = row.slice(0, width).map((cell) => cell ?? "");
	while (normalized.length < width) normalized.push("");
	return normalized;
}

export function normalizeTableModel(model: EditableTableModel): EditableTableModel {
	const width = model.rows.reduce((max, row) => Math.max(max, row.length), Math.max(1, model.header.length));
	const header = normalizeRow(model.header, width).map((cell, index) =>
		index < model.header.length ? cell : `Column ${index + 1}`,
	);
	const alignments = normalizeRow(model.alignments, width).map((align) => {
		if (align === "center" || align === "right") return align;
		return "left";
	}) as TableAlign[];
	const rows = model.rows.map((row) => normalizeRow(row, width));
	return { header, alignments, rows };
}

export function parseMarkdownTableLines(
	lines: readonly string[],
	maxCells = Number.POSITIVE_INFINITY,
): EditableTableModel | null {
	if (lines.length < 2) return null;
	const header = splitMarkdownTableRow(lines[0]!);
	const alignments = parseTableAlignments(lines[1]!);
	if (header.length === 0 || alignments.length === 0) return null;
	const rows = lines
		.slice(2)
		.filter((line) => line.trim())
		.map(splitMarkdownTableRow);
	if ((rows.length + 1) * rows.reduce((width, row) => Math.max(width, row.length), header.length) > maxCells)
		return null;
	return normalizeTableModel({ header, alignments, rows });
}

interface RowSegments {
	readonly prefix: string;
	readonly segments: string[];
	readonly leadingPipe: boolean;
	readonly trailingPipe: boolean;
	readonly suffix: string;
}

/** Split a table line into raw cell segments, keeping padding and indent. */
function splitRowSegments(line: string): RowSegments {
	const prefix = /^[ \t]*/.exec(line)?.[0] ?? "";
	let rest = line.slice(prefix.length);
	const leadingPipe = rest.startsWith("|");
	if (leadingPipe) rest = rest.slice(1);
	const trimmed = rest.trimEnd();
	const trailingPipe = trimmed.endsWith("|") && (trimmed.slice(0, -1).match(/\\+$/)?.[0].length ?? 0) % 2 === 0;
	const suffix = trailingPipe ? rest.slice(trimmed.length) : "";
	if (trailingPipe) rest = trimmed.slice(0, -1);
	const segments: string[] = [];
	let start = 0;
	let slashes = 0;
	for (let i = 0; i < rest.length; i++) {
		const char = rest[i];
		if (char === "|" && slashes % 2 === 0) {
			segments.push(rest.slice(start, i));
			start = i + 1;
		}
		slashes = char === "\\" ? slashes + 1 : 0;
	}
	segments.push(rest.slice(start));
	return { prefix, segments, leadingPipe, trailingPipe, suffix };
}

function sameRow(cells: readonly string[], original: readonly string[]) {
	return cells.length >= original.length && cells.every((cell, i) => cell === (original[i] ?? ""));
}

function formatCellSegment(
	cell: string,
	originalSegment: string | undefined,
	alignment: TableAlign | undefined,
): string {
	const escaped = escapeMarkdownTableCell(cell);
	if (originalSegment === undefined) return ` ${escaped} `;
	// Keep the original column width and alignment when the content fits.
	const width = originalSegment.length;
	const inner = ` ${escaped} `;
	if (inner.length >= width) return inner;
	const slack = width - escaped.length - 2;
	if (alignment === "right") return ` ${" ".repeat(slack)}${escaped} `;
	if (alignment === "center") {
		const left = Math.floor(slack / 2);
		return ` ${" ".repeat(left)}${escaped}${" ".repeat(slack - left)} `;
	}
	return ` ${escaped}${" ".repeat(slack + 1)}`;
}

function parsesAsTable(source: string): boolean {
	const block = markdownLanguage.parser.parse(source).topNode.firstChild;
	return block?.name === "Table" && block.to === source.length;
}

function withOuterPipes(line: string): string {
	const { prefix, leadingPipe, trailingPipe } = splitRowSegments(line);
	const before = leadingPipe ? "" : "| ";
	const after = trailingPipe ? "" : /[ \t]$/.test(line) ? "|" : " |";
	return `${prefix}${before}${line.slice(prefix.length)}${after}`;
}

function serializeRowPreserving(
	cells: readonly string[],
	originalLine: string | undefined,
	originalCells: readonly string[] | undefined,
	widths: readonly (string | undefined)[],
	alignments?: readonly TableAlign[],
	body = false,
): string {
	if (originalLine !== undefined && originalCells !== undefined && sameRow(cells, originalCells)) {
		return originalLine;
	}
	const original = originalLine !== undefined ? splitRowSegments(originalLine) : undefined;
	// Do not materialise implied trailing blanks in ragged body rows.
	const visible =
		body && original
			? cells.slice(0, Math.max(original.segments.length, cells.findLastIndex((cell) => cell !== "") + 1))
			: cells;
	const segments = visible.map((cell, i) => {
		if (original && originalCells && cell === originalCells[i] && original.segments[i] !== undefined) {
			return original.segments[i]!;
		}
		const segment = formatCellSegment(cell, original?.segments[i] ?? widths[i], alignments?.[i]);
		if (!original) return segment;
		// Padding outside a bare cell is line indentation or trailing whitespace.
		// Keep the original edge spacing; new padding could turn the row into code.
		const first = i === 0 && !original.leadingPipe;
		const last = i === visible.length - 1 && !original.trailingPipe;
		if (first && last) return segment.trim() + (original.segments[i]?.match(/[ \t]+$/)?.[0] ?? "");
		if (first) return segment.trimStart();
		if (last) return segment.trimEnd() + (original.segments[i]?.match(/[ \t]+$/)?.[0] ?? "");
		return segment;
	});
	const prefix = original?.prefix ?? "";
	// An empty edge can look like an outer pipe, or the whole row like a blank line.
	// Use an explicit boundary only where omission would change the parsed cells.
	const leading = !original || original.leadingPipe || !segments[0]?.trim();
	const trailing = !original || original.trailingPipe || (!body && !segments.at(-1)?.trim());
	const line = `${prefix}${leading ? "|" : ""}${segments.join("|")}${trailing ? "|" : ""}${original?.suffix ?? ""}`;
	// Use Lezer's table context to catch block starters in changed bare body rows.
	// GFM accepts ragged body rows, so one column in the probe is enough.
	return body && !leading && !parsesAsTable(`| H |\n| --- |\n${line}`) ? withOuterPipes(line) : line;
}

/**
 * Serialise a table. When `originalLines` (the table's current source lines)
 * are given, untouched rows and cells keep their exact original formatting —
 * padding, alignment dashes, indent and missing outer pipes included — so a
 * one-cell edit produces a one-line diff (#352).
 */
export function serializeMarkdownTable(model: EditableTableModel, originalLines?: readonly string[]): string {
	const normalized = normalizeTableModel(model);
	if (!originalLines || originalLines.length < 2) {
		const header = `| ${normalized.header.map(escapeMarkdownTableCell).join(" | ")} |`;
		const delimiter = `| ${normalized.alignments.map(delimiterForAlignment).join(" | ")} |`;
		const rows = normalized.rows.map((row) => `| ${row.map(escapeMarkdownTableCell).join(" | ")} |`);
		return [header, delimiter, ...rows].join("\n");
	}
	const originalHeader = splitMarkdownTableRow(originalLines[0]!);
	const originalAlignments = parseTableAlignments(originalLines[1]!);
	const originalRows = originalLines.slice(2).filter((line) => line.trim());
	const originalRowCells = originalRows.map(splitMarkdownTableRow);
	const widths = splitRowSegments(originalLines[0]!).segments;

	let header = serializeRowPreserving(
		normalized.header,
		originalLines[0],
		originalHeader,
		widths,
		normalized.alignments,
	);
	let delimiter =
		normalized.alignments.length === originalAlignments.length &&
		normalized.alignments.every((align, i) => align === originalAlignments[i])
			? originalLines[1]!
			: serializeRowPreserving(
					normalized.alignments.map(delimiterForAlignment),
					originalLines[1],
					originalAlignments.map(delimiterForAlignment),
					widths,
				);

	if ((header !== originalLines[0] || delimiter !== originalLines[1]) && !parsesAsTable(`${header}\n${delimiter}`)) {
		header = withOuterPipes(header);
		// With one column remaining, bare dashes can form a Setext underline.
		if (!parsesAsTable(`${header}\n${delimiter}`)) delimiter = withOuterPipes(delimiter);
	}

	// Match body rows to originals: by position when the count is unchanged
	// (cell edits), otherwise by exact content (row insert/delete) so
	// untouched rows stay byte-identical wherever they end up.
	const used = new Set<number>();
	const rows = normalized.rows.map((row, index) => {
		let match = -1;
		if (normalized.rows.length === originalRows.length) {
			match = index;
		} else {
			match = originalRowCells.findIndex((cells, i) => !used.has(i) && sameRow(row, cells));
		}
		if (match >= 0) used.add(match);
		return serializeRowPreserving(
			row,
			match >= 0 ? originalRows[match] : undefined,
			match >= 0 ? originalRowCells[match] : undefined,
			widths,
			normalized.alignments,
			true,
		);
	});
	return [header, delimiter, ...rows].join("\n");
}

export function insertTableRow(model: EditableTableModel, afterBodyRow: number): EditableTableModel {
	const normalized = normalizeTableModel(model);
	const width = normalized.header.length;
	const rows = normalized.rows.map((row) => row.slice());
	const insertAt = Math.max(0, Math.min(rows.length, afterBodyRow + 1));
	rows.splice(insertAt, 0, new Array(width).fill(""));
	return { ...normalized, rows };
}

export function deleteTableRow(model: EditableTableModel, bodyRow: number): EditableTableModel {
	const normalized = normalizeTableModel(model);
	if (normalized.rows.length <= 1) return normalized;
	const rows = normalized.rows.filter((_, index) => index !== bodyRow);
	return { ...normalized, rows };
}

export function insertTableColumn(model: EditableTableModel, afterColumn: number): EditableTableModel {
	const normalized = normalizeTableModel(model);
	const insertAt = Math.max(0, Math.min(normalized.header.length, afterColumn + 1));
	const header = normalized.header.slice();
	header.splice(insertAt, 0, `Column ${insertAt + 1}`);
	const alignments = normalized.alignments.slice();
	alignments.splice(insertAt, 0, "left");
	const rows = normalized.rows.map((row) => {
		const next = row.slice();
		next.splice(insertAt, 0, "");
		return next;
	});
	return normalizeTableModel({ header, alignments, rows });
}

export function deleteTableColumn(model: EditableTableModel, column: number): EditableTableModel {
	const normalized = normalizeTableModel(model);
	if (normalized.header.length <= 1) return normalized;
	const removeAt = Math.max(0, Math.min(normalized.header.length - 1, column));
	const header = normalized.header.filter((_, index) => index !== removeAt);
	const alignments = normalized.alignments.filter((_, index) => index !== removeAt);
	const rows = normalized.rows.map((row) => row.filter((_, index) => index !== removeAt));
	return normalizeTableModel({ header, alignments, rows });
}

export function setTableColumnAlignment(
	model: EditableTableModel,
	column: number,
	alignment: TableAlign,
): EditableTableModel {
	const normalized = normalizeTableModel(model);
	const target = Math.max(0, Math.min(normalized.header.length - 1, column));
	const alignments = normalized.alignments.slice();
	alignments[target] = alignment;
	return { ...normalized, alignments };
}

export type TableCellInlineToken =
	| { type: "text"; text: string }
	| { type: "strong"; delimiter: "**" | "__"; children: TableCellInlineToken[] }
	| { type: "emphasis"; delimiter: "*" | "_"; children: TableCellInlineToken[] }
	| { type: "strike"; children: TableCellInlineToken[] }
	| { type: "code"; text: string }
	| { type: "entity"; raw: string; text: string }
	| { type: "image"; raw: string; alt: string; url: string }
	| { type: "link"; children: TableCellInlineToken[]; url: string; raw?: string; autolink?: boolean };

export function parseTableCellInlineMarkdown(raw: string): TableCellInlineToken[] {
	const tokens: TableCellInlineToken[] = [];
	let buffer = "";
	let index = 0;
	const flush = () => {
		if (!buffer) return;
		tokens.push({ type: "text", text: buffer });
		buffer = "";
	};

	while (index < raw.length) {
		if (raw[index] === "\\" && index + 1 < raw.length && /[!-/:-@[-`{-~]/.test(raw[index + 1]!)) {
			buffer += raw[index + 1]!;
			index += 2;
			continue;
		}
		const match = matchTableCellInlineToken(raw, index);
		if (match) {
			flush();
			tokens.push(match.token);
			index = match.end;
			continue;
		}
		buffer += raw[index];
		index++;
	}

	flush();
	return tokens;
}

function decodeTableCellEntity(raw: string): string | null {
	if (/^#x[0-9a-f]+$/i.test(raw)) {
		const codePoint = Number.parseInt(raw.slice(2), 16);
		return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : null;
	}
	if (/^#[0-9]+$/.test(raw)) {
		const codePoint = Number.parseInt(raw.slice(1), 10);
		return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : null;
	}
	const named: Record<string, string> = {
		amp: "&",
		lt: "<",
		gt: ">",
		quot: '"',
		apos: "'",
		nbsp: "\u00a0",
		copy: "©",
		reg: "®",
		trade: "™",
		hellip: "…",
		mdash: "—",
		ndash: "–",
		laquo: "«",
		raquo: "»",
		lsquo: "‘",
		rsquo: "’",
		ldquo: "“",
		rdquo: "”",
		euro: "€",
		pound: "£",
		yen: "¥",
		cent: "¢",
		deg: "°",
		plusmn: "±",
		times: "×",
		divide: "÷",
		middot: "·",
		bull: "•",
	};
	return named[raw] ?? null;
}

function matchTableCellInlineToken(raw: string, from: number): { token: TableCellInlineToken; end: number } | null {
	const rest = raw.slice(from);
	let match = rest.match(/^`([^`\n]+?)`/);
	if (match) return { token: { type: "code", text: match[1]! }, end: from + match[0].length };

	match = rest.match(/^!\[([^\]\n]*)\]\(([^\s)"'\n]+)\)/);
	if (match)
		return { token: { type: "image", raw: match[0], alt: match[1]!, url: match[2]! }, end: from + match[0].length };

	match = rest.match(/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i);
	if (match)
		return {
			token: {
				type: "link",
				children: [{ type: "text", text: match[1]! }],
				url: match[1]!,
				raw: match[0],
				autolink: true,
			},
			end: from + match[0].length,
		};

	match = rest.match(/^&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);/i);
	if (match) {
		const decoded = decodeTableCellEntity(match[1]!);
		if (decoded !== null)
			return { token: { type: "entity", raw: match[0], text: decoded }, end: from + match[0].length };
	}

	match = rest.match(/^\*\*\*([\s\S]+?)\*\*\*/);
	if (match)
		return {
			token: {
				type: "strong",
				delimiter: "**",
				children: [{ type: "emphasis", delimiter: "*", children: parseTableCellInlineMarkdown(match[1]!) }],
			},
			end: from + match[0].length,
		};
	match = rest.match(/^___([\s\S]+?)___/);
	if (match)
		return {
			token: {
				type: "strong",
				delimiter: "__",
				children: [{ type: "emphasis", delimiter: "_", children: parseTableCellInlineMarkdown(match[1]!) }],
			},
			end: from + match[0].length,
		};
	match = rest.match(/^\*\*([\s\S]+?)\*\*/);
	if (match)
		return {
			token: { type: "strong", delimiter: "**", children: parseTableCellInlineMarkdown(match[1]!) },
			end: from + match[0].length,
		};
	match = rest.match(/^__([\s\S]+?)__/);
	if (match)
		return {
			token: { type: "strong", delimiter: "__", children: parseTableCellInlineMarkdown(match[1]!) },
			end: from + match[0].length,
		};
	match = rest.match(/^~~([\s\S]+?)~~/);
	if (match)
		return {
			token: { type: "strike", children: parseTableCellInlineMarkdown(match[1]!) },
			end: from + match[0].length,
		};
	match = rest.match(/^\[([^\]\n]+)\]\(([^\s)"'\n]+)\)/);
	if (match)
		return {
			token: { type: "link", children: parseTableCellInlineMarkdown(match[1]!), url: match[2]! },
			end: from + match[0].length,
		};
	match = rest.match(/^\*([^*\n]+?)\*/);
	if (match)
		return {
			token: { type: "emphasis", delimiter: "*", children: parseTableCellInlineMarkdown(match[1]!) },
			end: from + match[0].length,
		};
	const previous = from > 0 ? raw[from - 1]! : "";
	if (!/\w/.test(previous)) {
		match = rest.match(/^_([^_\n]+?)_/);
		if (match)
			return {
				token: { type: "emphasis", delimiter: "_", children: parseTableCellInlineMarkdown(match[1]!) },
				end: from + match[0].length,
			};
	}
	return null;
}
