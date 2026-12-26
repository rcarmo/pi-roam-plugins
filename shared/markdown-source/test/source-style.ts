import assert from "node:assert/strict";
import { EditorView } from "@codemirror/view";

// jsdom does not apply the adopted stylesheets inside the editor's shadow root.
export function assertSourceStyle(view: EditorView, text: string, property: string, value: string) {
	const styleRules = view.state.facet(EditorView.styleModule).flatMap((module) => module.getRules().split("\n"));
	const spans = [...view.contentDOM.querySelectorAll("span")].filter((span) => span.textContent?.includes(text));
	assert.ok(
		spans.some((span) => {
			const lastRule = styleRules.findLast((rule) => {
				const [selector, declarations] = rule.split(" {");
				return (
					selector?.startsWith(".") &&
					span.classList.contains(selector.slice(1)) &&
					declarations?.split("; ").some((declaration) => declaration.startsWith(`${property}:`))
				);
			});
			return lastRule?.includes(`${property}: ${value};`);
		}),
		`styles ${text} with ${property}: ${value}`,
	);
}
