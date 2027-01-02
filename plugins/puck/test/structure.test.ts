import assert from "node:assert/strict";
import { it } from "node:test";
import { apply, emptyDesign, encode, findNode, MAX_NODES, MAX_OPS, type Operation, type Patch } from "../model.ts";
import { applyStructure } from "../structure.ts";

const board = "board-1";
function sample(layout: "free" | "row" | "column" | "grid" = "free", wrap = false) {
	return apply(emptyDesign("Atomic fixture"), [
		{ op: "add", board, id: "parent", block: "Frame", patch: { layout, wrap, gap: 9, align: "center", padding: 5 } },
		{
			op: "add",
			board,
			parent: "parent",
			id: "alpha",
			block: "Text",
			patch: { x: -12, y: 17, width: 40, height: 25 },
		},
		{
			op: "add",
			board,
			parent: "parent",
			id: "beta",
			block: "Rectangle",
			patch: { x: 46, y: 5, width: 80, height: 35 },
		},
		{
			op: "add",
			board,
			parent: "parent",
			id: "gamma",
			block: "Text",
			patch: { x: 28, y: 45, width: 50, height: 15 },
		},
	]);
}
const group = { kind: "group", board, nodes: ["beta", "alpha"], id: "group", name: "Fixture group" } as const;
const get = (design: ReturnType<typeof sample>, id: string) => findNode(design.artboards[0]!, id).node;

it("groups consecutive free layers without changing world geometry, then ungroups without changing v1 bytes", () => {
	const initial = sample();
	const before = encode(initial);
	const grouped = applyStructure(initial, group);
	assert.deepEqual(grouped.selection, [{ board, node: "group" }]);
	const frame = get(grouped.design, "group");
	assert.equal(frame.type, "Frame");
	assert.equal(frame.props.x, -12);
	assert.equal(frame.props.y, 5);
	assert.equal(frame.props.width, 138);
	assert.equal(frame.props.height, 37);
	assert.equal(frame.props.padding, 0);
	assert.deepEqual(
		frame.props.children?.map(({ props }) => [props.id, props.x, props.y]),
		[
			["alpha", 0, 12],
			["beta", 58, 0],
		],
	);
	const restored = applyStructure(grouped.design, { kind: "ungroup", board, node: "group" });
	assert.equal(restored.content, before);
	assert.deepEqual(restored.selection, [
		{ board, node: "alpha" },
		{ board, node: "beta" },
	]);
	assert.equal(encode(initial), before);
});

it("preserves unwrapped row and column arrangements; refuses grid, wrap, gaps in selection, or painted groups", () => {
	for (const [mode, width, height] of [
		["row", 129, 35],
		["column", 80, 69],
	] as const) {
		const initial = sample(mode);
		const next = applyStructure(initial, group).design;
		assert.deepEqual(
			get(next, "parent").props.children?.map(({ props }) => props.id),
			["group", "gamma"],
		);
		const frame = get(next, "group");
		assert.equal(frame.props.layout, mode);
		assert.equal(frame.props.width, width);
		assert.equal(frame.props.height, height);
		assert.equal(frame.props.align, "center");
		assert.equal(applyStructure(next, { kind: "ungroup", board, node: "group" }).content, encode(initial));
		const painted = apply(next, [{ op: "set", board, node: "group", patch: { fill: "#aaaaaa" } }]);
		assert.throws(() => applyStructure(painted, { kind: "ungroup", board, node: "group" }), /appearance/);
	}
	assert.throws(() => applyStructure(sample("grid"), group), /grid/);
	assert.throws(() => applyStructure(sample("row", true), group), /wrapped/);
	assert.throws(() => applyStructure(sample(), { ...group, nodes: ["alpha", "gamma"] }), /consecutive/);
});

it("validates edits as a single independent draft and checks locked ancestors, cycles and exact destination indices", () => {
	const original = sample();
	const before = encode(original);
	assert.throws(
		() =>
			applyStructure(original, {
				kind: "move",
				board,
				nodes: ["parent"],
				toBoard: board,
				parent: "parent",
				index: 0,
			}),
		/itself/,
	);
	assert.throws(
		() =>
			applyStructure(original, {
				kind: "move",
				board,
				nodes: ["alpha"],
				toBoard: board,
				parent: "parent",
				index: 3,
			}),
		/position/,
	);
	assert.throws(
		() => applyStructure(original, { kind: "patch", board, nodes: ["alpha", "beta"], patch: { width: -1 } }),
		/required layer properties/,
	);
	assert.throws(
		() =>
			applyStructure(original, {
				kind: "patch",
				board,
				nodes: ["alpha"],
				patch: JSON.parse('{"__proto__":{"fill":"#004488"}}') as Patch,
			}),
		/fields/,
	);
	assert.equal(encode(original), before);
	const locked = apply(original, [{ op: "set", board, node: "beta", patch: { locked: true } }]);
	assert.throws(() => applyStructure(locked, group), /Unlock/);
	assert.throws(
		() => applyStructure(locked, { kind: "move", board, nodes: ["parent"], toBoard: board, index: 0 }),
		/Unlock/,
	);
	const moved = applyStructure(original, {
		kind: "move",
		board,
		nodes: ["beta", "alpha"],
		toBoard: board,
		parent: "parent",
		index: 1,
	});
	assert.deepEqual(
		get(moved.design, "parent").props.children?.map(({ props }) => props.id),
		["gamma", "alpha", "beta"],
	);
});

it("groups a large selection without relaxing MAX_OPS or temporarily copying nodes into the design", () => {
	let design = emptyDesign("Large design");
	const ids = Array.from({ length: MAX_NODES }, (_, n) => `item-${n}`);
	for (let start = 0; start < ids.length; start += MAX_OPS) {
		design = apply(
			design,
			ids.slice(start, start + MAX_OPS).map((id): Operation => ({ op: "add", board, id, block: "Text" })),
		);
	}
	assert.throws(() => applyStructure(design, { ...group, nodes: ids }), /count/);
	assert.equal(design.artboards[0]?.data.content.length, MAX_NODES);
	design = apply(design, [{ op: "remove", board, node: ids.at(-1)! }]);
	const grouped = applyStructure(design, { ...group, nodes: ids.slice(0, -1) });
	assert.equal(get(grouped.design, "group").props.children?.length, MAX_NODES - 1);
	assert.throws(
		() =>
			apply(
				design,
				Array.from({ length: MAX_OPS + 1 }, (): Operation => ({ op: "document", name: "Invalid" })),
			),
		/1–32/,
	);
});

it("replaces token uses across board and hidden layers atomically without changing locked content", () => {
	const design = apply(sample(), [
		{ op: "token", name: "old", color: "#99665544" },
		{ op: "token", name: "new", color: "#446688aa" },
		{ op: "set_board", board, patch: { background: "$old" } },
		{ op: "set", board, node: "beta", patch: { fill: "$old", hidden: true, locked: true } },
	]);
	const edit = { kind: "replace-token", from: "old", to: "new" } as const;
	const before = encode(design);
	assert.throws(() => applyStructure(design, edit), /locked/);
	assert.equal(encode(design), before);
	const next = applyStructure(
		apply(design, [{ op: "set", board, node: "beta", patch: { locked: false } }]),
		edit,
	).design;
	assert.equal(next.artboards[0]?.background, "$new");
	assert.equal(get(next, "beta").props.fill, "$new");
	assert.equal(get(next, "beta").props.hidden, true);
	assert.deepEqual(next.tokens, [{ name: "new", color: "#446688aa" }]);
});
