import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { GoalsPanePreference, SessionGoal, type SessionGoalSnapshot } from "../contract.ts";
import { goalsPaneRoute } from "../contract.web.ts";
import goalsWeb, { GoalsIcon, GoalsSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("goals-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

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

it("renders active goal, linked Plan progress, and Pause / Stop operator controls", async () => {
	let current: SessionGoalSnapshot = {
		session: testSession,
		revision: 2,
		objective: "Migrate all storage adapters to WAL mode",
		rubric: "Zero test failures",
		status: "active",
		stopReason: null,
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
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Goals demo" }],
			},
			preferences: [[GoalsPanePreference, true]],
			serve: [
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
									setGoal: async (input) => update({ objective: input.objective, status: "active" }),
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
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.goals", facet: goalsWeb }],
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

it("renders read-only view without send tick and toggles GoalsPanePreference", async () => {
	const readOnlyGoal: SessionGoalSnapshot = {
		session: testSession,
		revision: 1,
		objective: "Read-only objective",
		rubric: null,
		status: "active",
		stopReason: null,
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
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Goals demo" }],
			},
			preferences: [[GoalsPanePreference, true]],
			serve: [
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
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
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
		assert.equal(document.querySelector("[data-goals-toolbar]"), null);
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
