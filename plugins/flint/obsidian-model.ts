// Pure Obsidian vault semantics shared by the Flint server index and the
// editor UI: note metadata extraction (aliases, tags, headings, block ids,
// outgoing links), the `.obsidian/types.json` property-type registry,
// transclusion slicing, footnote definitions, custom callout resolution and
// template variables. Everything here is source-text based and side-effect
// free so it can be unit-tested without a machine or a DOM.

import { type FrontmatterFieldKind, parseMarkdownFrontmatter } from "../../shared/markdown-properties/frontmatter.ts";
import { extractOutline, noteTitleFromPath, stripInline, toBufferText } from "./note-model.ts";
import { iterateWikilinks, parseTags } from "./obsidian-syntax.ts";

// ── Vault index entries ─────────────────────────────────────────

export interface FlintIndexLink {
	/** Note target as written (`Folder/Note`, `Note`), fragment stripped. */
	readonly note: string;
	readonly heading: string | undefined;
	readonly blockId: string | undefined;
	readonly embed: boolean;
	/** 1-based line in the source note. */
	readonly line: number;
	readonly snippet: string;
}

export interface FlintIndexEntry {
	readonly path: string;
	readonly title: string;
	readonly aliases: readonly string[];
	readonly tags: readonly string[];
	readonly headings: readonly string[];
	readonly blockIds: readonly string[];
	readonly links: readonly FlintIndexLink[];
	/** Markdown-link targets resolved vault-relative (no scheme, no anchor-only). */
	readonly markdownLinks: readonly FlintIndexLink[];
	readonly propertyTypes: Readonly<Record<string, FrontmatterFieldKind>>;
	readonly cssclasses: readonly string[];
	/** Any omitted legacy link references make rewrite previews incomplete. */
	readonly referencesTruncated: boolean;
}

const INDEX_REFS_PER_NOTE = 2048;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;

function listValue(value: string | readonly string[] | undefined): string[] {
	if (value === undefined) return [];
	if (typeof value !== "string") return value.map((v) => v.trim()).filter(Boolean);
	return value
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);
}

/** Sanitise `cssclasses` values into safe class tokens (Obsidian applies them raw). */
export function sanitiseCssClasses(values: readonly string[]): string[] {
	const out: string[] = [];
	for (const value of values) {
		for (const token of value.split(/\s+/)) {
			if (token.length <= 64 && /^-?[A-Za-z_][A-Za-z0-9_-]*$/.test(token) && !out.includes(token)) out.push(token);
		}
	}
	return out.slice(0, 32);
}

/**
 * Extract everything the vault index needs from one note. Fenced code and
 * inline code spans do not contribute tags/links, matching Obsidian.
 */
export function indexNote(path: string, content: string): FlintIndexEntry {
	const text = toBufferText(content);
	const parsed = parseMarkdownFrontmatter(text);
	const entries = new Map<string, string | readonly string[]>();
	const propertyTypes: Record<string, FrontmatterFieldKind> = {};
	if (parsed) {
		for (const entry of parsed.entries) {
			entries.set(entry.key.toLowerCase(), entry.value);
			propertyTypes[entry.key] = entry.kind;
		}
	}
	const aliases = [...listValue(entries.get("aliases")), ...listValue(entries.get("alias"))];
	const cssclasses = sanitiseCssClasses([
		...listValue(entries.get("cssclasses")),
		...listValue(entries.get("cssclass")),
	]);
	const tags = new Set<string>();
	for (const tag of [...listValue(entries.get("tags")), ...listValue(entries.get("tag"))]) {
		tags.add(tag.replace(/^#/, ""));
	}

	const lines = text.split("\n");
	const bodyStart = parsed ? parsed.endLine : 0;
	const links: FlintIndexLink[] = [];
	const markdownLinks: FlintIndexLink[] = [];
	const blockIds: string[] = [];
	let referencesTruncated = false;
	let fence: string | null = null;
	for (let i = bodyStart; i < lines.length; i++) {
		const line = lines[i]!;
		const fenceMatch = FENCE_RE.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1]![0]!;
			fence = fence === null ? marker : fence === marker ? null : fence;
			continue;
		}
		if (fence) continue;
		// Blank inline code spans so `#tag` / `[[x]]` inside them do not count.
		const scrubbed = line.replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
		for (const tag of parseTags(scrubbed)) tags.add(tag.tag);
		const snippet = line.trim().slice(0, 240);
		for (const link of iterateWikilinks(scrubbed)) {
			if (links.length + markdownLinks.length >= INDEX_REFS_PER_NOTE) {
				referencesTruncated = true;
				break;
			}
			if (!link.note) continue;
			links.push({
				note: link.note,
				heading: link.heading,
				blockId: link.blockId,
				embed: link.embed,
				line: i + 1,
				snippet,
			});
		}
		for (const match of scrubbed.matchAll(/(!)?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
			if (links.length + markdownLinks.length >= INDEX_REFS_PER_NOTE) {
				referencesTruncated = true;
				break;
			}
			const raw = match[2]!;
			if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw) || raw.startsWith("#") || raw.startsWith("mailto:")) continue;
			let decoded = raw;
			try {
				decoded = decodeURIComponent(raw);
			} catch {
				// Keep the raw target.
			}
			const hash = decoded.indexOf("#");
			const note = hash >= 0 ? decoded.slice(0, hash) : decoded;
			if (!note) continue;
			markdownLinks.push({
				note,
				heading: hash >= 0 ? decoded.slice(hash + 1) : undefined,
				blockId: undefined,
				embed: match[1] === "!",
				line: i + 1,
				snippet,
			});
		}
		const block = /\s\^([A-Za-z0-9-]+)\s*$/.exec(line);
		if (block) blockIds.push(block[1]!);
	}

	return {
		path,
		title: noteTitleFromPath(path),
		aliases,
		tags: [...tags].sort(),
		headings: extractOutline(text).map((h) => h.text),
		blockIds,
		links,
		markdownLinks,
		propertyTypes,
		cssclasses,
		referencesTruncated,
	};
}

/** Does an index entry answer to `note` (title, path or alias, case-insensitive)? */
export function entryMatchesNote(entry: FlintIndexEntry, note: string, vaultRoot: string): boolean {
	const wanted = note.trim().replace(/^\//, "").toLowerCase();
	if (!wanted) return false;
	const rel = entry.path.startsWith(`${vaultRoot}/`) ? entry.path.slice(vaultRoot.length + 1) : entry.path;
	const relNoExt = rel.replace(/\.(?:md|markdown|mdx|mdown|mkd)$/i, "").toLowerCase();
	const wantedNoExt = wanted.replace(/\.(?:md|markdown|mdx|mdown|mkd)$/i, "");
	if (relNoExt === wantedNoExt) return true;
	if (entry.title.toLowerCase() === wantedNoExt.split("/").at(-1)) {
		// A bare title matches anywhere; a path-qualified target must match the path.
		if (!wantedNoExt.includes("/")) return true;
	}
	return entry.aliases.some((alias) => alias.toLowerCase() === wantedNoExt);
}

// ── Property type registry (.obsidian/types.json) ───────────────

/** Obsidian's persisted property types. */
export type ObsidianPropertyType =
	| "text"
	| "multitext"
	| "number"
	| "checkbox"
	| "date"
	| "datetime"
	| "tags"
	| "aliases"
	| "cssclasses";

export const OBSIDIAN_PROPERTY_TYPES: readonly ObsidianPropertyType[] = [
	"text",
	"multitext",
	"number",
	"checkbox",
	"date",
	"datetime",
	"tags",
	"aliases",
	"cssclasses",
];

export function kindToObsidianType(key: string, kind: FrontmatterFieldKind): ObsidianPropertyType {
	const lower = key.toLowerCase();
	if (lower === "aliases" || lower === "alias") return "aliases";
	if (lower === "cssclasses" || lower === "cssclass") return "cssclasses";
	switch (kind) {
		case "tags":
			return "tags";
		case "list":
			return "multitext";
		case "number":
			return "number";
		case "checkbox":
			return "checkbox";
		case "date":
			return "date";
		case "datetime":
			return "datetime";
		default:
			return "text";
	}
}

export function obsidianTypeToKind(type: ObsidianPropertyType): FrontmatterFieldKind {
	switch (type) {
		case "tags":
		case "aliases":
		case "cssclasses":
			return "tags";
		case "multitext":
			return "list";
		case "number":
			return "number";
		case "checkbox":
			return "checkbox";
		case "date":
			return "date";
		case "datetime":
			return "datetime";
		default:
			return "text";
	}
}

/** Parse `.obsidian/types.json`; unknown shapes yield an empty registry, never a throw. */
export function parseTypesJson(text: string): Record<string, ObsidianPropertyType> {
	try {
		const data = JSON.parse(text) as { types?: unknown };
		if (!data || typeof data !== "object" || !data.types || typeof data.types !== "object") return {};
		const out: Record<string, ObsidianPropertyType> = {};
		for (const [key, value] of Object.entries(data.types as Record<string, unknown>)) {
			if (typeof value === "string" && (OBSIDIAN_PROPERTY_TYPES as readonly string[]).includes(value)) {
				out[key] = value as ObsidianPropertyType;
			}
		}
		return out;
	} catch {
		return {};
	}
}

/**
 * Serialise the registry back to Obsidian's shape, preserving unrelated
 * top-level keys from the existing file so Flint never eats Obsidian config.
 */
export function serializeTypesJson(
	existingText: string | null,
	types: Readonly<Record<string, ObsidianPropertyType>>,
): string {
	let root: Record<string, unknown> = {};
	if (existingText) {
		try {
			const parsed = JSON.parse(existingText) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) root = parsed as Record<string, unknown>;
		} catch {
			root = {};
		}
	}
	const existing = root.types && typeof root.types === "object" ? root.types : {};
	root.types = { ...existing, ...types };
	return `${JSON.stringify(root, null, 2)}\n`;
}

/**
 * Effective kind for a property: the vault registry wins, except that a
 * value which plainly cannot be that type (e.g. registry says number, the
 * note holds a list) falls back to inference so the value stays editable.
 * That fallback is the per-file override.
 */
export function effectivePropertyKind(
	key: string,
	value: string | readonly string[],
	inferred: FrontmatterFieldKind,
	registry: Readonly<Record<string, ObsidianPropertyType>>,
): FrontmatterFieldKind {
	const registered =
		registry[key] ?? registry[Object.keys(registry).find((k) => k.toLowerCase() === key.toLowerCase()) ?? ""];
	if (!registered) return inferred;
	const kind = obsidianTypeToKind(registered);
	if (typeof value !== "string" && kind !== "list" && kind !== "tags") return inferred;
	if (typeof value === "string" && (kind === "list" || kind === "tags") && value.trim() !== "") {
		// A scalar under a list type is Obsidian-normal (single item); keep registry.
		return kind;
	}
	return kind;
}

// ── Transclusion ────────────────────────────────────────────────

export interface TransclusionSlice {
	readonly title: string;
	readonly markdown: string;
	readonly found: boolean;
}

/**
 * Slice a note for `![[Note]]`, `![[Note#Heading]]` (heading section,
 * including sub-headings) or `![[Note#^block]]` (the block paragraph/list).
 * Frontmatter is stripped. Missing heading/block yields `found: false`.
 */
export function sliceTransclusion(
	content: string,
	target: { readonly heading?: string | undefined; readonly blockId?: string | undefined },
): TransclusionSlice {
	const text = toBufferText(content);
	const parsed = parseMarkdownFrontmatter(text);
	const lines = text.split("\n");
	const body = parsed ? lines.slice(parsed.endLine) : lines;
	const title =
		extractOutline(text).find((h) => h.level === 1)?.text ?? target.heading ?? target.blockId ?? "Embedded note";

	if (target.blockId) {
		const marker = new RegExp(`\\s\\^${target.blockId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
		const at = body.findIndex((line) => marker.test(line));
		if (at < 0) return { title, markdown: "", found: false };
		// A block is its paragraph: extend over adjacent non-blank lines that
		// belong to the same list/quote/paragraph, stopping at blank lines and
		// headings. The marker line itself loses the trailing block id.
		let start = at;
		while (start > 0 && body[start - 1]!.trim() && !/^\s{0,3}#{1,6}\s/.test(body[start - 1]!)) {
			// Only extend upwards inside a list or quote, not across paragraphs
			// that merely touch (Obsidian blocks are single paragraphs there).
			if (!/^\s*(?:[-*+]|\d+[.)]|>)/.test(body[start - 1]!) && !/^\s*(?:[-*+]|\d+[.)]|>)/.test(body[start]!)) break;
			start--;
		}
		let end = at;
		while (end + 1 < body.length && body[end + 1]!.trim() && /^\s{2,}/.test(body[end + 1]!)) end++;
		const slice = body
			.slice(start, end + 1)
			.map((line) => line.replace(marker, ""))
			.join("\n")
			.trim();
		return { title, markdown: slice, found: true };
	}

	if (target.heading) {
		const wanted = stripInline(target.heading).toLowerCase();
		let start = -1;
		let level = 0;
		let fence: string | null = null;
		for (let i = 0; i < body.length; i++) {
			const line = body[i]!;
			const fenceMatch = FENCE_RE.exec(line);
			if (fenceMatch) {
				const marker = fenceMatch[1]![0]!;
				fence = fence === null ? marker : fence === marker ? null : fence;
				continue;
			}
			if (fence) continue;
			const atx = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
			if (!atx) continue;
			const lvl = atx[1]!.length;
			if (start < 0) {
				if (stripInline(atx[2]!).toLowerCase() === wanted) {
					start = i;
					level = lvl;
				}
			} else if (lvl <= level) {
				return { title: target.heading, markdown: body.slice(start, i).join("\n").trim(), found: true };
			}
		}
		if (start < 0) return { title, markdown: "", found: false };
		return { title: target.heading, markdown: body.slice(start).join("\n").trim(), found: true };
	}

	return { title, markdown: body.join("\n").trim(), found: true };
}

// ── Footnotes ───────────────────────────────────────────────────

export interface FootnoteDefinition {
	readonly id: string;
	/** 1-based line of the definition. */
	readonly line: number;
	readonly text: string;
}

/** All `[^id]: …` definitions, including indented continuation lines. */
export function footnoteDefinitions(content: string): Map<string, FootnoteDefinition> {
	const lines = toBufferText(content).split("\n");
	const out = new Map<string, FootnoteDefinition>();
	let fence: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const fenceMatch = FENCE_RE.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1]![0]!;
			fence = fence === null ? marker : fence === marker ? null : fence;
			continue;
		}
		if (fence) continue;
		const match = /^\[\^([^\][\s]+)\]:\s?(.*)$/.exec(line);
		if (!match) continue;
		const parts = [match[2]!];
		let j = i + 1;
		while (j < lines.length && (/^\s{2,}\S/.test(lines[j]!) || lines[j]!.trim() === "")) {
			if (lines[j]!.trim()) parts.push(lines[j]!.trim());
			j++;
			if (j < lines.length && lines[j - 1]!.trim() === "" && !/^\s{2,}\S/.test(lines[j]!)) break;
		}
		if (!out.has(match[1]!)) out.set(match[1]!, { id: match[1]!, line: i + 1, text: parts.join(" ").trim() });
	}
	return out;
}

// ── Callouts ────────────────────────────────────────────────────

export interface CalloutStyle {
	readonly icon: string;
	/** Palette slot 0–11 (see live-preview theme) or a semantic kind name. */
	readonly hue: number;
}

const BUILTIN_CALLOUTS: Readonly<Record<string, CalloutStyle>> = {
	note: { icon: "info", hue: 0 },
	info: { icon: "info", hue: 0 },
	todo: { icon: "check", hue: 0 },
	abstract: { icon: "abstract", hue: 1 },
	summary: { icon: "abstract", hue: 1 },
	tldr: { icon: "abstract", hue: 1 },
	tip: { icon: "tip", hue: 2 },
	hint: { icon: "tip", hue: 2 },
	success: { icon: "success", hue: 2 },
	check: { icon: "success", hue: 2 },
	done: { icon: "success", hue: 2 },
	important: { icon: "important", hue: 3 },
	example: { icon: "example", hue: 3 },
	question: { icon: "question", hue: 4 },
	help: { icon: "question", hue: 4 },
	faq: { icon: "question", hue: 4 },
	warning: { icon: "warning", hue: 5 },
	caution: { icon: "warning", hue: 5 },
	attention: { icon: "warning", hue: 5 },
	danger: { icon: "danger", hue: 6 },
	error: { icon: "danger", hue: 6 },
	bug: { icon: "bug", hue: 6 },
	fail: { icon: "failure", hue: 6 },
	failure: { icon: "failure", hue: 6 },
	quote: { icon: "quote", hue: 7 },
	cite: { icon: "quote", hue: 7 },
};

export const CALLOUT_ICON_NAMES = [
	"info",
	"tip",
	"important",
	"warning",
	"danger",
	"check",
	"success",
	"question",
	"bug",
	"example",
	"quote",
	"abstract",
	"failure",
] as const;

/**
 * Parse the custom-callouts preference: JSON object mapping a callout type
 * to `{ "icon": "bug", "hue": 6 }` (hue 0–11). Invalid entries are dropped.
 */
export function parseCustomCallouts(json: string): Record<string, CalloutStyle> {
	if (!json.trim()) return {};
	try {
		const data = JSON.parse(json) as unknown;
		if (!data || typeof data !== "object" || Array.isArray(data)) return {};
		const out: Record<string, CalloutStyle> = {};
		for (const [type, raw] of Object.entries(data as Record<string, unknown>)) {
			if (!/^[A-Za-z0-9_-]+$/.test(type) || !raw || typeof raw !== "object") continue;
			const value = raw as { icon?: unknown; hue?: unknown };
			const icon =
				typeof value.icon === "string" && (CALLOUT_ICON_NAMES as readonly string[]).includes(value.icon)
					? value.icon
					: "info";
			const hue =
				typeof value.hue === "number" && Number.isFinite(value.hue)
					? Math.max(0, Math.min(11, Math.round(value.hue)))
					: hashHue(type);
			out[type.toLowerCase()] = { icon, hue };
		}
		return out;
	} catch {
		return {};
	}
}

function hashHue(type: string): number {
	let hash = 0;
	for (const ch of type.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
	return hash % 12;
}

/** Style for any callout type: custom preference, then built-in, then a stable hash hue. */
export function calloutStyle(type: string, custom: Readonly<Record<string, CalloutStyle>> = {}): CalloutStyle {
	const lower = type.toLowerCase();
	return custom[lower] ?? BUILTIN_CALLOUTS[lower] ?? { icon: "info", hue: hashHue(lower) };
}

// ── Templates ───────────────────────────────────────────────────

export interface TemplateContext {
	readonly title: string;
	readonly date: Date;
}

/**
 * Obsidian core-template variables: `{{title}}`, `{{date}}`, `{{time}}`,
 * `{{date:FORMAT}}` / `{{time:FORMAT}}` with Moment-style tokens
 * (YYYY MM DD HH mm ss). Unknown variables are left untouched.
 */
export function renderTemplate(template: string, context: TemplateContext): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const format = (pattern: string) =>
		pattern.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => {
			switch (token) {
				case "YYYY":
					return String(context.date.getFullYear());
				case "MM":
					return pad(context.date.getMonth() + 1);
				case "DD":
					return pad(context.date.getDate());
				case "HH":
					return pad(context.date.getHours());
				case "mm":
					return pad(context.date.getMinutes());
				default:
					return pad(context.date.getSeconds());
			}
		});
	return template.replace(/\{\{\s*(title|date|time)(?::([^}]+))?\s*\}\}/g, (_m, name: string, pattern?: string) => {
		if (name === "title") return context.title;
		if (pattern) return format(pattern.trim());
		return name === "date" ? format("YYYY-MM-DD") : format("HH:mm");
	});
}
