import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	ThingsList,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	builtInPlugin,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { SchedulerService } from "../contract.ts";
import { isInQuietHours, nextCronFireMs, parseCronExpression } from "../cron.ts";
import { SessionSchedulerBridge } from "../own.ts";
import { SchedulerStore } from "../store.ts";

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

const cronTask = {
	name: "Boundary test",
	kind: "cron",
	cron: "0 * * * *",
	timezone: "UTC",
	enabled: false,
} as const;

it("requires a fresh body in the destination mode and rejects mismatched body fields", () => {
	const store = new SchedulerStore(":memory:");
	try {
		const base = { ...cronTask, session: testSession, conversation: mainConv };
		store.updateSettings({ defaultExecutionKind: "script" });
		assert.throws(() => store.createTask({ ...base, prompt: "agent text" }), /requires.*command/);
		assert.throws(() => store.createTask({ ...base, command: "  " }), /requires.*command/);
		assert.throws(
			() => store.createTask({ ...base, executionKind: "agent", command: "shell text" }),
			/requires.*prompt/,
		);
		const agent = store.createTask({ ...base, executionKind: "agent", prompt: "agent text" });
		assert.throws(() => store.updateTask({ id: agent.id, executionKind: "script" }), /requires.*command/);
		assert.throws(
			() => store.updateTask({ id: agent.id, executionKind: "script", prompt: "agent text" }),
			/requires.*command/,
		);
		assert.equal(store.getTask(agent.id)?.executionKind, "agent");
		const script = store.updateTask({ id: agent.id, executionKind: "script", command: "printf ok" });
		assert.equal(script.command, "printf ok");
		assert.equal(store.updateTask({ id: script.id, name: "renamed" }).command, script.command);
		assert.throws(() => store.updateTask({ id: script.id, prompt: "agent text" }), /requires.*command/);
		assert.throws(() => store.updateTask({ id: script.id, executionKind: "agent" }), /requires.*prompt/);
		assert.equal(
			store.updateTask({ id: script.id, executionKind: "agent", prompt: "agent text" }).command,
			undefined,
		);
	} finally {
		store.close();
	}
});

it("refuses a stale schedule edit even when another caller changed it in the same millisecond", () => {
	const store = new SchedulerStore(":memory:");
	try {
		const t = Date.now();
		const original = store.createTask(
			{ ...cronTask, session: testSession, conversation: mainConv, prompt: "Check" },
			t,
		);
		const revised = store.updateTask(
			{ id: original.id, name: "Changed", expectedUpdatedAtMs: original.updatedAtMs },
			t,
		);
		assert.ok(revised.updatedAtMs > original.updatedAtMs);
		assert.throws(
			() => store.updateTask({ id: original.id, name: "Stale edit", expectedUpdatedAtMs: original.updatedAtMs }, t),
			/changed while you were editing/,
		);
		assert.deepEqual(store.getTask(original.id), revised);
	} finally {
		store.close();
	}
});

it("disables v2 script tasks until an owner explicitly saves a command", async () => {
	const dir = await mkdtemp(join(tmpdir(), "sched-v2-"));
	try {
		const path = join(dir, "scheduler.sqlite");
		const before = new SchedulerStore(path);
		const task = before.createTask({
			...cronTask,
			session: testSession,
			conversation: mainConv,
			enabled: true,
			command: "printf old",
		});
		before.close();
		const db = new DatabaseSync(path);
		db.exec(`ALTER TABLE scheduled_tasks DROP COLUMN script_command;
			UPDATE scheduler_meta SET value = '2' WHERE key = 'schema_version';`);
		db.close();
		const after = new SchedulerStore(path);
		try {
			const old = after.getTask(task.id);
			assert.equal(old?.enabled, false);
			assert.equal(old?.nextRunMs, null);
			assert.equal(old?.command, null);
			assert.equal(old?.prompt, "printf old");
			assert.throws(() => after.setEnabled(task.id, true), /requires.*command/);
			assert.deepEqual(after.claimDueTasks(task.nextRunMs!), []);
			const approved = after.updateTask({ id: task.id, command: "printf reviewed", enabled: true });
			assert.equal(approved.command, "printf reviewed");
			assert.equal(approved.enabled, true);
		} finally {
			after.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("enforces script and bridge permissions, executes only in the target environment, and persists the agent model choice", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "sched-isolated-"));
	test.after(() => rm(isolated, { recursive: true, force: true }));
	const pluginDir = await stagePlugin(isolated, "scheduler");
	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	test.after(() => server.close(context));
	const admin = await server.client(await owner(server, context), context);
	const machine = await admin.root(async (call) => {
		const ref = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
		const list = await ref.list.watch(call);
		try {
			const machine = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
			assert.ok(machine);
			return machine;
		} finally {
			await list.stop();
		}
	}, context);
	const folder = join(server.home, "scheduler-test");
	await mkdir(folder);
	const harness = await testHarness(
		server,
		{
			plugins: [pluginDir, TEST_PLACES, builtInPlugin("environments")],
			settings: "agent thing",
			location: { machine, folder: folder as FolderPath },
		},
		context,
	);
	try {
		const noLocation = await testHarness(server, { plugins: [pluginDir] }, context);
		try {
			// By default the real session has a scratch folder even if the test worker's fixture has no location.
			await noLocation.host.root(async (call) => {
				const open = await noLocation.harness(call);
				await open.ready(call);
				assert.ok(open.objects?.agent.moveLocation);
				await open.objects.agent.moveLocation({ location: null }, call);
			}, context);
			const ownerTasks = await admin.root(async (call) => {
				const svc = await call.get(SchedulerService, {});
				const base = { ...cronTask, session: harness.session };
				await svc.configure({ defaultExecutionKind: "script", defaultTimeoutSec: 30 }, call);
				const { task: script } = await svc.make({ ...base, command: "printf x >> runs.txt; pwd" }, call);
				const { task: agent } = await svc.make(
					{ ...base, executionKind: "agent", prompt: "Check the schedule." },
					call,
				);
				const { task: nowhere } = await svc.make(
					{ ...base, session: noLocation.session, command: "printf unexpected > runs.txt", cwd: folder },
					call,
				);
				const { task: badConversation } = await svc.make(
					{
						...base,
						conversation: "999" as ConversationKey,
						command: "printf unexpected > runs.txt",
						cwd: folder,
					},
					call,
				);
				return { script, agent, nowhere, badConversation };
			}, context);

			const nonowner = await server.client(
				await person(server, { name: "Non-owner", in: [harness.session] }, context),
				context,
			);
			await assert.rejects(
				nonowner.root((call) => call.get(SchedulerService, {}), context),
				/owner/i,
			);
			await assert.rejects(
				admin.root((call) => call.get(SessionSchedulerBridge, { session: harness.session }), context),
				/server dispatch only/,
			);
			await assert.rejects(
				harness.host.root((call) => call.get(SessionSchedulerBridge, { session: harness.session }), context, {
					principal: undefined,
				}),
				/server dispatch only|anonymous caller/,
			);

			await harness.host.root(async (call) => {
				const svc = await call.get(SchedulerService, {});
				const { script, agent, nowhere } = ownerTasks;
				await assert.rejects(
					svc.make({ ...cronTask, executionKind: "script", command: "printf nope" }, call),
					/machine owner/,
				);
				await assert.rejects(svc.make({ ...cronTask, command: "printf nope" }, call), /machine owner/);
				await assert.rejects(
					svc.update({ id: agent.id, executionKind: "script", command: "printf nope" }, call),
					/machine owner/,
				);
				await assert.rejects(svc.update({ id: script.id, cwd: "/tmp" }, call), /machine owner/);
				await assert.rejects(
					svc.update({ id: script.id, executionKind: "agent", prompt: "nope" }, call),
					/machine owner/,
				);
				await assert.rejects(svc.resume({ id: script.id }, call), /machine owner/);
				await assert.rejects(svc.runNow({ id: script.id, force: true }, call), /machine owner/);
				await assert.rejects(svc.configure({ defaultTimeoutSec: 3_600 }, call), /machine owner/);
				await assert.rejects(svc.runNow({ id: nowhere.id }, call), /own session/);
				await assert.rejects(
					svc.make({ ...cronTask, session: nowhere.session, executionKind: "agent", prompt: "nope" }, call),
					/own session/,
				);
				await assert.rejects(
					call.get(SessionSchedulerBridge, { session: harness.session }),
					/server dispatch only/,
				);
				assert.ok((await svc.list({}, call)).tasks.every((task) => task.session === harness.session));
			}, context);

			await admin.root(async (call) => {
				const svc = await call.get(SchedulerService, {});
				const { run } = await svc.runNow({ id: ownerTasks.script.id, force: true }, call);
				assert.equal(run.status, "succeeded", String(run.error));
				assert.equal(run.exitCode, 0);
				assert.equal(run.outputSummary, folder);
				const missingEnv = await svc.runNow({ id: ownerTasks.nowhere.id, force: true }, call);
				assert.equal(missingEnv.run.status, "failed");
				assert.match(missingEnv.run.error ?? "", /no working location/);
				const missingConv = await svc.runNow({ id: ownerTasks.badConversation.id, force: true }, call);
				assert.equal(missingConv.run.status, "failed");
				assert.match(missingConv.run.error ?? "", /Conversation.*not found/);
			}, context);
			assert.equal(
				await readFile(join(folder, "runs.txt"), "utf8"),
				"x",
				"only the authorised execution wrote to the target",
			);

			let capturedToolResult = "";
			let provider: ModelChoice["provider"] | undefined;
			harness.respond([
				(_req, _options, _state, model) => {
					provider = model.provider as ModelChoice["provider"];
					return fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const task = await tools.rcarmo__scheduler__task__make({ kind: "cron", cron: "0 * * * *", name: "Recurring", prompt: "Check status" });
								const paused = await tools.rcarmo__scheduler__task__pause({ id: task.task.id });
								const resumed = await tools.rcarmo__scheduler__task__resume({ id: task.task.id });
								let badModelRejected = false;
								try {
									await tools.rcarmo__scheduler__task__update({ id: task.task.id, modelOverride: { provider: "nonexistent-provider", model: "ghost-1", thinking: "off" } });
								} catch { badModelRejected = true; }
								await tools.rcarmo__scheduler__pane__open({});
								const close = await tools.rcarmo__scheduler__pane__close({});
								return { paused: !paused.task.enabled, resumed: resumed.task.enabled, badModelRejected, closed: close.closed };
							`,
						}),
						{ stopReason: "toolUse" },
					);
				},
				(req) => {
					capturedToolResult = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Scheduler tool checks done.");
				},
			]);
			assert.equal((await harness.ask("Run scheduler tool checks", context)).status, "done");
			for (const field of ["badModelRejected", "paused", "resumed", "closed"]) {
				assert.ok(capturedToolResult.includes(`\\"${field}\\":true`), capturedToolResult);
			}
			assert.ok(provider);
			const override = { provider, model: "faux-thinking", thinking: "low" } as ModelChoice;
			const models: string[] = [];
			let scheduledInput = "";
			harness.respond([
				(req, _options, _state, model) => {
					scheduledInput = JSON.stringify(req.messages.at(-1));
					models.push(model.id);
					return fauxAssistantMessage("Scheduled turn.");
				},
				(_req, _options, _state, model) => {
					models.push(model.id);
					return fauxAssistantMessage("Ordinary turn.");
				},
			]);
			// Exercise the bridge in the scripted harness. The real server routes to a separate production worker.
			await harness.host.root(
				async (call) => {
					const bridge = await call.get(SessionSchedulerBridge, { session: harness.session });
					const result = await bridge.dispatchPrompt(
						{
							conversation: ownerTasks.agent.conversation,
							taskName: ownerTasks.agent.name,
							prompt: ownerTasks.agent.prompt,
							requestId: "scheduler-model-test",
							modelOverride: override,
						},
						call,
					);
					assert.equal(result.dispatched, true, String(result.error));
				},
				context,
				{ principal: { kind: "server" } },
			);
			assert.equal((await harness.ask("Ordinary turn after scheduler dispatch", context)).status, "done");
			assert.match(scheduledInput, /Scheduled task: Boundary test/);
			assert.deepEqual(models, ["faux-thinking", "faux-thinking"]);
		} finally {
			await noLocation.close(context);
		}
	} finally {
		await harness.close(context);
	}
});

it("records a bridge failure without running the script on the server", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "sched-server-only-"));
	try {
		const pluginDir = await stagePlugin(isolated, "scheduler");
		// Run the real Scheduler server with no Scheduler bridge on the session worker.
		await rm(join(pluginDir, "worker.ts"));
		const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER] }, context);
		try {
			const harness = await testHarness(server, { plugins: [] }, context);
			try {
				await server.host.root(async (call) => {
					const svc = await call.get(SchedulerService, {});
					const { task } = await svc.make(
						{
							...cronTask,
							session: harness.session,
							command: "printf unexpected > wrong-host.txt",
							cwd: isolated,
						},
						call,
					);
					const { run } = await svc.runNow({ id: task.id }, call);
					assert.equal(run.status, "failed");
					assert.ok(run.error);
				}, context);
				await assert.rejects(readFile(join(isolated, "wrong-host.txt")), { code: "ENOENT" });
			} finally {
				await harness.close(context);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});
