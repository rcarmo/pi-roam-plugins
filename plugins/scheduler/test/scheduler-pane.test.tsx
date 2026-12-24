import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { modelPageServices } from "../../goals/test/model-page-services.ts";
import { anthropic, gpt, modelRows, openai, sonnet } from "../../powertoys/test/model-fixtures.ts";
import {
	DEFAULT_SCHEDULER_SYSTEM_PROMPT,
	DEFAULT_SCRIPT_TIMEOUT_SEC,
	type ScheduledTask,
	type ScheduledTaskRun,
	SchedulerPanePreference,
	SchedulerService,
	type SchedulerSettings,
} from "../contract.ts";
import { schedulerPaneRoute } from "../contract.web.ts";
import schedulerWeb, { SchedulerIcon, SchedulerSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("sched-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

function StandaloneSchedulerPane() {
	const route = useHostedRoute(schedulerPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "480px", height: "620px" }}>
			<SchedulerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const schedSide = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.scheduler.pane");
	return (
		<>
			<span data-scheduler-opens={schedSide?.slot === "side" ? schedSide.opens : "none"} hidden />
			<span data-scheduler-icon-probe="">
				<SchedulerIcon size={16} />
			</span>
			{Page === undefined ? null : <Page />}
		</>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("creates and edits tasks with model badges, runs scripts manually, and shows exit and output summaries", async () => {
	let tasks: ScheduledTask[] = [];
	const runs: ScheduledTaskRun[] = [];
	let settings: SchedulerSettings = {
		piWorkspace: pi,
		defaultExecutionKind: "agent",
		defaultModel: { provider: anthropic, model: sonnet.model, thinking: "low" },
		defaultSystemPrompt: DEFAULT_SCHEDULER_SYSTEM_PROMPT,
		defaultTimeoutSec: DEFAULT_SCRIPT_TIMEOUT_SEC,
		defaultTimezone: "UTC",
	};

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Scheduler demo" }],
			},
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				modelPageServices(modelRows),
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									settings: async () => settings,
									configure: async (patch) => {
										settings = {
											...settings,
											...(patch.defaultExecutionKind !== undefined
												? { defaultExecutionKind: patch.defaultExecutionKind }
												: {}),
											...(patch.defaultModel !== undefined ? { defaultModel: patch.defaultModel } : {}),
											...(patch.defaultSystemPrompt !== undefined
												? { defaultSystemPrompt: patch.defaultSystemPrompt }
												: {}),
											...(patch.defaultTimeoutSec !== undefined
												? { defaultTimeoutSec: patch.defaultTimeoutSec }
												: {}),
											...(patch.defaultTimezone !== undefined
												? { defaultTimezone: patch.defaultTimezone }
												: {}),
										};
										rev.set(rev.value + 1);
										return settings;
									},
									list: async () => ({ tasks, runs }),
									make: async (input) => {
										const execKind = input.executionKind ?? settings.defaultExecutionKind;
										const created: ScheduledTask = {
											id: uuidv7(),
											name: input.name,
											session: input.session ?? testSession,
											conversation: input.conversation ?? ROOT_CONVERSATION,
											kind: input.kind,
											executionKind: execKind,
											cron: input.cron ?? "0 9 * * *",
											runAtMs: null,
											timezone: input.timezone ?? "UTC",
											prompt: input.command ?? input.prompt ?? "",
											systemPromptOverride: input.systemPromptOverride ?? null,
											modelOverride: input.modelOverride ?? null,
											cwd: input.cwd ?? null,
											timeoutSec: input.timeoutSec ?? null,
											quietHours: input.quietHours ?? null,
											enabled: true,
											muted: false,
											nextRunMs: Date.now() + 3600_000,
											lastRunMs: null,
											lastStatus: null,
											createdAtMs: Date.now(),
											updatedAtMs: Date.now(),
										};
										tasks = [created, ...tasks];
										rev.set(rev.value + 1);
										return { task: created };
									},
									update: async (input) => {
										tasks = tasks.map((t) =>
											t.id === input.id
												? {
														...t,
														...(input.name !== undefined ? { name: input.name } : {}),
														...(input.executionKind !== undefined
															? { executionKind: input.executionKind }
															: {}),
														...(input.command !== undefined
															? { prompt: input.command }
															: input.prompt !== undefined
																? { prompt: input.prompt }
																: {}),
														...(input.modelOverride !== undefined
															? { modelOverride: input.modelOverride }
															: {}),
														...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
														...(input.timeoutSec !== undefined ? { timeoutSec: input.timeoutSec } : {}),
													}
												: t,
										);
										rev.set(rev.value + 1);
										return { task: tasks.find((t) => t.id === input.id)! };
									},
									pause: async ({ id }) => {
										tasks = tasks.map((t) => (t.id === id ? { ...t, enabled: false } : t));
										return { task: tasks.find((t) => t.id === id)! };
									},
									resume: async ({ id }) => {
										tasks = tasks.map((t) => (t.id === id ? { ...t, enabled: true } : t));
										return { task: tasks.find((t) => t.id === id)! };
									},
									remove: async ({ id }) => {
										tasks = tasks.filter((t) => t.id !== id);
										return { removed: true as const };
									},
									runNow: async ({ id }) => {
										const t = tasks.find((x) => x.id === id)!;
										const isScript = t.executionKind === "script";
										const run: ScheduledTaskRun = {
											runId: uuidv7(),
											taskId: t.id,
											taskName: t.name,
											session: t.session,
											executionKind: t.executionKind,
											trigger: "manual",
											status: isScript ? "succeeded" : "dispatched",
											startedAtMs: Date.now(),
											finishedAtMs: Date.now(),
											exitCode: isScript ? 0 : null,
											outputSummary: isScript ? "backup ok: 42 MiB" : null,
											error: null,
											requestId: "manual-1",
										};
										runs.unshift(run);
										return { run };
									},
									runs: async () => ({ runs }),
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
			],
			facets: [{ name: "rcarmo.scheduler", facet: schedulerWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandaloneSchedulerPane />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-scheduler-empty]") !== null);
	});

	const rows = "[data-scheduler-task-model-rows]";
	const agentBadge = () => document.querySelector('[data-scheduler-mode="agent"]')?.textContent;
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-new] button")!);
	await waitFor(() => assert.ok(document.querySelector(`${rows} [data-providers-model-trigger]`) !== null));
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-scheduler-input="name"]')!, {
		target: { value: "Review build" },
	});
	fireEvent.change(document.querySelector<HTMLTextAreaElement>('[data-scheduler-input="prompt"]')!, {
		target: { value: "Summarise the latest build." },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-submit] button")!);
	await waitFor(() => assert.equal(agentBadge(), "default: Claude Sonnet (Anthropic work)"));
	const agentId = tasks.find((task) => task.name === "Review build")?.id;
	assert.ok(agentId !== undefined);

	await page.user.click(document.querySelector<HTMLButtonElement>(`[data-scheduler-edit="${agentId}"] button`)!);
	await page.user.click(document.querySelector<HTMLElement>(`${rows} [data-providers-model-trigger]`)!);
	const option = await waitFor(() => {
		const option = document.querySelector<HTMLElement>(
			`[data-providers-models] [data-providers-model="${gpt.model}"]`,
		);
		assert.ok(option !== null);
		return option;
	});
	await page.user.click(option);
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-submit] button")!);
	await waitFor(() => assert.equal(agentBadge(), "model: GPT-5.2 (OpenAI)"));
	assert.equal(tasks.find((task) => task.id === agentId)?.modelOverride?.provider, openai);
	assert.equal(tasks.find((task) => task.id === agentId)?.modelOverride?.model, gpt.model);

	// 1. Create a Shell script task.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-new] button")!);
	await page.user.click(document.querySelector<HTMLElement>('[data-scheduler-exec="script"]')!);
	assert.ok(document.querySelector(rows) === null);
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-scheduler-input="name"]')!, {
		target: { value: "Nightly backup" },
	});
	fireEvent.change(document.querySelector<HTMLTextAreaElement>('[data-scheduler-input="command"]')!, {
		target: { value: "./scripts/backup.sh" },
	});
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-scheduler-input="timeout"]')!, {
		target: { value: "90" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-submit] button")!);

	const createdId = await waitFor(() => {
		const row = document.querySelector<HTMLElement>("[data-scheduler-task]");
		assert.ok(row !== null);
		assert.match(row.textContent ?? "", /Nightly backup/);
		assert.match(row.textContent ?? "", /script · 90s/);
		return row.getAttribute("data-scheduler-task")!;
	});

	// 2. Run now & verify succeeded exit 0 + outputSummary in run log.
	await page.user.click(document.querySelector<HTMLButtonElement>(`[data-scheduler-run-now="${createdId}"] button`)!);
	await waitFor(() => {
		const runsText = document.querySelector("[data-scheduler-runs]")?.textContent ?? "";
		assert.match(runsText, /succeeded \(exit 0\)/);
		assert.match(runsText, /backup ok: 42 MiB/);
	});

	assert.deepEqual(page.errors, []);
});

it("configures Scheduler defaults in Your preferences -> Scheduler and handles denied service cleanly", async () => {
	let settings: SchedulerSettings = {
		piWorkspace: pi,
		defaultExecutionKind: "agent",
		defaultModel: null,
		defaultSystemPrompt: DEFAULT_SCHEDULER_SYSTEM_PROMPT,
		defaultTimeoutSec: DEFAULT_SCRIPT_TIMEOUT_SEC,
		defaultTimezone: "UTC",
	};

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									settings: async () => settings,
									configure: async (patch) => {
										settings = {
											...settings,
											...(patch.defaultExecutionKind !== undefined
												? { defaultExecutionKind: patch.defaultExecutionKind }
												: {}),
											...(patch.defaultSystemPrompt !== undefined
												? { defaultSystemPrompt: patch.defaultSystemPrompt }
												: {}),
											...(patch.defaultTimeoutSec !== undefined
												? { defaultTimeoutSec: patch.defaultTimeoutSec }
												: {}),
											...(patch.defaultTimezone !== undefined
												? { defaultTimezone: patch.defaultTimezone }
												: {}),
										};
										rev.set(rev.value + 1);
										return settings;
									},
									list: async () => ({ tasks: [], runs: [] }),
									make: async () => {
										throw new Error("unused");
									},
									update: async () => {
										throw new Error("unused");
									},
									pause: async () => {
										throw new Error("unused");
									},
									resume: async () => {
										throw new Error("unused");
									},
									remove: async () => ({ removed: true as const }),
									runNow: async () => {
										throw new Error("unused");
									},
									runs: async () => ({ runs: [] }),
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.scheduler", facet: schedulerWeb }],
			address: "/?modal=pi.chrome.me/scheduler",
		},
		context,
	);
	page.render(<PreferencesProbe />);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-scheduler-default-input="system-prompt"]') !== null);
		assert.equal(document.querySelector("[data-scheduler-opens]")?.getAttribute("data-scheduler-opens"), "menu");
	});

	// Edit default instructions & timeout and save.
	const promptBox = document.querySelector<HTMLTextAreaElement>('[data-scheduler-default-input="system-prompt"]')!;
	fireEvent.change(promptBox, { target: { value: "Summarise failures only." } });
	const timeoutBox = document.querySelector<HTMLInputElement>('[data-scheduler-default-input="timeout"]')!;
	fireEvent.change(timeoutBox, { target: { value: "180" } });

	await waitFor(() => {
		assert.ok(document.querySelector("[data-scheduler-save-defaults]") !== null);
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-scheduler-save-defaults] button")!);

	await waitFor(() => {
		assert.equal(settings.defaultSystemPrompt, "Summarise failures only.");
		assert.equal(settings.defaultTimeoutSec, 180);
	});

	// Toggle Enable scheduler pane off.
	const checkbox = document.querySelector<HTMLElement>(
		'[data-scheduler-pane-checkbox] [role="checkbox"], [data-scheduler-pane-checkbox]',
	)!;
	await page.user.click(checkbox);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-scheduler-opens]")?.getAttribute("data-scheduler-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});

it("displays refusal cleanly when SchedulerService denies non-owner access", async () => {
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							() => {
								throw new Error("unreachable");
							},
							{ admit: () => constant(deny("Owner access required")) },
						);
					},
				},
			],
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"providers",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.scheduler", facet: schedulerWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<>
			<StandaloneSchedulerPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-scheduler-pane="unavailable"]') !== null);
		assert.match(document.body.textContent ?? "", /Scheduler is unavailable/);
	});

	assert.deepEqual(page.errors, []);
});
