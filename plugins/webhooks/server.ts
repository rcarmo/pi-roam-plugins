// Server facet for `rcarmo.webhooks`:
// - serves the webhook kind: its settings and rate limit (thing values), its token (Pi's vault), its address on every
//   host name the Pi answers on, and its 30-day history (SQLite log);
// - serves the seeded Pi-wide limits (request-body cap and rate limit);
// - answers `GET|POST /x/rcarmo.webhooks/<webhook>`: no token, no script and no model. With the token (Bearer or
//   `?token=`), within the limits, it evaluates any script. It admits a prompt only when one is requested.

import { isUtf8 } from "node:buffer";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
	type Context,
	type Ctx,
	contribute,
	defineFacet,
	type FacetHost,
	idOf,
	invalid,
	type JsonValue,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	reportError,
	type SessionId,
	str,
	type ThingId,
	ThingPlace,
	ThingsList,
	until,
	uuidv7,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	Http,
	type HttpRequest,
	type HttpResponse,
	type HttpRoute,
	OneThing,
	ServerRuntime,
	Things,
	thingServer,
	WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { listOffers } from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { AgentKind, type AgentThingId, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DEFAULT_WEBHOOK_LIMITS,
	DEFAULT_WEBHOOK_SETTINGS,
	EMPTY_REDIRECTS,
	type InvocationStatus,
	messages,
	type ScriptOutcome,
	type WebhookHistory,
	type WebhookId,
	WebhookKind,
	WebhookLimit,
	WebhookLimitsKind,
	WebhookLimitsValue,
	type WebhookMethod,
	type WebhookRedirects,
	WebhookSettings,
	type WebhookSettingsPatch,
	type WebhookTestRequest,
	webhookPath,
} from "./contract.ts";
import { executeDecision } from "./delivery.ts";
import { type ScriptEvaluation, SessionWebhookScripts, SessionWebhooksBridge } from "./own.ts";
import { webhooksPlugin } from "./plugin.ts";
import {
	createWebhookToken,
	defaultPrompt,
	deliveryId,
	KeyedQueue,
	MinuteWindow,
	payloadPreview,
	requestToken,
	type ScriptRequest,
	scriptRequest,
	tokensMatch,
} from "./policy.ts";
import { DEFAULT_REDIRECT, normalizeRedirects, redirectFingerprint, redirectUrl, replayRedirect } from "./redirect.ts";
import { InvocationLog } from "./store.ts";

const WORKER_READY_TIMEOUT_MS = 15_000;
const ROOT_MAIN_CONVERSATION = "1" as ConversationKey;
const GLOBAL_WINDOW = "*";
/** What a thing id looks like (a UUID's characters); the route looks up nothing else. */
const THING_ID = /^[0-9a-f-]{8,64}$/;
/** Refused authentications a client may make per minute before it gets 429 without any lookup. */
const FAILED_AUTH_PER_MINUTE = 30;
// GET can enqueue work too. Don't cache responses or let a query token become a referrer.
const RESPONSE_HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

/** 429 with the seconds until a retry fits. */
function tooMany(seconds: number): HttpResponse {
	return {
		kind: "json",
		status: 429,
		value: { ok: false, error: "Too many requests.", retryAfter: seconds },
		headers: { ...RESPONSE_HEADERS, "retry-after": String(seconds) },
	};
}

const UNAUTHORIZED = json(401, { ok: false, error: "Unauthorized." });

/** A webhook's settings, rate limit and vault handle: values of its thing. */
const Settings = webhooksPlugin.thingValue(WebhookKind, "webhook-settings", {
	version: 2,
	migrate: (old) => ({ ...(old as Omit<WebhookSettings, "redirects">), redirects: EMPTY_REDIRECTS }),
	schema: WebhookSettings,
	empty: DEFAULT_WEBHOOK_SETTINGS,
});
const Limit = webhooksPlugin.thingValue(WebhookKind, "webhook-rate", {
	version: 1,
	schema: WebhookLimit,
	empty: { perMinute: 0 },
});
const TokenHandle = webhooksPlugin.thingValue(WebhookKind, "webhook-token", {
	version: 1,
	schema: str({ max: 400 }),
	empty: "",
});
/** The Pi-wide limits: a value of the seeded limits thing. */
const Limits = webhooksPlugin.thingValue(WebhookLimitsKind, "pi-limits", {
	version: 1,
	schema: WebhookLimitsValue,
	empty: DEFAULT_WEBHOOK_LIMITS,
});

function json(status: number, value: JsonValue): HttpResponse {
	return { kind: "json", status, value, headers: RESPONSE_HEADERS };
}

function methodNotAllowed(method: string, accepted: readonly WebhookMethod[]): HttpResponse {
	return {
		kind: "json",
		status: 405,
		value: { ok: false, error: `${method} isn't accepted here.` },
		headers: { ...RESPONSE_HEADERS, allow: accepted.join(", ") },
	};
}

function errorText(error: unknown, clean = (text: string) => text): string {
	return clean(error instanceof Error ? error.message : String(error)).slice(0, 2_000);
}

function refuse(message: string, key: "notInSession" | "modelNotOffered" | "tokenUnavailable"): never {
	throw invalid("args", `rcarmo.webhooks: ${message}`, { message: messages.message(key) });
}

/** Puts `value` in Pi's vault for `thing`, waiting for a cold Pi's file vault (it provisions as Pi starts). */
async function putSecret(
	secrets: Reference<typeof Secrets>,
	thing: ThingId,
	value: Uint8Array,
	ctx: Context,
): Promise<string> {
	for (let attempt = 0; ; attempt++) {
		ctx.abortSignal?.throwIfAborted();
		try {
			return await secrets.put({ thing, value }, ctx);
		} catch (error) {
			if (
				error instanceof PluginError &&
				(error.code === "pi.secrets.key-missing" || error.code === "pi.secrets.vault-failed") &&
				attempt < 40
			) {
				await delay(50, undefined, { signal: ctx.abortSignal });
				continue;
			}
			throw error;
		}
	}
}

async function readOnce<T>(member: Watchable<T>, context: Context): Promise<T> {
	const watch = await member.watch(context);
	try {
		return watch.value;
	} finally {
		await watch.stop();
	}
}

/** The session a webhook lives in; refused when it lives anywhere else. */
async function sessionOf(root: Ctx<PiRoamPrincipal>, workspace: WorkspaceId): Promise<SessionId> {
	const kind = await root.get(WorkspaceKindOf, { workspace });
	try {
		const name = await until(kind.kind, () => true, root);
		if (name !== SessionWorkspace.name) refuse("a webhook delivers only from inside a session", "notInSession");
	} finally {
		kind.release();
	}
	const things = await root.get(Things, {});
	try {
		const [found] = await things.archivedOf({ workspaces: [workspace] }, root);
		if (!found || found.archived) refuse("the webhook's session is gone or archived", "notInSession");
	} finally {
		things.release();
	}
	return workspace as unknown as SessionId;
}

/** Where a webhook lives now, as the server sees it. */
async function placeOf(root: Ctx<PiRoamPrincipal>, thing: ThingId): Promise<WorkspaceId> {
	const place = await root.get(ThingPlace, { thing });
	try {
		const workspace = (await until(place.workspace, () => true, root)) as WorkspaceId;
		if (!workspace) throw new Error("The webhook is gone.");
		return workspace;
	} finally {
		place.release();
	}
}

/** Refuses `model` unless the session offers it to its own agents. */
async function checkModel(root: Ctx<PiRoamPrincipal>, session: SessionId, model: ModelChoice | null): Promise<void> {
	if (model === null) return;
	const models = await root.get(SessionModels, { workspace: session as unknown as WorkspaceId, agents: "own" });
	try {
		if (!(await listOffers(models, model, root))) refuse("the session doesn't offer that model", "modelNotOffered");
	} finally {
		models.release();
	}
}

/** The session's main conversation, from its agent thing. */
async function mainConversation(root: Ctx<PiRoamPrincipal>, session: SessionId): Promise<ConversationKey> {
	const workspace = session as unknown as WorkspaceId;
	const list = await root.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
	let agentThing: AgentThingId;
	try {
		const listed = await readOnce(list.list, root);
		const row = listed.rows.findLast((found) => !found.hidden && found.letIn === true);
		const resolved = row === undefined ? undefined : idOf(AgentKind, row);
		if (resolved === undefined) throw new Error("The session has no agent to deliver to.");
		agentThing = resolved as unknown as AgentThingId;
	} finally {
		list.release();
	}
	const agent = await root.get(AgentKind.contract, { workspace, thing: agentThing });
	try {
		return (await until(agent.main, (key) => key !== null, root)) ?? ROOT_MAIN_CONVERSATION;
	} finally {
		agent.release();
	}
}

/** Holds the server-only session bridge for one operation. */
async function inWorker<T>(
	root: Ctx<PiRoamPrincipal>,
	session: SessionId,
	run: (bridge: Reference<typeof SessionWebhooksBridge>) => Promise<T>,
): Promise<T> {
	const bridge = await root.get(SessionWebhooksBridge, { session }, { readyTimeout: WORKER_READY_TIMEOUT_MS });
	try {
		return await run(bridge);
	} finally {
		bridge.release();
	}
}

async function evaluate(
	root: Ctx<PiRoamPrincipal>,
	session: SessionId,
	script: string,
	request: ScriptRequest,
	redirects: WebhookRedirects,
): Promise<ScriptEvaluation> {
	if (script.trim() === "") {
		const blank = { ok: true, value: null, output: [], error: null };
		return redirects.defaultUrl === null
			? { ...blank, prompt: defaultPrompt(request) }
			: { ...blank, prompt: null, redirectTo: DEFAULT_REDIRECT };
	}
	const bridge = await root.get(SessionWebhookScripts, { session }, { readyTimeout: WORKER_READY_TIMEOUT_MS });
	try {
		return await bridge.evaluate({ script, request }, root);
	} finally {
		bridge.release();
	}
}

function checkRedirectSettings(redirects: WebhookRedirects, token?: string): WebhookRedirects {
	try {
		const checked = normalizeRedirects(redirects);
		if (token !== undefined) {
			const names = checked.named.map(({ name }) => name);
			if (checked.defaultUrl !== null) names.push(DEFAULT_REDIRECT);
			if (names.some((name) => redirectUrl(checked, name, token) === null)) {
				throw new Error("A redirect destination cannot contain the webhook token.");
			}
		}
		return checked;
	} catch (error) {
		throw invalid("args", `rcarmo.webhooks: ${errorText(error)}`);
	}
}

function redirect(to: string): HttpResponse {
	return { kind: "redirect", status: 303, to, headers: RESPONSE_HEADERS };
}

// Project current results to the exact v1 shape for existing Chord consumers.
const previousSettings = ({ redirects: _redirects, ...settings }: WebhookSettings) => settings;
const previousOutcome = ({ redirect: _redirect, ...outcome }: ScriptOutcome) => outcome;

function testRequest(sample: WebhookTestRequest, webhook: { id: string; name: string }, path: string): ScriptRequest {
	const body = sample.method === "GET" ? "" : (sample.body ?? "");
	return scriptRequest({
		method: sample.method,
		path,
		query: new URLSearchParams(sample.query ?? ""),
		headers: (sample.headers ?? []).map(({ name, value }) => [name, value] as const),
		body,
		bodyIsUtf8: body.isWellFormed(),
		webhook,
		receivedAtMs: Date.now(),
	});
}

async function readBody(
	request: HttpRequest,
	limit: number,
): Promise<{ ok: true; body: string; utf8: boolean } | { ok: false; status: number }> {
	if (request.method === "GET") return { ok: true, body: "", utf8: true };
	const chunks: Uint8Array[] = [];
	try {
		for await (const chunk of request.body(limit)) chunks.push(chunk);
	} catch (error) {
		const status = (error as { status?: unknown }).status;
		return { ok: false, status: status === 413 ? 413 : 400 };
	}
	const raw = Buffer.concat(chunks);
	return { ok: true, body: raw.toString("utf8"), utf8: isUtf8(raw) };
}

export default defineFacet((host: FacetHost<PiRoamPrincipal>) => {
	let log: InvocationLog | undefined;
	let logDir: string | undefined;
	let runtime: ServerRuntime | undefined;
	const listeners = new Map<string, Set<() => void>>();
	const windows = new MinuteWindow();
	const failures = new MinuteWindow();
	const retries = new KeyedQueue();

	const openLog = (dataDir: string): InvocationLog => {
		if (log === undefined || logDir !== dataDir) {
			log?.close();
			logDir = dataDir;
			log = new InvocationLog(join(dataDir, "webhooks", "invocations.sqlite"));
		}
		return log;
	};

	// History holders refresh after a write; a failing refresh is reported and never changes a delivery's outcome.
	const changed = (thing: string) => {
		for (const listener of listeners.get(thing) ?? []) {
			try {
				listener();
			} catch (error) {
				reportError("rcarmo.webhooks: history refresh failed", errorText(error));
			}
		}
	};

	contribute(host, webhooksPlugin.id("runtime"), (runtimeSelf) => {
		const server = runtimeSelf.registry(ServerRuntime);
		runtimeSelf.open(
			async () => {
				runtime = server.value;
				return null;
			},
			async () => {
				log?.close();
				log = undefined;
				logDir = undefined;
				runtime = undefined;
			},
		);
	});

	const requireRuntime = (): ServerRuntime => {
		if (runtime === undefined) throw new Error("rcarmo.webhooks: the server isn't ready");
		return runtime;
	};

	const record = (thing: string, write: Omit<Parameters<InvocationLog["record"]>[0], "webhook">) => {
		const done = openLog(requireRuntime().dataDir).record({ webhook: thing, ...write });
		changed(thing);
		return done;
	};

	thingServer(host, WebhookLimitsKind, {
		values: [Limits],
		implement: ({ thing, self }) => {
			const limits = Limits.at(self, thing);
			return {
				limits: () => limits.value,
				change: async (patch, ctx) => {
					await limits.update((current) => ({ ...current, ...patch }), ctx);
					return limits.value.value;
				},
			};
		},
	});

	thingServer(host, WebhookKind, {
		accepts: {
			1: {
				state: {
					settings: previousSettings,
					history: ({ rows, total }) => ({
						total,
						rows: rows.map(({ status, ...row }) => ({
							...row,
							status: status === "redirected" ? ("delivered" as const) : status,
						})),
					}),
				},
				methods: { configure: { args: (old) => old, result: previousSettings }, test: { result: previousOutcome } },
			},
		},
		values: [Settings, Limit, TokenHandle],
		making: async ({ thing, workspace, input }, ctx) => {
			const server = requireRuntime();
			const token = createWebhookToken();
			const settings = {
				...DEFAULT_WEBHOOK_SETTINGS,
				...input,
				redirects: checkRedirectSettings(input.redirects ?? EMPTY_REDIRECTS, token),
			};
			await server.host.root(async (root) => {
				const session = await sessionOf(root, workspace);
				await checkModel(root, session, settings.model);
			}, ctx);
			const secrets = await ctx.get(Secrets, {});
			const handle = await putSecret(secrets, thing, new TextEncoder().encode(token), ctx);
			await TokenHandle.start(thing, handle, ctx);
			await Settings.start(thing, settings, ctx);
		},
		deleted: async (thing) => {
			// Pi's Things store retires vault values bound to this Thing. Only history and rate state are ours to drop.
			windows.forget(thing);
			if (runtime !== undefined) openLog(runtime.dataDir).forget(thing);
			changed(thing);
		},
		implement: ({ thing, self }) => {
			const settings = Settings.at(self, thing);
			const limit = Limit.at(self, thing);
			const handle = TokenHandle.at(self, thing);
			const server = self.registry(ServerRuntime);
			const secrets = self.get(Secrets, {});
			const path = webhookPath(thing);
			const historyCell = self.writable<WebhookHistory>(openLog(server.value.dataDir).history(thing));
			self.onLive(async (ctx) => {
				const listener = () => historyCell.set(openLog(server.value.dataDir).history(thing));
				const set = listeners.get(thing) ?? new Set();
				set.add(listener);
				listeners.set(thing, set);
				try {
					listener();
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) return resolve();
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					set.delete(listener);
					if (set.size === 0) listeners.delete(thing);
				}
			});

			const readToken = async (ctx: Ctx<PiRoamPrincipal>): Promise<string> => {
				const current = handle.value.value;
				if (current === "") refuse("the webhook has no token", "tokenUnavailable");
				try {
					return await withSecret(
						secrets,
						{ thing, token: current },
						(bytes) => new TextDecoder().decode(bytes),
						ctx,
					);
				} catch (error) {
					if (valueUnavailable(error)) refuse("Pi's vault can't read the token: rotate it", "tokenUnavailable");
					throw error;
				}
			};

			return {
				settings: () => settings.value,
				rateLimit: () => limit.value,
				address: () =>
					self.derive([self.registry(Http)], ([router]) => ({
						path,
						origins: [...router.hosts].sort().map((name) => `https://${name}`),
					})),
				history: () => self.derive([historyCell], ([value]) => value),
				configure: async (patch: WebhookSettingsPatch, ctx) => {
					if (patch.model !== undefined && patch.model !== null) {
						const model = patch.model;
						await server.value.host.root(async (root) => {
							const session = await sessionOf(root, await placeOf(root, thing));
							await checkModel(root, session, model);
						}, ctx);
					}
					const { expectedRedirects, redirects, ...changes } = patch;
					const tokenForRedirects =
						redirects !== undefined &&
						(redirects.defaultUrl !== null || redirects.named.length > 0) &&
						handle.value.value !== ""
							? await readToken(ctx)
							: undefined;
					const checked =
						redirects === undefined ? undefined : checkRedirectSettings(redirects, tokenForRedirects);
					await settings.update((current) => {
						if (expectedRedirects !== undefined && !isDeepStrictEqual(current.redirects, expectedRedirects)) {
							throw invalid(
								"args",
								"Redirect destinations changed. Revert your draft to load the latest settings.",
							);
						}
						return { ...current, ...changes, redirects: checked ?? current.redirects };
					}, ctx);
					return settings.value.value;
				},
				token: async (ctx) => ({ token: await readToken(ctx) }),
				rotateToken: async (ctx) => {
					const fresh = createWebhookToken();
					const value = new TextEncoder().encode(fresh);
					const current = handle.value.value;
					if (current === "") {
						const next = await putSecret(secrets, thing, value, ctx);
						await handle.update(() => next, ctx);
					} else {
						await secrets.replace({ thing, token: current, value }, ctx);
					}
					return { token: fresh };
				},
				test: async ({ request, script }, ctx) => {
					const current = settings.value.value;
					const name = await server.value.host.root(async (root) => {
						const things = await root.get(Things, {});
						try {
							return (await things.nameOf({ thing }, root)) ?? "Webhook";
						} finally {
							things.release();
						}
					}, ctx);
					const sample = testRequest(request, { id: thing, name }, path);
					return server.value.host.root(async (root) => {
						const session = await sessionOf(root, await placeOf(root, thing));
						const { redirectTo, ...outcome } = await evaluate(
							root,
							session,
							script ?? current.script,
							sample,
							current.redirects,
						);
						return redirectTo === undefined
							? outcome
							: {
									...outcome,
									redirect: { to: redirectTo, url: redirectUrl(current.redirects, redirectTo) },
								};
					}, ctx);
				},
				setRateLimit: async (next, ctx) => {
					await limit.update(() => next, ctx);
					return limit.value.value;
				},
			};
		},
	});

	/** The Pi-wide limits now (their defaults while the seeded thing is being made). */
	const piLimits = async (root: Ctx<PiRoamPrincipal>): Promise<WebhookLimitsValue> => {
		const one = await root.get(OneThing, { kind: WebhookLimitsKind.name });
		try {
			const thing = await readOnce(one.thing, root);
			if (!thing) return DEFAULT_WEBHOOK_LIMITS;
			const store = await root.get(Limits["~owner"].Store, {});
			try {
				const stored = await store.values.get(thing, root);
				return (stored?.value as WebhookLimitsValue | undefined) ?? DEFAULT_WEBHOOK_LIMITS;
			} finally {
				store.release();
			}
		} finally {
			one.release();
		}
	};

	/** A value of a webhook as stored (`undefined`: never written). */
	const storedValue = async <T>(
		root: Ctx<PiRoamPrincipal>,
		value: { readonly "~owner": { readonly Store: unknown } },
		thing: string,
	): Promise<T | undefined> => {
		const Store = value["~owner"].Store as (typeof Settings)["~owner"]["Store"];
		const store = await root.get(Store, {});
		try {
			return (await store.values.get(thing as ThingId, root))?.value as T | undefined;
		} finally {
			store.release();
		}
	};

	const handleHook = async (request: HttpRequest, ctx: Ctx<PiRoamPrincipal>): Promise<HttpResponse> => {
		const server = runtime;
		if (server === undefined) return json(503, { ok: false, error: "Webhooks are not ready." });
		const thing = (request.params.thing ?? "") as WebhookId;
		const provided = requestToken(request.headers, request.query);
		// No token, no script, no model: nothing past these checks runs without the webhook's token. Every refusal
		// answers the same 401, so an address tells nothing about which ids are webhooks.
		if (provided === undefined) return UNAUTHORIZED;
		// A client that failed too often in the last minute is refused before any lookup or vault read.
		const client = `auth:${request.remoteAddress ?? "unknown"}`;
		if (failures.full(client, FAILED_AUTH_PER_MINUTE)) {
			return tooMany(failures.retryAfter(client, FAILED_AUTH_PER_MINUTE));
		}
		const refused = () => {
			failures.note(client);
			return UNAUTHORIZED;
		};
		return server.host.root(async (root) => {
			const things = await root.get(Things, {});
			let kind: string | null;
			try {
				// Only an id-shaped value is looked up; anything else is refused as an unknown id.
				kind = THING_ID.test(thing) ? await things.kindOf({ thing }, root) : null;
			} finally {
				things.release();
			}
			if (kind !== WebhookKind.name) return refused();
			const handle = await storedValue<string>(root, TokenHandle, thing);
			if (!handle) return refused();
			const secrets = await root.get(Secrets, {});
			let accepted: boolean;
			try {
				accepted = await withSecret(
					secrets,
					{ thing, token: handle },
					(bytes) => tokensMatch(bytes, provided),
					root,
				);
			} catch (error) {
				if (valueUnavailable(error)) return refused();
				throw error;
			} finally {
				secrets.release();
			}
			if (!accepted) return refused();

			const settings = (await storedValue<WebhookSettings>(root, Settings, thing)) ?? DEFAULT_WEBHOOK_SETTINGS;
			if (!settings.enabled) return json(403, { ok: false, error: "The webhook is disabled." });
			// Chord routes HEAD through GET when no HEAD route exists. Check the actual method before any delivery work.
			const method = request.method;
			if ((method !== "GET" && method !== "POST") || !settings.methods.includes(method)) {
				return methodNotAllowed(method, settings.methods);
			}

			const limits = await piLimits(root);
			const body = await readBody(request, limits.maxPayloadBytes);
			if (!body.ok) {
				return json(body.status, {
					ok: false,
					error:
						body.status === 413
							? `The body is larger than ${limits.maxPayloadBytes} bytes.`
							: "The body could not be read.",
				});
			}
			const names = await root.get(Things, {});
			let name: string;
			try {
				name = (await names.nameOf({ thing }, root)) ?? "Webhook";
			} finally {
				names.release();
			}
			const shaped = scriptRequest({
				method,
				path: request.path,
				query: request.query,
				headers: request.headers.entries(),
				body: body.body,
				bodyIsUtf8: body.utf8,
				token: provided,
				webhook: { id: thing, name },
				receivedAtMs: Date.now(),
			});
			// Also keep the credential out of our log if a sender echoed it in another field.
			const redact = (text: string) => text.replaceAll(provided, "[redacted]");
			const preview = payloadPreview(method, body.body, shaped.query, redact);
			const given = deliveryId(request.headers, provided);
			const requestId = given ?? `webhook-${uuidv7()}`;
			const note = (status: InvocationStatus, error: string | null, redirectKey?: string) =>
				record(thing, {
					method,
					requestId,
					status,
					error,
					payloadPreview: preview,
					...(redirectKey === undefined ? {} : { redirectKey }),
				});

			const own = (await storedValue<{ perMinute: number }>(root, Limit, thing))?.perMinute ?? 0;
			// Both limits are checked before either counts the request: a refusal by one takes no slot of the other.
			const overGlobal = windows.full(GLOBAL_WINDOW, limits.perMinute);
			const overOwn = own > 0 && windows.full(thing, own);
			if (overGlobal || overOwn) {
				note("throttled", null);
				return tooMany(
					Math.max(
						overGlobal ? windows.retryAfter(GLOBAL_WINDOW, limits.perMinute) : 0,
						overOwn ? windows.retryAfter(thing, own) : 0,
					),
				);
			}
			windows.note(GLOBAL_WINDOW);
			if (own > 0) windows.note(thing);
			const process = async () => {
				let sent = false;
				try {
					ctx.abortSignal?.throwIfAborted();
					const session = await sessionOf(root, await placeOf(root, thing));
					const current = async () =>
						(await storedValue<WebhookSettings>(root, Settings, thing)) ?? DEFAULT_WEBHOOK_SETTINGS;
					const active = await current();
					if (!active.enabled) return json(403, { ok: false, error: "The webhook is disabled." });
					if (!active.methods.includes(method)) return methodNotAllowed(method, active.methods);
					const recheck = async () => {
						if (
							session !== (await sessionOf(root, await placeOf(root, thing))) ||
							!isDeepStrictEqual(active, await current())
						) {
							throw new Error("The webhook's settings or session changed during delivery.");
						}
					};
					const completed = given === undefined ? undefined : openLog(server.dataDir).completed(thing, given);
					if (completed !== undefined) {
						const to =
							completed.redirectKey === null
								? null
								: replayRedirect(active.redirects, completed.redirectKey, provided);
						const duplicate = note("duplicate", null);
						return to === null
							? json(200, { ok: true, duplicate: true, sent: false, invocationId: duplicate.id, requestId })
							: redirect(to);
					}
					const outcome = await evaluate(root, session, active.script, shaped, active.redirects);
					const result = await executeDecision(outcome, {
						findDestination: (name) => redirectUrl(active.redirects, name, provided),
						checkCurrent: recheck,
						submit: async (prompt) => {
							await checkModel(root, session, active.model);
							const conversation = await mainConversation(root, session);
							await inWorker(root, session, (bridge) =>
								bridge.deliver(
									{
										webhook: thing,
										conversation,
										requestId,
										model: active.model,
										location: active.location,
										prompt,
									},
									root,
								),
							);
						},
					});
					sent = result.sent;
					if (result.kind === "failed") throw result.error;
					if (result.kind === "redirect") {
						note("redirected", null, redirectFingerprint(result.name, result.url));
						return redirect(result.url);
					}
					const done = note(sent ? "delivered" : "ignored", null);
					return json(sent ? 200 : 202, { ok: true, duplicate: false, sent, invocationId: done.id, requestId });
				} catch (error) {
					const message = errorText(error, redact);
					// If admission succeeded before the redirect was withheld, a same-key retry must not resubmit it.
					const failed = note(sent ? "delivered" : "failed", message);
					return json(502, { ok: false, error: message, invocationId: failed.id, requestId });
				}
			};
			// Only same-key requests serialize here. The worker separately orders turns per conversation.
			return given === undefined ? process() : retries.run(`${thing}:${given}`, process);
		}, ctx);
	};

	contribute(host, webhooksPlugin.id("routes"), (routeSelf) => {
		const route: HttpRoute = (request, ctx) => handleHook(request, ctx as Ctx<PiRoamPrincipal>);
		// Bookmarklets send a cross-site, credential-in-URL request without a Pi sign-in. No CORS headers are sent.
		routeSelf.contribute(Http, {
			routes: {
				[`GET ${webhooksPlugin.route(":thing")}`]: { crossSite: true, handler: route },
				[`POST ${webhooksPlugin.route(":thing")}`]: { crossSite: true, handler: route },
			},
		});
	});
});
