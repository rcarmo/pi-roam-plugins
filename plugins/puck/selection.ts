import { type Design, isContainer, lookup, type Pick } from "./model.ts";

export type LayerSelection = {
	readonly items: readonly Pick[];
	readonly primary?: Pick;
	readonly anchor?: Pick;
	readonly scope?: Pick;
};
export type SelectLayers = (pick: Pick, mode?: "only" | "toggle" | "range", order?: readonly Pick[]) => void;
export const sameLayer = (a: Pick | undefined, b: Pick | undefined) => a?.board === b?.board && a?.node === b?.node;

export function selectLayers(
	current: LayerSelection,
	pick: Pick,
	mode = "only",
	order: readonly Pick[] = [],
): LayerSelection {
	if (mode === "toggle" && pick.node && current.primary?.node && current.primary.board === pick.board) {
		if (current.items.some((entry) => sameLayer(entry, pick))) {
			const items = current.items.filter((entry) => !sameLayer(entry, pick));
			if (!items.length)
				return { ...current, items: [{ board: pick.board }], primary: { board: pick.board }, anchor: pick };
			const primary = sameLayer(current.primary, pick) ? items.at(-1) : current.primary;
			return { ...current, items, primary, anchor: pick };
		}
		return { ...current, items: [...current.items, pick], primary: pick, anchor: pick };
	}
	if (mode === "range" && pick.node && current.anchor?.node && current.anchor.board === pick.board) {
		const from = order.findIndex((entry) => sameLayer(entry, current.anchor));
		const to = order.findIndex((entry) => sameLayer(entry, pick));
		if (from >= 0 && to >= 0) {
			const items = order
				.slice(Math.min(from, to), Math.max(from, to) + 1)
				.filter((entry) => entry.board === pick.board && entry.node);
			return { ...current, items, primary: pick };
		}
	}
	return {
		items: [pick],
		primary: pick,
		anchor: pick,
		...(current.scope?.board === pick.board ? { scope: current.scope } : {}),
	};
}

export function liveSelection(design: Design, selection: LayerSelection): LayerSelection {
	const exists = (target: Pick | undefined): target is Pick => {
		if (!target) return false;
		const board = design.artboards.find(({ id }) => id === target.board);
		return !!board && (!target.node || !!lookup(board.data.content, target.node));
	};
	const items = selection.items.filter(exists);
	const primary = exists(selection.primary)
		? selection.primary
		: (items.at(-1) ?? {
				board: design.artboards.find(({ id }) => id === selection.primary?.board)?.id ?? design.artboards[0]!.id,
			});
	return {
		items: items.length ? items : [primary],
		primary,
		anchor: exists(selection.anchor) ? selection.anchor : primary,
		...(scopeContains(design, selection.scope, primary) ? { scope: selection.scope } : {}),
	};
}

/** Keep an old drilled scope only when the new primary still belongs to that container. */
function scopeContains(design: Design, scope: Pick | undefined, primary: Pick) {
	if (!scope?.node || scope.board !== primary.board || !primary.node) return false;
	const board = design.artboards.find(({ id }) => id === scope.board);
	const node = board && lookup(board.data.content, scope.node)?.node;
	return (
		!!node &&
		isContainer(node.type) &&
		!node.props.hidden &&
		(scope.node === primary.node || !!lookup(node.props.children ?? [], primary.node))
	);
}

/** The same viewport click may select a group or its direct child depending on the current drill scope. */
export function scopedHit(design: Design, raw: Pick, scope: Pick | undefined): Pick | undefined {
	if (!raw.node) return scope ? undefined : raw;
	if (scope && scope.board !== raw.board) return undefined;
	const board = design.artboards.find(({ id }) => id === raw.board);
	if (!board) return undefined;
	let at = lookup(board.data.content, raw.node);
	while (at) {
		if (at.node.props.id === scope?.node) return scope;
		if (at.parent?.props.id === scope?.node) return { board: raw.board, node: at.node.props.id };
		at = at.parent && lookup(board.data.content, at.parent.props.id);
	}
	return undefined;
}
