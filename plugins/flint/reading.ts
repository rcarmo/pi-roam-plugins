// Transform Obsidian-flavoured Markdown into the CommonMark/GFM subset the
// host Markdown renderer understands, for Flint's Reading mode. The note on
// disk is never changed; this only feeds the renderer.

import { parseMarkdownFrontmatter } from "../../shared/markdown-properties/frontmatter.ts";
import { isImageTarget } from "./obsidian-syntax.ts";

export function toReadingMarkdown(markdown: string): string {
	const parsed = parseMarkdownFrontmatter(markdown);
	let body = markdown;
	if (parsed) {
		const lines = markdown.split("\n");
		body = lines.slice(parsed.endLine).join("\n");
	}
	const out: string[] = [];
	let fence: string | null = null;
	for (const line of body.split("\n")) {
		const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1]![0]!;
			fence = fence === null ? marker : fence === marker ? null : fence;
			out.push(line);
			continue;
		}
		if (fence) {
			out.push(line);
			continue;
		}
		let text = line;
		// Embeds first: images become Markdown images, notes become a callout link.
		text = text.replace(/!\[\[([^\][|]+)(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => {
			const clean = target.trim();
			if (isImageTarget(clean)) {
				const size = alias && /^\d+(?:x\d+)?$/.test(alias.trim()) ? `|${alias.trim()}` : "";
				return `![${size}](${encodeURI(clean)})`;
			}
			const display = alias?.trim() || clean.split("#")[0]!.split("/").at(-1) || clean;
			return `> [!note] [${display}](#flint-wiki:${encodeURIComponent(clean)})`;
		});
		text = text.replace(/\[\[([^\][|]+)(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => {
			const clean = target.trim();
			const display = alias?.trim() || clean.split("#")[0]!.split("/").at(-1) || clean;
			return `[${display}](#flint-wiki:${encodeURIComponent(clean)})`;
		});
		text = text.replace(/%%[^%]*%%/g, "");
		text = text.replace(/==(?=\S)([^=\n]+?)(?<=\S)==/g, "<mark>$1</mark>");
		if (!/^\s{0,3}#{1,6}\s/.test(text)) {
			text = text.replace(/(^|[\s(])#([A-Za-z_][\w/-]*)/g, (_m, lead: string, tag: string) => {
				const clean = tag.replace(/\/+$/, "");
				return `${lead}[#${clean}](#flint-tag:${encodeURIComponent(clean)})`;
			});
		}
		text = text.replace(/\s\^[A-Za-z0-9-]+\s*$/, "");
		out.push(text);
	}
	return out.join("\n");
}
