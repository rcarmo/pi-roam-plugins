import { arr, int, invalid, nul, num, obj, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { cards } from "../../shared/system-map/interaction.ts";
import { type SystemMapChartSpec, type SystemMapSpec, SystemMapStatusSchema } from "../../shared/system-map/schema.ts";
import { Id } from "./selection.ts";

const Series = arr(num(), { min: 1, max: 512 });
const sampleFields = {
	append: opt(Series),
	values: opt(Series),
	keep: opt(int({ min: 2, max: 512 })),
	level: opt(num()),
};
const Sample = obj({ node: Id, ...sampleFields });
export const Samples = arr(Sample, { min: 1, max: 64 });

// Only the scheduled script interface can publish card captions and status.
export const FeedUpdates = arr(
	obj({
		node: Id,
		...sampleFields,
		subtitle: opt(union([str({ max: 160 }), nul()])),
		status: opt(SystemMapStatusSchema),
	}),
	{ min: 1, max: 64 },
);

type Sample = Static<typeof Sample>;

function applyChartSample(chart: SystemMapChartSpec | undefined, { node, append, values, keep, level }: Sample) {
	if (!chart) throw invalid("args", `Missing chart for ${node}.`);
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

/** A direct sample can change chart data, not card fields or chart type. */
export function sampleCharts(spec: SystemMapSpec, samples: Static<typeof Samples>): SystemMapSpec {
	const next = structuredClone(spec);
	const available = new Map(cards(next).map((n) => [n.id, n.chart]));
	for (const sample of samples) {
		applyChartSample(available.get(sample.node), sample);
		available.delete(sample.node);
	}
	return next;
}

/** A script result updates existing cards as one batch. Unspecified fields stay unchanged. */
export function applyFeedUpdates(spec: SystemMapSpec, updates: Static<typeof FeedUpdates>): SystemMapSpec {
	const next = structuredClone(spec);
	const available = new Map(cards(next).map((n) => [n.id, n]));
	for (const update of updates) {
		const { node, append, values, keep, level, subtitle, status } = update;
		const card = available.get(node);
		if (!card) throw invalid("args", `Unknown or repeated card: ${node}.`);
		available.delete(node);
		if (append !== undefined || values !== undefined || keep !== undefined || level !== undefined)
			applyChartSample(card.chart, update);
		else if (subtitle === undefined && status === undefined) throw invalid("args", `No updates for ${node}.`);
		if (subtitle === null) delete card.subtitle;
		else if (subtitle !== undefined) card.subtitle = subtitle;
		if (status !== undefined) card.status = status;
	}
	return next;
}
