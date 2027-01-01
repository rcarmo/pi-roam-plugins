import assert from "node:assert/strict";
import { it } from "node:test";
import { sourceMention } from "../mention.worker.ts";

it("bounds revision and source together by bytes and lines without splitting Unicode", () => {
	const view = (bytes: number, lines: number) =>
		sourceMention("🌳a\nsecond", "1", "map__read", { bytes, lines, images: 0 });
	assert.deepEqual(view(999, 0).content, []);
	assert.deepEqual(view(999, 1).content, [{ type: "text", text: "Revision: 1" }]);
	assert.deepEqual(view(15, 3).content, [{ type: "text", text: "Revision: 1\n" }]);
	assert.deepEqual(view(16, 3).content, [{ type: "text", text: "Revision: 1\n🌳" }]);
	assert.match(view(16, 3).cut ?? "", /map__read/);
	assert.equal(view(999, 3).cut, undefined);
});
