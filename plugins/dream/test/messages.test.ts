import assert from "node:assert/strict";
import { it } from "node:test";
import { messages } from "../messages.ts";

it("uses the exact index counts and pluralises files and chunks independently", () => {
	const t = messages.in(undefined);
	assert.equal(t("indexCoverage", 1, 0), "1 file · 0 chunks");
	assert.equal(t("indexCoverage", 12, 1), "12 files · 1 chunk");
});
