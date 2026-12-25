import { arr, int, invalid, num, obj, opt, type Static } from "@earendil-works/pi-roam/v1";
import { cards } from "../../shared/system-map/interaction.ts";
import type { SystemMapSpec } from "../../shared/system-map/schema.ts";
import { Id } from "./selection.ts";

const Series = arr(num(), { min: 1, max: 512 });
export const Samples = arr(
	obj({ node: Id, append: opt(Series), values: opt(Series), keep: opt(int({ min: 2, max: 512 })), level: opt(num()) }),
	{ min: 1, max: 64 },
);

/** A collector can change data, not chart type, card layout or other spec fields. */
export function sampleCharts(spec: SystemMapSpec, samples: Static<typeof Samples>): SystemMapSpec {
	const next = structuredClone(spec);
	const available = new Map(cards(next).map((n) => [n.id, n.chart]));
	for (const { node, append, values, keep, level } of samples) {
		const chart = available.get(node);
		if (!chart) throw invalid("args", `Missing chart or repeated card: ${node}`);
		available.delete(node);
		if ((append && values) || (keep !== undefined && !append) || (!append && !values && level === undefined))
			throw invalid("args", `Use append with optional keep, values, or level for ${node}.`);
		if (chart.type === "threshold" && (append || values || level === undefined || level < 0 || level > 1))
			throw invalid("args", `Supply only a level from 0 to 1 for threshold ${node}.`);
		if (level !== undefined) {
			if (chart.type === "bars" || !Number.isFinite(level)) throw invalid("args", `Invalid level for ${node}.`);
			chart.level = level;
		}
		const series = append ? [...(chart.values ?? []), ...append].slice(-(keep ?? 512)) : values;
		if (series) {
			if (!series.every(Number.isFinite)) throw invalid("args", `Use finite numbers for ${node}.`);
			chart.values = series;
		}
	}
	return next;
}
