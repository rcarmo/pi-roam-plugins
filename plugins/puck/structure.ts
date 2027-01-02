// Local browser transactions only. Agents still submit at most MAX_OPS through the v1 wire contract.
import { layoutOf } from "./layout.ts";
import {
	apply,
	artboard,
	type Box,
	type Design,
	encode,
	findNode,
	isContainer,
	lookup,
	type Node,
	type Patch,
	type Pick,
	patchLayer,
	validate,
	validId,
} from "./model.ts";

export type StructureEdit =
	| { kind: "group"; board: string; nodes: readonly string[]; id: string; name: string }
	| { kind: "duplicate"; board: string; node?: string; id: string }
	| { kind: "remove-board"; board: string }
	| { kind: "reorder-board"; board: string; index: number }
	| { kind: "ungroup"; board: string; node: string }
	| {
			kind: "move";
			board: string;
			nodes: readonly string[];
			toBoard: string;
			parent?: string;
			index: number;
			positions?: Readonly<Record<string, { x: number; y: number }>>;
	  }
	| { kind: "patch"; board: string; nodes: readonly string[]; patch: Patch }
	| { kind: "remove"; board: string; nodes: readonly string[] }
	| { kind: "replace-token"; from: string; to: string };

const refuse = (why: string): never => {
	throw new Error(why);
};
const lockedIn = (node: Node): boolean => !!node.props.locked || !!node.props.children?.some(lockedIn);
function lockedAbove(board: ReturnType<typeof artboard>, node: Node): boolean {
	let at = findNode(board, node.props.id).parent;
	while (at) {
		if (at.props.locked) return true;
		at = findNode(board, at.props.id).parent;
	}
	return false;
}
function siblings(board: ReturnType<typeof artboard>, ids: readonly string[], subtree = true) {
	if (!ids.length || new Set(ids).size !== ids.length) return refuse("Choose distinct layers in the same container.");
	const rows = ids.map((id) => findNode(board, id)).sort((a, b) => a.position - b.position);
	const first = rows[0]!;
	if (rows.some((row) => row.list !== first.list)) return refuse("Choose layers in the same container.");
	if (rows.some(({ node }) => lockedAbove(board, node) || (subtree ? lockedIn(node) : node.props.locked)))
		return refuse("Unlock the affected layers and their containers first.");
	return { rows, nodes: rows.map(({ node }) => node), first, list: first.list };
}
function representableLayout(parent?: Node) {
	const mode = layoutOf(parent?.props);
	if (mode === "grid" || (mode !== "free" && parent?.props.wrap))
		return refuse("Grouping would change a wrapped or grid layout.");
	return mode;
}
function union(nodes: readonly Node[]): Box {
	const x = Math.min(...nodes.map(({ props }) => props.x));
	const y = Math.min(...nodes.map(({ props }) => props.y));
	return {
		x,
		y,
		width: Math.max(...nodes.map(({ props }) => props.x + props.width)) - x,
		height: Math.max(...nodes.map(({ props }) => props.y + props.height)) - y,
	};
}
function flowExtent(nodes: readonly Node[], mode: "row" | "column", gap: number): Box {
	const main = mode === "row" ? "width" : "height";
	const cross = mode === "row" ? "height" : "width";
	return {
		x: nodes[0]!.props.x,
		y: nodes[0]!.props.y,
		[main]: nodes.reduce((total, item) => total + item.props[main], 0) + gap * (nodes.length - 1),
		[cross]: Math.max(...nodes.map(({ props }) => props[cross])),
	} as Box;
}
function neutralFrame(node: Node) {
	const p = node.props;
	return (
		node.type === "Frame" &&
		!p.hidden &&
		!p.fill &&
		!p.ink &&
		!p.border &&
		!p.borderWidth &&
		!p.radius &&
		!p.shadow &&
		!p.padding &&
		!p.fontSize &&
		!p.bold &&
		(p.opacity === undefined || p.opacity === 1)
	);
}
const paintKeys = ["fill", "ink", "border"] as const;

/** Work on one independent draft. Nothing is published unless every edit and the resulting file are valid. */
export function applyStructure(
	design: Design,
	edit: StructureEdit,
): { design: Design; content: string; selection?: Pick[] } {
	if (edit.kind === "duplicate" || edit.kind === "remove-board" || edit.kind === "reorder-board") {
		const original = artboard(design, edit.board);
		const source = edit.kind === "duplicate" && edit.node ? findNode(original, edit.node).node : undefined;
		if (source ? lockedAbove(original, source) || lockedIn(source) : original.data.content.some(lockedIn))
			return refuse("Unlock the affected layers and their containers first.");
		const operation =
			edit.kind === "duplicate"
				? edit.node
					? { op: "duplicate" as const, board: edit.board, node: edit.node, id: edit.id }
					: { op: "duplicate_board" as const, board: edit.board, id: edit.id }
				: edit.kind === "remove-board"
					? { op: "remove_board" as const, board: edit.board }
					: { op: "reorder_board" as const, board: edit.board, index: edit.index };
		const after = apply(design, [operation]);
		const target =
			edit.kind === "duplicate"
				? edit.node
					? { board: edit.board, node: edit.id }
					: { board: edit.id }
				: edit.kind === "remove-board"
					? {
							board: after.artboards[Math.min(design.artboards.indexOf(original), after.artboards.length - 1)]!
								.id,
						}
					: { board: edit.board };
		return { design: after, content: encode(after), selection: [target] };
	}
	const next = structuredClone(design);
	let selection: Pick[] | undefined;
	if (edit.kind === "replace-token") {
		const from = `$${edit.from}`,
			to = `$${edit.to}`;
		if (
			from === to ||
			!next.tokens.some(({ name }) => name === edit.from) ||
			!next.tokens.some(({ name }) => name === edit.to)
		)
			return refuse("Choose a different existing replacement token.");
		for (const board of next.artboards) {
			if (board.background === from) board.background = to;
			const scan = (nodes: Node[], inheritedLocked: boolean) => {
				for (const { props } of nodes) {
					const locked = inheritedLocked || !!props.locked;
					for (const field of paintKeys)
						if (props[field] === from) {
							if (locked) refuse("A locked layer uses this token.");
							props[field] = to;
						}
					if (props.children) scan(props.children, locked);
				}
			};
			scan(board.data.content, false);
		}
		next.tokens = next.tokens.filter(({ name }) => name !== edit.from);
	} else {
		const board = artboard(next, edit.board);
		const picks = (items: readonly Node[], id = board.id) =>
			items.map(({ props }) => ({ board: id, node: props.id }));
		if (edit.kind === "ungroup") {
			const { first, list } = siblings(board, [edit.node]);
			const { node, parent, position } = first;
			const mode = representableLayout(parent);
			const items = node.props.children;
			if (!items?.length || !neutralFrame(node) || layoutOf(node.props) !== mode || node.props.wrap)
				return refuse("Ungrouping would remove layout or appearance. Move the children out instead.");
			const p = node.props;
			if (mode === "free") {
				for (const { props } of items) {
					props.x += p.x;
					props.y += p.y;
				}
			} else {
				if (
					items.some(({ props }) => props.hidden) ||
					(p.gap ?? 0) !== (parent?.props.gap ?? 0) ||
					(p.align ?? "stretch") !== (parent?.props.align ?? "stretch")
				)
					return refuse("Ungrouping would change the flow arrangement.");
				const extent = flowExtent(items, mode, p.gap ?? 0);
				if (extent.width !== p.width || extent.height !== p.height)
					return refuse("Ungrouping would change the flow arrangement.");
			}
			list.splice(position, 1, ...items);
			selection = picks(items);
		} else {
			if (edit.kind === "patch") {
				if (!edit.nodes.length || new Set(edit.nodes).size !== edit.nodes.length)
					return refuse("Choose distinct layers.");
				const nodes = edit.nodes.map((id) => findNode(board, id).node);
				if (nodes.some((node) => node.props.locked || lockedAbove(board, node)))
					return refuse("Unlock the affected layers and their containers first.");
				for (const node of nodes) patchLayer(node, edit.patch);
				selection = picks(nodes);
				validate(next);
				return { design: next, content: encode(next), selection };
			}
			const { first, list, rows, nodes } = siblings(board, edit.nodes);
			if (edit.kind === "group") {
				if (
					nodes.length < 2 ||
					rows.some((row, index) => row.position !== first.position + index || row.node.props.hidden)
				)
					return refuse("Choose at least two visible, consecutive sibling layers.");
				if (!validId(edit.id) || next.artboards.some((b) => b.id === edit.id || lookup(b.data.content, edit.id)))
					return refuse("The group ID is not available.");
				const layout = representableLayout(first.parent);
				const gap = layout === "free" ? 0 : (first.parent?.props.gap ?? 0);
				const box = layout === "free" ? union(nodes) : flowExtent(nodes, layout, gap);
				if (layout === "free")
					for (const { props } of nodes) {
						props.x -= box.x;
						props.y -= box.y;
					}
				const frame: Node = {
					type: "Frame",
					props: {
						id: edit.id,
						name: edit.name,
						...box,
						layout,
						gap,
						padding: 0,
						...(layout !== "free" && first.parent?.props.align ? { align: first.parent.props.align } : {}),
						children: nodes,
					},
				};
				list.splice(first.position, nodes.length, frame);
				selection = picks([frame]);
			} else if (edit.kind === "move") {
				const destination = artboard(next, edit.toBoard);
				const target = edit.parent ? findNode(destination, edit.parent).node : undefined;
				if (target && (!isContainer(target.type) || target.props.locked || lockedAbove(destination, target)))
					return refuse("Choose an unlocked destination container.");
				if (target && nodes.some((node) => node === target || lookup(node.props.children ?? [], target.props.id)))
					return refuse("A layer cannot move into itself or its children.");
				const to = target ? target.props.children! : destination.data.content;
				const afterRemoval = to.length - (to === list ? rows.length : 0);
				if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index > afterRemoval)
					return refuse("The destination position is no longer available.");
				if (layoutOf(target?.props) === "free")
					for (const { props } of nodes) {
						const xy =
							edit.positions && Object.hasOwn(edit.positions, props.id) ? edit.positions[props.id] : undefined;
						if (xy) {
							props.x = xy.x;
							props.y = xy.y;
						}
					}
				for (const row of rows.toReversed()) list.splice(row.position, 1);
				to.splice(edit.index, 0, ...nodes);
				selection = picks(nodes, destination.id);
			} else {
				for (const row of rows.toReversed()) list.splice(row.position, 1);
				const focus = list[Math.min(first.position, list.length - 1)] ?? first.parent;
				selection = focus ? picks([focus]) : [{ board: board.id }];
			}
		}
	}
	validate(next);
	return { design: next, content: encode(next), selection };
}

/** Resolve a visible before/inside/after request against the actual sibling lists, then use the same preflight. */
export function relativeMove(
	design: Design,
	source: { board: string; nodes: readonly string[] },
	target: Pick,
	zone: "before" | "inside" | "after",
): Extract<StructureEdit, { kind: "move" }> {
	const board = artboard(design, target.board);
	const row = target.node ? findNode(board, target.node) : undefined;
	if (!row && zone !== "inside") return refuse("An artboard accepts layers inside it only.");
	if (target.node && source.nodes.includes(target.node))
		return refuse("A selected layer cannot be its own destination.");
	if (zone === "inside" && row && !isContainer(row.node.type))
		return refuse("This layer does not contain other layers.");
	const list = zone === "inside" ? (row?.node.props.children ?? board.data.content) : row!.list;
	const parent = zone === "inside" ? row?.node.props.id : row!.parent?.props.id;
	const boundary = zone === "inside" ? list.length : row!.position + (zone === "after" ? 1 : 0);
	const removedBefore = list.slice(0, boundary).filter(({ props }) => source.nodes.includes(props.id)).length;
	return {
		kind: "move",
		...source,
		toBoard: board.id,
		...(parent ? { parent } : {}),
		index: boundary - removedBefore,
	};
}

export function countTokenUses(design: Design, token: string): number {
	const ref = `$${token}`;
	let count = 0;
	function visit(nodes: readonly Node[]) {
		for (const { props } of nodes) {
			count += paintKeys.filter((key) => props[key] === ref).length;
			if (props.children) visit(props.children);
		}
	}
	for (const board of design.artboards) {
		if (board.background === ref) count++;
		visit(board.data.content);
	}
	return count;
}
