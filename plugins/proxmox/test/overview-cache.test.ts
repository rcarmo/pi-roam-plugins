import assert from "node:assert/strict";
import { it } from "node:test";
import { retainOverview } from "../overview-cache.ts";

it("discards expired overview rows at the next guarded publication", () => {
	const cache = new Map([
		["unvisited", { expiresAt: 1 }],
		["just expired", { expiresAt: 2 }],
		["still current", { expiresAt: 3 }],
	]);
	retainOverview(cache, "current", { expiresAt: 7 }, 2);
	assert.deepEqual([...cache.keys()], ["still current", "current"]);
});

it("retains at most 128 overviews in publication order even after replacing an old key", () => {
	const cache = new Map<number, { expiresAt: number }>();
	for (let key = 0; key < 128; key++) retainOverview(cache, key, { expiresAt: 5 }, 0);
	const replacement = { expiresAt: 6 };
	retainOverview(cache, 0, replacement, 1);
	retainOverview(cache, 128, { expiresAt: 7 }, 2);
	assert.equal(cache.size, 128);
	assert.equal(cache.get(0), replacement);
	assert.equal(cache.has(1), false);
	assert.equal(cache.keys().next().value, 2);
});
