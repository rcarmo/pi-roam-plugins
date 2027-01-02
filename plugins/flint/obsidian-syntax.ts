// Pure parsers for Obsidian-flavoured Markdown constructs that stock Lezer
// Markdown does not model: wikilinks, embeds, highlights, inline tags,
// footnotes, math, comments and block identifiers. Everything here is
// source-range based; nothing is reserialised, so untouched text round-trips
// byte for byte.

export interface Wikilink {
	readonly from: number;
	readonly to: number;
	readonly embed: boolean;
	/** Target as written, without alias/size: `Folder/Note`, `Note#Heading`, `Note#^block`. */
	readonly target: string;
	/** Note part before `#` (may be empty for same-note heading links). */
	readonly note: string;
	readonly heading: string | undefined;
	readonly blockId: string | undefined;
	readonly alias: string | undefined;
	/** Image dimensions from `![[img.png|300]]` or `![[img.png|300x200]]`. */
	readonly width: number | undefined;
	readonly height: number | undefined;
	readonly display: string;
}

const WIKILINK_RE = /(!)?\[\[([^\][\n|]+)(?:\|([^\][\n]*))?\]\]/g;
const SIZE_RE = /^(\d{1,5})(?:x(\d{1,5}))?$/;

export function parseWikilinks(text: string, offset = 0): Wikilink[] {
	return [...iterateWikilinks(text, offset)];
}

export function* iterateWikilinks(text: string, offset = 0): Generator<Wikilink> {
	for (const match of text.matchAll(WIKILINK_RE)) {
		const embed = match[1] === "!";
		const rawTarget = match[2]!.trim();
		const rawAlias = match[3]?.trim();
		if (!rawTarget) continue;
		let width: number | undefined;
		let height: number | undefined;
		let alias: string | undefined = rawAlias;
		if (embed && rawAlias) {
			const size = SIZE_RE.exec(rawAlias);
			if (size) {
				width = Number(size[1]);
				height = size[2] ? Number(size[2]) : undefined;
				alias = undefined;
			}
		}
		const hash = rawTarget.indexOf("#");
		const note = hash >= 0 ? rawTarget.slice(0, hash) : rawTarget;
		const fragment = hash >= 0 ? rawTarget.slice(hash + 1) : undefined;
		const blockId = fragment?.startsWith("^") ? fragment.slice(1) : undefined;
		const heading = fragment && !blockId ? fragment : undefined;
		const from = offset + match.index;
		yield {
			from,
			to: from + match[0].length,
			embed,
			target: rawTarget,
			note,
			heading,
			blockId,
			alias: alias || undefined,
			width,
			height,
			display: alias || heading || note.split("/").at(-1) || rawTarget,
		};
	}
}

export function isImageTarget(target: string): boolean {
	return /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i.test(target.trim());
}

export interface InlineSpan {
	readonly from: number;
	readonly to: number;
	readonly innerFrom: number;
	readonly innerTo: number;
	readonly text: string;
}

/** `==highlight==` spans on one line of text. */
export function parseHighlights(line: string, offset = 0): InlineSpan[] {
	const out: InlineSpan[] = [];
	for (const match of line.matchAll(/==(?=\S)([^=\n]+?)(?<=\S)==/g)) {
		const from = offset + match.index;
		out.push({
			from,
			to: from + match[0].length,
			innerFrom: from + 2,
			innerTo: from + match[0].length - 2,
			text: match[1]!,
		});
	}
	return out;
}

export interface TagSpan {
	readonly from: number;
	readonly to: number;
	readonly tag: string;
}

// Obsidian tags: #tag, #nested/tag, must contain a non-digit, cannot be a heading.
const TAG_RE = /(^|[\s(])#([A-Za-z_][\w/-]*[A-Za-z0-9_/-]*)/g;

export function parseTags(line: string, offset = 0): TagSpan[] {
	if (/^\s{0,3}#{1,6}\s/.test(line)) return [];
	const out: TagSpan[] = [];
	for (const match of line.matchAll(TAG_RE)) {
		// Markdown link destinations such as [Contents](#heading) are anchors, not tags.
		if (match[1] === "(" && line[match.index - 1] === "]") continue;
		const tag = match[2]!.replace(/\/+$/, "");
		if (!tag || !/[A-Za-z_]/.test(tag)) continue;
		const from = offset + match.index + match[1]!.length;
		out.push({ from, to: from + tag.length + 1, tag });
	}
	return out;
}

export interface FootnoteRef {
	readonly from: number;
	readonly to: number;
	readonly id: string;
	readonly definition: boolean;
}

export function parseFootnoteRefs(line: string, offset = 0): FootnoteRef[] {
	const out: FootnoteRef[] = [];
	for (const match of line.matchAll(/\[\^([^\][\s]+)\](:)?/g)) {
		const from = offset + match.index;
		out.push({ from, to: from + match[0].length, id: match[1]!, definition: match[2] === ":" });
	}
	return out;
}

export interface MathSpan extends InlineSpan {
	readonly display: boolean;
}

/** Inline `$…$` on one line. Block `$$…$$` is handled line-wise by the caller. */
export function parseInlineMath(line: string, offset = 0): MathSpan[] {
	const out: MathSpan[] = [];
	for (const match of line.matchAll(/(?<!\$)\$(?=\S)([^$\n]+?)(?<=\S)\$(?!\$)/g)) {
		const from = offset + match.index;
		out.push({
			from,
			to: from + match[0].length,
			innerFrom: from + 1,
			innerTo: from + match[0].length - 1,
			text: match[1]!,
			display: false,
		});
	}
	return out;
}

/** Obsidian `%%comment%%` spans (single line form). */
export function parseComments(line: string, offset = 0): InlineSpan[] {
	const out: InlineSpan[] = [];
	for (const match of line.matchAll(/%%([^%\n]+)%%/g)) {
		const from = offset + match.index;
		out.push({
			from,
			to: from + match[0].length,
			innerFrom: from + 2,
			innerTo: from + match[0].length - 2,
			text: match[1]!,
		});
	}
	return out;
}

/** Trailing Obsidian block identifier ` ^block-id` at end of a line. */
export function parseBlockId(line: string, offset = 0): { from: number; to: number; id: string } | null {
	const match = /\s\^([A-Za-z0-9-]+)\s*$/.exec(line);
	if (!match) return null;
	return { from: offset + match.index, to: offset + line.length, id: match[1]! };
}

export interface ImageSize {
	readonly width: number | undefined;
	readonly height: number | undefined;
	readonly alt: string;
}

/** Split Obsidian size syntax out of image alt text: `alt|300`, `alt|300x200`, `|300`. */
export function parseImageAltSize(alt: string): ImageSize {
	const bar = alt.lastIndexOf("|");
	if (bar < 0) return { width: undefined, height: undefined, alt };
	const size = SIZE_RE.exec(alt.slice(bar + 1).trim());
	if (!size) return { width: undefined, height: undefined, alt };
	return {
		width: Number(size[1]),
		height: size[2] ? Number(size[2]) : undefined,
		alt: alt.slice(0, bar),
	};
}

export function formatImageAltSize(alt: string, width: number | undefined, height?: number): string {
	if (!width) return alt;
	return `${alt}|${Math.round(width)}${height ? `x${Math.round(height)}` : ""}`;
}

/** Rewrite the size portion of a wikilink embed or Markdown image source span. */
export function withImageSize(source: string, width: number | undefined, height?: number): string {
	const wiki = /^(!\[\[[^\][|]+)(?:\|[^\]]*)?(\]\])$/.exec(source);
	if (wiki) {
		return width
			? `${wiki[1]}|${Math.round(width)}${height ? `x${Math.round(height)}` : ""}${wiki[2]}`
			: `${wiki[1]}${wiki[2]}`;
	}
	const md = /^(!\[)([^\]]*)(\]\([^)]*\))$/.exec(source);
	if (md) {
		const { alt } = parseImageAltSize(md[2]!);
		return `${md[1]}${formatImageAltSize(alt, width, height)}${md[3]}`;
	}
	return source;
}

export const CALLOUT_TYPES = [
	"note",
	"abstract",
	"summary",
	"tldr",
	"info",
	"todo",
	"tip",
	"hint",
	"important",
	"success",
	"check",
	"done",
	"question",
	"help",
	"faq",
	"warning",
	"caution",
	"attention",
	"danger",
	"error",
	"bug",
	"example",
	"quote",
	"cite",
] as const;
