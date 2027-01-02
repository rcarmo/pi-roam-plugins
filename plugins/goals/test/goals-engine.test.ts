import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import {
	CODEMODE_TOOL_NAME,
	ConversationBusy,
	type ConversationId,
	fauxAssistantMessage,
	fauxToolCall,
	LiveDoc,
	type LiveState,
	type RunEnd,
} from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
	applyAgentResumeMutation,
	applyAgentSetGoalMutation,
	applyCheckpointMutation,
	applyPaneSetGoalMutation,
	budgetLimitReason,
	buildGoalContinuationPrompt,
	deriveLinkedPlanProgress,
	emptyStoredGoalState,
	evaluateTurnBoundary,
	goalIdentityOf,
	SessionGoal,
	type StoredGoalState,
	sameGoalIdentity,
	shouldPublishGoalSnapshot,
} from "../contract.ts";
import { applyPaneResumeMutation, applyPauseMutation } from "../engine.ts";
import { admitGoalContinuation, goalRunEnding } from "../worker.ts";

it("enforces token/turn/time budgets, rcarmo.plan completion, and the 3-strike no-progress circuit breaker", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Ship feature";
	doc.status = "active";
	doc.budgets = { maxTokens: 5000, maxTurns: 10, maxDurationMinutes: 30 };
	doc.startedAtMs = 1_000_000;
	doc.planEligible = true; // An empty adopted Plan was observed at activation.

	// Strike 1 (no plan progress, no checkpoint)
	const t1 = evaluateTurnBoundary(doc, 400, null, 1_060_000);
	assert.equal(t1.shouldContinue, true);
	assert.equal(doc.consecutiveNoProgress, 1);

	// Strike 2
	const t2 = evaluateTurnBoundary(doc, 400, null, 1_120_000);
	assert.equal(t2.shouldContinue, true);
	assert.equal(doc.consecutiveNoProgress, 2);

	// Advancing `rcarmo.plan` resets no-progress strikes to 0!
	const t3 = evaluateTurnBoundary(
		doc,
		400,
		{ adopted: true, revision: 2, completed: 1, total: 3, percent: 33, nextStep: "Step 2" },
		1_180_000,
	);
	assert.equal(t3.shouldContinue, true);
	assert.equal(doc.consecutiveNoProgress, 0);

	// Now 3 consecutive unadvancing turns trip the 3-strike circuit breaker -> `blocked`!
	const fixedPlan = { adopted: true, revision: 2, completed: 1, total: 3, percent: 33, nextStep: "Step 2" };
	assert.equal(evaluateTurnBoundary(doc, 300, fixedPlan, 1_200_000).shouldContinue, true);
	assert.equal(evaluateTurnBoundary(doc, 300, fixedPlan, 1_220_000).shouldContinue, true);
	const tripped = evaluateTurnBoundary(doc, 300, fixedPlan, 1_240_000);
	assert.equal(tripped.shouldContinue, false);
	assert.equal(tripped.nextStatus, "blocked");
	assert.match(doc.stopReason ?? "", /Circuit breaker tripped/);

	// Resume + complete all plan steps -> transitions automatically to `complete`!
	doc.status = "active";
	doc.consecutiveNoProgress = 0;
	const completed = evaluateTurnBoundary(
		doc,
		200,
		{ adopted: true, revision: 4, completed: 3, total: 3, percent: 100, nextStep: null },
		1_260_000,
	);
	assert.equal(completed.shouldContinue, false);
	assert.equal(completed.nextStatus, "complete");

	// Token budget exhaustion -> `budget_limited`!
	doc.status = "active";
	applyCheckpointMutation(doc, { note: "Re-opened for perf pass", progressMade: true }, null, 1_270_000);
	const overBudget = evaluateTurnBoundary(doc, 4000, null, 1_280_000);
	assert.equal(overBudget.shouldContinue, false);
	assert.equal(overBudget.nextStatus, "budget_limited");
});

it("executes rcarmo__goals Code Mode tools end-to-end in an isolated session worker", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "goals-isolated-"));
	const pluginDir = await stagePlugin(isolated, "goals");

	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const set = await tools.rcarmo__goals__goal__set({
									objective: "Verify end-to-end goal lifecycle",
									rubric: "All assertions pass",
									maxTurns: 5,
									activate: true
								});
								const cp = await tools.rcarmo__goals__goal__checkpoint({
									note: "Completed verification",
									progressMade: true,
									status: "complete"
								});
								const refused = await tools.rcarmo__goals__goal__set({ objective: "Try again", maxTurns: null });
								const resumed = await tools.rcarmo__goals__goal__resume({});
								const checkpoint = await tools.rcarmo__goals__goal__checkpoint({ note: "Try again", status: "active" });
								await tools.rcarmo__goals__pane__open({});
								await tools.rcarmo__goals__pane__close({});
								return { initialStatus: set.status, finalStatus: cp.status, checkpoints: cp.checkpoints.length,
									refused: refused.status, resumed: resumed.status, checkpoint: checkpoint.status, limit: refused.budgets.maxTurns };
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Goal completed.");
				},
			]);

			const turn = await harness.ask("Run goal lifecycle", context);
			assert.equal(turn.status, "done");
			assert.match(toolOutput, /\\"initialStatus\\":\\"active\\"/);
			assert.match(toolOutput, /\\"finalStatus\\":\\"complete\\"/);
			assert.match(toolOutput, /\\"checkpoints\\":1/);
			assert.match(toolOutput, /\\"refused\\":\\"complete\\"/);
			assert.match(toolOutput, /\\"resumed\\":\\"complete\\"/);
			assert.match(toolOutput, /\\"checkpoint\\":\\"complete\\"/);
			assert.match(toolOutput, /\\"limit\\":5/);

			// The worker still charges the run after the agent has renamed and completed its goal.
			const readGoal = () =>
				harness.host.root(async (call) => {
					const service = await call.get(SessionGoal, { session: harness.session });
					assert.ok(service.readGoal);
					return service.readGoal({}, call);
				}, context);
			const deadline = AbortSignal.timeout(5_000);
			let settled = await readGoal();
			while (settled.turnsUsed === 0 && !deadline.aborted) {
				await delay(20);
				settled = await readGoal();
			}
			assert.equal(settled.status, "complete");
			assert.equal(settled.turnsUsed, 1);
			assert.ok(settled.tokensUsed > 0);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});

it("derives linked Plan progress from plan[] statuses, not a nonexistent summary", () => {
	const progress = deriveLinkedPlanProgress({
		adopted: true,
		revision: 7,
		plan: [
			{ step: "One", status: "completed" },
			{ step: "Two", status: "completed" },
			{ step: "Three", status: "in_progress" },
			{ step: "Four", status: "pending" },
		],
		summary: { total: 99, completed: 99, percent: 99 },
	});
	assert.deepEqual(progress, {
		adopted: true,
		revision: 7,
		completed: 2,
		total: 4,
		percent: 50,
		nextStep: "Three",
	});
	assert.equal(deriveLinkedPlanProgress({ adopted: true, revision: 1, plan: [] })?.percent, 0);
	// Malformed payloads are unknown, never a fabricated zero.
	assert.equal(deriveLinkedPlanProgress(null), null);
	assert.equal(deriveLinkedPlanProgress({ adopted: true }), null);
	assert.equal(deriveLinkedPlanProgress({ adopted: true, revision: 1, plan: [{ step: "x" }, "junk"] }), null);
	assert.equal(
		deriveLinkedPlanProgress({ adopted: true, revision: 1, plan: [{ step: "x", status: "unknown" }] }),
		null,
	);
	assert.equal(deriveLinkedPlanProgress({ adopted: "false", revision: 1, plan: [] }), null);
	assert.equal(deriveLinkedPlanProgress({ adopted: true, revision: "1", plan: [] }), null);

	// Derived completion drives goal auto-complete.
	const doc = emptyStoredGoalState();
	doc.objective = "Finish the plan";
	doc.status = "active";
	doc.startedAtMs = 1_000;
	doc.planEligible = true;
	const done = deriveLinkedPlanProgress({
		adopted: true,
		revision: 3,
		plan: [
			{ step: "One", status: "completed" },
			{ step: "Two", status: "completed" },
		],
	});
	assert.equal(evaluateTurnBoundary(doc, 10, done, 2_000).nextStatus, "complete");
});

it("rechecks budgets, goal identity, and live-cell monotonicity", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Bounded";
	doc.status = "active";
	doc.startedAtMs = 0;
	doc.budgets = { maxTokens: 1_000, maxTurns: 2, maxDurationMinutes: 10 };
	assert.equal(budgetLimitReason(doc, 60_000), null);
	doc.tokensUsed = 1_000;
	assert.match(budgetLimitReason(doc, 60_000) ?? "", /Token budget/);
	doc.tokensUsed = 0;
	doc.turnsUsed = 2;
	assert.match(budgetLimitReason(doc, 60_000) ?? "", /Turn budget/);
	doc.turnsUsed = 0;
	assert.match(budgetLimitReason(doc, 600_000) ?? "", /Time budget/);

	const identity = goalIdentityOf(doc);
	assert.equal(sameGoalIdentity(identity, doc), true);
	// Tightening a budget keeps identity; a replacement goal does not.
	doc.budgets.maxTokens = 500;
	assert.equal(sameGoalIdentity(identity, doc), true);
	assert.equal(sameGoalIdentity(identity, { ...doc, startedAtMs: 5 }), false);
	doc.objective = "Agent edited the objective";
	assert.equal(sameGoalIdentity(identity, doc), true);
	assert.equal(sameGoalIdentity(null, doc), false);

	assert.equal(shouldPublishGoalSnapshot(5, 6), true);
	assert.equal(shouldPublishGoalSnapshot(5, 5), false);
	assert.equal(shouldPublishGoalSnapshot(5, 4), false);
	assert.equal(shouldPublishGoalSnapshot(5, 5, 100, 125), true);
	assert.equal(shouldPublishGoalSnapshot(5, 5, 125, 100), false);
	assert.equal(shouldPublishGoalSnapshot(5, 4, 100, 125), false);
});

it("honours aborts and failures after a model has answered", () => {
	const answered: RunEnd = {
		kind: "answered",
		reason: "answer",
		first: 1 as never,
		last: 2 as never,
		answer: 2 as never,
		taskId: "run" as never,
	};
	assert.equal(goalRunEnding(answered), "answered");
	assert.equal(goalRunEnding({ ...answered, cut: "aborted" }), "aborted");
	assert.equal(goalRunEnding({ ...answered, cut: "faulted" }), "failed");
	assert.equal(goalRunEnding({ kind: "unanswered", taskId: answered.taskId, reason: "no_model" }), "failed");
});

it("counts failed and aborted endings instead of leaving the goal active", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Survive errors";
	doc.status = "active";
	doc.startedAtMs = 0;
	doc.budgets = { maxTokens: null, maxTurns: null, maxDurationMinutes: null };
	const failed = { ending: "failed" } as const;
	const plan = { adopted: true, total: 3, completed: 0, percent: 0, nextStep: "First", revision: 1 };
	for (let i = 1; i <= 3; i++) {
		// Checkpoints and rewrites without new completed steps cannot clear a failed run's strike.
		applyCheckpointMutation(doc, { note: "Trying again", progressMade: true }, null, i * 1_000);
		const end = evaluateTurnBoundary(doc, 0, { ...plan, revision: i }, i * 1_000, failed);
		assert.equal(doc.turnsUsed, i);
		assert.equal(doc.consecutiveNoProgress, i);
		assert.equal(end.nextStatus, i === 3 ? "blocked" : "active");
	}
	assert.match(doc.stopReason ?? "", /last run failed/);

	// An aborted run counts the turn and pauses; it never auto-continues.
	doc.status = "active";
	doc.consecutiveNoProgress = 0;
	const aborted = evaluateTurnBoundary(doc, 0, null, 4_000, { ending: "aborted" });
	assert.equal(aborted.shouldContinue, false);
	assert.equal(aborted.nextStatus, "paused");
	assert.equal(doc.turnsUsed, 4);

	// Unknown Plan progress neither resets nor increments strikes.
	doc.status = "active";
	doc.consecutiveNoProgress = 2;
	evaluateTurnBoundary(doc, 0, null, 5_000, { planUnknown: true });
	assert.equal(doc.consecutiveNoProgress, 2);
});

it("admission rechecks budgets, staleness, busyness, and model availability", async () => {
	const makeDoc = (): StoredGoalState => {
		const doc = emptyStoredGoalState();
		doc.objective = "Admit carefully";
		doc.status = "active";
		doc.revision = 3;
		doc.startedAtMs = 0;
		doc.budgets = { maxTokens: 1_000, maxTurns: 12, maxDurationMinutes: null };
		return doc;
	};
	const choice = { provider: "p", model: "m", thinking: "off" } as never;
	const run = async (
		doc: StoredGoalState,
		overrides: {
			live?: (id: ConversationId) => Partial<LiveState>;
			admitError?: Error;
			atAdmit?: (id: ConversationId) => void;
			afterAdmitCommit?: (id: ConversationId) => void;
			closing?: () => boolean;
			currentMain?: () => ConversationId | null;
			selectModel?: Parameters<typeof admitGoalContinuation>[1]["selectModel"];
			prepareModel?: Parameters<typeof admitGoalContinuation>[1]["prepareModel"];
		} = {},
	) => {
		const admitted: { id: ConversationId; draft: unknown }[] = [];
		type Entry = (typeof admitted)[number];
		type DraftTx = { pending: Entry[]; doc: (token: unknown, id: ConversationId) => Promise<unknown> };
		const open = {
			get closing() {
				return overrides.closing?.() ?? false;
			},
			durable: {
				conversation: async (id: ConversationId) => ({
					admit: async (tx: DraftTx, draft: unknown) => {
						if (overrides.admitError) throw overrides.admitError;
						tx.pending.push({ id, draft });
						overrides.atAdmit?.(id);
					},
				}),
				snapshot: async (token: unknown, id: ConversationId) =>
					token === LiveDoc ? (overrides.live?.(id) ?? {}) : doc,
				commit: async (fn: (tx: DraftTx) => Promise<unknown>) => {
					const pending: Entry[] = [];
					const next = structuredClone(doc);
					const result = await fn({
						pending,
						doc: async (token, id) => (token === LiveDoc ? (overrides.live?.(id) ?? {}) : next),
					});
					Object.assign(doc, next);
					for (const entry of pending) {
						admitted.push(entry);
						overrides.afterAdmitCommit?.(entry.id);
					}
					return result;
				},
			},
		};
		const result = await admitGoalContinuation(open as unknown as Parameters<typeof admitGoalContinuation>[0], {
			convId: 1 as ConversationId,
			session: "session" as never,
			prompt: "Continue",
			requestId: "req",
			linkedPlan: null,
			revision: 3,
			currentMain: overrides.currentMain ?? (() => 1 as ConversationId),
			selectModel: overrides.selectModel ?? (async () => ({ kind: "current" }) as never),
			prepareModel: overrides.prepareModel ?? (async () => true),
		});
		return { result, admitted };
	};

	// Budget crossed since evaluation: transition, never admit, never select a model.
	const overBudget = makeDoc();
	overBudget.tokensUsed = 1_500;
	let selected = false;
	const limited = await run(overBudget, {
		selectModel: async () => {
			selected = true;
			return { kind: "current" } as never;
		},
	});
	assert.equal(limited.result?.status, "budget_limited");
	assert.equal(limited.admitted.length, 0);
	assert.equal(selected, false);

	// Paused during model selection: no model change, no admission.
	const paused = makeDoc();
	let prepared = false;
	const stalePause = await run(paused, {
		selectModel: async () => {
			paused.status = "paused";
			paused.revision += 1;
			return { kind: "change", choice } as never;
		},
		prepareModel: async () => {
			prepared = true;
			return true;
		},
	});
	assert.equal(stalePause.result, null);
	assert.equal(stalePause.admitted.length, 0);
	assert.equal(prepared, false);

	// Edited during model preparation: revision guard refuses admission.
	const edited = makeDoc();
	const staleEdit = await run(edited, {
		selectModel: async () => ({ kind: "change", choice }) as never,
		prepareModel: async () => {
			edited.revision += 1;
			return true;
		},
	});
	assert.equal(staleEdit.result, null);
	assert.equal(staleEdit.admitted.length, 0);

	// A switch during model selection or preparation must not admit input to the old main.
	for (const phase of ["select", "prepare"] as const) {
		const doc = makeDoc();
		let main = true;
		const switched = await run(doc, {
			currentMain: () => (main ? (1 as ConversationId) : null),
			selectModel: async () => {
				if (phase === "select") main = false;
				return { kind: "change", choice } as never;
			},
			prepareModel: async () => {
				assert.equal(phase, "prepare");
				main = false;
				return true;
			},
		});
		assert.equal(switched.result, null);
		assert.deepEqual(switched.admitted, []);
		assert.equal(doc.status, "active");
	}

	// Hold model selection, then promote another conversation. An idle new main gets exactly one admission;
	// a busy new main, a replaced goal, or a second switch does not queue or retry.
	for (const scenario of ["idle", "busy", "replaced", "second switch", "closing", "revoked model"] as const) {
		const doc = makeDoc();
		const selected = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const oldMain = 1 as ConversationId;
		const newMain = 2 as ConversationId;
		let main = oldMain;
		let closing = false;
		const selection: ConversationId[] = [];
		const pending = run(doc, {
			currentMain: () => main,
			closing: () => closing,
			live: (id) => (id === newMain && scenario === "busy" ? { run: {} as never } : {}),
			selectModel: async (_conversation, _rejected, id) => {
				selection.push(id);
				if (id === oldMain) {
					selected.resolve();
					await release.promise;
				} else if (scenario === "second switch") main = 3 as ConversationId;
				else if (scenario === "revoked model") return { kind: "unavailable" };
				return { kind: "current" };
			},
		});
		await selected.promise;
		main = newMain;
		if (scenario === "replaced") doc.revision += 1;
		if (scenario === "closing") closing = true;
		release.resolve();
		const result = await pending;
		assert.deepEqual(
			selection,
			scenario === "busy" || scenario === "replaced" || scenario === "closing" ? [oldMain] : [oldMain, newMain],
		);
		assert.deepEqual(
			result.admitted.map(({ id }) => id),
			scenario === "idle" ? [newMain] : [],
		);
		assert.equal(doc.status, scenario === "revoked model" ? "blocked" : "active");
	}

	// Only an uncommitted admission can be retried. A switch inside admission rolls back the old input;
	// a switch after commit never starts a second copy, even if another caller had the same dispatch owed.
	for (const when of ["during", "after"] as const) {
		const doc = makeDoc();
		const first = 1 as ConversationId;
		const second = 2 as ConversationId;
		let main = first;
		const switchMain = (id: ConversationId) => {
			if (id === first) main = second;
		};
		const original = await run(doc, {
			currentMain: () => main,
			...(when === "during" ? { atAdmit: switchMain } : { afterAdmitCommit: switchMain }),
		});
		assert.deepEqual(
			original.admitted.map(({ id }) => id),
			[when === "during" ? second : first],
		);
		assert.equal(doc.lastAdmittedRevision, 3);
		assert.equal(doc.revision, 3);
		const duplicate = await run(doc, {
			currentMain: () => main,
			selectModel: async () => assert.fail("A committed admission already owns this revision"),
		});
		assert.deepEqual(duplicate.admitted, []);
	}

	// Idle-only admission racing a starting turn declines quietly.
	const busy = makeDoc();
	const declined = await run(busy, { admitError: new ConversationBusy(1 as never) });
	assert.equal(declined.result, null);
	assert.equal(busy.status, "active");

	// If another run starts during model selection, leave it in charge, even if selection found no model.
	const raced = makeDoc();
	let running = false;
	const racedResult = await run(raced, {
		live: () => (running ? { run: {} as never } : {}),
		selectModel: async () => {
			running = true;
			return { kind: "unavailable" } as never;
		},
	});
	assert.equal(racedResult.result, null);
	assert.equal(racedResult.admitted.length, 0);
	assert.equal(raced.status, "active");

	// No eligible model blocks instead of dispatching.
	const noModel = makeDoc();
	let attempts = 0;
	const blocked = await run(noModel, {
		selectModel: async () => (attempts++ === 0 ? { kind: "change", choice } : { kind: "unavailable" }) as never,
		prepareModel: async () => false,
	});
	assert.equal(blocked.result?.status, "blocked");
	assert.equal(blocked.admitted.length, 0);
});

it("agent set is tighten-only, never resets counters, and cannot reactivate terminal goals (#188)", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Bounded";
	doc.status = "active";
	doc.budgets = { maxTokens: 5000, maxTurns: 10, maxDurationMinutes: 30 };
	doc.tokensUsed = 4000;
	doc.turnsUsed = 9;
	doc.consecutiveNoProgress = 2;
	doc.startedAtMs = 1_000_000;

	// Nulls and raises are clamped to the existing bounds; counters/start survive.
	applyAgentSetGoalMutation(
		doc,
		{ objective: "Bounded harder", maxTokens: null, maxTurns: 500, maxDurationMinutes: null },
		null,
		2_000_000,
	);
	assert.deepEqual(doc.budgets, { maxTokens: 5000, maxTurns: 10, maxDurationMinutes: 30 });
	assert.equal(doc.tokensUsed, 4000);
	assert.equal(doc.turnsUsed, 9);
	assert.equal(doc.consecutiveNoProgress, 2);
	assert.equal(doc.startedAtMs, 1_000_000);
	assert.equal(doc.status, "active");

	// Tightening works, including bounding a previously unbounded budget.
	applyAgentSetGoalMutation(doc, { objective: "Bounded harder", maxTokens: 4500, maxTurns: 10 }, null, 2_100_000);
	assert.equal(doc.budgets.maxTokens, 4500);
	const unbounded = emptyStoredGoalState();
	applyAgentSetGoalMutation(unbounded, { objective: "Fresh", maxTokens: 1000, maxTurns: 500 }, null, 2_200_000);
	assert.equal(unbounded.budgets.maxTokens, 1000);
	assert.equal(unbounded.budgets.maxTurns, 12); // default bound cannot be raised by tools
	assert.equal(unbounded.status, "active");
	assert.equal(unbounded.startedAtMs, 2_200_000);

	// Terminal states: agent set/resume/checkpoint cannot reactivate.
	for (const status of ["blocked", "budget_limited", "complete", "stopped"] as const) {
		doc.status = status;
		applyAgentSetGoalMutation(doc, { objective: "Again", maxTurns: null, activate: true }, null, 3_000_000);
		assert.equal(doc.status, status);
		applyAgentResumeMutation(doc, null, 3_100_000);
		assert.equal(doc.status, status);
		for (const attempted of ["active", "blocked", "complete"] as const) {
			applyCheckpointMutation(doc, { note: "trust me", progressMade: true, status: attempted }, null, 3_200_000);
			assert.equal(doc.status, status);
		}
		assert.equal(doc.tokensUsed, 4000);
	}

	// Paused is the one agent-resumable state, and strikes are not reset.
	doc.status = "paused";
	applyAgentResumeMutation(doc, null, 3_300_000);
	assert.equal(doc.status, "active");
	assert.equal(doc.consecutiveNoProgress, 2);
});

it("pane set preserves omitted budgets, explicit null clears, and resets counters (#188)", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Old";
	doc.status = "budget_limited";
	doc.budgets = { maxTokens: 5000, maxTurns: 10, maxDurationMinutes: 30 };
	doc.tokensUsed = 5000;
	doc.turnsUsed = 10;

	// Editing only the objective keeps every budget.
	applyPaneSetGoalMutation(doc, { objective: "Edited" }, null, 4_000_000);
	assert.deepEqual(doc.budgets, { maxTokens: 5000, maxTurns: 10, maxDurationMinutes: 30 });
	assert.equal(doc.status, "active");
	assert.equal(doc.tokensUsed, 0);
	assert.equal(doc.turnsUsed, 0);
	assert.equal(doc.startedAtMs, 4_000_000);

	// Explicit null is the operator's way to remove a bound.
	applyPaneSetGoalMutation(doc, { objective: "Edited", maxTokens: null, maxTurns: 20 }, null, 4_100_000);
	assert.deepEqual(doc.budgets, { maxTokens: null, maxTurns: 20, maxDurationMinutes: 30 });
});

it("breaker counts only net-new completed Plan steps, not checkpoints or revisions (#188)", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Ship";
	doc.status = "active";
	doc.budgets = { maxTokens: null, maxTurns: 50, maxDurationMinutes: null };
	doc.startedAtMs = 1_000_000;
	const plan = (revision: number, completed: number) => ({
		adopted: true,
		revision,
		completed,
		total: 5,
		percent: completed * 20,
		nextStep: "next",
	});

	// Self-attested checkpoint progress (explicit or defaulted) does not reset strikes.
	applyCheckpointMutation(doc, { note: "progress!", progressMade: true }, plan(1, 0), 1_010_000);
	applyCheckpointMutation(doc, { note: "also progress" }, plan(1, 0), 1_020_000);
	assert.equal(doc.checkpoints[0]?.progressMade, false);
	assert.equal(doc.checkpoints[1]?.progressMade, true);
	evaluateTurnBoundary(doc, 10, plan(1, 0), 1_060_000);
	assert.equal(doc.consecutiveNoProgress, 1);

	// Plan revision bump without a completed increase is not progress.
	evaluateTurnBoundary(doc, 10, plan(2, 0), 1_120_000);
	assert.equal(doc.consecutiveNoProgress, 2);

	// A net-new completed step resets strikes.
	evaluateTurnBoundary(doc, 10, plan(3, 1), 1_180_000);
	assert.equal(doc.consecutiveNoProgress, 0);

	// Un-completing then re-completing the same step manufactures nothing.
	evaluateTurnBoundary(doc, 10, plan(4, 0), 1_240_000);
	assert.equal(doc.consecutiveNoProgress, 1);
	evaluateTurnBoundary(doc, 10, plan(5, 1), 1_300_000);
	assert.equal(doc.consecutiveNoProgress, 2);
	evaluateTurnBoundary(doc, 10, plan(6, 2), 1_360_000);
	assert.equal(doc.consecutiveNoProgress, 0);
});

it("leaves a Plan finished before the goal started out of completion and progress", () => {
	const plan = (revision: number, completed: number, total: number) => ({
		adopted: true,
		revision,
		completed,
		total,
		percent: Math.round((completed / total) * 100),
		nextStep: completed < total ? "next" : null,
	});
	const start = () => {
		const doc = emptyStoredGoalState();
		applyPaneSetGoalMutation(doc, { objective: "New work", maxTurns: 50 }, plan(7, 5, 5), 1_000_000);
		return doc;
	};

	// The finished checklist is untouched, so it cannot finish the new goal or count as its progress.
	const untouched = start();
	assert.equal(evaluateTurnBoundary(untouched, 0, plan(7, 5, 5), 1_010_000).nextStatus, "active");
	assert.equal(untouched.consecutiveNoProgress, 1);

	// Plan saves increment revisions even when the text is identical.
	assert.equal(evaluateTurnBoundary(untouched, 0, plan(8, 5, 5), 1_015_000).nextStatus, "active");
	assert.equal(untouched.consecutiveNoProgress, 2);
	assert.equal(untouched.lastSeenPlanCompleted, 0);
	assert.doesNotMatch(
		buildGoalContinuationPrompt(untouched, plan(8, 5, 5)),
		/Session Plan progress|Advance `rcarmo__plan`/,
	);

	// Unavailable at activation (including old saved Goals without an eligibility field) is not evidence.
	for (const legacy of [false, true]) {
		const unknown = emptyStoredGoalState();
		applyPaneSetGoalMutation(unknown, { objective: "Unread Plan", maxTurns: 50 }, null, 1_000_000);
		if (legacy) delete unknown.planEligible;
		assert.equal(evaluateTurnBoundary(unknown, 0, plan(9, 5, 5), 1_010_000).nextStatus, "active");
		assert.equal(unknown.lastSeenPlanCompleted, 0);
		evaluateTurnBoundary(unknown, 0, plan(10, 0, 0), 1_020_000);
		assert.doesNotMatch(buildGoalContinuationPrompt(unknown, plan(10, 0, 0)), /Session Plan progress/);
		assert.equal(evaluateTurnBoundary(unknown, 0, plan(11, 1, 1), 1_030_000).nextStatus, "complete");
	}

	// Its five steps are no bar for the checklist that replaces it.
	const replaced = start();
	evaluateTurnBoundary(replaced, 0, plan(8, 0, 3), 1_010_000);
	assert.equal(replaced.consecutiveNoProgress, 1);
	evaluateTurnBoundary(replaced, 0, plan(9, 1, 3), 1_020_000);
	assert.equal(replaced.consecutiveNoProgress, 0);
	evaluateTurnBoundary(replaced, 0, plan(10, 2, 3), 1_030_000);
	assert.equal(replaced.consecutiveNoProgress, 0);
	assert.equal(evaluateTurnBoundary(replaced, 0, plan(11, 3, 3), 1_040_000).nextStatus, "complete");
});

it("distinguishes the unadopted template from a missing Plan and ignores out-of-order evidence", () => {
	const plan = (revision: number, completed: number, total = 5) => ({
		adopted: true,
		revision,
		completed,
		total,
		percent: (completed / total) * 100,
		nextStep: completed < total ? "next" : null,
	});
	const unadopted = { ...plan(0, 4), adopted: false };
	const next = emptyStoredGoalState();
	applyPaneSetGoalMutation(next, { objective: "Add a checklist" }, unadopted, 1000);
	assert.equal(next.lastSeenPlanCompleted, 0, "template rows are not evidence");
	assert.equal(evaluateTurnBoundary(next, 0, plan(1, 1, 1), 2000).nextStatus, "complete");

	const ordered = emptyStoredGoalState();
	applyPaneSetGoalMutation(ordered, { objective: "Keep working" }, plan(7, 2), 1000);
	assert.equal(evaluateTurnBoundary(ordered, 0, plan(9, 3), 2000).nextStatus, "active");
	assert.equal(evaluateTurnBoundary(ordered, 0, plan(8, 5), 3000).nextStatus, "active");
	assert.equal(ordered.lastSeenPlanRevision, 9);
	assert.equal(ordered.lastSeenPlanCompleted, 3);
	assert.equal(ordered.consecutiveNoProgress, 0);
	assert.equal(evaluateTurnBoundary(ordered, 0, plan(10, 5), 4000).nextStatus, "complete");

	const unknown = emptyStoredGoalState();
	applyPaneSetGoalMutation(unknown, { objective: "Unread checklist" }, null, 1000);
	evaluateTurnBoundary(unknown, 0, plan(9, 5), 2000);
	evaluateTurnBoundary(unknown, 0, plan(8, 2), 3000);
	assert.equal(unknown.planEligible, false, "older unfinished evidence cannot seed eligibility");
	assert.equal(unknown.lastSeenPlanCompleted, 0);
});

it("pane pause only pauses active goals, checkpoint never resurrects terminal goals, resume preserves budgets (#201)", () => {
	const doc = emptyStoredGoalState();
	doc.objective = "Ship";
	for (const status of ["blocked", "budget_limited", "complete", "stopped", "idle", "paused"] as const) {
		doc.status = status;
		applyPauseMutation(doc, 5_000_000);
		assert.equal(doc.status, status);
	}
	for (const status of ["blocked", "budget_limited", "complete", "stopped"] as const) {
		doc.status = status;
		applyCheckpointMutation(doc, { note: "again", status: "active" }, null, 5_100_000, "operator");
		assert.equal(doc.status, status);
	}
	doc.status = "active";
	applyPauseMutation(doc, 5_200_000);
	assert.equal(doc.status, "paused");

	// A never-started paused goal gets its clock on resume.
	doc.startedAtMs = null;
	applyPaneResumeMutation(doc, null, 5_300_000);
	assert.equal(doc.status, "active");
	assert.equal(doc.startedAtMs, 5_300_000);
	applyPauseMutation(doc, 5_310_000);
	applyPaneResumeMutation(doc, null, 5_320_000);
	assert.equal(doc.startedAtMs, 5_300_000, "pausing does not give a new duration budget");
	doc.turnsUsed = 2;
	doc.tokensUsed = 123;

	// Resume does not silently grant more time. Only an explicit edit resets budgets.
	doc.status = "budget_limited";
	doc.budgets.maxDurationMinutes = 1;
	applyPaneResumeMutation(doc, null, 5_400_000);
	assert.equal(doc.status, "active");
	assert.equal(doc.startedAtMs, 5_300_000);
	assert.ok(budgetLimitReason(doc, 5_400_000));
	assert.equal(doc.turnsUsed, 2);
	assert.equal(doc.tokensUsed, 123);
});
