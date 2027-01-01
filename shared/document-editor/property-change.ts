import { parseMarkdownFrontmatter } from "../markdown-properties/frontmatter.ts";
import { applyFrontmatterEdit, type FrontmatterEdit } from "../markdown-properties/frontmatter-edit.ts";

/** Compare only the property region, so concurrent edits in the body do not block a property form. */
export function propertyPrefixOf(markdown: string): string {
	const parsed = parseMarkdownFrontmatter(markdown);
	return parsed ? markdown.slice(0, markdown.length - parsed.body.length) : "";
}

/** A blocked form stays a private draft until access or its original property region is restored. */
export function documentPropertyIssue(markdown: string, expectedPrefix: string, writable: boolean) {
	if (!writable) return "read-only";
	return propertyPrefixOf(markdown) === expectedPrefix ? undefined : "stale";
}

const low = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** A small, surrogate-safe change against the *current* shared text, confined to its YAML prefix. */
export function documentPropertyChange(markdown: string, expectedPrefix: string, edit: FrontmatterEdit) {
	if (documentPropertyIssue(markdown, expectedPrefix, true)) return { kind: "stale" } as const;
	const result = applyFrontmatterEdit(markdown, edit);
	if (!result.ok) return { kind: "invalid" } as const;
	if (result.markdown === markdown) return { kind: "same" } as const;
	const next = result.markdown;
	let from = 0;
	const max = Math.min(expectedPrefix.length, next.length);
	while (from < max && markdown[from] === next[from]) from++;
	if (from > 0 && (low(markdown.charCodeAt(from)) || low(next.charCodeAt(from)))) from--;
	let to = markdown.length;
	let end = next.length;
	while (to > from && end > from && markdown[to - 1] === next[end - 1]) {
		to--;
		end--;
	}
	if (low(markdown.charCodeAt(to)) || low(next.charCodeAt(end))) {
		to++;
		end++;
	}
	if (to > expectedPrefix.length) return { kind: "invalid" } as const;
	return { kind: "change", changes: { from, to, insert: next.slice(from, end) } } as const;
}
