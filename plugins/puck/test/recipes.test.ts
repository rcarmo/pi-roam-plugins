import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { assertPuckCoverage } from "../../../scripts/lib/puck-inventory.ts";
import { Operations } from "../contract.ts";
import { renderHtml, snapshotEntries } from "../export.ts";
import { apply, decode, emptyDesign, encode, findNode, MAX_OPS } from "../model.ts";
import { RECIPE_IDS, recipeOperations } from "../recipes.ts";

it("keeps every shared runtime source and Elyx control classified in the catalogue", async () => {
	await assertPuckCoverage(fileURLToPath(new URL("../../../", import.meta.url)), RECIPE_IDS);
});

for (const recipe of RECIPE_IDS) {
	it(`${recipe} expands to a bounded editable design, keeps independent children, and has offline HTML`, () => {
		const board = "board-1",
			id = "recipe";
		const operations = recipeOperations(recipe, { board, id, x: 24, y: 24 });
		assert.deepEqual(operations, recipeOperations(recipe, { board, id, x: 24, y: 24 }));
		assert.ok(operations.length >= 2 && operations.length <= MAX_OPS);
		assert.equal(checkValue(Operations, operations), undefined);
		const initial = apply(emptyDesign("Recipe test"), operations);
		const child = operations[1]!.id;
		const edited = apply(initial, [
			{ op: "set", board, node: child, patch: { name: "Independent edit", hidden: true } },
			{ op: "duplicate", board, node: id, id: "copy" },
		]);
		const reopened = decode(encode(edited));
		assert.equal(findNode(reopened.artboards[0]!, child).node.props.name, "Independent edit");
		assert.equal(findNode(initial.artboards[0]!, child).node.props.hidden, undefined);
		assert.equal(snapshotEntries(reopened, board, id).length, operations.length);
		assert.equal(snapshotEntries(reopened, board, "copy").length, operations.length);
		const html = renderHtml(reopened);
		assert.match(html, /default-src 'none'/);
		assert.doesNotMatch(html, /<script|<form|<iframe|<link|<img[^>]+src="https?:/);
		assert.doesNotMatch(html, new RegExp(`data-puck-node="${child}"`), "hidden content stays out of export");
	});
}
