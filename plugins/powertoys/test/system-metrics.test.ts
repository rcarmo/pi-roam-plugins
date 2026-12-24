import assert from "node:assert/strict";
import { it } from "node:test";
import {
	buildNullableSparklinePath,
	buildSparklinePath,
	formatBytesCompact,
	resolveSystemMeterRows,
	type SystemMetricsSnapshot,
} from "../contract.ts";
import {
	CpuMetricsHistory,
	parseDrmFdinfo,
	parseLinuxIoPressure,
	parseLinuxRamMeminfo,
	parseLinuxSwapMeminfo,
	readStorageUsage,
} from "../system-metrics.ts";

it("parses Linux /proc/meminfo RAM, buffer cache, swap, PSI I/O pressure, and DRM fdinfo", () => {
	const meminfo = [
		"MemTotal:       65499408 kB",
		"MemFree:        42673956 kB",
		"MemAvailable:   43463044 kB",
		"Buffers:           64144 kB",
		"Cached:          2818708 kB",
		"SReclaimable:     256000 kB",
		"Shmem:             32000 kB",
		"SwapTotal:       8388608 kB",
		"SwapFree:        6291456 kB",
	].join("\n");

	const ram = parseLinuxRamMeminfo(meminfo);
	assert.ok(ram !== null);
	assert.equal(ram.totalBytes, 65499408 * 1024);
	assert.equal(ram.usedBytes, (65499408 - 43463044) * 1024);
	assert.equal(ram.bufferCacheBytes, (64144 + 2818708 + 256000 - 32000) * 1024);
	assert.equal(ram.percent, 33.6);

	const swap = parseLinuxSwapMeminfo(meminfo);
	assert.ok(swap !== null);
	assert.equal(swap.totalBytes, 8388608 * 1024);
	assert.equal(swap.usedBytes, 2097152 * 1024);
	assert.equal(swap.percent, 25);

	const psi = parseLinuxIoPressure(
		"some avg10=3.25 avg60=1.10 avg300=0.40 total=9000\nfull avg10=0.50 avg60=0.20 avg300=0.05 total=1200\n",
	);
	assert.deepEqual(psi, { somePercent: 3.25, fullPercent: 0.5 });

	const drm = parseDrmFdinfo(
		[
			"pos:\t0",
			"drm-driver:\ti915",
			"drm-client-id:\t42",
			"drm-engine-render:\t125000000 ns",
			"drm-engine-copy:\t5000000 ns",
			"drm-resident-system0:\t4096 KiB",
			"drm-resident-local0:\t128 MiB",
		].join("\n"),
	);
	assert.ok(drm !== null);
	assert.equal(drm.clientId, "42");
	assert.equal(drm.engineNs.render, 125_000_000);
	assert.equal(drm.residentBytes, 4096 * 1024 + 128 * 1024 * 1024);

	const storage = readStorageUsage("/fake", () => ({
		bsize: 4096n,
		frsize: 4096n,
		blocks: 100_000_000n,
		bavail: 45_000_000n,
	}));
	assert.deepEqual(storage, {
		availableBytes: 45_000_000 * 4096,
		totalBytes: 100_000_000 * 4096,
	});
});

it("samples CPU deltas only while demand is renewed and stops once idle", () => {
	let nowMs = 1_000;
	const scheduled: Array<() => void> = [];
	const readings = [
		{ idle: 1000, total: 2000 },
		{ idle: 1150, total: 2200 }, // delta idle=150, total=200 => 25% busy
		{ idle: 1200, total: 2400 }, // delta idle=50, total=200 => 75% busy
	];
	let idx = 0;

	const cpu = new CpuMetricsHistory(2000, 8, () => readings[Math.min(idx++, readings.length - 1)]!, {
		now: () => nowMs,
		schedule: (cb) => scheduled.push(cb),
	});

	cpu.renew();
	assert.deepEqual(cpu.peek(), { cpuPercent: null, cpuSeries: [] });
	assert.equal(scheduled.length, 1);

	nowMs = 3_000;
	scheduled.shift()!();
	assert.deepEqual(cpu.peek(), { cpuPercent: 25, cpuSeries: [25] });

	nowMs = 5_000;
	scheduled.shift()!();
	assert.deepEqual(cpu.peek(), { cpuPercent: 75, cpuSeries: [25, 75] });

	// Let demand expire completely.
	nowMs = 50_000;
	assert.deepEqual(cpu.peek(), { cpuPercent: null, cpuSeries: [] });
});

it("formats compact bytes, sparklines, and resolved meter rows cleanly", () => {
	assert.equal(formatBytesCompact(0), "0B");
	assert.equal(formatBytesCompact(512), "512B");
	assert.equal(formatBytesCompact(420 * 1024 * 1024), "420M");
	assert.equal(formatBytesCompact(62.4 * 1024 * 1024 * 1024), "62G");

	assert.match(buildSparklinePath([10, 50, 90], 56, 14, { min: 0, max: 100 }), /^M 0\.00 .* L 28\.00 .* L 56\.00 /);
	assert.match(buildNullableSparklinePath([20, null, 80, 90], 56, 14, { min: 0, max: 100 }), /M .* M .* L /);

	const sample: SystemMetricsSnapshot = {
		hostname: "atlas-node",
		platform: "linux",
		arch: "arm64",
		logicalCores: 12,
		loadAvg: [1.24, 0.98, 0.72],
		sampleIntervalMs: 2000,
		cpuPercent: 28.4,
		cpuSeries: [18, 22, 35, 28.4],
		ramPercent: 41.2,
		ramUsedBytes: 26 * 1024 ** 3,
		ramTotalBytes: 64 * 1024 ** 3,
		ramSeries: [40, 40.5, 41.2],
		bufferCacheBytes: 3 * 1024 ** 3,
		bufferCacheSeriesBytes: [3 * 1024 ** 3],
		swapPercent: 8,
		swapUsedBytes: 512 * 1024 ** 2,
		swapTotalBytes: 8 * 1024 ** 3,
		swapSeries: [8, 8],
		storageAvailableBytes: 184 * 1024 ** 3,
		storageTotalBytes: 512 * 1024 ** 3,
		storageAvailablePercentSeries: [36, 36],
		ioPressureSomePercent: 1.4,
		ioPressureFullPercent: 0.2,
		ioPressureSomeSeries: [0.4, 1.4],
		ioPressureFullSeries: [0.1, 0.2],
		processMemory: {
			rssBytes: 380 * 1024 ** 2,
			heapTotalBytes: 192 * 1024 ** 2,
			heapUsedBytes: 144 * 1024 ** 2,
			externalBytes: 12 * 1024 ** 2,
			arrayBuffersBytes: 4 * 1024 ** 2,
			vmRssBytes: 392 * 1024 ** 2,
			vmHwmBytes: 410 * 1024 ** 2,
			pssBytes: 360 * 1024 ** 2,
			cgroupMemoryBytes: 520 * 1024 ** 2,
			threads: 18,
		},
		processRssSeriesBytes: [380 * 1024 ** 2, 392 * 1024 ** 2],
		gpus: [
			{
				id: "renderD128",
				name: "ARM Mali GPU (Panthor)",
				driver: "panthor",
				busyPercent: 16,
				busySeries: [4, 12, 16],
				memoryUsedBytes: 256 * 1024 ** 2,
				memoryTotalBytes: null,
				memorySeries: [],
				clockCurMhz: 350,
				clockMaxMhz: 1000,
				engines: [{ name: "panthor", busyPercent: 16 }],
			},
		],
	};

	const rows = resolveSystemMeterRows(sample);
	assert.deepEqual(
		rows.map((r) => r.label),
		["CPU", "RAM", "Free", "I/O", "RSS", "GPU", "SWP"],
	);
});
