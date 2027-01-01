import type { Budget } from "@earendil-works/pi-roam/v1/worker/mentions";
import type { DiagramInspection } from "./contract.ts";

/** A bounded outline: no cells, XML, labels, links, images or private drafts. */
export function diagramMention(inspection: DiagramInspection, budget: Budget) {
	const { pages, revision } = inspection;
	const count = pages.reduce(
		(sum, page) => ({ nodes: sum.nodes + page.nodeCount, edges: sum.edges + page.edgeCount }),
		{ nodes: 0, edges: 0 },
	);
	const lines = [
		`Revision: ${revision}; pages: ${pages.length}; nodes: ${count.nodes}; edges: ${count.edges}.`,
		...pages.map((page, index) => `Page ${index + 1}: ${page.nodeCount} nodes, ${page.edgeCount} edges.`),
	];
	const kept: string[] = [];
	let remaining = Math.min(budget.bytes, 4096);
	for (const line of lines) {
		const size = line.length + Number(kept.length > 0);
		if (kept.length >= budget.lines || size > remaining) break;
		remaining -= size;
		kept.push(line);
	}
	return {
		kind: "expanded" as const,
		content: kept.length ? [{ type: "text" as const, text: kept.join("\n") }] : [],
		...(kept.length < lines.length
			? { cut: "Diagram summary truncated; use rcarmo__drawio__diagram__inspect." }
			: {}),
	};
}
