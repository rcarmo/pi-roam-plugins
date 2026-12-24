// Pure YAML (`---`) and TOML (`+++`) Markdown frontmatter parser, Obsidian property type
// classifier, and Shiki-aligned YAML tokenizer for `rcarmo.editor`.

export type FrontmatterFieldKind = "tags" | "list" | "date" | "checkbox" | "number" | "link" | "text";

export interface FrontmatterEntry {
	readonly key: string;
	readonly value: string | readonly string[];
	readonly kind: FrontmatterFieldKind;
}

export interface ParsedFrontmatter {
	readonly format: "yaml" | "toml";
	readonly entries: readonly FrontmatterEntry[];
	readonly rawBlock: string;
	readonly body: string;
	/** 1-based line number of the closing `---` or `+++` fence in the source document. */
	readonly endLine: number;
}

const MARKDOWN_LANGS = new Set(["md", "mdx", "markdown", "mdown", "mkd"]);

const SHIKI_FALLBACK_BY_EXT: Readonly<Record<string, string>> = {
	env: "dotenv",
	cfg: "ini",
	conf: "ini",
	ini: "ini",
	plist: "xml",
};

const TAG_FIELD_KEYS = new Set(["tags", "tag", "aliases", "alias", "cssclasses", "cssclass"]);
const DATE_FIELD_KEYS = new Set(["created", "updated", "date", "modified", "published", "lastmod", "timestamp"]);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SLASH_DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{2,4}(?:,?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?$/i;

export function isMarkdownLanguage(language: string | undefined): boolean {
	return language !== undefined && MARKDOWN_LANGS.has(language.toLowerCase());
}

/**
 * Normalizes a `pi.files` `codeLanguage(fileName)` result so Shiki grammars resolve cleanly
 * across config dotfiles (`.env`, `.conf`, `.cfg`, `.plist`, `go.mod`).
 */
export function normalizeEditorLanguage(fileName: string, detected: string | undefined): string | undefined {
	const lowerName = fileName.toLowerCase();
	if (lowerName === "go.mod" || lowerName.endsWith("/go.mod")) return "go";
	if (lowerName === ".env" || lowerName.startsWith(".env.")) return "dotenv";
	if (!detected) return undefined;
	return SHIKI_FALLBACK_BY_EXT[detected.toLowerCase()] ?? detected;
}

function unquoteScalar(raw: string): string {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function parseInlineBracketList(raw: string): string[] | null {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
	const inner = trimmed.slice(1, -1).trim();
	if (!inner) return [];
	return inner
		.split(",")
		.map((part) => unquoteScalar(part).replace(/^#/, "").trim())
		.filter((part) => part.length > 0);
}

export function inferFrontmatterFieldKind(key: string, value: string | readonly string[]): FrontmatterFieldKind {
	const lowerKey = key.toLowerCase();
	if (lowerKey === "tags" || lowerKey === "tag") return "tags";
	if (typeof value !== "string") return "list";
	const v = value.trim();
	if (DATE_FIELD_KEYS.has(lowerKey) && v.length > 0) return "date";
	if (ISO_DATE_RE.test(v) || SLASH_DATE_RE.test(v)) return "date";
	if (/^(?:true|false)$/i.test(v)) return "checkbox";
	if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(v)) return "number";
	if (/^https?:\/\/\S+$/i.test(v)) return "link";
	return "text";
}

/**
 * Formats ISO timestamps (`2026-07-07T21:48:00`) into clean readable dates (`07/07/2026, 09:48 PM`),
 * leaving already human-formatted dates untouched.
 */
export function formatFrontmatterDate(raw: string): string {
	const trimmed = raw.trim();
	const m = ISO_DATE_RE.exec(trimmed);
	if (!m) return trimmed;
	const year = m[1]!;
	const month = m[2]!;
	const day = m[3]!;
	const hourStr = m[4];
	const minStr = m[5];
	if (hourStr === undefined || minStr === undefined) {
		return `${year}-${month}-${day}`;
	}
	const hour24 = Number(hourStr);
	const ampm = hour24 >= 12 ? "PM" : "AM";
	const hour12 = String(hour24 % 12 || 12).padStart(2, "0");
	return `${month}/${day}/${year}, ${hour12}:${minStr} ${ampm}`;
}

function makeEntry(key: string, rawVal: string | readonly string[]): FrontmatterEntry {
	const lowerKey = key.toLowerCase();
	// In Obsidian, `tags: a, b` or `tags: single-tag` also renders as tag pills!
	if (typeof rawVal === "string" && TAG_FIELD_KEYS.has(lowerKey)) {
		const parts = rawVal
			.split(/[,\s]+/)
			.map((s) => s.replace(/^#/, "").trim())
			.filter((s) => s.length > 0);
		return {
			key,
			value: parts,
			kind: lowerKey === "tags" || lowerKey === "tag" ? "tags" : "list",
		};
	}
	if (Array.isArray(rawVal)) {
		const cleaned = rawVal.map((s) => (TAG_FIELD_KEYS.has(lowerKey) ? s.replace(/^#/, "").trim() : s));
		return {
			key,
			value: cleaned,
			kind: inferFrontmatterFieldKind(key, cleaned),
		};
	}
	return {
		key,
		value: rawVal,
		kind: inferFrontmatterFieldKind(key, rawVal),
	};
}

function parseYamlLines(lines: readonly string[]): FrontmatterEntry[] {
	const entries: FrontmatterEntry[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i]!;
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) {
			i += 1;
			continue;
		}

		const match = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
		if (!match) {
			i += 1;
			continue;
		}

		const key = match[1]!;
		const rest = match[2]!.trim();

		// Multi-line YAML list (`key:` followed by `  - item` or `- item`)
		if (rest === "" || rest === "|" || rest === ">") {
			const listItems: string[] = [];
			const textLines: string[] = [];
			let j = i + 1;
			while (j < lines.length) {
				const nextLine = lines[j]!;
				const nextTrim = nextLine.trim();
				if (!nextTrim || nextTrim.startsWith("#")) {
					j += 1;
					continue;
				}
				const bulletMatch = nextLine.match(/^\s*-\s+(.+)$/);
				if (bulletMatch && rest === "") {
					listItems.push(unquoteScalar(bulletMatch[1]!));
					j += 1;
					continue;
				}
				if (/^\s{2,}\S/.test(nextLine)) {
					textLines.push(nextTrim);
					j += 1;
					continue;
				}
				break;
			}
			if (listItems.length > 0) {
				entries.push(makeEntry(key, listItems));
				i = j;
				continue;
			}
			if (textLines.length > 0) {
				entries.push(makeEntry(key, textLines.join(" ")));
				i = j;
				continue;
			}
			entries.push(makeEntry(key, ""));
			i += 1;
			continue;
		}

		const inlineList = parseInlineBracketList(rest);
		if (inlineList !== null) {
			entries.push(makeEntry(key, inlineList));
		} else {
			const cleaned =
				rest.startsWith('"') || rest.startsWith("'")
					? unquoteScalar(rest)
					: unquoteScalar(rest.replace(/\s+#.*$/, ""));
			entries.push(makeEntry(key, cleaned));
		}
		i += 1;
	}

	return entries;
}

function parseTomlLines(lines: readonly string[]): FrontmatterEntry[] {
	const entries: FrontmatterEntry[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) continue;
		const match = trimmed.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
		if (!match) continue;
		const key = match[1]!;
		const rest = match[2]!.trim();
		const inlineList = parseInlineBracketList(rest);
		entries.push(makeEntry(key, inlineList !== null ? inlineList : unquoteScalar(rest)));
	}
	return entries;
}

/**
 * Extracts leading YAML (`---`) or TOML (`+++`) frontmatter from `markdown` when present at line 1.
 * Returns `null` when the document has no valid frontmatter block.
 */
export function parseMarkdownFrontmatter(markdown: string): ParsedFrontmatter | null {
	if (!markdown.startsWith("---") && !markdown.startsWith("+++")) {
		return null;
	}

	const rawLines = markdown.split(/\r?\n/);
	const openFence = rawLines[0]?.trim();
	if (openFence !== "---" && openFence !== "+++") {
		return null;
	}

	const format: "yaml" | "toml" = openFence === "+++" ? "toml" : "yaml";
	let closeIdx = -1;
	for (let i = 1; i < Math.min(rawLines.length, 200); i += 1) {
		const candidate = rawLines[i]!.trim();
		if (candidate === openFence || (format === "yaml" && candidate === "...")) {
			closeIdx = i;
			break;
		}
	}
	if (closeIdx <= 0) {
		return null;
	}

	const innerLines = rawLines.slice(1, closeIdx);
	const entries = format === "yaml" ? parseYamlLines(innerLines) : parseTomlLines(innerLines);
	if (entries.length === 0 && innerLines.some((l) => l.trim().length > 0 && !l.trim().startsWith("#"))) {
		return null;
	}

	const rawBlock = rawLines.slice(0, closeIdx + 1).join("\n");
	const body = rawLines
		.slice(closeIdx + 1)
		.join("\n")
		.replace(/^\n+/, "");

	return {
		format,
		entries,
		rawBlock,
		body,
		endLine: closeIdx + 1,
	};
}

// ── Shiki-aligned YAML/TOML Frontmatter Tokenizer ───────────────
// Matches `@earendil-works/elanor-code-themes` Shiki `"yaml"` grammar 1:1:
// - Keys (`title`, `created`, `tags`) -> `variable` (`--semantic-color-text-code-variable`)
// - Punctuation (`:`, `=`, `-`, `[`, `]`, `,`) -> `punctuation` (`--semantic-color-text-code-punctuation`)
// - Strings & list scalars -> `string` (`--semantic-color-text-code-string`)
// - Booleans, nulls & numbers (`false`, `42`) -> `number` (`--semantic-color-text-code-number`)
// - Comments (`# ...`) -> `comment` (`--semantic-color-text-code-comment`)

export type FrontmatterTokenRole = "variable" | "punctuation" | "string" | "number" | "comment";

export interface FrontmatterTokenSpan {
	/** 1-based line number in the document. */
	readonly line: number;
	/** 0-based start character offset within that line. */
	readonly startCol: number;
	/** 0-based end character offset within that line (`> startCol`). */
	readonly endCol: number;
	readonly role: FrontmatterTokenRole;
}

const YAML_BOOL_NULL_NUM_RE = /^(?:true|false|null|~|yes|no|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)$/i;

function classifyYamlValueRole(raw: string): FrontmatterTokenRole | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
		return "string";
	}
	if (YAML_BOOL_NULL_NUM_RE.test(trimmed)) return "number";
	// Unquoted ISO timestamps stay default `--semantic-color-text-code` in Shiki's `yaml` grammar,
	// or `number` so dates read distinctly from prose strings!
	if (ISO_DATE_RE.test(trimmed)) return "number";
	return "string";
}

function pushYamlValueSpans(
	spans: FrontmatterTokenSpan[],
	lineNum: number,
	lineText: string,
	valStartCol: number,
): void {
	const rawSlice = lineText.slice(valStartCol);
	const leadWs = rawSlice.length - rawSlice.trimStart().length;
	const col = valStartCol + leadWs;
	if (col >= lineText.length) return;

	let valEnd = lineText.length;
	const firstChar = lineText[col];
	if (firstChar !== '"' && firstChar !== "'") {
		const hashMatch = /\s+#/.exec(lineText.slice(col));
		if (hashMatch) {
			const commentCol = col + hashMatch.index + hashMatch[0].length - 1;
			spans.push({ line: lineNum, startCol: commentCol, endCol: lineText.length, role: "comment" });
			valEnd = col + hashMatch.index;
		}
	}

	const valStr = lineText.slice(col, valEnd);
	const trimmed = valStr.trim();
	if (!trimmed) return;

	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		const openIdx = lineText.indexOf("[", col);
		const closeIdx = lineText.lastIndexOf("]", valEnd - 1);
		if (openIdx >= col && closeIdx > openIdx) {
			spans.push({ line: lineNum, startCol: openIdx, endCol: openIdx + 1, role: "punctuation" });
			let cursor = openIdx + 1;
			while (cursor < closeIdx) {
				const commaIdx = lineText.indexOf(",", cursor);
				const segEnd = commaIdx >= 0 && commaIdx < closeIdx ? commaIdx : closeIdx;
				const itemRaw = lineText.slice(cursor, segEnd);
				const itemLead = itemRaw.length - itemRaw.trimStart().length;
				const itemTrail = itemRaw.length - itemRaw.trimEnd().length;
				const itemStart = cursor + itemLead;
				const itemStop = segEnd - itemTrail;
				if (itemStop > itemStart) {
					const role = classifyYamlValueRole(lineText.slice(itemStart, itemStop));
					if (role) spans.push({ line: lineNum, startCol: itemStart, endCol: itemStop, role });
				}
				if (segEnd < closeIdx && lineText[segEnd] === ",") {
					spans.push({ line: lineNum, startCol: segEnd, endCol: segEnd + 1, role: "punctuation" });
				}
				cursor = segEnd + 1;
			}
			spans.push({ line: lineNum, startCol: closeIdx, endCol: closeIdx + 1, role: "punctuation" });
			return;
		}
	}

	const endTrim = valEnd - (valStr.length - valStr.trimEnd().length);
	if (endTrim > col) {
		const role = classifyYamlValueRole(lineText.slice(col, endTrim));
		if (role) spans.push({ line: lineNum, startCol: col, endCol: endTrim, role });
	}
}

/**
 * Tokenizes leading YAML (`---`) or TOML (`+++`) frontmatter using Shiki's exact `"yaml"` token roles.
 */
export function tokenizeFrontmatterSpans(
	markdown: string,
): { readonly endLine: number; readonly spans: readonly FrontmatterTokenSpan[] } | null {
	const parsed = parseMarkdownFrontmatter(markdown);
	if (!parsed) return null;

	const lines = markdown.split(/\r?\n/, parsed.endLine);
	const spans: FrontmatterTokenSpan[] = [];

	for (let idx = 0; idx < lines.length; idx += 1) {
		const lineNum = idx + 1;
		const text = lines[idx]!;
		if (text.length === 0) continue;

		if (lineNum === 1 || lineNum === parsed.endLine) {
			spans.push({ line: lineNum, startCol: 0, endCol: text.length, role: "punctuation" });
			continue;
		}

		const firstNonWs = text.search(/\S/);
		if (firstNonWs < 0) continue;
		if (text[firstNonWs] === "#") {
			spans.push({ line: lineNum, startCol: firstNonWs, endCol: text.length, role: "comment" });
			continue;
		}

		const kvMatch = text.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*[:=])(.*)$/);
		if (kvMatch) {
			const keyStart = kvMatch[1]!.length;
			const keyEnd = keyStart + kvMatch[2]!.length;
			const sepStart = text.indexOf(parsed.format === "toml" ? "=" : ":", keyEnd);
			const sepEnd = keyEnd + kvMatch[3]!.length;
			spans.push({ line: lineNum, startCol: keyStart, endCol: keyEnd, role: "variable" });
			if (sepStart >= keyEnd) {
				spans.push({ line: lineNum, startCol: sepStart, endCol: sepStart + 1, role: "punctuation" });
			}
			if (sepEnd < text.length) {
				pushYamlValueSpans(spans, lineNum, text, sepEnd);
			}
			continue;
		}

		const bulletMatch = text.match(/^(\s*-\s*)(.*)$/);
		if (bulletMatch) {
			const dashIdx = text.indexOf("-");
			if (dashIdx >= 0) {
				spans.push({ line: lineNum, startCol: dashIdx, endCol: dashIdx + 1, role: "punctuation" });
			}
			const valCol = bulletMatch[1]!.length;
			if (valCol < text.length) {
				pushYamlValueSpans(spans, lineNum, text, valCol);
			}
		}
	}

	return { endLine: parsed.endLine, spans };
}
