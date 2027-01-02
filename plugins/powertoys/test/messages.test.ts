import assert from "node:assert/strict";
import { it } from "node:test";
import { messages } from "../messages.ts";

it("uses exact, plural-aware timing counts and omits the subagent count at zero", () => {
	const t = messages.in(undefined);
	assert.equal(t("timingSummary", 1, 1, 1, 1), "1 turn · 1 call · 1 tool · 1 subagent");
	assert.equal(t("timingSummary", 0, 0, 0, 0), "0 turns · 0 calls · 0 tools");
	assert.equal(t("timingSummary", 2, 13, 15, 3), "2 turns · 13 calls · 15 tools · 3 subagents");
});
