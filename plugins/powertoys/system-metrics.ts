// Demand-driven host, topology-resolved storage I/O, Linux PSI, Node/Bun runtime, worker fleet, and DRM/GPU sampler
// for `rcarmo.powertoys`. Only active sidebar or Code Mode demand schedules background ticks or event-loop monitors;
// zero timers or observers remain active when idle.

import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import perfHooks, {
	type IntervalHistogram,
	monitorEventLoopDelay,
	PerformanceObserver,
	performance,
} from "node:perf_hooks";
import v8 from "node:v8";
import type {
	GpuDeviceSnapshot,
	GpuEngineSnapshot,
	IoMetricsSnapshot,
	IoMetricsSource,
	LinuxPsiWindow,
	NetworkMetricsSnapshot,
	ProcessMemorySnapshot,
	RuntimeMetricsSnapshot,
	SystemMetricsSnapshot,
	WorkerFleetSnapshot,
} from "./contract.ts";
import { MAX_METER_SAMPLES } from "./meters-math.ts";

export interface CpuTotals {
	readonly idle: number;
	readonly total: number;
}

export interface SamplingClock {
	now(): number;
	schedule(callback: () => void, delayMs: number): void;
}

const defaultClock: SamplingClock = {
	now: () => performance.now(),
	schedule(callback, delayMs) {
		const handle = setTimeout(callback, delayMs);
		handle.unref?.();
	},
};

export function readCpuTotals(): CpuTotals | null {
	let idle = 0;
	let total = 0;
	for (const cpu of os.cpus()) {
		const times = cpu?.times;
		if (!times) continue;
		idle += times.idle;
		total += times.user + times.nice + times.sys + times.idle + times.irq;
	}
	return Number.isFinite(total) && total > 0 && idle >= 0 && idle <= total ? { idle, total } : null;
}

/** Bounded server-owned CPU tick series: only `renew()` schedules sampling; expires cleanly once demand stops. */
export class CpuMetricsHistory {
	#series: (number | null)[] = [];
	#previous: CpuTotals | null = null;
	#nextAt = 0;
	#demandUntil = -Infinity;
	#timerPending = false;
	readonly #intervalMs: number;
	readonly #maxSamples: number;
	readonly #readTotals: () => CpuTotals | null;
	readonly #timer: SamplingClock;

	constructor(
		intervalMs = 2000,
		maxSamples = MAX_METER_SAMPLES,
		readTotals: () => CpuTotals | null = readCpuTotals,
		timer: SamplingClock = defaultClock,
	) {
		this.#intervalMs = intervalMs;
		this.#maxSamples = maxSamples;
		this.#readTotals = readTotals;
		this.#timer = timer;
	}

	renew(): void {
		const now = this.#timer.now();
		if (now >= this.#demandUntil) {
			this.#series = [];
			this.#previous = this.#readTotals();
			this.#nextAt = now + this.#intervalMs;
		}
		this.#demandUntil = now + this.#intervalMs * Math.max(4, Math.min(10, this.#maxSamples));
		this.#schedule();
	}

	peek(): { readonly cpuPercent: number | null; readonly cpuSeries: (number | null)[] } {
		const samples = this.#timer.now() < this.#demandUntil ? this.#series : [];
		return { cpuPercent: samples.at(-1) ?? null, cpuSeries: [...samples] };
	}

	#schedule(): void {
		if (this.#timerPending || this.#nextAt >= this.#demandUntil) return;
		this.#timerPending = true;
		const delay = Math.max(0, Math.ceil(this.#nextAt - this.#timer.now()));
		this.#timer.schedule(() => {
			this.#timerPending = false;
			const now = this.#timer.now();
			if (now >= this.#demandUntil) return;
			if (now >= this.#nextAt) {
				const missed = Math.floor((now - this.#nextAt) / this.#intervalMs);
				const current = this.#readTotals();
				let value: number | null = null;
				if (missed === 0 && this.#previous && current) {
					const total = current.total - this.#previous.total;
					const idle = current.idle - this.#previous.idle;
					if (total > 0 && idle >= 0 && idle <= total) {
						value = Math.round(((total - idle) / total) * 1000) / 10;
					}
				}
				const gaps = Array<null>(Math.min(missed, this.#maxSamples)).fill(null);
				this.#series = [...this.#series, ...gaps, value].slice(-this.#maxSamples);
				this.#previous = current;
				this.#nextAt += (missed + 1) * this.#intervalMs;
			}
			this.#schedule();
		}, delay);
	}
}

function roundPercent(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function roundTenths(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.round(value * 10) / 10);
}

function roundHundredths(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.round(value * 100) / 100);
}

function pushSample<T>(series: readonly T[], value: T, maxSamples: number): T[] {
	const next = [...series, value];
	return next.length > maxSamples ? next.slice(next.length - maxSamples) : next;
}

function parseKbLine(text: string, label: string): number | null {
	const match = text.match(new RegExp(`^${label}:\\s+(\\d+)\\s+kB$`, "m"));
	if (!match) return null;
	const kb = Number(match[1]);
	return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null;
}

function parseIntLine(text: string, label: string): number | null {
	const match = text.match(new RegExp(`^${label}:\\s+(\\d+)$`, "m"));
	if (!match) return null;
	const value = Number(match[1]);
	return Number.isFinite(value) && value >= 0 ? value : null;
}

export interface RamUsageReading {
	readonly totalBytes: number;
	readonly usedBytes: number;
	readonly percent: number;
	readonly bufferCacheBytes: number | null;
	readonly dirtyBytes: number | null;
	readonly writebackBytes: number | null;
}

export interface SwapUsageReading {
	readonly totalBytes: number;
	readonly usedBytes: number;
	readonly percent: number;
}

export interface LinuxIoPressureReading {
	readonly somePercent: number;
	readonly fullPercent: number | null;
}

export interface ParsedLinuxPsi {
	readonly someAvg10: number;
	readonly someAvg60: number | null;
	readonly someAvg300: number | null;
	readonly someTotalUs: number | null;
	readonly fullAvg10: number | null;
	readonly fullAvg60: number | null;
	readonly fullAvg300: number | null;
	readonly fullTotalUs: number | null;
}

export interface StorageUsageReading {
	readonly availableBytes: number;
	readonly totalBytes: number;
}

export function parseLinuxRamMeminfo(text: string): RamUsageReading | null {
	const totalBytes = parseKbLine(text, "MemTotal");
	const availableBytes = parseKbLine(text, "MemAvailable");
	if (!totalBytes || availableBytes === null || totalBytes <= 0) return null;

	const buffersBytes = parseKbLine(text, "Buffers") ?? 0;
	const cachedBytes = parseKbLine(text, "Cached") ?? 0;
	const sreclaimableBytes = parseKbLine(text, "SReclaimable") ?? 0;
	const shmemBytes = parseKbLine(text, "Shmem") ?? 0;
	const bufferCacheBytes = Math.max(0, buffersBytes + cachedBytes + sreclaimableBytes - shmemBytes);
	const dirtyBytes = parseKbLine(text, "Dirty");
	const writebackBytes = parseKbLine(text, "Writeback");

	const usedBytes = Math.max(0, totalBytes - Math.min(availableBytes, totalBytes));
	const percent = roundPercent((usedBytes / totalBytes) * 100);
	return { totalBytes, usedBytes, percent, bufferCacheBytes, dirtyBytes, writebackBytes };
}

function parseVmStatPageCount(text: string, label: string): number | null {
	const match = text.match(new RegExp(`^${label}:\\s+(\\d+)\\.$`, "m"));
	if (!match) return null;
	const pages = Number(match[1]);
	return Number.isFinite(pages) && pages >= 0 ? pages : null;
}

/**
 * Darwin analogue of `MemAvailable`: `os.freemem()` counts only truly free
 * pages, while macOS keeps reclaimable pages in the inactive/speculative
 * queues, so total-minus-freemem saturates at ~99% on any long-lived Mac.
 * Available here is free + inactive + speculative (purgeable pages are a
 * property of pages already in those queues, so they are not added again).
 */
export function parseDarwinVmStatRam(text: string, totalBytes: number): RamUsageReading | null {
	if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
	const pageSizeMatch = text.match(/page size of (\d+) bytes/);
	const pageSizeBytes = pageSizeMatch ? Number(pageSizeMatch[1]) : Number.NaN;
	if (!Number.isFinite(pageSizeBytes) || pageSizeBytes <= 0) return null;
	const freePages = parseVmStatPageCount(text, "Pages free");
	const inactivePages = parseVmStatPageCount(text, "Pages inactive");
	if (freePages === null || inactivePages === null) return null;
	const speculativePages = parseVmStatPageCount(text, "Pages speculative") ?? 0;

	const availableBytes = Math.min(totalBytes, (freePages + inactivePages + speculativePages) * pageSizeBytes);
	const usedBytes = Math.max(0, totalBytes - availableBytes);
	const percent = roundPercent((usedBytes / totalBytes) * 100);
	return {
		totalBytes,
		usedBytes,
		percent,
		bufferCacheBytes: (inactivePages + speculativePages) * pageSizeBytes,
		dirtyBytes: null,
		writebackBytes: null,
	};
}

export function parseLinuxSwapMeminfo(text: string): SwapUsageReading | null {
	const totalBytes = parseKbLine(text, "SwapTotal");
	const freeBytes = parseKbLine(text, "SwapFree");
	if (!totalBytes || freeBytes === null || totalBytes <= 0) return null;
	const usedBytes = Math.max(0, totalBytes - Math.min(freeBytes, totalBytes));
	const percent = roundPercent((usedBytes / totalBytes) * 100);
	return { totalBytes, usedBytes, percent };
}

export function parseLinuxPsi(text: string): ParsedLinuxPsi | null {
	const lines = text.split("\n");
	const readField = (line: string | undefined, key: string, max?: number): number | null => {
		if (!line) return null;
		const raw = line.match(new RegExp(`(?:^|\\s)${key}=(\\d+(?:\\.\\d+)?)(?=\\s|$)`))?.[1];
		if (raw === undefined) return null;
		const val = Number(raw);
		if (!Number.isFinite(val) || val < 0) return null;
		if (max !== undefined && val > max) return null;
		return val;
	};
	const someLine = lines.find((l) => l.startsWith("some "));
	const fullLine = lines.find((l) => l.startsWith("full "));
	const someAvg10 = readField(someLine, "avg10", 100);
	if (someAvg10 === null) return null;
	return {
		someAvg10,
		someAvg60: readField(someLine, "avg60", 100),
		someAvg300: readField(someLine, "avg300", 100),
		someTotalUs: readField(someLine, "total"),
		fullAvg10: readField(fullLine, "avg10", 100),
		fullAvg60: readField(fullLine, "avg60", 100),
		fullAvg300: readField(fullLine, "avg300", 100),
		fullTotalUs: readField(fullLine, "total"),
	};
}

export function parseLinuxIoPressure(text: string): LinuxIoPressureReading | null {
	const parsed = parseLinuxPsi(text);
	return parsed ? { somePercent: parsed.someAvg10, fullPercent: parsed.fullAvg10 } : null;
}

type StorageBlocks = Pick<fs.BigIntStatsFs, "bsize" | "blocks" | "bavail"> & { readonly frsize?: bigint };

export function readStorageUsage(
	targetPath: string,
	stat: (p: string) => StorageBlocks = (p) => fs.statfsSync(p, { bigint: true }),
): StorageUsageReading | null {
	try {
		const { blocks, bavail, bsize, frsize } = stat(targetPath);
		const blockSize = frsize && frsize > 0n ? frsize : bsize;
		if (blockSize <= 0n || blocks <= 0n || bavail < 0n || bavail > blocks) return null;
		const availableBytes = Number(bavail * blockSize);
		const totalBytes = Number(blocks * blockSize);
		return Number.isFinite(totalBytes) && totalBytes > 0 ? { availableBytes, totalBytes } : null;
	} catch {
		return null;
	}
}

export type VmStatProbe = (signal?: AbortSignal) => Promise<string>;

export interface HostRamReadOptions {
	readonly platform?: NodeJS.Platform;
	readonly probeVmStat?: VmStatProbe;
}

/**
 * Async `vm_stat` probe: the sidebar polls every couple of seconds, so a slow
 * child must never block the server event loop. The 1s timeout and the caller's
 * abort signal both terminate the child.
 */
function probeVmStat(signal?: AbortSignal): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("vm_stat", { encoding: "utf8", timeout: 1000, signal }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout);
		});
	});
}

export async function readHostRamAndSwap(
	signal?: AbortSignal,
	options: HostRamReadOptions = {},
): Promise<{ readonly ram: RamUsageReading; readonly swap: SwapUsageReading | null }> {
	const platform = options.platform ?? process.platform;
	if (platform === "linux") {
		try {
			const meminfo = fs.readFileSync("/proc/meminfo", "utf8");
			const ram = parseLinuxRamMeminfo(meminfo);
			const swap = parseLinuxSwapMeminfo(meminfo);
			if (ram) return { ram, swap };
		} catch {
			// Fall back to os counters below.
		}
	}
	if (platform === "darwin") {
		try {
			const output = await (options.probeVmStat ?? probeVmStat)(signal);
			const ram = parseDarwinVmStatRam(output, os.totalmem());
			if (ram) return { ram, swap: null };
		} catch (error) {
			// Cancellation propagates; a failed, timed-out or unparseable probe falls back to os counters below.
			if (signal?.aborted) throw signal.reason ?? error;
		}
	}
	const totalBytes = os.totalmem();
	const freeBytes = os.freemem();
	const usedBytes = Math.max(0, totalBytes - freeBytes);
	const percent = totalBytes > 0 ? roundPercent((usedBytes / totalBytes) * 100) : 0;
	return {
		ram: {
			totalBytes,
			usedBytes,
			percent,
			bufferCacheBytes: null,
			dirtyBytes: null,
			writebackBytes: null,
		},
		swap: null,
	};
}

function readLinuxCgroupRelPath(): string | null {
	if (process.platform !== "linux") return null;
	try {
		const cgroupText = fs.readFileSync("/proc/self/cgroup", "utf8");
		const line = cgroupText.split("\n").find((entry) => entry.startsWith("0::"));
		if (!line) return null;
		const rel = line.slice(3).trim();
		return rel && rel !== "/" ? `/sys/fs/cgroup${rel}` : "/sys/fs/cgroup";
	} catch {
		return null;
	}
}

function readLinuxProcessMemorySnapshot(cgroupDir: string | null): ProcessMemorySnapshot {
	const mem = process.memoryUsage();
	let vmRssBytes: number | null = null;
	let vmHwmBytes: number | null = null;
	let threads: number | null = null;
	let pssBytes: number | null = null;
	let cgroupMemoryBytes: number | null = null;

	if (process.platform === "linux") {
		try {
			const statusText = fs.readFileSync("/proc/self/status", "utf8");
			vmRssBytes = parseKbLine(statusText, "VmRSS");
			vmHwmBytes = parseKbLine(statusText, "VmHWM");
			threads = parseIntLine(statusText, "Threads");
		} catch {
			// Ignore unreadable proc status.
		}
		try {
			const smapsText = fs.readFileSync("/proc/self/smaps_rollup", "utf8");
			pssBytes = parseKbLine(smapsText, "Pss");
		} catch {
			// Ignore unreadable smaps_rollup.
		}
		if (cgroupDir) {
			try {
				const raw = Number(fs.readFileSync(`${cgroupDir}/memory.current`, "utf8").trim());
				if (Number.isFinite(raw) && raw >= 0) cgroupMemoryBytes = raw;
			} catch {
				// Ignore unreadable memory.current.
			}
		}
	} else if (typeof process.resourceUsage === "function") {
		try {
			const rusage = process.resourceUsage();
			// `ru_maxrss` is reported in bytes on macOS (`darwin`) and KiB on Linux/BSD.
			const maxRss = process.platform === "darwin" ? rusage.maxRSS : rusage.maxRSS * 1024;
			if (Number.isFinite(maxRss) && maxRss > 0) vmHwmBytes = maxRss;
		} catch {
			// Ignore unsupported resourceUsage.
		}
	}

	return {
		rssBytes: mem.rss,
		heapTotalBytes: mem.heapTotal,
		heapUsedBytes: mem.heapUsed,
		externalBytes: mem.external,
		arrayBuffersBytes: mem.arrayBuffers,
		vmRssBytes,
		vmHwmBytes,
		pssBytes,
		cgroupMemoryBytes,
		threads,
	};
}

// --- Pure-topology, zero-hardcoding Linux block / cgroup / process I/O resolution ---

/** Decodes a Linux `dev_t` (`st_dev` / `st_rdev`) 64-bit integer into `"major:minor"`. */
export function decodeLinuxDevNumber(devInput: bigint | number): { readonly major: number; readonly minor: number } {
	const dev = typeof devInput === "bigint" ? devInput : BigInt(Math.max(0, Math.trunc(devInput)));
	const major = Number(((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn));
	const minor = Number((dev & 0xffn) | ((dev >> 12n) & ~0xffn));
	return { major, minor };
}

export interface BlockTopologyFs {
	statDev(filePath: string): { readonly dev: bigint; readonly rdev: bigint; readonly isBlockDevice: boolean } | null;
	realpath(filePath: string): string | null;
	exists(filePath: string): boolean;
	readdir(dirPath: string): readonly string[];
	readText(filePath: string): string | null;
}

const defaultTopologyFs: BlockTopologyFs = {
	statDev(filePath) {
		try {
			const st = fs.statSync(filePath, { bigint: true });
			return { dev: st.dev, rdev: st.rdev, isBlockDevice: st.isBlockDevice() };
		} catch {
			return null;
		}
	},
	realpath(filePath) {
		try {
			return fs.realpathSync(filePath);
		} catch {
			return null;
		}
	},
	exists(filePath) {
		try {
			return fs.existsSync(filePath);
		} catch {
			return false;
		}
	},
	readdir(dirPath) {
		try {
			return fs.readdirSync(dirPath);
		} catch {
			return [];
		}
	},
	readText(filePath) {
		try {
			return fs.readFileSync(filePath, "utf8");
		} catch {
			return null;
		}
	},
};

/** Discovers active swap device `major:minor` numbers from `/proc/swaps` + sysfs without name heuristics. */
export function readLinuxSwapDeviceNumbers(ops: BlockTopologyFs = defaultTopologyFs): ReadonlySet<string> {
	const out = new Set<string>();
	const swapsText = ops.readText("/proc/swaps");
	if (!swapsText) return out;

	for (const line of swapsText.split("\n").slice(1)) {
		const swapPath = line.trim().split(/\s+/)[0];
		if (!swapPath || !swapPath.startsWith("/")) continue;

		const st = ops.statDev(swapPath);
		if (st?.isBlockDevice && st.rdev > 0n) {
			const { major, minor } = decodeLinuxDevNumber(st.rdev);
			if (major > 0) {
				out.add(`${major}:${minor}`);
				continue;
			}
		}

		// Inside unprivileged containers `/dev/<swap>` may not exist while `/sys/class/block/<base>/dev` is readable.
		const base = path.posix.basename(swapPath);
		const sysDev = ops.readText(`/sys/class/block/${base}/dev`)?.trim();
		if (sysDev && /^\d+:\d+$/.test(sysDev)) {
			out.add(sysDev);
		}
	}
	return out;
}

interface ResolvedLeafQueue {
	readonly realDir: string;
	readonly statPath: string;
	readonly dev: string;
	readonly isVirtual: boolean;
}

function collectLeafWholeDiskQueues(
	sysBlockEntryPath: string,
	swapDevices: ReadonlySet<string>,
	ops: BlockTopologyFs,
	found: Map<string, ResolvedLeafQueue>,
	visited: Set<string>,
): void {
	const real = ops.realpath(sysBlockEntryPath);
	if (!real) return;

	// Step from partition node (`.../disk/part`) up to its whole-disk queue (`.../disk`).
	const diskDir = ops.exists(path.posix.join(real, "partition")) ? path.posix.dirname(real) : real;
	if (visited.has(diskDir)) return;
	visited.add(diskDir);

	// Follow stacked mappers/RAID (`slaves/*`: LVM, dm-crypt/LUKS, mdraid, multipath) down to leaf disks.
	const slaves = ops.readdir(path.posix.join(diskDir, "slaves"));
	if (slaves.length > 0) {
		for (const slave of slaves) {
			collectLeafWholeDiskQueues(path.posix.join(diskDir, "slaves", slave), swapDevices, ops, found, visited);
		}
		return;
	}

	const statPath = path.posix.join(diskDir, "stat");
	if (!ops.exists(statPath)) return;

	const dev = ops.readText(path.posix.join(diskDir, "dev"))?.trim() ?? "";
	if (dev && swapDevices.has(dev)) return;

	const sizeSectors = Number(ops.readText(path.posix.join(diskDir, "size"))?.trim());
	if (!Number.isFinite(sizeSectors) || sizeSectors <= 0) return;

	found.set(diskDir, {
		realDir: diskDir,
		statPath,
		dev,
		isVirtual: diskDir.startsWith("/sys/devices/virtual/"),
	});
}

/**
 * Resolves the underlying whole-disk `<queue>/stat` file(s) for `targetPath` purely via Linux `dev_t` + sysfs topology
 * (`partition`, `slaves/*`, `/sys/fs/btrfs`, `/proc/swaps`), with zero hardcoded device names or prefix filters.
 */
export function resolveLinuxBlockStatPaths(
	targetPath: string,
	ops: BlockTopologyFs = defaultTopologyFs,
): readonly string[] {
	const swapDevices = readLinuxSwapDeviceNumbers(ops);
	const found = new Map<string, ResolvedLeafQueue>();
	const visited = new Set<string>();

	const st = ops.statDev(targetPath);
	if (st) {
		const { major, minor } = decodeLinuxDevNumber(st.dev);
		if (major > 0) {
			collectLeafWholeDiskQueues(`/sys/dev/block/${major}:${minor}`, swapDevices, ops, found, visited);
			if (found.size > 0) {
				return [...found.values()].map((q) => q.statPath);
			}
		}
	}

	// Anonymous superblock (`major === 0`: Docker overlay2, Btrfs, ZFS, virtiofs, NFS):
	// 1. Check `/sys/fs/btrfs/<uuid>/devices/*` if Btrfs exposes its backing block links.
	for (const fsUuid of ops.readdir("/sys/fs/btrfs")) {
		if (fsUuid === "features") continue;
		const devLinksDir = path.posix.join("/sys/fs/btrfs", fsUuid, "devices");
		for (const devLink of ops.readdir(devLinksDir)) {
			collectLeafWholeDiskQueues(path.posix.join(devLinksDir, devLink), swapDevices, ops, found, visited);
		}
	}
	if (found.size > 0) {
		return [...found.values()].map((q) => q.statPath);
	}

	// 2. Enumerate `/sys/block/*` structurally: walk to deduplicated non-swap leaf queues with `size > 0`,
	// preferring hardware/hypervisor bus queues outside `/sys/devices/virtual/` whenever present.
	for (const entry of ops.readdir("/sys/block")) {
		collectLeafWholeDiskQueues(path.posix.join("/sys/block", entry), swapDevices, ops, found, visited);
	}
	const leaves = [...found.values()];
	const nonVirtual = leaves.filter((q) => !q.isVirtual);
	const chosen = nonVirtual.length > 0 ? nonVirtual : leaves;
	return chosen.map((q) => q.statPath);
}

export interface ParsedBlockStat {
	readonly readsCompleted: number;
	readonly readBytes: number;
	readonly writesCompleted: number;
	readonly writeBytes: number;
	readonly ioTicksMs: number;
}

/** Parses Linux `/sys/block/<dev>/stat` (512-byte sectors per kernel ABI regardless of physical sector size). */
export function parseLinuxBlockStat(text: string): ParsedBlockStat | null {
	const cols = text.trim().split(/\s+/).map(Number);
	if (cols.length < 10 || cols.slice(0, 10).some((n) => !Number.isFinite(n) || n < 0)) return null;
	return {
		readsCompleted: cols[0]!,
		readBytes: cols[2]! * 512,
		writesCompleted: cols[4]!,
		writeBytes: cols[6]! * 512,
		ioTicksMs: cols[9]!,
	};
}

export interface ParsedCgroupIoStat {
	readonly readBytes: number;
	readonly writeBytes: number;
	readonly readIos: number;
	readonly writeIos: number;
}

/** Parses cgroup v2 `io.stat`, excluding swap `major:minor` devices discovered from `/proc/swaps`. */
export function parseLinuxCgroupIoStat(
	text: string,
	excludedDevices: ReadonlySet<string> = new Set(),
): ParsedCgroupIoStat | null {
	let readBytes = 0;
	let writeBytes = 0;
	let readIos = 0;
	let writeIos = 0;
	let matched = 0;

	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (!line) continue;
		const parts = line.split(/\s+/);
		const dev = parts[0];
		if (!dev || !/^\d+:\d+$/.test(dev) || excludedDevices.has(dev)) continue;

		let lineMatched = false;
		for (const kv of parts.slice(1)) {
			const eq = kv.indexOf("=");
			if (eq <= 0) continue;
			const key = kv.slice(0, eq);
			const val = Number(kv.slice(eq + 1));
			if (!Number.isFinite(val) || val < 0) continue;
			switch (key) {
				case "rbytes":
					readBytes += val;
					lineMatched = true;
					break;
				case "wbytes":
					writeBytes += val;
					lineMatched = true;
					break;
				case "rios":
					readIos += val;
					lineMatched = true;
					break;
				case "wios":
					writeIos += val;
					lineMatched = true;
					break;
			}
		}
		if (lineMatched) matched += 1;
	}

	return matched > 0 ? { readBytes, writeBytes, readIos, writeIos } : null;
}

export interface ParsedProcIo {
	readonly rchar: number;
	readonly wchar: number;
	readonly syscr: number;
	readonly syscw: number;
	readonly readBytes: number;
	readonly writeBytes: number;
}

export function parseLinuxProcIo(text: string): ParsedProcIo | null {
	const rchar = parseIntLine(text, "rchar");
	const wchar = parseIntLine(text, "wchar");
	const syscr = parseIntLine(text, "syscr");
	const syscw = parseIntLine(text, "syscw");
	const readBytes = parseIntLine(text, "read_bytes");
	const writeBytes = parseIntLine(text, "write_bytes");
	if (readBytes === null || writeBytes === null || rchar === null || wchar === null) return null;
	return {
		rchar,
		wchar,
		syscr: syscr ?? 0,
		syscw: syscw ?? 0,
		readBytes,
		writeBytes,
	};
}

// --- Session worker fleet snapshot & per-PID monotonic I/O delta tracking ---

export type WorkerRunnerStateLike =
	| { readonly status: "starting"; readonly pid: number }
	| { readonly status: "running" | "stopping"; readonly pid: number }
	| { readonly status: "failed"; readonly reason: string };

interface WorkerIoAccum {
	readonly fleet: WorkerFleetSnapshot | undefined;
	readonly aliveDelta: {
		readonly readBytes: number;
		readonly writeBytes: number;
		readonly rchar: number;
		readonly wchar: number;
		readonly syscr: number;
		readonly syscw: number;
	} | null;
}

class WorkerFleetTracker {
	readonly #prevIoByPid = new Map<number, ParsedProcIo>();

	read(states?: Readonly<Record<string, WorkerRunnerStateLike>>, extraPids?: readonly number[]): WorkerIoAccum {
		if (!states && (!extraPids || extraPids.length === 0)) {
			this.#prevIoByPid.clear();
			return { fleet: undefined, aliveDelta: null };
		}

		let running = 0;
		let starting = 0;
		let stopping = 0;
		let failed = 0;
		const pids = new Set<number>();

		if (states) {
			for (const st of Object.values(states)) {
				switch (st.status) {
					case "running":
						running += 1;
						if (st.pid > 0) pids.add(st.pid);
						break;
					case "starting":
						starting += 1;
						if (st.pid > 0) pids.add(st.pid);
						break;
					case "stopping":
						stopping += 1;
						if (st.pid > 0) pids.add(st.pid);
						break;
					case "failed":
						failed += 1;
						break;
				}
			}
		}
		if (extraPids) {
			for (const pid of extraPids) {
				if (pid > 0) pids.add(pid);
			}
		}

		// Prune exited worker PIDs so their past cumulative counters never skew deltas.
		for (const seenPid of [...this.#prevIoByPid.keys()]) {
			if (!pids.has(seenPid)) {
				this.#prevIoByPid.delete(seenPid);
			}
		}

		if (process.platform !== "linux") {
			return {
				fleet: {
					running,
					starting,
					stopping,
					failed,
					rssBytes: null,
					threads: null,
					readBytes: null,
					writeBytes: null,
					readChars: null,
					writeChars: null,
				},
				aliveDelta: null,
			};
		}

		let rssSum = 0;
		let rssFound = 0;
		let threadsSum = 0;
		let threadsFound = 0;
		let ioReadBytes = 0;
		let ioWriteBytes = 0;
		let ioReadChars = 0;
		let ioWriteChars = 0;
		let ioFound = 0;

		let deltaReadBytes = 0;
		let deltaWriteBytes = 0;
		let deltaRchar = 0;
		let deltaWchar = 0;
		let deltaSyscr = 0;
		let deltaSyscw = 0;
		let deltaMatched = 0;

		for (const pid of pids) {
			try {
				const statusText = fs.readFileSync(`/proc/${pid}/status`, "utf8");
				const rss = parseKbLine(statusText, "VmRSS");
				const thr = parseIntLine(statusText, "Threads");
				if (rss !== null) {
					rssSum += rss;
					rssFound += 1;
				}
				if (thr !== null) {
					threadsSum += thr;
					threadsFound += 1;
				}
			} catch {
				// Worker exited concurrently.
			}
			try {
				const procIo = parseLinuxProcIo(fs.readFileSync(`/proc/${pid}/io`, "utf8"));
				if (procIo) {
					ioReadBytes += procIo.readBytes;
					ioWriteBytes += procIo.writeBytes;
					ioReadChars += procIo.rchar;
					ioWriteChars += procIo.wchar;
					ioFound += 1;

					const prev = this.#prevIoByPid.get(pid);
					if (prev) {
						deltaReadBytes += Math.max(0, procIo.readBytes - prev.readBytes);
						deltaWriteBytes += Math.max(0, procIo.writeBytes - prev.writeBytes);
						deltaRchar += Math.max(0, procIo.rchar - prev.rchar);
						deltaWchar += Math.max(0, procIo.wchar - prev.wchar);
						deltaSyscr += Math.max(0, procIo.syscr - prev.syscr);
						deltaSyscw += Math.max(0, procIo.syscw - prev.syscw);
						deltaMatched += 1;
					}
					this.#prevIoByPid.set(pid, procIo);
				}
			} catch {
				// Unreadable or exited worker `/proc/<pid>/io`.
			}
		}

		return {
			fleet: {
				running,
				starting,
				stopping,
				failed,
				rssBytes: pids.size === 0 ? 0 : rssFound > 0 ? rssSum : null,
				threads: pids.size === 0 ? 0 : threadsFound > 0 ? threadsSum : null,
				readBytes: pids.size === 0 ? 0 : ioFound > 0 ? ioReadBytes : null,
				writeBytes: pids.size === 0 ? 0 : ioFound > 0 ? ioWriteBytes : null,
				readChars: pids.size === 0 ? 0 : ioFound > 0 ? ioReadChars : null,
				writeChars: pids.size === 0 ? 0 : ioFound > 0 ? ioWriteChars : null,
			},
			aliveDelta:
				deltaMatched > 0
					? {
							readBytes: deltaReadBytes,
							writeBytes: deltaWriteBytes,
							rchar: deltaRchar,
							wchar: deltaWchar,
							syscr: deltaSyscr,
							syscw: deltaSyscw,
						}
					: null,
		};
	}
}

// --- Layered storage & process I/O sampler + PSI window tracker ---

interface PreviousBlockState {
	readonly monoMs: number;
	readonly byQueue: ReadonlyMap<string, ParsedBlockStat>;
}

interface PreviousCgroupIoState {
	readonly monoMs: number;
	readonly stat: ParsedCgroupIoStat;
}

interface PreviousProcSelfIoState {
	readonly monoMs: number;
	readonly stat: ParsedProcIo;
}

interface PreviousRusageIoState {
	readonly monoMs: number;
	readonly fsRead: number;
	readonly fsWrite: number;
}

interface PreviousPsiState {
	readonly monoMs: number;
	readonly someTotalUs: number | null;
}

class PsiWindowTracker {
	readonly #prev = new Map<string, PreviousPsiState>();

	readFile(key: string, filePath: string, nowMono: number): LinuxPsiWindow | null {
		if (process.platform !== "linux") return null;
		let parsed: ParsedLinuxPsi | null = null;
		try {
			parsed = parseLinuxPsi(fs.readFileSync(filePath, "utf8"));
		} catch {
			return null;
		}
		if (!parsed) return null;

		let windowStallPercent: number | null = null;
		const prev = this.#prev.get(key);
		if (
			prev &&
			nowMono > prev.monoMs + 50 &&
			prev.someTotalUs !== null &&
			parsed.someTotalUs !== null &&
			parsed.someTotalUs >= prev.someTotalUs
		) {
			const wallUs = (nowMono - prev.monoMs) * 1000;
			if (wallUs > 0) {
				windowStallPercent = Math.min(
					100,
					roundHundredths(((parsed.someTotalUs - prev.someTotalUs) / wallUs) * 100),
				);
			}
		}
		this.#prev.set(key, { monoMs: nowMono, someTotalUs: parsed.someTotalUs });

		return {
			someAvg10: parsed.someAvg10,
			someAvg60: parsed.someAvg60,
			someAvg300: parsed.someAvg300,
			fullAvg10: parsed.fullAvg10,
			fullAvg60: parsed.fullAvg60,
			fullAvg300: parsed.fullAvg300,
			windowStallPercent,
		};
	}
}

class IoMetricsCollector {
	#cachedTarget = "";
	#cachedStatPaths: readonly string[] = [];
	#cachedSwapDevs: ReadonlySet<string> = new Set();
	#nextTopologyScanMono = 0;
	#prevBlock: PreviousBlockState | null = null;
	#prevCgroup: PreviousCgroupIoState | null = null;
	#prevSelfIo: PreviousProcSelfIoState | null = null;
	#prevRusage: PreviousRusageIoState | null = null;
	#rateSeries: (number | null)[] = [];
	#busySeries: (number | null)[] = [];
	readonly #maxSamples: number;
	readonly #ops: BlockTopologyFs;

	constructor(maxSamples = MAX_METER_SAMPLES, ops: BlockTopologyFs = defaultTopologyFs) {
		this.#maxSamples = maxSamples;
		this.#ops = ops;
	}

	read(options: {
		readonly nowMono: number;
		readonly targetPath: string;
		readonly cgroupDir: string | null;
		readonly ram: RamUsageReading;
		readonly workerIo: WorkerIoAccum;
	}): IoMetricsSnapshot {
		const { nowMono, targetPath, cgroupDir, ram, workerIo } = options;

		// Refresh block-topology resolution periodically (every 30s or if targetPath changed).
		if (
			process.platform === "linux" &&
			(targetPath !== this.#cachedTarget || nowMono >= this.#nextTopologyScanMono)
		) {
			this.#cachedTarget = targetPath;
			this.#cachedSwapDevs = readLinuxSwapDeviceNumbers(this.#ops);
			this.#cachedStatPaths = resolveLinuxBlockStatPaths(targetPath, this.#ops);
			this.#nextTopologyScanMono = nowMono + 30_000;
		}

		// Always read per-process I/O counters for diagnostic breakdown and fallback.
		let selfIo: ParsedProcIo | null = null;
		if (process.platform === "linux") {
			const raw = this.#ops.readText("/proc/self/io");
			if (raw) selfIo = parseLinuxProcIo(raw);
		}

		let rusageFsRead: number | null = null;
		let rusageFsWrite: number | null = null;
		if (typeof process.resourceUsage === "function") {
			try {
				const ru = process.resourceUsage();
				rusageFsRead = ru.fsRead;
				rusageFsWrite = ru.fsWrite;
			} catch {
				// Ignore unsupported rusage.
			}
		}

		let source: IoMetricsSource = null;
		let readBytesPerSec: number | null = null;
		let writeBytesPerSec: number | null = null;
		let readIops: number | null = null;
		let writeIops: number | null = null;
		let busyPercent: number | null = null;

		// 1. Primary on Linux: topology-resolved leaf whole-disk `<queue>/stat` counters.
		if (process.platform === "linux" && this.#cachedStatPaths.length > 0) {
			const byQueue = new Map<string, ParsedBlockStat>();
			for (const statPath of this.#cachedStatPaths) {
				const text = this.#ops.readText(statPath);
				const parsed = text ? parseLinuxBlockStat(text) : null;
				if (parsed) byQueue.set(statPath, parsed);
			}
			if (byQueue.size > 0) {
				source = "block";
				if (this.#prevBlock && nowMono > this.#prevBlock.monoMs + 50) {
					const elapsedSec = (nowMono - this.#prevBlock.monoMs) / 1000;
					const elapsedMs = nowMono - this.#prevBlock.monoMs;
					let dReadBytes = 0;
					let dWriteBytes = 0;
					let dReads = 0;
					let dWrites = 0;
					let maxBusy = 0;
					let matched = 0;
					for (const [qPath, cur] of byQueue) {
						const prev = this.#prevBlock.byQueue.get(qPath);
						if (!prev) continue;
						if (cur.readBytes >= prev.readBytes && cur.writeBytes >= prev.writeBytes) {
							dReadBytes += cur.readBytes - prev.readBytes;
							dWriteBytes += cur.writeBytes - prev.writeBytes;
							dReads += Math.max(0, cur.readsCompleted - prev.readsCompleted);
							dWrites += Math.max(0, cur.writesCompleted - prev.writesCompleted);
							if (cur.ioTicksMs >= prev.ioTicksMs && elapsedMs > 0) {
								const qBusy = roundPercent(((cur.ioTicksMs - prev.ioTicksMs) / elapsedMs) * 100);
								if (qBusy > maxBusy) maxBusy = qBusy;
							}
							matched += 1;
						}
					}
					if (matched > 0 && elapsedSec > 0) {
						readBytesPerSec = Math.round(dReadBytes / elapsedSec);
						writeBytesPerSec = Math.round(dWriteBytes / elapsedSec);
						readIops = roundTenths(dReads / elapsedSec);
						writeIops = roundTenths(dWrites / elapsedSec);
						busyPercent = maxBusy;
					}
				}
				this.#prevBlock = { monoMs: nowMono, byQueue };
			}
		}

		// 2. Fallback on Linux containers where `/sys/block` is masked: cgroup v2 `io.stat`.
		if (source === null && process.platform === "linux" && cgroupDir) {
			const text = this.#ops.readText(`${cgroupDir}/io.stat`);
			const parsed = text ? parseLinuxCgroupIoStat(text, this.#cachedSwapDevs) : null;
			if (parsed) {
				source = "cgroup";
				if (
					this.#prevCgroup &&
					nowMono > this.#prevCgroup.monoMs + 50 &&
					parsed.readBytes >= this.#prevCgroup.stat.readBytes &&
					parsed.writeBytes >= this.#prevCgroup.stat.writeBytes
				) {
					const elapsedSec = (nowMono - this.#prevCgroup.monoMs) / 1000;
					readBytesPerSec = Math.round((parsed.readBytes - this.#prevCgroup.stat.readBytes) / elapsedSec);
					writeBytesPerSec = Math.round((parsed.writeBytes - this.#prevCgroup.stat.writeBytes) / elapsedSec);
					readIops = roundTenths(Math.max(0, parsed.readIos - this.#prevCgroup.stat.readIos) / elapsedSec);
					writeIops = roundTenths(Math.max(0, parsed.writeIos - this.#prevCgroup.stat.writeIos) / elapsedSec);
				}
				this.#prevCgroup = { monoMs: nowMono, stat: parsed };
			}
		}

		// 3. Fallback on network/FUSE/restricted filesystems: `/proc/self/io` + alive worker PIDs.
		if (source === null && selfIo) {
			source = "process";
			if (this.#prevSelfIo && nowMono > this.#prevSelfIo.monoMs + 50) {
				const elapsedSec = (nowMono - this.#prevSelfIo.monoMs) / 1000;
				const prev = this.#prevSelfIo.stat;
				const dSelfR = Math.max(0, selfIo.readBytes - prev.readBytes) || Math.max(0, selfIo.rchar - prev.rchar);
				const dSelfW = Math.max(0, selfIo.writeBytes - prev.writeBytes) || Math.max(0, selfIo.wchar - prev.wchar);
				const wDelta = workerIo.aliveDelta;
				const dWorkR = wDelta ? wDelta.readBytes || wDelta.rchar : 0;
				const dWorkW = wDelta ? wDelta.writeBytes || wDelta.wchar : 0;
				readBytesPerSec = Math.round((dSelfR + dWorkR) / elapsedSec);
				writeBytesPerSec = Math.round((dSelfW + dWorkW) / elapsedSec);
				readIops = roundTenths((Math.max(0, selfIo.syscr - prev.syscr) + (wDelta?.syscr ?? 0)) / elapsedSec);
				writeIops = roundTenths((Math.max(0, selfIo.syscw - prev.syscw) + (wDelta?.syscw ?? 0)) / elapsedSec);
			}
		}
		if (selfIo) {
			this.#prevSelfIo = { monoMs: nowMono, stat: selfIo };
		}

		// 4. Cross-platform fallback (macOS `darwin` / BSD): `getrusage` `ru_inblock` & `ru_oublock` (512-byte POSIX blocks).
		if (source === null && rusageFsRead !== null && rusageFsWrite !== null) {
			source = "rusage";
			if (this.#prevRusage && nowMono > this.#prevRusage.monoMs + 50) {
				const elapsedSec = (nowMono - this.#prevRusage.monoMs) / 1000;
				const dIn = Math.max(0, rusageFsRead - this.#prevRusage.fsRead);
				const dOut = Math.max(0, rusageFsWrite - this.#prevRusage.fsWrite);
				readBytesPerSec = Math.round((dIn * 512) / elapsedSec);
				writeBytesPerSec = Math.round((dOut * 512) / elapsedSec);
				readIops = roundTenths(dIn / elapsedSec);
				writeIops = roundTenths(dOut / elapsedSec);
			}
			this.#prevRusage = { monoMs: nowMono, fsRead: rusageFsRead, fsWrite: rusageFsWrite };
		}

		const totalBytesPerSec =
			readBytesPerSec !== null && writeBytesPerSec !== null ? readBytesPerSec + writeBytesPerSec : null;

		if (source !== null) {
			this.#rateSeries = pushSample(this.#rateSeries, totalBytesPerSec, this.#maxSamples);
			this.#busySeries = pushSample(this.#busySeries, busyPercent, this.#maxSamples);
		} else {
			this.#rateSeries = [];
			this.#busySeries = [];
		}

		const fleet = workerIo.fleet;
		const sumNullable = (a: number | null, b: number | null | undefined): number | null =>
			a === null && (b === null || b === undefined) ? null : (a ?? 0) + (b ?? 0);

		return {
			source,
			deviceCount: this.#cachedStatPaths.length,
			readBytesPerSec,
			writeBytesPerSec,
			totalBytesPerSec,
			totalBytesPerSecSeries: [...this.#rateSeries],
			readIops,
			writeIops,
			busyPercent,
			busySeries: [...this.#busySeries],
			dirtyBytes: ram.dirtyBytes,
			writebackBytes: ram.writebackBytes,
			processReadBytes: sumNullable(selfIo?.readBytes ?? null, fleet?.readBytes),
			processWriteBytes: sumNullable(selfIo?.writeBytes ?? null, fleet?.writeBytes),
			processReadChars: sumNullable(selfIo?.rchar ?? null, fleet?.readChars),
			processWriteChars: sumNullable(selfIo?.wchar ?? null, fleet?.writeChars),
			processFsReads: rusageFsRead,
			processFsWrites: rusageFsWrite,
		};
	}
}

// --- Demand-leased Node.js (V8) & Bun (JavaScriptCore + mimalloc) Runtime Collector ---

interface BunJscHeapStats {
	readonly heapSize?: number;
	readonly heapCapacity?: number;
	readonly extraMemorySize?: number;
	readonly objectCount?: number;
	readonly protectedObjectCount?: number;
	readonly globalObjectCount?: number;
	readonly mimalloc?: {
		readonly mimalloc_version?: number;
		readonly allocated?: { readonly current?: number; readonly peak?: number };
		readonly committed?: { readonly current?: number; readonly peak?: number };
		readonly pages_abandoned?: { readonly current?: number };
	};
}

interface BunJscModule {
	heapStats?(): BunJscHeapStats;
}

const ELD_RESOLUTION_MS = 10;

export function summarizeActiveResources(types: readonly string[]): {
	readonly total: number;
	readonly summary: string | null;
} {
	if (types.length === 0) return { total: 0, summary: null };
	let sockets = 0;
	let children = 0;
	let timers = 0;
	let fsHandles = 0;
	let other = 0;

	for (const raw of types) {
		if (/Socket|Server|Pipe|UDP|TLS/i.test(raw)) sockets += 1;
		else if (/Process|Child/i.test(raw)) children += 1;
		else if (/Timeout|Immediate|Timer/i.test(raw)) timers += 1;
		else if (/FS|StatWatcher|File/i.test(raw)) fsHandles += 1;
		else other += 1;
	}

	const parts: string[] = [];
	if (sockets > 0) parts.push(`${sockets} ${sockets === 1 ? "socket" : "sockets"}`);
	if (children > 0) parts.push(`${children} ${children === 1 ? "child" : "children"}`);
	if (timers > 0) parts.push(`${timers} ${timers === 1 ? "timer" : "timers"}`);
	if (fsHandles > 0) parts.push(`${fsHandles} fs`);
	if (other > 0 && parts.length < 3) parts.push(`${other} other`);
	return { total: types.length, summary: parts.join(" · ") || `${types.length} active` };
}

function readOpenFdCounts(): { readonly openFds: number | null; readonly maxFds: number | null } {
	if (process.platform !== "linux") return { openFds: null, maxFds: null };
	let openFds: number | null = null;
	let maxFds: number | null = null;
	try {
		openFds = fs.readdirSync("/proc/self/fd").length;
	} catch {
		// Ignore unreadable /proc/self/fd.
	}
	try {
		const limitsText = fs.readFileSync("/proc/self/limits", "utf8");
		const match = limitsText.match(/^Max open files\s+(\d+|unlimited)\b/m);
		if (match?.[1] && match[1] !== "unlimited") {
			const n = Number(match[1]);
			if (Number.isFinite(n) && n > 0 && Number.isSafeInteger(n)) maxFds = n;
		}
	} catch {
		// Ignore unreadable limits.
	}
	return { openFds, maxFds };
}

/** Normalizes `process.constrainedMemory()` + cgroup `memory.max` (filtering Node 26's `UINT64_MAX` & Bun's `totalmem`). */
export function resolveConstrainedMemoryBytes(
	rawConstrained: number | undefined,
	hostTotalBytes: number,
	cgroupMemoryMaxText?: string | null,
): number | null {
	if (typeof cgroupMemoryMaxText === "string") {
		const trimmed = cgroupMemoryMaxText.trim();
		if (trimmed && trimmed !== "max") {
			const cgroupLimit = Number(trimmed);
			if (Number.isFinite(cgroupLimit) && cgroupLimit > 0 && cgroupLimit < hostTotalBytes) {
				return cgroupLimit;
			}
		}
	}
	if (
		typeof rawConstrained === "number" &&
		Number.isFinite(rawConstrained) &&
		rawConstrained > 0 &&
		rawConstrained < hostTotalBytes &&
		rawConstrained < Number.MAX_SAFE_INTEGER
	) {
		return rawConstrained;
	}
	return null;
}

class RuntimeMetricsCollector {
	#leaseUntilMono = -Infinity;
	#leaseTimer: ReturnType<typeof setTimeout> | null = null;
	#eld: (IntervalHistogram & { readonly count?: number }) | null = null;
	#gcObserver: PerformanceObserver | null = null;
	#gcCountWindow = 0;
	#gcMajorWindow = 0;
	#gcPauseMsWindow = 0;
	#gcMaxPauseMsWindow = 0;
	#prevMonoMs = 0;
	#prevCpu: NodeJS.CpuUsage | null = null;
	#prevElu: perfHooks.EventLoopUtilization | null = null;
	#prevRusage: NodeJS.ResourceUsage | null = null;
	#prevTotalAllocatedBytes: number | null = null;
	#bunJsc: BunJscModule | null = null;
	#bunJscLoaded = false;

	readonly #isBun = "Bun" in globalThis || typeof process.versions.bun === "string";

	#ensureLease(nowMono: number): boolean {
		const wasActive = nowMono < this.#leaseUntilMono;
		this.#leaseUntilMono = nowMono + 10_000;

		if (!wasActive) {
			try {
				const h = monitorEventLoopDelay({ resolution: ELD_RESOLUTION_MS }) as IntervalHistogram & {
					readonly count?: number;
				};
				h.enable();
				this.#eld = h;
			} catch {
				this.#eld = null;
			}

			if (!this.#isBun) {
				try {
					const majorKind = perfHooks.constants?.NODE_PERFORMANCE_GC_MAJOR ?? 4;
					const obs = new PerformanceObserver((list) => {
						for (const entry of list.getEntries()) {
							this.#gcCountWindow += 1;
							const dur = Number.isFinite(entry.duration) && entry.duration > 0 ? entry.duration : 0;
							this.#gcPauseMsWindow += dur;
							if (dur > this.#gcMaxPauseMsWindow) this.#gcMaxPauseMsWindow = dur;
							const detail = (entry as PerformanceEntry & { readonly detail?: { readonly kind?: number } })
								.detail;
							if (detail?.kind === majorKind) {
								this.#gcMajorWindow += 1;
							}
						}
					});
					obs.observe({ entryTypes: ["gc"] });
					this.#gcObserver = obs;
				} catch {
					this.#gcObserver = null;
				}
			}

			this.#gcCountWindow = 0;
			this.#gcMajorWindow = 0;
			this.#gcPauseMsWindow = 0;
			this.#gcMaxPauseMsWindow = 0;
			this.#prevMonoMs = nowMono;
			this.#prevCpu = process.cpuUsage();
			this.#prevElu =
				typeof performance.eventLoopUtilization === "function" ? performance.eventLoopUtilization() : null;
			this.#prevRusage = typeof process.resourceUsage === "function" ? process.resourceUsage() : null;
			this.#prevTotalAllocatedBytes = this.#readTotalAllocatedBytes();

			if (this.#isBun && !this.#bunJscLoaded) {
				this.#bunJscLoaded = true;
				const modName = "bun:jsc";
				void import(modName)
					.then((m: BunJscModule) => {
						this.#bunJsc = m;
					})
					.catch(() => {});
			}
		}

		this.#scheduleCleanup();
		return wasActive;
	}

	#scheduleCleanup(): void {
		if (this.#leaseTimer) return;
		const delay = Math.max(250, Math.ceil(this.#leaseUntilMono - performance.now()));
		this.#leaseTimer = setTimeout(() => {
			this.#leaseTimer = null;
			if (performance.now() < this.#leaseUntilMono) {
				this.#scheduleCleanup();
				return;
			}
			this.#eld?.disable();
			this.#eld = null;
			this.#gcObserver?.disconnect();
			this.#gcObserver = null;
		}, delay);
		this.#leaseTimer.unref?.();
	}

	#readTotalAllocatedBytes(): number | null {
		try {
			const raw = (v8.getHeapStatistics() as v8.HeapInfo & { readonly total_allocated_bytes?: number })
				.total_allocated_bytes;
			return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
		} catch {
			return null;
		}
	}

	read(nowMono: number, hostRamTotalBytes: number, cgroupDir: string | null): RuntimeMetricsSnapshot {
		const wasActive = this.#ensureLease(nowMono);
		const elapsedMs = nowMono - this.#prevMonoMs;
		const hasWindow = wasActive && elapsedMs >= 50;

		// 1. Process CPU (`user` + `sys` %)
		let cpuPercent: number | null = null;
		let cpuUserPercent: number | null = null;
		let cpuSysPercent: number | null = null;
		if (hasWindow && this.#prevCpu) {
			const delta = process.cpuUsage(this.#prevCpu);
			const wallUs = elapsedMs * 1000;
			if (wallUs > 0) {
				cpuUserPercent = roundTenths((delta.user / wallUs) * 100);
				cpuSysPercent = roundTenths((delta.system / wallUs) * 100);
				cpuPercent = roundTenths(((delta.user + delta.system) / wallUs) * 100);
			}
		}
		if (hasWindow) {
			this.#prevCpu = process.cpuUsage();
		}

		// 2. Event loop utilization & histogram lag (`ns / 1e6 - resolutionMs`)
		let eventLoopUtilizationPercent: number | null = null;
		if (hasWindow && this.#prevElu && typeof performance.eventLoopUtilization === "function") {
			const curElu = performance.eventLoopUtilization();
			const diff = performance.eventLoopUtilization(curElu, this.#prevElu);
			if (diff.active + diff.idle > 0 && Number.isFinite(diff.utilization)) {
				eventLoopUtilizationPercent = roundPercent(diff.utilization * 100);
			}
			this.#prevElu = curElu;
		}

		let eventLoopLagP50Ms: number | null = null;
		let eventLoopLagP95Ms: number | null = null;
		let eventLoopLagP99Ms: number | null = null;
		let eventLoopLagMaxMs: number | null = null;
		if (this.#eld && (this.#eld.count ?? 0) > 0) {
			const toLagMs = (ns: number): number | null =>
				Number.isFinite(ns) && ns >= 0 ? roundHundredths(Math.max(0, ns / 1e6 - ELD_RESOLUTION_MS)) : null;
			eventLoopLagP50Ms = toLagMs(this.#eld.percentile(50));
			eventLoopLagP95Ms = toLagMs(this.#eld.percentile(95));
			eventLoopLagP99Ms = toLagMs(this.#eld.percentile(99));
			eventLoopLagMaxMs = toLagMs(this.#eld.max);
			this.#eld.reset();
		}

		// 3. Resource usage deltas (page faults, context switches)
		let majorPageFaults: number | null = null;
		let majorPageFaultsDelta: number | null = null;
		let minorPageFaultsDelta: number | null = null;
		let voluntaryCtxSwitchesDelta: number | null = null;
		let involuntaryCtxSwitchesDelta: number | null = null;
		if (typeof process.resourceUsage === "function") {
			try {
				const curRu = process.resourceUsage();
				majorPageFaults = curRu.majorPageFault;
				if (hasWindow && this.#prevRusage) {
					majorPageFaultsDelta = Math.max(0, curRu.majorPageFault - this.#prevRusage.majorPageFault);
					minorPageFaultsDelta = Math.max(0, curRu.minorPageFault - this.#prevRusage.minorPageFault);
					voluntaryCtxSwitchesDelta = Math.max(
						0,
						curRu.voluntaryContextSwitches - this.#prevRusage.voluntaryContextSwitches,
					);
					involuntaryCtxSwitchesDelta = Math.max(
						0,
						curRu.involuntaryContextSwitches - this.#prevRusage.involuntaryContextSwitches,
					);
				}
				if (hasWindow || !this.#prevRusage) {
					this.#prevRusage = curRu;
				}
			} catch {
				// Ignore unsupported resourceUsage.
			}
		}

		// 4. Heap, allocator & engine-specific stats (V8 vs Bun JSC + mimalloc)
		let heapLimitBytes: number | null = null;
		let mallocedBytes: number | null = null;
		let peakMallocedBytes: number | null = null;
		let allocRateBytesPerSec: number | null = null;
		let nativeContexts: number | null = null;
		let detachedContexts: number | null = null;
		let heapOldUsedBytes: number | null = null;
		let heapNewUsedBytes: number | null = null;
		let heapCodeBytes: number | null = null;
		let jscObjectCount: number | null = null;
		let jscProtectedObjectCount: number | null = null;
		let mimallocCommittedBytes: number | null = null;
		let mimallocAbandonedPages: number | null = null;
		let allocatorName: string | null = null;

		const curAllocated = this.#readTotalAllocatedBytes();
		if (
			hasWindow &&
			curAllocated !== null &&
			this.#prevTotalAllocatedBytes !== null &&
			curAllocated >= this.#prevTotalAllocatedBytes
		) {
			allocRateBytesPerSec = Math.round(((curAllocated - this.#prevTotalAllocatedBytes) * 1000) / elapsedMs);
		}
		if (hasWindow || this.#prevTotalAllocatedBytes === null) {
			this.#prevTotalAllocatedBytes = curAllocated;
		}

		if (this.#isBun) {
			const jscStats = this.#bunJsc?.heapStats?.();
			if (jscStats) {
				heapLimitBytes = typeof jscStats.heapCapacity === "number" ? jscStats.heapCapacity : null;
				jscObjectCount = typeof jscStats.objectCount === "number" ? jscStats.objectCount : null;
				jscProtectedObjectCount =
					typeof jscStats.protectedObjectCount === "number" ? jscStats.protectedObjectCount : null;
				nativeContexts = typeof jscStats.globalObjectCount === "number" ? jscStats.globalObjectCount : null;
				const mi = jscStats.mimalloc;
				if (mi) {
					if (typeof mi.mimalloc_version === "number" && mi.mimalloc_version > 0) {
						const maj = Math.floor(mi.mimalloc_version / 10000);
						const min = Math.floor((mi.mimalloc_version % 10000) / 100);
						allocatorName = `mimalloc ${maj}.${min}`;
					} else {
						allocatorName = "mimalloc";
					}
					mallocedBytes = typeof mi.allocated?.current === "number" ? mi.allocated.current : null;
					peakMallocedBytes = typeof mi.allocated?.peak === "number" ? mi.allocated.peak : null;
					mimallocCommittedBytes = typeof mi.committed?.current === "number" ? mi.committed.current : null;
					mimallocAbandonedPages =
						typeof mi.pages_abandoned?.current === "number" ? mi.pages_abandoned.current : null;
				}
			}
		} else {
			try {
				const hs = v8.getHeapStatistics();
				heapLimitBytes = hs.heap_size_limit > 0 ? hs.heap_size_limit : null;
				mallocedBytes = hs.malloced_memory >= 0 ? hs.malloced_memory : null;
				peakMallocedBytes = hs.peak_malloced_memory >= 0 ? hs.peak_malloced_memory : null;
				nativeContexts = hs.number_of_native_contexts;
				detachedContexts = hs.number_of_detached_contexts;
			} catch {
				// Ignore V8 stat error.
			}
			try {
				let oldUsed = 0;
				let newUsed = 0;
				let codeUsed = 0;
				for (const sp of v8.getHeapSpaceStatistics()) {
					if (sp.space_name === "old_space" || sp.space_name === "large_object_space") {
						oldUsed += sp.space_used_size;
					} else if (sp.space_name === "new_space" || sp.space_name === "new_large_object_space") {
						newUsed += sp.space_used_size;
					} else if (
						sp.space_name === "code_space" ||
						sp.space_name === "code_large_object_space" ||
						sp.space_name === "trusted_space" ||
						sp.space_name === "trusted_large_object_space"
					) {
						codeUsed += sp.space_used_size;
					}
				}
				heapOldUsedBytes = oldUsed;
				heapNewUsedBytes = newUsed;
				heapCodeBytes = codeUsed;
			} catch {
				// Ignore heap space error.
			}
		}

		// 5. GC window stats (Node passive PerformanceObserver)
		let gcCountDelta: number | null = null;
		let gcMajorCountDelta: number | null = null;
		let gcPauseMsDelta: number | null = null;
		let gcMaxPauseMs: number | null = null;
		if (!this.#isBun && this.#gcObserver && hasWindow) {
			gcCountDelta = this.#gcCountWindow;
			gcMajorCountDelta = this.#gcMajorWindow;
			gcPauseMsDelta = roundHundredths(this.#gcPauseMsWindow);
			gcMaxPauseMs = roundHundredths(this.#gcMaxPauseMsWindow);
			this.#gcCountWindow = 0;
			this.#gcMajorWindow = 0;
			this.#gcPauseMsWindow = 0;
			this.#gcMaxPauseMsWindow = 0;
		}

		if (hasWindow) {
			this.#prevMonoMs = nowMono;
		}

		// 6. Memory ceiling, open FDs & active libuv resources
		const procExt = process as NodeJS.Process & {
			availableMemory?(): number;
			constrainedMemory?(): number;
			getActiveResourcesInfo?(): string[];
		};
		const rawAvail = typeof procExt.availableMemory === "function" ? procExt.availableMemory() : null;
		const availableMemoryBytes =
			typeof rawAvail === "number" && Number.isFinite(rawAvail) && rawAvail > 0 ? rawAvail : null;

		let cgroupMaxText: string | null = null;
		if (cgroupDir) {
			try {
				cgroupMaxText = fs.readFileSync(`${cgroupDir}/memory.max`, "utf8");
			} catch {
				// Ignore unreadable memory.max.
			}
		}
		const constrainedMemoryBytes = resolveConstrainedMemoryBytes(
			typeof procExt.constrainedMemory === "function" ? procExt.constrainedMemory() : undefined,
			hostRamTotalBytes,
			cgroupMaxText,
		);

		const { openFds, maxFds } = readOpenFdCounts();
		let activeResourcesTotal: number | null = null;
		let activeResourcesSummary: string | null = null;
		if (!this.#isBun && typeof procExt.getActiveResourcesInfo === "function") {
			try {
				const summarized = summarizeActiveResources(procExt.getActiveResourcesInfo());
				activeResourcesTotal = summarized.total;
				activeResourcesSummary = summarized.summary;
			} catch {
				// Ignore unsupported getActiveResourcesInfo.
			}
		}

		const versions = process.versions as NodeJS.ProcessVersions & {
			readonly bun?: string;
			readonly sqlite?: string;
			readonly webkit?: string;
		};
		const v8Ver = versions.v8 ? (versions.v8.split("-")[0] ?? versions.v8) : null;

		return {
			engine: this.#isBun ? "bun" : "node",
			runtimeVersion: this.#isBun ? (versions.bun ?? process.version.replace(/^v/, "")) : versions.node,
			vmName: this.#isBun ? "JavaScriptCore" : "V8",
			vmVersion: this.#isBun ? (versions.webkit ? versions.webkit.slice(0, 7) : null) : v8Ver,
			allocatorName,
			sqliteVersion: versions.sqlite ?? null,
			uptimeSec: Math.max(0, Math.round(process.uptime())),
			cpuPercent,
			cpuUserPercent,
			cpuSysPercent,
			eventLoopUtilizationPercent,
			eventLoopLagP50Ms,
			eventLoopLagP95Ms,
			eventLoopLagP99Ms,
			eventLoopLagMaxMs,
			heapLimitBytes,
			mallocedBytes,
			peakMallocedBytes,
			allocRateBytesPerSec,
			nativeContexts,
			detachedContexts,
			heapOldUsedBytes,
			heapNewUsedBytes,
			heapCodeBytes,
			jscObjectCount,
			jscProtectedObjectCount,
			mimallocCommittedBytes,
			mimallocAbandonedPages,
			availableMemoryBytes,
			constrainedMemoryBytes,
			gcCountDelta,
			gcMajorCountDelta,
			gcPauseMsDelta,
			gcMaxPauseMs,
			majorPageFaults,
			majorPageFaultsDelta,
			minorPageFaultsDelta,
			voluntaryCtxSwitchesDelta,
			involuntaryCtxSwitchesDelta,
			openFds,
			maxFds,
			activeResourcesTotal,
			activeResourcesSummary,
		};
	}
}

// --- Demand-driven Linux DRM / devfreq / sysfs / NVIDIA GPU collector ---

export interface ParsedDrmFdinfo {
	readonly clientId: string;
	readonly engineNs: Readonly<Record<string, number>>;
	readonly residentBytes: number;
}

function parseByteQuantity(rawVal: string, unit: string | undefined): number {
	const numVal = Number(rawVal);
	if (!Number.isFinite(numVal) || numVal < 0) return 0;
	switch ((unit ?? "B").toLowerCase()) {
		case "kib":
		case "kb":
			return numVal * 1024;
		case "mib":
		case "mb":
			return numVal * 1024 * 1024;
		case "gib":
		case "gb":
			return numVal * 1024 * 1024 * 1024;
		default:
			return numVal;
	}
}

export function parseDrmFdinfo(text: string): ParsedDrmFdinfo | null {
	if (!text.includes("drm-")) return null;
	let clientId = "";
	const engineNs: Record<string, number> = {};
	let residentBytes = 0;

	for (const line of text.split("\n")) {
		if (line.startsWith("drm-client-id:")) {
			clientId = line.slice("drm-client-id:".length).trim();
			continue;
		}
		const engMatch = line.match(/^drm-engine-([a-zA-Z0-9_-]+):\s+(\d+)\s+ns\b/);
		if (engMatch) {
			engineNs[engMatch[1]!] = Number(engMatch[2]!);
			continue;
		}
		const resMatch = line.match(/^drm-resident-([a-zA-Z0-9_-]+):\s+(\d+)(?:\s+([a-zA-Z]+))?/);
		if (resMatch) {
			residentBytes += parseByteQuantity(resMatch[2]!, resMatch[3]);
		}
	}

	if (!clientId && Object.keys(engineNs).length === 0 && residentBytes === 0) return null;
	return { clientId: clientId || "anon", engineNs, residentBytes };
}

interface DiscoveredDrmDevice {
	readonly id: string;
	readonly name: string;
	readonly driver: string;
	readonly renderNode: string;
	readonly deviceDir: string;
}

function friendlyGpuName(driver: string, rawSlotOrAlias: string): string {
	switch (driver) {
		case "i915":
		case "xe":
			return rawSlotOrAlias ? `Intel Graphics (${rawSlotOrAlias})` : "Intel Graphics";
		case "amdgpu":
			return rawSlotOrAlias ? `AMD Radeon (${rawSlotOrAlias})` : "AMD Radeon";
		case "panthor":
			return "ARM Mali GPU (Panthor)";
		case "panfrost":
			return "ARM Mali GPU (Panfrost)";
		case "msm":
			return "Qualcomm Adreno GPU";
		case "v3d":
		case "vc4":
			return "Broadcom VideoCore GPU";
		case "nouveau":
			return "NVIDIA GPU (Nouveau)";
		default:
			return rawSlotOrAlias ? `GPU (${driver} · ${rawSlotOrAlias})` : `GPU (${driver})`;
	}
}

async function readSmallFile(filePath: string, maxBytes = 8192): Promise<string | null> {
	try {
		const fh = await fsp.open(filePath, "r");
		try {
			const buf = Buffer.allocUnsafe(maxBytes);
			const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
			return buf.toString("utf8", 0, bytesRead);
		} finally {
			await fh.close();
		}
	} catch {
		return null;
	}
}

interface DrmHandleRef {
	readonly pid: string;
	readonly fd: string;
	readonly renderNode: string;
}

interface PreviousEngineState {
	readonly monoMs: number;
	readonly totalsNs: Readonly<Record<string, number>>;
}

export class LinuxGpuCollector {
	#snapshots: GpuDeviceSnapshot[] = [];
	readonly #busyHistory = new Map<string, (number | null)[]>();
	readonly #memHistory = new Map<string, (number | null)[]>();
	readonly #prevEngines = new Map<string, PreviousEngineState>();
	#devices: DiscoveredDrmDevice[] = [];
	#handles: DrmHandleRef[] = [];
	#nextDeviceScanMono = 0;
	#nextHandleScanMono = 0;
	#leaseUntilMono = 0;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#inflight = false;
	readonly #intervalMs: number;
	readonly #maxSamples: number;

	constructor(intervalMs = 2000, maxSamples = MAX_METER_SAMPLES) {
		this.#intervalMs = intervalMs;
		this.#maxSamples = maxSamples;
	}

	/** Renews demand and returns the latest cached GPU snapshots immediately without blocking the RPC. */
	read(): readonly GpuDeviceSnapshot[] {
		if (process.platform !== "linux") return [];
		const now = performance.now();
		this.#leaseUntilMono = now + 10_000;
		if (!this.#timer && !this.#inflight) {
			this.#schedule(0);
		}
		return this.#snapshots;
	}

	#schedule(delayMs: number): void {
		this.#timer = setTimeout(() => {
			this.#timer = null;
			void this.#tick();
		}, delayMs);
		this.#timer.unref?.();
	}

	async #tick(): Promise<void> {
		if (this.#inflight || performance.now() >= this.#leaseUntilMono) return;
		this.#inflight = true;
		try {
			await this.#collectOnce();
		} catch {
			// Never propagate transient sysfs/proc errors.
		} finally {
			this.#inflight = false;
			if (performance.now() < this.#leaseUntilMono) {
				this.#schedule(this.#intervalMs);
			}
		}
	}

	async #discoverDrmDevices(): Promise<DiscoveredDrmDevice[]> {
		const found: DiscoveredDrmDevice[] = [];
		try {
			const entries = await fsp.readdir("/sys/class/drm");
			for (const entry of entries) {
				if (!/^renderD\d+$/.test(entry) || found.length >= 4) continue;
				const deviceDir = path.join("/sys/class/drm", entry, "device");
				let driver = "drm";
				try {
					driver = path.basename(await fsp.readlink(path.join(deviceDir, "driver")));
				} catch {
					continue;
				}
				const uevent = (await readSmallFile(path.join(deviceDir, "uevent"), 2048)) ?? "";
				const pciSlot = uevent.match(/^PCI_SLOT_NAME=([^\r\n]+)$/m)?.[1]?.trim() ?? "";
				const id = pciSlot || entry;
				found.push({
					id,
					name: friendlyGpuName(driver, pciSlot),
					driver,
					renderNode: entry,
					deviceDir,
				});
			}
		} catch {
			// No /sys/class/drm available.
		}
		return found;
	}

	async #scanOpenRenderHandles(devices: readonly DiscoveredDrmDevice[]): Promise<DrmHandleRef[]> {
		if (devices.length === 0) return [];
		const renderTargets = new Set(devices.map((d) => `/dev/dri/${d.renderNode}`));
		const handles: DrmHandleRef[] = [];
		const deadline = performance.now() + 90;
		let ops = 0;

		try {
			const dir = await fsp.opendir("/proc");
			for await (const entry of dir) {
				if (!/^\d+$/.test(entry.name)) continue;
				if (++ops > 1024 || handles.length >= 128 || performance.now() >= deadline) break;
				const fdDirPath = `/proc/${entry.name}/fd`;
				try {
					const fds = await fsp.readdir(fdDirPath);
					for (const fd of fds.slice(0, 128)) {
						if (++ops > 4096 || performance.now() >= deadline) break;
						try {
							const target = await fsp.readlink(`${fdDirPath}/${fd}`);
							if (renderTargets.has(target)) {
								handles.push({
									pid: entry.name,
									fd,
									renderNode: path.basename(target),
								});
							}
						} catch {
							// Descriptor closed concurrently.
						}
					}
				} catch {
					// Unreadable foreign PID.
				}
			}
		} catch {
			// Ignore /proc scan error.
		}
		return handles;
	}

	async #readDevfreqMhz(deviceDir: string): Promise<{ curMhz: number | null; maxMhz: number | null }> {
		// 1. Direct Linux devfreq (`panthor`, `panfrost`, `msm`, etc.)
		try {
			const devfreqRoot = path.join(deviceDir, "devfreq");
			const subdirs = await fsp.readdir(devfreqRoot);
			if (subdirs[0]) {
				const sub = path.join(devfreqRoot, subdirs[0]);
				const curHz = Number((await readSmallFile(path.join(sub, "cur_freq"), 128))?.trim());
				const maxHz = Number((await readSmallFile(path.join(sub, "max_freq"), 128))?.trim());
				return {
					curMhz: Number.isFinite(curHz) && curHz > 0 ? curHz / 1_000_000 : null,
					maxMhz: Number.isFinite(maxHz) && maxHz > 0 ? maxHz / 1_000_000 : null,
				};
			}
		} catch {
			// Try Intel GT sysfs below.
		}
		// 2. Intel i915/xe GT frequency
		const curIntel = Number((await readSmallFile(path.join(deviceDir, "gt/gt0/rps_cur_freq_mhz"), 128))?.trim());
		const maxIntel = Number((await readSmallFile(path.join(deviceDir, "gt/gt0/rps_max_freq_mhz"), 128))?.trim());
		return {
			curMhz: Number.isFinite(curIntel) && curIntel > 0 ? curIntel : null,
			maxMhz: Number.isFinite(maxIntel) && maxIntel > 0 ? maxIntel : null,
		};
	}

	async #queryNvidiaSmiFallback(): Promise<GpuDeviceSnapshot[]> {
		if (!fs.existsSync("/dev/nvidiactl")) return [];
		const csv = await new Promise<string | null>((resolve) => {
			const child = execFile(
				"nvidia-smi",
				[
					"--query-gpu=index,name,utilization.gpu,memory.used,memory.total,clocks.current.graphics,clocks.max.graphics",
					"--format=csv,noheader,nounits",
				],
				{ timeout: 1200 },
				(err, stdout) => resolve(err ? null : stdout),
			);
			child.unref?.();
		});
		if (!csv) return [];
		const out: GpuDeviceSnapshot[] = [];
		for (const line of csv.trim().split("\n")) {
			const cols = line.split(",").map((c) => c.trim());
			if (cols.length < 5) continue;
			const id = `nvidia-${cols[0]}`;
			const name = cols[1] || "NVIDIA GPU";
			const busy = Number(cols[2]);
			const usedMib = Number(cols[3]);
			const totalMib = Number(cols[4]);
			const curMhz = Number(cols[5]);
			const maxMhz = Number(cols[6]);
			const busyPercent = Number.isFinite(busy) ? roundPercent(busy) : null;
			const memoryUsedBytes = Number.isFinite(usedMib) ? usedMib * 1024 * 1024 : null;
			const memoryTotalBytes = Number.isFinite(totalMib) && totalMib > 0 ? totalMib * 1024 * 1024 : null;
			const memPct =
				memoryUsedBytes !== null && memoryTotalBytes !== null && memoryTotalBytes > 0
					? roundPercent((memoryUsedBytes / memoryTotalBytes) * 100)
					: null;

			const nextBusy = pushSample(this.#busyHistory.get(id) ?? [], busyPercent, this.#maxSamples);
			const nextMem = pushSample(this.#memHistory.get(id) ?? [], memPct, this.#maxSamples);
			this.#busyHistory.set(id, nextBusy);
			this.#memHistory.set(id, nextMem);

			out.push({
				id,
				name,
				driver: "nvidia",
				busyPercent,
				busySeries: nextBusy,
				memoryUsedBytes,
				memoryTotalBytes,
				memorySeries: nextMem,
				clockCurMhz: Number.isFinite(curMhz) && curMhz > 0 ? curMhz : null,
				clockMaxMhz: Number.isFinite(maxMhz) && maxMhz > 0 ? maxMhz : null,
				engines: [],
			});
		}
		return out;
	}

	async #collectOnce(): Promise<void> {
		const nowMono = performance.now();
		if (nowMono >= this.#nextDeviceScanMono) {
			this.#devices = await this.#discoverDrmDevices();
			this.#nextDeviceScanMono = nowMono + 30_000;
			this.#nextHandleScanMono = 0;
		}

		if (this.#devices.length === 0) {
			this.#snapshots = await this.#queryNvidiaSmiFallback();
			return;
		}

		if (nowMono >= this.#nextHandleScanMono) {
			this.#handles = await this.#scanOpenRenderHandles(this.#devices);
			this.#nextHandleScanMono = nowMono + 6_000;
		}

		// Read unique DRM clients per device.
		const clientsByNode = new Map<string, Map<string, ParsedDrmFdinfo>>();
		for (const h of this.#handles) {
			const text = await readSmallFile(`/proc/${h.pid}/fdinfo/${h.fd}`, 8192);
			if (!text) continue;
			const parsed = parseDrmFdinfo(text);
			if (!parsed) continue;
			let map = clientsByNode.get(h.renderNode);
			if (!map) {
				map = new Map();
				clientsByNode.set(h.renderNode, map);
			}
			const dedupeKey = parsed.clientId !== "anon" ? parsed.clientId : `${h.pid}:${h.fd}`;
			if (!map.has(dedupeKey)) {
				map.set(dedupeKey, parsed);
			}
		}

		const nextSnapshots: GpuDeviceSnapshot[] = [];
		for (const dev of this.#devices) {
			// 1. Direct sysfs busy / VRAM (`amdgpu` exposes these directly)
			const sysfsBusyRaw = (await readSmallFile(path.join(dev.deviceDir, "gpu_busy_percent"), 64))?.trim();
			const sysfsBusy =
				sysfsBusyRaw !== undefined && sysfsBusyRaw !== "" && Number.isFinite(Number(sysfsBusyRaw))
					? roundPercent(Number(sysfsBusyRaw))
					: null;
			const sysfsVramUsedRaw = (await readSmallFile(path.join(dev.deviceDir, "mem_info_vram_used"), 64))?.trim();
			const sysfsVramTotalRaw = (await readSmallFile(path.join(dev.deviceDir, "mem_info_vram_total"), 64))?.trim();
			const sysfsVramUsed =
				sysfsVramUsedRaw && Number.isFinite(Number(sysfsVramUsedRaw)) ? Number(sysfsVramUsedRaw) : null;
			const sysfsVramTotal =
				sysfsVramTotalRaw && Number.isFinite(Number(sysfsVramTotalRaw)) && Number(sysfsVramTotalRaw) > 0
					? Number(sysfsVramTotalRaw)
					: null;

			// 2. DRM fdinfo engine deltas + resident bytes
			const clientMap = clientsByNode.get(dev.renderNode);
			const engineTotalsNs: Record<string, number> = {};
			let drmResidentBytes = 0;
			if (clientMap) {
				for (const client of clientMap.values()) {
					drmResidentBytes += client.residentBytes;
					for (const [eng, ns] of Object.entries(client.engineNs)) {
						engineTotalsNs[eng] = (engineTotalsNs[eng] ?? 0) + ns;
					}
				}
			}

			const prev = this.#prevEngines.get(dev.id);
			this.#prevEngines.set(dev.id, { monoMs: nowMono, totalsNs: engineTotalsNs });

			const engines: GpuEngineSnapshot[] = [];
			let fdinfoBusy: number | null = null;
			if (prev && nowMono > prev.monoMs) {
				const wallNs = (nowMono - prev.monoMs) * 1_000_000;
				let maxEngPct = 0;
				let hasEngine = false;
				for (const [eng, curNs] of Object.entries(engineTotalsNs)) {
					const prevNs = prev.totalsNs[eng];
					if (typeof prevNs === "number" && curNs >= prevNs && wallNs > 0) {
						const pct = roundPercent(((curNs - prevNs) / wallNs) * 100);
						engines.push({ name: eng, busyPercent: pct });
						if (pct > maxEngPct) maxEngPct = pct;
						hasEngine = true;
					}
				}
				if (hasEngine) {
					fdinfoBusy = maxEngPct;
				} else if (!clientMap || clientMap.size === 0) {
					// Zero active DRM render clients -> 0% busy!
					fdinfoBusy = 0;
				}
			}

			const { curMhz, maxMhz } = await this.#readDevfreqMhz(dev.deviceDir);
			const busyPercent = sysfsBusy ?? fdinfoBusy;
			const memoryUsedBytes = sysfsVramUsed ?? (drmResidentBytes > 0 ? drmResidentBytes : null);
			const memoryTotalBytes = sysfsVramTotal;
			const memPercent =
				memoryUsedBytes !== null && memoryTotalBytes !== null && memoryTotalBytes > 0
					? roundPercent((memoryUsedBytes / memoryTotalBytes) * 100)
					: null;

			const nextBusy = pushSample(this.#busyHistory.get(dev.id) ?? [], busyPercent, this.#maxSamples);
			const nextMem = pushSample(this.#memHistory.get(dev.id) ?? [], memPercent, this.#maxSamples);
			this.#busyHistory.set(dev.id, nextBusy);
			this.#memHistory.set(dev.id, nextMem);

			nextSnapshots.push({
				id: dev.id,
				name: dev.name,
				driver: dev.driver,
				busyPercent,
				busySeries: nextBusy,
				memoryUsedBytes,
				memoryTotalBytes,
				memorySeries: nextMem,
				clockCurMhz: curMhz,
				clockMaxMhz: maxMhz,
				engines,
			});
		}

		this.#snapshots = nextSnapshots;
	}
}

export interface NetworkCounters {
	readonly rxBytes: number;
	readonly txBytes: number;
}

/** Parses `/proc/net/dev` into per-interface byte counters (receive field 1, transmit field 9). */
export function parseProcNetDev(text: string): Map<string, NetworkCounters> {
	const counters = new Map<string, NetworkCounters>();
	for (const line of text.split("\n")) {
		const colon = line.indexOf(":");
		if (colon < 0) continue;
		const name = line.slice(0, colon).trim();
		const fields = line
			.slice(colon + 1)
			.trim()
			.split(/\s+/)
			.map(Number);
		const rxBytes = fields[0];
		const txBytes = fields[8];
		if (!name || rxBytes === undefined || txBytes === undefined) continue;
		if (!Number.isFinite(rxBytes) || !Number.isFinite(txBytes) || rxBytes < 0 || txBytes < 0) continue;
		counters.set(name, { rxBytes, txBytes });
	}
	return counters;
}

/**
 * Primary interface: the lowest-metric up default route in `/proc/net/route`. When no default
 * route can be read, the busiest non-loopback interface in `/proc/net/dev`. A routed primary
 * with no counters stays primary (unavailable) — no other interface is substituted.
 */
export function selectPrimaryNetworkInterface(
	routeText: string | null,
	counters: ReadonlyMap<string, NetworkCounters>,
): string | null {
	let best: { readonly name: string; readonly metric: number } | null = null;
	if (routeText) {
		for (const line of routeText.split("\n").slice(1)) {
			const cols = line.trim().split(/\s+/);
			const [name, destination, , flagsHex, , , metricText] = cols;
			if (!name || destination !== "00000000") continue;
			const flags = Number.parseInt(flagsHex ?? "", 16);
			const metric = Number(metricText);
			if (!Number.isFinite(flags) || (flags & 0x1) === 0 || !Number.isFinite(metric)) continue;
			if (!best || metric < best.metric) best = { name, metric };
		}
	}
	if (best) return best.name;
	let busiest: string | null = null;
	let busiestBytes = -1;
	for (const [name, counter] of counters) {
		if (name === "lo") continue;
		const total = counter.rxBytes + counter.txBytes;
		if (total > busiestBytes) {
			busiest = name;
			busiestBytes = total;
		}
	}
	return busiest;
}

export interface NetworkMetricsOptions {
	readonly platform?: NodeJS.Platform;
	readonly readText?: (filePath: string) => string | null;
}

/** Primary-interface rx/tx rates from counter deltas on the existing demand-driven sampling. */
export class NetworkMetricsCollector {
	#prev: { readonly name: string; readonly monoMs: number; readonly counters: NetworkCounters } | null = null;
	#rxSeries: (number | null)[] = [];
	#txSeries: (number | null)[] = [];
	readonly #maxSamples: number;
	readonly #platform: NodeJS.Platform;
	readonly #readText: (filePath: string) => string | null;

	constructor(maxSamples = MAX_METER_SAMPLES, options: NetworkMetricsOptions = {}) {
		this.#maxSamples = maxSamples;
		this.#platform = options.platform ?? process.platform;
		this.#readText =
			options.readText ??
			((filePath) => {
				try {
					return fs.readFileSync(filePath, "utf8");
				} catch {
					return null;
				}
			});
	}

	read(nowMono: number): NetworkMetricsSnapshot | null {
		// TODO(non-Linux): no primary-interface counters off Linux; network is silently unavailable.
		if (this.#platform !== "linux") return null;
		let routeText: string | null = null;
		let devText: string | null = null;
		try {
			routeText = this.#readText("/proc/net/route");
			devText = this.#readText("/proc/net/dev");
		} catch {
			// A throwing reader degrades to unavailable, never fails the sample.
			routeText = null;
			devText = null;
		}
		const counters = devText ? parseProcNetDev(devText) : new Map<string, NetworkCounters>();
		const name = selectPrimaryNetworkInterface(routeText, counters);
		const current = name ? counters.get(name) : undefined;
		let rxBytesPerSec: number | null = null;
		let txBytesPerSec: number | null = null;
		if (name && current && this.#prev?.name === name && nowMono > this.#prev.monoMs + 50) {
			const elapsedSec = (nowMono - this.#prev.monoMs) / 1000;
			const rxDelta = current.rxBytes - this.#prev.counters.rxBytes;
			const txDelta = current.txBytes - this.#prev.counters.txBytes;
			if (rxDelta >= 0 && txDelta >= 0) {
				rxBytesPerSec = Math.round(rxDelta / elapsedSec);
				txBytesPerSec = Math.round(txDelta / elapsedSec);
			}
		}
		this.#prev = name && current ? { name, monoMs: nowMono, counters: current } : null;
		this.#rxSeries = pushSample(this.#rxSeries, rxBytesPerSec, this.#maxSamples);
		this.#txSeries = pushSample(this.#txSeries, txBytesPerSec, this.#maxSamples);
		return {
			interface: name,
			available: current !== undefined,
			rxBytesPerSec,
			txBytesPerSec,
			totalBytesPerSec: rxBytesPerSec !== null && txBytesPerSec !== null ? rxBytesPerSec + txBytesPerSec : null,
			rxBytesPerSecSeries: [...this.#rxSeries],
			txBytesPerSecSeries: [...this.#txSeries],
		};
	}
}

export class SystemMetricsSampler {
	#ramSeries: number[] = [];
	#bufferCacheSeriesBytes: number[] = [];
	#swapSeries: number[] = [];
	#storageSeries: number[] = [];
	#storageTotalBytes: number | null = null;
	#ioSomeSeries: number[] = [];
	#ioFullSeries: number[] = [];
	#processRssSeriesBytes: number[] = [];
	readonly #cpu: CpuMetricsHistory;
	readonly #gpu: LinuxGpuCollector;
	readonly #psi = new PsiWindowTracker();
	readonly #io: IoMetricsCollector;
	readonly #network: NetworkMetricsCollector;
	readonly #runtime = new RuntimeMetricsCollector();
	readonly #workers = new WorkerFleetTracker();
	readonly #maxSamples: number;
	readonly #sampleIntervalMs: number;
	readonly #storagePath: () => string;
	readonly #hostRam: HostRamReadOptions;

	constructor(options?: {
		readonly maxSamples?: number;
		readonly sampleIntervalMs?: number;
		readonly storagePath?: () => string;
		readonly cpu?: CpuMetricsHistory;
		readonly gpu?: LinuxGpuCollector;
		readonly topologyFs?: BlockTopologyFs;
		readonly network?: NetworkMetricsCollector;
		readonly hostRam?: HostRamReadOptions;
	}) {
		this.#maxSamples = options?.maxSamples ?? MAX_METER_SAMPLES;
		this.#sampleIntervalMs = options?.sampleIntervalMs ?? 2000;
		this.#storagePath = options?.storagePath ?? (() => process.cwd());
		this.#cpu = options?.cpu ?? new CpuMetricsHistory(this.#sampleIntervalMs, this.#maxSamples);
		this.#gpu = options?.gpu ?? new LinuxGpuCollector(this.#sampleIntervalMs, this.#maxSamples);
		this.#io = new IoMetricsCollector(this.#maxSamples, options?.topologyFs);
		this.#network = options?.network ?? new NetworkMetricsCollector(this.#maxSamples);
		this.#hostRam = options?.hostRam ?? {};
	}

	async read(
		hostname = os.hostname(),
		workerFleetInput?: {
			readonly states?: Readonly<Record<string, WorkerRunnerStateLike>>;
			readonly pids?: readonly number[];
		},
		signal?: AbortSignal,
	): Promise<SystemMetricsSnapshot> {
		const nowMono = performance.now();
		this.#cpu.renew();
		const { cpuPercent, cpuSeries } = this.#cpu.peek();
		const { ram, swap } = await readHostRamAndSwap(signal, this.#hostRam);
		const targetPath = this.#storagePath();
		const storage = readStorageUsage(targetPath);
		const cgroupDir = readLinuxCgroupRelPath();

		const cpuPsi = this.#psi.readFile("cpu", "/proc/pressure/cpu", nowMono);
		const memoryPsi = this.#psi.readFile("memory", "/proc/pressure/memory", nowMono);
		const ioPsi = this.#psi.readFile("io", "/proc/pressure/io", nowMono);

		const workerIo = this.#workers.read(workerFleetInput?.states, workerFleetInput?.pids);
		const io = this.#io.read({
			nowMono,
			targetPath,
			cgroupDir,
			ram,
			workerIo,
		});
		const network = this.#network.read(nowMono);
		const processMemory = readLinuxProcessMemorySnapshot(cgroupDir);
		const runtime = this.#runtime.read(nowMono, ram.totalBytes, cgroupDir);
		const gpus = this.#gpu.read();

		this.#ramSeries = pushSample(this.#ramSeries, ram.percent, this.#maxSamples);
		this.#bufferCacheSeriesBytes =
			ram.bufferCacheBytes === null
				? []
				: pushSample(this.#bufferCacheSeriesBytes, ram.bufferCacheBytes, this.#maxSamples);
		this.#swapSeries = swap === null ? [] : pushSample(this.#swapSeries, swap.percent, this.#maxSamples);

		const nextStorageTotal = storage?.totalBytes ?? null;
		if (nextStorageTotal !== this.#storageTotalBytes) {
			this.#storageSeries = [];
			this.#storageTotalBytes = nextStorageTotal;
		}
		if (storage && storage.totalBytes > 0) {
			this.#storageSeries = pushSample(
				this.#storageSeries,
				roundPercent((storage.availableBytes / storage.totalBytes) * 100),
				this.#maxSamples,
			);
		}

		const effectiveSomePsi = ioPsi === null ? null : Math.max(ioPsi.someAvg10, ioPsi.windowStallPercent ?? 0);
		this.#ioSomeSeries =
			effectiveSomePsi === null ? [] : pushSample(this.#ioSomeSeries, effectiveSomePsi, this.#maxSamples);
		this.#ioFullSeries =
			ioPsi?.fullAvg10 == null ? [] : pushSample(this.#ioFullSeries, ioPsi.fullAvg10, this.#maxSamples);

		const rssBytes = processMemory.vmRssBytes ?? processMemory.rssBytes;
		this.#processRssSeriesBytes = pushSample(this.#processRssSeriesBytes, rssBytes, this.#maxSamples);

		const logicalCores = Math.max(1, os.cpus().length || 1);
		const loadAvg = os.loadavg().map((v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0));

		return {
			hostname,
			platform: process.platform,
			arch: process.arch,
			logicalCores,
			loadAvg,
			sampleIntervalMs: this.#sampleIntervalMs,
			cpuPercent,
			cpuSeries,
			ramPercent: ram.percent,
			ramUsedBytes: ram.usedBytes,
			ramTotalBytes: ram.totalBytes,
			ramSeries: [...this.#ramSeries],
			bufferCacheBytes: ram.bufferCacheBytes,
			bufferCacheSeriesBytes: [...this.#bufferCacheSeriesBytes],
			swapPercent: swap?.percent ?? null,
			swapUsedBytes: swap?.usedBytes ?? 0,
			swapTotalBytes: swap?.totalBytes ?? 0,
			swapSeries: [...this.#swapSeries],
			storageAvailableBytes: storage?.availableBytes ?? null,
			storageTotalBytes: storage?.totalBytes ?? null,
			storageAvailablePercentSeries: [...this.#storageSeries],
			ioPressureSomePercent: ioPsi?.someAvg10 ?? null,
			ioPressureFullPercent: ioPsi?.fullAvg10 ?? null,
			ioPressureSomeSeries: [...this.#ioSomeSeries],
			ioPressureFullSeries: [...this.#ioFullSeries],
			cpuPsi,
			memoryPsi,
			ioPsi,
			io,
			...(network ? { network } : {}),
			processMemory,
			processRssSeriesBytes: [...this.#processRssSeriesBytes],
			runtime,
			...(workerIo.fleet ? { workers: workerIo.fleet } : {}),
			gpus: [...gpus],
		};
	}
}
