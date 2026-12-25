import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/server";
import { owner, TEST_MODEL_PROVIDER, testHarness, testPlugin, testServer } from "@earendil-works/pi-roam/v1/testing";
import {
	counterDelta,
	DAY_MS,
	DEFAULT_QUERY_PORT,
	graphiteRoot,
	graphiteSegment,
	metricPoints,
	parseTelemetryConfig,
	TelemetryAdmin,
	type TelemetryConfig,
	type TokenUsage,
} from "../contract.ts";
import {
	aggregateWeeklyTuples,
	parseGraphiteRenderJson,
	parseVictoriaMetricsExport,
	probeQueryBackend,
	queryWeeklyFromBackend,
} from "../query.ts";
import { sendCarbon, TokenTelemetryService } from "../service.ts";
import {
	MAX_DEDUP_AGE_MS,
	MAX_PROVIDER_CACHE_ROWS,
	MAX_SOURCE_ROWS,
	MAX_TELEMETRY_SPOOL_AGE_MS,
	MAX_TELEMETRY_SPOOL_BYTES,
	RETENTION_DAYS,
	TokenTelemetryStore,
} from "../store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const USAGE_ROOT = fileURLToPath(new URL("../../usage/", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const fn of cleanups.splice(0).reverse()) {
		await fn();
	}
});

async function tempDir(prefix = "telemetry-test-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

async function waitForCondition(predicate: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await new Promise((r) => setTimeout(r, 40));
	}
	throw new Error("Timed out waiting for condition");
}

async function startCarbonReceiver(): Promise<{
	readonly port: number;
	readonly payloads: string[];
	readonly connections: number[];
}> {
	const payloads: string[] = [];
	const connections: number[] = [];
	const server = createServer((socket) => {
		connections.push(Date.now());
		const chunks: Buffer[] = [];
		socket.on("data", (chunk: Buffer) => chunks.push(chunk));
		socket.on("end", () => {
			const text = Buffer.concat(chunks).toString("utf8");
			if (text.length > 0) payloads.push(text);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	);
	const { port } = server.address() as AddressInfo;
	return { port, payloads, connections };
}

async function startMockVictoriaMetrics(
	linesByAll: string,
	linesByInstance: string,
): Promise<{
	readonly queryPort: number;
	readonly requests: string[];
}> {
	const requests: string[] = [];
	const server = createHttpServer((req, res) => {
		const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
		requests.push(reqUrl.pathname + reqUrl.search);
		if (reqUrl.pathname === "/api/v1/export") {
			const match = reqUrl.searchParams.get("match[]") ?? "";
			res.writeHead(200, { "content-type": "application/x-ndjson" });
			if (match.includes("__probe__")) {
				res.end("");
				return;
			}
			res.end(match.includes("^.+\\\\.usage") ? linesByAll : linesByInstance);
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	);
	const { port: queryPort } = server.address() as AddressInfo;
	return { queryPort, requests };
}

const VALID_CONFIG: TelemetryConfig = {
	enabled: true,
	host: "127.0.0.1",
	port: 2003,
	queryPort: DEFAULT_QUERY_PORT,
	prefix: "PiRoam",
	instance: "MS-R1 / Host",
	intervalMinutes: 15,
};

const SAMPLE_USAGE: TokenUsage = {
	input: 10,
	output: 5,
	cache_read: 20,
	cache_write: 3,
	reasoning: 2,
	total: 38,
	cost: 0.0125,
};

it("refuses redirects, cancels probe bodies and bounds both metrics streams", async () => {
	const config = { host: "metrics.example", queryPort: 8428, instance: "fixture", prefix: "pi" };
	let cancelled = 0;
	const chunk = new Uint8Array(1024 * 1024);
	const stream = () =>
		new Response(
			new ReadableStream({
				pull(controller) {
					controller.enqueue(chunk);
				},
				cancel() {
					cancelled++;
				},
			}),
		);
	for (const fallback of [false, true]) {
		const fetcher = async (input: string | URL, init?: RequestInit) => {
			assert.equal(init?.redirect, "error");
			return fallback && String(input).includes("/api/v1/export") ? new Response("", { status: 404 }) : stream();
		};
		assert.equal(
			await probeQueryBackend(config.host, config.queryPort, fetcher),
			fallback ? "graphite" : "victoriametrics",
		);
		await assert.rejects(queryWeeklyFromBackend(config, "instance", Date.now(), fetcher), /16 MiB/);
	}
	assert.equal(cancelled, 4);
});

it("validates configuration boundaries (including queryPort default 8086) and normalises Graphite path segments", () => {
	assert.equal(DEFAULT_QUERY_PORT, 8086);
	assert.equal(RETENTION_DAYS, 30);
	assert.equal(MAX_TELEMETRY_SPOOL_AGE_MS, 30 * DAY_MS);
	assert.equal(MAX_DEDUP_AGE_MS, 30 * DAY_MS);
	assert.equal(graphiteSegment(" GPT-5.4 / mini "), "gpt-5_4_mini");
	assert.equal(graphiteRoot(" Homelab.PiRoam "), "homelab.piroam");

	const parsed = parseTelemetryConfig(VALID_CONFIG);
	assert.equal(parsed.prefix, "piroam");
	assert.equal(parsed.instance, "ms-r1_host");
	assert.equal(parsed.queryPort, 8086);

	const invalidInputs: unknown[] = [
		{ ...VALID_CONFIG, port: 0 },
		{ ...VALID_CONFIG, queryPort: 0 },
		{ ...VALID_CONFIG, queryPort: 65536 },
		{ ...VALID_CONFIG, intervalMinutes: 0 },
		{ ...VALID_CONFIG, intervalMinutes: 61 },
		{ ...VALID_CONFIG, host: "tcp://127.0.0.1:2003" },
		{ ...VALID_CONFIG, host: "127.0.0.1/metrics" },
		{ ...VALID_CONFIG, host: "host\ninjected.metric 1 1" },
		{ ...VALID_CONFIG, prefix: "..." },
		{ ...VALID_CONFIG, instance: "___" },
		{ ...VALID_CONFIG, enabled: true, host: "   " },
		{ ...VALID_CONFIG, extra: true },
	];
	for (const bad of invalidInputs) {
		assert.throws(() => parseTelemetryConfig(bad));
	}
});

it("aggregates VictoriaMetrics raw exports and Graphite render series across one or all compatible instances", async () => {
	const now = Date.UTC(2026, 11, 23, 18, 0, 0);
	const tsToday = now - 60_000;
	const tsThreeDaysAgo = now - 3 * DAY_MS;

	const makeVmSeries = (prefix: string, instance: string, provider: string, model: string, ts: number, mult = 1) =>
		Object.entries({
			"tokens.input": 100 * mult,
			"tokens.output": 50 * mult,
			"tokens.cache_read": 800 * mult,
			"tokens.cache_write": 50 * mult,
			"tokens.reasoning": 20 * mult,
			"tokens.total": 1000 * mult,
			"cost.estimated_usd": 0.05 * mult,
		})
			.map(([tail, val]) =>
				JSON.stringify({
					metric: { __name__: `${prefix}.${instance}.usage.${provider}.${model}.${tail}` },
					values: [val],
					timestamps: [ts],
				}),
			)
			.join("\n");

	const piroamJsonl = makeVmSeries("piroam", "cix", "github-copilot", "gpt-6_2-sol", tsToday, 1);
	const otherInstanceJsonl = makeVmSeries("alpha", "node1", "anthropic", "claude-opus-5_5", tsThreeDaysAgo, 2);
	// Duplicate line + scraped series with extra label (`job`) — duplicate must deduplicate, extra label must be ignored.
	const extraLabelLine = JSON.stringify({
		metric: { __name__: "piroam.cix.usage.github-copilot.gpt-6_2-sol.tokens.total", job: "scraped" },
		values: [999999],
		timestamps: [tsToday],
	});
	const combinedJsonl = [piroamJsonl, piroamJsonl, otherInstanceJsonl, extraLabelLine].join("\n");

	const tuples = parseVictoriaMetricsExport(combinedJsonl, now - 7 * DAY_MS, now + 1000);
	assert.equal(tuples.length, 2, "deduplicates identical raw samples and ignores extra-label series");

	const reportAll = aggregateWeeklyTuples(tuples, {
		now,
		scope: "all",
		backend: "victoriametrics",
		queryEndpoint: "http://127.0.0.1:8086",
		targetLabel: "All compatible instances",
	});

	assert.equal(reportAll.totals.total, 3000, "reconciles categories without double-counting reasoning");
	assert.equal(reportAll.instances.length, 2);
	assert.equal(reportAll.instances[0]?.id, "alpha.node1");
	assert.equal(reportAll.instances[1]?.id, "piroam.cix");
	// Days without batches stay `observed: false` with `hitRatePercent: null` (never fake 0%).
	assert.equal(reportAll.days[0]?.observed, false);
	assert.equal(reportAll.days[0]?.hitRatePercent, null);
	assert.equal(reportAll.days[6]?.observed, true);
	assert.ok(Math.abs((reportAll.totals.hitRatePercent ?? 0) - (2400 / 2850) * 100) < 0.001);

	// Verify automatic fallback to Graphite Web `/render?format=json` when `/api/v1/export` returns 404.
	const graphitePayload = [
		{
			target: "piroam.cix.usage.github-copilot.gpt-5_4.tokens.input",
			datapoints: [
				[20, Math.floor(tsToday / 1000)],
				[null, Math.floor(tsToday / 1000) - 60],
			],
		},
		{
			target: "piroam.cix.usage.github-copilot.gpt-5_4.tokens.output",
			datapoints: [[10, Math.floor(tsToday / 1000)]],
		},
		{
			target: "piroam.cix.usage.github-copilot.gpt-5_4.tokens.cache_read",
			datapoints: [[70, Math.floor(tsToday / 1000)]],
		},
		{
			target: "piroam.cix.usage.github-copilot.gpt-5_4.tokens.cache_write",
			datapoints: [[0, Math.floor(tsToday / 1000)]],
		},
		{
			target: "piroam.cix.usage.github-copilot.gpt-5_4.tokens.total",
			datapoints: [[100, Math.floor(tsToday / 1000)]],
		},
	];
	assert.equal(parseGraphiteRenderJson(graphitePayload, now - 7 * DAY_MS, now + 1000).length, 1);

	const fallbackReport = await queryWeeklyFromBackend(
		{ host: "127.0.0.1", queryPort: 8086, prefix: "piroam", instance: "cix" },
		"instance",
		now,
		async (url) => {
			const str = String(url);
			if (str.includes("/api/v1/export")) return new Response("not found", { status: 404 });
			return new Response(JSON.stringify(graphitePayload), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		},
	);
	assert.equal(fallbackReport.backend, "graphite");
	assert.equal(fallbackReport.totals.total, 100);
	assert.ok(Math.abs((fallbackReport.totals.hitRatePercent ?? 0) - (100 * 70) / 90) < 1e-9);

	// Also verify `metricPoints` and `counterDelta` helpers.
	const pts = metricPoints(
		{ prefix: "piroam", instance: "msr1" },
		[{ provider: "github-copilot", model: "gpt-5.4", usage: SAMPLE_USAGE }],
		100,
	);
	assert.equal(pts.find((p) => p.path.endsWith("tokens.total"))?.value, 38);
	assert.equal(counterDelta(SAMPLE_USAGE, SAMPLE_USAGE).total, 0);
});

it("runs SQLite in WAL mode, enforces 7-day retention + LRU caps, upgrades config.json, and queries mock VictoriaMetrics", async () => {
	const dir = await tempDir();
	const carbon = await startCarbonReceiver();
	let clock = Date.UTC(2026, 11, 23, 18, 0, 0);

	const vmLineInstance = JSON.stringify({
		metric: { __name__: "piroam.msr1.usage.github-copilot.gpt-5_4.tokens.total" },
		values: [70],
		timestamps: [clock - 30_000],
	});
	const vmLineAll = [
		vmLineInstance,
		JSON.stringify({
			metric: { __name__: "other.box2.usage.anthropic.claude-sonnet-4-6.tokens.total" },
			values: [130],
			timestamps: [clock - 30_000],
		}),
	].join("\n");
	const vm = await startMockVictoriaMetrics(vmLineAll, vmLineInstance);

	// Write a legacy `config.json` without `queryPort` to verify automatic upgrade to 8086.
	const telDir = join(dir, "telemetry");
	await cp(ROOT, join(dir, "unused-copy"), { recursive: false }).catch(() => {});
	const store = new TokenTelemetryStore(join(telDir, "usage.sqlite"));
	const modeRow = store.db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string };
	assert.equal(modeRow.journal_mode?.toLowerCase(), "wal");

	// Verify disk page reclamation via incremental_vacuum + WAL checkpoint.
	const chunk = `${"m".repeat(512 * 1024)}\n`;
	for (let i = 0; i < 10; i++) {
		store.db.prepare("INSERT INTO batches(created, payload) VALUES (?, ?)").run(clock, chunk);
	}
	store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	const peakBytes = statSync(join(telDir, "usage.sqlite")).size;
	assert.ok(peakBytes >= 5 * 1024 * 1024);
	store.discard();
	store.db.exec("PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);");
	assert.ok(statSync(join(telDir, "usage.sqlite")).size < peakBytes / 4);

	// Verify 7-day spool ceiling and LRU caps.
	store.event(
		{ id: "ev-1", provider: "openai", model: "gpt-5.4", usage: { input: 20, output: 10, total: 30 } },
		clock,
	);
	store.batch({ prefix: "piroam", instance: "msr1" }, clock - MAX_TELEMETRY_SPOOL_AGE_MS - 1_000);
	store.trim(clock);
	assert.equal(store.queued(), 0);
	const bigLine = `${"x".repeat(1024 * 1024)}\n`;
	for (let i = 0; i < 12; i++) {
		store.db.prepare("INSERT INTO batches(created, payload) VALUES (?, ?)").run(clock, bigLine);
	}
	store.trim(clock);
	assert.ok(store.spoolBytes() <= MAX_TELEMETRY_SPOOL_BYTES);
	store.discard();

	store.transaction(() => {
		for (let i = 0; i < MAX_PROVIDER_CACHE_ROWS + 20; i++) {
			store.saveProviderSlug(`thing-${i}`, `slug-${i}`, clock + i);
		}
		for (let i = 0; i < MAX_SOURCE_ROWS + 15; i++) {
			const src = `session:1:s-${i}`;
			store.markSource(src, clock + i);
			store.counter(
				src,
				{ id: "1:m", provider: "openai", model: "gpt", usage: { input: 1, output: 1, total: 2 } },
				true,
				clock + i,
			);
		}
		store.trim(clock + MAX_SOURCE_ROWS + 30);
	});
	const countRows = (table: string) =>
		Number((store.db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number | bigint }).count);
	assert.equal(countRows("providers"), MAX_PROVIDER_CACHE_ROWS);
	assert.equal(countRows("sources"), MAX_SOURCE_ROWS);
	store.close();

	// Legacy config without `queryPort` upgrades to `DEFAULT_QUERY_PORT` (8086).
	await writeFile(
		join(telDir, "config.json"),
		JSON.stringify({
			enabled: false,
			host: "127.0.0.1",
			port: carbon.port,
			prefix: "piroam",
			instance: "msr1",
			intervalMinutes: 15,
		}),
	);

	const service = new TokenTelemetryService({
		dataDir: dir,
		defaultInstance: "msr1",
		now: () => clock,
	});
	cleanups.push(() => service.close());
	await service.start();
	assert.equal((await service.config()).queryPort, 8086);

	const backend = await service.test({
		enabled: true,
		host: "127.0.0.1",
		port: carbon.port,
		queryPort: vm.queryPort,
		prefix: "piroam",
		instance: "msr1",
		intervalMinutes: 15,
	});
	assert.equal(backend, "victoriametrics");
	assert.equal(carbon.connections.length, 1);
	assert.equal(carbon.payloads.length, 0);

	await service.configure({
		enabled: true,
		host: "127.0.0.1",
		port: carbon.port,
		queryPort: vm.queryPort,
		prefix: "piroam",
		instance: "msr1",
		intervalMinutes: 15,
	});

	const singleRes = await service.queryWeekly("instance");
	assert.equal(singleRes.totals.total, 70);
	assert.equal(singleRes.instances.length, 1);

	const allRes = await service.queryWeekly("all");
	assert.equal(allRes.totals.total, 200);
	assert.equal(allRes.instances.length, 2);

	const thirtyDayRes = await service.queryWeekly("instance", 30);
	assert.equal(thirtyDayRes.days.length, 30);

	await service.recordUsageDeltas([
		{
			provider: "github-copilot",
			model: "gpt-5.4",
			delta: { input: 40, output: 20, total: 60 },
		},
	]);

	// Changing `queryPort` is permitted while exports are queued, whereas changing `prefix` is refused.
	await service.configure({
		enabled: true,
		host: "127.0.0.1",
		port: carbon.port,
		queryPort: vm.queryPort,
		prefix: "piroam",
		instance: "msr1",
		intervalMinutes: 10,
	});
	await assert.rejects(() =>
		service.configure({
			enabled: true,
			host: "127.0.0.1",
			port: carbon.port,
			queryPort: vm.queryPort,
			prefix: "fleet",
			instance: "msr1",
			intervalMinutes: 10,
		}),
	);

	clock += 60_000;
	assert.equal(await service.flush(true), 1);
	await waitForCondition(() => carbon.payloads.length === 1);
	assert.ok(carbon.payloads[0]!.includes("piroam.msr1.usage.github-copilot.gpt-5_4.tokens.total 60 "));

	await sendCarbon("127.0.0.1", carbon.port, "");
});

it("loads alongside rcarmo.usage and exports real session worker turns end-to-end without backfilling prior turns", async () => {
	const isolated = await tempDir("telemetry-isolated-");
	const telemetryDir = join(isolated, "telemetry");
	const usageDir = join(isolated, "usage");
	await cp(ROOT, telemetryDir, { recursive: true });
	await cp(USAGE_ROOT, usageDir, { recursive: true });

	const checkServer = await testPlugin(telemetryDir, { kind: "server" }, context);
	await checkServer.close(context);

	const carbon = await startCarbonReceiver();
	const vm = await startMockVictoriaMetrics("", "");
	const server = await testServer({ plugins: [usageDir, telemetryDir, TEST_MODEL_PROVIDER] }, context);
	cleanups.push(() => server.close(context));
	const harness = await testHarness(server, { plugins: [usageDir] }, context);
	cleanups.push(() => harness.close(context));

	harness.respond([fauxAssistantMessage("Pre-enablement reply")]);
	await harness.ask("Run before telemetry", context);

	const ownerClient = await server.client(await owner(server, context), context);
	const admin = ownerClient.hold(TelemetryAdmin, {}, context);
	cleanups.push(async () => admin.release());

	await admin.configure(
		{
			enabled: true,
			host: "127.0.0.1",
			port: carbon.port,
			queryPort: vm.queryPort,
			prefix: "piroam",
			instance: "e2e-box",
			intervalMinutes: 15,
		},
		context,
	);

	await new Promise((r) => setTimeout(r, 400));
	const initialFlush = await admin.flushNow({}, context);
	assert.equal(initialFlush.flushedBatches, 0, "does not backfill turns completed while disabled");

	harness.respond([fauxAssistantMessage("Tracked reply with sixteen characters of output text")]);
	await harness.ask("Run with telemetry enabled", context);

	await waitForCondition(async () => {
		const watch = await admin.status.watch(context);
		try {
			return watch.value.pendingSeries > 0;
		} finally {
			await watch.stop();
		}
	});

	const flushed = await admin.flushNow({}, context);
	assert.equal(flushed.flushedBatches, 1);
	await waitForCondition(() => carbon.payloads.length === 1);

	const lines = carbon.payloads[0]!;
	assert.match(lines, /piroam\.e2e-box\.usage\.faux\.[a-z0-9_-]+\.tokens\.output [1-9][0-9]* /);
	assert.match(lines, /piroam\.e2e-box\.usage\.faux\.[a-z0-9_-]+\.tokens\.total [1-9][0-9]* /);
	assert.match(lines, /piroam\.e2e-box\.usage\.faux\.[a-z0-9_-]+\.tokens\.prompt [1-9][0-9]* /);
	assert.deepEqual(harness.errors, []);
	assert.deepEqual(server.errors, []);
});
