// Worker facet for `rcarmo.goals`: persists `SessionGoalDoc`, composes loosely with `rcarmo.plan`,
// enforces token/turn/time budgets and the 3-strike no-progress circuit breaker on turn boundaries,
// serves `SessionGoal` with RBAC ticks, and exposes `rcarmo__goals` Code Mode tools.

import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	defineFacet,
	type Host,
	invalid,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	type SessionId,
	str,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, inputDraft, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	ConversationBusy,
	type ConversationId,
	chord,
	configure,
	defineDoc,
	defineExtension,
	GenerationTask,
	hook,
	LiveDoc,
	type LiveState,
	type RunEnd,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	Shows,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { SessionPlan } from "../../shared/plan-contract.ts";
import {
	accountGoalTurn,
	applyAgentResumeMutation,
	applyAgentSetGoalMutation,
	applyCheckpointMutation,
	applyPaneResumeMutation,
	applyPaneSetGoalMutation,
	applyPauseMutation,
	budgetLimitReason,
	buildGoalContinuationPrompt,
	CheckpointGoalInputSchema,
	deriveLinkedPlanProgress,
	emptyStoredGoalState,
	evaluateTurnBoundary,
	type GoalIdentity,
	GoalsService,
	GoalsSettingsSchema,
	goalIdentityOf,
	type LinkedPlanProgress,
	SessionGoal,
	type SessionGoalSnapshot,
	SessionGoalSnapshotSchema,
	SetGoalInputSchema,
	type StoredGoalState,
	sameGoalIdentity,
	shouldPublishGoalSnapshot,
} from "./contract.ts";
import { goalsPlugin } from "./plugin.ts";

export const SessionGoalDoc = defineDoc<StoredGoalState>({
	kind: "rcarmo.goals.session",
	version: 1,
	scope: "session",
	checkpointWhen: () => true,
	initial: emptyStoredGoalState,
});

/**
 * A Plan read is progress, absent (`null`: Plan not adopted/available), or
 * `"unknown"` (the read timed out). Unknown must not read as zero completed
 * steps: it neither resets nor increments the no-progress breaker.
 */
type LinkedPlanRead = LinkedPlanProgress | "unknown" | null;

function linkedPlanOf(read: LinkedPlanRead): LinkedPlanProgress | null {
	return read === "unknown" ? null : read;
}

async function readLinkedPlan(
	workerHost: Host<PiRoamPrincipal>,
	session: SessionId,
	ctx: Context,
): Promise<LinkedPlanRead> {
	const deadline = AbortSignal.timeout(80);
	const signal = ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, deadline]) : deadline;
	let reading = false;
	try {
		const fastCtx = withAbortSignal(signal, BACKGROUND_CONTEXT);
		const raw = await workerHost.root(async (root) => {
			const planSvc = await root.get(SessionPlan, { session });
			if (!planSvc.readPlan) return null;
			reading = true;
			return planSvc.readPlan({}, root);
		}, fastCtx);
		return raw === null ? null : (deriveLinkedPlanProgress(raw) ?? "unknown");
	} catch {
		// Plan is optional. When it cannot bind, there is no linked checklist;
		// a failed read from an available Plan must not look like zero progress.
		return reading || ctx.abortSignal?.aborted ? "unknown" : null;
	}
}

function toSnapshot(session: SessionId, doc: StoredGoalState, linkedPlan: LinkedPlanRead): SessionGoalSnapshot {
	return {
		session,
		revision: doc.revision,
		objective: doc.objective,
		rubric: doc.rubric,
		status: doc.status,
		stopReason: doc.stopReason,
		// Durable document values cannot be read after the transaction closes.
		modelOverride: doc.modelOverride ? { ...doc.modelOverride } : null,
		budgets: {
			maxTokens: doc.budgets.maxTokens,
			maxTurns: doc.budgets.maxTurns,
			maxDurationMinutes: doc.budgets.maxDurationMinutes,
		},
		tokensUsed: doc.tokensUsed,
		turnsUsed: doc.turnsUsed,
		consecutiveNoProgress: doc.consecutiveNoProgress,
		maxNoProgressStrikes: doc.maxNoProgressStrikes,
		startedAtMs: doc.startedAtMs,
		updatedAtMs: doc.updatedAtMs,
		linkedPlan: linkedPlanOf(linkedPlan),
		checkpoints: doc.checkpoints.map((cp) => ({ ...cp })),
	};
}

async function validateGoalModel(
	host: Host<PiRoamPrincipal>,
	session: SessionId,
	model: ModelChoice,
	context: Context,
): Promise<void> {
	await host.root(
		async (root) => (await root.get(GoalsService, {})).validateSessionModel({ session, model }, root),
		context,
	);
}

type ContinuationModel =
	| { readonly kind: "change"; readonly choice: ModelChoice }
	| { readonly kind: "current" | "unavailable" };

export async function selectContinuationModel(options: {
	readonly override: ModelChoice | null;
	readonly readDefault: () => Promise<ModelChoice | null>;
	readonly current: () => Promise<ModelChoice | null>;
	readonly sessionModels: () => readonly (ModelChoice | null | undefined)[];
	readonly isOffered: (model: ModelChoice) => Promise<boolean>;
}): Promise<ContinuationModel> {
	const { override, readDefault, current, sessionModels, isOffered } = options;
	if (override && (await isOffered(override))) return { kind: "change", choice: override };
	const preferred = await readDefault();
	if (preferred && (await isOffered(preferred))) return { kind: "change", choice: preferred };
	const existing = await current();
	if (existing && (await isOffered(existing))) return { kind: "current" };
	// The conversation may still be using an earlier goal model whose grant has been revoked.
	for (const choice of sessionModels()) {
		if (choice && (await isOffered(choice))) return { kind: "change", choice };
	}
	return { kind: "unavailable" };
}

type Conversation = NonNullable<Awaited<ReturnType<OpenHarness["durable"]["conversation"]>>>;

type RunEnding = "answered" | "failed" | "aborted" | "fresh";

export function goalRunEnding(end: RunEnd): RunEnding {
	if (end.kind === "answered") {
		if (end.cut === "aborted") return "aborted";
		return end.cut === undefined ? "answered" : "failed";
	}
	if (end.reason === "aborted") return "aborted";
	if (end.reason === "nothing_to_answer" || end.reason === "reset") return "fresh";
	return end.reason === "turn_limit" ? "answered" : "failed";
}

function isIdle(live: Pick<LiveState, "run" | "compactions"> | undefined): boolean {
	return live?.run === undefined && (live?.compactions?.length ?? 0) === 0;
}

class GoalDestinationChanged extends Error {}
class GoalDestinationUnavailable extends Error {}

type ContinuationAdmission = {
	readonly convId: ConversationId;
	readonly prompt: string;
	readonly requestId: string;
	readonly session: SessionId;
	readonly linkedPlan: LinkedPlanProgress | null;
	readonly revision: number;
	readonly currentMain: () => ConversationId | null;
	readonly selectModel: (
		conversation: Conversation,
		rejected: readonly ModelChoice[],
		convId: ConversationId,
	) => Promise<ContinuationModel>;
	readonly prepareModel: (conversation: Conversation, choice: ModelChoice, convId: ConversationId) => Promise<boolean>;
};

/** Only an identified, unadmitted (or rolled-back) switch can hand work off once. */
export async function admitGoalContinuation(
	open: OpenHarness,
	args: ContinuationAdmission,
): Promise<SessionGoalSnapshot | null> {
	let destination = args.convId;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			return await admitAtDestination(open, args, destination);
		} catch (error) {
			if (error instanceof ConversationBusy || error instanceof GoalDestinationUnavailable) return null;
			if (!(error instanceof GoalDestinationChanged)) throw error;
			const next = args.currentMain();
			if (open.closing || next === null || next === destination) return null;
			destination = next;
		}
	}
	return null;
}

async function admitAtDestination(
	open: OpenHarness,
	args: ContinuationAdmission,
	convId: ConversationId,
): Promise<SessionGoalSnapshot | null> {
	const { prompt, requestId, session, linkedPlan, revision, currentMain, selectModel, prepareModel } = args;
	const currentDestination = () => {
		if (open.closing) return false;
		const main = currentMain();
		if (main === null) return false; // Unknown or ended: do not guess or retry.
		if (main !== convId) throw new GoalDestinationChanged();
		return true;
	};
	const isOwed = (doc: StoredGoalState | undefined): doc is StoredGoalState =>
		doc?.status === "active" && doc.revision === revision && doc.lastAdmittedRevision !== revision;
	const conv = await open.durable.conversation(convId, BACKGROUND_CONTEXT);
	if (!conv) {
		currentDestination(); // A vanished old main can still hand off to the selected destination.
		return null;
	}
	const [current, live] = await Promise.all([
		open.durable.snapshot(SessionGoalDoc, BACKGROUND_CONTEXT),
		open.durable.snapshot(LiveDoc, convId, BACKGROUND_CONTEXT),
	]);
	if (!isOwed(current) || !isIdle(live) || !currentDestination()) return null;

	// Budget recheck before model selection: tokens charged since the
	// boundary evaluation, or time elapsed while queued, may already have
	// crossed a limit. Transition instead of admitting another turn.
	const transitionIfBudgetLimited = async (): Promise<SessionGoalSnapshot | null> =>
		open.durable.commit(async (tx) => {
			const doc = await tx.doc(SessionGoalDoc);
			if (!isOwed(doc) || !isIdle(await tx.doc(LiveDoc, convId)) || !currentDestination()) return null;
			const limit = budgetLimitReason(doc);
			if (limit === null) return null;
			doc.status = "budget_limited";
			doc.stopReason = limit;
			doc.revision += 1;
			doc.updatedAtMs = Date.now();
			return toSnapshot(session, doc, linkedPlan);
		}, BACKGROUND_CONTEXT);
	const limited = await transitionIfBudgetLimited();
	if (limited) return limited;

	let model: ContinuationModel = { kind: "unavailable" };
	const rejected: ModelChoice[] = [];
	// At most one attempt for each possible configured choice: goal, global, conversation, session.
	for (let attempt = 0; attempt < 4; attempt++) {
		const selected = await selectModel(conv, rejected, convId);
		if (selected.kind !== "change") {
			model = selected;
			break;
		}
		// Check before changing Pi Roam's conversation settings and again before admitting any input.
		const [before, currentRun] = await Promise.all([
			open.durable.snapshot(SessionGoalDoc, BACKGROUND_CONTEXT),
			open.durable.snapshot(LiveDoc, convId, BACKGROUND_CONTEXT),
		]);
		if (!isOwed(before) || !isIdle(currentRun) || !currentDestination()) return null;
		if (budgetLimitReason(before) !== null) return transitionIfBudgetLimited();
		if (await prepareModel(conv, selected.choice, convId)) {
			model = selected;
			break;
		}
		// A grant can change (or the model can fail to load) while Pi Roam applies the choice.
		rejected.push(selected.choice);
	}
	const draft = inputDraft({ kind: "plugin", plugin: goalsPlugin.name, name: "Goals" }, prompt, []);
	return open.durable.commit(async (tx) => {
		const doc = await tx.doc(SessionGoalDoc);
		if (!isOwed(doc) || !isIdle(await tx.doc(LiveDoc, convId)) || !currentDestination()) return null;
		// Final budget recheck in the admission commit itself: a limit
		// crossed during model selection must not queue another turn.
		const limit = budgetLimitReason(doc);
		if (limit !== null) {
			doc.status = "budget_limited";
			doc.stopReason = limit;
			doc.revision += 1;
			doc.updatedAtMs = Date.now();
			return toSnapshot(session, doc, linkedPlan);
		}
		if (model.kind === "unavailable") {
			doc.status = "blocked";
			doc.stopReason = "Goals could not verify an available continuation model.";
			doc.revision += 1;
			doc.updatedAtMs = Date.now();
			return toSnapshot(session, doc, linkedPlan);
		}
		if (model.kind === "change") {
			// Keep the verified model and admission in the same Durable commit.
			await configure(tx, convId, {
				model: { provider: model.choice.provider, modelId: model.choice.model },
				thinkingLevel: model.choice.thinking,
			});
		}
		if (!currentDestination()) throw new GoalDestinationUnavailable();
		await conv.admit(tx, { ...draft, whenBusy: "reject", requestId });
		// Roll back the input if the main changed during the transactional admission.
		if (!currentDestination()) throw new GoalDestinationUnavailable();
		// Write the session-wide fence in the same transaction as the input. It does not bump the goal revision.
		doc.lastAdmittedRevision = revision;
		return null;
	}, BACKGROUND_CONTEXT);
}

function sameModel(choice: ModelChoice | null | undefined, expected: ModelChoice): boolean {
	return (
		choice?.provider === expected.provider && choice.model === expected.model && choice.thinking === expected.thinking
	);
}

async function runningModel(conversation: Conversation, context: Context): Promise<ModelChoice | null> {
	const agent = await conversation.agent(context);
	return agent.model
		? {
				provider: agent.model.provider as ModelChoice["provider"],
				model: agent.model.modelId as ModelChoice["model"],
				thinking: agent.thinkingLevel,
			}
		: null;
}

class GoalCoordinator {
	readonly #listeners = new Set<(snap: SessionGoalSnapshot) => void>();

	subscribe(fn: (snap: SessionGoalSnapshot) => void): () => void {
		this.#listeners.add(fn);
		return () => this.#listeners.delete(fn);
	}

	notify(snap: SessionGoalSnapshot): void {
		for (const fn of this.#listeners) fn(snap);
	}
}

import { GoalsPaneCloseRequests, serveGoalsPaneClose } from "./pane-close.worker.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveGoalsPaneClose(host);
	const coordinator = new GoalCoordinator();

	// Registered by the harness contribution, which owns model selection.
	// Pane mutations reach it through here so activating or resuming a goal
	// in an idle conversation starts work immediately instead of waiting
	// for an unrelated user turn to end.
	let admitIfIdle: ((snap: SessionGoalSnapshot) => Promise<void>) | null = null;

	const mutateAndNotify = async (
		open: OpenHarness,
		workerHost: Host<PiRoamPrincipal>,
		session: SessionId,
		fn: (doc: StoredGoalState, plan: LinkedPlanProgress | null) => void,
		ctx: Context,
	): Promise<SessionGoalSnapshot> => {
		const linkedPlan = await readLinkedPlan(workerHost, session, ctx);
		const snap = await open.durable.commit(async (tx) => {
			const doc = await tx.doc(SessionGoalDoc);
			fn(doc, linkedPlanOf(linkedPlan));
			return toSnapshot(session, doc, linkedPlan);
		}, ctx);
		coordinator.notify(snap);
		if (snap.status === "active" && admitIfIdle) {
			// Fire-and-forget: admission rechecks status, revision, budgets,
			// and idleness itself, and a busy conversation simply declines.
			void admitIfIdle(snap).catch(() => {});
		}
		return snap;
	};

	// 1. Contribute `rcarmo__goals` Code Mode tools and bounded turn-continuation hook.
	contribute(host, goalsPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const sessionSettings = self.registry(SessionSettings);
		const session = runtime.value.session;
		const currentMain = () => {
			const settings = sessionSettings.value;
			return settings?.known && !settings.ended && settings.main != null ? conversationId(settings.main) : null;
		};
		const waitForMain = async () => {
			await until(
				sessionSettings,
				(settings) => settings?.ended === true || (settings?.known === true && settings.main != null),
				withAbortSignal(AbortSignal.timeout(1_000), BACKGROUND_CONTEXT),
			).catch(() => undefined);
			return currentMain();
		};

		const requireOpen = async (ctx: Context): Promise<OpenHarness> =>
			(await until(harness, (v) => v !== undefined && !v.closing, ctx))!;

		const readCurrent = async (ctx: Context): Promise<SessionGoalSnapshot> => {
			const open = await requireOpen(ctx);
			const [doc, linkedPlan] = await Promise.all([
				open.durable.snapshot(SessionGoalDoc, ctx),
				readLinkedPlan(runtime.value.host, session, ctx),
			]);
			return toSnapshot(session, doc ?? emptyStoredGoalState(), linkedPlan);
		};

		// Goal identity captured when a run starts (first `beforeRequest`),
		// so its responses and boundary are charged to that goal even if the
		// goal is replaced mid-run. Agent tools that activate a goal mid-run
		// adopt the run explicitly; pane activation mid-run does not, and is
		// admitted fresh at the boundary instead of charging the old run.
		const runGoalIdentity = new Map<string, GoalIdentity | null>();
		const adoptRunGoal = (convId: ConversationId, snap: SessionGoalSnapshot) => {
			if (snap.status === "active") runGoalIdentity.set(String(convId), goalIdentityOf(snap));
		};

		const readTool = defineTool({
			name: "rcarmo__goals__goal__read",
			description:
				"Read the session's active Goal, budgets, 3-strike counter, checkpoints, and linked Plan progress.",
			parameters: obj({}),
			structuredOutputSchema: SessionGoalSnapshotSchema,
			replay: "safe",
			execute: async (_args, _api, context) => answered(await readCurrent(context)),
		});

		const setTool = defineTool({
			name: "rcarmo__goals__goal__set",
			description:
				"Configure a Goal or activate an idle or paused one. Agent tools can only tighten budgets. Omitted and null values keep their bounds. Counters and start time stay unchanged; use the Goals pane to raise or remove a limit, reset counters, or reactivate a terminal goal.",
			parameters: SetGoalInputSchema,
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (input, api, context) => {
				const open = await requireOpen(context);
				if (input.modelOverride) {
					await validateGoalModel(runtime.value.host, session, input.modelOverride, context);
				}
				const nowMs = Date.now();
				let activated = false;
				const snap = await mutateAndNotify(
					open,
					runtime.value.host,
					session,
					(doc, plan) => {
						const before = doc.status;
						applyAgentSetGoalMutation(doc, input, plan, nowMs);
						activated = before !== "active" && doc.status === "active";
					},
					context,
				);
				if (activated) adoptRunGoal(api.conversationId, snap);
				return answered(snap);
			},
		});

		const checkpointTool = defineTool({
			name: "rcarmo__goals__goal__checkpoint",
			description:
				"Record a Goal checkpoint (`note`, `progressMade`, and optional `status: 'active' | 'blocked' | 'complete'`), Progress is recorded for display. Only new completed Plan steps clear strikes, and a checkpoint cannot reactivate a terminal goal.",
			parameters: CheckpointGoalInputSchema,
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (input, api, context) => {
				const open = await requireOpen(context);
				let activated = false;
				const snap = await mutateAndNotify(
					open,
					runtime.value.host,
					session,
					(doc, plan) => {
						const before = doc.status;
						applyCheckpointMutation(doc, input, plan, Date.now());
						activated = before !== "active" && doc.status === "active";
					},
					context,
				);
				if (activated) adoptRunGoal(api.conversationId, snap);
				return answered(snap);
			},
		});

		const pauseTool = defineTool({
			name: "rcarmo__goals__goal__pause",
			description: "Pause autonomous Goal continuation.",
			parameters: obj({}),
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (_args, _api, context) => {
				const open = await requireOpen(context);
				return answered(
					await mutateAndNotify(open, runtime.value.host, session, (doc) => applyPauseMutation(doc), context),
				);
			},
		});

		const resumeTool = defineTool({
			name: "rcarmo__goals__goal__resume",
			description:
				"Resume a paused Goal without clearing strikes or resetting counters. Terminal goals require the Goals pane.",
			parameters: obj({}),
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (_args, api, context) => {
				const open = await requireOpen(context);
				let activated = false;
				const snap = await mutateAndNotify(
					open,
					runtime.value.host,
					session,
					(doc, plan) => {
						const before = doc.status;
						applyAgentResumeMutation(doc, plan, Date.now());
						activated = before !== "active" && doc.status === "active";
					},
					context,
				);
				if (activated) adoptRunGoal(api.conversationId, snap);
				return answered(snap);
			},
		});

		const stopTool = defineTool({
			name: "rcarmo__goals__goal__stop",
			description: "Stop the active Goal immediately.",
			parameters: obj({ reason: opt(str({ max: 500 })) }),
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async ({ reason }, _api, context) => {
				const open = await requireOpen(context);
				return answered(
					await mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							doc.status = "stopped";
							doc.stopReason = reason?.trim() || "Stopped.";
							doc.updatedAtMs = Date.now();
							doc.revision += 1;
						},
						context,
					),
				);
			},
		});

		const openPaneTool = defineTool({
			name: "rcarmo__goals__pane__open",
			description: "Open the Goals side-pane beside the conversation for everyone viewing this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: goalsPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: "rcarmo__goals__pane__close",
			description: "Close any open Goals side-pane tabs in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(GoalsPaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const readSettingsTool = defineTool({
			name: "rcarmo__goals__settings__read",
			description: "Read global Goals defaults (`defaultModel`).",
			parameters: obj({}),
			structuredOutputSchema: GoalsSettingsSchema,
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(
					await runtime.value.host.root(
						async (root) => (await root.get(GoalsService, {})).settings({}, root),
						context,
					),
				),
		});

		const dispatchContinuation = async (snap: SessionGoalSnapshot, convId: ConversationId): Promise<void> => {
			const open = harness.value;
			if (!open || open.closing || snap.status !== "active") return;
			const linkedPlan = snap.linkedPlan;
			const result = await admitGoalContinuation(open, {
				convId,
				prompt: buildGoalContinuationPrompt(snap, linkedPlan),
				requestId: `rcarmo.goals:rev${snap.revision}:turn${snap.turnsUsed}`,
				session,
				linkedPlan,
				revision: snap.revision,
				currentMain: () => (harness.value === open ? currentMain() : null),
				selectModel: async (conversation, rejected, convId) => {
					const withDeadline = () => withAbortSignal(AbortSignal.timeout(1_000), BACKGROUND_CONTEXT);
					return selectContinuationModel({
						override: snap.modelOverride,
						readDefault: async () => {
							try {
								const settings = await runtime.value.host.root(
									async (root) => (await root.get(GoalsService, {})).settings({}, root),
									withDeadline(),
								);
								return settings.defaultModel;
							} catch {
								return null;
							}
						},
						current: () => runningModel(conversation, BACKGROUND_CONTEXT),
						sessionModels: () => {
							const settings = sessionSettings.value;
							return settings?.known && !settings.ended
								? [settings.conversations.get(String(convId) as ConversationKey)?.model, settings.model]
								: [];
						},
						isOffered: async (model) => {
							if (rejected.some((choice) => choice.provider === model.provider && choice.model === model.model))
								return false;
							try {
								await validateGoalModel(runtime.value.host, session, model, withDeadline());
								return true;
							} catch {
								return false;
							}
						},
					});
				},
				prepareModel: async (conversation, choice, convId) => {
					const context = withAbortSignal(AbortSignal.timeout(8_000), BACKGROUND_CONTEXT);
					try {
						if (!sameModel(await runningModel(conversation, context), choice)) {
							const agent = open.objects?.agent;
							if (!agent?.setModel || currentMain() !== convId || open.closing) return false;
							// The providers facet loads chat models from SessionSettings, not Durable's agent document.
							const key = String(convId) as ConversationKey;
							await agent.setModel({ conversation: key, model: choice }, context);
							await until(
								sessionSettings,
								(settings) =>
									settings?.known === true && sameModel(settings.conversations.get(key)?.model, choice),
								context,
							);
							await open.ready(context);
							const ready = await runningModel(conversation, context);
							if (ready?.provider !== choice.provider || ready.model !== choice.model) return false;
						}
						await validateGoalModel(runtime.value.host, session, choice, context);
						return true;
					} catch {
						return false;
					}
				},
			});
			if (result) coordinator.notify(result);
		};

		// Activate/resume admission: only into an idle conversation. A busy
		// conversation declines here (`whenBusy: "reject"` is the atomic
		// guard) and its run boundary admits the continuation instead.
		admitIfIdle = async (snap) => {
			const open = harness.value;
			if (!open || open.closing || snap.status !== "active") return;
			const main = await waitForMain();
			if (main !== null && harness.value === open) await dispatchContinuation(snap, main);
		};

		const handleRunEnd = async (
			convId: ConversationId,
			ending: RunEnding,
			identity: GoalIdentity | null | undefined,
		) => {
			const open = harness.value;
			if (!open || open.closing) return;
			const wasMain = (await waitForMain()) === convId;
			if (!wasMain && !identity) return;
			// With no first model request (for example no model resolved), we cannot
			// safely attribute a turn. In the main conversation block, without billing
			// a replacement goal or retrying for free.
			const untrackedFailure = wasMain && identity === undefined && ending === "failed";
			const observed = untrackedFailure ? await open.durable.snapshot(SessionGoalDoc, BACKGROUND_CONTEXT) : null;
			if (untrackedFailure && (!observed || observed.status !== "active")) return;
			const linkedPlan = await readLinkedPlan(runtime.value.host, session, BACKGROUND_CONTEXT);

			const result = await open.durable.commit(async (tx) => {
				const doc = await tx.doc(SessionGoalDoc);
				const tracked = ending !== "fresh" && sameGoalIdentity(identity, doc);
				if (harness.value !== open || open.closing) return null;
				if (!wasMain || currentMain() !== convId) {
					if (!tracked) return null;
					const now = Date.now();
					const limit = doc.status === "active" ? budgetLimitReason(doc, now) : null;
					if (limit !== null) {
						doc.status = "budget_limited";
						doc.stopReason = limit;
						doc.updatedAtMs = now;
						doc.revision += 1;
					}
					return { snap: toSnapshot(session, doc, linkedPlan), shouldContinue: false };
				}
				if (doc.status !== "active") {
					if (!tracked) return null;
					accountGoalTurn(doc, Date.now());
					return { snap: toSnapshot(session, doc, linkedPlan), shouldContinue: false };
				}
				let shouldContinue = false;
				if (untrackedFailure) {
					if (
						doc.revision !== observed?.revision ||
						!isIdle(await tx.doc(LiveDoc, convId)) ||
						currentMain() !== convId
					)
						return null;
					doc.status = "blocked";
					doc.stopReason = "Run failed before the first model request; check the session model and resume.";
					doc.revision += 1;
					doc.updatedAtMs = Date.now();
				} else if (tracked) {
					shouldContinue = evaluateTurnBoundary(doc, 0, linkedPlanOf(linkedPlan), Date.now(), {
						ending,
						planUnknown: linkedPlan === "unknown",
					}).shouldContinue;
				} else if (ending === "aborted") {
					// A replacement goal never inherits the cancelled run's costs.
					doc.status = "paused";
					doc.stopReason = "Turn aborted; resume the goal to continue.";
					doc.revision += 1;
					doc.updatedAtMs = Date.now();
				} else {
					// A newly activated or replacement goal gets a fresh turn if idle.
					shouldContinue = true;
				}
				return { snap: toSnapshot(session, doc, linkedPlan), shouldContinue };
			}, BACKGROUND_CONTEXT);

			if (!result) return;
			coordinator.notify(result.snap);
			if (result.shouldContinue) await dispatchContinuation(result.snap, convId);
		};

		const extension = defineExtension({
			name: goalsPlugin.id("extension"),
			namespace: {
				name: "rcarmo__goals",
				description:
					"Bounded autonomous Goals: configure objectives, model overrides & budgets, record checkpoints, pause/resume/stop, and open or close the Goals pane.",
			},
			tools: [
				readTool,
				setTool,
				checkpointTool,
				pauseTool,
				resumeTool,
				stopTool,
				readSettingsTool,
				openPaneTool,
				closePaneTool,
			],
			hooks: [
				hook(GenerationTask, {
					async beforeRequest(_request, api, context) {
						const key = String(api.conversationId);
						if (runGoalIdentity.has(key)) return undefined;
						let doc: StoredGoalState | undefined;
						try {
							doc = await api.snapshot(SessionGoalDoc, context);
						} catch {
							doc = undefined;
						}
						runGoalIdentity.set(key, doc?.status === "active" ? goalIdentityOf(doc) : null);
						// Execution recheck: a continuation queued before a limit
						// was crossed (or an ordinary turn after the duration
						// budget elapsed while idle) records `budget_limited`
						// now, so no further continuation is admitted. The run
						// itself cannot be cancelled from this hook.
						if (doc?.status === "active" && budgetLimitReason(doc) !== null) {
							const open = harness.value;
							if (open && !open.closing) {
								const revision = doc.revision;
								const linkedPlan = await readLinkedPlan(runtime.value.host, session, BACKGROUND_CONTEXT);
								const snap = await open.durable
									.commit(async (tx) => {
										const current = await tx.doc(SessionGoalDoc);
										if (current.status !== "active" || current.revision !== revision) return null;
										const limit = budgetLimitReason(current);
										if (limit === null) return null;
										current.status = "budget_limited";
										current.stopReason = limit;
										current.revision += 1;
										current.updatedAtMs = Date.now();
										return toSnapshot(session, current, linkedPlan);
									}, BACKGROUND_CONTEXT)
									.catch(() => null);
								if (snap) coordinator.notify(snap);
							}
						}
						return undefined;
					},
					async afterResponse(message, api) {
						// Charge every terminal response (tool rounds, length,
						// retryable errors) to the goal the run started under —
						// never to a goal activated or replaced since.
						const identity = runGoalIdentity.get(String(api.conversationId));
						if (!identity) return;
						const turnTokens =
							(message.usage?.input ?? 0) + (message.usage?.output ?? 0) + (message.usage?.cacheWrite ?? 0);
						if (turnTokens <= 0) return;
						const open = harness.value;
						if (!open || open.closing) return;
						await open.durable
							.commit(async (tx) => {
								const doc = await tx.doc(SessionGoalDoc);
								if (sameGoalIdentity(identity, doc)) {
									doc.tokensUsed += Math.round(turnTokens);
								}
							}, BACKGROUND_CONTEXT)
							.catch(() => {});
					},
					onRunEnd(end, api) {
						const key = String(api.conversationId);
						const identity = runGoalIdentity.get(key);
						runGoalIdentity.delete(key);
						void handleRunEnd(api.conversationId, goalRunEnding(end), identity).catch(() => {});
					},
				}),
			],
		});

		self.contribute(HarnessPlugins, [extension]);
	});

	// 2. Serve `SessionGoal` on the worker with RBAC `read` & `send` ticks (`admitBySessionAccess`).
	host.serve(
		SessionGoal,
		({ session }, _principal, _admitted, self) => {
			const runtime = self.registry(WorkerRuntime);
			const harness = self.registry(SessionHarness);
			const cell = self.writable<SessionGoalSnapshot>(toSnapshot(session, emptyStoredGoalState(), null));

			const requireOpen = async (ctx: Context): Promise<OpenHarness> =>
				(await until(harness, (v) => v !== undefined && !v.closing, ctx))!;

			// Revision-monotonic publication, as Plan's `publishPlan`: a
			// delayed refresh must not overwrite a newer mutation, and a
			// mutation during a refresh must not be missed.
			let notifySeq = 0;
			let nextRead = 0;
			let publishedRead = 0;
			const publish = (snap: SessionGoalSnapshot) => {
				const current = cell.value;
				if (shouldPublishGoalSnapshot(current.revision, snap.revision, current.tokensUsed, snap.tokensUsed))
					cell.set(snap.revision === current.revision ? { ...current, tokensUsed: snap.tokensUsed } : snap);
			};

			const refreshCell = async (ctx: Context): Promise<SessionGoalSnapshot> => {
				const seqAtStart = notifySeq;
				const read = ++nextRead;
				const open = await requireOpen(ctx);
				const [doc, linkedPlan] = await Promise.all([
					open.durable.snapshot(SessionGoalDoc, ctx),
					readLinkedPlan(runtime.value.host, session, ctx),
				]);
				const snap = toSnapshot(session, doc ?? emptyStoredGoalState(), linkedPlan);
				// Publish only if no mutation landed during the read; that
				// mutation's notification already published a newer snapshot.
				// Equal revision is allowed here so a fresh Plan read still
				// reaches the cell when the goal itself has not changed.
				const current = cell.value;
				if (
					notifySeq === seqAtStart &&
					read > publishedRead &&
					(snap.revision > current.revision ||
						(snap.revision === current.revision && snap.tokensUsed >= current.tokensUsed))
				) {
					publishedRead = read;
					cell.set(linkedPlan === "unknown" ? { ...snap, linkedPlan: current.linkedPlan } : snap);
				}
				return cell.value;
			};

			self.onLive(async (ctx) => {
				// Subscribe before refreshing, so a mutation during the
				// initial read is published rather than lost.
				const unsub = coordinator.subscribe((snap) => {
					notifySeq += 1;
					publish(snap);
				});
				await refreshCell(ctx).catch(() => {});
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					unsub();
				}
			});

			return {
				goal: () => self.derive([cell], ([g]) => g),
				readGoal: async (_args, ctx) => refreshCell(ctx),
				setGoal: async (input, ctx) => {
					const open = await requireOpen(ctx);
					if (input.modelOverride) {
						await validateGoalModel(runtime.value.host, session, input.modelOverride, ctx);
					}
					const nowMs = Date.now();
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc, plan) => {
							if (input.expectedRevision !== undefined && doc.revision !== input.expectedRevision) {
								throw invalid(
									"args",
									"The goal changed while you were editing. Copy your draft and reopen the editor to review the current goal.",
								);
							}
							applyPaneSetGoalMutation(doc, input, plan, nowMs);
						},
						ctx,
					);
				},
				checkpoint: async (input, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc, plan) => applyCheckpointMutation(doc, input, plan, Date.now(), "operator"),
						ctx,
					);
				},
				pause: async (_args, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(open, runtime.value.host, session, (doc) => applyPauseMutation(doc), ctx);
				},
				resume: async (_args, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc, plan) => applyPaneResumeMutation(doc, plan),
						ctx,
					);
				},
				stop: async ({ reason }, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							doc.status = "stopped";
							doc.stopReason = reason?.trim() || "Stopped by operator.";
							doc.updatedAtMs = Date.now();
							doc.revision += 1;
						},
						ctx,
					);
				},
				reset: async (_args, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							const fresh = emptyStoredGoalState();
							Object.assign(doc, fresh, { revision: doc.revision + 1 });
						},
						ctx,
					);
				},
			};
		},
		{ admit: admitBySessionAccess(SessionGoal) },
	);
});
