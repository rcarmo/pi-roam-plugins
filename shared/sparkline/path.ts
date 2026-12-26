/** Builds a segmented sparkline path preserving `null` gaps (such as missed CPU/GPU/I/O ticks). */
export function sparklinePath(
	series: readonly (number | null)[],
	width: number,
	height: number,
	bounds?: {
		readonly min?: number;
		readonly max?: number;
		readonly times?: readonly number[];
		readonly step?: number;
	},
): string {
	const valid = series.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
	if (valid.length === 0) return "";

	const minVal = bounds?.min !== undefined && Number.isFinite(bounds.min) ? bounds.min : Math.min(...valid);
	const maxVal = bounds?.max !== undefined && Number.isFinite(bounds.max) ? bounds.max : Math.max(...valid);
	const padY = 1;
	const innerH = Math.max(2, height - padY * 2);
	const denom = Math.max(1, series.length - 1);

	if (!bounds?.times && series.length === 1 && valid.length === 1) {
		const norm = maxVal > minVal ? Math.max(0, Math.min(1, (valid[0]! - minVal) / (maxVal - minVal))) : 0.5;
		const y = (padY + innerH * (1 - norm)).toFixed(2);
		return `M 0 ${y} L ${width} ${y}`;
	}

	const times = bounds?.times;
	const span = times ? times[times.length - 1]! - times[0]! : 0;
	const gap = (i: number) => times && bounds?.step && times[i]! - times[i - 1]! > bounds.step * 1.5;
	const cmds: string[] = [];
	let penDown = false;
	for (let i = 0; i < series.length; i += 1) {
		const raw = series[i];
		if (typeof raw !== "number" || !Number.isFinite(raw)) {
			penDown = false;
			continue;
		}
		const x = times && span > 0 ? ((times[i]! - times[0]!) / span) * width : (i / denom) * width;
		if (i > 0 && gap(i)) penDown = false;
		const norm = maxVal > minVal ? Math.max(0, Math.min(1, (raw - minVal) / (maxVal - minVal))) : 0.5;
		const y = padY + innerH * (1 - norm);
		if (!penDown) {
			// Single isolated point gets a 2px horizontal tick so it remains visible.
			const nextValid = typeof series[i + 1] === "number" && Number.isFinite(series[i + 1]) && !gap(i + 1);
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
