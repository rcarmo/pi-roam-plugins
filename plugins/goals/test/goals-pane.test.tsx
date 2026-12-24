import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { ModelAllowlistPreference, PowertoysTerminalUpload } from "../../powertoys/contract.ts";
import { anthropic, anthropicRow, haiku, modelRows, sonnet } from "../../powertoys/test/model-fixtures.ts";
import powertoysWeb from "../../powertoys/web.tsx";
import {
	GoalsPanePreference,
	GoalsService,
	type GoalsSettings,
	SessionGoal,
	type SessionGoalSnapshot,
} from "../contract.ts";
import { goalsPaneRoute } from "../contract.web.ts";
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
const haikuChoice = { provider: anthropic, model: haiku.model, thinking: "medium" } satisfies ModelChoice;
const sonnetChoice = { provider: anthropic, model: sonnet.model, thinking: "low" } satisfies ModelChoice;
const badge = () => document.querySelector("[data-goals-model]")?.textContent;

function required(selector: string, scope: ParentNode = document): HTMLElement {
	const node = scope.querySelector<HTMLElement>(selector);
	assert.ok(node !== null, `missing ${selector}`);
	return node;
}

async function openPicker(activePage: PageStandIns, rows: string) {
	await activePage.user.click(await waitFor(() => required(`${rows} [data-providers-model-trigger]`)));
	return waitFor(() => required("[data-providers-models]"));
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
				modelPageServices(modelRows),
				goalSettings(
					() => ({ piWorkspace: pi, defaultModel: sonnetChoice }),
					() => assert.fail("unexpected settings update"),
				),
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal?.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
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
											modelOverride: input.modelOverride ?? null,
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
	await page.user.click(required("[data-goals-edit] button"));
	let picker = await openPicker(page, "[data-goals-model-rows]");
	assert.deepEqual(
		Array.from(picker.querySelectorAll("[data-providers-model]"), (item) =>
			item.getAttribute("data-providers-model"),
		),
		[haiku.model],
	);
	await page.user.click(required(`[data-providers-model="${haiku.model}"]`, picker));
	await page.user.click(required("[data-goals-submit] button"));
	await waitFor(() => assert.equal(badge(), "Claude Haiku (Anthropic work)"));
	assert.deepEqual(current.modelOverride, haikuChoice);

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
		session: testSession,
		revision: 1,
		objective: "Read-only objective",
		rubric: null,
		status: "active",
		stopReason: null,
		modelOverride: null,
		budgets: { maxTokens: null, maxTurns: 10, maxDurationMinutes: null },
		tokensUsed: 500,
		turnsUsed: 1,
		consecutiveNoProgress: 0,
		maxNoProgressStrikes: 3,
		startedAtMs: Date.now(),
		updatedAtMs: Date.now(),
		linkedPlan: null,
		checkpoints: [],
	};

	page = await pageStandIns(
		{
			tree,
			preferences: [[GoalsPanePreference, true]],
			serve: [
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
