// Server-side Dream memory consolidation synthesizer (`pi.providers` + `pi-ai`) and `rcarmo.usage` token ledger bridge.

import {
	type Api,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Host,
	int,
	type KindName,
	lit,
	method,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	PluginError,
	plugin,
	Server,
	str,
	type TableItem,
	union,
	unknown,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	ModelId,
	type ModelProvider,
	ProviderId,
	type ProviderTypeId,
	type RequestAuth,
} from "@earendil-works/pi-roam/v1/providers";
import {
	type AnyModel,
	calculateCost,
	clampThinkingLevel,
	contentText,
	fauxAssistantMessage,
	fauxProvider,
	type InterfaceHolder,
	isModelType,
	loadProvider,
	type Model,
	mergeHeaders,
	normalizeContext,
	type Provider,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import type { ModelDefinitionSource } from "@earendil-works/pi-roam/v1/server/providers";
import { DEFAULT_DREAM_PROMPT } from "./contract.ts";

const DREAM_TIMEOUT_MS = 45_000;
const MAX_DREAM_TOKENS = 2_048;
const FAUX_SCRIPT_ENV = "FAUX_SCRIPT";
const NEEDS_MODEL_CODE = "pi.providers.needs-model";

const NonNegative = num({ min: 0 });
const UsageTokenSchema = obj({
	cache_complete: opt(bool()),
	input: NonNegative,
	output: NonNegative,
	cache_read: NonNegative,
	cache_write: NonNegative,
	reasoning: opt(NonNegative),
	cache_write_1h: opt(NonNegative),
	total: NonNegative,
	cost: opt(NonNegative),
});

const UsageCounterSchema = obj({
	id: str({ min: 1, max: 512 }),
	providerRef: str({ min: 1, max: 256 }),
	providerKind: opt(str({ min: 1, max: 256 })),
	providerName: opt(str({ min: 1, max: 256 })),
	model: str({ min: 1, max: 256 }),
	latestAt: opt(int({ min: 0 })),
	usage: UsageTokenSchema,
});

const SessionUsageFeed = plugin("rcarmo.usage").remote("session-feed", {
	version: 1,
	params: {},
	hostAddress: () => Server({}),
	admission: obj({ session: str() }),
	state: { epoch: int({ min: 0 }) },
	methods: {
		report: method(
			obj({
				baseline: opt(bool()),
				counters: arr(UsageCounterSchema, { max: 512 }),
			}),
		),
	},
});

const WorkerDefinitions = plugin("pi.providers").remote("worker-definitions", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		definition: method(
			obj({ provider: ProviderId, model: ModelId }),
			union([
				obj({ kind: lit("bound"), definition: unknown(), revision: str() }),
				obj({ kind: lit("plain"), definition: unknown() }),
			]),
		),
	},
	ticks: { worker: { gives: ["definition"] } },
});

export interface DreamTokenSpend {
	readonly providerRef: string;
	readonly providerKind: string | undefined;
	readonly providerName: string | undefined;
	readonly model: string;
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly reasoning: number;
	readonly total: number;
	readonly costUSD: number;
}

export interface DreamSynthesizeOutcome {
	readonly synthesizedMarkdown: string | null;
	readonly spend: DreamTokenSpend | null;
}

export interface CumulativeDreamCounter {
	readonly counterId: string;
	readonly providerRef: string;
	readonly providerKind: string | undefined;
	readonly providerName: string | undefined;
	readonly model: string;
	readonly updatedAtMs: number;
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly reasoning: number;
	readonly total: number;
	readonly costUSD: number;
}

const COMPATIBLE_API_LOADER: Readonly<Record<string, ProviderTypeId>> = {
	"openai-completions": "groq" as ProviderTypeId,
	"openai-responses": "openai" as ProviderTypeId,
	"anthropic-messages": "anthropic" as ProviderTypeId,
	"google-generative-ai": "google" as ProviderTypeId,
	"mistral-conversations": "mistral" as ProviderTypeId,
};

const fauxCallSequence = new Map<string, number>();

async function resolveStreamProvider(kind: KindName, api: string): Promise<Provider | undefined> {
	if (api === "faux") {
		const faux = fauxProvider({ provider: "faux" as ProviderTypeId });
		return {
			...faux.provider,
			streamSimple: (model, context, options) => {
				const script = JSON.parse(options?.env?.[FAUX_SCRIPT_ENV] ?? '["ok"]') as string[];
				const seq = fauxCallSequence.get(model.provider) ?? 0;
				fauxCallSequence.set(model.provider, seq + 1);
				const answer = script[Math.min(seq, Math.max(0, script.length - 1))] ?? "ok";
				faux.setResponses([fauxAssistantMessage(answer)]);
				return faux.provider.streamSimple(model, context, options);
			},
		};
	}

	if (kind === "pi.radius.models") {
		return loadProvider("radius" as ProviderTypeId);
	}

	if (kind.startsWith("pi.providers.") && kind !== "pi.providers.compatible") {
		const providerType = kind.slice("pi.providers.".length) as ProviderTypeId;
		const primary = await loadProvider(providerType);
		if (primary && (!primary.chatApis || primary.chatApis.includes(api as Api))) {
			return primary;
		}
	}

	const fallbackType = COMPATIBLE_API_LOADER[api];
	return fallbackType ? loadProvider(fallbackType) : undefined;
}

export async function runDreamSynthesizer(opts: {
	readonly serverHost: Host<PiRoamPrincipal>;
	readonly definitions: () => ReadonlyMap<KindName, TableItem<ModelDefinitionSource>>;
	readonly holdModelProvider: InterfaceHolder<typeof ModelProvider>;
	readonly choice: ModelChoice;
	readonly prompt: string;
	readonly dayIso: string;
	readonly timeStr: string;
	readonly signalsCount: number;
	readonly rawDigest: string;
}): Promise<DreamSynthesizeOutcome> {
	const signal = AbortSignal.timeout(DREAM_TIMEOUT_MS);
	const timedCtx = withAbortSignal(signal, BACKGROUND_CONTEXT);

	return opts.serverHost
		.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const kind = await things.kindOf({ thing: opts.choice.provider }, ctx);
			if (!kind) return { synthesizedMarkdown: null, spend: null };
			const providerName = (await things.nameOf({ thing: opts.choice.provider }, ctx)) ?? undefined;

			const defSource = opts.definitions().get(kind)?.value;
			const rawDef = await defSource?.definition(opts.choice.provider, opts.choice.model, ctx);
			if (!rawDef || typeof rawDef !== "object") return { synthesizedMarkdown: null, spend: null };

			const anyModel = rawDef as unknown as AnyModel;
			if (!isModelType(anyModel, "chat")) return { synthesizedMarkdown: null, spend: null };
			const chatModel = anyModel as Model<Api>;

			const providerRef = await opts.holdModelProvider({ workspace: pi, thing: opts.choice.provider }, ctx);
			let auth: RequestAuth | undefined;
			let boundHeaders: Readonly<Record<string, string>> | undefined;
			try {
				if (!providerRef.authorize) return { synthesizedMarkdown: null, spend: null };
				try {
					auth = await providerRef.authorize({}, ctx);
				} catch (err) {
					if (err instanceof PluginError && err.code === NEEDS_MODEL_CODE) {
						const wd = await ctx.get(WorkerDefinitions, { workspace: pi });
						try {
							if (wd.definition) {
								const bound = await wd.definition(
									{ provider: opts.choice.provider, model: opts.choice.model },
									ctx,
								);
								if (bound.kind === "bound") {
									const defObj = bound.definition as { headers?: Record<string, string> } | undefined;
									boundHeaders = defObj?.headers;
									auth = await providerRef.authorize(
										{ model: opts.choice.model, revision: bound.revision },
										ctx,
									);
								}
							}
						} finally {
							wd.release();
						}
					} else {
						throw err;
					}
				}
			} finally {
				providerRef.release();
			}

			if (!auth) return { synthesizedMarkdown: null, spend: null };

			const streamProvider = await resolveStreamProvider(kind, chatModel.api);
			if (!streamProvider) return { synthesizedMarkdown: null, spend: null };

			const sentModel: Model<Api> = {
				...chatModel,
				baseUrl: auth.auth.baseUrl ?? chatModel.baseUrl,
				provider: streamProvider.id,
			};
			const mergedHeaders = mergeHeaders(boundHeaders ?? chatModel.headers, auth.auth.headers);
			const systemPrompt = opts.prompt.trim() || DEFAULT_DREAM_PROMPT;
			const userPrompt = `Date: ${opts.dayIso} (${opts.timeStr} UTC)\nSignals collected: ${opts.signalsCount}\n\nRaw session activity:\n${opts.rawDigest}`;

			const clampedThinking =
				chatModel.reasoning && opts.choice.thinking !== "off"
					? clampThinkingLevel(chatModel, opts.choice.thinking)
					: "off";

			const result = await streamProvider
				.streamSimple(
					sentModel,
					normalizeContext({
						systemPrompt,
						messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
					}),
					{
						...(auth.auth.apiKey !== undefined ? { apiKey: auth.auth.apiKey } : {}),
						...(mergedHeaders !== undefined ? { headers: mergedHeaders } : {}),
						...(auth.env !== undefined ? { env: auth.env } : {}),
						maxTokens: Math.min(chatModel.maxTokens || MAX_DREAM_TOKENS, MAX_DREAM_TOKENS),
						...(clampedThinking !== "off" ? { reasoning: clampedThinking } : {}),
						signal,
					},
				)
				.result();

			const usage = result.usage;
			const computedCost = usage.cost.total > 0 ? usage.cost : calculateCost(sentModel, usage);
			const totalTokens =
				usage.totalTokens > 0
					? usage.totalTokens
					: Math.max(0, usage.input) +
						Math.max(0, usage.output) +
						Math.max(0, usage.cacheRead) +
						Math.max(0, usage.cacheWrite);

			const spend: DreamTokenSpend | null =
				totalTokens > 0 || computedCost.total > 0
					? {
							providerRef: opts.choice.provider,
							providerKind: kind,
							providerName,
							model: opts.choice.model,
							input: Math.max(0, Math.round(usage.input)),
							output: Math.max(0, Math.round(usage.output)),
							cacheRead: Math.max(0, Math.round(usage.cacheRead)),
							cacheWrite: Math.max(0, Math.round(usage.cacheWrite)),
							reasoning: Math.max(0, Math.round(usage.reasoning ?? 0)),
							total: Math.max(0, Math.round(totalTokens)),
							costUSD: Math.max(0, computedCost.total),
						}
					: null;

			const text =
				result.stopReason === "stop" || result.stopReason === "length" ? contentText(result.content).trim() : "";
			return {
				synthesizedMarkdown: text.length > 0 ? text : null,
				spend,
			};
		}, timedCtx)
		.catch(() => ({ synthesizedMarkdown: null, spend: null }));
}

export async function reportDreamUsageToLedger(
	serverHost: Host<PiRoamPrincipal>,
	counter: CumulativeDreamCounter,
): Promise<void> {
	await serverHost
		.root(async (ctx) => {
			const feed = await ctx.get(SessionUsageFeed, {}, { readyTimeout: 1_500 });
			try {
				await feed.report(
					{
						baseline: false,
						counters: [
							{
								id: counter.counterId,
								providerRef: counter.providerRef,
								...(counter.providerKind !== undefined ? { providerKind: counter.providerKind } : {}),
								...(counter.providerName !== undefined ? { providerName: counter.providerName } : {}),
								model: counter.model,
								latestAt: counter.updatedAtMs,
								usage: {
									cache_complete: true,
									input: counter.input,
									output: counter.output,
									cache_read: counter.cacheRead,
									cache_write: counter.cacheWrite,
									...(counter.reasoning > 0 ? { reasoning: counter.reasoning } : {}),
									total: counter.total,
									cost: counter.costUSD,
								},
							},
						],
					},
					ctx,
				);
			} finally {
				feed.release();
			}
		}, BACKGROUND_CONTEXT)
		.catch(() => {});
}
