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
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	plugin,
	Session,
	SessionId,
	str,
	unknown,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputDraft, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type ConversationId,
	chord,
	configure,
	defineDoc,
	defineExtension,
	GenerationTask,
	hook,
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
import {
	applyCheckpointMutation,
	buildGoalContinuationPrompt,
	CheckpointGoalInputSchema,
	DEFAULT_MAX_NO_PROGRESS_STRIKES,
	emptyStoredGoalState,
	evaluateTurnBoundary,
	GoalsService,
	GoalsSettingsSchema,
	type LinkedPlanProgress,
	SessionGoal,
	type SessionGoalSnapshot,
	SessionGoalSnapshotSchema,
	SetGoalInputSchema,
	type StoredGoalState,
} from "./contract.ts";
import { goalsPlugin } from "./plugin.ts";

/** Loose-coupled remote descriptor for `rcarmo.plan.session-plan` (zero runtime sibling package dependency). */
const RemoteSessionPlan = plugin("rcarmo.plan").remote("session-plan", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		readPlan: method(obj({}), unknown()),
	},
	ticks: {
		read: { gives: ["readPlan"] },
	},
});

export const SessionGoalDoc = defineDoc<StoredGoalState>({
	kind: "rcarmo.goals.session",
	version: 1,
	scope: "session",
	checkpointWhen: () => true,
	initial: emptyStoredGoalState,
});

interface RawPlanShape {
	readonly adopted?: boolean;
	readonly revision?: number;
	readonly plan?: ReadonlyArray<{ readonly step?: string; readonly status?: string }>;
	readonly summary?: {
		readonly total?: number;
		readonly completed?: number;
		readonly percent?: number;
	};
}

async function readLinkedPlan(
	workerHost: Host<PiRoamPrincipal>,
	session: SessionId,
	_ctx?: Context,
): Promise<LinkedPlanProgress | null> {
	try {
		const fastCtx = withAbortSignal(AbortSignal.timeout(80), BACKGROUND_CONTEXT);
		const raw = (await workerHost.root(async (root) => {
			const planSvc = await root.get(RemoteSessionPlan, { session });
			return planSvc.readPlan ? planSvc.readPlan({}, root) : null;
		}, fastCtx)) as RawPlanShape | null;
		if (!raw || typeof raw !== "object") return null;
		const items = Array.isArray(raw.plan) ? raw.plan : [];
		const nextItem = items.find((i) => i.status === "in_progress") ?? items.find((i) => i.status === "pending");
		return {
			adopted: Boolean(raw.adopted),
			revision: Number(raw.revision ?? 0),
			completed: Number(raw.summary?.completed ?? 0),
			total: Number(raw.summary?.total ?? items.length),
			percent: Number(raw.summary?.percent ?? 0),
			nextStep: typeof nextItem?.step === "string" ? nextItem.step : null,
		};
	} catch {
		return null;
	}
}

function toSnapshot(
	session: SessionId,
	doc: StoredGoalState,
	linkedPlan: LinkedPlanProgress | null,
): SessionGoalSnapshot {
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
		linkedPlan,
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

export async function admitGoalContinuation(
	open: OpenHarness,
	args: {
		readonly convId: ConversationId;
		readonly prompt: string;
		readonly requestId: string;
		readonly session: SessionId;
		readonly linkedPlan: LinkedPlanProgress | null;
		readonly revision: number;
		readonly selectModel: (
			conversation: Conversation,
			rejected: readonly ModelChoice[],
		) => Promise<ContinuationModel>;
		readonly prepareModel: (conversation: Conversation, choice: ModelChoice) => Promise<boolean>;
	},
): Promise<SessionGoalSnapshot | null> {
	const { convId, prompt, requestId, session, linkedPlan, revision, selectModel, prepareModel } = args;
	const conv = await open.durable.conversation(convId, BACKGROUND_CONTEXT);
	if (!conv || open.closing) return null;
	let model: ContinuationModel = { kind: "unavailable" };
	const rejected: ModelChoice[] = [];
	// At most one attempt for each possible configured choice: goal, global, conversation, session.
	for (let attempt = 0; attempt < 4; attempt++) {
		const selected = await selectModel(conv, rejected);
		if (open.closing) return null;
		if (selected.kind !== "change") {
			model = selected;
			break;
		}
		// Check before changing Pi Roam's conversation settings and again before admitting any input.
		const before = await open.durable.snapshot(SessionGoalDoc, BACKGROUND_CONTEXT);
		if (open.closing || before?.status !== "active" || before.revision !== revision) return null;
		if (await prepareModel(conv, selected.choice)) {
			model = selected;
			break;
		}
		// A grant can change (or the model can fail to load) while Pi Roam applies the choice.
		rejected.push(selected.choice);
	}
	if (open.closing) return null;
	const draft = inputDraft({ kind: "plugin", plugin: goalsPlugin.name, name: "Goals" }, prompt, []);
	return open.durable.commit(async (tx) => {
		const doc = await tx.doc(SessionGoalDoc);
		if (doc.status !== "active" || doc.revision !== revision) return null;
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
		await conv.admit(tx, { ...draft, whenBusy: "followUp", requestId });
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
			fn(doc, linkedPlan);
			return toSnapshot(session, doc, linkedPlan);
		}, ctx);
		coordinator.notify(snap);
		return snap;
	};

	// 1. Contribute `rcarmo__goals` Code Mode tools and bounded turn-continuation hook.
	contribute(host, goalsPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const sessionSettings = self.registry(SessionSettings);
		const session = runtime.value.session;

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
				"Configure and optionally activate a bounded autonomous Goal for this session with optional acceptance rubric, modelOverride, and token/turn/duration budgets.",
			parameters: SetGoalInputSchema,
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (input, _api, context) => {
				const open = await requireOpen(context);
				if (input.modelOverride) {
					await validateGoalModel(runtime.value.host, session, input.modelOverride, context);
				}
				const nowMs = Date.now();
				return answered(
					await mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc, plan) => {
							doc.objective = input.objective.trim();
							doc.rubric = input.rubric?.trim() || null;
							if (input.modelOverride !== undefined) {
								doc.modelOverride = input.modelOverride;
							}
							doc.budgets = {
								maxTokens: input.maxTokens !== undefined ? input.maxTokens : doc.budgets.maxTokens,
								maxTurns: input.maxTurns !== undefined ? input.maxTurns : (doc.budgets.maxTurns ?? 12),
								maxDurationMinutes:
									input.maxDurationMinutes !== undefined
										? input.maxDurationMinutes
										: doc.budgets.maxDurationMinutes,
							};
							const activate = input.activate !== false;
							doc.status = activate ? "active" : "paused";
							doc.stopReason = null;
							doc.tokensUsed = 0;
							doc.turnsUsed = 0;
							doc.consecutiveNoProgress = 0;
							doc.maxNoProgressStrikes = DEFAULT_MAX_NO_PROGRESS_STRIKES;
							doc.lastSeenPlanRevision = plan?.adopted ? plan.revision : 0;
							doc.lastSeenPlanCompleted = plan?.adopted ? plan.completed : 0;
							doc.turnCheckpointProgress = true;
							doc.startedAtMs = nowMs;
							doc.updatedAtMs = nowMs;
							doc.revision += 1;
						},
						context,
					),
				);
			},
		});

		const checkpointTool = defineTool({
			name: "rcarmo__goals__goal__checkpoint",
			description:
				"Record a Goal checkpoint (`note`, `progressMade`, and optional `status: 'active' | 'blocked' | 'complete'`), resetting the consecutive no-progress strike counter when progress is made.",
			parameters: CheckpointGoalInputSchema,
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (input, _api, context) => {
				const open = await requireOpen(context);
				return answered(
					await mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc, plan) => applyCheckpointMutation(doc, input, plan, Date.now()),
						context,
					),
				);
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
					await mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							if (doc.status === "active") {
								doc.status = "paused";
								doc.updatedAtMs = Date.now();
								doc.revision += 1;
							}
						},
						context,
					),
				);
			},
		});

		const resumeTool = defineTool({
			name: "rcarmo__goals__goal__resume",
			description: "Resume a paused, blocked, or budget-limited Goal and reset consecutive no-progress strikes.",
			parameters: obj({}),
			structuredOutputSchema: SessionGoalSnapshotSchema,
			execute: async (_args, _api, context) => {
				const open = await requireOpen(context);
				return answered(
					await mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							if (doc.objective.trim()) {
								doc.status = "active";
								doc.stopReason = null;
								doc.consecutiveNoProgress = 0;
								doc.updatedAtMs = Date.now();
								doc.revision += 1;
							}
						},
						context,
					),
				);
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

		const handleTurnEnd = async (convId: ConversationId, turnTokens: number) => {
			const open = harness.value;
			if (!open || open.closing) return;
			const linkedPlan = await readLinkedPlan(runtime.value.host, session, BACKGROUND_CONTEXT);

			let continuationPrompt: string | null = null;
			let requestId = "";

			const snap = await open.durable.commit(async (tx) => {
				const doc = await tx.doc(SessionGoalDoc);
				if (doc.status !== "active") return null;

				const outcome = evaluateTurnBoundary(doc, turnTokens, linkedPlan, Date.now());
				if (outcome.shouldContinue) {
					continuationPrompt = buildGoalContinuationPrompt(doc, linkedPlan);
					requestId = `rcarmo.goals:rev${doc.revision}:turn${doc.turnsUsed}`;
				}
				return toSnapshot(session, doc, linkedPlan);
			}, BACKGROUND_CONTEXT);

			if (!snap) return;
			coordinator.notify(snap);

			if (continuationPrompt === null) return;
			const blocked = await admitGoalContinuation(open, {
				convId,
				prompt: continuationPrompt,
				requestId,
				session,
				linkedPlan,
				revision: snap.revision,
				selectModel: async (conversation, rejected) => {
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
				prepareModel: async (conversation, choice) => {
					const context = withAbortSignal(AbortSignal.timeout(8_000), BACKGROUND_CONTEXT);
					try {
						if (!sameModel(await runningModel(conversation, context), choice)) {
							const agent = open.objects?.agent;
							if (!agent?.setModel) return false;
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
			if (blocked) coordinator.notify(blocked);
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
					afterResponse(message, api) {
						const turnTokens =
							(message.usage?.input ?? 0) + (message.usage?.output ?? 0) + (message.usage?.cacheWrite ?? 0);
						// Only evaluate turn boundary when the model finishes a turn (`stopReason === "stop"`), not mid-tool-loop!
						if (message.stopReason === "stop") {
							void handleTurnEnd(api.conversationId, turnTokens).catch(() => {});
						} else if (turnTokens > 0) {
							const open = harness.value;
							if (open && !open.closing) {
								void open.durable
									.commit(async (tx) => {
										const doc = await tx.doc(SessionGoalDoc);
										if (doc.status === "active") {
											doc.tokensUsed += Math.round(turnTokens);
										}
									}, BACKGROUND_CONTEXT)
									.catch(() => {});
							}
						}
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

			const refreshCell = async (ctx: Context): Promise<SessionGoalSnapshot> => {
				const open = await requireOpen(ctx);
				const [doc, linkedPlan] = await Promise.all([
					open.durable.snapshot(SessionGoalDoc, ctx),
					readLinkedPlan(runtime.value.host, session, ctx),
				]);
				const snap = toSnapshot(session, doc ?? emptyStoredGoalState(), linkedPlan);
				cell.set(snap);
				return snap;
			};

			self.onLive(async (ctx) => {
				await refreshCell(ctx).catch(() => {});
				const unsub = coordinator.subscribe((snap) => cell.set(snap));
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
							doc.objective = input.objective.trim();
							doc.rubric = input.rubric?.trim() || null;
							if (input.modelOverride !== undefined) {
								doc.modelOverride = input.modelOverride;
							}
							doc.budgets = {
								maxTokens: input.maxTokens !== undefined ? input.maxTokens : null,
								maxTurns: input.maxTurns !== undefined ? input.maxTurns : 12,
								maxDurationMinutes: input.maxDurationMinutes !== undefined ? input.maxDurationMinutes : null,
							};
							doc.status = input.activate !== false ? "active" : "paused";
							doc.stopReason = null;
							doc.tokensUsed = 0;
							doc.turnsUsed = 0;
							doc.consecutiveNoProgress = 0;
							doc.maxNoProgressStrikes = DEFAULT_MAX_NO_PROGRESS_STRIKES;
							doc.lastSeenPlanRevision = plan?.adopted ? plan.revision : 0;
							doc.lastSeenPlanCompleted = plan?.adopted ? plan.completed : 0;
							doc.turnCheckpointProgress = true;
							doc.startedAtMs = nowMs;
							doc.updatedAtMs = nowMs;
							doc.revision += 1;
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
						(doc, plan) => applyCheckpointMutation(doc, input, plan, Date.now()),
						ctx,
					);
				},
				pause: async (_args, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							doc.status = "paused";
							doc.updatedAtMs = Date.now();
							doc.revision += 1;
						},
						ctx,
					);
				},
				resume: async (_args, ctx) => {
					const open = await requireOpen(ctx);
					return mutateAndNotify(
						open,
						runtime.value.host,
						session,
						(doc) => {
							if (doc.objective.trim()) {
								doc.status = "active";
								doc.stopReason = null;
								doc.consecutiveNoProgress = 0;
								doc.updatedAtMs = Date.now();
								doc.revision += 1;
							}
						},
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
