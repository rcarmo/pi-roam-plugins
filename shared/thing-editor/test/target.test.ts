import assert from "node:assert/strict";
import { test } from "node:test";
import { DocumentId, type DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { withThingRoute } from "../route.web.ts";
import { decodeThingSpot, encodeThingSpot, selectEditorTarget, thingSpotKey } from "../target.ts";

const spot = { kind: "thing", thing: "doc:/overview%" as DocumentId } as const;
const fileRoute: RouteShape<string | undefined> = {
	parse: (segments) => ({ value: segments.join("/"), inner: [] }),
	format: (value) => (value === undefined ? [] : value.split("/")),
};
const route = withThingRoute<typeof DocumentKind, string | undefined>(fileRoute, DocumentId);

test("preserves file route shape and reserves a single canonical Thing segment", () => {
	for (const segments of [[], [""], ["machine", "notes", "file.md"], ["machine:2:/file.md"]]) {
		assert.deepEqual(route.parse(segments), fileRoute.parse(segments));
	}
	assert.deepEqual(route.format("machine/notes/file.md"), fileRoute.format("machine/notes/file.md"));
	assert.deepEqual(route.format(spot), ["thing~doc%3A%2Foverview%25"]);
	assert.deepEqual(route.parse(route.format(spot)), { value: spot, inner: [] });
	assert.deepEqual(decodeThingSpot<typeof DocumentKind>([encodeThingSpot(spot)], DocumentId), spot);
	assert.equal(thingSpotKey(spot), JSON.stringify(["thing", spot.thing]));
	assert.notEqual(thingSpotKey(spot), encodeThingSpot(spot));
});

test("reserved malformed routes never fall through to the file parser", () => {
	for (const segments of [
		["thing~"],
		["thing~%00"],
		["thing~abc%20def"],
		["thing~%ZZ"],
		["thing~abc", "extra"],
		["thing~a/b"],
		[`thing~${"a".repeat(195)}`],
	]) {
		assert.equal(route.parse(segments), undefined, JSON.stringify(segments));
	}
	assert.throws(() => encodeThingSpot({ kind: "thing", thing: "x".repeat(195) as DocumentId }));
});

test("selects a Thing or a file and rejects conflicting options", () => {
	assert.deepEqual(selectEditorTarget({ thing: "abc" }), { kind: "thing", thing: "abc" });
	assert.deepEqual(selectEditorTarget({ path: "test.md", line: 2, machine: "machine" }), {
		kind: "file",
		path: "test.md",
	});
	assert.deepEqual(selectEditorTarget({}, true), { kind: "none" });
	for (const args of [
		{},
		{ thing: "" },
		{ thing: "abc", path: "test.md" },
		{ thing: "abc", line: 2 },
		{ thing: "abc", machine: "machine" },
	])
		assert.equal(selectEditorTarget(args).kind, "invalid");
});
