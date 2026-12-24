// Pure Office document reader and generator powered by PiClaw's exact libraries:
// - `@e965/xlsx` (0.20.3) for `.xlsx`, `.ods`, and `.xls` workbooks
// - `fflate` (0.8.4) for `.docx`, `.pptx`, `.odt`, and `.odp` ZIP/OOXML packages

import * as XLSX from "@e965/xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
	OFFICE_DEFAULT_MAX_CHARS,
	type OfficeMetadata,
	type OfficeReadResult,
	type OfficeSheetInput,
	officeExtensionOf,
	READABLE_OFFICE_EXTENSIONS,
} from "./contract.ts";
import { parseCsvGrid } from "./csv-grid.ts";
import { sanitizeSafeHref } from "./dom-sanitize.ts";

const READABLE_SET = new Set<string>(READABLE_OFFICE_EXTENSIONS);

/** Checks whether `bytes` starts with the legacy OLE2 Compound Document signature (`D0 CF 11 E0`). */
export function isLegacyOle2Container(bytes: Uint8Array): boolean {
	return bytes.byteLength >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

function decodeXmlEntities(raw: string): string {
	return raw
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
		.replaceAll("&amp;", "&");
}

function stripXmlTags(xml: string): string {
	return decodeXmlEntities(xml.replace(/<[^>]+>/g, "")).trim();
}

function escapeXml(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function renderMarkdownTable(rows: readonly (readonly string[])[]): string {
	if (rows.length === 0) return "";
	const cols = Math.max(...rows.map((r) => r.length), 0);
	if (cols === 0) return "";
	return rows
		.map((row, idx) => {
			const padded: string[] = [];
			for (let c = 0; c < cols; c += 1) {
				const cell = String(row[c] ?? "")
					.replace(/\r?\n/g, " ")
					.replaceAll("|", "\\|")
					.trim();
				padded.push(cell);
			}
			const line = `| ${padded.join(" | ")} |`;
			return idx === 0 ? `${line}\n|${" --- |".repeat(cols)}` : line;
		})
		.join("\n");
}

function readXmlTagText(xml: string, localName: string): string | undefined {
	const re = new RegExp(
		`<(?:[a-zA-Z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`,
		"i",
	);
	const match = re.exec(xml);
	if (!match || !match[1]) return undefined;
	const text = stripXmlTags(match[1]);
	return text || undefined;
}

function readPositiveIntTag(xml: string, localName: string): number | undefined {
	const raw = readXmlTagText(xml, localName);
	if (!raw) return undefined;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/** Extracts standard OOXML `docProps/core.xml` and `docProps/app.xml` metadata from unzipped entries. */
export function extractOoxmlMetadataFromEntries(entries: Record<string, Uint8Array>): OfficeMetadata | undefined {
	const coreXml = entries["docProps/core.xml"] ? strFromU8(entries["docProps/core.xml"]) : "";
	const appXml = entries["docProps/app.xml"] ? strFromU8(entries["docProps/app.xml"]) : "";
	if (!coreXml && !appXml) return undefined;

	const title = coreXml ? readXmlTagText(coreXml, "title") : undefined;
	const creator = coreXml ? readXmlTagText(coreXml, "creator") : undefined;
	const description = coreXml ? readXmlTagText(coreXml, "description") : undefined;
	const modified = coreXml ? readXmlTagText(coreXml, "modified") : undefined;
	const application = appXml ? readXmlTagText(appXml, "Application") : undefined;
	const pages = appXml ? readPositiveIntTag(appXml, "Pages") : undefined;
	const words = appXml ? readPositiveIntTag(appXml, "Words") : undefined;
	const slides = appXml ? readPositiveIntTag(appXml, "Slides") : undefined;
	const sheets = appXml ? readPositiveIntTag(appXml, "Sheets") : undefined;

	const meta: OfficeMetadata = {
		...(title !== undefined ? { title } : {}),
		...(creator !== undefined ? { creator } : {}),
		...(description !== undefined ? { description } : {}),
		...(modified !== undefined ? { modified } : {}),
		...(application !== undefined ? { application } : {}),
		...(pages !== undefined ? { pages } : {}),
		...(words !== undefined ? { words } : {}),
		...(slides !== undefined ? { slides } : {}),
		...(sheets !== undefined ? { sheets } : {}),
	};

	return Object.keys(meta).length > 0 ? meta : undefined;
}

function unzipEntriesOrThrow(bytes: Uint8Array, label: string): Record<string, Uint8Array> {
	try {
		return unzipSync(bytes);
	} catch (err) {
		throw new Error(`Invalid ${label} ZIP archive: ${err instanceof Error ? err.message : String(err)}`);
	}
}

// ── DOCX / ODT → Markdown ─────────────────────────────────────────────────────

function parseDocxRuns(pXml: string, relMap: ReadonlyMap<string, string>): string {
	const parts: string[] = [];
	const chunks = pXml.match(/<w:hyperlink[\s\S]*?<\/w:hyperlink>|<w:r[\s>][\s\S]*?<\/w:r>/g) ?? [];
	for (const chunk of chunks) {
		if (chunk.startsWith("<w:hyperlink")) {
			const relId = chunk.match(/r:id="([^"]+)"/)?.[1];
			const anchor = chunk.match(/w:anchor="([^"]+)"/)?.[1];
			const rawUrl = relId ? relMap.get(relId) : anchor ? `#${anchor}` : undefined;
			const safeUrl = sanitizeSafeHref(rawUrl);
			const linkText = stripXmlTags(chunk.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/g, ""));
			parts.push(safeUrl && linkText ? `[${linkText}](${safeUrl})` : linkText);
			continue;
		}
		const textTokens = (chunk.match(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g) ?? []).map((tok) => {
			if (tok.startsWith("<w:tab")) return "\t";
			if (tok.startsWith("<w:br")) return "\n";
			return decodeXmlEntities(tok.replace(/<[^>]+>/g, ""));
		});
		const text = textTokens.join("");
		if (!text) continue;
		const rPr = chunk.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? "";
		const isCode = /w:ascii="(?:Consolas|Courier New|Menlo|Monaco|monospace)"/i.test(rPr);
		const bold = /<w:b[\s/>]/.test(rPr) && !/<w:b\s+w:val="(?:false|0)"/i.test(rPr);
		const italic = /<w:i[\s/>]/.test(rPr) && !/<w:i\s+w:val="(?:false|0)"/i.test(rPr);
		if (isCode && !text.includes("`") && !text.includes("\n")) {
			parts.push(`\`${text}\``);
		} else if (bold && italic) {
			parts.push(`***${text}***`);
		} else if (bold) {
			parts.push(`**${text}**`);
		} else if (italic) {
			parts.push(`*${text}*`);
		} else {
			parts.push(text);
		}
	}
	return parts.join("");
}

function parseDocxParagraph(
	pXml: string,
	relMap: ReadonlyMap<string, string>,
	numberedNumIds: ReadonlySet<string>,
): string {
	const style = pXml.match(/w:pStyle\s+w:val="([^"]+)"/)?.[1] ?? "";
	const headingLevel = style.match(/^Heading(\d)$/i)?.[1];
	const numId = pXml.match(/w:numId\s+w:val="([^"]+)"/)?.[1];
	const isBulletStyle = /^ListBullet/i.test(style);
	const isNumberStyle = /^ListNumber/i.test(style) || (numId !== undefined && numberedNumIds.has(numId));
	const isList = /<w:numPr/.test(pXml) || isBulletStyle || isNumberStyle;
	const indent = Number.parseInt(pXml.match(/w:ilvl\s+w:val="(\d+)"/)?.[1] ?? "0", 10) || 0;
	const isHr = /<w:pBdr>[\s\S]*?<w:bottom\b/.test(pXml);

	const text = parseDocxRuns(pXml, relMap).trim();
	if (!text) {
		return isHr ? "---" : "";
	}
	if (headingLevel) {
		const cleanHeading = text.replace(/^\*{2,3}(.*?)\*{2,3}$/, "$1");
		return `${"#".repeat(Math.min(Number(headingLevel), 6))} ${cleanHeading}`;
	}
	if (isList) {
		const prefix = isNumberStyle ? "1." : "-";
		return `${"  ".repeat(Math.min(indent, 6))}${prefix} ${text}`;
	}
	return text;
}

function parseDocxTable(tblXml: string, relMap: ReadonlyMap<string, string>): string {
	const rows = (tblXml.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) ?? []).map((trXml) =>
		(trXml.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) ?? []).map((tcXml) => {
			const cellText = (tcXml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? [])
				.map((p) => parseDocxRuns(p, relMap).trim())
				.filter(Boolean)
				.join(" ");
			return cellText.replace(/^\*\*(.*?)\*\*$/, "$1");
		}),
	);
	return renderMarkdownTable(rows);
}

function detectNumberedListIds(numberingXml: string): Set<string> {
	const abstractDecimal = new Set<string>();
	for (const absMatch of numberingXml.matchAll(
		/<w:abstractNum\s+[^>]*w:abstractNumId="([^"]+)"[\s\S]*?<\/w:abstractNum>/g,
	)) {
		const absId = absMatch[1];
		if (absId && /w:numFmt\s+w:val="(?:decimal|lowerLetter|upperLetter|lowerRoman|upperRoman)"/i.test(absMatch[0])) {
			abstractDecimal.add(absId);
		}
	}
	const numberedIds = new Set<string>();
	for (const numMatch of numberingXml.matchAll(/<w:num\s+[^>]*w:numId="([^"]+)"[\s\S]*?<\/w:num>/g)) {
		const numId = numMatch[1];
		const absId = numMatch[0].match(/w:abstractNumId\s+w:val="([^"]+)"/)?.[1];
		if (numId && absId && abstractDecimal.has(absId)) {
			numberedIds.add(numId);
		}
	}
	return numberedIds;
}

function docxBytesToMarkdown(bytes: Uint8Array): { markdown: string; metadata?: OfficeMetadata } {
	const entries = unzipEntriesOrThrow(bytes, "DOCX");
	const docBytes = entries["word/document.xml"];
	if (!docBytes) {
		throw new Error("Invalid DOCX document: missing word/document.xml.");
	}
	const docXml = strFromU8(docBytes);
	const relsXml = entries["word/_rels/document.xml.rels"] ? strFromU8(entries["word/_rels/document.xml.rels"]) : "";
	const numberingXml = entries["word/numbering.xml"] ? strFromU8(entries["word/numbering.xml"]) : "";
	const numberedNumIds = detectNumberedListIds(numberingXml);

	const relMap = new Map<string, string>();
	for (const relTag of relsXml.match(/<Relationship\b[^>]*>/g) ?? []) {
		const id = relTag.match(/\bId="([^"]+)"/)?.[1];
		const target = relTag.match(/\bTarget="([^"]+)"/)?.[1];
		if (id && target) relMap.set(id, decodeXmlEntities(target));
	}

	const body = docXml.match(/<w:body[^>]*>([\s\S]*)<\/w:body>/)?.[1] ?? docXml;
	const blocks: string[] = [];
	const topMatches =
		body.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) ?? [];
	for (const element of topMatches) {
		if (element.startsWith("<w:tbl")) {
			const tbl = parseDocxTable(element, relMap);
			if (tbl) blocks.push(tbl, "");
		} else if (!element.endsWith("/>")) {
			const line = parseDocxParagraph(element, relMap, numberedNumIds);
			if (line) blocks.push(line, "");
		}
	}

	const markdown = blocks
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	const metadata = extractOoxmlMetadataFromEntries(entries);
	return { markdown, ...(metadata ? { metadata } : {}) };
}

function odtBytesToMarkdown(bytes: Uint8Array): { markdown: string; metadata?: OfficeMetadata } {
	const entries = unzipEntriesOrThrow(bytes, "ODT");
	const contentBytes = entries["content.xml"];
	if (!contentBytes) {
		throw new Error("Invalid ODT document: missing content.xml.");
	}
	const contentXml = strFromU8(contentBytes);
	const metaXml = entries["meta.xml"] ? strFromU8(entries["meta.xml"]) : "";
	const bodyXml = contentXml.match(/<office:text[^>]*>([\s\S]*?)<\/office:text>/)?.[1] ?? contentXml;

	const blocks: string[] = [];
	const tokens =
		bodyXml.match(
			/<table:table[\s>][\s\S]*?<\/table:table>|<text:h[\s>][\s\S]*?<\/text:h>|<text:p[\s>][\s\S]*?<\/text:p>/g,
		) ?? [];
	for (const token of tokens) {
		if (token.startsWith("<table:table")) {
			const rows = (token.match(/<table:table-row[\s>][\s\S]*?<\/table:table-row>/g) ?? []).map((rowXml) =>
				(rowXml.match(/<table:table-cell[\s>][\s\S]*?<\/table:table-cell>/g) ?? []).map((cellXml) =>
					stripXmlTags(cellXml),
				),
			);
			const rendered = renderMarkdownTable(rows);
			if (rendered) blocks.push(rendered, "");
			continue;
		}
		if (token.startsWith("<text:h")) {
			const level = Number.parseInt(token.match(/text:outline-level="(\d+)"/)?.[1] ?? "1", 10) || 1;
			const text = stripXmlTags(token);
			if (text) blocks.push(`${"#".repeat(Math.min(Math.max(level, 1), 6))} ${text}`, "");
			continue;
		}
		const text = stripXmlTags(token);
		if (text) blocks.push(text, "");
	}

	const title = metaXml ? readXmlTagText(metaXml, "title") : undefined;
	const creator = metaXml ? readXmlTagText(metaXml, "creator") : undefined;
	const metadata: OfficeMetadata | undefined =
		title !== undefined || creator !== undefined
			? { ...(title !== undefined ? { title } : {}), ...(creator !== undefined ? { creator } : {}) }
			: undefined;

	return {
		markdown: blocks
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
		...(metadata ? { metadata } : {}),
	};
}

// ── XLSX / ODS / XLS → Markdown ───────────────────────────────────────────────

function spreadsheetBytesToMarkdown(bytes: Uint8Array): {
	markdown: string;
	sheetNames: string[];
	metadata?: OfficeMetadata;
} {
	const workbook = XLSX.read(bytes, {
		type: "array",
		cellDates: true,
		cellNF: true,
	});

	const sections: string[] = [];
	for (const name of workbook.SheetNames) {
		const ws = workbook.Sheets[name];
		if (!ws) continue;
		const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
			header: 1,
			defval: "",
			raw: false,
		});
		const stringRows = rows
			.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : []))
			.filter((row) => row.some((cell) => cell.trim().length > 0));
		if (stringRows.length === 0) continue;
		sections.push(`## ${name}\n`);
		sections.push(renderMarkdownTable(stringRows));
		sections.push("");
	}

	let metadata: OfficeMetadata | undefined;
	if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
		try {
			metadata = extractOoxmlMetadataFromEntries(unzipSync(bytes));
		} catch {
			// Ignore non-OOXML ZIP metadata.
		}
	}

	return {
		markdown: sections
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
		sheetNames: [...workbook.SheetNames],
		...(metadata ? { metadata } : {}),
	};
}

// ── PPTX / ODP → Markdown ─────────────────────────────────────────────────────

function parsePptxShapeParagraphs(shapeXml: string): string[] {
	const lines: string[] = [];
	for (const paragraph of shapeXml.match(/<a:p[\s>][\s\S]*?<\/a:p>/g) ?? []) {
		const isBullet = /<a:buChar|<a:buAutoNum/.test(paragraph);
		const runs = (paragraph.match(/<a:r[\s>][\s\S]*?<\/a:r>/g) ?? []).map((runXml) => {
			const rawText = runXml.match(/<a:t[^>]*>([^<]*)<\/a:t>/)?.[1] ?? "";
			const text = decodeXmlEntities(rawText);
			if (!text) return "";
			const rPr = runXml.match(/<a:rPr[^>]*>/)?.[0] ?? "";
			const bold = /\bb="1"/.test(rPr);
			const italic = /\bi="1"/.test(rPr);
			if (bold && italic) return `***${text}***`;
			if (bold) return `**${text}**`;
			if (italic) return `*${text}*`;
			return text;
		});
		const joined = runs.join("").trim();
		if (joined) {
			lines.push(isBullet ? `- ${joined}` : joined);
		}
	}
	return lines;
}

function pptxBytesToMarkdown(bytes: Uint8Array): {
	markdown: string;
	slideCount: number;
	metadata?: OfficeMetadata;
} {
	const entries = unzipEntriesOrThrow(bytes, "PPTX");
	const slidePaths = Object.keys(entries)
		.filter((key) => /^ppt\/slides\/slide\d+\.xml$/.test(key))
		.sort((a, b) => {
			const na = Number.parseInt(a.match(/slide(\d+)\.xml$/)?.[1] ?? "0", 10);
			const nb = Number.parseInt(b.match(/slide(\d+)\.xml$/)?.[1] ?? "0", 10);
			return na - nb;
		});

	const sections: string[] = [];
	for (const slidePath of slidePaths) {
		const slideNum = slidePath.match(/slide(\d+)\.xml$/)?.[1] ?? "?";
		const xml = strFromU8(entries[slidePath]!);
		let title = "";
		const body: string[] = [];
		const tables: string[] = [];

		for (const shape of xml.match(/<p:sp[\s>][\s\S]*?<\/p:sp>/g) ?? []) {
			const isTitle = /type="(?:title|ctrTitle)"/i.test(shape);
			const texts = parsePptxShapeParagraphs(shape);
			if (isTitle && texts.length > 0) {
				title = texts.join(" ").replace(/^\*{2,3}(.*?)\*{2,3}$/, "$1");
			} else if (texts.length > 0 && !title && body.length === 0) {
				title = texts.join(" ").replace(/^\*{2,3}(.*?)\*{2,3}$/, "$1");
			} else if (texts.length > 0) {
				body.push(...texts);
			}
		}

		for (const tblXml of xml.match(/<a:tbl[\s>][\s\S]*?<\/a:tbl>/g) ?? []) {
			const rows = (tblXml.match(/<a:tr[\s>][\s\S]*?<\/a:tr>/g) ?? []).map((tr) =>
				(tr.match(/<a:tc[\s>][\s\S]*?<\/a:tc>/g) ?? []).map((tc) => stripXmlTags(tc).replace(/\r?\n/g, " ")),
			);
			const rendered = renderMarkdownTable(rows);
			if (rendered) tables.push(rendered);
		}

		sections.push(`## Slide ${slideNum}${title ? `: ${title}` : ""}\n`);
		if (body.length > 0) sections.push(body.join("\n"));
		if (tables.length > 0) sections.push(tables.join("\n\n"));

		const notesBytes = entries[`ppt/notesSlides/notesSlide${slideNum}.xml`];
		if (notesBytes) {
			const noteXml = strFromU8(notesBytes);
			const notes = (noteXml.match(/<a:p[\s>][\s\S]*?<\/a:p>/g) ?? [])
				.map((p) => stripXmlTags(p))
				.filter((text) => text.length > 0 && !/^\d+$/.test(text));
			if (notes.length > 0) {
				sections.push(`\n> **Notes:** ${notes.join(" ")}`);
			}
		}
		sections.push("");
	}

	const metadata = extractOoxmlMetadataFromEntries(entries);
	return {
		markdown: sections
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
		slideCount: slidePaths.length,
		...(metadata ? { metadata } : {}),
	};
}

function odpBytesToMarkdown(bytes: Uint8Array): { markdown: string; slideCount: number } {
	const entries = unzipEntriesOrThrow(bytes, "ODP");
	const contentBytes = entries["content.xml"];
	if (!contentBytes) {
		throw new Error("Invalid ODP presentation: missing content.xml.");
	}
	const xml = strFromU8(contentBytes);
	const pages = xml.match(/<draw:page[\s>][\s\S]*?<\/draw:page>/g) ?? [];
	const sections: string[] = [];
	pages.forEach((pageXml, idx) => {
		const name = pageXml.match(/draw:name="([^"]+)"/)?.[1];
		const paragraphs = (pageXml.match(/<text:p[\s>][\s\S]*?<\/text:p>/g) ?? [])
			.map((p) => stripXmlTags(p))
			.filter(Boolean);
		sections.push(`## Slide ${idx + 1}${name ? `: ${decodeXmlEntities(name)}` : ""}\n`);
		if (paragraphs.length > 0) sections.push(paragraphs.join("\n"));
		sections.push("");
	});
	return {
		markdown: sections
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
		slideCount: pages.length,
	};
}

/**
 * Reads an Office or delimited tabular file (`.docx`, `.odt`, `.xlsx`, `.ods`, `.xls`, `.pptx`, `.odp`, `.csv`, `.tsv`)
 * into structured Markdown and metadata.
 */
export function readOfficeDocument(
	bytes: Uint8Array,
	path: string,
	options?: { readonly maxChars?: number },
): OfficeReadResult {
	const ext = officeExtensionOf(path);
	if (!ext || !READABLE_SET.has(ext)) {
		throw new Error(
			`Unsupported Office format "${ext ? `.${ext}` : path}". Supported extensions: ${READABLE_OFFICE_EXTENSIONS.map((e) => `.${e}`).join(", ")}.`,
		);
	}

	if (isLegacyOle2Container(bytes) && ext !== "xls") {
		throw new Error(
			`Legacy OLE2 binary format (.${ext}) is not supported; re-save as OOXML (.docx, .xlsx, or .pptx).`,
		);
	}

	let fullMarkdown = "";
	let sheetNames: string[] | undefined;
	let slideCount: number | undefined;
	let metadata: OfficeMetadata | undefined;

	if (ext === "docx") {
		const res = docxBytesToMarkdown(bytes);
		fullMarkdown = res.markdown;
		metadata = res.metadata;
	} else if (ext === "odt") {
		const res = odtBytesToMarkdown(bytes);
		fullMarkdown = res.markdown;
		metadata = res.metadata;
	} else if (ext === "xlsx" || ext === "ods" || ext === "xls") {
		const res = spreadsheetBytesToMarkdown(bytes);
		fullMarkdown = res.markdown;
		sheetNames = res.sheetNames;
		metadata = res.metadata;
	} else if (ext === "pptx") {
		const res = pptxBytesToMarkdown(bytes);
		fullMarkdown = res.markdown;
		slideCount = res.slideCount;
		metadata = res.metadata;
	} else if (ext === "odp") {
		const res = odpBytesToMarkdown(bytes);
		fullMarkdown = res.markdown;
		slideCount = res.slideCount;
	} else if (ext === "csv" || ext === "tsv") {
		const text = new TextDecoder("utf-8").decode(bytes);
		const grid = parseCsvGrid(text, path);
		fullMarkdown = grid.headers.length > 0 ? renderMarkdownTable([grid.headers, ...grid.rows]) : "";
	}

	const maxChars = options?.maxChars ?? OFFICE_DEFAULT_MAX_CHARS;
	const chars = fullMarkdown.length;
	const truncated = chars > maxChars;
	const markdown =
		chars === 0
			? "(empty document)"
			: truncated
				? `${fullMarkdown.slice(0, maxChars)}\n\n…(truncated)`
				: fullMarkdown;

	return {
		path,
		format: ext,
		markdown,
		chars,
		truncated,
		...(sheetNames !== undefined ? { sheetNames } : {}),
		...(slideCount !== undefined ? { slideCount } : {}),
		...(metadata !== undefined ? { metadata } : {}),
	};
}

// ── Markdown / Structured Sheets → XLSX (`@e965/xlsx`) ───────────────────────

interface ExtractedTableSheet {
	readonly name: string;
	readonly rows: string[][];
}

function extractMarkdownTables(markdown: string): ExtractedTableSheet[] {
	const sheets: ExtractedTableSheet[] = [];
	const lines = markdown.split(/\r?\n/);
	let currentHeading = "";
	let i = 0;
	let tableCount = 0;

	while (i < lines.length) {
		const trimmed = lines[i]!.trim();
		const heading = trimmed.match(/^#{1,6}\s+(.+)/);
		if (heading?.[1]) {
			currentHeading = heading[1].trim();
			i += 1;
			continue;
		}
		if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
			const rows: string[][] = [];
			while (i < lines.length) {
				const rowLine = lines[i]!.trim();
				if (!(rowLine.startsWith("|") && rowLine.endsWith("|"))) break;
				const cells = parsePipeRow(rowLine);
				if (!cells.every((cell) => /^[\s:-]+$/.test(cell))) {
					rows.push(cells);
				}
				i += 1;
			}
			if (rows.length > 0) {
				tableCount += 1;
				sheets.push({
					name: currentHeading || `Table ${tableCount}`,
					rows,
				});
			}
			continue;
		}
		i += 1;
	}
	return sheets;
}

function parsePipeRow(rowLine: string): string[] {
	const inner = rowLine.slice(1, -1);
	const cells: string[] = [];
	let current = "";
	for (let i = 0; i < inner.length; i += 1) {
		if (inner[i] === "\\" && inner[i + 1] === "|") {
			current += "|";
			i += 1;
			continue;
		}
		if (inner[i] === "|") {
			cells.push(current.trim());
			current = "";
			continue;
		}
		current += inner[i];
	}
	cells.push(current.trim());
	return cells;
}

function sanitizeUniqueSheetName(rawName: string, used: Set<string>, fallbackIndex: number): string {
	const cleaned = rawName.replace(/[\\/*?:[\]]/g, "_").trim() || `Sheet${fallbackIndex}`;
	let candidate = cleaned.slice(0, 31);
	let suffix = 2;
	while (used.has(candidate.toLowerCase())) {
		const tag = ` (${suffix})`;
		candidate = `${cleaned.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
		suffix += 1;
	}
	used.add(candidate.toLowerCase());
	return candidate;
}

function computeColumnWidths(rows: readonly (readonly unknown[])[]): XLSX.ColInfo[] {
	const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
	const cols: XLSX.ColInfo[] = [];
	for (let c = 0; c < maxCols; c += 1) {
		let widest = 8;
		for (const row of rows) {
			const len = String(row[c] ?? "").length;
			if (len > widest) widest = len;
		}
		cols.push({ wch: Math.min(widest + 2, 50) });
	}
	return cols;
}

/** Generates an `.xlsx` workbook buffer from Markdown pipe tables or structured `sheets`. */
export function generateXlsxBytes(input: {
	readonly markdown?: string | undefined;
	readonly sheets?: readonly OfficeSheetInput[] | undefined;
}): { readonly bytes: Uint8Array; readonly sheets: string[] } {
	const workbook = XLSX.utils.book_new();
	const usedNames = new Set<string>();

	if (input.sheets && input.sheets.length > 0) {
		input.sheets.forEach((sheet, idx) => {
			const name = sanitizeUniqueSheetName(sheet.name, usedNames, idx + 1);
			const normalizedRows = sheet.rows.map((row) => [...row]);
			const ws = XLSX.utils.aoa_to_sheet(normalizedRows);
			if (normalizedRows.length > 0) {
				ws["!cols"] = computeColumnWidths(normalizedRows);
			}
			XLSX.utils.book_append_sheet(workbook, ws, name);
		});
	} else if (input.markdown !== undefined) {
		const extracted = extractMarkdownTables(input.markdown);
		if (extracted.length === 0) {
			const lines = input.markdown.split(/\r?\n/).map((line) => [line]);
			const ws = XLSX.utils.aoa_to_sheet(lines);
			ws["!cols"] = computeColumnWidths(lines);
			XLSX.utils.book_append_sheet(workbook, ws, "Content");
		} else {
			extracted.forEach((table, idx) => {
				const name = sanitizeUniqueSheetName(table.name, usedNames, idx + 1);
				const typedRows = table.rows.map((row, rowIndex) =>
					row.map((cell) => {
						if (rowIndex === 0 || cell === "") return cell;
						const num = Number(cell);
						return !Number.isNaN(num) && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(cell) ? num : cell;
					}),
				);
				const ws = XLSX.utils.aoa_to_sheet(typedRows);
				ws["!cols"] = computeColumnWidths(table.rows);
				XLSX.utils.book_append_sheet(workbook, ws, name);
			});
		}
	} else {
		throw new Error("Provide either `markdown` or non-empty `sheets` to generate an XLSX workbook.");
	}

	const arrayBuf = XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
	return {
		bytes: new Uint8Array(arrayBuf),
		sheets: [...workbook.SheetNames],
	};
}

// ── Markdown → DOCX (`fflate` OOXML WordprocessingML) ────────────────────────

interface DocxBuildState {
	readonly hyperlinks: { readonly id: string; readonly target: string }[];
	nextRelIndex: number;
}

function registerHyperlink(state: DocxBuildState, rawUrl: string): string | undefined {
	const safe = sanitizeSafeHref(rawUrl);
	if (!safe || safe.startsWith("#")) return undefined;
	const existing = state.hyperlinks.find((h) => h.target === safe);
	if (existing) return existing.id;
	const id = `rIdLink${state.nextRelIndex}`;
	state.nextRelIndex += 1;
	state.hyperlinks.push({ id, target: safe });
	return id;
}

function wRun(text: string, rPrInner?: string): string {
	if (!text) return "";
	const rPr = rPrInner ? `<w:rPr>${rPrInner}</w:rPr>` : "";
	return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function wPara(innerXml: string, pPrInner?: string): string {
	const pPr = pPrInner ? `<w:pPr>${pPrInner}</w:pPr>` : "";
	return `<w:p>${pPr}${innerXml}</w:p>`;
}

function parseInlineMarkdownRuns(text: string, state: DocxBuildState): string {
	let out = "";
	let i = 0;

	while (i < text.length) {
		if (text.startsWith("***", i)) {
			const end = text.indexOf("***", i + 3);
			if (end !== -1) {
				out += wRun(text.slice(i + 3, end), "<w:b/><w:i/>");
				i = end + 3;
				continue;
			}
		}
		if (text.startsWith("**", i)) {
			const end = text.indexOf("**", i + 2);
			if (end !== -1) {
				out += wRun(text.slice(i + 2, end), "<w:b/>");
				i = end + 2;
				continue;
			}
		}
		if (text[i] === "*" && text[i + 1] !== "*") {
			const end = text.indexOf("*", i + 1);
			if (end !== -1 && text[end + 1] !== "*") {
				out += wRun(text.slice(i + 1, end), "<w:i/>");
				i = end + 1;
				continue;
			}
		}
		if (text[i] === "`" && text[i + 1] !== "`") {
			const end = text.indexOf("`", i + 1);
			if (end !== -1) {
				out += wRun(text.slice(i + 1, end), '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/>');
				i = end + 1;
				continue;
			}
		}
		if (text[i] === "[") {
			const closeBracket = text.indexOf("](", i + 1);
			if (closeBracket !== -1) {
				const closeParen = text.indexOf(")", closeBracket + 2);
				if (closeParen !== -1) {
					const label = text.slice(i + 1, closeBracket);
					const url = text.slice(closeBracket + 2, closeParen).trim();
					if (url.startsWith("#")) {
						out += `<w:hyperlink w:anchor="${escapeXml(url.slice(1))}">${wRun(label, '<w:color w:val="2563EB"/><w:u w:val="single"/>')}</w:hyperlink>`;
						i = closeParen + 1;
						continue;
					}
					const relId = registerHyperlink(state, url);
					if (relId) {
						out += `<w:hyperlink r:id="${relId}">${wRun(label, '<w:color w:val="2563EB"/><w:u w:val="single"/>')}</w:hyperlink>`;
						i = closeParen + 1;
						continue;
					}
				}
			}
		}

		let next = i + 1;
		while (next < text.length && text[next] !== "*" && text[next] !== "`" && text[next] !== "[") {
			next += 1;
		}
		out += wRun(text.slice(i, next));
		i = next;
	}

	return out;
}

function renderDocxTableXml(rows: readonly (readonly string[])[], state: DocxBuildState): string {
	if (rows.length === 0) return "";
	const cols = Math.max(...rows.map((r) => r.length), 1);
	const pageWidthDxa = 9360;
	const col0MaxLen = Math.max(...rows.map((row) => (row[0] ?? "").trim().replaceAll("**", "").length), 6);
	const col0Width = cols === 1 ? pageWidthDxa : Math.min(3600, Math.max(1200, col0MaxLen * 120));
	const otherColWidth = cols > 1 ? Math.floor((pageWidthDxa - col0Width) / (cols - 1)) : 0;

	let xml = "<w:tbl>";
	xml += '<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:type="pct" w:w="5000"/>';
	xml +=
		'<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/></w:tblBorders>';
	xml +=
		'<w:tblLook w:firstColumn="1" w:firstRow="1" w:lastColumn="0" w:lastRow="0" w:noHBand="0" w:noVBand="1" w:val="04A0"/></w:tblPr>';
	xml += "<w:tblGrid>";
	xml += `<w:gridCol w:w="${col0Width}"/>`;
	for (let c = 1; c < cols; c += 1) {
		xml += `<w:gridCol w:w="${otherColWidth}"/>`;
	}
	xml += "</w:tblGrid>";

	for (let r = 0; r < rows.length; r += 1) {
		const row = rows[r]!;
		const isHeader = r === 0;
		xml += "<w:tr>";
		for (let c = 0; c < cols; c += 1) {
			const rawCell = (row[c] ?? "").trim();
			const width = c === 0 ? col0Width : otherColWidth;
			xml += `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/>`;
			if (isHeader) {
				xml += '<w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/>';
			}
			xml += "</w:tcPr>";
			const innerRuns = isHeader
				? parseInlineMarkdownRuns(rawCell.startsWith("**") ? rawCell : `**${rawCell}**`, state)
				: parseInlineMarkdownRuns(rawCell, state);
			xml += `<w:p><w:pPr><w:spacing w:after="40"/></w:pPr>${innerRuns}</w:p></w:tc>`;
		}
		xml += "</w:tr>";
	}
	xml += "</w:tbl>";
	return xml;
}

function markdownToDocxBodyXml(markdown: string, state: DocxBuildState): string {
	const lines = markdown.split(/\r?\n/);
	let body = "";
	let i = 0;
	let tableRows: string[][] = [];
	let inTable = false;

	const flushTable = () => {
		if (tableRows.length > 0) {
			body += renderDocxTableXml(tableRows, state);
		}
		tableRows = [];
		inTable = false;
	};

	const isLabelLine = (line: string) => /^\*\*[^*]+:\*\*\s*.+/.test(line.trim());

	while (i < lines.length) {
		const line = lines[i]!;
		const trimmed = line.trim();

		if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
			const cells = parsePipeRow(trimmed);
			if (cells.every((cell) => /^[\s:-]+$/.test(cell))) {
				i += 1;
				continue;
			}
			inTable = true;
			tableRows.push(cells);
			i += 1;
			continue;
		}
		if (inTable) flushTable();

		if (/^---+\s*$/.test(trimmed)) {
			body +=
				'<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>';
			i += 1;
			continue;
		}

		const heading = line.match(/^(#{1,6})\s+(.+)/);
		if (heading?.[1] && heading[2]) {
			const level = Math.min(heading[1].length, 6);
			body += wPara(parseInlineMarkdownRuns(heading[2].trim(), state), `<w:pStyle w:val="Heading${level}"/>`);
			i += 1;
			continue;
		}

		if (isLabelLine(line)) {
			let merged = parseInlineMarkdownRuns(trimmed, state);
			let j = i + 1;
			while (j < lines.length && isLabelLine(lines[j]!)) {
				merged += `<w:r><w:br/></w:r>${parseInlineMarkdownRuns(lines[j]!.trim(), state)}`;
				j += 1;
			}
			body += wPara(merged);
			i = j;
			continue;
		}

		const bullet = line.match(/^(\s*)[-*]\s+(.*)/);
		if (bullet) {
			const indent = Math.min(Math.floor((bullet[1] ?? "").length / 2), 4);
			body += wPara(
				parseInlineMarkdownRuns(bullet[2] ?? "", state),
				`<w:pStyle w:val="ListBullet"/><w:numPr><w:ilvl w:val="${indent}"/><w:numId w:val="1"/></w:numPr>`,
			);
			i += 1;
			continue;
		}

		const numbered = line.match(/^(\s*)\d+\.\s+(.*)/);
		if (numbered) {
			const indent = Math.min(Math.floor((numbered[1] ?? "").length / 2), 4);
			body += wPara(
				parseInlineMarkdownRuns(numbered[2] ?? "", state),
				`<w:pStyle w:val="ListNumber"/><w:numPr><w:ilvl w:val="${indent}"/><w:numId w:val="2"/></w:numPr>`,
			);
			i += 1;
			continue;
		}

		if (trimmed.startsWith("```")) {
			i += 1;
			const codeLines: string[] = [];
			while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
				codeLines.push(lines[i]!);
				i += 1;
			}
			if (i < lines.length) i += 1;
			for (const codeLine of codeLines) {
				body += wPara(
					wRun(codeLine || " ", '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/>'),
					'<w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/><w:spacing w:after="20"/>',
				);
			}
			continue;
		}

		if (trimmed === "") {
			i += 1;
			continue;
		}

		body += wPara(parseInlineMarkdownRuns(line, state));
		i += 1;
	}

	if (inTable) flushTable();
	return body;
}

const DOCX_CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>`;

const DOCX_ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

const DOCX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
        <w:color w:val="1E293B"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="140" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="0F172A"/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="260" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1E293B"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/></w:pPr>
    <w:rPr><w:b/><w:i/><w:color w:val="334155"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading5">
    <w:name w:val="heading 5"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="140" w:after="40"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="475569"/><w:sz w:val="20"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading6">
    <w:name w:val="heading 6"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="120" w:after="40"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="64748B"/><w:sz w:val="20"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ListBullet">
    <w:name w:val="List Bullet"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:after="60"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ListNumber">
    <w:name w:val="List Number"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:after="60"/></w:pPr>
  </w:style>
  <w:style w:type="table" w:styleId="TableGrid">
    <w:name w:val="Table Grid"/>
    <w:tblPr>
      <w:tblCellMar>
        <w:top w:w="80" w:type="dxa"/>
        <w:left w:w="120" w:type="dxa"/>
        <w:bottom w:w="80" w:type="dxa"/>
        <w:right w:w="120" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
  </w:style>
</w:styles>`;

function buildNumberingXml(): string {
	const bulletLevels = [0, 1, 2, 3, 4]
		.map(
			(lvl) =>
				`<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(lvl + 1) * 720}" w:hanging="360"/></w:pPr></w:lvl>`,
		)
		.join("");
	const decimalLevels = [0, 1, 2, 3, 4]
		.map(
			(lvl) =>
				`<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${lvl + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(lvl + 1) * 720}" w:hanging="360"/></w:pPr></w:lvl>`,
		)
		.join("");

	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">${bulletLevels}</w:abstractNum>
  <w:abstractNum w:abstractNumId="1">${decimalLevels}</w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
}

const DOCX_FONT_TABLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:font w:name="Calibri"><w:family w:val="swiss"/></w:font>
  <w:font w:name="Consolas"><w:family w:val="modern"/><w:pitch w:val="fixed"/></w:font>
</w:fonts>`;

const DOCX_SETTINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:zoom w:percent="100"/>
  <w:defaultTabStop w:val="720"/>
</w:settings>`;

/** Generates a standards-compliant `.docx` OOXML Word document buffer from Markdown using `fflate`. */
export function generateDocxBytes(input: {
	readonly markdown: string;
	readonly title?: string | undefined;
}): Uint8Array {
	const state: DocxBuildState = { hyperlinks: [], nextRelIndex: 10 };
	const bodyXml = markdownToDocxBodyXml(input.markdown, state);
	const sectPr =
		'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

	const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>${bodyXml}${sectPr}</w:body>
</w:document>`;

	const hyperlinkRels = state.hyperlinks
		.map(
			(h) =>
				`  <Relationship Id="${h.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(h.target)}" TargetMode="External"/>`,
		)
		.join("\n");

	const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
${hyperlinkRels ? `${hyperlinkRels}\n` : ""}</Relationships>`;

	const isoNow = new Date().toISOString();
	const resolvedTitle =
		input.title?.trim() ||
		input.markdown
			.split(/\r?\n/)
			.find((l) => /^#\s+/.test(l.trim()))
			?.replace(/^#\s+/, "")
			.trim() ||
		"";
	const wordCount = input.markdown.trim() ? input.markdown.trim().split(/\s+/).length : 0;

	const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(resolvedTitle)}</dc:title>
  <dc:creator>Pi Roam Office</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:modified>
</cp:coreProperties>`;

	const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>rcarmo.office</Application>
  <Words>${wordCount}</Words>
</Properties>`;

	return zipSync(
		{
			"[Content_Types].xml": strToU8(DOCX_CONTENT_TYPES_XML),
			"_rels/.rels": strToU8(DOCX_ROOT_RELS_XML),
			"docProps/core.xml": strToU8(coreXml),
			"docProps/app.xml": strToU8(appXml),
			"word/document.xml": strToU8(documentXml),
			"word/_rels/document.xml.rels": strToU8(docRelsXml),
			"word/styles.xml": strToU8(DOCX_STYLES_XML),
			"word/numbering.xml": strToU8(buildNumberingXml()),
			"word/fontTable.xml": strToU8(DOCX_FONT_TABLE_XML),
			"word/settings.xml": strToU8(DOCX_SETTINGS_XML),
		},
		{ level: 6 },
	);
}
