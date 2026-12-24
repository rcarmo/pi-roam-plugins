// Worker facet for `rcarmo.usage`: collects committed `UsageDoc` + `ModelToolUsageDoc` counters across
// all conversations (main, forks, subagents), detects consecutive prompt-cache re-bills (`Cache re-billed`),
// reports to `SessionUsageFeed` on the server, and exposes `rcarmo__usage__ledger__read` in Code Mode.

import { setTimeout as delay } from "node:timers/promises";
import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	contribute,
	defineFacet,
	type KindName,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import {
	type AssistantMessage,
	type ConversationId,
	type Cursor,
	chord,
	defineDoc,
	defineExtension,
	hook,
	type JsonObject,
	ToolTask,
	type Usage,
	UsageDoc,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	HeldThings,
	type Holding,
	type OpenHarness,
	SessionHarness,
	Shows,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	type CacheRebillEvent,
	type ConsecutiveAssistantSample,
	detectPromptCacheRebills,
	normalizeUsageSlug,
	type TokenUsage,
	UsageReportSchema,
	UsageWindowDaysSchema,
} from "./contract.ts";
import { SessionUsageFeed, type WorkerUsageCounter } from "./own.ts";
import { usagePlugin } from "./plugin.ts";

type StoredUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	reasoning?: number;
	cacheWrite1h?: number;
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
};

type ModelToolUsageState = {
	models: Record<string, StoredUsage>;
	byTool: Record<string, StoredUsage>;
	calls: Record<string, true>;
};

export const ModelToolUsageDoc = defineDoc<ModelToolUsageState>({
	kind: "rcarmo.usage.model-tool-usage",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	checkpointWhen: () => false,
	initial: () => ({ models: {}, byTool: {}, calls: {} }),
});

const USAGE_NUMBER_FIELDS = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;
const COST_NUMBER_FIELDS = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
const SCAN_BATCH = 100;
const DEBOUNCE_MS = 250;
const RETRY_MS = 1_500;
const MAX_TRACKED_TOOL_CALLS = 256;
const USAGE_NAMESPACE = "rcarmo__usage";

function addIntoStoredUsage(target: StoredUsage, usage: Usage): void {
	for (const key of USAGE_NUMBER_FIELDS) target[key] += usage[key];
	for (const key of COST_NUMBER_FIELDS) target.cost[key] += usage.cost[key];
	if (usage.reasoning !== undefined) target.reasoning = (target.reasoning ?? 0) + usage.reasoning;
	if (usage.cacheWrite1h !== undefined) target.cacheWrite1h = (target.cacheWrite1h ?? 0) + usage.cacheWrite1h;
}

function emptyStoredUsage(): StoredUsage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function toTokenUsage(usage: Usage | StoredUsage): TokenUsage {
	return {
		input: Math.max(0, usage.input),
		output: Math.max(0, usage.output),
		cache_read: Math.max(0, usage.cacheRead),
		cache_write: Math.max(0, usage.cacheWrite),
		...(usage.reasoning !== undefined ? { reasoning: Math.max(0, usage.reasoning) } : {}),
		...(usage.cacheWrite1h !== undefined ? { cache_write_1h: Math.max(0, usage.cacheWrite1h) } : {}),
		total: Math.max(0, usage.totalTokens),
		cost: Math.max(0, usage.cost.total),
	};
}

function extractToolModelIdentity(
	args: JsonObject | undefined,
	structuredOutput: unknown,
): { provider: string; model: string } | undefined {
	if (args && typeof args.provider === "string" && typeof args.model === "string" && args.provider && args.model) {
		return { provider: args.provider, model: args.model };
	}
	if (
		structuredOutput !== null &&
		typeof structuredOutput === "object" &&
		!Array.isArray(structuredOutput) &&
		typeof (structuredOutput as Record<string, unknown>).provider === "string" &&
		typeof (structuredOutput as Record<string, unknown>).model === "string"
	) {
		const out = structuredOutput as { provider: string; model: string };
		if (out.provider && out.model) return { provider: out.provider, model: out.model };
	}
	return undefined;
}

function heldKindsMap(holding: Holding | undefined | null): ReadonlyMap<string, KindName> {
	const map = new Map<string, KindName>();
	if (!holding) return map;
	for (const list of holding.things.values()) {
		for (const item of list) map.set(item.thing, item.kind);
	}
	return map;
}

function splitModelKey(modelKey: string): { providerRef: string; model: string } {
	const slash = modelKey.indexOf("/");
	if (slash <= 0 || slash >= modelKey.length - 1) {
		return { providerRef: "unattributed", model: modelKey || "unknown" };
	}
	return { providerRef: modelKey.slice(0, slash), model: modelKey.slice(slash + 1) };
}

async function collectWorkerPayload(
	session: string,
	open: OpenHarness,
	holding: Holding | undefined | null,
	ctx: Context,
): Promise<{
	counters: WorkerUsageCounter[];
	rebills: CacheRebillEvent[];
	hasExistingEntries: boolean;
}> {
	const kinds = heldKindsMap(holding);
	const counters: WorkerUsageCounter[] = [];
	const rebills: CacheRebillEvent[] = [];

	const conversationIds: ConversationId[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await open.durable.commit((tx) => tx.scanConversations({}, SCAN_BATCH, cursor), ctx);
		for (const rec of page.items) conversationIds.push(rec.id);
		cursor = page.next;
	} while (cursor !== undefined);

	let hasExistingEntries = false;

	for (const convId of conversationIds) {
		const [usageDoc, modelToolsDoc, conv] = await Promise.all([
			open.durable.snapshot(UsageDoc, convId, ctx),
			open.durable.snapshot(ModelToolUsageDoc, convId, ctx),
			open.durable.conversation(convId, ctx),
		]);

		let maxConvAssistantTs = 0;
		if (conv) {
			const recent = await conv.entries({ order: "descending" }, 40, undefined, ctx);
			if (recent.items.length > 0) hasExistingEntries = true;
			const samples: ConsecutiveAssistantSample[] = [];
			for (const entry of [...recent.items].reverse()) {
				for (const msg of entry.model ?? []) {
					if (msg.role !== "assistant") continue;
					const am = msg as AssistantMessage;
					const endTs = am.timestamp + (am.durationMs ?? 0);
					if (endTs > maxConvAssistantTs) maxConvAssistantTs = endTs;
					const kind = kinds.get(am.provider);
					const providerLabel = kind?.startsWith("pi.providers.")
						? normalizeUsageSlug(kind.slice("pi.providers.".length))
						: normalizeUsageSlug(am.provider);
					samples.push({
						entryId: entry.id,
						timestamp: am.timestamp,
						provider: providerLabel,
						model: normalizeUsageSlug(am.model),
						input: am.usage.input,
						cacheRead: am.usage.cacheRead,
						cacheWrite: am.usage.cacheWrite,
						inputCostUsd: am.usage.cost.input + am.usage.cost.cacheWrite,
					});
				}
			}
			rebills.push(...detectPromptCacheRebills(session, String(convId), samples));
		}

		const pushBucket = (
			bucket: "gen" | "tool",
			records: Readonly<Record<string, Usage | StoredUsage>> | undefined,
		) => {
			if (!records) return;
			for (const [modelKey, val] of Object.entries(records)) {
				const { providerRef, model } = splitModelKey(modelKey);
				const providerKind = kinds.get(providerRef);
				counters.push({
					id: `conv:${String(convId)}:${bucket}:${modelKey}`,
					providerRef,
					...(providerKind !== undefined ? { providerKind } : {}),
					model,
					...(maxConvAssistantTs > 0 ? { latestAt: maxConvAssistantTs } : {}),
					usage: toTokenUsage(val),
				});
			}
		};

		pushBucket("gen", usageDoc?.models);
		pushBucket("tool", modelToolsDoc?.models);
	}

	return { counters, rebills, hasExistingEntries };
}

import { serveUsagePaneClose, UsagePaneCloseRequests } from "./pane-close.worker.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveUsagePaneClose(host);
	contribute(host, usagePlugin.id("collector"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;
		const harness = self.registry(SessionHarness);
		const held = self.registry(HeldThings);
		const busy = self.writable(0);
		self.contribute(WorkerBusy, busy);

		const ledgerReadTool = defineTool({
			name: `${USAGE_NAMESPACE}__ledger__read`,
			description:
				"Reads the local 30-day token/cost ledger and prompt-cache re-bill diagnostics (`windowDays`: 7 or 30; `sessionOnly`: true to scope to this session).",
			parameters: obj({
				windowDays: opt(UsageWindowDaysSchema),
				sessionOnly: opt(bool()),
			}),
			structuredOutputSchema: UsageReportSchema,
			replay: "safe",
			execute: async ({ windowDays, sessionOnly }, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const feed = await ctx.get(SessionUsageFeed, {});
						return feed.readLedger(
							{
								...(windowDays !== undefined ? { windowDays } : {}),
								...(sessionOnly !== undefined ? { sessionOnly } : {}),
							},
							ctx,
						);
					}, context),
				),
		});

		const openPaneTool = defineTool({
			name: `${USAGE_NAMESPACE}__pane__open`,
			description:
				"Open the Usage token & cost charts side-pane beside the conversation for everyone viewing this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: usagePlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: `${USAGE_NAMESPACE}__pane__close`,
			description: "Close any open Usage charts side-pane tabs in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(UsagePaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: usagePlugin.id("hooks"),
			namespace: {
				name: USAGE_NAMESPACE,
				description:
					"Token usage & FinOps ledger: inspect 7-day or 30-day token burn, cache hit rates, prompt-cache re-bills, and open or close the Usage pane.",
			},
			tools: [ledgerReadTool, openPaneTool, closePaneTool],
			hooks: [
				hook(ToolTask, {
					afterTool(call, result, api) {
						if (!result.usage) return undefined;
						const open = harness.value;
						if (!open || open.closing) return undefined;
						const identity = extractToolModelIdentity(call.arguments, result.structuredOutput);
						const modelKey = identity ? `${identity.provider}/${identity.model}` : `unattributed/${call.name}`;
						const callUsage = result.usage;
						void open.durable
							.commit(async (tx) => {
								const doc = await tx.doc(ModelToolUsageDoc, api.conversationId);
								if (doc.calls[call.id]) return;
								doc.calls[call.id] = true;
								const callKeys = Object.keys(doc.calls);
								while (callKeys.length > MAX_TRACKED_TOOL_CALLS) {
									const oldest = callKeys.shift();
									if (oldest) delete doc.calls[oldest];
								}
								const modelBucket = doc.models[modelKey] ?? emptyStoredUsage();
								addIntoStoredUsage(modelBucket, callUsage);
								doc.models[modelKey] = modelBucket;

								const toolBucket = doc.byTool[call.name] ?? emptyStoredUsage();
								addIntoStoredUsage(toolBucket, callUsage);
								doc.byTool[call.name] = toolBucket;
							}, BACKGROUND_CONTEXT)
							.catch(() => {});
						return undefined;
					},
				}),
			],
		});

		self.contribute(HarnessPlugins, [extension]);

		self.onLive(async (ctx) => {
			const feed: Reference<typeof SessionUsageFeed> = runtime.value.host.hold(SessionUsageFeed, {}, ctx);
			let commitObs: { detach(): void } | undefined;
			let baselineEstablished = false;
			let dirty = false;
			let pumping = false;

			const flushOnce = async (open: OpenHarness, isInitialAttach: boolean) => {
				const { counters, rebills, hasExistingEntries } = await collectWorkerPayload(
					session,
					open,
					held.value,
					ctx,
				);
				const sendAsBaseline = isInitialAttach && !baselineEstablished && hasExistingEntries;
				baselineEstablished = true;
				if (counters.length === 0 && rebills.length === 0 && !sendAsBaseline) return;

				await feed.report(
					{
						...(sendAsBaseline ? { baseline: true } : {}),
						counters,
						...(rebills.length > 0 ? { rebills } : {}),
					},
					ctx,
				);
			};

			const scheduleFlush = (isInitialAttach = false) => {
				if (ctx.abortSignal?.aborted) return;
				dirty = true;
				if (pumping) return;
				pumping = true;
				busy.set(1);
				void (async () => {
					try {
						while (dirty && !ctx.abortSignal?.aborted) {
							dirty = false;
							if (!isInitialAttach) {
								await awaitWithContext(delay(DEBOUNCE_MS), ctx).catch(() => {});
							}
							const open = harness.value;
							if (!open || open.closing || ctx.abortSignal?.aborted) break;
							try {
								await flushOnce(open, isInitialAttach);
								isInitialAttach = false;
							} catch (err) {
								if (ctx.abortSignal?.aborted) break;
								reportError("rcarmo.usage: reporting session usage", err, BACKGROUND_CONTEXT);
								await awaitWithContext(delay(RETRY_MS), ctx).catch(() => {});
							}
						}
					} finally {
						pumping = false;
						if (!ctx.abortSignal?.aborted) busy.set(0);
					}
				})();
			};

			const attachHarness = (open: OpenHarness | undefined) => {
				commitObs?.detach();
				commitObs = undefined;
				if (!open || open.closing) return;
				scheduleFlush(true);
				commitObs = open.durable.observeCommits({
					advance: ({ changes }) => {
						const relevant = changes.some(
							(ch) =>
								(ch.type === "document" &&
									(ch.kind === UsageDoc.definition.kind || ch.kind === ModelToolUsageDoc.definition.kind)) ||
								ch.type === "entry",
						);
						if (relevant) scheduleFlush(false);
					},
					end: () => {},
				});
			};

			const { context: subCtx, cancel: cancelSub } = withCancel(ctx);
			const watch = await harness.watch(subCtx);
			try {
				watch.start(async () => attachHarness(harness.value));
				attachHarness(harness.value);
				await new Promise<void>((resolve) => {
					if (ctx.abortSignal?.aborted) {
						resolve();
						return;
					}
					ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
				});
			} finally {
				cancelSub();
				commitObs?.detach();
				await watch.stop().catch(() => {});
				feed.release();
			}
		});
	});
});
