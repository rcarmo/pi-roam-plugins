// Server facet for `rcarmo.portainer`:
// - Contributes non-secret personal preferences (`PortainerPanePreference`, `PortainerDefaultFilterPreference`).
// - Serves `PortainerDraft` (signed-in people only) for staging one-time API key handles and pre-make Test connection.
// - Serves `EndpointKind` (`rcarmo.portainer.endpoint`) storing encrypted API keys in `pi.secrets` (`Secrets.put` /
//   `withSecret` / `Secrets.keepOnly`) so keys appear in Vault settings, migrate automatically across vaults,
//   are purged on endpoint deletion, and never enter worker memory or browser responses.

import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	invalid,
	nul,
	obj,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	type Static,
	str,
	type ThingId,
	union,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { serveCredentialCleanup } from "../../shared/saved-connection/credential-cleanup.server.ts";
import { createSavedConnectionGate, type SavedConnectionGuard } from "../../shared/saved-connection/guard.server.ts";
import { assertConnectionScope, publicConnectionStamp } from "../../shared/saved-connection/preferences.server.ts";
import type { ConnectionMatch } from "../../shared/saved-connection/preferences.ts";
import {
	assertPublicPortainerHost,
	DraftProbePolicyError,
	executePortainerRequestCall,
	fetchPortainerOverview,
	overviewFailureMessage,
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
	type PortainerConnectionTestResult,
	PortainerDashboardPreference,
	PortainerDefaultFilterPreference,
	PortainerDraft,
	type PortainerEndpointConfig,
	type PortainerEndpointSummary,
	type PortainerHealthStatus,
	PortainerHealthStatusSchema,
	type PortainerOverview,
	PortainerPanePreference,
	PortainerSandboxTemplatesPreference,
	type SetPortainerConnection,
} from "./contract.ts";
import { serveContainerMachines } from "./machine.server.ts";
import { PORTAINER_MACHINE_RELEASED } from "./machine-contract.ts";
import { refused } from "./machine-policy.ts";
import { machineSourceProblems } from "./machine-source.ts";
import { portainerPlugin } from "./plugin.ts";
import { PortainerSecretStaging } from "./staging.ts";

const StoredEndpointRecordSchema = obj({
	connectionRevision: union([str(), nul()]),
	credentialWriteFence: union([str(), nul()]),
	baseUrl: str(),
	origin: str(),
	secretToken: union([str(), nul()]),
	keyHint: union([str(), nul()]),
	allowInsecureTls: bool(),
	readOnly: bool(),
	allowDestructive: bool(),
	status: PortainerHealthStatusSchema,
});
type StoredEndpointRecord = Static<typeof StoredEndpointRecordSchema>;

const EMPTY_STORED_ENDPOINT: StoredEndpointRecord = {
	connectionRevision: null,
	credentialWriteFence: null,
	baseUrl: "",
	origin: "",
	secretToken: null,
	keyHint: null,
	allowInsecureTls: false,
	readOnly: true,
	allowDestructive: false,
	status: EMPTY_PORTAINER_HEALTH_STATUS,
};

const EndpointRecord = portainerPlugin.thingValue(EndpointKind, "record", {
	version: 3,
	schema: StoredEndpointRecordSchema,
	empty: EMPTY_STORED_ENDPOINT,
	migrate: (old) => {
		const { pendingSealed: _pending, ...stored } = old as Omit<
			StoredEndpointRecord,
			"connectionRevision" | "credentialWriteFence"
		> & {
			readonly connectionRevision?: string | null;
			readonly pendingSealed?: unknown;
		};
		// No outbound operation can turn an old pre-make seal into a saved credential.
		return { ...stored, connectionRevision: stored.connectionRevision ?? null, credentialWriteFence: null };
	},
});

const OVERVIEW_CACHE_TTL_MS = 5_000;

const OVERVIEW_CACHE_LIMIT = 128;

function sameConnection(left: StoredEndpointRecord, right: StoredEndpointRecord): boolean {
	return (
		left.connectionRevision === right.connectionRevision &&
		left.baseUrl === right.baseUrl &&
		left.secretToken === right.secretToken &&
		left.allowInsecureTls === right.allowInsecureTls &&
		left.readOnly === right.readOnly &&
		left.allowDestructive === right.allowDestructive
	);
}

function hasStoredCredential(stored: StoredEndpointRecord): boolean {
	return stored.secretToken !== null;
}

// Legacy records already bind a vault item but have no saved revision. Keep the
// fallback stable over restart and private; a real edit still gets a fresh UUID.
function effectiveConnectionRevision(stored: StoredEndpointRecord): string {
	return (
		stored.connectionRevision ??
		`legacy:${createHash("sha256")
			.update(
				JSON.stringify([
					stored.baseUrl,
					stored.secretToken,
					stored.allowInsecureTls,
					stored.readOnly,
					stored.allowDestructive,
				]),
			)
			.digest("hex")}`
	);
}

const KEY_UNAVAILABLE =
	"Pi could not unlock the saved Portainer API key. Check the vault or replace the key in endpoint Settings.";
const vaultUnavailable = (error: unknown) =>
	valueUnavailable(error) || (error instanceof PluginError && error.code === "pi.secrets.vault-failed");

function changedConnection() {
	return invalid("args", "Portainer endpoint credentials or safety settings changed; retry the operation.");
}

function draftPolicyRefusal(startedAt: number): PortainerConnectionTestResult {
	const checkedAt = Date.now();
	return {
		ok: false,
		checkedAt,
		latencyMs: Math.max(0, checkedAt - startedAt),
		portainerVersion: null,
		environmentCount: 0,
		onlineEnvironmentCount: 0,
		stackCount: 0,
		containerCount: 0,
		error: "Before saving, Portainer can only test public hosts. Choose Save anyway, then use Test connection in Settings.",
	};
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

async function putSecretWithRetry(
	secrets: Reference<typeof Secrets>,
	thing: ThingId,
	value: Uint8Array,
	ctx: Context,
): Promise<string> {
	for (let attempt = 0; ; attempt++) {
		ctx.abortSignal?.throwIfAborted();
		try {
			return await secrets.put({ thing, value }, ctx);
		} catch (err) {
			if (
				err instanceof PluginError &&
				(err.code === "pi.secrets.key-missing" || err.code === "pi.secrets.vault-failed") &&
				attempt < 40
			) {
				await delay(50, undefined, { signal: ctx.abortSignal });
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
	self.contribute(Preferences, [
		PortainerPanePreference,
		PortainerDefaultFilterPreference,
		PortainerDashboardPreference,
		PortainerSandboxTemplatesPreference,
	]);

	const staging = new PortainerSecretStaging();
	const overviewCache = new Map<
		string,
		{ expiresAt: number; stored: StoredEndpointRecord; overview: PortainerOverview }
	>();
	const gate = createSavedConnectionGate<ThingId, StoredEndpointRecord>(sameConnection, changedConnection);
	const CredentialMaintenance = serveCredentialCleanup<StoredEndpointRecord>(
		host,
		portainerPlugin,
		(self, thing) => EndpointRecord.at(self, thing as EndpointId),
		gate.edit,
		putSecretWithRetry,
	);

	const readMachineSource = async (source: EndpointId, ctx: Ctx<PiRoamPrincipal>, context: Context) => {
		const store = await awaitWithContext(ctx.get(EndpointRecord["~owner"].Store, {}), context);
		return (await store.values.get(source, context))?.value as StoredEndpointRecord | undefined;
	};
	const savedSourceProblems = (saved: StoredEndpointRecord | undefined) =>
		machineSourceProblems(saved?.baseUrl ? { ...saved, keyConfigured: hasStoredCredential(saved) } : undefined);
	const probeMachineSource = async (source: EndpointId, ctx: Ctx<PiRoamPrincipal>, context: Context) => {
		const read = () => readMachineSource(source, ctx, context);
		if (!(await read())) return savedSourceProblems(undefined);
		return gate.run(
			source,
			context.abortSignal,
			async () => {
				const saved = await read();
				if (!saved) throw changedConnection();
				return saved;
			},
			read,
			async (saved, guard) => {
				const problems = savedSourceProblems(saved);
				if (!saved?.baseUrl || !saved.secretToken) return problems;
				const bounded = withAbortSignal(guard.signal, context);
				try {
					const secrets = await awaitWithContext(ctx.get(Secrets, {}), bounded);
					await withSecret(secrets, { thing: source, token: saved.secretToken }, () => undefined, bounded);
				} catch (error) {
					if (!vaultUnavailable(error)) throw error;
					problems.unshift("machineSourceVault");
				}
				return problems;
			},
		);
	};
	const machines =
		PORTAINER_MACHINE_RELEASED && process.platform === "linux"
			? serveContainerMachines(
					host,
					async (source, ctx, context, run, publish) => {
						const read = () => readMachineSource(source, ctx, context);
						const secrets = await awaitWithContext(ctx.get(Secrets, {}), context);
						try {
							return await gate.run(
								source,
								context.abortSignal,
								async () => {
									const saved = await read();
									if (!saved || savedSourceProblems(saved).length)
										throw refused("the saved source is ineligible");
									return saved;
								},
								read,
								(saved, guard) =>
									withSecret(
										secrets,
										{ thing: source, token: saved.secretToken! },
										(bytes) =>
											run(
												{
													baseUrl: saved.baseUrl,
													apiKey: new TextDecoder().decode(bytes),
													allowInsecureTls: saved.allowInsecureTls,
													readOnly: saved.readOnly,
													allowDestructive: saved.allowDestructive,
													dispatch: guard.dispatch,
												},
												effectiveConnectionRevision(saved),
												guard.signal,
											),
										withAbortSignal(guard.signal, context),
									),
								publish,
							);
						} catch (error) {
							if (vaultUnavailable(error)) throw refused(KEY_UNAVAILABLE);
							throw error;
						}
					},
					probeMachineSource,
				)
			: undefined;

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
				gate.close();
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
					const startedAt = Date.now();
					try {
						ctx.abortSignal?.throwIfAborted();
						const normalizedUrl = normalizePortainerBaseUrl(baseUrl);
						const staged = staging.peek(person, keyHandle);
						// The draft is available to any signed-in person. Keep the public-only
						// policy here and at DNS resolution; it does not apply to saved Things.
						assertPublicPortainerHost(normalizedUrl);
						const { result } = await probePortainerConnection(
							{
								baseUrl: normalizedUrl,
								apiKey: staged.apiKey,
								allowInsecureTls,
								readOnly: true,
								allowDestructive: false,
							},
							{ signal: ctx.abortSignal, requirePublicAddress: true },
						);
						ctx.abortSignal?.throwIfAborted();
						return result;
					} catch (err) {
						ctx.abortSignal?.throwIfAborted();
						if (err instanceof DraftProbePolicyError) return draftPolicyRefusal(startedAt);
						normalizeUserError(err);
					}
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
	const acceptsPreviousConnection = {
		state: {
			config: ({
				connectionStamp: _stamp,
				...config
			}: PortainerEndpointConfig & { connectionStamp?: string | null }) => config,
		},
		methods: {
			setConnection: { args: (old: SetPortainerConnection) => old },
			testConnection: { args: () => ({}) },
		},
	};
	thingServer(host, EndpointKind, {
		accepts: { 1: acceptsPreviousConnection, 2: acceptsPreviousConnection },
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

			// Pi binds secrets in ordinary Thing making and retires them if the make fails.
			let secretToken: string | null = null;
			let keyHint: string | null = null;

			if (input.keyHandle !== undefined) {
				if (by.kind !== "person") throw invalid("args", "Only a person may submit a staged Portainer API key.");
				const taken = staging.take(by.person, input.keyHandle);
				try {
					const secrets = await ctx.get(Secrets, {});
					secretToken = await putSecretWithRetry(secrets, thing, taken.secretBytes, ctx);
					keyHint = taken.keyHint;
				} finally {
					taken.secretBytes.fill(0);
				}
			}

			const initial: StoredEndpointRecord = {
				connectionRevision: randomUUID(),
				credentialWriteFence: null,
				baseUrl,
				origin,
				secretToken,
				keyHint,
				allowInsecureTls: input.allowInsecureTls ?? EMPTY_STORED_ENDPOINT.allowInsecureTls,
				readOnly: input.readOnly ?? EMPTY_STORED_ENDPOINT.readOnly,
				allowDestructive: input.allowDestructive ?? EMPTY_STORED_ENDPOINT.allowDestructive,
				status: secretToken
					? { ...EMPTY_PORTAINER_HEALTH_STATUS, state: "unknown" }
					: EMPTY_PORTAINER_HEALTH_STATUS,
			};
			await EndpointRecord.start(thing, initial, ctx);
		},
		deleted: async (thing, ctx) => {
			machines?.invalidateSource(thing);
			gate.invalidate(thing);
			clearOverviewCacheForThing(thing);
			await gate.edit(thing, ctx.abortSignal, async () => {
				const secrets = await ctx.get(Secrets, {});
				await secrets.keepOnly({ thing }, ctx);
			});
		},
		implement: ({ thing, workspace, caller, self: objSelf }) => {
			const record = EndpointRecord.at(objSelf, thing);
			const runtime = objSelf.registry(ServerRuntime);
			const secrets = objSelf.get(Secrets, {});
			const person = caller.kind === "person" ? caller.person : undefined;
			const things = objSelf.get(Things, {});

			const store = objSelf.get(EndpointRecord["~owner"].Store, {});
			const readCurrent = async (ctx: Context) =>
				(await store.values.get(thing, ctx))?.value as StoredEndpointRecord | undefined;
			const invalidate = () => {
				machines?.invalidateSource(thing);
				clearOverviewCacheForThing(thing);
				gate.invalidate(thing);
			};

			const credentialEdit = (current: StoredEndpointRecord, expected: StoredEndpointRecord) =>
				sameConnection(current, expected) && current.credentialWriteFence === expected.credentialWriteFence;

			const prepareCredential = (expected: StoredEndpointRecord, raw?: Uint8Array) =>
				// Use a server-owned reference as well as a server-owned context: release
				// of the caller's Thing reference must not interrupt vault journalling.
				runtime.value.host.root(async (ownerCtx) => {
					const maintenance = await ownerCtx.get(CredentialMaintenance, {});
					return maintenance.prepare(
						{
							thing,
							previous: expected.secretToken,
							connectionRevision: expected.connectionRevision,
							credentialWriteFence: expected.credentialWriteFence,
							...(raw !== undefined ? { raw } : {}),
						},
						ownerCtx,
					);
				}, BACKGROUND_CONTEXT);

			const commitEdit = async (
				ctx: Ctx<PiRoamPrincipal>,
				update: (current: StoredEndpointRecord) => StoredEndpointRecord,
			) => {
				const revision = randomUUID();
				const outcome: {
					transition?: { changed: boolean; committed: StoredEndpointRecord };
				} = {};
				await record.update((cur) => {
					ctx.abortSignal?.throwIfAborted();
					if (!cur.baseUrl) throw changedConnection();
					const next = update(cur);
					const changed = !sameConnection(cur, next);
					const committed: StoredEndpointRecord = !changed
						? cur
						: {
								...next,
								connectionRevision: revision,
								status: hasStoredCredential(next)
									? { ...EMPTY_PORTAINER_HEALTH_STATUS, state: "unknown" }
									: EMPTY_PORTAINER_HEALTH_STATUS,
							};
					// Chord settles this overlay at commit; nothing read from it may escape the updater.
					outcome.transition = {
						changed,
						committed: {
							...committed,
							status: { ...committed.status },
						},
					};
					return committed;
				}, ctx);
				const transition = outcome.transition;
				if (!transition) throw changedConnection();
				if (transition.changed) invalidate();
				return transition.committed;
			};

			const checkScope = (match: ConnectionMatch, ctx: Context) =>
				assertConnectionScope(things, caller, EndpointKind.name, thing, workspace, match.scope, ctx);
			const checkStamp = (match: ConnectionMatch, stored: StoredEndpointRecord) => {
				if (publicConnectionStamp(stored.connectionRevision) !== match.stamp) throw changedConnection();
			};

			const checkWorkflowUse = async (ctx: Context) => {
				const live = await things.answerOf({ workspace, thing, callerKey: callerKeyOf(caller) }, ctx);
				if (live?.kind !== EndpointKind.name || !live.ticks.includes("use")) {
					throw invalid("args", "Portainer endpoint Use access is no longer available here.");
				}
			};

			const withEndpointAuth = async <T>(
				ctx: Ctx<PiRoamPrincipal>,
				run: (auth: PortainerAuthConfig, stored: StoredEndpointRecord, signal: AbortSignal) => Promise<T>,
				publish?: (
					result: T,
					stored: StoredEndpointRecord,
					guard: SavedConnectionGuard<StoredEndpointRecord>,
				) => void | Promise<void>,
				onVaultUnavailable?: () => T,
				match?: ConnectionMatch,
				verifyUse = false,
			): Promise<T> => {
				const checkLive = async (call: Context) => {
					if (match) await checkScope(match, call);
					if (verifyUse) await checkWorkflowUse(call);
				};
				try {
					return await gate.run(
						thing,
						ctx.abortSignal,
						async () => {
							await checkLive(ctx);
							const stored = await readCurrent(ctx);
							if (!stored?.baseUrl || stored.secretToken === null) {
								throw invalid("args", "Portainer endpoint has no bound API key. Add one in endpoint Settings.");
							}
							if (match) checkStamp(match, stored);
							return stored;
						},
						() => readCurrent(ctx),
						(stored, guard) => {
							if (stored.secretToken === null) throw changedConnection();
							return withSecret(
								secrets,
								{ thing, token: stored.secretToken },
								(secretBytes) =>
									run(
										{
											baseUrl: stored.baseUrl,
											apiKey: new TextDecoder().decode(secretBytes),
											allowInsecureTls: stored.allowInsecureTls,
											readOnly: stored.readOnly,
											allowDestructive: stored.allowDestructive,
											dispatch:
												match || verifyUse
													? (start, beforeStart) =>
															guard.dispatch(start, async () => {
																await beforeStart?.();
																await checkLive(withAbortSignal(guard.signal, ctx));
															})
													: guard.dispatch,
										},
										stored,
										guard.signal,
									),
								withAbortSignal(guard.signal, ctx),
							).catch((error) => {
								if (onVaultUnavailable && vaultUnavailable(error)) return onVaultUnavailable();
								throw error;
							});
						},
						match || verifyUse
							? async (result, stored, guard) => {
									await checkLive(withAbortSignal(guard.signal, ctx));
									await publish?.(result, stored, guard);
								}
							: publish,
					);
				} catch (err) {
					if (vaultUnavailable(err)) throw invalid("args", KEY_UNAVAILABLE);
					throw err;
				}
			};

			const publishHealth = async (
				status: PortainerHealthStatus,
				guard: SavedConnectionGuard<StoredEndpointRecord>,
				ctx: Ctx<PiRoamPrincipal>,
			) => {
				await record.update((cur) => {
					guard.assertRecordCurrent(cur);
					return { ...cur, status };
				}, ctx);
				await guard.assertCurrent();
			};

			const setConnection = async (
				input: SetPortainerConnection & { match?: ConnectionMatch },
				ctx: Ctx<PiRoamPrincipal>,
			) =>
				gate.edit(thing, ctx.abortSignal, async () => {
					if (input.match) {
						if (
							input.allowInsecureTls === undefined ||
							input.baseUrl !== undefined ||
							input.keyHandle !== undefined
						)
							throw invalid("args", "A saved certificate preference can only change certificate verification.");
						await checkScope(input.match, ctx);
					}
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

					let candidate: string | null = null;
					let hint: string | undefined;
					let expected: StoredEndpointRecord | undefined;
					if (input.keyHandle !== undefined) {
						if (person === undefined)
							throw invalid("args", "Only a person may submit a staged Portainer API key.");
						expected = await readCurrent(ctx);
						if (!expected?.baseUrl) throw changedConnection();
						const taken = staging.take(person, input.keyHandle);
						try {
							// Only the vault put and durable cleanup admission outlive the caller.
							// The connection edit must still commit under the admitted, cancellable context.
							ctx.abortSignal?.throwIfAborted();
							candidate = await prepareCredential(expected, taken.secretBytes);
							if (candidate === null) throw changedConnection();
							hint = taken.keyHint;
						} finally {
							taken.secretBytes.fill(0);
						}
					}

					const committed = await commitEdit(ctx, (cur) => {
						if (input.match) {
							checkStamp(input.match, cur);
							if (!cur.baseUrl.startsWith("https://")) throw changedConnection();
						}
						if (expected && !credentialEdit(cur, expected)) {
							if (expected.baseUrl !== cur.baseUrl) {
								throw invalid("args", "portainer: destination changed during API key replacement", {
									message: messages.message("keyEndpointChanged"),
								});
							}
							throw changedConnection();
						}
						if (
							baseUrl !== undefined &&
							baseUrl !== cur.baseUrl &&
							hasStoredCredential(cur) &&
							candidate === null
						) {
							throw invalid("args", "portainer: new destination requires API key re-entry", {
								message: messages.message("keyRequiredForNewOrigin"),
							});
						}
						return {
							...cur,
							baseUrl: baseUrl ?? cur.baseUrl,
							origin: origin ?? cur.origin,
							secretToken: candidate ?? cur.secretToken,
							keyHint: hint ?? cur.keyHint,
							allowInsecureTls:
								baseUrl !== undefined && baseUrl !== cur.baseUrl
									? false
									: (input.allowInsecureTls ?? cur.allowInsecureTls),
						};
					});
					return toEndpointConfig(committed);
				});

			return {
				summary: () => objSelf.derive([record.value], ([stored]) => toEndpointSummary(stored)),
				// Only a random saved edit ID, never the legacy digest or vault item reference.
				connectionStamp: () =>
					objSelf.derive([record.value], ([stored]) => publicConnectionStamp(stored.connectionRevision)),
				config: () =>
					objSelf.derive([record.value], ([stored]) => ({
						...toEndpointConfig(stored),
						connectionStamp: publicConnectionStamp(stored.connectionRevision),
					})),

				overview: async ({ refresh, environmentId }, ctx) => {
					const cacheKey = `${thing}:${environmentId ?? "default"}`;
					const result = await withEndpointAuth<
						| { kind: "cached"; overview: PortainerOverview }
						| { kind: "fresh"; overview: PortainerOverview; health: PortainerHealthStatus }
						| { kind: "failed"; message: string }
					>(
						ctx,
						async (auth, stored, signal) => {
							// Even a cache hit requires the currently bound key to open locally.
							const cached = overviewCache.get(cacheKey);
							if (!refresh && cached && cached.expiresAt > Date.now() && sameConnection(cached.stored, stored)) {
								return { kind: "cached", overview: cached.overview };
							}
							const { status: _status, ...summary } = toEndpointSummary(stored);
							try {
								return {
									kind: "fresh",
									...(await fetchPortainerOverview(auth, summary, { environmentId, signal })),
								};
							} catch (error) {
								signal.throwIfAborted();
								const message = overviewFailureMessage(auth, error);
								if (message === undefined) throw error;
								return { kind: "failed", message };
							}
						},
						async (result, stored, guard) => {
							if (result.kind === "cached") {
								// Another read may have published a failure while this one opened the key.
								if (overviewCache.get(cacheKey)?.overview !== result.overview) throw changedConnection();
								return;
							}
							if (result.kind === "failed") {
								clearOverviewCacheForThing(thing);
								await publishHealth(
									{
										...EMPTY_PORTAINER_HEALTH_STATUS,
										state: "error",
										checkedAt: Date.now(),
										lastError: result.message,
									},
									guard,
									ctx,
								);
								return;
							}
							await publishHealth(result.health, guard, ctx);
							overviewCache.delete(cacheKey);
							overviewCache.set(cacheKey, {
								expiresAt: Date.now() + OVERVIEW_CACHE_TTL_MS,
								stored,
								overview: result.overview,
							});
							if (overviewCache.size > OVERVIEW_CACHE_LIMIT) {
								const oldest = overviewCache.keys().next().value;
								if (oldest !== undefined) overviewCache.delete(oldest);
							}
						},
						() => ({ kind: "failed", message: KEY_UNAVAILABLE }),
					);
					if (result.kind === "failed") throw invalid("args", result.message);
					return result.overview;
				},

				workflow: async (call, ctx) =>
					withEndpointAuth(
						ctx,
						(auth, _stored, signal) => runPortainerWorkflow(auth, call, { signal }),
						(out) => {
							if (PORTAINER_WORKFLOW_CAPABILITIES[out.workflow]?.mutating) {
								clearOverviewCacheForThing(thing);
							}
						},
						undefined,
						undefined,
						call.workflow === "container.upgrade" || call.workflow === "container.upgrade_many",
					),

				request: async (call, ctx) =>
					withEndpointAuth(
						ctx,
						(auth, _stored, signal) => executePortainerRequestCall(auth, call, { signal }),
						() => {
							if (
								(call.method ?? "GET") !== "GET" ||
								call.requests?.some((item) => (item.method ?? "GET") !== "GET")
							) {
								clearOverviewCacheForThing(thing);
							}
						},
					),

				setConnection,
				setApiKey: (input, ctx) => setConnection(input, ctx),

				clearApiKey: async (_args, ctx) =>
					gate.edit(thing, ctx.abortSignal, async () => {
						const expected = await readCurrent(ctx);
						if (!expected) throw changedConnection();
						ctx.abortSignal?.throwIfAborted();
						if (expected.secretToken !== null) await prepareCredential(expected);
						const committed = await commitEdit(ctx, (cur) => {
							if (!credentialEdit(cur, expected)) throw changedConnection();
							return { ...cur, secretToken: null, keyHint: null };
						});
						return toEndpointConfig(committed);
					}),

				setSafety: async ({ readOnly, allowDestructive }, ctx) =>
					gate.edit(thing, ctx.abortSignal, async () => {
						const committed = await commitEdit(ctx, (cur) => ({
							...cur,
							readOnly: readOnly ?? cur.readOnly,
							allowDestructive: allowDestructive ?? cur.allowDestructive,
						}));
						return toEndpointConfig(committed);
					}),

				testConnection: async ({ match }, ctx) => {
					const { result } = await withEndpointAuth(
						ctx,
						(auth, _stored, signal) => probePortainerConnection(auth, { signal }),
						async ({ health }, _stored, guard) => {
							await publishHealth(health, guard, ctx);
							clearOverviewCacheForThing(thing);
						},
						undefined,
						match,
					);
					return result;
				},
			};
		},
	});
});
