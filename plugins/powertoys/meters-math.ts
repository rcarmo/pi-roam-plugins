// Pure sparkline geometry, unit formatting, and meter row resolution for `rcarmo.powertoys` system meters.

import type { GpuDeviceSnapshot, SystemMetricsSnapshot } from "./contract.ts";

export type MeterSeverity = "normal" | "warning" | "critical";

export interface ResolvedMeterRow {
	readonly id: string;
	readonly kind: "cpu" | "ram" | "storage" | "io" | "rss" | "gpu" | "swap" | "buf";
	readonly label: string;
	readonly value: string;
	readonly subtitle: string;
	readonly severity: MeterSeverity;
	readonly strokePath: string;
	readonly areaPath: string;
	readonly secondaryDashedPath?: string | undefined;
}

export const SPARKLINE_WIDTH = 56;
export const SPARKLINE_HEIGHT = 14;
export const MAX_METER_SAMPLES = 30;

export function sanitizeFiniteSeries(
	input: readonly (number | null | undefined)[],
	maxPoints = MAX_METER_SAMPLES,
): number[] {
	const cleaned: number[] = [];
	for (const raw of input) {
		if (typeof raw === "number" && Number.isFinite(raw)) {
			cleaned.push(raw);
		}
	}
	return cleaned.length > maxPoints ? cleaned.slice(cleaned.length - maxPoints) : cleaned;
}

export function clampPercentSeries(
	input: readonly (number | null | undefined)[],
	maxPoints = MAX_METER_SAMPLES,
): number[] {
	return sanitizeFiniteSeries(input, maxPoints).map((v) => Math.max(0, Math.min(100, v)));
}

export function buildSparklinePath(
	series: readonly number[],
	width = SPARKLINE_WIDTH,
	height = SPARKLINE_HEIGHT,
	bounds?: { readonly min?: number; readonly max?: number },
): string {
	const points = sanitizeFiniteSeries(series);
	if (points.length === 0) return "";

	const minVal = bounds?.min !== undefined && Number.isFinite(bounds.min) ? bounds.min : Math.min(...points);
	const maxVal = bounds?.max !== undefined && Number.isFinite(bounds.max) ? bounds.max : Math.max(...points);
	const padY = 1;
	const innerH = Math.max(2, height - padY * 2);

	if (!(maxVal > minVal)) {
		const y = (height / 2).toFixed(2);
		return `M 0 ${y} L ${width} ${y}`;
	}

	if (points.length === 1) {
		const norm = Math.max(0, Math.min(1, (points[0]! - minVal) / (maxVal - minVal)));
		const y = (padY + innerH * (1 - norm)).toFixed(2);
		return `M 0 ${y} L ${width} ${y}`;
	}

	return points
		.map((val, idx) => {
			const x = (idx / (points.length - 1)) * width;
			const norm = Math.max(0, Math.min(1, (val - minVal) / (maxVal - minVal)));
			const y = padY + innerH * (1 - norm);
			return `${idx === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
		})
		.join(" ");
}

/** Builds a segmented sparkline path preserving `null` gaps (such as missed CPU/GPU ticks). */
export function buildNullableSparklinePath(
	series: readonly (number | null)[],
	width = SPARKLINE_WIDTH,
	height = SPARKLINE_HEIGHT,
	bounds?: { readonly min?: number; readonly max?: number },
): string {
	const slice = series.length > MAX_METER_SAMPLES ? series.slice(series.length - MAX_METER_SAMPLES) : series;
	const valid = slice.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
	if (valid.length === 0) return "";

	const minVal = bounds?.min !== undefined && Number.isFinite(bounds.min) ? bounds.min : Math.min(...valid);
	const maxVal = bounds?.max !== undefined && Number.isFinite(bounds.max) ? bounds.max : Math.max(...valid);
	const padY = 1;
	const innerH = Math.max(2, height - padY * 2);
	const denom = Math.max(1, slice.length - 1);

	if (slice.length === 1 && valid.length === 1) {
		const norm = maxVal > minVal ? Math.max(0, Math.min(1, (valid[0]! - minVal) / (maxVal - minVal))) : 0.5;
		const y = (padY + innerH * (1 - norm)).toFixed(2);
		return `M 0 ${y} L ${width} ${y}`;
	}

	const cmds: string[] = [];
	let penDown = false;
	for (let i = 0; i < slice.length; i += 1) {
		const raw = slice[i];
		if (typeof raw !== "number" || !Number.isFinite(raw)) {
			penDown = false;
			continue;
		}
		const x = (i / denom) * width;
		const norm = maxVal > minVal ? Math.max(0, Math.min(1, (raw - minVal) / (maxVal - minVal))) : 0.5;
		const y = padY + innerH * (1 - norm);
		if (!penDown) {
			// Single isolated point gets a 2px horizontal tick so it remains visible.
			const nextValid = typeof slice[i + 1] === "number" && Number.isFinite(slice[i + 1]);
			if (!nextValid) {
				const x0 = Math.max(0, x - 1.5);
				const x1 = Math.min(width, x + 1.5);
				cmds.push(`M ${x0.toFixed(2)} ${y.toFixed(2)} L ${x1.toFixed(2)} ${y.toFixed(2)}`);
				continue;
			}
			cmds.push(`M ${x.toFixed(2)} ${y.toFixed(2)}`);
			penDown = true;
		} else {
			cmds.push(`L ${x.toFixed(2)} ${y.toFixed(2)}`);
		}
	}
	return cmds.join(" ");
}

export function buildSparklineAreaPath(
	series: readonly number[],
	width = SPARKLINE_WIDTH,
	height = SPARKLINE_HEIGHT,
	bounds?: { readonly min?: number; readonly max?: number },
): string {
	const line = buildSparklinePath(series, width, height, bounds);
	if (!line) return "";
	return `${line} L ${width} ${height} L 0 ${height} Z`;
}

export function formatBytesCompact(bytesInput: number | null | undefined): string {
	const bytes = Number(bytesInput);
	if (!Number.isFinite(bytes) || bytes <= 0) return "0B";
	const units = ["B", "K", "M", "G", "T"] as const;
	let idx = 0;
	let scaled = bytes;
	while (scaled >= 1000 && idx < units.length - 1) {
		scaled /= 1024;
		idx += 1;
	}
	const digits = scaled >= 100 || idx === 0 ? 0 : scaled >= 10 ? 0 : 1;
	return `${scaled.toFixed(digits)}${units[idx]}`;
}

export function formatPercentCompact(percent: number | null | undefined): string {
	if (typeof percent !== "number" || !Number.isFinite(percent)) return "—";
	return `${Math.round(Math.max(0, Math.min(100, percent)))}%`;
}

export function classifyUsageSeverity(percent: number | null | undefined, warnAt = 78, critAt = 92): MeterSeverity {
	if (typeof percent !== "number" || !Number.isFinite(percent)) return "normal";
	if (percent >= critAt) return "critical";
	if (percent >= warnAt) return "warning";
	return "normal";
}

export function resolveCurrentRssBytes(snapshot: SystemMetricsSnapshot): number {
	const vmRss = snapshot.processMemory.vmRssBytes;
	if (typeof vmRss === "number" && vmRss > 0) return vmRss;
	return Math.max(0, snapshot.processMemory.rssBytes);
}

function formatGpuValue(gpu: GpuDeviceSnapshot): string {
	if (typeof gpu.busyPercent === "number" && Number.isFinite(gpu.busyPercent)) {
		return formatPercentCompact(gpu.busyPercent);
	}
	if (
		typeof gpu.memoryUsedBytes === "number" &&
		typeof gpu.memoryTotalBytes === "number" &&
		gpu.memoryTotalBytes > 0
	) {
		return formatPercentCompact((gpu.memoryUsedBytes / gpu.memoryTotalBytes) * 100);
	}
	if (typeof gpu.clockCurMhz === "number" && gpu.clockCurMhz > 0) {
		return `${Math.round(gpu.clockCurMhz)}MHz`;
	}
	return "0%";
}

function formatGpuSubtitle(gpu: GpuDeviceSnapshot): string {
	const parts: string[] = [gpu.name];
	if (typeof gpu.busyPercent === "number") {
		parts.push(`${gpu.busyPercent.toFixed(1)}% busy`);
	}
	if (
		typeof gpu.memoryUsedBytes === "number" &&
		gpu.memoryUsedBytes > 0 &&
		typeof gpu.memoryTotalBytes === "number" &&
		gpu.memoryTotalBytes > 0
	) {
		parts.push(`${formatBytesCompact(gpu.memoryUsedBytes)} / ${formatBytesCompact(gpu.memoryTotalBytes)} VRAM`);
	} else if (typeof gpu.memoryUsedBytes === "number" && gpu.memoryUsedBytes > 0) {
		parts.push(`${formatBytesCompact(gpu.memoryUsedBytes)} DRM resident`);
	}
	if (typeof gpu.clockCurMhz === "number" && gpu.clockCurMhz > 0) {
		parts.push(
			typeof gpu.clockMaxMhz === "number" && gpu.clockMaxMhz > 0
				? `${Math.round(gpu.clockCurMhz)} / ${Math.round(gpu.clockMaxMhz)} MHz`
				: `${Math.round(gpu.clockCurMhz)} MHz`,
		);
	}
	return parts.join(" · ");
}

export function resolveSystemMeterRows(snapshot: SystemMetricsSnapshot): readonly ResolvedMeterRow[] {
	const rows: ResolvedMeterRow[] = [];

	// 1. CPU
	const cpuValid = sanitizeFiniteSeries(snapshot.cpuSeries);
	const cpuPadded = snapshot.cpuSeries.length === 1 ? [null, ...snapshot.cpuSeries] : snapshot.cpuSeries;
	rows.push({
		id: "cpu",
		kind: "cpu",
		label: "CPU",
		value: snapshot.cpuPercent === null ? "—" : formatPercentCompact(snapshot.cpuPercent),
		subtitle:
			snapshot.cpuPercent === null
				? `Sampling ${snapshot.logicalCores} logical cores…`
				: `${snapshot.cpuPercent.toFixed(1)}% across ${snapshot.logicalCores} cores · load ${snapshot.loadAvg.map((v) => v.toFixed(2)).join(" / ")}`,
		severity: classifyUsageSeverity(snapshot.cpuPercent, 75, 90),
		strokePath: buildNullableSparklinePath(cpuPadded, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
		areaPath:
			cpuValid.length >= 2
				? buildSparklineAreaPath(cpuValid, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 })
				: "",
	});

	// 2. Host RAM
	const ramClamped = clampPercentSeries(snapshot.ramSeries);
	rows.push({
		id: "ram",
		kind: "ram",
		label: "RAM",
		value: formatPercentCompact(snapshot.ramPercent),
		subtitle: `${formatBytesCompact(snapshot.ramUsedBytes)} / ${formatBytesCompact(snapshot.ramTotalBytes)} (${snapshot.ramPercent.toFixed(1)}%)${
			snapshot.bufferCacheBytes && snapshot.bufferCacheBytes > 0
				? ` · cache ${formatBytesCompact(snapshot.bufferCacheBytes)}`
				: ""
		}`,
		severity: classifyUsageSeverity(snapshot.ramPercent, 80, 92),
		strokePath: buildSparklinePath(ramClamped, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
		areaPath: buildSparklineAreaPath(ramClamped, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
	});

	// 3. Storage (`Free`)
	if (
		typeof snapshot.storageAvailableBytes === "number" &&
		typeof snapshot.storageTotalBytes === "number" &&
		snapshot.storageTotalBytes > 0
	) {
		const freePct = (snapshot.storageAvailableBytes / snapshot.storageTotalBytes) * 100;
		const usedPct = 100 - freePct;
		const storageSeries = clampPercentSeries(snapshot.storageAvailablePercentSeries);
		rows.push({
			id: "storage",
			kind: "storage",
			label: "Free",
			value: formatBytesCompact(snapshot.storageAvailableBytes),
			subtitle: `${formatBytesCompact(snapshot.storageAvailableBytes)} free of ${formatBytesCompact(snapshot.storageTotalBytes)} (${freePct.toFixed(1)}% available)`,
			severity: classifyUsageSeverity(usedPct, 85, 94),
			strokePath: buildSparklinePath(storageSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
			areaPath: buildSparklineAreaPath(storageSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
		});
	}

	// 4. Linux I/O Pressure (`I/O` PSI avg10)
	if (typeof snapshot.ioPressureSomePercent === "number" && snapshot.ioPressureSomeSeries.length > 0) {
		const someSeries = clampPercentSeries(snapshot.ioPressureSomeSeries);
		const fullSeries = clampPercentSeries(snapshot.ioPressureFullSeries);
		const someVal = snapshot.ioPressureSomePercent;
		rows.push({
			id: "io",
			kind: "io",
			label: "I/O",
			value: `${someVal < 10 ? someVal.toFixed(1) : Math.round(someVal)}%`,
			subtitle: `Linux PSI (10s stall): some ${someVal.toFixed(2)}%${
				typeof snapshot.ioPressureFullPercent === "number"
					? `, full ${snapshot.ioPressureFullPercent.toFixed(2)}%`
					: ""
			}`,
			severity: classifyUsageSeverity(someVal, 15, 40),
			strokePath: buildSparklinePath(someSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
			areaPath: buildSparklineAreaPath(someSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
			secondaryDashedPath:
				fullSeries.length > 0
					? buildSparklinePath(fullSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 })
					: undefined,
		});
	}

	// 5. Process RSS
	const currentRss = resolveCurrentRssBytes(snapshot);
	if (currentRss > 0 && snapshot.processRssSeriesBytes.length > 0) {
		const rssSeries = sanitizeFiniteSeries(snapshot.processRssSeriesBytes);
		rows.push({
			id: "rss",
			kind: "rss",
			label: "RSS",
			value: formatBytesCompact(currentRss),
			subtitle: `Server RSS ${formatBytesCompact(currentRss)} · heap ${formatBytesCompact(snapshot.processMemory.heapUsedBytes)} / ${formatBytesCompact(snapshot.processMemory.heapTotalBytes)}`,
			severity: "normal",
			strokePath: buildSparklinePath(rssSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0 }),
			areaPath: buildSparklineAreaPath(rssSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0 }),
		});
	}

	// 6. GPU devices (Linux DRM / Intel / AMD / ARM Mali Panthor / NVIDIA)
	for (let i = 0; i < snapshot.gpus.length; i += 1) {
		const gpu = snapshot.gpus[i]!;
		const label = snapshot.gpus.length > 1 ? `GPU${i}` : "GPU";
		const busyValid = sanitizeFiniteSeries(gpu.busySeries);
		const memValid = sanitizeFiniteSeries(gpu.memorySeries);
		const useBusy = busyValid.length > 0 || gpu.busyPercent !== null;
		const primarySeries = useBusy ? gpu.busySeries : gpu.memorySeries;
		const primaryValid = useBusy ? busyValid : memValid;
		const padded = primarySeries.length === 1 ? [null, ...primarySeries] : primarySeries;
		rows.push({
			id: `gpu-${gpu.id}`,
			kind: "gpu",
			label,
			value: formatGpuValue(gpu),
			subtitle: formatGpuSubtitle(gpu),
			severity: classifyUsageSeverity(gpu.busyPercent, 80, 95),
			strokePath: buildNullableSparklinePath(padded, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
			areaPath:
				primaryValid.length >= 2
					? buildSparklineAreaPath(primaryValid, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 })
					: "",
		});
	}

	// 7. Swap (`SWP`) when active on host
	if (typeof snapshot.swapPercent === "number" && snapshot.swapTotalBytes > 0) {
		const swapSeries = clampPercentSeries(snapshot.swapSeries);
		rows.push({
			id: "swap",
			kind: "swap",
			label: "SWP",
			value: formatPercentCompact(snapshot.swapPercent),
			subtitle: `${formatBytesCompact(snapshot.swapUsedBytes)} / ${formatBytesCompact(snapshot.swapTotalBytes)} swap used`,
			severity: classifyUsageSeverity(snapshot.swapPercent, 50, 85),
			strokePath: buildSparklinePath(swapSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
			areaPath: buildSparklineAreaPath(swapSeries, SPARKLINE_WIDTH, SPARKLINE_HEIGHT, { min: 0, max: 100 }),
		});
	}

	return rows;
}
