/** Test just the inserted and removed subtrees, without walking the unchanged document. */
export function changesSubtree(record: MutationRecord, selector: string): boolean {
	if (record.type !== "childList") return false;
	for (const nodes of [record.addedNodes, record.removedNodes]) {
		for (const node of nodes) {
			if (!(node instanceof Element)) continue;
			if (node.matches(selector) || (node.childElementCount > 0 && node.querySelector(selector))) return true;
		}
	}
	return false;
}
