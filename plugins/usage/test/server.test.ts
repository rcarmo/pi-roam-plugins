import assert from "node:assert/strict";
import { cp, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	collectedByKey,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type Host,
	type PiRoamPrincipal,
	sessionOf,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testPlugin,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import {
	type CacheRebillEvent,
	DAY_MS,
	detectPromptCacheRebills,
	RETENTION_DAYS,
	UsageAdmin,
	UsagePanePreference,
	type UsageReport,
} from "../contract.ts";
import { SessionUsageFeed } from "../own.ts";
import { LocalUsageStore, MAX_RETENTION_MS } from "../store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const fn of cleanups.splice(0).reverse()) await fn();
});

const preferencesStub = defineFacet((host) => {
	host.serve(Preferences, {
		compose: (entries, { report }) => collectedByKey(entries, ({ name }) => name, report),
	});
});

it("enforces 30-day retention, migrates legacy telemetry baselines, and detects consecutive prompt-cache re-bills", async () => {
	assert.equal(RETENTION_DAYS, 30);
	assert.equal(MAX_RETENTION_MS, 30 * DAY_MS);

	const dir = await mkdtemp(join(tmpdir(), "usage-store-test-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));

	// Seed a legacy `telemetry/usage.sqlite` with an existing session counter baseline so migration can be verified.
	const legacyPath = join(dir, "telemetry", "usage.sqlite");
	await cp(ROOT, join(dir, "telemetry"), { recursive: false }).catch(() => {});
	const { mkdirSync } = await import("node:fs");
	mkdirSync(join(dir, "telemetry"), { recursive: true });
	const legacyDb = new DatabaseSync(legacyPath);
	legacyDb.exec(`
		CREATE TABLE sources (source TEXT PRIMARY KEY, updated INTEGER NOT NULL);
		CREATE TABLE counters (source TEXT NOT NULL, id TEXT NOT NULL, usage TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(source, id));
		CREATE TABLE providers (thing TEXT PRIMARY KEY, slug TEXT NOT NULL, updated INTEGER NOT NULL);
	`);
	const now = Date.UTC(2026, 11, 24, 12, 0, 0);
	legacyDb.prepare("INSERT INTO sources VALUES (?, ?)").run("sess-migrated", now);
	legacyDb
		.prepare("INSERT INTO counters VALUES (?, ?, ?, ?)")
		.run("sess-migrated", "conv:1:gen:p1/gpt-5.4", JSON.stringify({ input: 100, output: 50, total: 150 }), now);
	legacyDb.prepare("INSERT INTO providers VALUES (?, ?, ?)").run("thing-1", "openai", now);
	legacyDb.close();

	const store = new LocalUsageStore(join(dir, "usage", "ledger.sqlite"), legacyPath);
	cleanups.push(async () => store.close());
	assert.equal(store.providerSlug("thing-1", now), "openai", "migrates provider slug cache from telemetry DB");

	// Ingesting incremental counters on `sess-migrated` only counts the new delta (+40/+20 = +60), never double-counting the 150 baseline!
	const deltas = store.ingestCounters(
		"sess-migrated",
		[
			{
				id: "conv:1:gen:p1/gpt-5.4",
				provider: "openai",
				model: "gpt-5.4",
				usage: { input: 140, output: 70, cache_read: 400, cache_write: 0, total: 610, cost: 0.02 },
			},
		],
		{ now },
	);
	assert.equal(deltas.length, 1);
	assert.equal(deltas[0]?.delta.input, 40);
	assert.equal(deltas[0]?.delta.output, 20);

	// Verify 25-day-old data is retained in 30-day window while 35-day-old data is pruned!
	store.ingestCounters(
		"sess-25d",
		[
			{
				id: "c25",
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				usage: { input: 500, output: 200, cache_read: 2000, cache_write: 100, total: 2800, cost: 0.05 },
			},
		],
		{ now: now - 25 * DAY_MS },
	);
	store.ingestCounters(
		"sess-35d",
		[
			{
				id: "c35",
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				usage: { input: 9999, output: 1, total: 10000 },
			},
		],
		{ now: now - 35 * DAY_MS },
	);
	store.trim(now);

	const report30 = store.queryReport({ windowDays: 30, now });
	assert.equal(report30.days.length, 30);
	assert.equal(report30.totals.total, 460 + 2800, "retains 25-day-old usage and prunes >30-day usage");

	// Verify material prompt-cache re-bill detection across consecutive assistant requests within 5-minute TTL.
	const rebills = detectPromptCacheRebills("s1", "1", [
		{
			entryId: 10,
			timestamp: now - 60_000,
			provider: "anthropic",
			model: "claude-sonnet-4-6",
			input: 400,
			cacheRead: 24_000,
			cacheWrite: 1_200,
			inputCostUsd: 0.01,
		},
		{
			entryId: 12,
			timestamp: now - 20_000,
			provider: "anthropic",
			model: "claude-sonnet-4-6",
			input: 25_100,
			cacheRead: 0,
			cacheWrite: 600,
			inputCostUsd: 0.077,
		},
	]);
	assert.equal(rebills.length, 1);
	assert.equal(rebills[0]?.reBilledTokens, 25_600);
	assert.ok((rebills[0]?.estimatedExtraCost ?? 0) > 0.05);
});

it("records live worker turns and exposes rcarmo__usage__ledger__read in Code Mode", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "usage-isolated-"));
	cleanups.push(() => rm(isolated, { recursive: true, force: true }));
	const pluginDir = join(isolated, "usage");
	await cp(ROOT, pluginDir, { recursive: true });

	const checkServer = await testPlugin(
		pluginDir,
		{ kind: "server", stubs: [{ name: "pi.preferences", facet: preferencesStub }] },
		context,
	);
	const declared = (await checkServer.host.registry(Preferences, context)).value;
	assert.equal(declared.get(UsagePanePreference.name)?.value.default, true);
	await checkServer.close(context);

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	cleanups.push(() => server.close(context));
	const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
	cleanups.push(() => harness.close(context));

	harness.respond([() => fauxAssistantMessage("First tracked usage turn with output tokens.")]);
	await harness.ask("Run first turn", context);

	// Wait for worker collector flush to reach `UsageAdmin`.
	const deadline = Date.now() + 6_000;
	let adminReport: UsageReport | undefined;
	while (Date.now() < deadline) {
		adminReport = await server.host.root(async (rootCtx) => {
			const admin = await rootCtx.get(UsageAdmin, {});
			return admin.queryUsage!({ scope: "instance", windowDays: 7 }, rootCtx);
		}, context);
		if (adminReport.totals.total > 0) break;
		await new Promise((r) => setTimeout(r, 50));
	}
	assert.ok((adminReport?.totals.total ?? 0) > 0, "records local usage without requiring Telemetry");
	assert.equal(adminReport?.remoteAvailable, false, "marks remoteAvailable=false when Telemetry is not installed");

	// Verify `rcarmo__usage__ledger__read`, `rcarmo__usage__pane__open`, and `rcarmo__usage__pane__close` Code Mode tools work inside a turn.

	harness.respond([
		() =>
			fauxAssistantMessage(
				fauxToolCall(CODEMODE_TOOL_NAME, {
					code: `const r = await tools.rcarmo__usage__ledger__read({ windowDays: 30, sessionOnly: true });
					await tools.rcarmo__usage__pane__open({});
					await tools.rcarmo__usage__pane__close({});
					return r.windowDays + ":" + (r.totals.total > 0);`,
				}),
				{ stopReason: "toolUse" },
			),
		() => fauxAssistantMessage("Verified ledger tool."),
	]);
	const sub = await harness.ask("Read usage ledger", context);
	assert.equal(sub.status, "done");
	assert.match(harness.results()[0]?.text ?? "", /30:true/);
	assert.deepEqual(harness.errors, []);
	assert.deepEqual(server.errors, []);
});

it("enforces live session read access in UsageAdmin and keeps aggregate details private across both services", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "usage-access-"));
	cleanups.push(() => rm(isolated, { recursive: true, force: true }));
	const pluginDir = join(isolated, "usage");
	await cp(ROOT, pluginDir, { recursive: true });
	// Use an in-process exporter with known aggregate totals and a remote-only diagnostic. No external backend.
	await rename(join(pluginDir, "server.ts"), join(pluginDir, "usage-server.ts"));
	await writeFile(
		join(pluginDir, "server.ts"),
		`
		import { defineFacet } from "@earendil-works/pi-roam/v1";
		import { UsageExporters } from "./contract.server.ts";
		import { emptyUsageReport } from "./contract.ts";
		import usage from "./usage-server.ts";
		export default defineFacet((host, self) => {
			usage.setup(host, self);
			self.contribute(UsageExporters, [{
				id: "fixture",
				status: async () => ({ configured: true, label: "Fixture" }),
				recordDeltas: async () => {},
				queryRemote: async ({ scope, windowDays }) => {
					const report = emptyUsageReport({ scope, windowDays, source: "graphite", targetLabel: "Fixture fleet" });
					report.days.at(-1).observed = true;
					report.days.at(-1).total = 900;
					report.totals.total = 900;
					report.cacheRebills.push({
						id: "remote-only", session: "remote-session", conversation: "remote-conversation", entryId: 3,
						timestamp: Date.now(), provider: "fixture", model: "model", prevPromptTokens: 4096,
						reBilledTokens: 2300, cacheReadTokens: 0, estimatedExtraCost: 0,
					});
					return report;
				},
			}]);
		});
	`,
	);
	const server = await testServer({ plugins: [pluginDir] }, context);
	cleanups.push(() => server.close(context));
	const ownerPrincipal = await owner(server, context);
	const ownerClient = await server.client(ownerPrincipal, context);
	const makeSession = (name: string) =>
		server.host.root(async (call) => {
			const things = await call.get(Things, {});
			return (
				await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: await things.pi({}, call),
						name,
						by: { kind: "person", person: ownerPrincipal.person },
						input: { model: null, location: null, shared: true },
					},
					call,
				)
			).workspace;
		}, context);
	const workspace = await makeSession("First fixture");
	const otherWorkspace = await makeSession("Second fixture");
	const session = sessionOf(workspace);
	const otherSession = sessionOf(otherWorkspace);
	const readerPrincipal = await person(server, { name: "Reader", in: [workspace], role: "viewer" }, context);
	const reader = await server.client(readerPrincipal, context);
	const unrelatedReader = await server.client(
		await person(server, { name: "Unrelated reader", in: [otherWorkspace], role: "viewer" }, context),
		context,
	);
	const worker = await server.client({ kind: "worker", session }, context);
	const otherWorker = await server.client({ kind: "worker", session: otherSession }, context);
	const seed = (as: Host<PiRoamPrincipal>, target: string, total: number) =>
		as.root(async (call) => {
			const feed = await call.get(SessionUsageFeed, {});
			const rebill: CacheRebillEvent = {
				id: `${target}:fixture-conversation:1`,
				session: target,
				conversation: "fixture-conversation",
				entryId: 1,
				timestamp: Date.now(),
				provider: "unattributed",
				model: "fixture-model",
				prevPromptTokens: 4096,
				reBilledTokens: 2300,
				cacheReadTokens: 0,
				estimatedExtraCost: 0,
			};
			await feed.report(
				{
					counters: [
						{
							id: "fixture-counter",
							providerRef: "unattributed",
							model: "fixture-model",
							usage: { input: total, output: 0, total },
						},
					],
					rebills: [rebill],
				},
				call,
			);
			return rebill;
		}, context);
	const first = await seed(worker, session, 40);
	const second = await seed(otherWorker, otherSession, 60);
	await otherWorker.root(async (call) => {
		const feed = await call.get(SessionUsageFeed, {});
		await assert.rejects(feed.report({ counters: [], rebills: [first] }, call), /must belong to the calling session/);
	}, context);
	const aggregate = { scope: "instance", windowDays: 7 } as const;
	const detail = { ...aggregate, session };
	const remote = { ...aggregate, scope: "all" } as const;
	const query = (as: Host<PiRoamPrincipal>, args: typeof aggregate | typeof detail | typeof remote) =>
		as.root(async (call) => (await call.get(UsageAdmin, {})).queryUsage!(args, call), context);
	const ledger = (as: Host<PiRoamPrincipal>, sessionOnly = false) =>
		as.root(async (call) => (await call.get(SessionUsageFeed, {})).readLedger({ sessionOnly }, call), context);

	await ownerClient.root(async (call) => {
		const service = await call.get(UsageAdmin, {});
		await until(service.status!, (state) => state.remoteConfigured, within("fixture exporter", call));
	}, context);
	await assert.rejects(query(unrelatedReader, detail), /session read access required/);
	await assert.rejects(query(worker, detail), /signed-in readers only/);
	await assert.rejects(ledger(reader, true), /session workers only/);
	assert.deepEqual((await query(ownerClient, detail)).cacheRebills, [first]);
	assert.deepEqual((await query(server.host, detail)).cacheRebills, [first]);

	for (const report of [
		await query(reader, aggregate),
		await query(unrelatedReader, aggregate),
		await ledger(worker),
	]) {
		assert.equal(report.totals.total, 100);
		assert.deepEqual(report.cacheRebills, []);
		assert.equal(report.observedLast, `${report.endDate}T00:00:00.000Z`);
	}
	const ownWorkerReport = await ledger(worker, true);
	assert.equal(ownWorkerReport.totals.total, 40);
	assert.deepEqual(ownWorkerReport.cacheRebills, [first]);
	assert.deepEqual((await ledger(otherWorker, true)).cacheRebills, [second]);
	assert.equal((await ledger(server.host)).cacheRebills.length, 2);
	const publicRemote = await query(unrelatedReader, remote);
	assert.equal(publicRemote.source, "graphite");
	assert.equal(publicRemote.totals.total, 900);
	assert.deepEqual(publicRemote.cacheRebills, []);
	const ownerRemote = await query(ownerClient, remote);
	assert.equal(ownerRemote.totals.total, 900);
	assert.deepEqual(new Set(ownerRemote.cacheRebills.map((event) => event.id)), new Set([first.id, second.id]));

	// Reuse the same service reference after the grant is removed: admission alone is not enough.
	await reader.root(async (call) => {
		const service = await call.get(UsageAdmin, {});
		const scoped = await service.queryUsage!(detail, call);
		assert.equal(scoped.totals.total, 40);
		assert.deepEqual(scoped.cacheRebills, [first]);
		await server.host.root(async (root) => {
			await (await root.get(Workspace, { workspace })).unsetRole!(
				{
					party: { kind: "person", person: readerPrincipal.person },
				},
				root,
			);
		}, context);
		await assert.rejects(service.queryUsage!(detail, call), /session read access required/);
		assert.equal((await service.queryUsage!(aggregate, call)).totals.total, 100);
	}, context);
	assert.deepEqual(server.errors, []);
});
