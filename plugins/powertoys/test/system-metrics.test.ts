import assert from "node:assert/strict";
import { it } from "node:test";
import {
	buildNullableSparklinePath,
	buildSparklineAreaPath,
	buildSparklinePath,
	formatBytesCompact,
	formatDurationCompact,
	formatRateCompact,
	resolveSystemMeterRows,
	type SystemMetricsSnapshot,
} from "../contract.ts";
import {
	type BlockTopologyFs,
	CpuMetricsHistory,
	decodeLinuxDevNumber,
	parseDrmFdinfo,
	parseLinuxBlockStat,
	parseLinuxCgroupIoStat,
	parseLinuxIoPressure,
	parseLinuxProcIo,
	parseLinuxPsi,
	parseLinuxRamMeminfo,
	parseLinuxSwapMeminfo,
	readLinuxSwapDeviceNumbers,
	readStorageUsage,
	resolveConstrainedMemoryBytes,
	resolveLinuxBlockStatPaths,
	SystemMetricsSampler,
	summarizeActiveResources,
} from "../system-metrics.ts";

function encodeLinuxDevNumber(major: number, minor: number): bigint {
	const maj = BigInt(major);
	const min = BigInt(minor);
	return ((maj & 0xfffn) << 8n) | ((maj & ~0xfffn) << 32n) | (min & 0xffn) | ((min & ~0xffn) << 12n);
}

function createFakeTopologyFs(config: {
	readonly statDevs?: Readonly<Record<string, { dev: bigint; rdev?: bigint; isBlockDevice?: boolean }>>;
	readonly realpaths?: Readonly<Record<string, string>>;
	readonly files?: Readonly<Record<string, string>>;
	readonly dirs?: Readonly<Record<string, readonly string[]>>;
}): BlockTopologyFs {
	const statDevs = config.statDevs ?? {};
	const realpaths = config.realpaths ?? {};
	const files = config.files ?? {};
	const dirs = config.dirs ?? {};
	return {
		statDev(p) {
			const entry = statDevs[p];
			if (!entry) return null;
			return {
				dev: entry.dev,
				rdev: entry.rdev ?? 0n,
				isBlockDevice: entry.isBlockDevice ?? false,
			};
		},
		realpath(p) {
			if (p in realpaths) return realpaths[p]!;
			if (p in files || p in dirs) return p;
			return null;
		},
		exists(p) {
			return p in files || p in dirs || p in realpaths;
		},
		readdir(p) {
			return dirs[p] ?? [];
		},
		readText(p) {
			return files[p] ?? null;
		},
	};
}

it("parses Linux /proc/meminfo RAM, dirty/writeback cache, swap, PSI windows, and DRM fdinfo", () => {
	const meminfo = [
		"MemTotal:       65499408 kB",
		"MemFree:        42673956 kB",
		"MemAvailable:   43463044 kB",
		"Buffers:           64144 kB",
		"Cached:          2818708 kB",
		"Dirty:              2048 kB",
		"Writeback:           512 kB",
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
	assert.equal(ram.dirtyBytes, 2048 * 1024);
	assert.equal(ram.writebackBytes, 512 * 1024);
	assert.equal(ram.percent, 33.6);

	const swap = parseLinuxSwapMeminfo(meminfo);
	assert.ok(swap !== null);
	assert.equal(swap.totalBytes, 8388608 * 1024);
	assert.equal(swap.usedBytes, 2097152 * 1024);
	assert.equal(swap.percent, 25);

	const psiText =
		"some avg10=3.25 avg60=1.10 avg300=0.40 total=9000\nfull avg10=0.50 avg60=0.20 avg300=0.05 total=1200\n";
	assert.deepEqual(parseLinuxIoPressure(psiText), { somePercent: 3.25, fullPercent: 0.5 });
	assert.deepEqual(parseLinuxPsi(psiText), {
		someAvg10: 3.25,
		someAvg60: 1.1,
		someAvg300: 0.4,
		someTotalUs: 9000,
		fullAvg10: 0.5,
		fullAvg60: 0.2,
		fullAvg300: 0.05,
		fullTotalUs: 1200,
	});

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

it("resolves Linux block queues purely from dev_t + sysfs DAG (partitions, LUKS/LVM/RAID, overlayfs, Btrfs) without device-name assumptions", () => {
	assert.deepEqual(decodeLinuxDevNumber(encodeLinuxDevNumber(259, 2)), { major: 259, minor: 2 });
	assert.deepEqual(decodeLinuxDevNumber(encodeLinuxDevNumber(0, 57)), { major: 0, minor: 57 });

	// 1. Stacked mapper -> RAID -> two partitioned bus disks (deduplicated leaf queues, zero double-counting).
	const raidFs = createFakeTopologyFs({
		statDevs: { "/data": { dev: encodeLinuxDevNumber(253, 4) } },
		realpaths: {
			"/sys/dev/block/253:4": "/sys/devices/virtual/block/vol0",
			"/sys/devices/virtual/block/vol0/slaves/crypt0": "/sys/devices/virtual/block/crypt0",
			"/sys/devices/virtual/block/crypt0/slaves/raid0": "/sys/devices/virtual/block/raid0",
			"/sys/devices/virtual/block/raid0/slaves/busA-p1": "/sys/devices/pci0000:00/busA/busA-p1",
			"/sys/devices/virtual/block/raid0/slaves/busB-p1": "/sys/devices/pci0000:00/busB/busB-p1",
		},
		dirs: {
			"/sys/devices/virtual/block/vol0/slaves": ["crypt0"],
			"/sys/devices/virtual/block/crypt0/slaves": ["raid0"],
			"/sys/devices/virtual/block/raid0/slaves": ["busA-p1", "busB-p1"],
			"/sys/devices/pci0000:00/busA/slaves": [],
			"/sys/devices/pci0000:00/busB/slaves": [],
		},
		files: {
			"/proc/swaps": "Filename\tType\tSize\tUsed\tPriority\n",
			"/sys/devices/pci0000:00/busA/busA-p1/partition": "1\n",
			"/sys/devices/pci0000:00/busA/dev": "259:0\n",
			"/sys/devices/pci0000:00/busA/size": "1000000\n",
			"/sys/devices/pci0000:00/busA/stat": "10 0 80 1 5 0 40 1 0 12 2\n",
			"/sys/devices/pci0000:00/busB/busB-p1/partition": "1\n",
			"/sys/devices/pci0000:00/busB/dev": "259:1\n",
			"/sys/devices/pci0000:00/busB/size": "1000000\n",
			"/sys/devices/pci0000:00/busB/stat": "12 0 96 1 6 0 48 1 0 15 2\n",
		},
	});
	assert.deepEqual(resolveLinuxBlockStatPaths("/data", raidFs), [
		"/sys/devices/pci0000:00/busA/stat",
		"/sys/devices/pci0000:00/busB/stat",
	]);

	// 2. Anonymous superblock (`0:57`, e.g. overlayfs inside container where `/dev/swap0` isn't mknod'd):
	// excludes swap via `/sys/class/block/<swap>/dev`, skips `size=0` and virtual ramdisks when bus disk exists.
	const overlayFs = createFakeTopologyFs({
		statDevs: { "/var/pi": { dev: encodeLinuxDevNumber(0, 57) } },
		realpaths: {
			"/sys/block/swap0": "/sys/devices/virtual/block/swap0",
			"/sys/block/vram1": "/sys/devices/virtual/block/vram1",
			"/sys/block/empty0": "/sys/devices/virtual/block/empty0",
			"/sys/block/virtioA": "/sys/devices/pci0000:00/virtio0/block/virtioA",
		},
		dirs: {
			"/sys/fs/btrfs": [],
			"/sys/block": ["swap0", "vram1", "empty0", "virtioA"],
		},
		files: {
			"/proc/swaps": "Filename\tType\tSize\tUsed\tPriority\n/dev/swap0 partition 8388608 1024 5\n",
			"/sys/class/block/swap0/dev": "253:0\n",
			"/sys/devices/virtual/block/swap0/dev": "253:0\n",
			"/sys/devices/virtual/block/swap0/size": "16777216\n",
			"/sys/devices/virtual/block/swap0/stat": "1 0 8 0 1 0 8 0 0 1 0\n",
			"/sys/devices/virtual/block/vram1/dev": "253:1\n",
			"/sys/devices/virtual/block/vram1/size": "102400\n",
			"/sys/devices/virtual/block/vram1/stat": "1 0 8 0 1 0 8 0 0 1 0\n",
			"/sys/devices/virtual/block/empty0/dev": "7:0\n",
			"/sys/devices/virtual/block/empty0/size": "0\n",
			"/sys/devices/virtual/block/empty0/stat": "0 0 0 0 0 0 0 0 0 0 0\n",
			"/sys/devices/pci0000:00/virtio0/block/virtioA/dev": "254:0\n",
			"/sys/devices/pci0000:00/virtio0/block/virtioA/size": "209715200\n",
			"/sys/devices/pci0000:00/virtio0/block/virtioA/stat": "100 0 2048 10 50 0 1024 5 0 25 15\n",
		},
	});
	const swaps = readLinuxSwapDeviceNumbers(overlayFs);
	assert.deepEqual([...swaps], ["253:0"]);
	assert.deepEqual(resolveLinuxBlockStatPaths("/var/pi", overlayFs), [
		"/sys/devices/pci0000:00/virtio0/block/virtioA/stat",
	]);

	// 3. Btrfs anonymous superblock (`0:42`) resolved via `/sys/fs/btrfs/<uuid>/devices/*`.
	const btrfsFs = createFakeTopologyFs({
		statDevs: { "/btrfs": { dev: encodeLinuxDevNumber(0, 42) } },
		realpaths: {
			"/sys/fs/btrfs/uuid-1/devices/part2": "/sys/devices/platform/soc/mmc0/disk0/part2",
		},
		dirs: {
			"/sys/fs/btrfs": ["features", "uuid-1"],
			"/sys/fs/btrfs/uuid-1/devices": ["part2"],
		},
		files: {
			"/sys/devices/platform/soc/mmc0/disk0/part2/partition": "2\n",
			"/sys/devices/platform/soc/mmc0/disk0/dev": "179:0\n",
			"/sys/devices/platform/soc/mmc0/disk0/size": "125042688\n",
			"/sys/devices/platform/soc/mmc0/disk0/stat": "20 0 400 2 10 0 200 1 0 8 3\n",
		},
	});
	assert.deepEqual(resolveLinuxBlockStatPaths("/btrfs", btrfsFs), ["/sys/devices/platform/soc/mmc0/disk0/stat"]);

	// 4. Parse kernel `<disk>/stat`, cgroup `io.stat` (with swap excluded), and `/proc/<pid>/io`.
	assert.deepEqual(parseLinuxBlockStat("  100 5 2048 12 50 3 1024 8 0 42 20\n"), {
		readsCompleted: 100,
		readBytes: 2048 * 512,
		writesCompleted: 50,
		writeBytes: 1024 * 512,
		ioTicksMs: 42,
	});
	assert.deepEqual(
		parseLinuxCgroupIoStat(
			"253:0 rbytes=999999 wbytes=888888 rios=10 wios=20\n254:0 rbytes=40960 wbytes=81920 rios=5 wios=9\n",
			swaps,
		),
		{
			readBytes: 40960,
			writeBytes: 81920,
			readIos: 5,
			writeIos: 9,
		},
	);
	assert.deepEqual(
		parseLinuxProcIo(
			"rchar: 8192\nwchar: 4096\nsyscr: 12\nsyscw: 7\nread_bytes: 65536\nwrite_bytes: 32768\ncancelled_write_bytes: 0\n",
		),
		{
			rchar: 8192,
			wchar: 4096,
			syscr: 12,
			syscw: 7,
			readBytes: 65536,
			writeBytes: 32768,
		},
	);
});

it("normalizes runtime memory limits, active libuv handle summaries, and samples live runtime + worker fleet deltas", async () => {
	const hostTotal = 64 * 1024 ** 3;
	// Node 26 returns `UINT64_MAX` float (`18446744073709552000`) and Bun returns `os.totalmem()` when unconstrained.
	assert.equal(resolveConstrainedMemoryBytes(18446744073709552000, hostTotal, "max\n"), null);
	assert.equal(resolveConstrainedMemoryBytes(hostTotal, hostTotal, null), null);
	assert.equal(resolveConstrainedMemoryBytes(undefined, hostTotal, `${4 * 1024 ** 3}\n`), 4 * 1024 ** 3);
	assert.equal(resolveConstrainedMemoryBytes(2 * 1024 ** 3, hostTotal, null), 2 * 1024 ** 3);

	assert.deepEqual(
		summarizeActiveResources(["TCPSocketWrap", "PipeWrap", "ProcessWrap", "Timeout", "Timeout", "FSReqCallback"]),
		{
			total: 6,
			summary: "2 sockets · 1 child · 2 timers · 1 fs",
		},
	);

	assert.equal(formatRateCompact(null), "—");
	assert.equal(formatRateCompact(0), "0B/s");
	assert.equal(formatRateCompact(24 * 1024 * 1024), "24M/s");
	assert.equal(formatDurationCompact(45), "45s");
	assert.equal(formatDurationCompact(3720), "1h 2m");
	assert.equal(formatDurationCompact(90_000), "1d 1h");

	const sampler = new SystemMetricsSampler({ sampleIntervalMs: 2000 });
	const first = sampler.read("test-box", {
		states: {
			s1: { status: "running", pid: process.pid },
			s2: { status: "failed", reason: "boom" },
		},
	});
	assert.ok(first.runtime !== undefined);
	assert.ok(first.io !== undefined);
	assert.equal(first.workers?.running, 1);
	assert.equal(first.workers?.failed, 1);

	await new Promise((r) => setTimeout(r, 65));
	const second = sampler.read("test-box", {
		states: {
			s1: { status: "running", pid: process.pid },
		},
	});
	assert.ok(second.runtime?.cpuPercent !== null);
	assert.ok(second.runtime?.eventLoopLagP95Ms !== null && (second.runtime?.eventLoopLagP95Ms ?? -1) >= 0);
	assert.ok(second.io?.totalBytesPerSec !== null);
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

it("formats compact bytes, sparklines, and resolved meter rows (including I/O without Linux PSI)", () => {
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
		// Even when kernel PSI is disabled (`null`), `io` throughput still renders the `I/O` row!
		ioPressureSomePercent: null,
		ioPressureFullPercent: null,
		ioPressureSomeSeries: [],
		ioPressureFullSeries: [],
		io: {
			source: "block",
			deviceCount: 1,
			readBytesPerSec: 8 * 1024 ** 2,
			writeBytesPerSec: 16 * 1024 ** 2,
			totalBytesPerSec: 24 * 1024 ** 2,
			totalBytesPerSecSeries: [4 * 1024 ** 2, 24 * 1024 ** 2],
			readIops: 120,
			writeIops: 240,
			busyPercent: 12.5,
			busySeries: [4, 12.5],
			dirtyBytes: 1024 ** 2,
			writebackBytes: 0,
			processReadBytes: 512 * 1024 ** 2,
			processWriteBytes: 128 * 1024 ** 2,
			processReadChars: 600 * 1024 ** 2,
			processWriteChars: 200 * 1024 ** 2,
			processFsReads: 100,
			processFsWrites: 50,
		},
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
	assert.equal(rows.find((r) => r.id === "io")?.value, "24M/s");
	for (const row of rows) {
		assert.equal(row.areaPath, `${row.strokePath} L 56 14 L 0 14 Z`, row.label);
	}

	const bounds = { min: 0, max: 100 };
	for (const cpuSeries of [[], [35], [null, 35, null], [22, null, 35, 40], [22, 35, 40]]) {
		const [cpu] = resolveSystemMeterRows({ ...sample, cpuSeries });
		const padded = cpuSeries.length === 1 ? [null, ...cpuSeries] : cpuSeries;
		const finite = cpuSeries.filter((point) => point !== null);
		assert.equal(cpu?.strokePath, buildNullableSparklinePath(padded, 56, 14, bounds));
		assert.equal(cpu?.areaPath, finite.length < 2 ? "" : buildSparklineAreaPath(finite, 56, 14, bounds));
	}
});
