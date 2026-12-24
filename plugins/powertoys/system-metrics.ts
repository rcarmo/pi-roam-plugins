// Demand-driven host, process, storage, Linux PSI, and DRM/GPU sampler for `rcarmo.powertoys`.
// Only active sidebar or Code Mode demand schedules background CPU/GPU ticks; zero timers run when idle.

import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { GpuDeviceSnapshot, GpuEngineSnapshot, ProcessMemorySnapshot, SystemMetricsSnapshot } from "./contract.ts";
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

	const usedBytes = Math.max(0, totalBytes - Math.min(availableBytes, totalBytes));
	const percent = roundPercent((usedBytes / totalBytes) * 100);
	return { totalBytes, usedBytes, percent, bufferCacheBytes };
}

export function parseLinuxSwapMeminfo(text: string): SwapUsageReading | null {
	const totalBytes = parseKbLine(text, "SwapTotal");
	const freeBytes = parseKbLine(text, "SwapFree");
	if (!totalBytes || freeBytes === null || totalBytes <= 0) return null;
	const usedBytes = Math.max(0, totalBytes - Math.min(freeBytes, totalBytes));
	const percent = roundPercent((usedBytes / totalBytes) * 100);
	return { totalBytes, usedBytes, percent };
}

export function parseLinuxIoPressure(text: string): LinuxIoPressureReading | null {
	const lines = text.split("\n");
	const readAvg10 = (kind: string): number | null => {
		const line = lines.find((l) => l.startsWith(`${kind} `));
		const raw = line?.match(/(?:^|\s)avg10=(\d+(?:\.\d+)?)(?=\s|$)/)?.[1];
		if (raw === undefined) return null;
		const val = Number(raw);
		return Number.isFinite(val) && val >= 0 && val <= 100 ? val : null;
	};
	const somePercent = readAvg10("some");
	return somePercent === null ? null : { somePercent, fullPercent: readAvg10("full") };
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

function readHostRamAndSwap(): { readonly ram: RamUsageReading; readonly swap: SwapUsageReading | null } {
	if (process.platform === "linux") {
		try {
			const meminfo = fs.readFileSync("/proc/meminfo", "utf8");
			const ram = parseLinuxRamMeminfo(meminfo);
			const swap = parseLinuxSwapMeminfo(meminfo);
			if (ram) return { ram, swap };
		} catch {
			// Fall back to os counters below.
		}
	}
	const totalBytes = os.totalmem();
	const freeBytes = os.freemem();
	const usedBytes = Math.max(0, totalBytes - freeBytes);
	const percent = totalBytes > 0 ? roundPercent((usedBytes / totalBytes) * 100) : 0;
	return {
		ram: { totalBytes, usedBytes, percent, bufferCacheBytes: null },
		swap: null,
	};
}

function readLinuxIoPressureFromProc(): LinuxIoPressureReading | null {
	if (process.platform !== "linux") return null;
	try {
		return parseLinuxIoPressure(fs.readFileSync("/proc/pressure/io", "utf8"));
	} catch {
		return null;
	}
}

function readProcessMemorySnapshot(): ProcessMemorySnapshot {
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
		try {
			const cgroupText = fs.readFileSync("/proc/self/cgroup", "utf8");
			const line = cgroupText.split("\n").find((entry) => entry.startsWith("0::"));
			if (line) {
				const rel = line.slice(3).trim();
				const full = rel && rel !== "/" ? `/sys/fs/cgroup${rel}/memory.current` : "/sys/fs/cgroup/memory.current";
				const raw = Number(fs.readFileSync(full, "utf8").trim());
				if (Number.isFinite(raw) && raw >= 0) cgroupMemoryBytes = raw;
			}
		} catch {
			// Ignore outside cgroup v2.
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
	readonly #maxSamples: number;
	readonly #sampleIntervalMs: number;
	readonly #storagePath: () => string;

	constructor(options?: {
		readonly maxSamples?: number;
		readonly sampleIntervalMs?: number;
		readonly storagePath?: () => string;
		readonly cpu?: CpuMetricsHistory;
		readonly gpu?: LinuxGpuCollector;
	}) {
		this.#maxSamples = options?.maxSamples ?? MAX_METER_SAMPLES;
		this.#sampleIntervalMs = options?.sampleIntervalMs ?? 2000;
		this.#storagePath = options?.storagePath ?? (() => process.cwd());
		this.#cpu = options?.cpu ?? new CpuMetricsHistory(this.#sampleIntervalMs, this.#maxSamples);
		this.#gpu = options?.gpu ?? new LinuxGpuCollector(this.#sampleIntervalMs, this.#maxSamples);
	}

	read(hostname = os.hostname()): SystemMetricsSnapshot {
		this.#cpu.renew();
		const { cpuPercent, cpuSeries } = this.#cpu.peek();
		const { ram, swap } = readHostRamAndSwap();
		const storage = readStorageUsage(this.#storagePath());
		const ioPressure = readLinuxIoPressureFromProc();
		const processMemory = readProcessMemorySnapshot();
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

		this.#ioSomeSeries =
			ioPressure === null ? [] : pushSample(this.#ioSomeSeries, ioPressure.somePercent, this.#maxSamples);
		this.#ioFullSeries =
			ioPressure?.fullPercent == null
				? []
				: pushSample(this.#ioFullSeries, ioPressure.fullPercent, this.#maxSamples);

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
			ioPressureSomePercent: ioPressure?.somePercent ?? null,
			ioPressureFullPercent: ioPressure?.fullPercent ?? null,
			ioPressureSomeSeries: [...this.#ioSomeSeries],
			ioPressureFullSeries: [...this.#ioFullSeries],
			processMemory,
			processRssSeriesBytes: [...this.#processRssSeriesBytes],
			gpus: [...gpus],
		};
	}
}
