// JavaScript highlighting for the webhook script editor (the shared `CodeMirrorSource`), in Pi Roam's code palette.

import { javascript } from "@codemirror/lang-javascript";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags } from "@lezer/highlight";

const highlighting = syntaxHighlighting(
	HighlightStyle.define([
		{
			tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.modifier],
			color: "var(--semantic-color-text-code-keyword)",
		},
		{ tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--semantic-color-text-code-string)" },
		{ tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--semantic-color-text-code-number)" },
		{
			tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
			color: "var(--semantic-color-text-code-function)",
		},
		{
			tag: [tags.variableName, tags.propertyName, tags.definition(tags.variableName)],
			color: "var(--semantic-color-text-code-variable)",
		},
		{ tag: [tags.typeName, tags.className], color: "var(--semantic-color-text-code-type)" },
		{ tag: [tags.punctuation, tags.operator, tags.bracket], color: "var(--semantic-color-text-code-punctuation)" },
		{
			tag: [tags.comment, tags.lineComment, tags.blockComment],
			color: "var(--semantic-color-text-code-comment)",
			fontStyle: "italic",
		},
	]),
);

/** JavaScript source with the Pi palette (an async function body: top-level `await` and `return` parse). */
export function scriptSource(): Extension {
	return [javascript(), highlighting];
}
