// Pure state transitions, budget limiters, `rcarmo.plan` progress correlation,
// and 3-strike no-progress circuit breaker for `rcarmo.goals`.

import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import type { CheckpointGoalInput, GoalCheckpoint, GoalStatus } from "./contract.ts";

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

export type StoredGoalState = {
	revision: number;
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
 * Evaluates a finished assistant turn (`stopReason === "stop"`) against:
 * 1. Explicit completion via `rcarmo.plan` when all adopted plan steps are `completed`
 * 2. Token, turn, and wall-clock time budgets (`budget_limited`)
 * 3. Progress detection across `rcarmo.plan` revisions/completions + `goal__checkpoint`, tripping the
 *    3-strike no-progress circuit breaker (`blocked`) after 3 consecutive unadvancing turns!
 */
export function evaluateTurnBoundary(
	doc: StoredGoalState,
	turnTokens: number,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
): TurnBoundaryOutcome {
	if (doc.status !== "active") {
		return { shouldContinue: false, nextStatus: doc.status, stopReason: doc.stopReason };
	}

	doc.tokensUsed += Math.max(0, Math.round(turnTokens));
	doc.turnsUsed += 1;
	doc.updatedAtMs = nowMs;
	doc.revision += 1;

	// Check if `rcarmo.plan` made forward progress since the previous turn boundary.
	let planProgressed = false;
	if (plan?.adopted) {
		if (plan.completed > doc.lastSeenPlanCompleted || plan.revision > doc.lastSeenPlanRevision) {
			planProgressed = true;
		}
		doc.lastSeenPlanRevision = plan.revision;
		doc.lastSeenPlanCompleted = plan.completed;

		// If all adopted plan checklist steps are complete, complete the goal cleanly!
		if (plan.total > 0 && plan.completed >= plan.total) {
			doc.status = "complete";
			doc.stopReason = "All session Plan checklist steps completed.";
			doc.consecutiveNoProgress = 0;
			doc.turnCheckpointProgress = false;
			return { shouldContinue: false, nextStatus: "complete", stopReason: doc.stopReason };
		}
	}

	const madeProgress = doc.turnCheckpointProgress || planProgressed;
	doc.turnCheckpointProgress = false;

	if (madeProgress) {
		doc.consecutiveNoProgress = 0;
	} else {
		doc.consecutiveNoProgress += 1;
	}

	// Check 1: Token budget
	if (doc.budgets.maxTokens !== null && doc.tokensUsed >= doc.budgets.maxTokens) {
		doc.status = "budget_limited";
		doc.stopReason = `Token budget reached (${doc.tokensUsed} / ${doc.budgets.maxTokens} tokens).`;
		return { shouldContinue: false, nextStatus: "budget_limited", stopReason: doc.stopReason };
	}

	// Check 2: Turn budget
	if (doc.budgets.maxTurns !== null && doc.turnsUsed >= doc.budgets.maxTurns) {
		doc.status = "budget_limited";
		doc.stopReason = `Turn budget reached (${doc.turnsUsed} / ${doc.budgets.maxTurns} turns).`;
		return { shouldContinue: false, nextStatus: "budget_limited", stopReason: doc.stopReason };
	}

	// Check 3: Wall-clock duration budget
	if (doc.budgets.maxDurationMinutes !== null && doc.startedAtMs !== null) {
		const elapsedMinutes = (nowMs - doc.startedAtMs) / 60_000;
		if (elapsedMinutes >= doc.budgets.maxDurationMinutes) {
			doc.status = "budget_limited";
			doc.stopReason = `Time budget reached (${elapsedMinutes.toFixed(1)} / ${doc.budgets.maxDurationMinutes} min).`;
			return { shouldContinue: false, nextStatus: "budget_limited", stopReason: doc.stopReason };
		}
	}

	// Check 4: 3-strike no-progress circuit breaker!
	const strikeLimit = Math.max(1, doc.maxNoProgressStrikes || DEFAULT_MAX_NO_PROGRESS_STRIKES);
	if (doc.consecutiveNoProgress >= strikeLimit) {
		doc.status = "blocked";
		doc.stopReason = `Circuit breaker tripped after ${doc.consecutiveNoProgress} consecutive turns without progress.`;
		return { shouldContinue: false, nextStatus: "blocked", stopReason: doc.stopReason };
	}

	return { shouldContinue: true, nextStatus: "active", stopReason: null };
}

export function applyCheckpointMutation(
	doc: StoredGoalState,
	input: CheckpointGoalInput,
	plan: LinkedPlanProgress | null,
	nowMs = Date.now(),
): void {
	const progressMade = input.progressMade !== false;
	if (progressMade) {
		doc.turnCheckpointProgress = true;
		doc.consecutiveNoProgress = 0;
	}
	if (input.status !== undefined) {
		doc.status = input.status;
		doc.stopReason =
			input.status === "complete" ? input.note.trim() : input.status === "blocked" ? input.note.trim() : null;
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

export function buildGoalContinuationPrompt(doc: StoredGoalState, plan: LinkedPlanProgress | null): string {
	const lines: string[] = [
		`[Autonomous Goal Continuation — turn ${doc.turnsUsed + 1}${doc.budgets.maxTurns ? `/${doc.budgets.maxTurns}` : ""}]`,
		"",
		`Objective: ${doc.objective}`,
	];
	if (doc.rubric) {
		lines.push(`Acceptance rubric: ${doc.rubric}`);
	}
	if (plan?.adopted) {
		lines.push(
			`Session Plan progress: ${plan.completed}/${plan.total} (${plan.percent}%)${
				plan.nextStep ? ` — next step: "${plan.nextStep}"` : ""
			}`,
		);
	}
	lines.push(
		"",
		"Continue concrete work toward the objective. Advance `rcarmo__plan` items as steps complete, call `rcarmo__goals__goal__checkpoint` to record verified progress or mark `status: 'complete'` when the acceptance rubric is satisfied, or `status: 'blocked'` if human input is required.",
	);
	return lines.join("\n");
}
