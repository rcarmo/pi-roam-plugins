// Worker facet for `rcarmo.plan`: persists the session-scoped `SessionPlanDoc` (`<= 64 KiB`),
// serves `SessionPlan` for the web side-pane and `rcarmo.goals`, exposes the `rcarmo__plan`
// Code Mode tool suite (`plan`, `read`, `patch`, `update`, `edit`, `write`, `reset`), and
// materializes prefix-preserving plan snapshots into model context only when the checklist changes.

import {
	arr,
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	defineFacet,
	forbidden,
	int,
	invalid,
	lit,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	chord,
	defineDoc,
	defineExtension,
	GenerationTask,
	hook,
	LiveDoc,
	type Message,
	type UserMessage,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	Shows,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	applyPlanEdits,
	applyPlanPatches,
	assertPlanByteLimit,
	buildPlanSubmissionPrompt,
	buildPlanSystemInstructions,
	DEFAULT_PLAN,
	defaultSessionPlanSnapshot,
	MAX_PLAN_BYTES,
	normalizeStoredPlanMarkdown,
	type PlanAction,
	PlanContextEntry,
	type PlanContextEntryData,
	PlanEditBlockSchema,
	PlanItemSchema,
	type PlanMutationResult,
	PlanPatchBlockSchema,
	preparePlanArguments,
	renderPlanContextText,
	SessionPlan,
	type StructuredSessionPlan,
	StructuredSessionPlanSchema,
	structuredPlanDetails,
	toggleChecklistItemStatus,
	updatePlanArgsToMarkdown,
	utf8ByteLength,
} from "./contract.ts";
import { planPlugin } from "./plugin.ts";

export type StoredSessionPlan = {
	adopted: boolean;
	markdown: string;
	updatedAt: string | null;
	revision: number;
};

/** Session-scoped Durable document: survives conversation resets (`pi.reset`), compactions, and restarts. */
export const SessionPlanDoc = defineDoc<StoredSessionPlan>({
	kind: "rcarmo.plan.session",
	version: 1,
	scope: "session",
	checkpointWhen: () => true,
	initial: () => ({
		adopted: false,
		markdown: DEFAULT_PLAN,
		updatedAt: null,
		revision: 0,
	}),
});

const PLAN_NAMESPACE = "rcarmo__plan";

const PLAN_NAMESPACE_INSTRUCTIONS = [
	"Tools operate on the active session's 3-state Plan checklist (`[ ]` pending, `[-]` in_progress, `[x]` completed; <= 64 KiB; at most one `in_progress` item).",
	'Prefer `rcarmo__plan__patch` for multi-item `add | update | remove` by 1-based `index` or unique `match`, `rcarmo__plan__update` for full structured replacement, `rcarmo__plan__edit` for exact Markdown edits, or `rcarmo__plan__plan` with `action: "read" | "patch" | "update" | "edit" | "write" | "reset"`.',
	"Pass `expectedRevision` from your read when editing from a snapshot. On conflict, read the current plan before retrying.",
].join(" ");

function toStructuredPlan(session: string, stored: Readonly<StoredSessionPlan> | undefined): StructuredSessionPlan {
	if (!stored || !stored.adopted) {
		return structuredPlanDetails(defaultSessionPlanSnapshot(session));
	}
	return structuredPlanDetails({
		session,
		adopted: true,
		markdown: stored.markdown,
		updatedAt: stored.updatedAt,
		revision: stored.revision,
	});
}

function assertStoredSize(next: StoredSessionPlan): void {
	assertPlanByteLimit(next.markdown);
	const envelopeBytes = utf8ByteLength(JSON.stringify(next));
	if (envelopeBytes > MAX_PLAN_BYTES) {
		throw invalid("args", `plan: serialized plan (${envelopeBytes} bytes) exceeds ${MAX_PLAN_BYTES} bytes`);
	}
}

function revisionConflict(
	session: string,
	doc: Readonly<StoredSessionPlan>,
	expectedRevision: number | undefined,
): Extract<PlanMutationResult, { ok: false }> | undefined {
	const revision = doc.adopted ? doc.revision : 0;
	if (expectedRevision === undefined || expectedRevision === revision) return undefined;
	return {
		ok: false,
		conflict: true,
		current: toStructuredPlan(session, doc),
		error: `Plan changed remotely (expected revision ${expectedRevision}, current is ${revision}).`,
	};
}

function replacePlan(doc: StoredSessionPlan, markdown: string): void {
	const candidate = {
		adopted: true,
		markdown,
		updatedAt: new Date().toISOString(),
		revision: (doc.adopted ? doc.revision : 0) + 1,
	};
	assertStoredSize(candidate);
	Object.assign(doc, candidate);
}

function messageHasRenderedPlanText(msg: Message, expectedText: string): boolean {
	if (msg.role !== "user" || msg.timestamp !== 0 || !Array.isArray(msg.content) || msg.content.length !== 1) {
		return false;
	}
	const part = msg.content[0];
	return part?.type === "text" && part.text === expectedText;
}

class WorkerPlanCoordinator {
	readonly #listeners = new Set<(plan: StructuredSessionPlan) => void>();

	subscribe(fn: (plan: StructuredSessionPlan) => void): () => void {
		this.#listeners.add(fn);
		return () => {
			this.#listeners.delete(fn);
		};
	}

	notify(plan: StructuredSessionPlan): void {
		for (const fn of this.#listeners) fn(plan);
	}

	async read(open: OpenHarness, session: string, ctx: Context): Promise<StructuredSessionPlan> {
		const stored = await open.durable.snapshot(SessionPlanDoc, ctx);
		return toStructuredPlan(session, stored);
	}

	async mutate(
		open: OpenHarness,
		session: string,
		options: {
			readonly expectedRevision?: number;
			readonly transform: (baseMarkdown: string) => string;
		},
		ctx: Context,
	): Promise<PlanMutationResult> {
		const result = await open.durable.commit(async (tx): Promise<PlanMutationResult> => {
			const doc = await tx.doc(SessionPlanDoc);
			const conflict = revisionConflict(session, doc, options.expectedRevision);
			if (conflict) return conflict;

			let nextMarkdown: string;
			try {
				nextMarkdown = options.transform(doc.adopted ? doc.markdown : DEFAULT_PLAN);
			} catch (err) {
				throw invalid("args", err instanceof Error ? err.message : String(err));
			}
			replacePlan(doc, nextMarkdown);

			return {
				ok: true,
				plan: toStructuredPlan(session, doc),
			};
		}, ctx);

		if (result.ok) {
			this.notify(result.plan);
		}
		return result;
	}
}

function unwrapMutationForTool(result: PlanMutationResult): StructuredSessionPlan {
	if (!result.ok) {
		throw invalid("args", result.error);
	}
	return result.plan;
}

import { PlanPaneCloseRequests, servePlanPaneClose } from "./pane-close.worker.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	servePlanPaneClose(host);
	const coordinator = new WorkerPlanCoordinator();

	// 1. Contribute `rcarmo__plan` Code Mode tools, static `<plan>` prompt section, and prefix-preserving `beforeRequest` hook.
	contribute(host, planPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const session = runtime.value.session;

		const requireOpen = async (ctx: Context): Promise<OpenHarness> =>
			(await until(harness, (v) => v !== undefined && !v.closing, ctx))!;

		const executeUnifiedAction = async (
			rawArgs: Record<string, unknown>,
			ctx: Context,
		): Promise<StructuredSessionPlan> => {
			let prepared: Record<string, unknown>;
			try {
				prepared = preparePlanArguments(rawArgs);
			} catch (err) {
				throw invalid("args", err instanceof Error ? err.message : String(err));
			}
			const action = prepared.action as PlanAction;
			const expectedRevision = typeof prepared.expectedRevision === "number" ? prepared.expectedRevision : undefined;
			const open = await requireOpen(ctx);

			if (action === "read") {
				return coordinator.read(open, session, ctx);
			}
			if (action === "reset") {
				return unwrapMutationForTool(
					await coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: () => DEFAULT_PLAN,
						},
						ctx,
					),
				);
			}
			if (action === "update") {
				return unwrapMutationForTool(
					await coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: () => updatePlanArgsToMarkdown(prepared),
						},
						ctx,
					),
				);
			}
			if (action === "patch") {
				return unwrapMutationForTool(
					await coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: (base) => applyPlanPatches(base, prepared.patches),
						},
						ctx,
					),
				);
			}
			if (action === "edit") {
				return unwrapMutationForTool(
					await coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: (base) => applyPlanEdits(base, prepared.edits),
						},
						ctx,
					),
				);
			}
			if (action === "write") {
				if (typeof prepared.markdown !== "string") {
					throw invalid("args", "plan action=write requires a markdown string.");
				}
				const md = prepared.markdown;
				return unwrapMutationForTool(
					await coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: () => normalizeStoredPlanMarkdown(md),
						},
						ctx,
					),
				);
			}
			throw invalid("args", `Unsupported plan action ${JSON.stringify(action)}.`);
		};

		const unifiedPlanTool = defineTool({
			name: `${PLAN_NAMESPACE}__plan`,
			description:
				"Read or mutate the current session's 3-state Plan checklist (`action`: `read`/`get`, `patch`, `update`, `edit`, `write`/`set`, or `reset`). Normalizes at most one `in_progress` (`[-]`) item.",
			parameters: obj({
				action: opt(oneOf("read", "get", "patch", "update", "edit", "write", "set", "reset")),
				explanation: opt(str({ max: MAX_PLAN_BYTES })),
				plan: opt(arr(PlanItemSchema)),
				markdown: opt(str({ max: MAX_PLAN_BYTES })),
				edits: opt(arr(PlanEditBlockSchema, { min: 1 })),
				oldText: opt(str({ max: MAX_PLAN_BYTES })),
				newText: opt(str({ max: MAX_PLAN_BYTES })),
				patches: opt(arr(PlanPatchBlockSchema, { min: 1 })),
				expectedRevision: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			execute: async (args, _api, context) =>
				answered(await executeUnifiedAction(args as Record<string, unknown>, context)),
		});

		const readTool = defineTool({
			name: `${PLAN_NAMESPACE}__read`,
			description:
				"Reads the active session's Plan checklist Markdown and structured `{ explanation, plan }` items.",
			parameters: obj({}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			replay: "safe",
			execute: async (_args, _api, context) => {
				const open = await requireOpen(context);
				return answered(await coordinator.read(open, session, context));
			},
		});

		const patchTool = defineTool({
			name: `${PLAN_NAMESPACE}__patch`,
			description:
				"Applies batch `patches` (`add`, `update`, or `remove`) to the session's Plan checklist by 1-based `index` or unique `match`, normalizing at most one `in_progress` item.",
			parameters: obj({
				patches: arr(PlanPatchBlockSchema, { min: 1 }),
				expectedRevision: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			execute: async ({ patches, expectedRevision }, _api, context) =>
				answered(await executeUnifiedAction({ action: "patch", patches, expectedRevision }, context)),
		});

		const updateTool = defineTool({
			name: `${PLAN_NAMESPACE}__update`,
			description:
				"Replaces the session's Plan checklist with structured `{ explanation?, plan: [{ step, status }] }` items (`pending`, `in_progress`, or `completed`; at most one `in_progress`).",
			parameters: obj({
				explanation: opt(str({ max: MAX_PLAN_BYTES })),
				plan: arr(PlanItemSchema),
				expectedRevision: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			execute: async ({ explanation, plan, expectedRevision }, _api, context) =>
				answered(await executeUnifiedAction({ action: "update", explanation, plan, expectedRevision }, context)),
		});

		const editTool = defineTool({
			name: `${PLAN_NAMESPACE}__edit`,
			description:
				"Applies atomic exact-text `edits` (`replace`, `delete`, `insert_after`, `insert_before`, `append`, `prepend`) to the session's Plan Markdown.",
			parameters: obj({
				edits: opt(arr(PlanEditBlockSchema, { min: 1 })),
				oldText: opt(str({ max: MAX_PLAN_BYTES })),
				newText: opt(str({ max: MAX_PLAN_BYTES })),
				expectedRevision: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			execute: async ({ edits, oldText, newText, expectedRevision }, _api, context) =>
				answered(
					await executeUnifiedAction({ action: "edit", edits, oldText, newText, expectedRevision }, context),
				),
		});

		const writeTool = defineTool({
			name: `${PLAN_NAMESPACE}__write`,
			description:
				"Replaces the session's whole Plan Markdown checklist (normalized with at most one `[-]` in-progress item; <= 64 KiB).",
			parameters: obj({
				markdown: str({ max: MAX_PLAN_BYTES }),
				expectedRevision: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			execute: async ({ markdown, expectedRevision }, _api, context) =>
				answered(await executeUnifiedAction({ action: "write", markdown, expectedRevision }, context)),
		});

		const resetTool = defineTool({
			name: `${PLAN_NAMESPACE}__reset`,
			description: "Resets the session's Plan checklist back to the default 5-item checklist.",
			parameters: obj({
				expectedRevision: opt(int({ min: 0 })),
			}),
			structuredOutputSchema: StructuredSessionPlanSchema,
			execute: async ({ expectedRevision }, _api, context) =>
				answered(await executeUnifiedAction({ action: "reset", expectedRevision }, context)),
		});

		const openPaneTool = defineTool({
			name: `${PLAN_NAMESPACE}__pane__open`,
			description: "Open the Plan checklist side-pane beside the conversation for everyone viewing this session.",
			parameters: obj({ conversation: opt(ConversationKey) }),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async ({ conversation }, _api, context) => {
				await chord(
					async (ctx) =>
						(await ctx.get(Shows, {})).showPart({ part: planPlugin.id("pane"), value: conversation ?? "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: `${PLAN_NAMESPACE}__pane__close`,
			description: "Request that viewers of this session close their Plan pane, leaving unsaved edits open.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(PlanPaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: planPlugin.id("agent"),
			namespace: {
				name: PLAN_NAMESPACE,
				description:
					"Session plan: read, patch, update, edit, write, reset, and open or close the active session's 3-state checklist pane.",
				instructions: PLAN_NAMESPACE_INSTRUCTIONS,
			},
			tools: [
				unifiedPlanTool,
				readTool,
				patchTool,
				updateTool,
				editTool,
				writeTool,
				resetTool,
				openPaneTool,
				closePaneTool,
			],
			sections: [
				{
					key: "plan",
					render: () => buildPlanSystemInstructions(),
				},
			],
			hooks: [
				hook(GenerationTask, {
					async beforeRequest(request, api, context) {
						const stored = await api.snapshot(SessionPlanDoc, context);
						if (!stored || !stored.adopted) return undefined;

						const open = harness.value;
						if (!open || open.closing) return undefined;

						const renderedText = renderPlanContextText(stored.markdown);
						const conv = await open.durable.conversation(api.conversationId, context);
						if (!conv) return undefined;

						const view = await conv.context(context);
						let latestPlanEntryMarkdown: string | undefined;
						for (let i = view.entries.length - 1; i >= 0; i--) {
							const entry = view.entries[i]!;
							if (entry.kind === PlanContextEntry.kind) {
								const data = entry.data as PlanContextEntryData | undefined;
								latestPlanEntryMarkdown = data?.markdown;
								break;
							}
						}

						// Prefix-preserving deduplication: when the active context window already carries this exact
						// checklist snapshot, emit nothing so the provider prompt-cache prefix stays byte-for-byte intact.
						if (
							latestPlanEntryMarkdown === stored.markdown &&
							request.messages.some((m) => messageHasRenderedPlanText(m, renderedText))
						) {
							return undefined;
						}

						const snapshotMessage: UserMessage = {
							role: "user",
							content: [{ type: "text", text: renderedText }],
							timestamp: 0,
						};

						if (latestPlanEntryMarkdown !== stored.markdown) {
							await conv.commit(async (tx) => {
								const task = await tx.task(api.taskId);
								const live = await tx.doc(LiveDoc, api.conversationId);
								if (
									!task ||
									task.abortRequested ||
									task.state.status === "terminal" ||
									live.run?.taskId !== api.taskId
								) {
									return;
								}
								// Re-check latest `PlanContextEntry` inside transaction so concurrent retries never double-append.
								const recent = await tx.scanEntries(
									{ conversationId: api.conversationId, order: "descending" },
									8,
								);
								const recentPlan = recent.items.find((e) => e.kind === PlanContextEntry.kind);
								if ((recentPlan?.data as PlanContextEntryData | undefined)?.markdown === stored.markdown) {
									return;
								}
								const data: PlanContextEntryData = {
									revision: stored.revision,
									markdown: stored.markdown,
								};
								await tx.appendEntry(api.conversationId, {
									kind: PlanContextEntry.kind,
									data,
									model: [snapshotMessage],
								});
							}, context);
						}

						if (request.messages.some((m) => messageHasRenderedPlanText(m, renderedText))) {
							return undefined;
						}

						return {
							messages: [...request.messages, snapshotMessage],
						};
					},
				}),
			],
		});

		self.contribute(HarnessPlugins, [extension]);
	});

	// 2. Serve `SessionPlan` on the session worker (`admitBySessionAccess` for RBAC `read` vs `send` ticks).
	host.serve(
		SessionPlan,
		(params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const session = params.session;
			const planCell = self.writable<StructuredSessionPlan>(
				structuredPlanDetails(defaultSessionPlanSnapshot(session)),
			);

			// A delayed snapshot read must not undo an update already published by a commit.
			const publishPlan = (next: StructuredSessionPlan) => {
				if (next.revision > planCell.value.revision) planCell.set(next);
			};
			self.onLive(async (ctx) => {
				const unsub = coordinator.subscribe(publishPlan);
				const syncFromOpen = async (open: OpenHarness | undefined) => {
					if (!open || open.closing) return;
					try {
						const snap = await coordinator.read(open, session, BACKGROUND_CONTEXT);
						publishPlan(snap);
					} catch {
						// Ignore transient close races.
					}
				};

				const watch = await harness.watch(ctx).catch((error) => {
					unsub();
					throw error;
				});
				try {
					watch.start(async () => syncFromOpen(harness.value));
					await syncFromOpen(harness.value);
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					unsub();
					await watch.stop();
				}
			});

			const requireOpen = async (ctx: Context): Promise<OpenHarness> =>
				(await until(harness, (v) => v !== undefined && !v.closing, ctx))!;

			return {
				plan: () => self.derive([planCell], ([current]) => current),
				readPlan: async (_args, ctx) => {
					const open = await requireOpen(ctx);
					const snap = await coordinator.read(open, session, ctx);
					publishPlan(snap);
					return snap;
				},
				write: async ({ markdown, expectedRevision }, ctx) => {
					const open = await requireOpen(ctx);
					return coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: () => normalizeStoredPlanMarkdown(markdown),
						},
						ctx,
					);
				},
				edit: async ({ edits, expectedRevision }, ctx) => {
					const open = await requireOpen(ctx);
					return coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: (base) => applyPlanEdits(base, edits),
						},
						ctx,
					);
				},
				patch: async ({ patches, expectedRevision }, ctx) => {
					const open = await requireOpen(ctx);
					return coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: (base) => applyPlanPatches(base, patches),
						},
						ctx,
					);
				},
				update: async ({ explanation, plan, expectedRevision }, ctx) => {
					const open = await requireOpen(ctx);
					return coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: () => updatePlanArgsToMarkdown({ explanation, plan }),
						},
						ctx,
					);
				},
				toggle: async ({ index, status, expectedRevision }, ctx) => {
					const open = await requireOpen(ctx);
					return coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: (base) => toggleChecklistItemStatus(base, index, status),
						},
						ctx,
					);
				},
				reset: async ({ expectedRevision }, ctx) => {
					const open = await requireOpen(ctx);
					return coordinator.mutate(
						open,
						session,
						{
							...(expectedRevision !== undefined ? { expectedRevision } : {}),
							transform: () => DEFAULT_PLAN,
						},
						ctx,
					);
				},
				submit: async ({ conversation, markdown, expectedRevision, requestId }, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw forbidden("rcarmo.plan: only a signed-in person may submit the plan prompt");
					}
					const open = await requireOpen(ctx);
					await open.ready(ctx);
					const convId = conversationId(conversation);
					const conv = await open.durable.conversation(convId, ctx);
					const noConversation = () => invalid("args", `rcarmo.plan: conversation ${conversation} does not exist`);
					if (!conv) throw noConversation();

					// Fence the saved checklist and the input in the same commit, so a failed placement
					// cannot publish a draft and a concurrent edit cannot slip between check and send.
					const id = `rcarmo.plan:${principal.person}:${requestId}`;
					const result = await conv.commit(async (tx): Promise<PlanMutationResult> => {
						if (open.closing) throw forbidden("rcarmo.plan: this session's work ended");
						const doc = await tx.doc(SessionPlanDoc);
						if (await tx.submissionByRequest(convId, id))
							return { ok: true, plan: toStructuredPlan(session, doc) };
						if (!(await tx.conversation(convId))) throw noConversation();

						const conflict = revisionConflict(session, doc, expectedRevision);
						if (conflict) return conflict;
						const saved = doc.adopted ? doc.markdown : DEFAULT_PLAN;
						let nextMarkdown: string;
						try {
							nextMarkdown = markdown === undefined ? saved : normalizeStoredPlanMarkdown(markdown);
						} catch (err) {
							throw invalid("args", err instanceof Error ? err.message : String(err));
						}
						if (!nextMarkdown.trim()) throw invalid("args", "Plan is empty.");
						if (!doc.adopted || nextMarkdown !== saved) replacePlan(doc, nextMarkdown);

						const draft = inputDraft(
							{ kind: "person", person: principal.person, name: principal.name },
							buildPlanSubmissionPrompt(nextMarkdown),
							[],
						);
						await conv.admit(tx, { ...draft, whenBusy: "steer", requestId: id });
						return { ok: true, plan: toStructuredPlan(session, doc) };
					}, ctx);
					if (result.ok) coordinator.notify(result.plan);
					return result;
				},
			};
		},
		{ admit: admitBySessionAccess(SessionPlan) },
	);
});
