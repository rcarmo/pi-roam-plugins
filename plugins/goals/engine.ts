// Pure state transitions, budget limiters, `rcarmo.plan` progress correlation,
// and 3-strike no-progress circuit breaker for `rcarmo.goals`.

import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import type { CheckpointGoalInput, GoalCheckpoint, GoalStatus, SetGoalInput } from "./contract.ts";

export const DEFAULT_MAX_NO_PROGRESS_STRIKES = 3;
const MAX_CHECKPOINTS = 30;

export function formatGoalModelLabel(choice: ModelChoice, rows: readonly ProviderRows[] | undefined): string {
	if (rows) {
		for (const row of rows) {
			if (row.provider !== choice.provider) continue;
			const found = row.models.find((m) => m.model === choice.model);
			if (found) return `${found.name} (${row.name})`;
		}
	}
	return choice.model;
}

export interface LinkedPlanProgress {
	readonly adopted: boolean;
	readonly revision: number;
	readonly completed: number;
	readonly total: number;
	readonly percent: number;
	readonly nextStep: string | null;
}

/** Raw `rcarmo.plan` `readPlan` payload shape (`StructuredSessionPlanSchema`): there is no summary. */
interface RawLinkedPlan {
	readonly adopted?: unknown;
	readonly revision?: unknown;
	readonly plan?: unknown;
}

type PlanItem = { readonly step: string; readonly status: "pending" | "in_progress" | "completed" };

function isPlanItem(item: unknown): item is PlanItem {
	if (!item || typeof item !== "object") return false;
	const { step, status } = item as Partial<PlanItem>;
	return (
		typeof step === "string" &&
		!!step.trim() &&
		(status === "pending" || status === "in_progress" || status === "completed")
	);
}

/** Derive progress from the checklist, and leave malformed data unknown. */
export function deriveLinkedPlanProgress(raw: unknown): LinkedPlanProgress | null {
	if (!raw || typeof raw !== "object") return null;
	const { adopted, revision, plan } = raw as RawLinkedPlan;
	if (
		typeof adopted !== "boolean" ||
		typeof revision !== "number" ||
		!Number.isSafeInteger(revision) ||
		revision < 0 ||
		!Array.isArray(plan) ||
		!plan.every(isPlanItem)
	)
		return null;
	const completed = plan.filter((item) => item.status === "completed").length;
	const total = plan.length;
	const next = plan.find((item) => item.status === "in_progress") ?? plan.find((item) => item.status === "pending");
	return {
		adopted,
		revision,
		completed,
		total,
		percent: total > 0 ? Math.round((completed / total) * 100) : 0,
		nextStep: next?.step ?? null,
	};
}

/** The operator starts a new allocation; agent edits keep the same clock and run ownership. */
export interface GoalIdentity {
	readonly startedAtMs: number | null;
}

export function goalIdentityOf(doc: Pick<StoredGoalState, "startedAtMs">): GoalIdentity {
	return { startedAtMs: doc.startedAtMs };
}

export function sameGoalIdentity(
	identity: GoalIdentity | null | undefined,
	doc: Pick<StoredGoalState, "startedAtMs">,
): boolean {
	return identity != null && identity.startedAtMs !== null && identity.startedAtMs === doc.startedAtMs;
}

/** Live-cell publication guard: a delayed refresh must not undo a newer revision. */
export function shouldPublishGoalSnapshot(
	currentRevision: number,
	nextRevision: number,
	currentTokens = 0,
	nextTokens = 0,
): boolean {
	return nextRevision > currentRevision || (nextRevision === currentRevision && nextTokens > currentTokens);
}

export type StoredGoalState = {
	revision: number;
	/** Continuation admission is session-wide, while Durable deduplicates request IDs per conversation. */
	lastAdmittedRevision?: number;
	objective: string;
	rubric: string | null;
	status: GoalStatus;
	stopReason: string | null;
	modelOverride?: ModelChoice | null;
	budgets: {
		maxTokens: number | null;
		maxTurns: number | null;
		maxDurationMinutes: number | null;
	};
	tokensUsed: number;
	turnsUsed: number;
	consecutiveNoProgress: number;
	maxNoProgressStrikes: number;
	lastSeenPlanRevision: number;
	lastSeenPlanCompleted: number;
	/** Older documents lack evidence of an unfinished baseline and start unproven. */
	planEligible?: boolean;
	turnCheckpointProgress: boolean;
	startedAtMs: number | null;
	updatedAtMs: number | null;
	checkpoints: Array<{
		turn: number;
		status: GoalStatus;
		progressMade: boolean;
		note: string;
		planCompleted: number | null;
		planTotal: number | null;
		timestampMs: number;
	}>;
};

export function emptyStoredGoalState(): StoredGoalState {
	return {
		revision: 0,
		objective: "",
		rubric: null,
		status: "idle",
		stopReason: null,
		modelOverride: null,
		budgets: {
			maxTokens: null,
			maxTurns: 12,
			maxDurationMinutes: null,
		},
		tokensUsed: 0,
		turnsUsed: 0,
		consecutiveNoProgress: 0,
		maxNoProgressStrikes: DEFAULT_MAX_NO_PROGRESS_STRIKES,
		lastSeenPlanRevision: 0,
		lastSeenPlanCompleted: 0,
		turnCheckpointProgress: false,
		startedAtMs: null,
		updatedAtMs: null,
		checkpoints: [],
	};
}

export interface TurnBoundaryOutcome {
	readonly shouldContinue: boolean;
	readonly nextStatus: GoalStatus;
	readonly stopReason: string | null;
}

/**
 * The budget a goal has already reached, if any. Checked at the turn
 * boundary and again when a continuation is admitted (and when it starts),
 * because token charging between evaluation and admission — or plain elapsed
 * time while a follow-up sits queued — can cross a limit in between.
 */
export function budgetLimitReason(
	doc: Pick<StoredGoalState, "budgets" | "tokensUsed" | "turnsUsed" | "startedAtMs">,
	nowMs = Date.now(),
): string | null {
	if (doc.budgets.maxTokens !== null && doc.tokensUsed >= doc.budgets.maxTokens) {
		return `Token budget reached (${doc.tokensUsed} / ${doc.budgets.maxTokens} tokens).`;
	}
	if (doc.budgets.maxTurns !== null && doc.turnsUsed >= doc.budgets.maxTurns) {
		return `Turn budget reached (${doc.turnsUsed} / ${doc.budgets.maxTurns} turns).`;
	}
	if (doc.budgets.maxDurationMinutes !== null && doc.startedAtMs !== null) {
		const elapsedMinutes = (nowMs - doc.startedAtMs) / 60_000;
		if (elapsedMinutes >= doc.budgets.maxDurationMinutes) {
			return `Time budget reached (${elapsedMinutes.toFixed(1)} / ${doc.budgets.maxDurationMinutes} min).`;
		}
	}
	return null;
}

export interface TurnBoundaryOptions {
	/**
	 * How the run ended: `answered` (stop/length/terminate), `failed`
	 * (model error, no model, faulted, …), or `aborted` by the operator.
	 * A failed run counts as a turn and a no-progress strike unless the Plan
	 * completed new steps, so repeated errors trip the breaker instead of
	 * leaving the goal active forever. An aborted run counts as a turn but
	 * pauses the goal: never auto-continue work the operator just cancelled.
	 */
	readonly ending?: "answered" | "failed" | "aborted";
	/** The Plan read timed out: progress is unknown, so strikes neither reset nor increment. */
	readonly planUnknown?: boolean;
}

/** Charge a tracked run even when the goal was paused or stopped before the run ended. */
export function accountGoalTurn(doc: StoredGoalState, nowMs: number, turnTokens = 0): void {
	doc.tokensUsed += Math.max(0, Math.round(turnTokens));
	doc.turnsUsed += 1;
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
	doc.turnCheckpointProgress = false; // Legacy field; checkpoints no longer drive the breaker.
}

/**
 * Evaluates a finished run against:
 * 1. Explicit completion via `rcarmo.plan` when all adopted plan steps are `completed`
 * 2. Token, turn, and wall-clock time budgets (`budget_limited`)
 * 3. Net-new completed Plan steps, tripping the no-progress breaker after three turns without any.
 *
 * Response tokens are charged as each response lands; `turnTokens` here is
 * only for callers that still hold an uncharged remainder.
 */
export function evaluateTurnBoundary(
	doc: StoredGoalState,
	turnTokens: number,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
	options: TurnBoundaryOptions = {},
): TurnBoundaryOutcome {
	if (doc.status !== "active") {
		return { shouldContinue: false, nextStatus: doc.status, stopReason: doc.stopReason };
	}
	const ending = options.ending ?? "answered";

	accountGoalTurn(doc, nowMs, turnTokens);

	// Keep the high-water mark: rewording or rechecking a completed item is not forward progress.
	let planProgressed = false;
	const stalePlan = plan !== null && plan.revision < doc.lastSeenPlanRevision;
	if (isUnadoptedPlan(plan) && doc.lastSeenPlanRevision === 0) {
		// This is the unadopted template, not stored work. It proves an empty baseline.
		doc.planEligible = true;
	} else if (plan?.adopted && plan.revision > doc.lastSeenPlanRevision) {
		doc.lastSeenPlanRevision = plan.revision;
		const finished = isPlanFinished(plan);
		if (!doc.planEligible) {
			// A save can bump the revision without changing the checklist. A finished-only Plan proves nothing.
			if (!finished) {
				doc.planEligible = true;
				doc.lastSeenPlanCompleted = Math.max(doc.lastSeenPlanCompleted, plan.completed);
			}
		} else {
			planProgressed = plan.completed > doc.lastSeenPlanCompleted;
			doc.lastSeenPlanCompleted = Math.max(doc.lastSeenPlanCompleted, plan.completed);
			if (finished) {
				doc.planEligible = false;
				doc.status = "complete";
				doc.stopReason = "All session Plan checklist steps completed.";
				doc.consecutiveNoProgress = 0;
				return { shouldContinue: false, nextStatus: "complete", stopReason: doc.stopReason };
			}
		}
	}

	if (ending === "aborted") {
		// The operator cancelled this run; record the turn, honour budgets,
		// then pause instead of queueing another continuation behind them.
		const limit = budgetLimitReason(doc, nowMs);
		if (limit !== null) {
			doc.status = "budget_limited";
			doc.stopReason = limit;
			return { shouldContinue: false, nextStatus: "budget_limited", stopReason: doc.stopReason };
		}
		doc.status = "paused";
		doc.stopReason = "Turn aborted; resume the goal to continue.";
		return { shouldContinue: false, nextStatus: "paused", stopReason: doc.stopReason };
	}

	if (planProgressed) {
		doc.consecutiveNoProgress = 0;
	} else if (!options.planUnknown && !stalePlan) {
		doc.consecutiveNoProgress += 1;
	}

	const limit = budgetLimitReason(doc, nowMs);
	if (limit !== null) {
		doc.status = "budget_limited";
		doc.stopReason = limit;
		return { shouldContinue: false, nextStatus: "budget_limited", stopReason: doc.stopReason };
	}

	// 3-strike no-progress circuit breaker!
	const strikeLimit = Math.max(1, doc.maxNoProgressStrikes || DEFAULT_MAX_NO_PROGRESS_STRIKES);
	if (doc.consecutiveNoProgress >= strikeLimit) {
		doc.status = "blocked";
		doc.stopReason =
			ending === "failed"
				? `Circuit breaker tripped after ${doc.consecutiveNoProgress} consecutive turns without progress (last run failed).`
				: `Circuit breaker tripped after ${doc.consecutiveNoProgress} consecutive turns without progress.`;
		return { shouldContinue: false, nextStatus: "blocked", stopReason: doc.stopReason };
	}

	return { shouldContinue: true, nextStatus: "active", stopReason: null };
}

/** Statuses an agent must not reactivate; only the pane (`send` tick) can. */
const AGENT_TERMINAL_STATUSES: ReadonlySet<GoalStatus> = new Set(["blocked", "budget_limited", "complete", "stopped"]);

/**
 * Tighten-only budget merge for agent tools: an omitted or `null` request
 * keeps the existing bound, a finite request can only lower it (or bound a
 * previously unbounded budget). Raising/removing a budget is pane-only.
 */
export function tightenBudget(existing: number | null, requested: number | null | undefined): number | null {
	if (requested === undefined || requested === null) return existing;
	if (existing === null) return requested;
	return Math.min(existing, requested);
}

function applySetGoalFields(doc: StoredGoalState, input: SetGoalInput): void {
	doc.objective = input.objective.trim();
	doc.rubric = input.rubric?.trim() || null;
	if (input.modelOverride !== undefined) {
		doc.modelOverride = input.modelOverride;
	}
}

/**
 * Agent `goal__set`: may configure the objective and tighten budgets, but
 * never loosens/removes a budget, never resets usage counters, strikes, or
 * the start time, and never reactivates a blocked/budget-limited/complete/
 * stopped goal. Those need the pane.
 */
export function applyAgentSetGoalMutation(
	doc: StoredGoalState,
	input: SetGoalInput,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
): void {
	applySetGoalFields(doc, input);
	doc.budgets = {
		maxTokens: tightenBudget(doc.budgets.maxTokens, input.maxTokens),
		maxTurns: tightenBudget(doc.budgets.maxTurns, input.maxTurns),
		maxDurationMinutes: tightenBudget(doc.budgets.maxDurationMinutes, input.maxDurationMinutes),
	};
	if (!AGENT_TERMINAL_STATUSES.has(doc.status)) {
		if (input.activate === false) {
			doc.status = "paused";
		} else {
			doc.status = "active";
			doc.stopReason = null;
			startGoalClock(doc, plan, nowMs);
		}
	}
	doc.turnCheckpointProgress = false;
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
}

/**
 * Pane `setGoal` (operator, `send` tick): full authority — explicit values
 * set budgets, explicit `null` removes them, omitted fields preserve the
 * existing budgets (editing the objective must not silently unbound the
 * goal), and counters/strikes/start time reset for the new run.
 */
export function applyPaneSetGoalMutation(
	doc: StoredGoalState,
	input: SetGoalInput,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
): void {
	applySetGoalFields(doc, input);
	doc.budgets = {
		maxTokens: input.maxTokens !== undefined ? input.maxTokens : doc.budgets.maxTokens,
		maxTurns: input.maxTurns !== undefined ? input.maxTurns : doc.budgets.maxTurns,
		maxDurationMinutes:
			input.maxDurationMinutes !== undefined ? input.maxDurationMinutes : doc.budgets.maxDurationMinutes,
	};
	doc.status = input.activate !== false ? "active" : "paused";
	doc.stopReason = null;
	doc.tokensUsed = 0;
	doc.turnsUsed = 0;
	doc.consecutiveNoProgress = 0;
	doc.maxNoProgressStrikes = DEFAULT_MAX_NO_PROGRESS_STRIKES;
	startPlanBaseline(doc, plan);
	doc.turnCheckpointProgress = false;
	doc.startedAtMs = Math.max(nowMs, (doc.startedAtMs ?? 0) + 1);
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
}

function isPlanFinished(plan: LinkedPlanProgress): boolean {
	return plan.total > 0 && plan.completed >= plan.total;
}

function isUnadoptedPlan(plan: LinkedPlanProgress | null): boolean {
	return plan?.adopted === false && plan.revision === 0;
}

/**
 * Where a new goal starts counting Plan progress. Steps of an already finished Plan belong to earlier work, so they do
 * not raise the bar for the checklist that replaces it.
 */
function startPlanBaseline(doc: StoredGoalState, plan: LinkedPlanProgress | null): void {
	const unfinished = plan?.adopted === true && !isPlanFinished(plan);
	doc.planEligible = unfinished || isUnadoptedPlan(plan);
	doc.lastSeenPlanRevision = plan?.adopted ? plan.revision : 0;
	doc.lastSeenPlanCompleted = unfinished ? plan.completed : 0;
}

function startGoalClock(doc: StoredGoalState, plan: LinkedPlanProgress | null, nowMs: number): void {
	if (doc.startedAtMs !== null) return;
	doc.startedAtMs = nowMs;
	startPlanBaseline(doc, plan);
}

/** Agent `goal__resume`: only a paused goal resumes; terminal states are pane-only. */
export function applyAgentResumeMutation(
	doc: StoredGoalState,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
): void {
	if (doc.status !== "paused" || !doc.objective.trim()) return;
	doc.status = "active";
	doc.stopReason = null;
	startGoalClock(doc, plan, nowMs);
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
}

/** `pause`: only an active goal pauses; terminal states must not become agent-resumable. */
export function applyPauseMutation(doc: StoredGoalState, nowMs = Date.now()): void {
	if (doc.status !== "active") return;
	doc.status = "paused";
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
}

/** Pane `resume` can reactivate a stopped goal, but only editing starts a new allocation. */
export function applyPaneResumeMutation(
	doc: StoredGoalState,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
): void {
	if (!doc.objective.trim() || doc.status === "active") return;
	doc.status = "active";
	doc.stopReason = null;
	doc.consecutiveNoProgress = 0;
	startGoalClock(doc, plan, nowMs);
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
}

export function applyCheckpointMutation(
	doc: StoredGoalState,
	input: CheckpointGoalInput,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
	authority: "agent" | "operator" = "agent",
): void {
	const progressMade = input.progressMade === true;
	// A checkpoint is a note, not proof of progress or authority to clear a stop condition.
	const canChangeStatus =
		!AGENT_TERMINAL_STATUSES.has(doc.status) || (authority === "operator" && input.status !== "active");
	if (input.status !== undefined && canChangeStatus) {
		if (input.status !== "active" || doc.objective.trim()) {
			doc.status = input.status;
			doc.stopReason = input.status === "active" ? null : input.note.trim();
			if (input.status === "active") startGoalClock(doc, plan, nowMs);
		}
	}
	const entry: GoalCheckpoint = {
		turn: doc.turnsUsed,
		status: doc.status,
		progressMade,
		note: input.note.trim(),
		planCompleted: plan?.adopted ? plan.completed : null,
		planTotal: plan?.adopted ? plan.total : null,
		timestampMs: nowMs,
	};
	doc.checkpoints = [entry, ...doc.checkpoints].slice(0, MAX_CHECKPOINTS);
	doc.updatedAtMs = nowMs;
	doc.revision += 1;
}

export function buildGoalContinuationPrompt(
	doc: Pick<StoredGoalState, "objective" | "rubric" | "turnsUsed" | "budgets">,
	plan: LinkedPlanProgress | null,
): string {
	const lines: string[] = [
		`[Autonomous Goal Continuation — turn ${doc.turnsUsed + 1}${doc.budgets.maxTurns ? `/${doc.budgets.maxTurns}` : ""}]`,
		"",
		`Objective: ${doc.objective}`,
	];
	if (doc.rubric) {
		lines.push(`Acceptance rubric: ${doc.rubric}`);
	}
	const actionable = plan?.adopted && !isPlanFinished(plan) && plan.nextStep;
	if (actionable) {
		lines.push(
			`Session Plan progress: ${plan.completed}/${plan.total} (${plan.percent}%) — next step: "${actionable}"`,
		);
	}
	lines.push(
		"",
		`Continue concrete work toward the objective. ${actionable ? "Advance `rcarmo__plan` items as steps complete. " : ""}Call \`rcarmo__goals__goal__checkpoint\` to record verified progress or mark \`status: 'complete'\` when the acceptance rubric is satisfied, or \`status: 'blocked'\` if human input is required.`,
	);
	return lines.join("\n");
}
