import assert from "node:assert/strict";
import { it } from "node:test";
import { apply, emptyDesign, encode } from "../model.ts";
import { liveSelection, scopedHit, selectLayers } from "../selection.ts";
import { applyStructure, type StructureEdit } from "../structure.ts";

const board = "board-1";
const outer = { board, node: "outer" };
const inner = { board, node: "inner" };
const leaf = { board, node: "leaf" };
const sample = apply(emptyDesign("Nested"), [
	{ op: "add", board, id: "outer", block: "Frame" },
	{ op: "add", board, id: "inner", block: "Stack", parent: "outer" },
	{ op: "add", board, id: "leaf", block: "Button", parent: "inner" },
	{ op: "new_board", id: "remote" },
]);

it("selects container-first and normalizes scope after leaving a container or changing board", () => {
	assert.deepEqual(scopedHit(sample, leaf, undefined), outer);
	assert.deepEqual(scopedHit(sample, leaf, outer), inner);
	assert.deepEqual(scopedHit(sample, leaf, inner), leaf);
	assert.equal(scopedHit(sample, { board: "remote" }, inner), undefined);
	const scoped = selectLayers({ items: [inner], primary: inner, scope: inner }, leaf);
	assert.deepEqual(liveSelection(sample, scoped).scope, inner);
	for (const toBoard of [board, "remote"]) {
		const moved = applyStructure(sample, { kind: "move", board, nodes: ["leaf"], toBoard, index: 0 });
		const primary = { board: toBoard, node: "leaf" };
		assert.deepEqual(liveSelection(moved.design, { ...scoped, items: [primary], primary }).scope, undefined);
	}
});

it("refuses all structural edits affecting a locked descendant without modifying the original", () => {
	const locked = apply(sample, [{ op: "set", board, node: "leaf", patch: { locked: true } }]);
	const before = encode(locked);
	const edits: StructureEdit[] = [
		{ kind: "remove", board, nodes: ["outer"] },
		{ kind: "remove-board", board },
		{ kind: "duplicate", board, node: "outer", id: "copy" },
		{ kind: "duplicate", board, id: "copy" },
		{ kind: "reorder-board", board, index: 1 },
	];
	for (const edit of edits) assert.throws(() => applyStructure(locked, edit), /Unlock/);
	assert.equal(encode(locked), before);
});
