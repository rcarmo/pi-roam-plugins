// Shared wire contract, validation, VictoriaMetrics/Graphite weekly chart schemas, and Carbon metric helpers.

import {
	arr,
	bool,
	checkValue,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	opt,
	PluginError,
	Server,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { telemetryPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const DEFAULT_CARBON_PORT = 2003;
export const DEFAULT_QUERY_PORT = 8086;
export const DEFAULT_METRIC_PREFIX = "piroam";
export const DEFAULT_INTERVAL_MINUTES = 15;
export const WEEKLY_WINDOW_DAYS = 7;
export const RETENTION_DAYS = 30;
export const DAY_MS = 86_400_000;
export const MAX_SAFE_COUNT = Number.MAX_SAFE_INTEGER;

export const TelemetryConfigSchema = obj({
	enabled: bool(),
	host: str({ max: 253 }),
	port: int({ min: 1, max: 65535 }),
	queryPort: int({ min: 1, max: 65535 }),
	prefix: str({ min: 1, max: 64 }),
	instance: str({ min: 1, max: 80 }),
	intervalMinutes: int({ min: 1, max: 60 }),
});

export type TelemetryConfig = Static<typeof TelemetryConfigSchema>;

export const TelemetryQueryScopeSchema = union([lit("instance"), lit("all")]);
export type TelemetryQueryScope = Static<typeof TelemetryQueryScopeSchema>;

export const TelemetryBackendSchema = union([lit("victoriametrics"), lit("graphite"), lit("unconfigured")]);
export type TelemetryBackend = Static<typeof TelemetryBackendSchema>;

export const TOKEN_FIELDS = ["input", "output", "cache_read", "cache_write", "reasoning", "total"] as const;
export const ACCOUNTING_FIELDS = [...TOKEN_FIELDS, "cache_write_1h", "cost"] as const;

const NonNegativeCount = num({ min: 0, max: MAX_SAFE_COUNT });

export const TokenUsageSchema = obj({
	cache_complete: opt(bool()),
	input: NonNegativeCount,
	output: NonNegativeCount,
	cache_read: opt(NonNegativeCount),
	cache_write: opt(NonNegativeCount),
	reasoning: opt(NonNegativeCount),
	cache_write_1h: opt(NonNegativeCount),
	total: NonNegativeCount,
	cost: opt(NonNegativeCount),
});

export type TokenUsage = Static<typeof TokenUsageSchema>;

export interface TelemetryUsage {
	readonly id: string;
	readonly provider: string;
	readonly model: string;
	readonly usage: TokenUsage;
}

export interface MetricPoint {
	readonly path: string;
	readonly value: number;
	readonly timestamp: number;
}

export const TelemetryStatusSchema = obj({
	config: TelemetryConfigSchema,
	metricPrefix: str(),
	pendingSeries: int({ min: 0 }),
	queuedBatches: int({ min: 0 }),
	queuedBytes: int({ min: 0 }),
	lastSuccess: union([str(), nul()]),
	lastError: union([str(), nul()]),
	droppedBatches: int({ min: 0 }),
});

export type TelemetryStatus = Static<typeof TelemetryStatusSchema>;

export const WeeklyDayBucketSchema = obj({
	day: str(),
	partial: bool(),
	observed: bool(),
	batches: int({ min: 0 }),
	cacheReportedBatches: int({ min: 0 }),
	input: NonNegativeCount,
	output: NonNegativeCount,
	cacheRead: NonNegativeCount,
	cacheWrite: NonNegativeCount,
	reasoning: NonNegativeCount,
	total: NonNegativeCount,
	promptTokens: NonNegativeCount,
	cost: NonNegativeCount,
	hitRatePercent: union([num(), nul()]),
	writeRatePercent: union([num(), nul()]),
});

export type WeeklyDayBucket = Static<typeof WeeklyDayBucketSchema>;

export const WeeklyModelSeriesSchema = obj({
	provider: str(),
	model: str(),
	batches: int({ min: 0 }),
	input: NonNegativeCount,
	output: NonNegativeCount,
	cacheRead: NonNegativeCount,
	cacheWrite: NonNegativeCount,
	reasoning: NonNegativeCount,
	total: NonNegativeCount,
	promptTokens: NonNegativeCount,
	cost: NonNegativeCount,
	hitRatePercent: union([num(), nul()]),
	dailyTokens: arr(NonNegativeCount, { min: 1, max: RETENTION_DAYS }),
});

export type WeeklyModelSeries = Static<typeof WeeklyModelSeriesSchema>;

export const WeeklyInstanceRouteSchema = obj({
	routeKey: str(),
	dailyTokens: arr(NonNegativeCount, { min: 1, max: RETENTION_DAYS }),
});

export const WeeklyInstanceSummarySchema = obj({
	id: str(),
	prefix: str(),
	instance: str(),
	batches: int({ min: 0 }),
	input: NonNegativeCount,
	output: NonNegativeCount,
	cacheRead: NonNegativeCount,
	cacheWrite: NonNegativeCount,
	total: NonNegativeCount,
	promptTokens: NonNegativeCount,
	cost: NonNegativeCount,
	hitRatePercent: union([num(), nul()]),
	observedDays: arr(bool(), { min: 1, max: RETENTION_DAYS }),
	dailyTokens: arr(NonNegativeCount, { min: 1, max: RETENTION_DAYS }),
	dailyHitRate: arr(union([num(), nul()]), { min: 1, max: RETENTION_DAYS }),
	byRoute: arr(WeeklyInstanceRouteSchema),
});

export type WeeklyInstanceSummary = Static<typeof WeeklyInstanceSummarySchema>;

export const WeeklyTotalsSchema = obj({
	batches: int({ min: 0 }),
	cacheReportedBatches: int({ min: 0 }),
	input: NonNegativeCount,
	output: NonNegativeCount,
	cacheRead: NonNegativeCount,
	cacheWrite: NonNegativeCount,
	reasoning: NonNegativeCount,
	total: NonNegativeCount,
	promptTokens: NonNegativeCount,
	cost: NonNegativeCount,
	hitRatePercent: union([num(), nul()]),
	writeRatePercent: union([num(), nul()]),
});

export type WeeklyTotals = Static<typeof WeeklyTotalsSchema>;

export const TelemetryWeeklySchema = obj({
	scope: TelemetryQueryScopeSchema,
	backend: TelemetryBackendSchema,
	queryEndpoint: union([str(), nul()]),
	targetLabel: str(),
	startDate: str(),
	endDate: str(),
	generatedAt: str(),
	observedFirst: union([str(), nul()]),
	observedLast: union([str(), nul()]),
	days: arr(WeeklyDayBucketSchema, { min: 1, max: RETENTION_DAYS }),
	series: arr(WeeklyModelSeriesSchema),
	instances: arr(WeeklyInstanceSummarySchema),
	totals: WeeklyTotalsSchema,
});

export type TelemetryWeekly = Static<typeof TelemetryWeeklySchema>;

/** Returns `windowDays` ordered UTC `YYYY-MM-DD` date keys ending on `now`'s UTC date. */
export function utcWeekDays(now: number, windowDays = WEEKLY_WINDOW_DAYS): string[] {
	const endMidnight = Math.floor(now / DAY_MS) * DAY_MS;
	const startMidnight = endMidnight - (windowDays - 1) * DAY_MS;
	const days: string[] = [];
	for (let t = startMidnight; t <= endMidnight; t += DAY_MS) {
		days.push(new Date(t).toISOString().slice(0, 10));
	}
	return days;
}

/** Builds an empty UTC report anchored at `now`. */
export function emptyWeeklyReport(options?: {
	readonly now?: number;
	readonly windowDays?: number;
	readonly scope?: TelemetryQueryScope;
	readonly backend?: TelemetryBackend;
	readonly queryEndpoint?: string | null;
	readonly targetLabel?: string;
}): TelemetryWeekly {
	const now = options?.now ?? Date.now();
	const dayKeys = utcWeekDays(now, options?.windowDays ?? WEEKLY_WINDOW_DAYS);
	const today = dayKeys[dayKeys.length - 1]!;
	return {
		scope: options?.scope ?? "instance",
		backend: options?.backend ?? "unconfigured",
		queryEndpoint: options?.queryEndpoint ?? null,
		targetLabel: options?.targetLabel ?? "piroam",
		startDate: dayKeys[0]!,
		endDate: today,
		generatedAt: new Date(now).toISOString(),
		observedFirst: null,
		observedLast: null,
		days: dayKeys.map((day) => ({
			day,
			partial: day === today,
			observed: false,
			batches: 0,
			cacheReportedBatches: 0,
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			reasoning: 0,
			total: 0,
			promptTokens: 0,
			cost: 0,
			hitRatePercent: null,
			writeRatePercent: null,
		})),
		series: [],
		instances: [],
		totals: {
			batches: 0,
			cacheReportedBatches: 0,
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			reasoning: 0,
			total: 0,
			promptTokens: 0,
			cost: 0,
			hitRatePercent: null,
			writeRatePercent: null,
		},
	};
}

/** Normalises one Graphite path segment to lower-case `[a-z0-9_-]` bounded to 128 characters. */
export function graphiteSegment(value: string): string {
	return (
		value
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 128) || "unknown"
	);
}

/** Normalises a dot-separated Graphite root prefix (such as `piroam` or `homelab.piroam`). */
export function graphiteRoot(prefix: string): string {
	const parts = prefix
		.trim()
		.split(".")
		.filter((part) => part.trim().length > 0)
		.map(graphiteSegment);
	return parts.join(".") || DEFAULT_METRIC_PREFIX;
}

/** Builds the `<prefix>.<instance>.usage` Graphite root for a configuration. */
export function telemetryMetricPrefix(config: Pick<TelemetryConfig, "prefix" | "instance">): string {
	return `${graphiteRoot(config.prefix)}.${graphiteSegment(config.instance)}.usage`;
}

/** Cache hit/write percentages require complete prompt counters across every contributing record. */
export function cacheUsageComplete(usage: TokenUsage): boolean {
	return usage.cache_complete !== false && usage.cache_read !== undefined && usage.cache_write !== undefined;
}

function invalidConfig(message: string): PluginError {
	return new PluginError(telemetryPlugin.id("invalid-config"), message);
}

/** Validates untrusted configuration input and rejects URL schemes, paths, whitespace, and Carbon line injection. */
export function parseTelemetryConfig(value: unknown): TelemetryConfig {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) {
		const allowedKeys = new Set(["enabled", "host", "port", "queryPort", "prefix", "instance", "intervalMinutes"]);
		for (const key of Object.keys(value)) {
			if (!allowedKeys.has(key)) {
				throw invalidConfig(`Unexpected telemetry setting "${key}".`);
			}
		}
	}
	const issue = checkValue(TelemetryConfigSchema, value);
	if (issue !== undefined) {
		throw invalidConfig(
			"Invalid telemetry settings: provide a host, Carbon port 1-65535, query port 1-65535, metric prefix, instance name, and interval of 1-60 minutes.",
		);
	}
	const typed = value as TelemetryConfig;
	const host = typed.host.trim();
	if (host && !/^[a-zA-Z0-9_.:[\]-]+$/.test(host)) {
		throw invalidConfig("Enter a hostname or IP address without a URL scheme, path, or whitespace.");
	}
	if (host.includes("://")) {
		throw invalidConfig("Enter a hostname or IP address without a URL scheme.");
	}
	if (!/[a-zA-Z0-9]/.test(typed.prefix)) {
		throw invalidConfig("Enter a metric prefix containing letters or numbers.");
	}
	if (!/[a-zA-Z0-9]/.test(typed.instance)) {
		throw invalidConfig("Enter an instance name containing letters or numbers.");
	}
	if (typed.enabled && !host) {
		throw invalidConfig("A Graphite / VictoriaMetrics host is required when export is enabled.");
	}
	return {
		enabled: typed.enabled,
		host: host.replace(/^\[|\]$/g, ""),
		port: typed.port,
		queryPort: typed.queryPort,
		prefix: graphiteRoot(typed.prefix),
		instance: graphiteSegment(typed.instance),
		intervalMinutes: typed.intervalMinutes,
	};
}

export function assertValidTokenUsage(usage: unknown): asserts usage is TokenUsage {
	const issue = checkValue(TokenUsageSchema, usage);
	if (issue !== undefined) {
		throw new PluginError(telemetryPlugin.id("invalid-usage"), `Invalid token usage payload: ${issue}`);
	}
}

/** Aggregates interval records by normalised provider/model and formats Carbon metric points. */
export function metricPoints(
	config: Pick<TelemetryConfig, "prefix" | "instance">,
	records: readonly Pick<TelemetryUsage, "provider" | "model" | "usage">[],
	timestamp: number,
): MetricPoint[] {
	const root = telemetryMetricPrefix(config);
	const grouped = new Map<string, TokenUsage>();
	for (const { provider, model, usage } of records) {
		assertValidTokenUsage(usage);
		const path = `${root}.${graphiteSegment(provider)}.${graphiteSegment(model)}`;
		const current = grouped.get(path);
		const totals: {
			cache_complete?: boolean;
			input: number;
			output: number;
			cache_read?: number;
			cache_write?: number;
			reasoning?: number;
			cache_write_1h?: number;
			total: number;
			cost?: number;
		} = current ? { ...current } : { input: 0, output: 0, total: 0, cache_complete: true };
		totals.cache_complete = totals.cache_complete === true && cacheUsageComplete(usage);
		for (const field of ACCOUNTING_FIELDS) {
			const val = usage[field];
			if (val !== undefined) {
				totals[field] = (totals[field] ?? 0) + val;
			}
		}
		grouped.set(path, totals);
	}

	return [...grouped].flatMap(([path, usage]) => {
		const points: MetricPoint[] = [];
		for (const field of TOKEN_FIELDS) {
			const val = usage[field];
			if (val !== undefined) {
				points.push({ path: `${path}.tokens.${field}`, value: val, timestamp });
			}
		}
		if (usage.cost !== undefined) {
			points.push({ path: `${path}.cost.estimated_usd`, value: usage.cost, timestamp });
		}
		if (cacheUsageComplete(usage) && usage.cache_read !== undefined && usage.cache_write !== undefined) {
			const prompt = usage.input + usage.cache_read + usage.cache_write;
			points.push({ path: `${path}.tokens.prompt`, value: prompt, timestamp });
			if (prompt > 0) {
				points.push({ path: `${path}.cache.hit_percent`, value: (usage.cache_read / prompt) * 100, timestamp });
				points.push({
					path: `${path}.cache.write_percent`,
					value: (usage.cache_write / prompt) * 100,
					timestamp,
				});
			}
		}
		return points;
	});
}

/** Computes non-negative monotonic deltas across cumulative usage snapshots. */
export function counterDelta(current: TokenUsage, previous: TokenUsage): TokenUsage {
	const delta: {
		cache_complete?: boolean;
		input: number;
		output: number;
		cache_read?: number;
		cache_write?: number;
		reasoning?: number;
		cache_write_1h?: number;
		total: number;
		cost?: number;
	} = { input: 0, output: 0, total: 0 };
	for (const field of ACCOUNTING_FIELDS) {
		const next = current[field];
		const before = previous[field];
		if (next !== undefined) {
			delta[field] = before === undefined ? next : Math.max(0, next - before);
		}
	}
	delta.cache_complete = cacheUsageComplete(current) && cacheUsageComplete(previous);
	return delta;
}

/** Owner-only remote contract for Graphite/VictoriaMetrics settings, 7-day queries, and live queue status. */
export const TelemetryAdmin = telemetryPlugin.remote("admin", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		status: TelemetryStatusSchema,
	},
	methods: {
		configure: method(TelemetryConfigSchema, TelemetryStatusSchema),
		test: method(TelemetryConfigSchema, obj({ ok: bool(), queryBackend: TelemetryBackendSchema })),
		flushNow: method(obj({}), obj({ flushedBatches: int({ min: 0 }), status: TelemetryStatusSchema })),
		discard: method(obj({ confirmed: bool() }), TelemetryStatusSchema),
		queryWeekly: method(
			obj({ scope: TelemetryQueryScopeSchema, windowDays: opt(int({ min: 1, max: RETENTION_DAYS })) }),
			TelemetryWeeklySchema,
		),
	},
});

/** Worker-safe read-only status contract for Code Mode introspection (`rcarmo__telemetry__status`). */
export const TelemetryWorkerReader = telemetryPlugin.remote("worker-reader", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		status: method(obj({}), TelemetryStatusSchema),
	},
});
