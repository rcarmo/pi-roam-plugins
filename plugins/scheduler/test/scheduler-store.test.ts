import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids, TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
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

	// 2026-12-24T23:30:00Z is inside 23:00-07:00 UTC quiet hours.
	const lateUtc = Date.parse("2026-12-24T23:30:00Z");
	assert.equal(isInQuietHours(lateUtc, "UTC", { start: "23:00", end: "07:00" }), true);
	assert.equal(isInQuietHours(Date.parse("2026-12-24T12:00:00Z"), "UTC", { start: "23:00", end: "07:00" }), false);

	// Hourly cron (`0 * * * *`) after 23:30 UTC with 23:00-07:00 quiet hours must skip straight to 07:00 UTC!
	const next = nextCronFireMs("0 * * * *", "UTC", lateUtc, { start: "23:00", end: "07:00" });
	assert.equal(next, Date.parse("2026-12-25T07:00:00Z"));
});

it("persists cron & one-shot tasks, enforces atomic lease/fence claims, and bounds run history", () => {
	const store = new SchedulerStore(":memory:");
	try {
		const baseMs = Date.parse("2026-12-24T08:00:00Z");
		const cronTask = store.createTask(
			{
				name: "Morning standup",
				session: testSession,
				conversation: mainConv,
				kind: "cron",
				cron: "0 9 * * *",
				timezone: "UTC",
				prompt: "Summarise overnight alerts.",
			},
			baseMs,
		);
		assert.equal(cronTask.nextRunMs, Date.parse("2026-12-24T09:00:00Z"));

		const onceTask = store.createTask(
			{
				name: "Release check",
				session: testSession,
				conversation: mainConv,
				kind: "once",
				runAt: "2026-12-24T08:30:00Z",
				timezone: "UTC",
				prompt: "Verify post-deploy metrics.",
			},
			baseMs,
		);
		assert.equal(onceTask.nextRunMs, Date.parse("2026-12-24T08:30:00Z"));

		const due1 = store.claimDueTasks(Date.parse("2026-12-24T08:31:00Z"));
		assert.equal(due1.length, 1);
		assert.equal(due1[0]!.task.id, onceTask.id);
		assert.equal(due1[0]!.task.enabled, false);

		assert.deepEqual(store.claimDueTasks(Date.parse("2026-12-24T08:31:05Z")), []);

		const completed = store.completeRun({
			runId: due1[0]!.runId,
			taskId: onceTask.id,
			taskName: onceTask.name,
			session: testSession,
			trigger: "schedule",
			status: "dispatched",
			startedAtMs: Date.parse("2026-12-24T08:31:00Z"),
			finishedAtMs: Date.parse("2026-12-24T08:31:01Z"),
			error: null,
			requestId: due1[0]!.requestId,
			leaseToken: due1[0]!.leaseToken,
		});
		assert.equal(completed.status, "dispatched");
		assert.equal(store.listRuns({ session: testSession }).length, 1);

		const paused = store.setEnabled(cronTask.id, false, baseMs);
		assert.equal(paused.enabled, false);
		assert.equal(paused.nextRunMs, null);

		const resumed = store.setEnabled(cronTask.id, true, baseMs);
		assert.equal(resumed.enabled, true);
		assert.equal(resumed.nextRunMs, Date.parse("2026-12-24T09:00:00Z"));
	} finally {
		store.close();
	}
});

it("executes Code Mode tools end-to-end, rejects unoffered modelOverride, and dispatches <sender kind=plugin> prompts", async () => {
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
								const made = await tools.rcarmo__scheduler__task__make({
									name: "Hourly check",
									kind: "cron",
									cron: "0 * * * *",
									timezone: "UTC",
									prompt: "Report status."
								});
								const paused = await tools.rcarmo__scheduler__task__pause({ id: made.task.id });
								const resumed = await tools.rcarmo__scheduler__task__resume({ id: made.task.id });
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
								return { id: made.task.id, paused: !paused.task.enabled, resumed: resumed.task.enabled, badModelRejected };
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					capturedToolResult = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Scheduled and verified.");
				},
			]);

			const turn = await harness.ask("Schedule hourly check", context);
			assert.equal(turn.status, "done");
			assert.match(capturedToolResult, /\\"badModelRejected\\":true/);
			assert.match(capturedToolResult, /\\"paused\\":true/);
			assert.match(capturedToolResult, /\\"resumed\\":true/);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
