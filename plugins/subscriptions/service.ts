// Per-account subscription caching, in-flight deduplication, Retry-After backoff, and secret redaction.

import { createHash } from "node:crypto";
import type { KindName } from "@earendil-works/pi-roam/v1";
import type { ModelProviderInfo, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	boundedUsageFetcher,
	type Fetcher,
	fetchAnthropicSubscriptionUsage,
	fetchCodexSubscriptionUsage,
	fetchDeepSeekUsage,
	fetchGitHubCopilotSubscriptionUsage,
	fetchMiniMaxSubscriptionUsage,
	fetchMistralSubscriptionUsage,
	fetchMoonshotUsage,
	fetchOpenCodeGoSubscriptionUsage,
	fetchOpenRouterUsage,
	fetchRadiusUsage,
	fetchXaiSubscriptionUsage,
	fetchZaiCodingPlanUsage,
} from "./adapters.ts";
import type { StewardMaskingLabel, SubscriptionAccount, SubscriptionProvider, SubscriptionUsage } from "./contract.ts";
import { SubscriptionAccessError, SubscriptionUsageError } from "./window-math.ts";

interface AccountIdentity {
	readonly providerId: ProviderId;
	readonly thingKind?: KindName | undefined;
	readonly accountName: string;
	/** Count-only Steward masking labels for the wire; never model ids. */
	readonly viaSteward?: readonly StewardMaskingLabel[] | undefined;
	/** Other usable provider ids (Stewards) selecting this account. Server-side only, never on the wire. */
	readonly aliases?: readonly ProviderId[] | undefined;
	readonly additionalStewards?: readonly Pick<StewardMaskingLabel, "stewardId" | "stewardName">[];
	/** Request-scoped guard for hidden upstreams, never cached or published. */
	readonly verifyDelegation?: (() => Promise<boolean>) | undefined;
}

interface ResolvedSubscriptionCredential extends AccountIdentity {
	readonly provider: Exclude<SubscriptionProvider, "openai">;
	readonly token: string;
	readonly accountId?: string | undefined;
	readonly enterpriseUrl?: string | undefined;
	readonly gatewayUrl?: string | undefined;
	readonly gateway?: string | undefined;
}

export type ResolvedSubscriptionAccount =
	| ResolvedSubscriptionCredential
	| (AccountIdentity & { readonly provider: "openai"; readonly status: ModelProviderInfo["status"] });

export interface SubscriptionServiceOptions {
	readonly listAccounts?: () => Promise<readonly ResolvedSubscriptionAccount[]>;
	readonly fetcher?: Fetcher | undefined;
	readonly now?: (() => number) | undefined;
	/** Extra billing reads and fields belong to the owner UI service only. */
	readonly billingDetails?: boolean;
	readonly includeStewardSelectors?: boolean;
	readonly redact?: ((text: string, secret: string) => string) | undefined;
}

export function defaultRedact(text: string, secret: string): string {
	const trimmed = secret.trim();
	const scrubbed = secret === "" ? text : text.replaceAll(secret, "[redacted]");
	return (trimmed !== "" && trimmed !== secret ? scrubbed.replaceAll(trimmed, "[redacted]") : scrubbed)
		.replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
		.replace(/token\s+\S+/gi, "token [redacted]")
		.replace(/(authorization"?\s*[:=]\s*"?)(?!Bearer \[redacted\])[^\s",}]+/gi, "$1[redacted]");
}

// Copy only public account fields. A resolved credential can also contain a bearer token,
// and its aliases are a server-side selection detail that must not reach the wire.
function accountIdentity(cred: ResolvedSubscriptionAccount, includeSelectors = false, access?: UsageAccess) {
	const usable = ({ stewardId }: { stewardId: ProviderId }) => !access || access.allows(stewardId);
	const labels = cred.viaSteward?.filter(usable);
	const selectors = includeSelectors ? cred.additionalStewards?.filter(usable) : undefined;
	return {
		providerId: cred.providerId,
		...(cred.thingKind !== undefined ? { thingKind: cred.thingKind } : {}),
		accountName: cred.accountName,
		provider: cred.provider,
		...(selectors?.length
			? { additionalStewards: selectors.map(({ stewardId, stewardName }) => ({ stewardId, stewardName })) }
			: {}),
		...(labels?.length ? { viaSteward: labels.map((label) => ({ ...label })) } : {}),
	};
}

type Reading = Pick<SubscriptionAccount, "usage" | "stale" | "error">;
interface CachedReading {
	readonly key: string;
	readonly next: number;
	readonly manual: number;
	readonly reading: Reading;
}

function credentialDigest(cred: ResolvedSubscriptionCredential): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				cred.provider,
				cred.token,
				cred.accountId ?? "",
				cred.enterpriseUrl ?? "",
				cred.gatewayUrl ?? null,
				cred.gateway ?? null,
			]),
		)
		.digest("hex");
}

async function queryProvider(
	cred: ResolvedSubscriptionCredential,
	fetchUsage: Fetcher,
	billingDetails: boolean,
	now: () => number,
): Promise<SubscriptionUsage> {
	switch (cred.provider) {
		case "anthropic":
			return fetchAnthropicSubscriptionUsage(cred.token, fetchUsage);
		case "openai-codex":
			return fetchCodexSubscriptionUsage(cred.token, fetchUsage, cred.accountId, { billingDetails, now });
		case "github-copilot":
			return fetchGitHubCopilotSubscriptionUsage(cred.token, fetchUsage, cred.enterpriseUrl);
		case "opencode-go":
			return fetchOpenCodeGoSubscriptionUsage(cred.token, fetchUsage);
		case "radius":
			return fetchRadiusUsage(cred.token, fetchUsage, cred.gatewayUrl, cred.gateway);
		case "xai":
			return fetchXaiSubscriptionUsage(cred.token, fetchUsage);
		case "openrouter":
			return fetchOpenRouterUsage(cred.token, fetchUsage);
		case "deepseek":
			return fetchDeepSeekUsage(cred.token, fetchUsage);
		case "mistral":
			return fetchMistralSubscriptionUsage(cred.token, fetchUsage, { billingDetails });
		case "minimax":
			return fetchMiniMaxSubscriptionUsage(cred.token, fetchUsage, "global");
		case "minimax-cn":
			return fetchMiniMaxSubscriptionUsage(cred.token, fetchUsage, "cn");
		case "moonshotai":
			return fetchMoonshotUsage(cred.token, fetchUsage, "global");
		case "moonshotai-cn":
			return fetchMoonshotUsage(cred.token, fetchUsage, "cn");
		case "zai":
			return fetchZaiCodingPlanUsage(cred.token, fetchUsage, "global");
		case "zai-coding-cn":
			return fetchZaiCodingPlanUsage(cred.token, fetchUsage, "cn");
	}
}

interface UsageAccess {
	readonly allows: (provider: ProviderId) => boolean;
	readonly signal?: AbortSignal | undefined;
}

export type SubscriptionService = ReturnType<typeof createSubscriptionService>;

export function createSubscriptionService(options: SubscriptionServiceOptions) {
	const fetchUsage = boundedUsageFetcher(options.fetcher ?? fetch);
	const now = options.now ?? Date.now;
	const redact = options.redact ?? defaultRedact;

	// Never share discovery, labels or aliases between callers.
	const cache = new Map<ProviderId, CachedReading>();
	const pending = new Map<
		ProviderId,
		{ key: string; signal?: AbortSignal | undefined; result: Promise<CachedReading | null> }
	>();

	async function refreshOne(
		cred: ResolvedSubscriptionCredential,
		key: string,
		cached: CachedReading | undefined,
		access: UsageAccess | undefined,
	): Promise<CachedReading | null> {
		let denied = false;
		let reading: Reading;
		let retryMs = 0;
		try {
			const scopedFetch: Fetcher =
				access || cred.verifyDelegation
					? async (url, init) => {
							if (
								(cred.verifyDelegation && !(await cred.verifyDelegation().catch(() => false))) ||
								denied ||
								(access && !access.allows(cred.providerId))
							) {
								denied = true;
								throw new Error("Provider no longer available in this scope");
							}
							const signals = [init.signal, access?.signal].filter((s): s is AbortSignal => s != null);
							return fetchUsage(url, signals.length ? { ...init, signal: AbortSignal.any(signals) } : init);
						}
					: fetchUsage;
			const usage = await queryProvider(cred, scopedFetch, options.billingDetails === true, now);
			reading = {
				usage,
				stale: false,
				error: null,
			};
		} catch (err) {
			if (err instanceof SubscriptionUsageError) {
				retryMs = (err.retryAfterSeconds ?? 0) * 1000;
			}
			const rawMessage = err instanceof SubscriptionUsageError ? err.message : "Unable to check subscriptions.";
			const refused = err instanceof SubscriptionAccessError;
			// Invalidate even if the request loses its Use grant or credential before publication.
			if (refused && cache.get(cred.providerId)?.key === key) cache.delete(cred.providerId);
			const lastReading = refused ? null : (cached?.reading.usage ?? null);
			reading = {
				usage: lastReading,
				stale: lastReading !== null,
				error: redact(rawMessage, cred.token),
			};
		}

		// Optional requests may be caught inside an adapter. Refuse the whole reading.
		if (denied || (access && !access.allows(cred.providerId))) return null;

		const cooldown = Math.max(cred.provider === "anthropic" ? 60_000 : 15_000, retryMs);
		const at = now();
		const resetDates = [
			...(reading.usage?.windows.map((w) => w.resetsAt) ?? []),
			...(reading.usage?.resets?.expiries ?? []),
		];
		const upcoming = resetDates.flatMap((date) => {
			const reset = Date.parse(date ?? "");
			return reset > at ? [reset - at] : [];
		});
		const autoTtl = upcoming.length > 0 ? Math.min(300_000, ...upcoming) : 300_000;
		return { key, next: at + Math.max(autoTtl, cooldown), manual: at + cooldown, reading };
	}

	function readOne(cred: ResolvedSubscriptionAccount, manual: boolean, access: UsageAccess | undefined) {
		if (cred.provider === "openai" || (access && !access.allows(cred.providerId))) return null;
		const key = credentialDigest(cred);
		let cached = cache.get(cred.providerId);
		if (cached?.key !== key) {
			cache.delete(cred.providerId);
			cached = undefined;
		}
		if (cached && now() < (manual ? cached.manual : cached.next)) return cached;
		const inFlight = pending.get(cred.providerId);
		if (inFlight?.key === key && !inFlight.signal?.aborted) return inFlight.result;
		const result = refreshOne(cred, key, cached, access).catch(() => null);
		pending.set(cred.providerId, { key, signal: access?.signal, result });
		return result;
	}

	return async (
		filterProviderId?: ProviderId | undefined,
		manual = false,
		listOverride?: () => Promise<readonly ResolvedSubscriptionAccount[]>,
		access?: UsageAccess,
	): Promise<SubscriptionAccount[]> => {
		const listFn = listOverride ?? options.listAccounts ?? (() => Promise.resolve([]));
		// One row per account: an upstream reached directly and through Stewards
		// is discovered once, grouped, and must never be fetched or shown twice.
		const discovered = [...new Map((await listFn()).map((c) => [c.providerId, c])).values()];
		const byId = new Map(discovered.map((c) => [c.providerId, c]));
		for (const id of cache.keys()) {
			if ((filterProviderId === undefined || id === filterProviderId) && !byId.has(id)) cache.delete(id);
		}
		const selected = (cred: ResolvedSubscriptionAccount) =>
			filterProviderId === undefined ||
			cred.providerId === filterProviderId ||
			cred.aliases?.includes(filterProviderId);
		const targets = discovered.filter(selected);
		const readings = targets.map((cred) => readOne(cred, manual, access));
		try {
			const settled = await Promise.all(readings);
			// Recheck the whole batch once, after even the slowest provider finishes.
			// Each caller revalidates its own scope, including joined requests, cached
			// Steward readings, status-only rows and selection by a secondary alias.
			const recheck =
				readings.some((result) => result instanceof Promise) || targets.some((cred) => cred.viaSteward);
			const current = recheck
				? new Map((await listFn().catch(() => [])).filter(selected).map((c) => [c.providerId, c]))
				: byId;
			// Discovery resolves accounts sequentially. Check the latest bindings together
			// once it settles, isolating verifier failures to their own rows. A hidden
			// account cannot become a direct row by losing its guard.
			const verified = await Promise.allSettled(
				targets.map(async (original) => {
					const cred = current.get(original.providerId);
					if (!cred || cred.provider !== original.provider) return undefined;
					if (!cred.verifyDelegation) return original.verifyDelegation ? undefined : cred;
					return (await cred.verifyDelegation()) ? cred : undefined;
				}),
			);
			// No more awaits: Use can change while another binding is checked.
			if (filterProviderId !== undefined && access && !access.allows(filterProviderId)) return [];
			const accounts: SubscriptionAccount[] = [];
			for (const [index, check] of verified.entries()) {
				if (check.status !== "fulfilled" || !check.value) continue;
				const cred = check.value;
				if (access && !access.allows(cred.providerId)) continue;
				if (access && cred.verifyDelegation && cred.aliases?.some((id) => !access.allows(id))) continue;
				if (cred.provider === "openai") {
					accounts.push({
						...accountIdentity(cred, options.includeStewardSelectors, access),
						usage: null,
						stale: false,
						error: cred.status === "signInAgain" ? "Sign in to OpenAI again with ChatGPT." : null,
					});
					continue;
				}
				const result = settled[index];
				if (!result || result.key !== credentialDigest(cred)) continue;
				if (readings[index] instanceof Promise) cache.set(cred.providerId, result);
				accounts.push({ ...accountIdentity(cred, options.includeStewardSelectors, access), ...result.reading });
			}
			return accounts;
		} finally {
			// Keep requests joinable until the batch has been revalidated.
			for (const [index, { providerId }] of targets.entries()) {
				if (pending.get(providerId)?.result === readings[index]) pending.delete(providerId);
			}
		}
	};
}
