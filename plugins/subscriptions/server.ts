// All provider reads are scoped to Pi's effective model Use grants. Owner UI and worker caches are separate.

import {
	type AdmitSelf,
	allow,
	type Context,
	type Ctx,
	constant,
	defineFacet,
	deny,
	type KindName,
	mayMake,
	type PiRoamPrincipal,
	type PluginName,
	sessionOf,
	type ThingId,
	until,
	type Watchable,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { builtInKindOf, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	OneThing,
	OwnerAccess,
	ServerRuntime,
	SessionAccess,
	ThingRecords,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { redactedAnswer } from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { StewardAccountAccess, StewardMasking } from "../../shared/steward-contract.ts";
import {
	isSubscriptionProvider,
	RailPanelPreference,
	type SubscriptionProvider,
	type SubscriptionScope,
	Subscriptions,
	SubscriptionsWorkerReader,
} from "./contract.ts";
import { SubscriptionsModelUsage, SubscriptionsModelUsageWorker } from "./model-usage.ts";
import { createSubscriptionService, type ResolvedSubscriptionAccount, type SubscriptionService } from "./service.ts";
import {
	maskingEntrySurfaces,
	planMatchesFilter,
	planStewardAccounts,
	STEWARD_KIND,
	type StewardAccountPlan,
	type VerifiedMaskingEntry,
} from "./steward-masking.ts";

interface StoredSecretPayload {
	readonly type?: string;
	readonly access?: string;
	readonly refresh?: string;
	readonly expires?: number;
	readonly key?: string;
	readonly accountId?: string;
	readonly enterpriseUrl?: string;
	readonly gatewayUrl?: string;
	readonly gateway?: string;
}

interface DiscoveredProviderThing {
	readonly workspace: WorkspaceId;
	readonly provider: ProviderId;
	readonly kind: KindName;
	readonly name: string;
}

const SECRETS_OWNER = "pi.secrets" as PluginName;
const BUILTIN_KIND_PREFIX = "pi.providers.";
/** Providers whose billing/usage APIs only accept subscription OAuth tokens (not standard pay-per-token API keys). */
const OAUTH_ONLY = new Set<SubscriptionProvider>(["anthropic", "xai"]);
const EXPIRY_BUFFER_MS = 30_000;

/** Reads a remote `Watchable`'s current value by opening a single watch and stopping it immediately. */
async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

type ServerContext = Ctx<PiRoamPrincipal>;

async function readSecretPayload(
	ctx: ServerContext,
	thing: ThingId,
	provider: SubscriptionProvider,
	allowed: () => boolean | Promise<boolean>,
): Promise<StoredSecretPayload | null> {
	const records = await ctx.get(ThingRecords, {});
	if (!(await allowed())) return null;
	const page = await records.records.ofThing.page({ owner: SECRETS_OWNER, thing }, 8, ctx);
	// Tokens are opaque, not chronological. Don't guess which Codex account to bill during a sign-in change.
	if (provider === "openai-codex" && page.items.length !== 1) return null;
	const secrets = await ctx.get(Secrets, {});
	for (const item of page.items.toReversed()) {
		if (!(await allowed())) return null;
		const payload = await withSecret(
			secrets,
			{ thing, token: item.token },
			(bytes) => JSON.parse(new TextDecoder().decode(bytes)) as StoredSecretPayload,
			ctx,
		).catch(() => null);
		if (payload && typeof payload === "object") return payload;
	}
	return null;
}

function inferProviderTypeFromKind(kind: KindName): string {
	if (kind.startsWith(BUILTIN_KIND_PREFIX)) {
		return kind.slice(BUILTIN_KIND_PREFIX.length);
	}
	if (kind === ("pi.radius.models" as KindName)) {
		return "radius";
	}
	return "";
}

function freshAccess(payload: StoredSecretPayload | null): payload is StoredSecretPayload & { access: string } {
	return (
		payload?.type === "oauth" &&
		typeof payload.access === "string" &&
		!!payload.access &&
		typeof payload.expires === "number" &&
		payload.expires > Date.now() + EXPIRY_BUFFER_MS
	);
}

async function resolveAccount(
	ctx: ServerContext,
	entry: DiscoveredProviderThing,
	allowed: () => boolean,
	verifyCredential: () => boolean | Promise<boolean> = allowed,
): Promise<ResolvedSubscriptionAccount | null> {
	const provider = inferProviderTypeFromKind(entry.kind);
	if (!isSubscriptionProvider(provider) || !allowed()) return null;
	const identity = { providerId: entry.provider, thingKind: entry.kind, accountName: entry.name.trim() };
	const kind = builtInKindOf(provider);
	const globalRadius = entry.kind === ("pi.radius.models" as KindName);
	const ref =
		kind && !globalRadius
			? await ctx.get(kind.contract, { workspace: entry.workspace, thing: entry.provider })
			: undefined;
	if ((!globalRadius && !ref) || !allowed()) return null;

	const info = ref && (await valueOnce(ref.info, ctx));
	if (info && info.providerType !== provider) return null;
	if (!identity.accountName && info) identity.accountName = info.providerName;
	if (provider === "openai" || provider === "openai-codex") {
		// info.method describes the stored login even when a file or app key takes precedence.
		if (!ref || info?.method !== "oauth" || (await valueOnce(ref.source, ctx)).kind !== "stored" || !allowed())
			return null;
		// Direct ChatGPT sign-in is status-only, even for an explicit refresh.
		if (provider === "openai") return { ...identity, provider, status: info.status };
		if (info.status !== "signedIn") return null;
		let payload = await readSecretPayload(ctx, entry.provider, provider, verifyCredential);
		if (payload?.type !== "oauth" || !allowed()) return null;
		if (!freshAccess(payload)) {
			const stillOAuth = async () => {
				const now = await valueOnce(ref.info, ctx);
				return (
					now.providerType === provider &&
					now.method === "oauth" &&
					now.status === "signedIn" &&
					(await valueOnce(ref.source, ctx)).kind === "stored" &&
					allowed()
				);
			};
			if (!ref.authorize || !(await stillOAuth()) || !(await verifyCredential())) return null;
			// Trigger Pi's refresh but never pair request auth with an old account id or use a configured key.
			await ref.authorize({}, ctx);
			if (!(await stillOAuth())) return null;
			payload = await readSecretPayload(ctx, entry.provider, provider, verifyCredential);
			if (!freshAccess(payload) || !allowed()) return null;
		}
		return {
			...identity,
			provider,
			token: payload.access,
			accountId: typeof payload.accountId === "string" ? payload.accountId : undefined,
		};
	}

	if (
		provider === "mistral" ||
		provider === "minimax" ||
		provider === "minimax-cn" ||
		provider === "zai" ||
		provider === "zai-coding-cn"
	) {
		// Use only the effective inference key. If it requires a model binding,
		// skip the account rather than reading a different stored credential.
		if (info?.method !== "api_key" || !ref?.authorize || !(await verifyCredential())) return null;
		const token = (await ref.authorize({}, ctx).catch(() => null))?.auth.apiKey;
		return token && allowed() ? { ...identity, provider, token } : null;
	}

	// Other adapters retain their own credential selection. Radius's movable models use Pi's singleton account.
	const thing = globalRadius
		? (await ctx.get(OneThing, { kind: "pi.radius.account" as KindName })).thing.value
		: entry.provider;
	if (!thing || !allowed()) return null;
	const payload = await readSecretPayload(ctx, thing, provider, verifyCredential).catch(() => null);
	if (!allowed()) return null;
	const method = info?.method ?? payload?.type;
	if (OAUTH_ONLY.has(provider) && method !== "oauth") return null;
	const authorize = async () => {
		if (!ref?.authorize || !(await verifyCredential())) return undefined;
		return (await ref.authorize({}, ctx).catch(() => null))?.auth.apiKey;
	};
	if (provider === "github-copilot") {
		const token = method === "oauth" ? payload?.refresh : payload?.key || (await authorize());
		if (!token || typeof token !== "string") return null;
		return {
			...identity,
			provider,
			token,
			enterpriseUrl: typeof payload?.enterpriseUrl === "string" ? payload.enterpriseUrl : undefined,
		};
	}
	let token = freshAccess(payload) ? payload.access : await authorize();
	if (!token && payload?.type === "api_key") token = payload.key;
	if (!token && payload?.type === "oauth" && payload.expires === undefined) token = payload.access;
	if (!token || typeof token !== "string") return null;
	return {
		...identity,
		provider,
		token,
		gatewayUrl: typeof payload?.gatewayUrl === "string" ? payload.gatewayUrl : undefined,
		gateway: typeof payload?.gateway === "string" ? payload.gateway : undefined,
	};
}

async function scopeModels(server: ServerContext, scope: SubscriptionScope) {
	const models = await server.get(SessionModels, scope);
	await until(models.complete, Boolean, withAbortSignal(AbortSignal.timeout(3000), server));
	return models;
}

/**
 * Read the Steward masking hook from this server facet. Admission there is
 * server-principal only because entries name masked models; the entries are
 * reduced to count-only labels by steward-masking.ts and model ids never
 * leave this facet. Steward is optional: when its plugin is off or absent the
 * read fails and discovery proceeds exactly as without it.
 */
async function readMaskingEntries(
	server: ServerContext,
	usable: ReadonlySet<ProviderId>,
	allows: (id: ProviderId) => boolean,
): Promise<VerifiedMaskingEntry[]> {
	try {
		// Short deadline: a live Steward facet answers locally at once, and an
		// absent one must not stall subscription listing.
		const masking = await server.get(StewardMasking, {}, { readyTimeout: 500 });
		const entries = (await masking.list({}, server)).entries.filter(
			(entry) => usable.has(entry.meta as ProviderId) && maskingEntrySurfaces(entry),
		);
		if (!entries.length) return [];
		const access = await server.get(StewardAccountAccess, {}, { readyTimeout: 500 });
		const verified = await Promise.all(
			entries.map(async (entry) => {
				const { meta, workspace, upstream, revision } = entry;
				if (!allows(meta as ProviderId)) return null;
				const verify = async () =>
					(await access.verify({ meta, workspace, upstream, revision }, server).catch(() => null))?.upstreamHome;
				const upstreamHome = await verify();
				if (!upstreamHome || !allows(meta as ProviderId)) return null;
				const recheck = async () =>
					allows(meta as ProviderId) && (await verify()) === upstreamHome && allows(meta as ProviderId);
				return { ...entry, upstreamHome, recheck };
			}),
		);
		return verified.filter((entry): entry is VerifiedMaskingEntry => entry !== null);
	} catch {
		return [];
	}
}

/**
 * Resolve one Steward-masked upstream account. The upstream thing itself need
 * not be usable in this scope — hiding it is the point of the Steward — but
 * the representative provider (the direct upstream, or the first Steward)
 * must stay usable throughout credential resolution, the steward things must
 * really be stewards, and the upstream kind must agree with the provider type
 * the hook reports. The row is keyed by the representative so scope checks,
 * targeted refresh and the web roster filter keep working unchanged.
 */
async function resolveStewardPlan(
	server: ServerContext,
	scope: SubscriptionScope,
	plan: StewardAccountPlan,
	allows: (provider: ProviderId) => boolean,
	kindOf: (thing: ProviderId) => Promise<KindName | undefined>,
): Promise<ResolvedSubscriptionAccount | null> {
	const allowed = () => allows(plan.representativeId) && plan.aliases.every(allows);
	if (!allowed()) return null;
	for (const steward of plan.direct ? plan.aliases : [plan.representativeId, ...plan.aliases]) {
		if ((await kindOf(steward)) !== STEWARD_KIND || !allowed()) return null;
	}
	const upstreamKind = await kindOf(plan.upstreamId);
	if (!upstreamKind || upstreamKind === STEWARD_KIND || !allowed()) return null;
	const providerType = inferProviderTypeFromKind(upstreamKind);
	if (!isSubscriptionProvider(providerType)) return null;
	if (plan.providerType !== "" && plan.providerType !== providerType) return null;
	// A direct account has its own Use grant. A hidden account must still
	// have the same delegations at every credential and request boundary.
	let denied = false;
	const verifyDelegation = async () => {
		if (!denied && allowed() && (await plan.verifyDelegation()) && allowed()) return true;
		// A failed check must also block fallback authorisation for this discovery.
		denied = true;
		return false;
	};
	const account = await resolveAccount(
		server,
		{
			provider: plan.upstreamId,
			name: plan.direct ? "" : plan.upstreamName,
			kind: upstreamKind,
			workspace: plan.direct ? scope.workspace : plan.upstreamHome,
		},
		allowed,
		plan.direct ? undefined : verifyDelegation,
	).catch(() => null);
	if (!account || !(await verifyDelegation())) return null;
	return {
		...account,
		providerId: plan.representativeId,
		thingKind: upstreamKind,
		viaSteward: plan.labels,
		aliases: plan.aliases,
		additionalStewards: plan.additionalStewards,
		verifyDelegation: plan.direct ? undefined : verifyDelegation,
	};
}

export async function resolveScopedAccounts(
	server: ServerContext,
	scope: SubscriptionScope,
	models: Awaited<ReturnType<typeof scopeModels>>,
	allows: (provider: ProviderId) => boolean,
	filter?: ProviderId,
): Promise<ResolvedSubscriptionAccount[]> {
	const listed = await valueOnce(models.listed, server);
	const usable = listed.rows.filter(({ provider }) => allows(provider));
	const things = await server.get(Things, {});
	const kindOf = async (thing: ProviderId) =>
		(await things.kindOf({ thing }, server).catch(() => undefined)) as KindName | undefined;

	// Steward-masked upstreams, grouped so each account resolves once. Plans
	// whose upstream is also directly usable merge into that direct row.
	const entries = await readMaskingEntries(server, new Set(usable.map((row) => row.provider)), allows);
	const plans = planStewardAccounts(usable, entries).filter((plan) => planMatchesFilter(plan, filter));
	const planByUpstream = new Map(plans.map((plan) => [plan.upstreamId, plan]));
	const stewardIds = new Set(entries.map((entry) => entry.meta));

	const resolved = new Map<ProviderId, { order: number; account: ResolvedSubscriptionAccount }>();
	for (const [index, { provider, name }] of usable.entries()) {
		if (stewardIds.has(provider)) continue;
		const plan = planByUpstream.get(provider);
		if (filter !== undefined && provider !== filter && !plan) continue;
		const direct = async () => {
			const kind = await kindOf(provider);
			if (!kind || kind === STEWARD_KIND) return null;
			return resolveAccount(server, { provider, name, kind, workspace: scope.workspace }, () =>
				allows(provider),
			).catch(() => null);
		};
		// A stale or unverifiable masking entry must not hide a directly
		// visible account: fall back to the plain direct row without labels.
		const account = plan
			? ((await resolveStewardPlan(server, scope, plan, allows, kindOf)) ?? (await direct()))
			: await direct();
		if (account && allows(account.providerId)) {
			// A direct row keeps its listed name; the hook's upstream name is a snapshot.
			resolved.set(account.providerId, {
				order: index,
				account: plan && name.trim() ? { ...account, accountName: name.trim() } : account,
			});
		}
	}
	for (const plan of plans) {
		if (plan.direct || resolved.has(plan.representativeId)) continue;
		const account = await resolveStewardPlan(server, scope, plan, allows, kindOf);
		if (account && allows(account.providerId)) resolved.set(account.providerId, { order: plan.order, account });
	}
	return [...resolved.values()].sort((a, b) => a.order - b.order).map(({ account }) => account);
}

async function readScope(
	server: ServerContext,
	scope: SubscriptionScope,
	service: SubscriptionService,
	refresh: boolean,
	providerId?: ProviderId,
) {
	const models = await scopeModels(server, scope);
	const allows = (provider: ProviderId) => !server.abortSignal?.aborted && models.providers.value.includes(provider);
	const accounts = await service(
		providerId,
		refresh,
		() => resolveScopedAccounts(server, scope, models, allows, providerId),
		{ allows, signal: server.abortSignal },
	);
	// Use can change while another provider polls. Check even cached and status-only rows just before returning.
	return { accounts: accounts.filter((account) => allows(account.providerId)) };
}

export function admitSubscriptions(
	{ workspace, agents }: SubscriptionScope,
	principal: PiRoamPrincipal,
	self: AdmitSelf,
) {
	if (principal.kind !== "person") return constant(deny("Person only"));
	const key = callerKey(principal);
	const { owner } = self.get(OwnerAccess, { callerKey: key });
	if (agents === "own") {
		const { answer } = self.get(SessionAccess, { session: sessionOf(workspace), callerKey: key });
		return self.derive([owner, answer], ([isOwner, grant]) =>
			isOwner && grant?.ticks.includes("read") ? allow({}) : deny("Owner with session read only"),
		);
	}
	// Use the caller's live workspace answer, including the same Makes list the Start composer reads.
	// Being present is insufficient: "new" must not be another way to read an existing session.
	const given = givesTo(self, workspace, callerOfPrincipal(principal));
	return self.derive([owner, given], ([isOwner, answers]) => {
		const makes = Object.hasOwn(answers, workspace) ? answers[workspace]?.makes : undefined;
		return isOwner && makes !== undefined && mayMake(makes, SessionWorkspace)
			? allow({})
			: deny("Owner who can make a session here only");
	});
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [RailPanelPreference]);

	host.serve(
		Subscriptions,
		(scope, _principal, _admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);
			const service = createSubscriptionService({
				billingDetails: true,
				includeStewardSelectors: true,
				redact: redactedAnswer,
			});
			return {
				// Chord aborts this uncommitted call if its admission is withdrawn. Forward that signal to
				// the root context so both credential resolution and outbound reads stop at the guard.
				list: ({ refresh, providerId }, ctx) =>
					runtime.value.host
						.root((root) => readScope(root, scope, service, refresh === true, providerId), ctx)
						.catch(() => ({ accounts: [] })),
			};
		},
		{ admit: admitSubscriptions },
	);

	host.serve(
		SubscriptionsModelUsage,
		(params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const revision = self.writable(0);
			self.onLive((ctx) =>
				runtime.value.host.root(async (root) => {
					const worker = await root.get(SubscriptionsModelUsageWorker, params);
					const watch = await worker.revision.watch(root);
					let sequence = 0;
					try {
						watch.start(async () => revision.set(++sequence));
						revision.set(++sequence);
						await new Promise<void>((done) => {
							if (root.abortSignal?.aborted) done();
							else root.abortSignal?.addEventListener("abort", () => done(), { once: true });
						});
					} finally {
						await watch.stop();
					}
				}, ctx),
			);
			return {
				revision: self.derive([revision], ([value]) => value),
				stretch: (selection, ctx) =>
					runtime.value.host.root(async (root) => {
						const { session } = params;
						const models = await scopeModels(root, { workspace: session, agents: "own" }).catch(() => null);
						if (root.abortSignal?.aborted || !models?.providers.value.includes(selection.provider)) return null;
						const result = await (await root.get(SubscriptionsModelUsageWorker, params)).stretch(selection, root);
						return !root.abortSignal?.aborted && models.providers.value.includes(selection.provider)
							? result
							: null;
					}, ctx),
			};
		},
		{
			admit: ({ session }, principal, self) =>
				admitSubscriptions({ workspace: session, agents: "own" }, principal, self),
		},
	);

	host.serve(
		SubscriptionsWorkerReader,
		(_params, _principal, { session }, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);
			const service = createSubscriptionService({ redact: redactedAnswer });
			const scope = { workspace: session, agents: "own" } as const;
			return {
				list: ({ refresh, providerId }, ctx) =>
					runtime.value.host
						.root((root) => readScope(root, scope, service, refresh === true, providerId), ctx)
						.catch(() => ({ accounts: [] })),
			};
		},
		{
			admit: (_params, principal) =>
				principal.kind === "worker"
					? constant(allow({ session: principal.session }))
					: constant(deny("rcarmo.subscriptions: worker reader only")),
		},
	);
});
