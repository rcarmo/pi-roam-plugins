// roam-test: server shared/test/scheme.node.ts
// catalogue-test: preferences
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid, uuidv7 } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { isValidIanaTimezone } from "../../../shared/cron/cron.ts";
import { CloseReady, closeTabFixture } from "../../../shared/pane-close/test/close-request.tsx";
import { TabNameReporters, TestSessionTabsProvider } from "../../../shared/pane-close/test/tabs.tsx";
import { sendGrant, sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { type FixturePage, fixturePage, type StandIn } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import { modelPageServices } from "../../goals/test/model-page-services.ts";
import { anthropic, gpt, modelRows, openai, sonnet } from "../../powertoys/test/model-fixtures.ts";
import {
	DEFAULT_SCHEDULER_SYSTEM_PROMPT,
	DEFAULT_SCRIPT_TIMEOUT_SEC,
	type ScheduledTask,
	type ScheduledTaskRun,
	type SchedulerConfigureInput,
	SchedulerPanePreference,
	SchedulerService,
	type SchedulerSettings,
} from "../contract.ts";
import { SchedulerPane, schedulerPaneRoute } from "../contract.web.ts";
import { SchedulerPaneClose } from "../pane-close.ts";
import schedulerWeb, { SchedulerIcon, SchedulerSidePane } from "../web.tsx";
import * as store from "./scheduler-store.node.ts";

const pi = ids.workspace("pi");
const testSession = ids.session("sched-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};
const PI_KEYS: StandIn = {
	serve: (host) => {
		host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out")),
		});
	},
};

function StandaloneSchedulerPane() {
	const route = useHostedRoute(schedulerPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ display: "flex", flexDirection: "column", width: "480px", height: "620px" }}>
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

async function taskFormFixture(
	t: TestContext,
	defaults: SchedulerConfigureInput,
	{ protect = false, sendPermission }: { protect?: boolean; sendPermission?: ReturnType<typeof sendGrant> } = {},
) {
	const area = closeTabFixture(SchedulerPane.part);
	let closeRequest: (() => void) | undefined;
	const serveClose: StandIn = {
		session: testSession,
		serve: (host) =>
			host.serve(
				SchedulerPaneClose,
				(_params, _principal, _admitted, self) => {
					const event = self.events<Record<string, never>>();
					closeRequest = () => event.emit({});
					return { requested: () => event };
				},
				{ admit: () => constant(allow({ granted: ["read"] })) },
			),
	};
	const runs: ScheduledTaskRun[] = [];

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Scheduler demo" }],
			},
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				...(sendPermission ? [sendStandIn(testSession, undefined, sendPermission)] : []),
				...(protect ? [serveClose] : []),
				PI_KEYS,
				modelPageServices(modelRows),
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									settings: async () => store.getSettings(),
									list: async ({ session }) => ({ tasks: await store.listTasks(session), runs }),
									make: async (input) => {
										const task = await store.createTask({
											...input,
											session: testSession,
											conversation: ROOT_CONVERSATION,
										});
										rev.set(rev.value + 1);
										return { task };
									},
									update: async (input) => {
										const task = await store.updateTask(input);
										rev.set(rev.value + 1);
										return { task };
									},
									configure: async () => assert.fail("unexpected configure"),
									pause: async () => assert.fail("unexpected pause"),
									resume: async () => assert.fail("unexpected resume"),
									remove: async () => assert.fail("unexpected remove"),
									runNow: async ({ id }) => {
										// Simulate a result without invoking the task command.
										const t = await store.getTask(id);
										assert.ok(t !== null);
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
	t.after(async () => {
		try {
			await page.close(context);
		} finally {
			await store.removeFixture();
		}
	});
	await store.initialize(defaults);
	page.render(
		protect ? (
			<>
				<TabNameReporters part={SchedulerPane.part} pieces={[[]]} session={testSession} tabs={area.tabs} />
				<TestSessionTabsProvider value={area.tabs}>
					<StandaloneSchedulerPane />
				</TestSessionTabsProvider>
				<CloseReady contract={SchedulerPaneClose} session={testSession} />
			</>
		) : (
			<StandaloneSchedulerPane />
		),
	);

	await waitFor(() => assert.ok(!button("New task").disabled));
	if (protect) await waitFor(() => assert.ok(document.querySelector("[data-close-ready]")));
	return { ...page, area, closeRequest };
}

const button = (name: string) => getByRole<HTMLButtonElement>(document.body, "button", { name });
const taskForm = () => within(document.querySelector<HTMLFormElement>("[data-scheduler-form]")!);
const textBox = (name: string) => getByRole<HTMLInputElement | HTMLTextAreaElement>(document.body, "textbox", { name });
const spinButton = (name: string) => getByRole<HTMLInputElement>(document.body, "spinbutton", { name });
const setValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
	fireEvent.change(field, { target: { value } });

it("protects a stale edit draft from agent close and refuses to overwrite a newer schedule", async (t) => {
	const { area, closeRequest, user, screen } = await taskFormFixture(t, {}, { protect: true });
	assert.ok(closeRequest);
	const original = await store.createTask({
		name: "Original schedule",
		session: testSession,
		conversation: ROOT_CONVERSATION,
		kind: "cron",
		cron: "0 2 * * *",
		prompt: "Check",
	});
	await user.click(button("Refresh schedules"));
	await screen.findByText("Original schedule");
	const row = document.querySelector<HTMLElement>(`[data-scheduler-task="${original.id}"]`)!;
	await user.click(within(row).getByRole("button", { name: "Edit" }));
	const field = textBox("Name");
	setValue(field, "My draft");
	closeRequest();
	await waitFor(() => assert.deepEqual(area.closed, [area.expected.slice(1)]));
	assert.equal(field.value, "My draft");

	await store.updateTask({ id: original.id, name: "Edited by another viewer" });
	await user.click(taskForm().getByRole("button", { name: "Save" }));
	assert.match((await screen.findByRole("alert")).textContent ?? "", /changed while you were editing/);
	assert.equal(field.value, "My draft");
	assert.equal((await store.getTask(original.id))?.name, "Edited by another viewer");
	await user.click(taskForm().getByRole("button", { name: "Cancel" }));
	closeRequest();
	await waitFor(() => assert.deepEqual(area.closed, [area.expected.slice(1), area.expected]));
});

it("previews only selected current-session task or run metadata", async (t) => {
	const sendPermission = sendGrant(false);
	const page = await taskFormFixture(t, {}, { sendPermission });
	const { user, screen, errors } = page;
	const task = await store.createTask({
		name: "Nightly backup",
		session: testSession,
		conversation: ROOT_CONVERSATION,
		kind: "cron",
		cron: "0 2 * * *",
		executionKind: "script",
		command: "private fixture command",
		cwd: "/private/fixture",
	});
	await store.createTask({
		name: "Other session backup",
		session: ids.session("sched-other"),
		conversation: ROOT_CONVERSATION,
		kind: "cron",
		cron: "0 2 * * *",
		prompt: "other session private prompt",
	});
	const refresh = button("Refresh schedules");
	const readyToSelect = (name: string | RegExp) =>
		waitFor(() => {
			assert.notEqual(refresh.getAttribute("aria-busy"), "true");
			assert.notEqual(refresh.getAttribute("aria-disabled"), "true");
			assert.equal(refresh.disabled, false);
			const select = screen.getByRole<HTMLButtonElement>("button", { name });
			assert.equal(select.disabled, false);
			assert.notEqual(select.getAttribute("aria-disabled"), "true");
			return select;
		});
	await user.click(refresh);
	const selectTask = await readyToSelect("Select task Nightly backup to send");
	assert.ok(screen.queryByRole("button", { name: "Send to Agent" }) === null);
	await user.click(selectTask);
	assert.equal(selectTask.getAttribute("aria-pressed"), "true");
	// Row selection and conversation send admission resolve independently.
	assert.ok(screen.queryByRole("button", { name: "Send to Agent" }) === null);
	sendPermission.set(true);
	const sendTask = await screen.findByRole("button", { name: "Send to Agent" });
	await checkPaneChrome(page, refresh.closest("header")!, [
		sendTask,
		refresh,
		button("Open scheduler settings…"),
		button("New task"),
	]);
	await user.click(await screen.findByRole("button", { name: "Send to Agent" }));
	let dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(
		dialog.querySelector("[data-pane-send-preview]")?.textContent,
		"Task: Nightly backup\nState: Enabled · Execution: Shell script\nSchedule: 0 2 * * * · UTC",
	);
	await user.keyboard("{Escape}");
	const row = document.querySelector<HTMLElement>(`[data-scheduler-task="${task.id}"]`)!;
	await user.click(within(row).getByRole("button", { name: "Run now" }));
	const selectRun = await readyToSelect(/Select run of Nightly backup/);
	await user.click(selectRun);
	assert.equal(selectRun.getAttribute("aria-pressed"), "true");
	await user.click(await screen.findByRole("button", { name: "Send to Agent" }));
	dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
	const preview = dialog.querySelector("[data-pane-send-preview]")?.textContent ?? "";
	assert.match(preview, /^Run of Nightly backup\nStatus: succeeded \(exit 0\) · Started:/);
	assert.doesNotMatch(preview, /backup ok|private/);
	await user.keyboard("{Escape}");
	await user.click(document.querySelector<HTMLElement>('[data-scheduler-scope="all"]')!);
	await screen.findByText("Other session backup");
	assert.ok(screen.queryByRole("button", { name: "Select task Other session backup to send" }) === null);
	assert.ok(screen.queryByRole("button", { name: "Send to Agent" }) === null);
	assert.deepEqual(errors, []);
});

it("creates and edits an agent task, cancels drafts, and clears stored instruction and model overrides", async (t) => {
	const page = await taskFormFixture(t, {
		defaultModel: { provider: anthropic, model: sonnet.model, thinking: "low" },
	});
	const { user, errors } = page;
	const rows = "[data-scheduler-task-model-rows]";
	const agentBadge = () => document.querySelector('[data-scheduler-mode="agent"]')?.textContent;
	const modelTrigger = () => document.querySelector<HTMLElement>(`${rows} [data-providers-model-trigger]`)!;
	const edit = () => user.click(button("Edit"));

	await user.click(button("New task"));
	assert.ok(button("Schedule").disabled);
	const name = textBox("Name");
	await user.click(name.labels![0]!);
	assert.ok(document.activeElement === name);
	await user.type(name, "Review build");
	const form = name.closest("form")!;
	for (const scheme of ["light", "dark"] as const) {
		await page.behavior.setViewport({ width: 390, height: 850, phone: true }, scheme);
		assert.ok(form.scrollWidth <= form.clientWidth + 1);
		assert.ok(document.activeElement === name);
		assert.equal(name.value, "Review build");
	}
	await user.tab();
	assert.ok(document.activeElement === textBox("Cron (5-field)"));
	setValue(textBox("Cron (5-field)"), "@hourly");
	setValue(textBox("Prompt"), "  ");
	assert.ok(button("Schedule").disabled);
	setValue(textBox("Prompt"), "Summarise the latest build.");
	await user.click(button("Schedule"));
	await waitFor(() => assert.equal(agentBadge(), "default: Claude Sonnet (Anthropic work)"));
	const agentId = (await store.listTasks())[0]!.id;

	await edit();
	assert.equal(textBox("Name").value, "Review build");
	assert.equal(textBox("Cron (5-field)").value, "@hourly");
	assert.equal(textBox("Prompt").value, "Summarise the latest build.");
	setValue(textBox("Name"), "Discard this edit");
	await user.click(taskForm().getByRole("button", { name: "Cancel" }));
	assert.ok(document.querySelector("[data-scheduler-form]") === null);
	assert.equal((await store.getTask(agentId))?.name, "Review build");

	await edit();
	assert.equal(textBox("Name").value, "Review build");
	setValue(textBox("Instructions override (optional)"), "  Prefer actionable findings.  ");
	await waitFor(() => assert.ok(modelTrigger() !== null));
	assert.ok(modelTrigger().closest("label") === null);
	await user.click(modelTrigger());
	const option = await waitFor(() => {
		const option = document.querySelector<HTMLElement>(
			`[data-providers-models] [data-providers-model="${gpt.model}"]`,
		);
		assert.ok(option !== null);
		return option;
	});
	await user.click(option);
	await user.click(button("Save"));
	await waitFor(() => assert.equal(agentBadge(), "model: GPT-5.2 (OpenAI)"));
	assert.equal((await store.getTask(agentId))?.modelOverride?.provider, openai);
	assert.equal((await store.getTask(agentId))?.modelOverride?.model, gpt.model);
	assert.equal((await store.getTask(agentId))?.systemPromptOverride, "Prefer actionable findings.");

	await edit();
	const override = textBox("Instructions override (optional)");
	assert.equal(override.value, "Prefer actionable findings.");
	await user.clear(override);
	await user.click(modelTrigger());
	const none = await waitFor(() => {
		const none = document.querySelector<HTMLButtonElement>("[data-providers-no-model]");
		assert.ok(none !== null);
		return none;
	});
	await user.click(none);
	await user.click(button("Save"));
	await waitFor(() => assert.equal(agentBadge(), "default: Claude Sonnet (Anthropic work)"));
	assert.equal((await store.getTask(agentId))?.modelOverride, null);
	assert.equal((await store.getTask(agentId))?.systemPromptOverride, null);
	assert.deepEqual(errors, []);
});

it("preserves schedule drafts, validates fields, and saves script fields without executing commands", async (t) => {
	const { user, errors } = await taskFormFixture(t, {
		defaultExecutionKind: "script",
		defaultTimeoutSec: 45,
		defaultTimezone: "Europe/Lisbon",
	});
	await user.click(button("New task"));
	setValue(textBox("Name"), "Discard this task");
	await user.click(taskForm().getByRole("button", { name: "Cancel" }));
	await user.click(button("New task"));
	assert.equal(textBox("Name").value, "");
	assert.equal(textBox("IANA timezone").value, "Europe/Lisbon");
	assert.equal(spinButton("Timeout (seconds)").placeholder, "45");
	assert.ok(queryByRole(document.body, "textbox", { name: "Prompt" }) === null);
	assert.ok(document.querySelector("[data-scheduler-task-model-rows]") === null);
	setValue(textBox("Shell script / command"), "discard on mode switch");
	await user.click(button("Agent prompt"));
	assert.equal(textBox("Prompt").value, "");
	assert.ok(queryByRole(document.body, "textbox", { name: "Shell script / command" }) === null);
	setValue(textBox("Prompt"), "never use as a command");
	await user.click(button("Shell script"));
	assert.equal(textBox("Shell script / command").value, "");
	assert.ok(button("Schedule").disabled);

	setValue(textBox("Name"), " Nightly backup ");
	setValue(textBox("Shell script / command"), " ./scripts/backup.sh ");
	const cron = textBox("Cron (5-field)");
	assert.equal(cron.value, "0 9 * * 1-5");
	await user.clear(cron);
	assert.ok(cron.validity.valueMissing);
	await user.click(button("Schedule"));
	assert.equal((await store.listTasks()).length, 0);
	setValue(cron, "bad cron");
	await user.click(button("Schedule"));
	await waitFor(() => assert.match(document.body.textContent ?? "", /Expected a 5-field cron expression/));
	assert.equal((await store.listTasks()).length, 0);
	assert.equal(cron.value, "bad cron");
	await user.click(button("One-shot"));
	setValue(textBox("Run at (ISO)"), "bad date");
	await user.click(button("Schedule"));
	await waitFor(() => assert.match(document.body.textContent ?? "", /Invalid ISO timestamp/));
	assert.equal((await store.listTasks()).length, 0);
	await user.click(button("Cron"));
	assert.equal(textBox("Cron (5-field)").value, "bad cron");
	await user.click(button("One-shot"));
	const runAt = textBox("Run at (ISO)");
	assert.equal(runAt.value, "bad date");
	setValue(runAt, "2027-01-02T03:04:00Z");

	const timeout = spinButton("Timeout (seconds)");
	assert.equal(timeout.min, "1");
	assert.equal(timeout.max, "3600");
	for (const value of ["0", "3601", "1.5"]) {
		setValue(timeout, value);
		assert.ok(!timeout.checkValidity());
		await user.click(button("Schedule"));
		assert.equal((await store.listTasks()).length, 0);
	}
	await user.clear(timeout);
	await user.clear(textBox("IANA timezone"));
	setValue(textBox("Quiet start (optional)"), "23:00");
	await user.click(button("Schedule"));
	await waitFor(() => assert.ok(document.querySelector("[data-scheduler-form]") === null));
	const created = (await store.listTasks())[0]!;
	assert.equal(created.name, "Nightly backup");
	assert.equal(created.kind, "once");
	assert.equal(created.runAtMs, Date.parse("2027-01-02T03:04:00Z"));
	assert.equal(created.timezone, "UTC");
	assert.equal(created.command, "./scripts/backup.sh");
	assert.equal(created.timeoutSec, null);
	assert.equal(created.cwd, null);
	assert.equal(created.quietHours, null); // One blank endpoint means no quiet hours.

	await user.click(button("Edit"));
	assert.ok(queryByRole(document.body, "button", { name: "Cron" }) === null);
	assert.equal(textBox("Run at (ISO)").value, "2027-01-02T03:04:00.000Z");
	setValue(textBox("Working directory (optional)"), " /fixture/work ");
	setValue(spinButton("Timeout (seconds)"), "3600");
	setValue(textBox("Quiet start (optional)"), "23:00");
	setValue(textBox("Quiet end (optional)"), "7:00");
	await user.click(button("Save"));
	await waitFor(() => assert.match(document.body.textContent ?? "", /script · 3600s/));
	const updated = await store.getTask(created.id);
	assert.equal(updated?.cwd, "/fixture/work");
	assert.deepEqual(updated?.quietHours, { start: "23:00", end: "7:00" });
	assert.equal(updated?.timeoutSec, 3600);

	// The fixture returns an inert result; check the existing run-log behaviour too.
	await user.click(button("Run now"));
	await waitFor(() => {
		const runsText = document.querySelector("[data-scheduler-runs]")?.textContent ?? "";
		assert.match(runsText, /succeeded \(exit 0\)/);
		assert.match(runsText, /backup ok: 42 MiB/);
	});
	assert.deepEqual(errors, []);
});

function fixtureTask(id: string, name: string): ScheduledTask {
	return {
		id,
		name,
		session: testSession,
		conversation: ROOT_CONVERSATION,
		kind: "cron",
		executionKind: "agent",
		cron: "0 9 * * *",
		runAtMs: null,
		timezone: "UTC",
		prompt: "Fixture prompt",
		systemPromptOverride: null,
		modelOverride: null,
		cwd: null,
		timeoutSec: null,
		quietHours: null,
		enabled: true,
		muted: false,
		nextRunMs: null,
		lastRunMs: null,
		lastStatus: null,
		createdAtMs: 1,
		updatedAtMs: 1,
	};
}

async function removalFixture(t: TestContext, initial: ScheduledTask[]) {
	const calls: string[] = [];
	let tasks = initial;
	let listCalls = 0;
	let bumpRevision = NOOP;
	const scenario = {
		refuse: false,
		failList: false,
		beforeRemove: async () => {},
		get listCalls() {
			return listCalls;
		},
		calls,
		externalRemoval(id: string) {
			tasks = tasks.filter((task) => task.id !== id);
			bumpRevision();
		},
	};
	const unused = async () => assert.fail("unexpected scheduler write");
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Scheduler demo" }],
			},
			serve: [
				PI_KEYS,
				modelPageServices(modelRows),
				{
					serve: (host) => {
						host.serve(
							SchedulerService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								bumpRevision = () => rev.set(rev.value + 1);
								return {
									revision: self.derive([rev], ([r]) => r),
									settings: async () => ({
										piWorkspace: pi,
										defaultExecutionKind: "agent" as const,
										defaultModel: null,
										defaultSystemPrompt: DEFAULT_SCHEDULER_SYSTEM_PROMPT,
										defaultTimeoutSec: DEFAULT_SCRIPT_TIMEOUT_SEC,
										defaultTimezone: "UTC",
									}),
									list: async () => {
										listCalls++;
										if (scenario.failList) throw invalid("args", "Fixture refresh failed");
										return { tasks, runs: [] };
									},
									remove: async ({ id }, callCtx) => {
										calls.push(id);
										await scenario.beforeRemove();
										if (callCtx.abortSignal?.aborted) assert.fail("confirmation was aborted");
										if (scenario.refuse) throw invalid("args", "Fixture removal refused");
										scenario.externalRemoval(id);
										return { removed: true as const };
									},
									configure: unused,
									make: unused,
									update: unused,
									pause: unused,
									resume: unused,
									runNow: unused,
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
			],
			facets: [{ name: "rcarmo.scheduler", facet: schedulerWeb }],
			address: "/",
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(<StandaloneSchedulerPane />);
	await waitFor(() => getByRole(document.body, "button", { name: `Remove ${initial[0]?.name}` }));
	return { ...page, scenario };
}

const removeDialog = () => document.querySelector<HTMLElement>("[data-scheduler-confirm-remove][data-open]");

async function askToRemove(user: FixturePage["user"], task: ScheduledTask) {
	const trigger = getByRole(document.body, "button", { name: `Remove ${task.name}` });
	await user.click(trigger);
	const dialog = await waitFor(() => {
		const dialog = getByRole(document.body, "dialog", { name: `Remove ${task.name}?` });
		assert.equal(dialog.getAttribute("data-scheduler-confirm-remove"), task.id);
		return dialog;
	});
	return { trigger, dialog };
}

it("does not remove on opening, Cancel, Escape or browser Back", async (t) => {
	const task = fixtureTask("morning", "Morning digest");
	const { user, errors, scenario } = await removalFixture(t, [task]);
	const initialLoads = scenario.listCalls;
	// Give Back an entry to traverse while the same Scheduler pane stays mounted.
	const initialEntry = navigation.currentEntry?.index;
	assert.ok(initialEntry !== undefined);
	window.history.pushState(window.history.state, "", window.location.href);
	assert.equal(navigation.currentEntry?.index, initialEntry + 1);
	const { dialog, trigger } = await askToRemove(user, task);
	assert.match(dialog.textContent ?? "", /deletes the schedule/);
	assert.deepEqual(scenario.calls, []);
	const cancel = within(dialog).getByRole("button", { name: "Cancel" });
	await waitFor(() => assert.ok(document.activeElement === cancel));
	await user.click(cancel);
	await waitFor(() => {
		assert.ok(removeDialog() === null);
		assert.ok(document.activeElement === trigger);
	});
	assert.deepEqual(scenario.calls, []);

	await user.keyboard("{Enter}");
	await waitFor(() => assert.ok(removeDialog() !== null));
	assert.deepEqual(scenario.calls, []);
	await user.keyboard("{Escape}");
	await waitFor(() => {
		assert.ok(removeDialog() === null);
		assert.ok(document.activeElement === trigger);
	});
	assert.deepEqual(scenario.calls, []);

	await askToRemove(user, task);
	history.back();
	await waitFor(() => {
		assert.equal(navigation.currentEntry?.index, initialEntry);
		assert.ok(removeDialog() === null);
		assert.ok(document.activeElement === trigger);
	});
	assert.deepEqual(scenario.calls, []);
	assert.equal(scenario.listCalls, initialLoads);
	assert.deepEqual(errors, []);
});

it("keeps a refused confirmation open, then removes only the intended task and refreshes once", async (t) => {
	const first = fixtureTask("first", "First digest");
	const second = fixtureTask("second", "Second digest");
	const third = fixtureTask("third", "Third digest");
	const { user, errors, scenario } = await removalFixture(t, [first, second, third]);
	const initialLoads = scenario.listCalls;
	scenario.refuse = true;
	const { dialog } = await askToRemove(user, second);
	await user.click(within(dialog).getByRole("button", { name: "Remove task" }));
	await waitFor(() => assert.match(dialog.textContent ?? "", /Fixture removal refused/));
	assert.ok(removeDialog() === dialog);
	assert.deepEqual(scenario.calls, [second.id]);
	assert.equal(scenario.listCalls, initialLoads);

	scenario.refuse = false;
	const finish = Promise.withResolvers<void>();
	scenario.beforeRemove = () => finish.promise;
	const confirm = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Remove task" });
	try {
		await user.click(confirm);
		// Use a second physical press even if the first has already disabled activation.
		await user.mouse.down();
		await user.mouse.up();
		await waitFor(() => {
			assert.equal(confirm.getAttribute("aria-busy"), "true");
			assert.deepEqual(scenario.calls, [second.id, second.id]);
		});
	} finally {
		finish.resolve();
	}
	await waitFor(() => {
		assert.ok(removeDialog() === null);
		assert.ok(document.querySelector('[data-scheduler-task="second"]') === null);
		assert.equal(document.activeElement?.getAttribute("data-scheduler-task"), third.id);
		assert.equal(scenario.listCalls, initialLoads + 1);
	});
	assert.ok(document.querySelector('[data-scheduler-task="first"]') !== null);
	assert.deepEqual(scenario.calls, [second.id, second.id]);
	assert.deepEqual(errors, []);
});

it("closes a successful removal even if refresh fails, and focuses the heading when no row follows", async (t) => {
	const task = fixtureTask("only", "Only digest");
	const { user, errors, scenario } = await removalFixture(t, [task]);
	const initialLoads = scenario.listCalls;
	scenario.failList = true;
	const { dialog } = await askToRemove(user, task);
	await user.click(within(dialog).getByRole("button", { name: "Remove task" }));
	await waitFor(() => {
		assert.ok(removeDialog() === null);
		assert.ok(document.querySelector("[data-scheduler-remove]") === null);
		assert.match(document.body.textContent ?? "", /Fixture refresh failed/);
		assert.ok(document.activeElement === getByRole(document.body, "heading", { name: "Scheduled tasks" }));
	});
	assert.deepEqual(scenario.calls, [task.id]);
	assert.equal(scenario.listCalls, initialLoads + 1);
	assert.deepEqual(errors, []);
});

it("dismisses the question and moves focus if a refresh takes the task away", async (t) => {
	const task = fixtureTask("gone", "Outgoing digest");
	const next = fixtureTask("next", "Next digest");
	const { user, errors, scenario } = await removalFixture(t, [task, next]);
	const { dialog } = await askToRemove(user, task);
	// The dialog can render before ConfirmPopover moves focus into it. Trigger the refresh once focus is there.
	const cancel = within(dialog).getByRole("button", { name: "Cancel" });
	await waitFor(() => assert.ok(document.activeElement === cancel, "focus reaches the open confirmation"));
	const initialLoads = scenario.listCalls;
	scenario.externalRemoval(task.id);
	await waitFor(() => {
		assert.equal(scenario.listCalls, initialLoads + 1, "refreshes once for the external removal");
		assert.ok(removeDialog() === null);
		assert.ok(document.querySelector('[data-scheduler-task="gone"]') === null);
	});
	await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-scheduler-task"), next.id));
	assert.deepEqual(scenario.calls, []);
	assert.deepEqual(errors, []);
});

it("validates, saves and resets fields in Your preferences -> Scheduler", async (t) => {
	const calls: SchedulerConfigureInput[] = [];
	const releaseSave = Promise.withResolvers<void>();
	let settings: SchedulerSettings = {
		piWorkspace: pi,
		defaultExecutionKind: "agent",
		defaultModel: null,
		defaultSystemPrompt: DEFAULT_SCHEDULER_SYSTEM_PROMPT,
		defaultTimeoutSec: DEFAULT_SCRIPT_TIMEOUT_SEC,
		defaultTimezone: "UTC",
	};

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				PI_KEYS,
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
										calls.push(patch);
										if (patch.defaultTimezone !== undefined && !isValidIanaTimezone(patch.defaultTimezone)) {
											throw invalid("args", "Invalid IANA timezone");
										}
										if (patch.defaultTimeoutSec === 180) await releaseSave.promise;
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
	t.after(() => page.close(context));
	page.render(<PreferencesProbe />);

	const { user } = page;
	const promptBox = (await waitFor(() => textBox("Default agent instructions"))) as HTMLTextAreaElement;
	const timezoneBox = textBox("Default IANA timezone");
	const timeoutBox = spinButton("Default script timeout (seconds)");
	assert.equal(document.querySelector("[data-scheduler-opens]")?.getAttribute("data-scheduler-opens"), "menu");
	assert.equal(promptBox.maxLength, 8192);
	assert.equal(promptBox.value, DEFAULT_SCHEDULER_SYSTEM_PROMPT);
	assert.equal(timezoneBox.value, "UTC");
	assert.equal(timeoutBox.value, String(DEFAULT_SCRIPT_TIMEOUT_SEC));
	const model = await waitFor(() => {
		const trigger = document.querySelector<HTMLElement>(
			"[data-scheduler-default-model-rows] [data-providers-model-trigger]",
		);
		assert.ok(trigger !== null);
		return trigger;
	});
	assert.ok(model.closest("label") === null);

	setValue(promptBox, "  Summarise failures only.  ");
	const canSave = () => waitFor(() => assert.ok(!button("Save defaults").disabled));
	await canSave();
	assert.deepEqual(calls, []);
	setValue(timeoutBox, "3601");
	assert.ok(timeoutBox.validity.rangeOverflow);
	await user.click(button("Save defaults"));
	assert.deepEqual(calls, []);

	setValue(timeoutBox, "180");
	setValue(timezoneBox, "No/Such_Zone");
	await user.click(button("Save defaults"));
	await waitFor(() => assert.match(document.body.textContent ?? "", /Invalid IANA timezone/));
	assert.equal(timezoneBox.value, "No/Such_Zone");
	assert.equal(promptBox.value, "  Summarise failures only.  ");
	assert.equal(settings.defaultSystemPrompt, DEFAULT_SCHEDULER_SYSTEM_PROMPT);
	assert.equal(calls.length, 1);

	setValue(timezoneBox, "Europe/Lisbon");
	try {
		await user.click(button("Save defaults"));
		await waitFor(() => {
			assert.equal(calls.length, 2);
			assert.ok(promptBox.disabled && timezoneBox.disabled && timeoutBox.disabled);
			assert.ok(button("Save defaults").disabled);
		});
	} finally {
		releaseSave.resolve();
	}
	await waitFor(() => {
		assert.equal(settings.defaultSystemPrompt, "Summarise failures only.");
		assert.equal(settings.defaultTimeoutSec, 180);
		assert.equal(settings.defaultTimezone, "Europe/Lisbon");
		assert.ok(!promptBox.disabled);
	});
	assert.equal(calls.length, 2);

	await user.click(button("Reset default"));
	await waitFor(() => assert.equal(promptBox.value, DEFAULT_SCHEDULER_SYSTEM_PROMPT));
	assert.deepEqual(calls[2], { defaultSystemPrompt: DEFAULT_SCHEDULER_SYSTEM_PROMPT });
	assert.equal(settings.defaultTimezone, "Europe/Lisbon");
	assert.equal(settings.defaultTimeoutSec, 180);

	await waitFor(() => assert.ok(!promptBox.disabled));
	await user.clear(promptBox);
	await canSave();
	await user.clear(timezoneBox);
	await user.clear(timeoutBox);
	await user.click(button("Save defaults"));
	await waitFor(() => {
		assert.equal(settings.defaultSystemPrompt, "");
		assert.equal(settings.defaultTimezone, "UTC");
		assert.equal(settings.defaultTimeoutSec, DEFAULT_SCRIPT_TIMEOUT_SEC);
		assert.equal(timeoutBox.value, String(DEFAULT_SCRIPT_TIMEOUT_SEC));
		assert.equal(promptBox.disabled, false);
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

it("displays refusal cleanly when SchedulerService denies non-owner access", async (t) => {
	const page = await fixturePage(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [[SchedulerPanePreference, true]],
			serve: [
				PI_KEYS,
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
	t.after(() => page.close(context));
	page.render(
		<>
			<StandaloneSchedulerPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-scheduler-pane="unavailable"]') !== null);
		assert.match(document.body.textContent ?? "", /Scheduler is unavailable/);
		assert.ok(queryByRole(document.body, "textbox", { name: "Default agent instructions" }) === null);
	});

	assert.deepEqual(page.errors, []);
});
