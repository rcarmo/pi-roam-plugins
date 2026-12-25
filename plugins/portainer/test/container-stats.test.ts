import assert from "node:assert/strict";
import { it } from "node:test";
import { readContainerStats } from "../container-stats.ts";

it("normalises Docker stats with per-core CPU, working-set memory and cumulative counters", () => {
	const data = readContainerStats({
		read: "2026-12-25T18:00:00.123456789Z",
		cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 300, online_cpus: 4 },
		precpu_stats: { cpu_usage: { total_usage: 150 }, system_cpu_usage: 200 },
		memory_stats: { usage: 120, limit: 512, stats: { inactive_file: 20 } },
		networks: { eth0: { rx_bytes: 0, tx_bytes: 20 }, eth1: { rx_bytes: 5, tx_bytes: 30 } },
		blkio_stats: {
			io_service_bytes_recursive: [
				{ op: "Read", value: 100 },
				{ op: "read", value: 20 },
				{ op: "Write", value: 0 },
				{ op: "Total", value: 120 },
			],
		},
	});
	assert.deepEqual(data, {
		at: Date.parse("2026-12-25T18:00:00.123Z"),
		cpuRatio: 2,
		memoryBytes: 100,
		memoryLimit: 512,
		netInBytes: 5,
		netOutBytes: 50,
		diskReadBytes: 120,
		diskWriteBytes: 0,
	});
});

it("does not present missing, reset or partial counters as zero", () => {
	const data = readContainerStats({
		read: "0001-01-01T00:00:00Z",
		cpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 300, online_cpus: 4 },
		precpu_stats: { cpu_usage: { total_usage: 150 }, system_cpu_usage: 200 },
		memory_stats: { usage: 0, limit: 0 },
		networks: { eth0: { rx_bytes: 0, tx_bytes: 20 }, eth1: { tx_bytes: 0 } },
	});
	assert.deepEqual(data, {
		at: null,
		cpuRatio: null,
		memoryBytes: 0,
		memoryLimit: null,
		netInBytes: null,
		netOutBytes: 20,
		diskReadBytes: null,
		diskWriteBytes: null,
	});
});
