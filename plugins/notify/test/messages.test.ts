import assert from "node:assert/strict";
import { it } from "node:test";
import { messages } from "../messages.ts";

it("uses the exact counts and pluralises notifications and active channels independently", () => {
	const t = messages.in(undefined);
	assert.equal(t("viewerSummary", 1, 0), "1 notification · 0 channels active");
	assert.equal(t("viewerSummary", 12, 1), "12 notifications · 1 channel active");
});
