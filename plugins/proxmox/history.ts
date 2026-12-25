import { sparklinePath } from "../../shared/sparkline/path.ts";

export const NODE_KEYS = ["cpu", "memused", "memtotal", "rootused", "roottotal", "iowait", "netin", "netout"];
export const GUEST_KEYS = ["cpu", "mem", "maxmem", "diskread", "diskwrite", "netin", "netout"];
export const WIDTH = 160;
export const HEIGHT = 24;

function reading(value: unknown) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
export function fraction(used: unknown, total: unknown) {
	const n = reading(used),
		d = reading(total);
	return n !== null && d && n <= d ? n / d : null;
}

type Point = Record<string, unknown> & { time: number };
function isPoint(point: unknown): point is Point {
	return (
		!!point &&
		typeof point === "object" &&
		"time" in point &&
		typeof point.time === "number" &&
		point.time > 0 &&
		point.time < 8.64e12
	);
}

// PVE reports timestamps in seconds. Use each bucket's own capacity, not today's configuration.
export function buildHistory(raw: unknown, guest: boolean) {
	let points: Point[] = Array.isArray(raw) ? raw.filter(isPoint).sort((a, b) => a.time - b.time) : [];
	const intervals = points
		.slice(1)
		.map((point, i) => point.time - points[i]!.time)
		.filter((delta) => delta > 0);
	const step = intervals.length ? Math.min(...intervals) : 0;
	const first = points[0]?.time ?? 0;
	const end = points.at(-1)?.time ?? 0;
	// Let the inspector land on an omitted bucket without inventing a reading. Only fill a bounded, regular grid.
	const count = step ? (end - first) / step + 1 : 0;
	if (count > points.length && count <= 1024 && points.every(({ time }) => (time - first) % step === 0)) {
		const byTime = new Map(points.map((point) => [point.time, point]));
		points = Array.from({ length: count }, (_, i) => {
			const time = first + i * step;
			return byTime.get(time) ?? { time };
		});
	}
	const times = points.map((p) => p.time);
	const cpu = points.map((p) => fraction(p.cpu, 1));
	const ram = points.map((p) => (guest ? fraction(p.mem, p.maxmem) : fraction(p.memused, p.memtotal)));
	const root = points.map((p) => fraction(p.rootused, p.roottotal));
	const io = points.map((p) => fraction(p.iowait, 1));
	const rx = points.map((p) => reading(p.netin)),
		tx = points.map((p) => reading(p.netout));
	const reads = points.map((p) => reading(p.diskread)),
		writes = points.map((p) => reading(p.diskwrite));
	const ceiling = (a: typeof rx, b: typeof rx) => Math.max(1, ...a.concat(b).map((n) => n ?? 0));
	const network = ceiling(rx, tx),
		disk = ceiling(reads, writes);
	function line(
		label: "cpu" | "ram" | "rootDisk" | "ioWait" | "netIn" | "netOut" | "diskRead" | "diskWrite",
		values: typeof rx,
		max = 1,
		rate = false,
	) {
		const valid = values.filter((v) => v !== null);
		return {
			label,
			rate,
			max,
			values,
			mean: valid.length ? valid.reduce((sum, n) => sum + n, 0) / valid.length : null,
			peak: valid.length ? Math.max(...valid) : null,
			last: times[values.findLastIndex((v) => v !== null)] ?? 0,
			path: sparklinePath(values, WIDTH, HEIGHT, { min: 0, max, times, step }),
		};
	}
	const usage = [line("cpu", cpu), line("ram", ram), ...(guest ? [] : [line("rootDisk", root)])];
	const extra = [
		...(guest ? [line("diskRead", reads, disk, true), line("diskWrite", writes, disk, true)] : [line("ioWait", io)]),
		line("netIn", rx, network, true),
		line("netOut", tx, network, true),
	];
	const last = Math.max(...[...usage, ...extra].map((s) => s.last));
	return { usage, extra, times, step, first, end, last };
}

/** Pick the nearest timestamp on the same elapsed-time axis as the plotted line. */
export function nearestBucket(times: readonly number[], fraction: number): number {
	const first = times[0] ?? 0;
	const target = first + ((times.at(-1) ?? first) - first) * fraction;
	let low = 0;
	let high = Math.max(0, times.length - 1);
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		if (target > ((times[mid] ?? first) + (times[mid + 1] ?? first)) / 2) low = mid + 1;
		else high = mid;
	}
	return low;
}
