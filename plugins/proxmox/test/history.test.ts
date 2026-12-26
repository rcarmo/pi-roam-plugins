import assert from "node:assert/strict";
import { it } from "node:test";
import { nearestBucket } from "../../../shared/sparkline/path.ts";
import { buildHistory } from "../history.ts";

it("keeps the whole window including zeroes, breaks at missing timestamps and refuses invalid denominators", () => {
	const points = Array.from({ length: 60 }, (_, i) => ({
		time: 60 * (i + 1),
		cpu: i ? 0 : 1,
		memused: 4,
		memtotal: i ? 8 : 4,
		rootused: 1,
		roottotal: 0,
	}));
	points.splice(8, 1);
	const result = buildHistory([null, ...points.reverse(), { time: 3660, cpu: NaN }, { time: 3720, cpu: null }], false);
	assert.equal(result.last, 3600);
	assert.equal(result.end, 3720);
	assert.equal(result.step, 60);
	const [cpu, ram, disk] = result.usage;
	assert.equal(cpu?.peak, 1);
	assert.equal(cpu?.mean, 1 / 59);
	assert.equal(cpu?.path.match(/M /g)?.length, 2);
	assert.equal(result.times[8], 540);
	assert.equal(cpu?.values[8], null);
	assert.equal(nearestBucket(result.times, (540 - result.first) / (result.end - result.first)), 8);
	assert.equal(ram?.mean, 30 / 59);
	assert.equal(disk?.mean, null);
	assert.equal(disk?.path, "");
});

it("keeps paired guest rates on one scale and never extrapolates one sample across the window", () => {
	const r = buildHistory([{ time: 60, mem: 5, maxmem: 10, diskread: 0, diskwrite: 1234, cpu: 0 }], true);
	assert.equal(r.usage[1]?.peak, 0.5);
	assert.equal(r.extra[0]?.max, 1234);
	assert.equal(r.extra[0]?.mean, 0);
	assert.doesNotMatch(r.usage[0]!.path, /L 160/);
	assert.equal(buildHistory([{ time: 60, cpu: null }], false).last, 0);
});
