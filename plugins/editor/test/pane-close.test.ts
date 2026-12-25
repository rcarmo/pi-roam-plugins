import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { closableSidePaneIds } from "../../../shared/pane-close/pane-close.ts";

const part = "rcarmo.test.pane";
const prefix = `side:${part}`;
const view = (pane: string, closable = true) => ({ pane: pane as PaneId, closable });

test("returns closable tabs for a part in area order, including the bare tab and descendants", () => {
	const bare = view(prefix);
	const descendant = view(`${prefix}/one/two`);
	const undecodable = view(`${prefix}/%ZZ`);
	const views = [
		view(`${prefix}similar`),
		bare,
		view(`${prefix}similar/one`),
		view("side:rcarmo.other.pane/one"),
		view(`${prefix}/locked`, false),
		descendant,
		undecodable,
	];
	// An untargeted close does not depend on route parsing.
	assert.deepEqual(closableSidePaneIds(views, part), [bare.pane, descendant.pane, undecodable.pane]);
});

test("passes only eligible descendant routes to the predicate, splitting before decoding", () => {
	const match = view(`${prefix}/folder%2Fname/literal%252Ftext`);
	const similar = view(`${prefix}/folder%2Fname/literal%252Ftextx`);
	const calls: (readonly string[])[] = [];
	const views = [
		view(prefix),
		view(`${prefix}-similar/folder%2Fname/literal%252Ftext`),
		view(`${prefix}/%E0%A4%A`),
		view(`${prefix}/locked`, false),
		view(`${prefix}/invalid`),
		similar,
		match,
	];
	const ids = closableSidePaneIds(views, part, (piece) => {
		calls.push(piece);
		if (piece[0] === "invalid") throw new Error("Rejected by route parser");
		return piece[0] === "folder/name" && piece[1] === "literal%2Ftext";
	});
	assert.deepEqual(calls, [["invalid"], ["folder/name", "literal%2Ftextx"], ["folder/name", "literal%2Ftext"]]);
	assert.deepEqual(ids, [match.pane]);
});
