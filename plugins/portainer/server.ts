// Server facet for `rcarmo.portainer`:
// - Contributes non-secret personal preferences (`PortainerPanePreference`, `PortainerDefaultFilterPreference`).
// - Serves `PortainerDraft` (signed-in people only) for staging one-time API key handles and pre-make Test connection.
// - Serves `EndpointKind` (`rcarmo.portainer.endpoint`) storing encrypted API keys in `pi.secrets` (`Secrets.put` /
//   `withSecret` / `Secrets.keepOnly`) so keys appear in Vault settings, migrate automatically across vaults,
//   are purged on endpoint deletion, and never enter worker memory or browser responses.

import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	bool,
	type Context,
	constant,
	contribute,
	defineFacet,
	deny,
	invalid,
	nul,
	obj,
	PluginError,
	type Reference,
	type Static,
	str,
	type ThingId,
	union,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	type Sealed,
	Sealed as SealedSchema,
	Secrets,
	valueUnavailable,
	withSecret,
} from "@earendil-works/pi-roam/v1/server/secrets";
import {
	executePortainerRequestCall,
	fetchPortainerOverview,
	type PortainerAuthConfig,
	probePortainerConnection,
	runPortainerWorkflow,
} from "./client.ts";
import {
	EMPTY_PORTAINER_HEALTH_STATUS,
	type EndpointId,
	EndpointKind,
	extractPortainerHostLabel,
	extractPortainerOrigin,
	messages,
	normalizePortainerBaseUrl,
	PORTAINER_WORKFLOW_CAPABILITIES,
	PortainerDefaultFilterPreference,
	PortainerDraft,
	type PortainerEndpointConfig,
	type PortainerEndpointSummary,
	PortainerHealthStatusSchema,
	type PortainerOverview,
	PortainerPanePreference,
} from "./contract.ts";
import { portainerPlugin } from "./plugin.ts";
import { PortainerSecretStaging } from "./staging.ts";

const StoredEndpointRecordSchema = obj({
	baseUrl: str(),
	origin: str(),
	secretToken: union([str(), nul()]),
	pendingSealed: union([SealedSchema, nul()]),
	keyHint: union([str(), nul()]),
	allowInsecureTls: bool(),
	readOnly: bool(),
	allowDestructive: bool(),
	status: PortainerHealthStatusSchema,
});
type StoredEndpointRecord = Static<typeof StoredEndpointRecordSchema>;

const EMPTY_STORED_ENDPOINT: StoredEndpointRecord = {
	baseUrl: "",
	origin: "",
	secretToken: null,
	pendingSealed: null,
	keyHint: null,
	allowInsecureTls: false,
	readOnly: true,
	allowDestructive: false,
	status: EMPTY_PORTAINER_HEALTH_STATUS,
};

const EndpointRecord = portainerPlugin.thingValue(EndpointKind, "record", {
	version: 1,
	schema: StoredEndpointRecordSchema,
	empty: EMPTY_STORED_ENDPOINT,
});

const OVERVIEW_CACHE_TTL_MS = 5_000;

const OVERVIEW_CACHE_LIMIT = 128;

function sameConnection(left: StoredEndpointRecord, right: StoredEndpointRecord): boolean {
	return (
		left.baseUrl === right.baseUrl &&
		left.secretToken === right.secretToken &&
		(left.pendingSealed === null) === (right.pendingSealed === null) &&
		left.allowInsecureTls === right.allowInsecureTls
	);
}

function hasStoredCredential(stored: StoredEndpointRecord): boolean {
	return stored.secretToken !== null || stored.pendingSealed !== null;
}

function assertKeyEndpointUnchanged(stored: StoredEndpointRecord, expectedBaseUrl: string | undefined): void {
	if (expectedBaseUrl !== undefined && stored.baseUrl !== expectedBaseUrl) {
		throw invalid("args", "portainer: destination changed during API key replacement", {
			message: messages.message("keyEndpointChanged"),
		});
	}
}

function toEndpointSummary(stored: StoredEndpointRecord): PortainerEndpointSummary {
	const keyConfigured = hasStoredCredential(stored);
	return {
		baseUrlHost: stored.baseUrl ? extractPortainerHostLabel(stored.baseUrl) : "",
		keyConfigured,
		keyHint: keyConfigured ? stored.keyHint : null,
		allowInsecureTls: stored.allowInsecureTls,
		readOnly: stored.readOnly,
		allowDestructive: stored.allowDestructive,
		status: keyConfigured ? stored.status : EMPTY_PORTAINER_HEALTH_STATUS,
	};
}

function toEndpointConfig(stored: StoredEndpointRecord): PortainerEndpointConfig {
	const keyConfigured = hasStoredCredential(stored);
	return {
		baseUrl: stored.baseUrl,
		origin: stored.origin,
		keyConfigured,
		keyHint: keyConfigured ? stored.keyHint : null,
		allowInsecureTls: stored.allowInsecureTls,
		readOnly: stored.readOnly,
		allowDestructive: stored.allowDestructive,
	};
}

async function readOnce<T>(watchable: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await watchable.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function sealSecretWithRetry(
	secrets: Reference<typeof Secrets>,
	value: Uint8Array,
	ctx: Context,
): Promise<Sealed> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await secrets.seal({ value }, ctx);
		} catch (err) {
			if (
				err instanceof PluginError &&
				(err.code === "pi.secrets.key-missing" || err.code === "pi.secrets.vault-failed") &&
				attempt < 40
			) {
				await delay(50);
				continue;
			}
			throw err;
		}
	}
}

async function putSecretWithRetry(
	secrets: Reference<typeof Secrets>,
	thing: ThingId,
	value: Uint8Array,
	ctx: Context,
): Promise<string> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await secrets.put({ thing, value }, ctx);
		} catch (err) {
			if (
				err instanceof PluginError &&
				(err.code === "pi.secrets.key-missing" || err.code === "pi.secrets.vault-failed") &&
				attempt < 40
			) {
				await delay(50);
				continue;
			}
			throw err;
		}
	}
}

function normalizeUserError(err: unknown): never {
	if (err instanceof PluginError) throw err;
	throw invalid("args", err instanceof Error ? err.message : String(err));
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [PortainerPanePreference, PortainerDefaultFilterPreference]);

	const staging = new PortainerSecretStaging();
	const overviewCache = new Map<string, { readonly expiresAt: number; readonly overview: PortainerOverview }>();

	// Keep the vault write, record swap and vault pruning in the same per-Thing queue.
	const edits = new Map<ThingId, Promise<void>>();
	const edit = async <T>(thing: ThingId, ctx: Context, execute: () => Promise<T>): Promise<T> => {
		const previous = edits.get(thing) ?? Promise.resolve();
		const current = previous.then(() => {
			ctx.abortSignal?.throwIfAborted();
			return execute();
		});
		const settled = current.then(
			() => undefined,
			() => undefined,
		);
		edits.set(thing, settled);
		try {
			return await current;
		} finally {
			if (edits.get(thing) === settled) edits.delete(thing);
		}
	};

	const clearOverviewCacheForThing = (thing: EndpointId) => {
		const prefix = `${thing}:`;
		for (const key of [...overviewCache.keys()]) {
			if (key.startsWith(prefix)) overviewCache.delete(key);
		}
	};

	contribute(host, portainerPlugin.id("lifecycle"), (lifeSelf) => {
		lifeSelf.open(
			async () => null,
			async () => {
				staging.close();
				overviewCache.clear();
			},
		);
	});

	// 1. Signed-in person secret-staging & pre-make Test connection contract.
	host.serve(
		PortainerDraft,
		(_params, principal) => {
			if (principal?.kind !== "person") {
				throw new Error("PortainerDraft requires a person principal.");
			}
			const person = principal.person;
			return {
				stageKey: async ({ secret }) => {
					try {
						return staging.stage(person, { secret });
					} catch (err) {
						normalizeUserError(err);
					}
				},
				dropKey: async ({ keyHandle }) => ({
					dropped: staging.drop(person, keyHandle),
				}),
				testDraft: async ({ baseUrl, allowInsecureTls, keyHandle }, ctx) => {
					let normalizedUrl: string;
					let apiKey: string;
					try {
						normalizedUrl = normalizePortainerBaseUrl(baseUrl);
						const staged = staging.peek(person, keyHandle);
						apiKey = staged.apiKey;
					} catch (err) {
						normalizeUserError(err);
					}
					const { result } = await probePortainerConnection(
						{
							baseUrl: normalizedUrl,
							apiKey,
							allowInsecureTls,
							readOnly: true,
							allowDestructive: false,
						},
						{ signal: ctx.abortSignal },
					);
					return result;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal?.kind === "person" ? allow({}) : deny("Portainer secret staging requires a signed-in person."),
				),
		},
	);

	// 2. Workspace-inheritable `rcarmo.portainer.endpoint` Thing server.
	thingServer(host, EndpointKind, {
		policy: { restrict: {} },
		values: [EndpointRecord],
		making: async ({ thing, input, by }, ctx) => {
			let baseUrl: string;
			let origin: string;
			try {
				baseUrl = normalizePortainerBaseUrl(input.baseUrl);
				origin = extractPortainerOrigin(baseUrl);
			} catch (err) {
				normalizeUserError(err);
			}

			let pendingSealed: Sealed | null = null;
			let keyHint: string | null = null;

			if (input.keyHandle !== undefined) {
				if (by.kind !== "person") throw invalid("args", "Only a person may submit a staged Portainer API key.");
				const taken = staging.take(by.person, input.keyHandle);
				try {
					const secrets = await ctx.get(Secrets, {});
					pendingSealed = await sealSecretWithRetry(secrets, taken.secretBytes, ctx);
					keyHint = taken.keyHint;
				} finally {
					taken.secretBytes.fill(0);
				}
			}

			const initial: StoredEndpointRecord = {
				baseUrl,
				origin,
				secretToken: null,
				pendingSealed,
				keyHint,
				allowInsecureTls: input.allowInsecureTls ?? EMPTY_STORED_ENDPOINT.allowInsecureTls,
				readOnly: input.readOnly ?? EMPTY_STORED_ENDPOINT.readOnly,
				allowDestructive: input.allowDestructive ?? EMPTY_STORED_ENDPOINT.allowDestructive,
				status: pendingSealed
					? { ...EMPTY_PORTAINER_HEALTH_STATUS, state: "unknown" }
					: EMPTY_PORTAINER_HEALTH_STATUS,
			};
			await EndpointRecord.start(thing, initial, ctx);
		},
		made: async ({ thing }, ctx) =>
			edit(thing, ctx, async () => {
				// Once the Thing row is committed in `ThingRecords`, promote `pendingSealed` into a Thing-bound `Secrets.put` item.
				const secrets = await ctx.get(Secrets, {});
				const storeRef = await ctx.get(EndpointRecord["~owner"].Store, {});
				try {
					const doc = await storeRef.values.get(thing, ctx);
					if (!doc) return;
					const current = doc.value as StoredEndpointRecord;
					if (!current.pendingSealed || current.secretToken !== null) return;
					const rawBytes = await secrets.unseal({ sealed: current.pendingSealed }, ctx);
					try {
						const boundToken = await putSecretWithRetry(secrets, thing, rawBytes, ctx);
						await EndpointRecord.start(thing, { ...current, secretToken: boundToken, pendingSealed: null }, ctx);
					} finally {
						rawBytes.fill(0);
					}
				} finally {
					storeRef.release();
				}
			}),
		deleted: async (thing, ctx) =>
			edit(thing, ctx, async () => {
				clearOverviewCacheForThing(thing);
				const secrets = await ctx.get(Secrets, {});
				await secrets.keepOnly({ thing }, ctx);
			}),
		implement: ({ thing, caller, self: objSelf }) => {
			const record = EndpointRecord.at(objSelf, thing);
			const secrets = objSelf.get(Secrets, {});
			const person = caller.kind === "person" ? caller.person : undefined;

			const withEndpointAuth = async <T>(
				ctx: Context,
				run: (auth: PortainerAuthConfig, stored: StoredEndpointRecord) => Promise<T>,
			): Promise<T> => {
				const stored = await readOnce(record.value, ctx);
				if (!stored.baseUrl || !hasStoredCredential(stored)) {
					throw invalid(
						"args",
						"Portainer endpoint has no API key sealed in pi.secrets. Open endpoint Settings to seal an API key.",
					);
				}
				try {
					if (stored.secretToken !== null) {
						return await withSecret(
							secrets,
							{ thing, token: stored.secretToken },
							async (secretBytes) => {
								const apiKey = new TextDecoder().decode(secretBytes);
								return run(
									{
										baseUrl: stored.baseUrl,
										apiKey,
										allowInsecureTls: stored.allowInsecureTls,
										readOnly: stored.readOnly,
										allowDestructive: stored.allowDestructive,
									},
									stored,
								);
							},
							ctx,
						);
					}
					const rawBytes = await secrets.unseal({ sealed: stored.pendingSealed! }, ctx);
					try {
						const apiKey = new TextDecoder().decode(rawBytes);
						return await run(
							{
								baseUrl: stored.baseUrl,
								apiKey,
								allowInsecureTls: stored.allowInsecureTls,
								readOnly: stored.readOnly,
								allowDestructive: stored.allowDestructive,
							},
							stored,
						);
					} finally {
						rawBytes.fill(0);
					}
				} catch (err) {
					if (valueUnavailable(err)) {
						throw invalid(
							"args",
							"The saved Portainer API key can no longer be unlocked by Pi's vault. Replace the API key in endpoint Settings.",
						);
					}
					throw err;
				}
			};

			return {
				summary: () => objSelf.derive([record.value], ([stored]) => toEndpointSummary(stored)),
				config: () => objSelf.derive([record.value], ([stored]) => toEndpointConfig(stored)),

				overview: async ({ refresh, environmentId }, ctx) => {
					const cacheKey = `${thing}:${environmentId ?? "default"}`;
					const now = Date.now();
					if (!refresh) {
						const cached = overviewCache.get(cacheKey);
						if (cached && cached.expiresAt > now) {
							return cached.overview;
						}
					}

					return withEndpointAuth(ctx, async (auth, stored) => {
						const summaryBase = toEndpointSummary(stored);
						const { overview, health } = await fetchPortainerOverview(
							auth,
							{
								baseUrlHost: summaryBase.baseUrlHost,
								keyConfigured: summaryBase.keyConfigured,
								keyHint: summaryBase.keyHint,
								allowInsecureTls: summaryBase.allowInsecureTls,
								readOnly: summaryBase.readOnly,
								allowDestructive: summaryBase.allowDestructive,
							},
							{
								...(environmentId !== undefined ? { environmentId } : {}),
								signal: ctx.abortSignal,
							},
						);
						await record.update((cur) => (sameConnection(cur, stored) ? { ...cur, status: health } : cur), ctx);
						const current = await readOnce(record.value, ctx);
						if (!sameConnection(current, stored))
							throw invalid("args", "Portainer connection changed; refresh the inventory.");
						overviewCache.delete(cacheKey);
						overviewCache.set(cacheKey, { expiresAt: Date.now() + OVERVIEW_CACHE_TTL_MS, overview });
						if (overviewCache.size > OVERVIEW_CACHE_LIMIT) {
							const oldest = overviewCache.keys().next().value;
							if (oldest !== undefined) overviewCache.delete(oldest);
						}
						return overview;
					});
				},

				workflow: async (call, ctx) => {
					const out = await withEndpointAuth(ctx, (auth) =>
						runPortainerWorkflow(auth, call, { signal: ctx.abortSignal }),
					);
					if (PORTAINER_WORKFLOW_CAPABILITIES[out.workflow]?.mutating) {
						clearOverviewCacheForThing(thing);
					}
					return out;
				},

				request: async (call, ctx) => {
					const out = await withEndpointAuth(ctx, (auth) =>
						executePortainerRequestCall(auth, call, { signal: ctx.abortSignal }),
					);
					if (
						(call.method ?? "GET") !== "GET" ||
						call.requests?.some((item) => (item.method ?? "GET") !== "GET")
					) {
						clearOverviewCacheForThing(thing);
					}
					return out;
				},

				setConnection: async (input, ctx) =>
					edit(thing, ctx, async () => {
						let baseUrl: string | undefined;
						let origin: string | undefined;
						try {
							if (input.baseUrl !== undefined) {
								baseUrl = normalizePortainerBaseUrl(input.baseUrl);
								origin = extractPortainerOrigin(baseUrl);
							}
						} catch (err) {
							normalizeUserError(err);
						}

						let replacementToken: string | undefined;
						let replacementHint: string | undefined;
						let expectedBaseUrl: string | undefined;
						if (input.keyHandle !== undefined) {
							if (person === undefined)
								throw invalid("args", "Only a person may submit a staged Portainer API key.");
							if (baseUrl === undefined) expectedBaseUrl = (await readOnce(record.value, ctx)).baseUrl;
							const taken = staging.take(person, input.keyHandle);
							try {
								replacementToken = await putSecretWithRetry(secrets, thing, taken.secretBytes, ctx);
								replacementHint = taken.keyHint;
							} finally {
								taken.secretBytes.fill(0);
							}
						}

						let committed: StoredEndpointRecord = EMPTY_STORED_ENDPOINT;
						await record.update((cur) => {
							assertKeyEndpointUnchanged(cur, expectedBaseUrl);
							const nextBaseUrl = baseUrl ?? cur.baseUrl;
							if (nextBaseUrl !== cur.baseUrl && hasStoredCredential(cur) && replacementToken === undefined) {
								throw invalid("args", "portainer: new destination requires API key re-entry", {
									message: messages.message("keyRequiredForNewOrigin"),
								});
							}
							const nextSecret = replacementToken ?? cur.secretToken;
							const nextPending = replacementToken !== undefined ? null : cur.pendingSealed;
							const nextHint = replacementHint ?? cur.keyHint;
							const changedEndpoint = nextBaseUrl !== cur.baseUrl;
							committed = {
								...cur,
								baseUrl: nextBaseUrl,
								origin: origin ?? cur.origin,
								secretToken: nextSecret,
								pendingSealed: nextPending,
								keyHint: nextHint,
								allowInsecureTls: input.allowInsecureTls ?? cur.allowInsecureTls,
								status:
									nextSecret === null && nextPending === null
										? EMPTY_PORTAINER_HEALTH_STATUS
										: changedEndpoint || replacementToken !== undefined
											? { ...EMPTY_PORTAINER_HEALTH_STATUS, state: "unknown" }
											: cur.status,
							};
							return committed;
						}, ctx);

						clearOverviewCacheForThing(thing);
						if (replacementToken !== undefined) {
							await secrets.keepOnly({ thing, tokens: [replacementToken] }, ctx);
						}
						return toEndpointConfig(committed);
					}),

				setApiKey: async ({ keyHandle }, ctx) =>
					edit(thing, ctx, async () => {
						if (person === undefined)
							throw invalid("args", "Only a person may submit a staged Portainer API key.");
						const expectedBaseUrl = (await readOnce(record.value, ctx)).baseUrl;
						const taken = staging.take(person, keyHandle);
						let newSecretToken: string;
						try {
							newSecretToken = await putSecretWithRetry(secrets, thing, taken.secretBytes, ctx);
						} catch (err) {
							taken.secretBytes.fill(0);
							normalizeUserError(err);
						} finally {
							taken.secretBytes.fill(0);
						}

						let committed: StoredEndpointRecord = EMPTY_STORED_ENDPOINT;
						await record.update((cur) => {
							assertKeyEndpointUnchanged(cur, expectedBaseUrl);
							committed = {
								...cur,
								secretToken: newSecretToken,
								pendingSealed: null,
								keyHint: taken.keyHint,
								status: { ...EMPTY_PORTAINER_HEALTH_STATUS, state: "unknown" },
							};
							return committed;
						}, ctx);

						clearOverviewCacheForThing(thing);
						await secrets.keepOnly({ thing, tokens: [newSecretToken] }, ctx);
						return toEndpointConfig(committed);
					}),

				clearApiKey: async (_args, ctx) =>
					edit(thing, ctx, async () => {
						let committed: StoredEndpointRecord = EMPTY_STORED_ENDPOINT;
						await record.update((cur) => {
							committed = {
								...cur,
								secretToken: null,
								pendingSealed: null,
								keyHint: null,
								status: EMPTY_PORTAINER_HEALTH_STATUS,
							};
							return committed;
						}, ctx);

						clearOverviewCacheForThing(thing);
						await secrets.keepOnly({ thing }, ctx);
						return toEndpointConfig(committed);
					}),

				setSafety: async ({ readOnly, allowDestructive }, ctx) =>
					edit(thing, ctx, async () => {
						let committed: StoredEndpointRecord = EMPTY_STORED_ENDPOINT;
						await record.update((cur) => {
							committed = {
								...cur,
								...(readOnly !== undefined ? { readOnly } : {}),
								...(allowDestructive !== undefined ? { allowDestructive } : {}),
							};
							return committed;
						}, ctx);
						clearOverviewCacheForThing(thing);
						return toEndpointConfig(committed);
					}),

				testConnection: async (_args, ctx) =>
					withEndpointAuth(ctx, async (auth, stored) => {
						const { result, health } = await probePortainerConnection(auth, { signal: ctx.abortSignal });
						await record.update((cur) => (sameConnection(cur, stored) ? { ...cur, status: health } : cur), ctx);
						clearOverviewCacheForThing(thing);
						return result;
					}),
			};
		},
	});
});
