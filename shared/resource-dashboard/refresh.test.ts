import { expect, test } from "bun:test";
import { refreshInterval, validRefreshMinutes } from "./refresh.ts";

test("refresh intervals are proportional to the represented window", () => {
	expect(refreshInterval("hour")).toBe(5 * 60_000);
	expect(refreshInterval("day")).toBe(2 * 60 * 60_000);
	expect(refreshInterval("week")).toBe(14 * 60 * 60_000);
	expect(refreshInterval("week", 2)).toBe(2 * 168 * 60_000);
	for (const value of [0, 61, 1.5, NaN, Infinity]) expect(validRefreshMinutes(value)).toBe(false);
	for (const value of [1, 5, 59, 60]) expect(validRefreshMinutes(value)).toBe(true);
});
