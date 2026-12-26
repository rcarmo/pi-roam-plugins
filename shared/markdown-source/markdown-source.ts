import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags } from "@lezer/highlight";

const highlighting = syntaxHighlighting(
	HighlightStyle.define([
		// Style marks, not the list and quote nodes that cover their entire contents.
		{
			tag: [tags.processingInstruction, tags.contentSeparator, tags.meta],
			color: "var(--semantic-color-text-code-punctuation)",
		},
		{ tag: tags.heading1, color: "var(--semantic-color-text-code-keyword)", fontWeight: "700", fontSize: "1.5em" },
		{ tag: tags.heading2, color: "var(--semantic-color-text-code-keyword)", fontWeight: "650", fontSize: "1.3em" },
		{ tag: tags.heading3, color: "var(--semantic-color-text-code-keyword)", fontWeight: "630", fontSize: "1.15em" },
		{ tag: tags.heading4, color: "var(--semantic-color-text-code-keyword)", fontWeight: "620", fontSize: "1.05em" },
		{
			tag: [tags.heading5, tags.heading6, tags.heading],
			color: "var(--semantic-color-text-code-keyword)",
			fontWeight: "600",
		},
		{ tag: tags.strong, fontWeight: "700" },
		{ tag: tags.emphasis, fontStyle: "italic" },
		{ tag: tags.strikethrough, textDecoration: "line-through", color: "var(--semantic-color-text-secondary)" },
		{ tag: [tags.link, tags.url], color: "var(--semantic-color-text-link)" },
		{ tag: [tags.monospace, tags.string], color: "var(--semantic-color-text-code-string)" },
		{ tag: tags.comment, color: "var(--semantic-color-text-code-comment)", fontStyle: "italic" },
	]),
);

/** Raw Markdown with the Pi palette. Consumers add their own parser rules and decorations. */
export function markdownSource(config: Parameters<typeof markdown>[0] = {}): Extension {
	return [markdown({ base: markdownLanguage, ...config }), highlighting];
}
