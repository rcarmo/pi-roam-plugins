import type { Budget, Expanded } from "@earendil-works/pi-roam/v1/worker/mentions";

/** Limit both UTF-8 bytes and lines without emitting a partial Unicode code point. */
export function sourceMention(
	source: string,
	revision: string,
	readTool: string,
	budget: Budget,
): Extract<Expanded, { kind: "expanded" }> {
	const excerpt = `Revision: ${revision}\n${source}`;
	let remaining = Math.max(0, budget.bytes);
	let lines = budget.lines;
	let end = 0;
	for (const char of excerpt) {
		if (lines <= 0 || (char === "\n" && --lines === 0)) break;
		const code = char.codePointAt(0)!;
		remaining -= code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
		if (remaining < 0) break;
		end += char.length;
	}
	return {
		kind: "expanded",
		attributes: [],
		content: end ? [{ type: "text", text: excerpt.slice(0, end) }] : [],
		...(end < excerpt.length ? { cut: `Source truncated; use ${readTool} for the current structure.` } : {}),
	};
}
