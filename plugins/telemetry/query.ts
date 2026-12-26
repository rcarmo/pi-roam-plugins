// VictoriaMetrics (`/api/v1/export`) and Graphite Web (`/render?format=json`) weekly query engine for `rcarmo.telemetry`.
// Supports querying either the configured `<prefix>.<instance>` or all compatible `<prefix>.<instance>.usage.<provider>.<model>.*`
// instances stored on the backend, preserving raw export-time tuples without interpolating missing days.

import { PluginError } from "@earendil-works/pi-roam/v1";
import {
	emptyWeeklyReport,
	graphiteRoot,
	graphiteSegment,
	type TelemetryBackend,
	type TelemetryConfig,
	type TelemetryQueryScope,
	type TelemetryWeekly,
	utcWeekDays,
	WEEKLY_WINDOW_DAYS,
	type WeeklyDayBucket,
	type WeeklyInstanceSummary,
	type WeeklyModelSeries,
} from "./contract.ts";
import { telemetryPlugin } from "./plugin.ts";

const QUERY_TIMEOUT_MS = 15_000;
const METRIC_PATH_RE =
	/^([a-z0-9_-]+(?:\.[a-z0-9_-]+)*)\.([a-z0-9_-]+)\.usage\.([a-z0-9_-]+)\.([a-z0-9_-]+)\.(tokens\.(?:input|output|cache_read|cache_write|total|prompt|reasoning)|cost\.estimated_usd)$/i;

type RawTuple = {
	prefix: string;
	instance: string;
	provider: string;
	model: string;
	timestampMs: number;
	fields: Record<string, number>;
};

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

// Limit decoded bytes as reported content length can be absent or refer to compressed bytes.
const MAX_QUERY_BYTES = 16 * 1024 * 1024;
async function readQueryBody(response: Response): Promise<string> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let remaining = MAX_QUERY_BYTES;
	let text = "";
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) return text + decoder.decode();
			remaining -= chunk.value.byteLength;
			if (remaining < 0) {
				await reader.cancel().catch(() => {});
				throw new PluginError(telemetryPlugin.id("query-too-large"), "Metrics response exceeds 16 MiB.");
			}
			text += decoder.decode(chunk.value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}

function escapePromRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Builds a validated `http://<host>:<queryPort>` origin with IPv6 bracket support. */
export function buildQueryOrigin(host: string, queryPort: number): string {
	const trimmed = host.trim().replace(/^\[|\]$/g, "");
	if (!trimmed) {
		throw new PluginError(
			telemetryPlugin.id("missing-host"),
			"Configure a Graphite or VictoriaMetrics host before querying metrics.",
		);
	}
	const formattedHost = trimmed.includes(":") ? `[${trimmed}]` : trimmed;
	const parsed = new URL(`http://${formattedHost}:${queryPort}`);
	if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
		throw new PluginError(telemetryPlugin.id("invalid-query-origin"), "Invalid metrics query host or port.");
	}
	return parsed.origin;
}

/** Parses one `<prefix>.<instance>.usage.<provider>.<model>.<tail>` metric name. */
export function parseUsageMetricName(name: string): {
	prefix: string;
	instance: string;
	provider: string;
	model: string;
	tail: string;
} | null {
	const match = METRIC_PATH_RE.exec(name.trim());
	if (!match) return null;
	return {
		prefix: match[1]!.toLowerCase(),
		instance: match[2]!.toLowerCase(),
		provider: match[3]!.toLowerCase(),
		model: match[4]!.toLowerCase(),
		tail: match[5]!.toLowerCase(),
	};
}

/** Parses VictoriaMetrics `/api/v1/export` JSONL lines into validated raw observation tuples. */
export function parseVictoriaMetricsExport(jsonlText: string, windowStartMs: number, windowEndMs: number): RawTuple[] {
	const tuples = new Map<string, RawTuple>();
	const lines = jsonlText.split("\n");

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;
		const parsed = JSON.parse(line) as {
			metric?: Record<string, unknown>;
			values?: unknown[];
			timestamps?: unknown[];
		};
		if (!parsed.metric || typeof parsed.metric !== "object") continue;
		const metricKeys = Object.keys(parsed.metric);
		// Skip non-Graphite series carrying unexpected Prometheus scrape labels.
		if (!metricKeys.every((k) => k === "__name__")) continue;
		const metricName = parsed.metric.__name__;
		if (typeof metricName !== "string") continue;
		const meta = parseUsageMetricName(metricName);
		if (!meta) continue;
		if (!Array.isArray(parsed.values) || !Array.isArray(parsed.timestamps)) continue;
		const len = Math.min(parsed.values.length, parsed.timestamps.length);

		for (let i = 0; i < len; i++) {
			const val = Number(parsed.values[i]);
			const ts = Number(parsed.timestamps[i]);
			if (!Number.isFinite(val) || val < 0 || !Number.isFinite(ts)) continue;
			if (ts < windowStartMs || ts >= windowEndMs) continue;
			const tupleKey = `${meta.prefix}\0${meta.instance}\0${meta.provider}\0${meta.model}\0${ts}`;
			let tuple = tuples.get(tupleKey);
			if (!tuple) {
				tuple = {
					prefix: meta.prefix,
					instance: meta.instance,
					provider: meta.provider,
					model: meta.model,
					timestampMs: ts,
					fields: {},
				};
				tuples.set(tupleKey, tuple);
			}
			if (tuple.fields[meta.tail] === undefined) {
				tuple.fields[meta.tail] = val;
			}
		}
	}

	return [...tuples.values()].sort(
		(a, b) =>
			a.timestampMs - b.timestampMs || a.prefix.localeCompare(b.prefix) || a.instance.localeCompare(b.instance),
	);
}

/** Parses Graphite Web `/render?format=json` series array into raw observation tuples. */
export function parseGraphiteRenderJson(seriesList: unknown, windowStartMs: number, windowEndMs: number): RawTuple[] {
	if (!Array.isArray(seriesList)) return [];
	const tuples = new Map<string, RawTuple>();

	for (const entry of seriesList) {
		if (!entry || typeof entry !== "object") continue;
		const target = (entry as { target?: unknown }).target;
		const datapoints = (entry as { datapoints?: unknown }).datapoints;
		if (typeof target !== "string" || !Array.isArray(datapoints)) continue;
		const meta = parseUsageMetricName(target);
		if (!meta) continue;

		for (const pt of datapoints) {
			if (!Array.isArray(pt) || pt.length < 2 || pt[0] === null || pt[0] === undefined) continue;
			const val = Number(pt[0]);
			const tsMs = Number(pt[1]) * 1000;
			if (!Number.isFinite(val) || val < 0 || !Number.isFinite(tsMs)) continue;
			if (tsMs < windowStartMs || tsMs >= windowEndMs) continue;
			const tupleKey = `${meta.prefix}\0${meta.instance}\0${meta.provider}\0${meta.model}\0${tsMs}`;
			let tuple = tuples.get(tupleKey);
			if (!tuple) {
				tuple = {
					prefix: meta.prefix,
					instance: meta.instance,
					provider: meta.provider,
					model: meta.model,
					timestampMs: tsMs,
					fields: {},
				};
				tuples.set(tupleKey, tuple);
			}
			if (tuple.fields[meta.tail] === undefined) {
				tuple.fields[meta.tail] = val;
			}
		}
	}

	return [...tuples.values()].sort(
		(a, b) =>
			a.timestampMs - b.timestampMs || a.prefix.localeCompare(b.prefix) || a.instance.localeCompare(b.instance),
	);
}

/** Aggregates raw tuples into the 7-day `TelemetryWeekly` report without interpolating blank days. */
export function aggregateWeeklyTuples(
	tuples: readonly RawTuple[],
	options: {
		readonly now: number;
		readonly windowDays?: number;
		readonly scope: TelemetryQueryScope;
		readonly backend: TelemetryBackend;
		readonly queryEndpoint: string;
		readonly targetLabel: string;
	},
): TelemetryWeekly {
	const windowDays = options.windowDays ?? WEEKLY_WINDOW_DAYS;
	const base = emptyWeeklyReport({ ...options, windowDays });
	const dayKeys = base.days.map((d) => d.day);
	const dayIndex = new Map(dayKeys.map((d, idx) => [d, idx]));
	const days: WeeklyDayBucket[] = base.days.map((d) => ({ ...d }));

	const byRoute = new Map<
		string,
		{
			provider: string;
			model: string;
			batches: number;
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			reasoning: number;
			total: number;
			promptTokens: number;
			cost: number;
			dailyTokens: number[];
		}
	>();

	const byInstance = new Map<
		string,
		{
			id: string;
			prefix: string;
			instance: string;
			batches: number;
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			total: number;
			promptTokens: number;
			cost: number;
			observedDays: boolean[];
			dailyTokens: number[];
			dailyCacheRead: number[];
			dailyPrompt: number[];
			routes: Map<string, number[]>;
		}
	>();

	let observedFirstMs: number | null = null;
	let observedLastMs: number | null = null;

	for (const tuple of tuples) {
		const dayKey = new Date(tuple.timestampMs).toISOString().slice(0, 10);
		const dIdx = dayIndex.get(dayKey);
		if (dIdx === undefined) continue;

		const input = Math.round(tuple.fields["tokens.input"] ?? 0);
		const output = Math.round(tuple.fields["tokens.output"] ?? 0);
		const cacheReadRaw = tuple.fields["tokens.cache_read"];
		const cacheWriteRaw = tuple.fields["tokens.cache_write"];
		const cacheReported = cacheReadRaw !== undefined && cacheWriteRaw !== undefined;
		const cacheRead = Math.round(cacheReadRaw ?? 0);
		const cacheWrite = Math.round(cacheWriteRaw ?? 0);
		const reasoning = Math.round(tuple.fields["tokens.reasoning"] ?? 0);
		const categorySum = input + output + cacheRead + cacheWrite;
		const rawTotal = Math.round(tuple.fields["tokens.total"] ?? 0);
		// Reconcile to the 4 recorded categories so reasoning inside output is never added a second time.
		const total = categorySum > 0 ? categorySum : rawTotal;
		const promptTokens = input + cacheRead + cacheWrite;
		const cost = tuple.fields["cost.estimated_usd"] ?? 0;

		if (total <= 0 && cost <= 0 && tuple.fields["tokens.total"] === undefined) continue;

		if (observedFirstMs === null || tuple.timestampMs < observedFirstMs) observedFirstMs = tuple.timestampMs;
		if (observedLastMs === null || tuple.timestampMs > observedLastMs) observedLastMs = tuple.timestampMs;

		const dayBucket = days[dIdx]!;
		const nextInput = dayBucket.input + input;
		const nextOutput = dayBucket.output + output;
		const nextCacheRead = dayBucket.cacheRead + cacheRead;
		const nextCacheWrite = dayBucket.cacheWrite + cacheWrite;
		const nextPrompt = dayBucket.promptTokens + promptTokens;
		days[dIdx] = {
			...dayBucket,
			observed: true,
			batches: dayBucket.batches + 1,
			cacheReportedBatches: dayBucket.cacheReportedBatches + (cacheReported ? 1 : 0),
			input: nextInput,
			output: nextOutput,
			cacheRead: nextCacheRead,
			cacheWrite: nextCacheWrite,
			reasoning: dayBucket.reasoning + reasoning,
			total: dayBucket.total + total,
			promptTokens: nextPrompt,
			cost: dayBucket.cost + cost,
			hitRatePercent: nextPrompt > 0 ? (100 * nextCacheRead) / nextPrompt : null,
			writeRatePercent: nextPrompt > 0 ? (100 * nextCacheWrite) / nextPrompt : null,
		};

		const routeKey = `${tuple.provider}/${tuple.model}`;
		let route = byRoute.get(routeKey);
		if (!route) {
			route = {
				provider: tuple.provider,
				model: tuple.model,
				batches: 0,
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				reasoning: 0,
				total: 0,
				promptTokens: 0,
				cost: 0,
				dailyTokens: Array.from({ length: windowDays }, () => 0),
			};
			byRoute.set(routeKey, route);
		}
		route.batches += 1;
		route.input += input;
		route.output += output;
		route.cacheRead += cacheRead;
		route.cacheWrite += cacheWrite;
		route.reasoning += reasoning;
		route.total += total;
		route.promptTokens += promptTokens;
		route.cost += cost;
		route.dailyTokens[dIdx] = (route.dailyTokens[dIdx] ?? 0) + total;

		const instId = `${tuple.prefix}.${tuple.instance}`;
		let inst = byInstance.get(instId);
		if (!inst) {
			inst = {
				id: instId,
				prefix: tuple.prefix,
				instance: tuple.instance,
				batches: 0,
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
				promptTokens: 0,
				cost: 0,
				observedDays: Array.from({ length: windowDays }, () => false),
				dailyTokens: Array.from({ length: windowDays }, () => 0),
				dailyCacheRead: Array.from({ length: windowDays }, () => 0),
				dailyPrompt: Array.from({ length: windowDays }, () => 0),
				routes: new Map(),
			};
			byInstance.set(instId, inst);
		}
		inst.batches += 1;
		inst.input += input;
		inst.output += output;
		inst.cacheRead += cacheRead;
		inst.cacheWrite += cacheWrite;
		inst.total += total;
		inst.promptTokens += promptTokens;
		inst.cost += cost;
		inst.observedDays[dIdx] = true;
		inst.dailyTokens[dIdx] = (inst.dailyTokens[dIdx] ?? 0) + total;
		inst.dailyCacheRead[dIdx] = (inst.dailyCacheRead[dIdx] ?? 0) + cacheRead;
		inst.dailyPrompt[dIdx] = (inst.dailyPrompt[dIdx] ?? 0) + promptTokens;
		let instRouteDaily = inst.routes.get(routeKey);
		if (!instRouteDaily) {
			instRouteDaily = Array.from({ length: windowDays }, () => 0);
			inst.routes.set(routeKey, instRouteDaily);
		}
		instRouteDaily[dIdx] = (instRouteDaily[dIdx] ?? 0) + total;
	}

	const series: WeeklyModelSeries[] = [...byRoute.values()]
		.sort((a, b) => b.total - a.total || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
		.map((entry) => ({
			provider: entry.provider,
			model: entry.model,
			batches: entry.batches,
			input: entry.input,
			output: entry.output,
			cacheRead: entry.cacheRead,
			cacheWrite: entry.cacheWrite,
			reasoning: entry.reasoning,
			total: entry.total,
			promptTokens: entry.promptTokens,
			cost: entry.cost,
			hitRatePercent: entry.promptTokens > 0 ? (100 * entry.cacheRead) / entry.promptTokens : null,
			dailyTokens: entry.dailyTokens,
		}));

	const routeRank = new Map(series.map((s, idx) => [`${s.provider}/${s.model}`, idx]));

	const instances: WeeklyInstanceSummary[] = [...byInstance.values()]
		.sort((a, b) => b.total - a.total || a.id.localeCompare(b.id))
		.map((inst) => ({
			id: inst.id,
			prefix: inst.prefix,
			instance: inst.instance,
			batches: inst.batches,
			input: inst.input,
			output: inst.output,
			cacheRead: inst.cacheRead,
			cacheWrite: inst.cacheWrite,
			total: inst.total,
			promptTokens: inst.promptTokens,
			cost: inst.cost,
			hitRatePercent: inst.promptTokens > 0 ? (100 * inst.cacheRead) / inst.promptTokens : null,
			observedDays: inst.observedDays,
			dailyTokens: inst.dailyTokens,
			dailyHitRate: inst.dailyPrompt.map((prompt, idx) =>
				inst.observedDays[idx] && prompt > 0 ? (100 * (inst.dailyCacheRead[idx] ?? 0)) / prompt : null,
			),
			byRoute: [...inst.routes.entries()]
				.sort(([a], [b]) => (routeRank.get(a) ?? 9999) - (routeRank.get(b) ?? 9999))
				.map(([routeKey, dailyTokens]) => ({ routeKey, dailyTokens })),
		}));

	const totalsAcc = {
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
	};
	for (const day of days) {
		totalsAcc.batches += day.batches;
		totalsAcc.cacheReportedBatches += day.cacheReportedBatches;
		totalsAcc.input += day.input;
		totalsAcc.output += day.output;
		totalsAcc.cacheRead += day.cacheRead;
		totalsAcc.cacheWrite += day.cacheWrite;
		totalsAcc.reasoning += day.reasoning;
		totalsAcc.total += day.total;
		totalsAcc.promptTokens += day.promptTokens;
		totalsAcc.cost += day.cost;
	}

	return {
		scope: options.scope,
		backend: options.backend,
		queryEndpoint: options.queryEndpoint,
		targetLabel: options.targetLabel,
		startDate: base.startDate,
		endDate: base.endDate,
		generatedAt: base.generatedAt,
		observedFirst: observedFirstMs === null ? null : new Date(observedFirstMs).toISOString(),
		observedLast: observedLastMs === null ? null : new Date(observedLastMs).toISOString(),
		days,
		series,
		instances,
		totals: {
			...totalsAcc,
			hitRatePercent: totalsAcc.promptTokens > 0 ? (100 * totalsAcc.cacheRead) / totalsAcc.promptTokens : null,
			writeRatePercent: totalsAcc.promptTokens > 0 ? (100 * totalsAcc.cacheWrite) / totalsAcc.promptTokens : null,
		},
	};
}

async function queryGraphiteFallback(
	origin: string,
	prefix: string,
	instance: string,
	scope: TelemetryQueryScope,
	startSec: number,
	endSec: number,
	fetchImpl: FetchLike,
): Promise<RawTuple[]> {
	const targets =
		scope === "instance"
			? [`${prefix}.${instance}.usage.*.*.tokens.*`, `${prefix}.${instance}.usage.*.*.cost.estimated_usd`]
			: [`*.*.usage.*.*.tokens.*`, `*.*.usage.*.*.cost.estimated_usd`];

	const url = new URL(`${origin}/render`);
	for (const target of targets) {
		url.searchParams.append("target", target);
	}
	url.searchParams.set("from", String(startSec));
	url.searchParams.set("until", String(endSec));
	url.searchParams.set("format", "json");

	const res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(QUERY_TIMEOUT_MS) });
	if (!res.ok) {
		await res.body?.cancel();
		throw new PluginError(
			telemetryPlugin.id("query-failed"),
			`Metrics query failed with HTTP ${res.status} from ${origin}.`,
		);
	}
	const body: unknown = JSON.parse(await readQueryBody(res));
	return parseGraphiteRenderJson(body, startSec * 1000, endSec * 1000);
}

/** Probes `http://<host>:<queryPort>` to verify VictoriaMetrics or Graphite Web query availability. */
export async function probeQueryBackend(
	host: string,
	queryPort: number,
	fetchImpl: FetchLike = fetch,
): Promise<TelemetryBackend> {
	const origin = buildQueryOrigin(host, queryPort);
	const nowSec = Math.floor(Date.now() / 1000);
	const vmUrl = new URL(`${origin}/api/v1/export`);
	vmUrl.searchParams.set("match[]", '{__name__="piroam.__probe__.tokens.total"}');
	vmUrl.searchParams.set("start", String(nowSec - 60));
	vmUrl.searchParams.set("end", String(nowSec));

	const vmRes = await fetchImpl(vmUrl, { redirect: "error", signal: AbortSignal.timeout(5_000) });
	await vmRes.body?.cancel();
	if (vmRes.ok) {
		return "victoriametrics";
	}
	if (vmRes.status === 404 || vmRes.status === 405) {
		const grUrl = new URL(`${origin}/render`);
		grUrl.searchParams.set("target", "piroam.__probe__.tokens.total");
		grUrl.searchParams.set("from", "-1min");
		grUrl.searchParams.set("format", "json");
		const grRes = await fetchImpl(grUrl, { redirect: "error", signal: AbortSignal.timeout(5_000) });
		await grRes.body?.cancel();
		if (grRes.ok) {
			return "graphite";
		}
	}
	throw new PluginError(
		telemetryPlugin.id("query-probe-failed"),
		`Connected to Carbon TCP, but HTTP query endpoint ${origin} returned ${vmRes.status}.`,
	);
}

/** Queries `windowDays` UTC days of raw token & prompt-cache observations from VictoriaMetrics or Graphite Web. */
export async function queryWeeklyFromBackend(
	config: Pick<TelemetryConfig, "host" | "queryPort" | "prefix" | "instance">,
	scope: TelemetryQueryScope,
	now = Date.now(),
	fetchImpl: FetchLike = fetch,
	windowDays = WEEKLY_WINDOW_DAYS,
): Promise<TelemetryWeekly> {
	const prefix = graphiteRoot(config.prefix);
	const instance = graphiteSegment(config.instance);
	const targetLabel = scope === "all" ? "All compatible instances" : `${prefix}.${instance}`;

	if (!config.host.trim()) {
		return emptyWeeklyReport({
			now,
			windowDays,
			scope,
			backend: "unconfigured",
			queryEndpoint: null,
			targetLabel,
		});
	}

	const origin = buildQueryOrigin(config.host, config.queryPort);
	const days = utcWeekDays(now, windowDays);
	const startSec = Math.floor(Date.parse(`${days[0]!}T00:00:00Z`) / 1000);
	const endSec = Math.max(startSec + 60, Math.floor(now / 1000) + 1);

	const suffixRegex = `(tokens\\.(input|output|cache_read|cache_write|total|prompt|reasoning)|cost\\.estimated_usd)`;
	const regexBody =
		scope === "all"
			? `^.+\\.usage\\.[^.]+\\.[^.]+\\.${suffixRegex}$`
			: `^${escapePromRegex(prefix)}\\.${escapePromRegex(instance)}\\.usage\\.[^.]+\\.[^.]+\\.${suffixRegex}$`;
	const selector = `{__name__=~${JSON.stringify(regexBody)}}`;

	const vmUrl = new URL(`${origin}/api/v1/export`);
	vmUrl.searchParams.set("match[]", selector);
	vmUrl.searchParams.set("start", String(startSec));
	vmUrl.searchParams.set("end", String(endSec));

	let res: Response;
	try {
		res = await fetchImpl(vmUrl, { redirect: "error", signal: AbortSignal.timeout(QUERY_TIMEOUT_MS) });
	} catch (error) {
		throw new PluginError(
			telemetryPlugin.id("query-unreachable"),
			`Could not reach query endpoint ${origin}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (res.ok) {
		const text = await readQueryBody(res);
		const tuples = parseVictoriaMetricsExport(text, startSec * 1000, endSec * 1000);
		return aggregateWeeklyTuples(tuples, {
			now,
			windowDays,
			scope,
			backend: "victoriametrics",
			queryEndpoint: origin,
			targetLabel,
		});
	}

	await res.body?.cancel();
	if (res.status === 404 || res.status === 405) {
		const tuples = await queryGraphiteFallback(origin, prefix, instance, scope, startSec, endSec, fetchImpl);
		return aggregateWeeklyTuples(tuples, {
			now,
			windowDays,
			scope,
			backend: "graphite",
			queryEndpoint: origin,
			targetLabel,
		});
	}

	throw new PluginError(telemetryPlugin.id("query-failed"), `Query endpoint ${origin} returned HTTP ${res.status}.`);
}
