import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids, TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { SchedulerService } from "../contract.ts";
import { isInQuietHours, nextCronFireMs, parseCronExpression } from "../cron.ts";
import { SchedulerStore } from "../store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const testSession = ids.session("sched-1");
const mainConv = "1" as ConversationKey;

it("evaluates 5-field cron expressions in IANA timezones and skips overnight quiet hours", () => {
	const parsed = parseCronExpression("*/15 9-17 * * 1-5");
	assert.equal(parsed.minutes.size, 4);
	assert.equal(parsed.hours.has(9), true);
	assert.equal(parsed.daysOfWeek.has(0), false);

	const lateUtc = Date.parse("2026-12-24T23:30:00Z");
	assert.equal(isInQuietHours(lateUtc, "UTC", { start: "23:00", end: "07:00" }), true);
	assert.equal(isInQuietHours(Date.parse("2026-12-24T12:00:00Z"), "UTC", { start: "23:00", end: "07:00" }), false);

	const next = nextCronFireMs("0 * * * *", "UTC", lateUtc, { start: "23:00", end: "07:00" });
	assert.equal(next, Date.parse("2026-12-25T07:00:00Z"));
});

it("migrates v1 SQLite schemas in-place, persists global defaults, and enforces atomic lease claims", async () => {
	const dir = await mkdtemp(join(tmpdir(), "sched-v1-"));
	const dbFile = join(dir, "scheduler.sqlite");
	try {
		// Seed a v1 schema database without v2 columns.
		const legacyDb = new DatabaseSync(dbFile);
		legacyDb.exec(`
			CREATE TABLE scheduler_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
			INSERT INTO scheduler_meta (key, value) VALUES ('schema_version', '1');
			CREATE TABLE scheduled_tasks (
				id TEXT PRIMARY KEY, name TEXT NOT NULL, session TEXT NOT NULL, conversation TEXT NOT NULL,
				kind TEXT NOT NULL, cron TEXT, run_at_ms INTEGER, timezone TEXT NOT NULL, prompt TEXT NOT NULL,
				model_override_json TEXT, quiet_start TEXT, quiet_end TEXT, enabled INTEGER NOT NULL DEFAULT 1,
				muted INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until_ms INTEGER, next_run_ms INTEGER,
				last_run_ms INTEGER, last_status TEXT, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
			);
			INSERT INTO scheduled_tasks VALUES (
				'legacy-1', 'Legacy task', '${testSession}', '1', 'cron', '0 9 * * *', NULL, 'UTC', 'Check logs.',
				NULL, NULL, NULL, 1, 0, NULL, NULL, 1798102800000, NULL, NULL, 1798090000000, 1798090000000
			);
			CREATE TABLE task_runs (
				run_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, task_name TEXT NOT NULL, session TEXT NOT NULL,
				trigger_kind TEXT NOT NULL, status TEXT NOT NULL, started_at_ms INTEGER NOT NULL,
				finished_at_ms INTEGER NOT NULL, error TEXT, request_id TEXT NOT NULL
			);
		`);
		legacyDb.close();

		const store = new SchedulerStore(dbFile);
		try {
			const migrated = store.getTask("legacy-1");
			assert.ok(migrated !== null);
			assert.equal(migrated.executionKind, "agent");
			assert.equal(migrated.cwd, null);
			assert.equal(migrated.timeoutSec, null);

			// Update defaults to script mode + custom timeout and verify new tasks inherit them.
			const updatedSettings = store.updateSettings({
				defaultExecutionKind: "script",
				defaultTimeoutSec: 45,
				defaultTimezone: "Europe/Lisbon",
				defaultSystemPrompt: "Be brief.",
			});
			assert.equal(updatedSettings.defaultExecutionKind, "script");
			assert.equal(updatedSettings.defaultTimeoutSec, 45);
			assert.equal(updatedSettings.defaultTimezone, "Europe/Lisbon");

			const baseMs = Date.parse("2026-12-24T08:00:00Z");
			const scriptTask = store.createTask(
				{
					name: "Disk check",
					session: testSession,
					conversation: mainConv,
					kind: "once",
					runAt: "2026-12-24T08:30:00Z",
					command: "df -h",
					cwd: "/tmp",
				},
				baseMs,
			);
			assert.equal(scriptTask.executionKind, "script");
			assert.equal(scriptTask.timezone, "Europe/Lisbon");
			assert.equal(scriptTask.prompt, "df -h");
			assert.equal(scriptTask.cwd, "/tmp");

			const due1 = store.claimDueTasks(Date.parse("2026-12-24T08:31:00Z"));
			assert.equal(due1.length, 1);
			assert.equal(due1[0]!.task.id, scriptTask.id);
			assert.equal(due1[0]!.task.enabled, false);

			assert.deepEqual(store.claimDueTasks(Date.parse("2026-12-24T08:31:05Z")), []);

			const completed = store.completeRun({
				runId: due1[0]!.runId,
				taskId: scriptTask.id,
				taskName: scriptTask.name,
				session: testSession,
				executionKind: "script",
				trigger: "schedule",
				status: "succeeded",
				startedAtMs: Date.parse("2026-12-24T08:31:00Z"),
				finishedAtMs: Date.parse("2026-12-24T08:31:01Z"),
				exitCode: 0,
				outputSummary: "Filesystem Size Used Avail",
				error: null,
				requestId: due1[0]!.requestId,
				leaseToken: due1[0]!.leaseToken,
			});
			assert.equal(completed.status, "succeeded");
			assert.equal(completed.exitCode, 0);
			assert.equal(completed.outputSummary, "Filesystem Size Used Avail");
		} finally {
			store.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("executes Code Mode tools end-to-end: configures defaults, runs shell script tasks, rejects unoffered models, and closes panes", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "sched-isolated-"));
	await cp(ROOT, join(isolated, "scheduler"), { recursive: true });
	const pluginDir = join(isolated, "scheduler");

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			let capturedToolResult = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								await tools.rcarmo__scheduler__settings__configure({
									defaultSystemPrompt: "Report concisely.",
									defaultTimeoutSec: 30
								});
								const settings = await tools.rcarmo__scheduler__settings__read({});
								const scriptTask = await tools.rcarmo__scheduler__task__make({
									name: "Echo script",
									kind: "cron",
									executionKind: "script",
									cron: "0 * * * *",
									timezone: "UTC",
									command: "printf 'scheduler-script-ok\\\\n'"
								});
								const scriptRun = await tools.rcarmo__scheduler__task__run({ id: scriptTask.task.id, force: true });
								const paused = await tools.rcarmo__scheduler__task__pause({ id: scriptTask.task.id });
								const resumed = await tools.rcarmo__scheduler__task__resume({ id: scriptTask.task.id });
								let badModelRejected = false;
								try {
									await tools.rcarmo__scheduler__task__make({
										name: "Bad model",
										kind: "cron",
										cron: "0 9 * * *",
										prompt: "Nope",
										modelOverride: { provider: "nonexistent-provider", model: "ghost-1", thinking: "off" }
									});
								} catch {
									badModelRejected = true;
								}
								await tools.rcarmo__scheduler__pane__open({});
								await tools.rcarmo__scheduler__pane__close({});
								return {
									timeout: settings.defaultTimeoutSec,
									runStatus: scriptRun.run.status,
									exitCode: scriptRun.run.exitCode,
									output: scriptRun.run.outputSummary,
									paused: !paused.task.enabled,
									resumed: resumed.task.enabled,
									badModelRejected
								};
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					capturedToolResult = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Scheduled, ran script, and verified.");
				},
			]);

			const turn = await harness.ask("Run scheduler checks", context);
			assert.equal(turn.status, "done");
			assert.match(capturedToolResult, /\\"timeout\\":30/);
			assert.match(capturedToolResult, /\\"runStatus\\":\\"succeeded\\"/);
			assert.match(capturedToolResult, /\\"exitCode\\":0/);
			assert.match(capturedToolResult, /\\"output\\":\\"scheduler-script-ok\\"/);
			assert.match(capturedToolResult, /\\"badModelRejected\\":true/);
			assert.match(capturedToolResult, /\\"paused\\":true/);
			assert.match(capturedToolResult, /\\"resumed\\":true/);

			await server.host.root(async (rootCtx) => {
				const svc = await rootCtx.get(SchedulerService, {});
				const closeWatch = await svc.paneCloseSeq.watch(rootCtx);
				try {
					assert.equal(closeWatch.value, 1, "pane__close increments paneCloseSeq");
				} finally {
					await closeWatch.stop();
				}
			}, context);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
