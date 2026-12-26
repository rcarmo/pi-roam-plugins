import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor, within } from "@testing-library/dom";
import { CloseReady, closeTabFixture } from "../../../shared/pane-close/test/close-request.tsx";
import { TabNameReporters, TestSessionTabsProvider } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { ModelAllowlistPreference, PowertoysTerminalUpload } from "../../powertoys/contract.ts";
import { anthropic, anthropicRow, haiku, modelRows, sonnet } from "../../powertoys/test/model-fixtures.ts";
import powertoysWeb from "../../powertoys/web.tsx";
import {
	GoalsPaneClose,
	GoalsPanePreference,
	GoalsService,
	type GoalsSettings,
	SessionGoal,
	type SessionGoalSnapshot,
	type SetGoalInput,
} from "../contract.ts";
import { GoalsPane, goalsPaneRoute } from "../contract.web.ts";
import goalsWeb, { GoalsIcon, GoalsSidePane } from "../web.tsx";
import { modelPageServices } from "./model-page-services.ts";

const pi = ids.workspace("pi");
const testSession = ids.session("goals-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};
const tree = {
	workspace: pi,
	kind: ids.kind("pi.things.pi"),
	name: "Root",
	children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Goals demo" }],
};
const builtIns = [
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
] as const;
const PI_KEYS: StandIn = {
	serve: (host) => {
		host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out")),
		});
	},
};
const emptyGoal: SessionGoalSnapshot = {
	session: testSession,
	revision: 0,
	objective: "",
	rubric: null,
	status: "idle",
	stopReason: null,
	modelOverride: null,
	budgets: { maxTokens: null, maxTurns: 12, maxDurationMinutes: null },
	tokensUsed: 0,
	turnsUsed: 0,
	consecutiveNoProgress: 0,
	maxNoProgressStrikes: 3,
	startedAtMs: null,
	updatedAtMs: null,
	linkedPlan: null,
	checkpoints: [],
};
const haikuChoice = { provider: anthropic, model: haiku.model, thinking: "medium" } satisfies ModelChoice;
const sonnetChoice = { provider: anthropic, model: sonnet.model, thinking: "low" } satisfies ModelChoice;
const badge = () => document.querySelector("[data-goals-model]")?.textContent;

function required(selector: string, scope: ParentNode = document): HTMLElement {
	const node = scope.querySelector<HTMLElement>(selector);
	assert.ok(node !== null, `missing ${selector}`);
	return node;
}

async function openPicker(activePage: PageStandIns, rows: string) {
	const trigger = await waitFor(() => required(`${rows} [data-providers-model-trigger]`));
	assert.ok(trigger.closest("label") === null);
	await activePage.user.click(trigger);
	return waitFor(() => required("[data-providers-models]"));
}

function goalEditor() {
	const form = within(required("[data-goals-form]"));
	return {
		objective: form.getByRole<HTMLTextAreaElement>("textbox", { name: "Objective" }),
		rubric: form.getByRole<HTMLInputElement>("textbox", { name: "Acceptance rubric (optional)" }),
		turns: form.getByRole<HTMLInputElement>("spinbutton", { name: "Max turns" }),
		tokens: form.getByRole<HTMLInputElement>("spinbutton", { name: "Max tokens" }),
		minutes: form.getByRole<HTMLInputElement>("spinbutton", { name: "Max minutes" }),
		cancel: form.getByRole<HTMLButtonElement>("button", { name: "Cancel" }),
		submit: form.getByRole<HTMLButtonElement>("button", { name: "Activate goal" }),
	};
}

async function replaceValue(activePage: PageStandIns, control: HTMLInputElement | HTMLTextAreaElement, value: string) {
	await activePage.user.clear(control);
	if (value) await activePage.user.type(control, value);
}

function goalSettings(serveSettings: () => GoalsSettings, onConfigure: (choice: ModelChoice | null) => void): StandIn {
	return {
		serve: (host) =>
			host.serve(
				GoalsService,
				(_params, _principal, _admitted, self) => {
					const revision = self.writable(1);
					return {
						revision: self.derive([revision], ([rev]) => rev),
						settings: async () => serveSettings(),
						configure: async ({ defaultModel }) => {
							if (defaultModel !== undefined) onConfigure(defaultModel);
							revision.set(revision.value + 1);
							return serveSettings();
						},
						validateSessionModel: async () => ({ ok: true }),
					};
				},
				{ admit: () => constant(allow({})) },
			),
	};
}

function StandaloneGoalsPane() {
	const route = useHostedRoute(goalsPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "460px", height: "580px" }}>
			<GoalsSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.goals.pane");
	return (
		<>
			<span data-goals-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span data-goals-icon-probe="">
				<GoalsIcon size={16} />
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

it("validates a goal draft and protects it from agent closes until the submission completes", async () => {
	const area = closeTabFixture(GoalsPane.part);
	let closeRequest: (() => void) | undefined;
	const writes: SetGoalInput[] = [];
	const finishSave = Promise.withResolvers<void>();
	page = await pageStandIns(
		{
			tree,
			builtIns,
			facets: [{ name: "rcarmo.goals", facet: goalsWeb }],
			serve: [
				sendStandIn(testSession, undefined, false),
				{
					session: testSession,
					serve: (host) =>
						host.serve(
							GoalsPaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<Record<string, never>>();
								closeRequest = () => event.emit({});
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
				PI_KEYS,
				modelPageServices(modelRows),
				goalSettings(
					() => ({ defaultModel: null }),
					() => assert.fail("unexpected settings update"),
				),
				{
					session: testSession,
					serve: (host) =>
						host.serve(
							SessionGoal,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(emptyGoal);
								return {
									goal: () => self.derive([cell], ([g]) => g),
									readGoal: async () => cell.value,
									setGoal: async (input) => {
										writes.push(input);
										if (writes.length === 1) {
											await finishSave.promise;
											throw invalid("args", "Fixture could not save goal.");
										}
										cell.set({ ...emptyGoal, revision: 1, objective: input.objective, status: "active" });
										return cell.value;
									},
									checkpoint: async () => cell.value,
									pause: async () => cell.value,
									resume: async () => cell.value,
									stop: async () => cell.value,
									reset: async () => cell.value,
								};
							},
							{ admit: () => constant(allow({ granted: ["read", "send"] as const })) },
						),
				},
			],
			address: "/",
		},
		context,
	);
	page.render(
		<>
			<TabNameReporters part={GoalsPane.part} pieces={[[]]} session={testSession} tabs={area.tabs} />
			<TestSessionTabsProvider value={area.tabs}>
				<StandaloneGoalsPane />
			</TestSessionTabsProvider>
			<CloseReady contract={GoalsPaneClose} session={testSession} />
		</>,
	);
	await waitFor(() => assert.ok(document.querySelector("[data-close-ready]")));
	assert.ok(closeRequest);

	const open = await page.screen.findByRole<HTMLButtonElement>("button", { name: "Set goal" });
	open.focus();
	await page.user.keyboard("{Enter}");
	const { objective, rubric, turns, tokens, minutes, cancel, submit } = goalEditor();
	await page.user.tab();
	assert.ok(document.activeElement === objective);
	assert.equal(objective.validity.valueMissing, true);
	assert.equal(submit.disabled, true);
	assert.equal(turns.value, "12");
	assert.equal(rubric.value, "");
	assert.equal(tokens.value, "");
	assert.equal(minutes.value, "");
	await page.user.type(objective, "   ");
	assert.equal(submit.disabled, true, "whitespace is not an objective");
	await replaceValue(page, objective, "  Verify the fixture  ");
	await page.user.type(rubric, "   ");

	for (const [control, values] of [
		[turns, ["0", "501", "2.5"]],
		[tokens, ["99", "100.5"]],
		[minutes, ["0", "1441"]],
	] as const) {
		for (const value of values) {
			await replaceValue(page, control, value);
			assert.equal(control.value, value);
			assert.equal(control.validity.valid, false);
			await page.user.click(submit);
			assert.equal(writes.length, 0);
		}
		await page.user.clear(control);
		assert.equal(control.validity.valid, true, "an empty budget is permitted");
	}
	const expected = {
		objective: "Verify the fixture",
		rubric: null,
		modelOverride: null,
		maxTurns: null,
		maxTokens: null,
		maxDurationMinutes: null,
		activate: true,
		expectedRevision: 0,
	};
	try {
		await page.user.dblClick(submit);
		await waitFor(() => assert.deepEqual(writes, [expected]));
		closeRequest();
		await waitFor(() => assert.deepEqual(area.closed, [area.expected.slice(1)]));
		assert.equal(objective.value, "  Verify the fixture  ");
		for (const control of [objective, rubric, turns, tokens, minutes, cancel, submit, open]) {
			assert.equal(control.disabled, true);
		}
		assert.ok(document.querySelector("[data-goals-model-rows] [data-providers-model-trigger]") === null);
	} finally {
		finishSave.resolve();
	}

	assert.match((await page.screen.findByRole("alert")).textContent ?? "", /Fixture could not save goal/);
	assert.equal(objective.value, "  Verify the fixture  ");
	assert.equal(submit.disabled, false);
	submit.focus();
	await page.user.keyboard("{Enter}");
	await waitFor(() => {
		assert.equal(document.querySelector("[data-goals-objective]")?.textContent, "Verify the fixture");
		assert.ok(document.querySelector("[data-goals-form]") === null);
	});
	assert.deepEqual(writes, [expected, expected]);
	closeRequest();
	await waitFor(() => assert.deepEqual(area.closed, [area.expected.slice(1), area.expected]));
	assert.deepEqual(page.errors, []);
});

it("edits a goal with the PowerToys allowlist, shows linked Plan progress, and pauses and stops", async () => {
	let current: SessionGoalSnapshot = {
		session: testSession,
		revision: 2,
		objective: "Migrate all storage adapters to WAL mode",
		rubric: "Zero test failures",
		status: "active",
		stopReason: null,
		modelOverride: null,
		budgets: { maxTokens: 50_000, maxTurns: 10, maxDurationMinutes: 30 },
		tokensUsed: 8_400,
		turnsUsed: 2,
		consecutiveNoProgress: 1,
		maxNoProgressStrikes: 3,
		startedAtMs: Date.now() - 60_000,
		updatedAtMs: Date.now(),
		linkedPlan: {
			adopted: true,
			revision: 3,
			completed: 2,
			total: 4,
			percent: 50,
			nextStep: "Update migration tests",
		},
		checkpoints: [
			{
				turn: 1,
				status: "active",
				progressMade: true,
				note: "Converted scheduler store",
				planCompleted: 2,
				planTotal: 4,
				timestampMs: Date.now() - 30_000,
			},
		],
	};

	page = await pageStandIns(
		{
			tree,
			preferences: [
				[GoalsPanePreference, true],
				[
					ModelAllowlistPreference,
					{
						enabled: true,
						models: [
							{
								provider: anthropic,
								model: haiku.model,
								modelName: haiku.name,
								providerLabel: anthropicRow.name,
							},
						],
					},
				],
			],
			serve: [
				sendStandIn(testSession),
				PI_KEYS,
				modelPageServices(modelRows),
				goalSettings(
					() => ({ piWorkspace: pi, defaultModel: sonnetChoice }),
					() => assert.fail("unexpected settings update"),
				),
				{
					serve: (host) => {
						host.serve(
							PowertoysTerminalUpload,
							() => ({
								uploadFiles: async () => {
									throw new Error("Unexpected upload");
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
				{
					session: testSession,
					serve: (host) => {
						host.serve(
							SessionGoal,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(current);
								const update = (patch: Partial<SessionGoalSnapshot>) => {
									current = { ...current, ...patch, revision: current.revision + 1 };
									cell.set(current);
									return current;
								};
								return {
									goal: () => self.derive([cell], ([g]) => g),
									readGoal: async () => current,
									setGoal: async (input) =>
										update({
											objective: input.objective,
											rubric: input.rubric ?? null,
											modelOverride: input.modelOverride ?? null,
											budgets: {
												maxTurns: input.maxTurns ?? null,
												maxTokens: input.maxTokens ?? null,
												maxDurationMinutes: input.maxDurationMinutes ?? null,
											},
											status: "active",
										}),
									checkpoint: async () => current,
									pause: async () => update({ status: "paused" }),
									resume: async () => update({ status: "active", consecutiveNoProgress: 0 }),
									stop: async () => update({ status: "stopped", stopReason: "Stopped by operator." }),
									reset: async () => update({ objective: "", status: "idle" }),
								};
							},
							{ admit: () => constant(allow({ granted: ["read", "send"] as const })) },
						);
					},
				},
			],
			builtIns,
			facets: [
				{ name: "rcarmo.goals", facet: goalsWeb },
				{ name: "rcarmo.powertoys", facet: powertoysWeb },
			],
			address: "/",
		},
		context,
	);
	page.render(<StandaloneGoalsPane />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-goals-status]")?.getAttribute("data-goals-status"), "active");
		assert.match(document.querySelector("[data-goals-objective]")?.textContent ?? "", /Migrate all storage adapters/);
		assert.equal(document.querySelector("[data-goals-plan]")?.textContent, "2/4 · 50%");
		assert.equal(document.querySelector("[data-goals-strikes]")?.textContent, "1 / 3");
	});

	await waitFor(() => assert.equal(badge(), "Default · Claude Sonnet (Anthropic work)"));
	const edit = page.screen.getByRole("button", { name: "Edit" });
	await page.user.click(edit);
	let fields = goalEditor();
	await replaceValue(page, fields.objective, "Discarded draft");
	await replaceValue(page, fields.turns, "7");
	const send = await page.screen.findByRole("button", { name: "Send to Agent" });
	await page.user.click(send);
	const preview = (await page.screen.findByRole("dialog", { name: "Send to Agent" })).querySelector(
		"[data-pane-send-preview]",
	);
	assert.equal(
		preview?.textContent,
		"Status: active · Turns used: 2\nObjective: Migrate all storage adapters to WAL mode",
	);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(page!.screen.queryByRole("dialog", { name: "Send to Agent" }), null));
	await page.user.click(fields.cancel);
	assert.ok(document.activeElement === edit);
	assert.ok(document.querySelector("[data-goals-form]") === null);
	assert.equal(current.revision, 2);

	await page.user.click(edit);
	fields = goalEditor();
	assert.equal(fields.objective.value, "Migrate all storage adapters to WAL mode");
	assert.equal(fields.rubric.value, "Zero test failures");
	assert.equal(fields.turns.value, "10");
	assert.equal(fields.tokens.value, "50000");
	assert.equal(fields.minutes.value, "30");
	await replaceValue(page, fields.objective, "Verify WAL migrations");
	await replaceValue(page, fields.rubric, "No migration errors");
	await replaceValue(page, fields.turns, "500");
	await replaceValue(page, fields.tokens, "100");
	await replaceValue(page, fields.minutes, "1440");
	let picker = await openPicker(page, "[data-goals-model-rows]");
	assert.deepEqual(
		Array.from(picker.querySelectorAll("[data-providers-model]"), (item) =>
			item.getAttribute("data-providers-model"),
		),
		[haiku.model],
	);
	await page.user.click(required(`[data-providers-model="${haiku.model}"]`, picker));
	await page.user.click(fields.submit);
	await waitFor(() => assert.equal(badge(), "Claude Haiku (Anthropic work)"));
	assert.deepEqual(current.modelOverride, haikuChoice);
	assert.equal(current.objective, "Verify WAL migrations");
	assert.equal(current.rubric, "No migration errors");
	assert.deepEqual(current.budgets, { maxTurns: 500, maxTokens: 100, maxDurationMinutes: 1440 });

	await page.user.click(required("[data-goals-edit] button"));
	picker = await openPicker(page, "[data-goals-model-rows]");
	await page.user.click(required("[data-providers-no-model]", picker));
	await page.user.click(required("[data-goals-submit] button"));
	await waitFor(() => assert.equal(badge(), "Default · Claude Sonnet (Anthropic work)"));
	assert.equal(current.modelOverride, null);

	// Pause, then Stop.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-goals-pause] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-goals-status]")?.getAttribute("data-goals-status"), "paused");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-goals-stop] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-goals-status]")?.getAttribute("data-goals-status"), "stopped");
		assert.match(document.querySelector("[data-goals-stop-reason]")?.textContent ?? "", /Stopped by operator/);
	});

	assert.deepEqual(page.errors, []);
});

it("keeps Goals preferences and the read-only pane usable when GoalsService denies access", async () => {
	const readOnlyGoal: SessionGoalSnapshot = {
		...emptyGoal,
		revision: 1,
		objective: "Read-only objective",
		status: "active",
		tokensUsed: 500,
		turnsUsed: 1,
	};

	page = await pageStandIns(
		{
			tree,
			preferences: [[GoalsPanePreference, true]],
			serve: [
				sendStandIn(testSession, undefined, false),
				PI_KEYS,
				modelPageServices([]),
				{
					serve: (host) =>
						host.serve(
							GoalsService,
							() => {
								throw new Error("unreachable");
							},
							{
								admit: () => constant(deny("Owner access required")),
							},
						),
				},
				{
					session: testSession,
					serve: (host) => {
						host.serve(
							SessionGoal,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(readOnlyGoal);
								return {
									goal: () => self.derive([cell], ([g]) => g),
									readGoal: async () => readOnlyGoal,
									setGoal: async () => readOnlyGoal,
									checkpoint: async () => readOnlyGoal,
									pause: async () => readOnlyGoal,
									resume: async () => readOnlyGoal,
									stop: async () => readOnlyGoal,
									reset: async () => readOnlyGoal,
								};
							},
							{ admit: () => constant(allow({ granted: ["read"] as const })) },
						);
					},
				},
			],
			builtIns,
			facets: [{ name: "rcarmo.goals", facet: goalsWeb }],
			address: "/?modal=pi.chrome.me/goals",
		},
		context,
	);
	page.render(
		<>
			<StandaloneGoalsPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-goals-readonly]") !== null);
		assert.equal(badge(), "Session model");
		assert.ok(document.querySelector('[data-goals-settings-panel="unavailable"]') !== null);
		assert.match(
			document.querySelector('[data-goals-settings-panel="unavailable"]')?.textContent ?? "",
			/Goals are unavailable for this session/,
		);
		assert.ok(document.querySelector("[data-goals-default-model-rows]") === null);
		assert.ok(document.querySelector("[data-goals-toolbar]") === null);
		assert.equal(page!.screen.queryByRole("button", { name: "Send to Agent" }), null);
		assert.equal(document.querySelector("[data-goals-objective]")?.textContent, "Read-only objective");
		assert.ok(document.querySelector("[data-goals-form]") === null);
		assert.equal(document.querySelector("[data-goals-opens]")?.getAttribute("data-goals-opens"), "menu");
	});

	const checkbox = document.querySelector<HTMLElement>(
		'[data-goals-pane-checkbox][role="checkbox"], [data-goals-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-goals-opens]")?.getAttribute("data-goals-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});

it("selects and clears the default model in Your preferences → Goals", async () => {
	let defaultModel: ModelChoice | null = null;
	page = await pageStandIns(
		{
			tree,
			builtIns,
			address: "/?modal=pi.chrome.me/goals",
			facets: [{ name: "rcarmo.goals", facet: goalsWeb }],
			serve: [
				PI_KEYS,
				modelPageServices(modelRows),
				goalSettings(
					() => ({ piWorkspace: pi, defaultModel }),
					(choice) => {
						defaultModel = choice;
					},
				),
			],
		},
		context,
	);
	page.render(<PreferencesProbe />);

	const rows = "[data-goals-default-model-rows]";
	const trigger = () => required(`${rows} [data-providers-model-trigger]`);
	let picker = await openPicker(page, rows);
	await page.user.click(required(`[data-providers-model="${haiku.model}"]`, picker));
	await waitFor(() => assert.match(trigger().textContent ?? "", /Claude Haiku/));
	assert.deepEqual(defaultModel, haikuChoice);

	picker = await openPicker(page, rows);
	await page.user.click(required("[data-providers-no-model]", picker));
	await waitFor(() => assert.match(trigger().textContent ?? "", /Choose a model/i));
	assert.equal(defaultModel, null);
	assert.deepEqual(page.errors, []);
});
