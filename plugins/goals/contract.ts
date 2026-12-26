// Shared wire schemas, RBAC worker remote contract, and preferences for `rcarmo.goals`.

import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { goalsPlugin } from "./plugin.ts";

export {
	applyCheckpointMutation,
	buildGoalContinuationPrompt,
	DEFAULT_MAX_NO_PROGRESS_STRIKES,
	emptyStoredGoalState,
	evaluateTurnBoundary,
	formatGoalModelLabel,
	type LinkedPlanProgress,
	type StoredGoalState,
} from "./engine.ts";
export { messages } from "./messages.ts";

export const GoalStatusSchema = oneOf("idle", "active", "paused", "blocked", "budget_limited", "complete", "stopped");
export type GoalStatus = Static<typeof GoalStatusSchema>;

export const GoalBudgetsSchema = obj({
	maxTokens: union([int({ min: 100 }), nul()]),
	maxTurns: union([int({ min: 1, max: 500 }), nul()]),
	maxDurationMinutes: union([num({ min: 1, max: 1440 }), nul()]),
});
export type GoalBudgets = Static<typeof GoalBudgetsSchema>;

export const GoalCheckpointSchema = obj({
	turn: int({ min: 0 }),
	status: GoalStatusSchema,
	progressMade: bool(),
	note: str({ max: 2000 }),
	planCompleted: union([int({ min: 0 }), nul()]),
	planTotal: union([int({ min: 0 }), nul()]),
	timestampMs: int({ min: 0 }),
});
export type GoalCheckpoint = Static<typeof GoalCheckpointSchema>;

export const LinkedPlanSnapshotSchema = obj({
	adopted: bool(),
	revision: int({ min: 0 }),
	completed: int({ min: 0 }),
	total: int({ min: 0 }),
	percent: int({ min: 0, max: 100 }),
	nextStep: union([str(), nul()]),
});
export type LinkedPlanSnapshot = Static<typeof LinkedPlanSnapshotSchema>;

export const SessionGoalSnapshotSchema = obj({
	session: SessionId,
	revision: int({ min: 0 }),
	objective: str({ max: 8192 }),
	rubric: union([str({ max: 8192 }), nul()]),
	status: GoalStatusSchema,
	stopReason: union([str(), nul()]),
	modelOverride: union([ModelChoice, nul()]),
	budgets: GoalBudgetsSchema,
	tokensUsed: int({ min: 0 }),
	turnsUsed: int({ min: 0 }),
	consecutiveNoProgress: int({ min: 0 }),
	maxNoProgressStrikes: int({ min: 1 }),
	startedAtMs: union([int({ min: 0 }), nul()]),
	updatedAtMs: union([int({ min: 0 }), nul()]),
	linkedPlan: union([LinkedPlanSnapshotSchema, nul()]),
	checkpoints: arr(GoalCheckpointSchema),
});
export type SessionGoalSnapshot = Static<typeof SessionGoalSnapshotSchema>;

const setGoalFields = {
	objective: str({ min: 1, max: 8192 }),
	rubric: opt(union([str({ max: 8192 }), nul()])),
	modelOverride: opt(union([ModelChoice, nul()])),
	maxTokens: opt(union([int({ min: 100 }), nul()])),
	maxTurns: opt(union([int({ min: 1, max: 500 }), nul()])),
	maxDurationMinutes: opt(union([num({ min: 1, max: 1440 }), nul()])),
	activate: opt(bool()),
};
export const SetGoalInputSchema = obj(setGoalFields);
const SetGoalFromPaneSchema = obj({ ...setGoalFields, expectedRevision: opt(int({ min: 0 })) });
export type SetGoalInput = Static<typeof SetGoalInputSchema>;

export const GoalsSettingsSchema = obj({
	piWorkspace: opt(WorkspaceId),
	defaultModel: union([ModelChoice, nul()]),
});
export type GoalsSettings = Static<typeof GoalsSettingsSchema>;

export const GoalsConfigureInputSchema = obj({
	defaultModel: opt(union([ModelChoice, nul()])),
});
export type GoalsConfigureInput = Static<typeof GoalsConfigureInputSchema>;

export const CheckpointGoalInputSchema = obj({
	note: str({ min: 1, max: 2000 }),
	progressMade: opt(bool()),
	status: opt(oneOf("active", "blocked", "complete")),
});
export type CheckpointGoalInput = Static<typeof CheckpointGoalInputSchema>;

/** Personal preference toggling whether Goals appears in session `+` menus and `Cmd+K`. */
export const GoalsPanePreference = goalsPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/**
 * Worker-hosted `SessionGoal` contract (`rcarmo.goals.session-goal`), gated by session RBAC ticks:
 * `read` grants live observation; `send` grants Start / Edit / Pause / Resume / Stop / Reset controls.
 */
export const SessionGoal = goalsPlugin.remote("session-goal", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		goal: whileFollowed(SessionGoalSnapshotSchema),
	},
	methods: {
		readGoal: method(obj({}), SessionGoalSnapshotSchema),
		setGoal: method(SetGoalFromPaneSchema, SessionGoalSnapshotSchema),
		checkpoint: method(CheckpointGoalInputSchema, SessionGoalSnapshotSchema),
		pause: method(obj({}), SessionGoalSnapshotSchema),
		resume: method(obj({}), SessionGoalSnapshotSchema),
		stop: method(obj({ reason: opt(str({ max: 500 })) }), SessionGoalSnapshotSchema),
		reset: method(obj({}), SessionGoalSnapshotSchema),
	},
	ticks: {
		read: { gives: ["goal", "readGoal"] },
		send: { gives: ["setGoal", "checkpoint", "pause", "resume", "stop", "reset"] },
	},
});

// A live request, not saved layout state. Reopening later cannot replay a close.
export const GoalsPaneCloseEvent = obj({});

export const GoalsPaneClose = goalsPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: GoalsPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

/** Server-hosted `GoalsService` storing global `defaultModel` and validating `ModelChoice` offers. */
export const GoalsService = goalsPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		revision: int({ min: 1 }),
	},
	methods: {
		settings: method(obj({}), GoalsSettingsSchema),
		configure: method(GoalsConfigureInputSchema, GoalsSettingsSchema),
		validateSessionModel: method(obj({ session: SessionId, model: ModelChoice }), obj({ ok: bool() })),
	},
});
