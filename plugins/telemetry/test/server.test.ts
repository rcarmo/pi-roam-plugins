import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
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
	graphiteRoot,
	graphiteSegment,
	metricPoints,
	parseTelemetryConfig,
	TelemetryAdmin,
	type TelemetryConfig,
	type TokenUsage,
} from "../contract.ts";
import { providerSlugFromKind, sendCarbon, TokenTelemetryService } from "../service.ts";
import { MAX_TELEMETRY_SPOOL_AGE_MS, MAX_TELEMETRY_SPOOL_BYTES, TokenTelemetryStore } from "../store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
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

const VALID_CONFIG: TelemetryConfig = {
	enabled: true,
	host: "127.0.0.1",
	port: 2003,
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

it("validates configuration boundaries and normalises Graphite path segments", () => {
	assert.equal(graphiteSegment(" GPT-5.4 / mini "), "gpt-5_4_mini");
	assert.equal(graphiteRoot(" Homelab.PiRoam "), "homelab.piroam");
	assert.equal(providerSlugFromKind("pi.providers.github-copilot"), "github-copilot");
	assert.equal(providerSlugFromKind("pi.radius.models"), "radius");
	assert.equal(providerSlugFromKind("pi.providers.compatible", "Llama.cpp LAN"), "llama_cpp_lan");

	const parsed = parseTelemetryConfig(VALID_CONFIG);
	assert.equal(parsed.prefix, "piroam");
	assert.equal(parsed.instance, "ms-r1_host");

	const invalidInputs: unknown[] = [
		{ ...VALID_CONFIG, port: 0 },
		{ ...VALID_CONFIG, port: 65536 },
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

it("aggregates interval sums, weighted cache percentages, and optional counters without double-counting reasoning", () => {
	const points = metricPoints(
		{ prefix: "piroam", instance: "msr1" },
		[
			{ provider: "GitHub-Copilot", model: "GPT-5.4", usage: SAMPLE_USAGE },
			{ provider: "github-copilot", model: "gpt-5/4", usage: SAMPLE_USAGE },
		],
		1_700_000_000,
	);

	assert.deepEqual(
		points.find((p) => p.path.endsWith("tokens.total")),
		{
			path: "piroam.msr1.usage.github-copilot.gpt-5_4.tokens.total",
			value: 76,
			timestamp: 1_700_000_000,
		},
	);
	assert.equal(points.find((p) => p.path.endsWith("tokens.reasoning"))?.value, 4);
	assert.equal(points.find((p) => p.path.endsWith("cost.estimated_usd"))?.value, 0.025);

	// Weighted cache percentage across different prompt lengths (10 prompt tokens + 90 prompt tokens = 100 total).
	const weighted = metricPoints(
		{ prefix: "piroam", instance: "msr1" },
		[
			{
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				usage: { input: 1, output: 2, cache_read: 9, cache_write: 0, total: 12 },
			},
			{
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				usage: { input: 90, output: 5, cache_read: 0, cache_write: 0, total: 95 },
			},
		],
		100,
	);
	assert.equal(weighted.find((p) => p.path.endsWith("tokens.prompt"))?.value, 100);
	assert.equal(weighted.find((p) => p.path.endsWith("cache.hit_percent"))?.value, 9);

	// Incomplete cache coverage omits prompt total and cache percentages rather than reporting 0%.
	const incomplete = metricPoints(
		{ prefix: "piroam", instance: "msr1" },
		[
			{
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				usage: { input: 1, output: 2, cache_read: 9, cache_write: 0, total: 12 },
			},
			{ provider: "anthropic", model: "claude-sonnet-4-6", usage: { input: 90, output: 5, total: 95 } },
		],
		100,
	);
	assert.equal(
		incomplete.some((p) => p.path.endsWith("tokens.prompt")),
		false,
	);
	assert.equal(
		incomplete.some((p) => p.path.endsWith("cache.hit_percent")),
		false,
	);

	// Documented zero cost stays 0, whereas undefined cost is omitted.
	const zeroCost = metricPoints(
		{ prefix: "piroam", instance: "msr1" },
		[{ provider: "local", model: "qwen", usage: { input: 4, output: 6, total: 10, cost: 0 } }],
		100,
	);
	assert.equal(zeroCost.find((p) => p.path.endsWith("cost.estimated_usd"))?.value, 0);
	const unknownCost = metricPoints(
		{ prefix: "piroam", instance: "msr1" },
		[{ provider: "local", model: "qwen", usage: { input: 4, output: 6, total: 10 } }],
		100,
	);
	assert.equal(
		unknownCost.some((p) => p.path.endsWith("cost.estimated_usd")),
		false,
	);
	assert.equal(counterDelta(SAMPLE_USAGE, SAMPLE_USAGE).total, 0);
});

it("persists deduplicated counters, guards destination changes, trims old spools, and delivers Carbon TCP batches", async () => {
	const dir = await tempDir();
	const carbon = await startCarbonReceiver();
	let clock = 1_700_000_000_000;

	const store = new TokenTelemetryStore(join(dir, "spool-test.sqlite"));
	cleanups.push(async () => store.close());
	store.event({ id: "ev-1", provider: "openai", model: "gpt-5.4", usage: { input: 20, output: 10, total: 30 } });
	store.batch({ prefix: "piroam", instance: "msr1" }, clock - MAX_TELEMETRY_SPOOL_AGE_MS - 1_000);
	store.trim(clock);
	assert.equal(store.queued(), 0, "expired batch trimmed immediately");
	assert.equal(Number(store.state("droppedBatches")), 1);

	const bigLine = `${"x".repeat(1024 * 1024)}\n`;
	for (let i = 0; i < 12; i++) {
		store.db.prepare("INSERT INTO batches(created, payload) VALUES (?, ?)").run(clock, bigLine);
	}
	store.trim(clock);
	assert.ok(store.spoolBytes() <= MAX_TELEMETRY_SPOOL_BYTES, "enforces 10 MiB spool ceiling");

	const service = new TokenTelemetryService({
		dataDir: dir,
		defaultInstance: "msr1",
		now: () => clock,
	});
	cleanups.push(() => service.close());
	await service.start();

	// Test connection opens TCP without sending metric lines.
	await service.test({
		enabled: true,
		host: "127.0.0.1",
		port: carbon.port,
		prefix: "piroam",
		instance: "msr1",
		intervalMinutes: 15,
	});
	await new Promise((r) => setTimeout(r, 40));
	assert.equal(carbon.connections.length, 1);
	assert.equal(carbon.payloads.length, 0);

	await service.configure({
		enabled: true,
		host: "127.0.0.1",
		port: carbon.port,
		prefix: "piroam",
		instance: "msr1",
		intervalMinutes: 15,
	});
	const epoch = await service.epoch();

	await service.ingestWorkerReport(
		"session-1",
		{
			epoch,
			baseline: [
				{
					id: "1:models:prov-1/gpt-5.4",
					providerRef: "prov-1",
					providerKind: "pi.providers.github-copilot",
					model: "gpt-5.4",
					usage: { input: 100, output: 50, cache_read: 0, cache_write: 0, total: 150, cost: 0.05 },
				},
			],
			current: [
				{
					id: "1:models:prov-1/gpt-5.4",
					providerRef: "prov-1",
					providerKind: "pi.providers.github-copilot",
					model: "gpt-5.4",
					usage: { input: 140, output: 70, cache_read: 10, cache_write: 0, total: 220, cost: 0.08 },
				},
			],
		},
		async () => "github-copilot",
	);

	assert.equal((await service.status()).pendingSeries, 1);

	// Changing host/prefix/instance while pending exports exist is refused until flushed or discarded.
	await assert.rejects(() =>
		service.configure({
			enabled: true,
			host: "127.0.0.1",
			port: carbon.port,
			prefix: "fleet",
			instance: "msr1",
			intervalMinutes: 15,
		}),
	);

	clock += 60_000;
	const flushed = await service.flush(true);
	assert.equal(flushed, 1);

	await waitForCondition(() => carbon.payloads.length === 1);
	const delivered = carbon.payloads[0]!;
	assert.ok(delivered.includes("piroam.msr1.usage.github-copilot.gpt-5_4.tokens.input 40 "));
	assert.ok(delivered.includes("piroam.msr1.usage.github-copilot.gpt-5_4.tokens.output 20 "));
	assert.ok(delivered.includes("piroam.msr1.usage.github-copilot.gpt-5_4.tokens.cache_read 10 "));
	assert.ok(delivered.includes("piroam.msr1.usage.github-copilot.gpt-5_4.tokens.total 70 "));

	await sendCarbon("127.0.0.1", carbon.port, "");
});

it("loads via testPlugin and exports real session worker turns end-to-end without backfilling prior turns", async () => {
	const isolated = await tempDir("telemetry-isolated-");
	await cp(ROOT, join(isolated, "telemetry"), { recursive: true });
	const pluginDir = join(isolated, "telemetry");

	const checkServer = await testPlugin(pluginDir, { kind: "server" }, context);
	await checkServer.close(context);

	const carbon = await startCarbonReceiver();
	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER] }, context);
	cleanups.push(() => server.close(context));
	const harness = await testHarness(server, { plugins: [pluginDir] }, context);
	cleanups.push(() => harness.close(context));

	// Turn 1 while telemetry is disabled: must NOT be backfilled when enabled later.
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
			prefix: "piroam",
			instance: "e2e-box",
			intervalMinutes: 15,
		},
		context,
	);

	// Give the worker's epoch watch a moment to baseline, then verify 0 historical backfill.
	await new Promise((r) => setTimeout(r, 400));
	const initialFlush = await admin.flushNow({}, context);
	assert.equal(initialFlush.flushedBatches, 0, "does not backfill turns completed while disabled");

	// Turn 2 while telemetry is enabled: exact delta must reach the Carbon TCP server.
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
