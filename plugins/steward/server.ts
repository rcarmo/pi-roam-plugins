// Steward server facet: configuration on the thing, upstream catalog
// mirroring, provider-level whitelist enforcement, request authorization
// delegated to the upstream as the server principal (so a hidden upstream
// stays hidden), and the masking hook for Subscriptions.
import {
	type Admission,
	type AdmitSelf,
	allow,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	epochNow,
	forbidden,
	type Host,
	type IdOf,
	idOf,
	int,
	invalid,
	type JsonValue,
	method,
	NO_KIND,
	nul,
	obj,
	PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	RolePlaces,
	SessionId,
	type Static,
	str,
	ThingId,
	ThingPlace,
	ThingsList,
	union,
	until,
	type Watchable,
	Workspace,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	type ModelId,
	ModelInfo,
	ModelProvider,
	ModelProviderInfo,
	PromptCache,
	type ProviderId,
	type ProviderRows,
	type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";
import {
	type AssistantMessage,
	callerOfPrincipal,
	givesTo,
	normalizeContext,
	ServerRuntime,
	type SimpleStreamOptions,
	Things,
	type TranscriptContext,
	thingAs,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions, ModelRows, modelRows, setPromptCache } from "@earendil-works/pi-roam/v1/server/providers";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type MaskingEntry, StewardAccountAccess, StewardMasking } from "../../shared/steward-contract.ts";
import { SessionUsageFeed } from "../../shared/usage-contract.ts";
import { openNativeBroker } from "./broker.server.ts";
import { serveBrokerOwnership } from "./broker-ownership.server.ts";
import {
	type ContinuityScope,
	publicProviderTranscript,
	publicRouteBinding,
	StewardContinuity,
	StewardRetry,
} from "./continuity.ts";
import {
	type RouteDecision,
	RouteDecision as RouteDecisionSchema,
	StewardConfig as StewardConfigSchema,
	type StewardConfig as StewardConfigWire,
	StewardModels,
	StewardProxy,
} from "./contract.ts";
import { messages } from "./messages.ts";
import {
	AUTO_MODEL_ID,
	autoEnabled,
	EMPTY_CONFIG,
	exposedModels,
	isExposed,
	isRoutedModel,
	maskingOf,
	normalizeStewardConfig,
	offeredRoutedModels,
	STEWARD_KIND,
	STEWARD_THING_ENV,
	type StewardConfig,
} from "./model.ts";
import { stewardPlugin } from "./plugin.ts";
import { projectAutoDefinition, projectStewardDefinition, StewardStreamProjection } from "./projection.ts";
import {
	MAX_ACTIVE_PER_SESSION,
	MAX_ACTIVE_REQUESTS,
	MAX_RETAINED_REQUESTS,
	ProxyStore,
	sanitizeOptions,
} from "./proxy.ts";
import {
	assessComplexity,
	classifierPrompt,
	decideRoute,
	routeDecisionRecord,
	routeSessionKey,
	tierOrderingForConfig,
} from "./router.ts";
import { readStewardTranscript, type StewardTranscript, transcriptToolCount } from "./transcript.ts";
import {
	InvalidStewardWire,
	invalidWireError,
	projectUsage,
	retryWireError,
	type StewardWireEvent,
	stewardWireError,
} from "./wire.ts";

// Delegation never appears in the public StewardConfig. It is committed with
// that config in the same thing-value transaction. Only v2 and later have approval records.
const delegationFields = {
	person: PersonId,
	steward: ThingId,
	stewardHome: WorkspaceId,
	upstream: ThingId,
	upstreamHome: WorkspaceId,
	upstreamKind: str(),
	revision: int({ min: 0 }),
};
const Delegation = obj(delegationFields);
type Delegation = Static<typeof Delegation>;
const StoredConfig = obj({ config: StewardConfigSchema, delegation: union([Delegation, nul()]) });
const ConfigValue = stewardPlugin.thingValue(StewardModels, "config", {
	version: 3,
	schema: StoredConfig,
	empty: { config: EMPTY_CONFIG as StewardConfigWire, delegation: null },
	migrate: (old, from) => {
		if (from !== 2) return { config: normalizeStewardConfig(old) as StewardConfigWire, delegation: null };
		// v2 already stored the config and its approval together. Do not renew
		// it here: live permission and home checks still apply before use.
		const previous = old as Static<typeof StoredConfig>;
		const config = normalizeStewardConfig(previous.config) as StewardConfigWire;
		const grant = previous.delegation;
		return {
			config,
			delegation:
				grant?.revision === config.revision &&
				grant.upstream === config.upstream &&
				grant.upstreamKind === config.upstreamKind
					? grant
					: null,
		};
	},
});
const DecisionValue = stewardPlugin.thingValue(StewardModels, "last-decision", {
	version: 1,
	schema: RouteDecisionSchema,
	empty: { at: 0 as never, chosen: "", routerModel: "", tier: "", reason: "", fallback: false },
});
const PromptCacheValue = stewardPlugin.thingValue(StewardModels, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

const refused = (message: ReturnType<typeof messages.message>) =>
	new PluginError(stewardPlugin.id("refused"), "Steward request refused", { message });

type Snapshot = {
	readonly info: ModelProviderInfo | null;
	readonly models: readonly import("@earendil-works/pi-roam/v1/providers").ModelInfo[];
	readonly missing: boolean;
	readonly upstream: string;
	readonly fetchedAt: number;
};
const NO_SNAPSHOT: Snapshot = { info: null, models: [], missing: false, upstream: "", fetchedAt: 0 };

// Chord lists can only follow an ordered member on a reference, never this
// object's own ordered source. One local object owns the snapshot per Thing.
const StewardOffered = stewardPlugin.local("offered-models", {
	version: 1,
	params: { thing: str<IdOf<typeof StewardModels>>() },
	members: {
		snapshot: obj({
			info: union([ModelProviderInfo, nul()]),
			models: arr(ModelInfo),
			missing: bool(),
			upstream: str(),
			fetchedAt: int({ min: 0 }),
		}),
		rows: ModelRows,
		refresh: method(obj({})),
	},
});

const RequestGrant = stewardPlugin.local("request-grant", {
	version: 1,
	params: { ...delegationFields, session: SessionId },
	members: { allowed: bool() },
});

type MetaEntry = {
	readonly thing: string;
	workspace: () => WorkspaceId | undefined;
	config: () => StewardConfig;
	delegation: () => Delegation | null;
	snapshot: () => Snapshot;
	refresh: (ctx: Context) => Promise<void>;
	verifyDelegation: (config: StewardConfig, ctx: Context) => Promise<void>;
	recordDecision: (decision: RouteDecision, ctx: Context) => Promise<void>;
};
const registry = new Map<string, MetaEntry>();
let serverHost: Host<PiRoamPrincipal> | undefined;
let definitions: ReadonlyMap<
	string,
	{ value: { definition: (p: ProviderId, m: ModelId, ctx: Ctx<PiRoamPrincipal>) => Promise<JsonValue | undefined> } }
> = new Map();
let holdProvider: ReturnType<typeof thingAs<typeof ModelProvider>> | undefined;

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

function statusOf(config: StewardConfig, snap: Snapshot) {
	if (!config.upstream) return { state: "unconfigured" as const, exposed: 0, masked: 0, unavailable: 0 };
	if (snap.missing)
		return { state: "upstreamMissing" as const, exposed: 0, masked: 0, unavailable: config.whitelist.length };
	const masking = maskingOf(config, snap.upstream === config.upstream ? snap.models : undefined);
	return {
		state: config.whitelist.length === 0 ? ("empty" as const) : ("ready" as const),
		exposed: masking.exposed.length,
		masked: masking.masked.length,
		unavailable: masking.unavailable.length,
	};
}

// Check only a person's authority at the provider's actual home, never at a
// session or a descendant where a wider inherited answer could be misleading.
async function grantAtHomes(
	steward: ThingId,
	upstream: ThingId,
	person: Static<typeof PersonId>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Omit<Delegation, "revision">> {
	const homeOf = async (thing: ThingId) => {
		const place = await ctx.get(ThingPlace, { thing });
		const home = await valueOnce(place.workspace, ctx);
		if (!home) throw refused(messages.message("refusedMissing"));
		return home;
	};
	const [stewardHome, upstreamHome] = await Promise.all([homeOf(steward), homeOf(upstream)]);
	const things = await ctx.get(Things, {});
	const callerKey = callerKeyOf({ kind: "person", person });
	const [provider, owner, home] = await Promise.all([
		things.answerOf({ workspace: upstreamHome, thing: upstream, callerKey }, ctx),
		things.answerOf({ workspace: stewardHome, thing: steward, callerKey }, ctx),
		things.answerOf({ workspace: upstreamHome, thing: upstreamHome, callerKey }, ctx),
	]);
	if (
		!provider ||
		provider.implements !== ModelProvider.name ||
		provider.kind === STEWARD_KIND ||
		!provider.ticks.includes("manage") ||
		!home?.ticks.includes("share") ||
		!home.makes?.includes(SessionWorkspace.name) ||
		!owner ||
		owner.kind !== StewardModels.name ||
		!owner.ticks.includes("configure")
	)
		throw refused(messages.message("refusedMissing"));
	// Close moves during the answer reads as far as the public API permits.
	const [stewardAgain, upstreamAgain] = await Promise.all([homeOf(steward), homeOf(upstream)]);
	if (stewardAgain !== stewardHome || upstreamAgain !== upstreamHome)
		throw refused(messages.message("refusedChanged"));
	return { person, steward, stewardHome, upstream, upstreamHome, upstreamKind: provider.kind };
}

async function checkGrant(
	entry: MetaEntry,
	expected: StewardConfig,
	grant: Delegation | null,
	ctx: Context,
): Promise<void> {
	if (
		!serverHost ||
		!grant ||
		grant.steward !== entry.thing ||
		grant.upstream !== expected.upstream ||
		grant.upstreamKind !== expected.upstreamKind ||
		grant.revision !== expected.revision
	)
		throw refused(messages.message("refusedMissing"));
	const now = await serverHost.root((root) => grantAtHomes(grant.steward, grant.upstream, grant.person, root), ctx);
	const current = entry.config();
	if (
		now.stewardHome !== grant.stewardHome ||
		now.upstreamHome !== grant.upstreamHome ||
		now.upstreamKind !== grant.upstreamKind ||
		registry.get(entry.thing) !== entry ||
		current.revision !== expected.revision ||
		current.upstream !== expected.upstream
	)
		throw refused(messages.message("refusedChanged"));
}

async function fetchSnapshot(config: StewardConfig, ctx: Ctx<PiRoamPrincipal>): Promise<Snapshot> {
	if (!config.upstream || !holdProvider) return NO_SNAPSHOT;
	try {
		const place = await ctx.get(ThingPlace, { thing: config.upstream as ThingId });
		const home = await valueOnce(place.workspace, ctx);
		if (!home) throw refused(messages.message("refusedMissing"));
		const ref = await holdProvider({ workspace: home, thing: config.upstream as ProviderId }, ctx);
		try {
			const [info, models] = await Promise.all([valueOnce(ref.info, ctx), valueOnce(ref.models, ctx)]);
			return { info, models: models.rows, missing: false, upstream: config.upstream, fetchedAt: Date.now() };
		} finally {
			ref.release();
		}
	} catch {
		return { info: null, models: [], missing: true, upstream: config.upstream, fetchedAt: Date.now() };
	}
}

async function upstreamDefinition(
	config: StewardConfig,
	model: ModelId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<JsonValue | undefined> {
	const source = definitions.get(config.upstreamKind)?.value;
	if (!source || !config.upstream) return undefined;
	return source.definition(config.upstream as ProviderId, model, ctx).catch(() => undefined);
}

function checkConfigured(config: StewardConfig): void {
	if (!config.upstream) throw refused(messages.message("refusedUnconfigured"));
	if (config.upstreamKind === STEWARD_KIND) throw refused(messages.message("refusedLoop"));
}

function checkRequested(config: StewardConfig, model?: ModelId): void {
	checkConfigured(config);
	if (model === AUTO_MODEL_ID) {
		if (!autoEnabled(config)) throw refused(messages.message("refusedAuto"));
		return;
	}
	if (model === undefined && autoEnabled(config)) return; // the worker's credential-free marker
	if (config.whitelist.length === 0) throw refused(messages.message("refusedEmpty"));
	if (model !== undefined && !isExposed(config, model))
		throw refused(messages.message("refusedNotWhitelisted", model));
}

function upstreamModelsFor(config: StewardConfig, snapshot: Snapshot): readonly ModelInfo[] {
	return !snapshot.missing && snapshot.upstream === config.upstream ? snapshot.models : [];
}

function checkOfferedAuto(config: StewardConfig, snapshot: Snapshot, model?: ModelId): void {
	if (model === AUTO_MODEL_ID && offeredRoutedModels(config, upstreamModelsFor(config, snapshot)).length === 0)
		throw refused(messages.message("refusedAuto"));
}

const NOT_USING: Admission<never> = deny("steward: not an agent that may use a steward");
function admitUsing(
	params: { meta: string },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "agent") return constant(NOT_USING);
	return self.derive([givesTo(self, caller.session, caller)], ([answers]) => {
		const answer = Object.hasOwn(answers, params.meta) ? answers[params.meta] : undefined;
		return answer?.kind === StewardModels.name && answer.ticks.includes("use") ? allow({}) : NOT_USING;
	});
}

async function listWorkspaces(ctx: Ctx<PiRoamPrincipal>): Promise<WorkspaceId[]> {
	const ids = new Set<WorkspaceId>();
	try {
		const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		const info = await valueOnce(root.info, ctx);
		if (info.workspace) ids.add(info.workspace);
	} catch {
		// The caller may not be admitted to the Pi workspace. List the places they can reach below.
	}
	try {
		const places = await ctx.get(RolePlaces, {
			under: PI_WORKSPACE,
			kind: "",
			containers: true,
			makes: "",
			activity: false,
		});
		for (const row of (await valueOnce(places.list, ctx)).rows) if (row.workspace) ids.add(row.workspace);
	} catch {
		// If the caller cannot list role places, keep any Pi workspace discovered above.
	}
	return [...ids];
}

async function candidates(
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ rows: ProviderRows[]; kinds: { provider: ProviderId; kind: string }[] }> {
	if (ctx.principal?.kind !== "person") throw forbidden("steward: sign-in required");
	const rows: ProviderRows[] = [];
	const kinds: { provider: ProviderId; kind: string }[] = [];
	const seen = new Set<string>();
	for (const workspace of await listWorkspaces(ctx)) {
		const at = await ctx.get(Workspace, { workspace }).catch(() => null);
		if (!at) continue;
		let eligible = false;
		try {
			eligible =
				at.granted.has("share") && !!at.makes && (await valueOnce(at.makes, ctx)).includes(SessionWorkspace.name);
		} finally {
			at.release();
		}
		if (!eligible) continue;
		const things = await ctx.get(ThingsList, { workspace, kind: NO_KIND, from: "here" }).catch(() => null);
		if (!things) continue;
		const listed = await valueOnce(things.list, ctx).catch(() => null);
		if (!listed) continue;
		for (const row of listed.rows) {
			if (!row.letIn || row.hidden || !row.ticks.includes("manage")) continue;
			if (row.kind === STEWARD_KIND) continue;
			const provider = idOf(ModelProvider, row);
			if (!provider || seen.has(provider)) continue;
			seen.add(provider);
			kinds.push({ provider, kind: row.kind });
			if (!holdProvider) continue;
			const ref = await holdProvider({ workspace, thing: provider }, ctx).catch(() => null);
			if (!ref) continue;
			try {
				const [info, models] = await Promise.all([
					valueOnce(ref.info, ctx).catch(() => null),
					valueOnce(ref.models, ctx).catch(() => null),
				]);
				if (!models) continue;
				rows.push({
					provider,
					name: row.name.trim() || info?.providerName || provider,
					providerName: info?.providerName ?? row.name,
					models: [...models.rows],
				});
			} finally {
				ref.release();
			}
		}
	}
	return { rows, kinds };
}

// --- Server-side request proxy -------------------------------------------------
// The upstream call runs here, in the server facet, with auth fetched as the
// server principal. The worker only ever receives stream events (snapshotted,
// secret-redacted). Auto routing and the classifier call also run here, so
// the classifier model id stays private; the answering model is attributed.
const proxyStore = new ProxyStore();
const continuity = new StewardContinuity();
const sticky = new Map<string, { sessionKey: string; chosen: string }>();
const routerCounters = new Map<
	string,
	{ input: number; output: number; cacheRead: number; cacheWrite: number; total: number; cost: number }
>();
const ROUTER_TIMEOUT_MS = 8_000;

function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
	map.delete(key);
	map.set(key, value);
	while (map.size > max) map.delete(map.keys().next().value as K);
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => (block !== null && typeof block === "object" && "text" in block ? String(block.text ?? "") : ""))
		.join("");
}

type ContextShape = StewardTranscript;

async function reportRouterUsage(meta: string, message: AssistantMessage, ctx: Context) {
	const key = `steward-router:${meta}`;
	const prev = routerCounters.get(key) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 };
	const usage = projectUsage(message.usage);
	const next = {
		input: prev.input + usage.input,
		output: prev.output + usage.output,
		cacheRead: prev.cacheRead + usage.cacheRead,
		cacheWrite: prev.cacheWrite + usage.cacheWrite,
		total: prev.total + usage.totalTokens,
		cost: prev.cost + usage.cost.total,
	};
	boundedSet(routerCounters, key, next, 256);
	if (!serverHost) return;
	// Worker-accessible Usage aggregates include the server bucket. Keep the
	// actual upstream and classifier model IDs out of the report entirely.
	await serverHost
		.root(async (root) => {
			const feed = await root.get(SessionUsageFeed, {}, { readyTimeout: 1_500 });
			await feed.report(
				{
					counters: [
						{
							id: key,
							providerRef: "rcarmo.steward.auto-classifier",
							providerKind: "rcarmo.steward",
							model: "auto-classifier",
							latestAt: Date.now(),
							usage: {
								cache_complete: true,
								input: next.input,
								output: next.output,
								cache_read: next.cacheRead,
								cache_write: next.cacheWrite,
								total: next.total,
								cost: next.cost,
							},
						},
					],
				},
				root,
			);
		}, ctx)
		.catch(() => {});
}

/** Invoke the installed provider through a private, server-local native worker. */
async function callUpstream<T>(
	entry: MetaEntry,
	config: StewardConfig,
	model: ModelId,
	context: TranscriptContext,
	options: SimpleStreamOptions,
	ctx: Context,
	call: { session: string; requestedModel: string; pin?: ContinuityScope } | undefined,
	consume: (stream: AsyncIterable<unknown>, secrets: readonly string[], scope?: ContinuityScope) => Promise<T>,
): Promise<T> {
	const host = serverHost;
	if (!host) throw refused(messages.message("refusedMissing"));
	const { signal, ...settings } = options;
	const requestContext = signal ? withAbortSignal(signal, ctx) : ctx;
	return host.root(async (root) => {
		const verify = () => entry.verifyDelegation(config, root);
		await verify();
		const grant = entry.delegation();
		if (!grant || grant.revision !== config.revision) throw refused(messages.message("refusedMissing"));

		// This fingerprints public route input only. It never authorizes reuse of
		// account-specific response IDs, thought signatures or continuation state.
		let scope: ContinuityScope | undefined;
		if (call) {
			const definition = await upstreamDefinition(config, model, root);
			await verify();
			if (
				!definition ||
				typeof definition !== "object" ||
				Array.isArray(definition) ||
				typeof definition.api !== "string" ||
				definition.id !== model
			)
				throw refused(messages.message("refusedMissing"));
			const binding = publicRouteBinding(definition);
			if (!binding) throw refused(messages.message("refusedTooLarge"));
			scope = {
				session: call.session,
				requestedModel: call.requestedModel,
				steward: entry.thing,
				revision: config.revision,
				upstream: config.upstream,
				api: definition.api,
				provider: config.providerType,
				model,
				binding,
			};
			if (call.pin) continuity.assertBinding(call.pin, scope);
		}
		const secrets: string[] = [];
		const broker = await openNativeBroker(
			{
				home: grant.upstreamHome,
				person: grant.person,
				provider: grant.upstream as ProviderId,
				model,
				context: call ? publicProviderTranscript(context) : context,
				options: settings,
			},
			root,
			{
				host,
				verify,
				signal,
				onSecrets: (values) => {
					for (const value of values) {
						if (secrets.includes(value)) continue;
						if (secrets.length >= 512) throw refused(messages.message("refusedTooLarge"));
						secrets.push(value);
					}
				},
			},
		);
		try {
			return await consume(broker.events, secrets, scope);
		} finally {
			await broker.close();
		}
	}, requestContext);
}

async function chooseModel(
	entry: MetaEntry,
	meta: string,
	session: string,
	config: StewardConfig,
	model: ModelId,
	context: ContextShape,
	signal: AbortSignal,
	ctx: Context,
): Promise<{ model: ModelId; pin?: ContinuityScope }> {
	const pin = continuity.lookup(
		{ session, steward: meta, revision: config.revision, upstream: config.upstream },
		model,
		context,
		model === AUTO_MODEL_ID,
	);
	if (model !== AUTO_MODEL_ID) {
		if (pin && (pin.model !== model || !isExposed(config, model))) throw new StewardRetry();
		checkRequested(config, model);
		return { model, ...(pin ? { pin } : {}) };
	}
	checkRequested(config, model);
	await entry.refresh(ctx).catch(() => {});
	const models = upstreamModelsFor(config, entry.snapshot());
	if (pin) {
		const pinned = pin.model as ModelId;
		if (!isRoutedModel(config, pinned) || !models.some((info) => info.model === pinned)) throw new StewardRetry();
		return { model: pinned, pin };
	}
	const tiers = tierOrderingForConfig(config, models, { requireOffered: true });
	if (tiers.length === 0) throw refused(messages.message("refusedAuto"));
	const lastUser = [...context.messages].reverse().find((m) => m.role === "user");
	const attachmentCount = Array.isArray(lastUser?.content)
		? lastUser.content.filter(
				(block) => block !== null && typeof block === "object" && "type" in block && block.type === "image",
			).length
		: 0;
	const features = {
		text: lastUser ? textOf(lastUser.content) : "",
		messageCount: context.messages.length,
		toolCount: transcriptToolCount(context),
		attachmentCount,
		estimatedTokens: Math.ceil(context.messages.reduce((sum, m) => sum + textOf(m.content).length, 0) / 4),
	};
	const assessment = assessComplexity(features);
	const sessionKey = routeSessionKey({ meta, session, tiers, revision: config.revision });
	const stickyPrevious = sticky.get(sessionKey);
	const uncertain = assessment.score >= 0.3 && !(stickyPrevious && assessment.tier !== "most");
	let classifierReply: string | null | undefined;
	let classifierFailed = false;
	if (config.routerModel && uncertain && tiers.length > 1) {
		try {
			if (!models.some((info) => info.model === config.routerModel)) throw new Error("classifier unavailable");
			const prompt = classifierPrompt({ tiers, features, heuristic: assessment });
			const routerSignal = AbortSignal.any([AbortSignal.timeout(ROUTER_TIMEOUT_MS), signal]);
			const reply = await callUpstream(
				entry,
				config,
				config.routerModel as ModelId,
				normalizeContext({
					systemPrompt: prompt.system,
					messages: [{ role: "user", content: prompt.user, timestamp: Date.now() }],
				}),
				{ temperature: 0, maxTokens: 8, signal: routerSignal },
				ctx,
				undefined,
				async (stream) => {
					let result: AssistantMessage | undefined;
					for await (const event of stream) {
						const e = event as { type?: string; message?: AssistantMessage };
						if (e.type === "done" && e.message) result = e.message;
						if (e.type === "error") throw new Error("router failed");
					}
					if (!result) throw new Error("router failed");
					return result;
				},
			);
			void reportRouterUsage(meta, reply, ctx);
			if (reply.stopReason === "error" || reply.stopReason === "aborted")
				throw new Error(reply.errorMessage ?? "router failed");
			classifierReply = textOf(reply.content);
		} catch {
			classifierFailed = true;
			classifierReply = null;
		}
	}
	if (signal.aborted) throw refused(messages.message("refusedMissing"));
	const choice = decideRoute({
		tiers,
		features,
		classifierReply,
		classifierFailed,
		fallbackModel: config.fallbackModel,
		sticky: true,
		previous: sticky.get(sessionKey),
		sessionKey,
	});
	if (!choice.chosen) throw refused(messages.message("refusedEmpty"));
	if (!choice.fallback) boundedSet(sticky, sessionKey, { sessionKey, chosen: choice.chosen }, 512);
	const decision = routeDecisionRecord(choice, {
		at: Date.now(),
		routerModel: classifierReply !== undefined || classifierFailed ? config.routerModel : "",
	});
	await entry.recordDecision(decision, ctx).catch(() => {});
	return { model: choice.chosen };
}

async function runProxied(
	entry: MetaEntry,
	meta: string,
	session: SessionId,
	config: StewardConfig,
	model: ModelId,
	context: ContextShape,
	options: Record<string, unknown>,
	request: ReturnType<ProxyStore["create"]>,
	parent: Context,
): Promise<void> {
	const ctx = withAbortSignal(request.controller.signal, parent);
	const watchLife = new AbortController();
	let watch: Reference<typeof RequestGrant> | undefined;
	const revoke = () => {
		continuity.discard(meta, session);
		proxyStore.fail(request, stewardWireError(true));
	};
	try {
		const delegation = entry.delegation();
		if (!serverHost || !delegation || delegation.revision !== config.revision)
			throw refused(messages.message("refusedMissing"));
		watch = await serverHost.get(RequestGrant, { ...delegation, session }, ctx);
		if (!watch.allowed.value) throw refused(messages.message("refusedMissing"));
		const watching = withAbortSignal(AbortSignal.any([ctx.abortSignal!, watchLife.signal]), ctx);
		void until(watch.allowed, (allowed) => !allowed, watching).then(revoke, () => {
			if (!watching.abortSignal?.aborted) revoke();
		});
		const verify = async () => {
			try {
				await entry.verifyDelegation(config, ctx);
			} catch (error) {
				continuity.discard(meta, session);
				throw error;
			}
		};
		await verify();
		const { model: chosen, pin } = await chooseModel(
			entry,
			meta,
			session,
			config,
			model,
			context,
			request.controller.signal,
			ctx,
		);
		await verify();
		// Re-check against the freshest config before dispatch (TOCTOU).
		const fresh = entry.config();
		if (fresh.revision !== config.revision || fresh.upstream !== config.upstream)
			throw refused(messages.message("refusedChanged"));
		if (model === AUTO_MODEL_ID) {
			if (
				!isRoutedModel(fresh, chosen) ||
				!upstreamModelsFor(fresh, entry.snapshot()).some((info) => info.model === chosen)
			) {
				if (pin) throw new StewardRetry();
				throw refused(messages.message("refusedAuto"));
			}
		} else checkRequested(fresh, chosen);
		// Restrict selection, not the contents of an allowed model's reply or tool arguments.
		const terminal = await callUpstream(
			entry,
			fresh,
			chosen,
			context as TranscriptContext,
			{ ...options, signal: request.controller.signal } as SimpleStreamOptions,
			ctx,
			{ session, requestedModel: model, ...(pin ? { pin } : {}) },
			async (stream, secrets, scope) => {
				if (!scope) throw refused(messages.message("refusedMissing"));
				let done: Extract<StewardWireEvent, { type: "done" }> | undefined;
				const projection = new StewardStreamProjection({
					secrets,
					capture: (guard) => continuity.capture(scope, guard),
				});
				for await (const event of stream) {
					if (request.controller.signal.aborted) return;
					projection.addSecrets(secrets);
					for (const safe of projection.accept(event)) {
						if (safe.type === "error") {
							proxyStore.fail(request, safe);
							return;
						}
						if (safe.type === "done") {
							done = safe;
							continue;
						}
						// Bind the approved choice to this one stream, never the latest router decision.
						const outgoing =
							safe.type === "start" && model === AUTO_MODEL_ID ? { ...safe, routedTo: chosen } : safe;
						if (!proxyStore.push(request, outgoing)) {
							proxyStore.fail(request, stewardWireError(false));
							return;
						}
					}
				}
				if (!done) throw new Error("upstream stream ended");
				return done;
			},
		);
		// Confirm success only after the native broker has settled and closed.
		if (terminal) {
			await verify();
			if (!proxyStore.push(request, terminal)) proxyStore.fail(request, stewardWireError(false));
		}
	} catch (error) {
		proxyStore.fail(
			request,
			request.controller.signal.aborted
				? stewardWireError(true)
				: error instanceof StewardRetry
					? retryWireError()
					: error instanceof InvalidStewardWire
						? invalidWireError()
						: stewardWireError(false),
		);
	} finally {
		watchLife.abort();
		watch?.release();
		proxyStore.finish(request);
	}
}

function maskingEntries(): MaskingEntry[] {
	return [...registry.values()].map((entry) => {
		const config = entry.config();
		const snap = entry.snapshot();
		const masking = maskingOf(
			config,
			snap.missing || !config.upstream || snap.upstream !== config.upstream ? undefined : snap.models,
		);
		return {
			meta: entry.thing,
			workspace: entry.workspace() ?? ("" as WorkspaceId),
			upstream: config.upstream,
			upstreamName: config.upstreamName,
			providerType: config.providerType,
			exposed: masking.exposed,
			masked: masking.masked,
			unavailable: masking.unavailable,
			revision: config.revision,
			updatedAt: config.updatedAt as never,
			state: statusOf(config, snap).state,
		};
	});
}

export default defineFacet((host, self) => {
	serveBrokerOwnership(host);
	contribute(host, stewardPlugin.id("deps"), (depSelf) => {
		const runtime = depSelf.registry(ServerRuntime);
		const defs = depSelf.registry(ModelDefinitions);
		holdProvider = thingAs(depSelf, ModelProvider);
		depSelf.on(defs, ({ value }) => {
			definitions = value as never;
		});
		depSelf.open(
			async () => {
				serverHost = runtime.value.host;
				definitions = defs.value as never;
				const sweep = setInterval(() => {
					proxyStore.sweep();
					continuity.sweep();
				}, 30_000);
				sweep.unref?.();
				return sweep;
			},
			async (sweep) => {
				clearInterval(sweep);
				serverHost = undefined;
				definitions = new Map();
				proxyStore.close();
				continuity.close();
				sticky.clear();
				routerCounters.clear();
			},
		);
	});

	host.serve(RequestGrant, (grant, part) => {
		const person = { kind: "person", person: grant.person } as const;
		const upstreamGrants = givesTo(part, grant.upstreamHome, person);
		const stewardGrants = givesTo(part, grant.stewardHome, person);
		const callerGrants = givesTo(part, grant.session, { kind: "agent", session: grant.session });
		const upstreamPlace = part.get(ThingPlace, { thing: grant.upstream }).workspace;
		const stewardPlace = part.get(ThingPlace, { thing: grant.steward }).workspace;
		const stored = ConfigValue.at(part, grant.steward as IdOf<typeof StewardModels>).value;
		return {
			allowed: part.derive(
				[upstreamGrants, stewardGrants, callerGrants, upstreamPlace, stewardPlace, stored],
				([upstream, steward, caller, providerHome, home, value]) => {
					const now = value.delegation;
					return (
						!!now &&
						now.person === grant.person &&
						now.upstream === grant.upstream &&
						now.revision === grant.revision &&
						value.config.revision === grant.revision &&
						providerHome === grant.upstreamHome &&
						home === grant.stewardHome &&
						upstream[grant.upstreamHome]?.ticks.includes("share") === true &&
						upstream[grant.upstreamHome]?.makes?.includes(SessionWorkspace.name) === true &&
						upstream[grant.upstream]?.kind === grant.upstreamKind &&
						upstream[grant.upstream]?.ticks.includes("manage") === true &&
						steward[grant.steward]?.ticks.includes("configure") === true &&
						caller[grant.steward]?.ticks.includes("use") === true
					);
				},
			),
		};
	});

	host.serve(
		StewardProxy,
		({ meta }, principal, _admitted, _svcSelf) => {
			const caller = callerOfPrincipal(principal);
			const session = caller.kind === "agent" ? caller.session : undefined;
			return {
				start: async ({ model, context, options }, _ctx) => {
					const entry = registry.get(meta);
					if (!entry || !session) throw refused(messages.message("refusedMissing"));
					let shape: StewardTranscript;
					try {
						shape = readStewardTranscript(context);
					} catch {
						throw invalid("args", "Steward: invalid public transcript");
					}
					// Fail fast on a model this steward does not expose (masked and
					// nonexistent are indistinguishable), before any upstream work.
					const config = entry.config();
					checkRequested(config, model);
					checkOfferedAuto(config, entry.snapshot(), model);
					proxyStore.sweep();
					if (
						proxyStore.size >= MAX_RETAINED_REQUESTS ||
						proxyStore.activeTotal() >= MAX_ACTIVE_REQUESTS ||
						proxyStore.activeFor(session) >= MAX_ACTIVE_PER_SESSION
					)
						throw refused(messages.message("refusedBusy"));
					const requestId = crypto.randomUUID();
					const request = proxyStore.create(requestId, meta, session, Date.now(), config.revision);
					void runProxied(
						entry,
						meta,
						session,
						config,
						model,
						shape,
						sanitizeOptions(options),
						request,
						BACKGROUND_CONTEXT,
					);
					return { requestId };
				},
				events: async ({ requestId, cursor }, ctx) => {
					const request = session ? proxyStore.get(requestId, meta, session) : undefined;
					if (!request || !session) throw refused(messages.message("refusedMissing"));
					const verify = async () => {
						const entry = registry.get(meta);
						const grant = entry?.delegation();
						if (!serverHost || !grant || grant.revision !== request.revision)
							throw refused(messages.message("refusedMissing"));
						const permitted = await serverHost.root(async (root) => {
							const access = await root.get(RequestGrant, { ...grant, session });
							try {
								return access.allowed.value;
							} finally {
								access.release();
							}
						}, ctx);
						if (!permitted) throw refused(messages.message("refusedMissing"));
					};
					try {
						await verify();
						const page = await proxyStore.poll(request, cursor);
						await verify();
						return page;
					} catch (error) {
						proxyStore.drop(request);
						throw error;
					}
				},
				cancel: async ({ requestId }) => {
					const request = session ? proxyStore.get(requestId, meta, session) : undefined;
					if (!request || request.done) return { cancelled: false };
					proxyStore.fail(request, stewardWireError(true));
					return { cancelled: true };
				},
			};
		},
		{ admit: admitUsing },
	);

	// A ready masking snapshot describes the catalogue, not the current grant.
	host.serve(
		StewardAccountAccess,
		() => ({
			verify: async ({ meta, workspace, upstream, revision }, ctx) => {
				const entry = registry.get(meta);
				if (!entry || entry.workspace() !== workspace) return {};
				const config = entry.config();
				if (config.upstream !== upstream || config.revision !== revision) return {};
				await entry.verifyDelegation(config, ctx);
				const grant = entry.delegation();
				const status = statusOf(config, entry.snapshot());
				if (
					!grant ||
					grant.revision !== revision ||
					grant.upstream !== upstream ||
					grant.stewardHome !== workspace ||
					status.state !== "ready" ||
					!status.exposed
				)
					return {};
				return { upstreamHome: grant.upstreamHome };
			},
		}),
		{
			admit: (_params, principal) =>
				principal?.kind === "server" ? constant(allow({})) : constant(deny("steward: server code only")),
		},
	);

	host.serve(
		StewardMasking,
		(_params, _principal, _admitted, svcSelf) => {
			const entries = svcSelf.writable<MaskingEntry[]>([]);
			svcSelf.onLive(async (ctx) => {
				const timer = setInterval(() => entries.set(maskingEntries()), 15_000);
				entries.set(maskingEntries());
				try {
					await new Promise<void>((done) =>
						ctx.abortSignal?.addEventListener("abort", () => done(), { once: true }),
					);
				} finally {
					clearInterval(timer);
				}
			});
			return {
				entries: svcSelf.derive([entries], ([value]) => value),
				list: async ({ workspace }) => ({
					entries: maskingEntries().filter((e) => workspace === undefined || e.workspace === workspace),
				}),
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "server" ? constant(allow({})) : constant(deny("steward: server code only")),
		},
	);

	// The local ordered member is shared by all holders of one Steward. Its
	// watch and timer end with the local object; config changes wake a refresh.
	host.serve(StewardOffered, ({ thing }, rowSelf) => {
		const configValue = ConfigValue.at(rowSelf, thing);
		const decisionValue = DecisionValue.at(rowSelf, thing);
		const place = rowSelf.get(ThingPlace, { thing });
		const snap = rowSelf.writable<Snapshot>(NO_SNAPSHOT);
		let sequence = 0;
		const refresh = async (ctx: Context) => {
			if (!serverHost) return;
			const seq = ++sequence;
			const cfg = normalizeStewardConfig(configValue.value.value.config);
			let next = NO_SNAPSHOT;
			try {
				await entry.verifyDelegation(cfg, ctx);
				next = await serverHost.root((root) => fetchSnapshot(cfg, root), ctx);
				await entry.verifyDelegation(cfg, ctx);
			} catch {
				next = NO_SNAPSHOT;
			}
			const current = normalizeStewardConfig(configValue.value.value.config);
			if (
				!ctx.abortSignal?.aborted &&
				seq === sequence &&
				current.upstream === cfg.upstream &&
				current.revision === cfg.revision
			)
				snap.set(next);
		};
		// One registration per local object's lifetime, not per principal or workspace
		// hold. The ThingPlace reference follows the Thing when it moves.
		const entry: MetaEntry = {
			thing,
			workspace: () => place.workspace.value || undefined,
			config: () => normalizeStewardConfig(configValue.value.value.config),
			delegation: () => configValue.value.value.delegation,
			snapshot: () => snap.value,
			refresh,
			verifyDelegation: (cfg, ctx) => checkGrant(entry, cfg, configValue.value.value.delegation, ctx),
			recordDecision: async (decision, ctx) => {
				await decisionValue.update(
					(current) => (decision.at >= (current?.at ?? 0) ? decision : current),
					ctx as Ctx<PiRoamPrincipal>,
				);
			},
		};
		rowSelf.open(
			async () => {
				registry.set(thing, entry);
				return entry;
			},
			async (registered) => {
				if (registry.get(thing) === registered) registry.delete(thing);
			},
		);
		rowSelf.on(configValue.value, async (_change, ctx) => {
			await refresh(ctx);
		});
		rowSelf.onLive(async (ctx) => {
			await refresh(ctx);
			const timer = setInterval(() => void refresh(ctx).catch(() => {}), 60_000);
			try {
				if (!ctx.abortSignal?.aborted)
					await new Promise<void>((done) =>
						ctx.abortSignal?.addEventListener("abort", () => done(), { once: true }),
					);
			} finally {
				clearInterval(timer);
			}
		});
		const models = rowSelf.derive([snap, configValue.value], ([snapshot, value]): ModelInfo[] => {
			const cfg = normalizeStewardConfig(value.config);
			if (!cfg.upstreamKind || cfg.upstreamKind === STEWARD_KIND || snapshot.upstream !== cfg.upstream) return [];
			const upstreamModels = upstreamModelsFor(cfg, snapshot);
			const exposed = exposedModels(cfg, upstreamModels);
			const routed = offeredRoutedModels(cfg, upstreamModels);
			if (routed.length > 0) {
				const least = cfg.order.map((id) => routed.find((m) => m.model === id)).find(Boolean) ?? routed[0]!;
				// SDK 1.10's native ModelInfo has no thinkingLevels member.
				const thinkingLevels = Array.isArray(least.thinkingLevels)
					? least.thinkingLevels.filter((level) => routed.every((item) => item.thinkingLevels?.includes(level)))
					: undefined;
				return [
					{
						...least,
						model: AUTO_MODEL_ID,
						name: "Auto",
						reasoning: thinkingLevels
							? thinkingLevels.some((level) => level !== "off")
							: routed.every((item) => item.reasoning),
						...(thinkingLevels === undefined
							? {}
							: { thinkingLevels: thinkingLevels.length ? thinkingLevels : (["off"] as const) }),
						contextWindow: Math.min(...routed.map(({ contextWindow }) => contextWindow)),
					},
					...exposed.filter((m) => m.model !== AUTO_MODEL_ID),
				];
			}
			return exposed;
		});
		return {
			snapshot: rowSelf.derive([snap], ([value]) => ({ ...value, models: [...value.models] })),
			rows: modelRows(rowSelf, models),
			refresh: async (_args, ctx) => {
				await refresh(ctx);
				return null;
			},
		};
	});

	thingServer(host, StewardModels, {
		policy: { restrict: {} },
		values: [ConfigValue, DecisionValue, PromptCacheValue],
		making: async ({ input }) => {
			// The make lifecycle runs as server; it does not carry the signed-in
			// caller's authority. Configure from Settings after an empty make.
			if (input.upstream) throw refused(messages.message("refusedMissing"));
		},
		implement: ({ thing, self: thingSelf }) => {
			const configValue = ConfigValue.at(thingSelf, thing);
			const decisionValue = DecisionValue.at(thingSelf, thing);
			const promptCache = PromptCacheValue.at(thingSelf, thing);
			const offered = thingSelf.get(StewardOffered, { thing });
			const snap = offered.snapshot;
			const config = () => normalizeStewardConfig(configValue.value.value.config);
			const refresh = async (ctx: Context) => {
				await offered.refresh({}, ctx);
			};

			const save = async (patch: Partial<StewardConfig>, ctx: Ctx<PiRoamPrincipal>, expectedRevision?: number) => {
				const before = config();
				if (expectedRevision !== undefined && before.revision !== expectedRevision)
					throw refused(messages.message("refusedChanged"));
				const nextUpstream = patch.upstream === undefined ? before.upstream : patch.upstream;
				let approval: Omit<Delegation, "revision"> | null = null;
				if (nextUpstream) {
					if (ctx.principal?.kind !== "person" || !serverHost) throw forbidden("steward: sign-in required");
					const person = ctx.principal.person;
					approval = await serverHost.root(
						(root) => grantAtHomes(thing, nextUpstream as ThingId, person, root),
						ctx,
					);
					if (patch.upstreamKind !== undefined && patch.upstreamKind !== approval.upstreamKind)
						throw refused(messages.message("refusedChanged"));
				}
				let committed: StewardConfig = before;
				await configValue.update((current) => {
					const cur = normalizeStewardConfig(current.config);
					if (cur.revision !== before.revision || cur.upstream !== before.upstream)
						throw refused(messages.message("refusedChanged"));
					committed = normalizeStewardConfig({
						...cur,
						...patch,
						revision: cur.revision + 1,
						updatedAt: epochNow(),
					});
					return {
						config: committed as StewardConfigWire,
						delegation: approval ? { ...approval, revision: committed.revision } : null,
					};
				}, ctx);
				await refresh(ctx).catch(() => {});
				return committed as StewardConfigWire;
			};

			return {
				config: () =>
					thingSelf.derive(
						[configValue.value],
						([value]) => normalizeStewardConfig(value.config) as StewardConfigWire,
					),
				status: () =>
					thingSelf.derive([snap, configValue.value], ([snapshot, value]) =>
						statusOf(normalizeStewardConfig(value.config), snapshot),
					),
				lastDecision: () => decisionValue.value,
				info: thingSelf.derive([snap, configValue.value], ([snapshot, value]): ModelProviderInfo => {
					const cfg = normalizeStewardConfig(value.config);
					return {
						providerType: (cfg.providerType || "steward") as ProviderTypeId,
						providerName: "Steward",
						method: snapshot.info?.method ?? "api_key",
						status: snapshot.info?.status ?? "signInAgain",
						// Provider catalog failures can contain endpoints and raw diagnostics.
						// Steward's own status and filtered rows describe what is usable here.
						catalog: { kind: "listed" },
					};
				}),
				models: thingSelf.list("models", offered.rows).value,
				modelsRefreshedAt: thingSelf.derive(
					[snap],
					([snapshot]): { kind: "refreshed"; at: ReturnType<typeof epochNow> } | { kind: "never" } =>
						snapshot.fetchedAt > 0 ? { kind: "refreshed", at: snapshot.fetchedAt as never } : { kind: "never" },
				),
				authorize: async ({ model }) => {
					const cfg = config();
					checkRequested(cfg, model);
					checkOfferedAuto(cfg, snap.value, model);
					// No credential here: the upstream call runs server-side through
					// StewardProxy. This only carries the steward marker for the worker.
					return {
						auth: { apiKey: "steward" },
						env: { [STEWARD_THING_ENV]: thing },
						source: "Steward",
					};
				},
				signInAgain: async () => {
					throw invalid("args", "steward: no sign-in here", { message: messages.message("noSignIn") });
				},
				refreshModels: async (_args, ctx) => {
					await refresh(ctx);
					return null;
				},
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
				setUpstream: async ({ upstream, expectedRevision }, ctx) => {
					if (!upstream) {
						const cleared = await save({ ...EMPTY_CONFIG, routedModels: undefined }, ctx, expectedRevision);
						await decisionValue
							.update(
								() => ({ at: 0 as never, chosen: "", routerModel: "", tier: "", reason: "", fallback: false }),
								ctx as never,
							)
							.catch(() => {});
						return cleared;
					}
					if (upstream === thing) throw refused(messages.message("refusedLoop"));
					const found = await candidates(ctx as Ctx<PiRoamPrincipal>);
					const kind = found.kinds.find((k) => k.provider === upstream)?.kind ?? "";
					if (kind === STEWARD_KIND) throw refused(messages.message("refusedLoop"));
					if (!kind) throw refused(messages.message("refusedUnsupported"));
					const row = found.rows.find((r) => r.provider === upstream);
					// Provider type is data on the interface, not a kind-name convention.
					if (!holdProvider) throw refused(messages.message("refusedMissing"));
					const place = await ctx.get(ThingPlace, { thing: upstream as ThingId });
					const home = await valueOnce(place.workspace, ctx);
					if (!home) throw refused(messages.message("refusedMissing"));
					const ref = await holdProvider({ workspace: home, thing: upstream as ProviderId }, ctx);
					let providerType: ProviderTypeId;
					try {
						providerType = (await valueOnce(ref.info, ctx)).providerType;
					} finally {
						ref.release();
					}
					const same = config().upstream === upstream;
					return save(
						{
							upstream: upstream as ProviderId,
							upstreamName: row?.name ?? "",
							upstreamKind: kind,
							providerType,
							...(same
								? {}
								: {
										whitelist: [],
										routedModels: undefined,
										order: [],
										routerEnabled: false,
										routerModel: "",
										fallbackModel: "",
									}),
						},
						ctx,
						expectedRevision,
					);
				},
				setWhitelist: ({ whitelist, expectedRevision }, ctx) => save({ whitelist }, ctx, expectedRevision),
				setRoutedModels: ({ routedModels, expectedRevision }, ctx) => save({ routedModels }, ctx, expectedRevision),
				setRouter: ({ expectedRevision, ...router }, ctx) => save(router, ctx, expectedRevision),
				candidates: (_args, ctx) => candidates(ctx as Ctx<PiRoamPrincipal>),
			};
		},
	});

	self.contribute(ModelDefinitions, [
		{
			kind: StewardModels.name,
			definition: async (thing, model, ctx) => {
				const entry = registry.get(thing);
				if (!entry) return undefined;
				const cfg = entry.config();
				if (!cfg.upstreamKind || cfg.upstreamKind === STEWARD_KIND) return undefined;
				try {
					await entry.verifyDelegation(cfg, ctx);
				} catch {
					return undefined;
				}
				if (model === AUTO_MODEL_ID) {
					if (!autoEnabled(cfg)) return undefined;
					const models = upstreamModelsFor(cfg, entry.snapshot());
					const tiers = tierOrderingForConfig(cfg, models, { requireOffered: true });
					const projected = [];
					for (let offset = 0; offset < tiers.length; offset += 8) {
						const batch = await Promise.all(
							tiers.slice(offset, offset + 8).map(async ({ model }) =>
								projectStewardDefinition(await upstreamDefinition(cfg, model, ctx), {
									model: AUTO_MODEL_ID,
									provider: cfg.providerType,
								}),
							),
						);
						try {
							await entry.verifyDelegation(cfg, ctx);
						} catch {
							return undefined;
						}
						if (
							registry.get(thing) !== entry ||
							entry.config().revision !== cfg.revision ||
							entry.config().upstream !== cfg.upstream
						)
							return undefined;
						for (const definition of batch) {
							if (!definition) return undefined;
							projected.push(definition);
						}
					}
					return projectAutoDefinition(projected) as unknown as JsonValue | undefined;
				}
				if (!isExposed(cfg, model)) return undefined;
				const definition = await upstreamDefinition(cfg, model, ctx);
				try {
					await entry.verifyDelegation(cfg, ctx);
				} catch {
					return undefined;
				}
				const now = entry.config();
				if (registry.get(thing) !== entry || now.revision !== cfg.revision || now.upstream !== cfg.upstream)
					return undefined;
				return projectStewardDefinition(definition, { model, provider: cfg.providerType }) as unknown as
					| JsonValue
					| undefined;
			},
		},
	]);
});
