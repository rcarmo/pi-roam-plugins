import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	createHost,
	defineFacet,
	type PiRoamPrincipal,
	Server,
	type SessionId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { builtInKindOf, ModelProvider, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { Gives, OneThing, OwnerAccess, SessionAccess, ThingRecords, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { standInValue } from "../../../shared/test/tree.ts";
import { fetchCodexSubscriptionUsage } from "../adapters.ts";
import {
	type SubscriptionAccount,
	type SubscriptionScope,
	Subscriptions,
	SubscriptionsWorkerReader,
} from "../contract.ts";
import facet, { admitSubscriptions, resolveScopedAccounts } from "../server.ts";

const direct = "direct" as ProviderId;
const codex = "codex" as ProviderId;
const work = "work" as SessionId;
const home = "home" as SessionId;
const types = new Map([
	[direct, "openai"],
	[codex, "openai-codex"],
	["key", "openrouter"],
	["mistral", "mistral"],
	["minimax", "minimax"],
	["minimax-cn", "minimax-cn"],
	["zai", "zai"],
	["zai-coding-cn", "zai-coding-cn"],
	["radius", "radius"],
]);
const rows = [...types].map(([thing, type]) => ({
	thing,
	name: thing,
	kind: thing === "radius" ? "pi.radius.models" : `pi.providers.${type}`,
	implements: ModelProvider.name,
}));

// Stand in for the actual server contracts. Keep the listed rows deliberately wider than the live Use grants.
function providers() {
	const calls: string[] = [];
	const grants = new Map<string, string[]>([
		[work, [direct]],
		[home, [codex]],
	]);
	const state = {
		method: "oauth",
		status: "signedIn",
		source: "stored",
		where: "file",
		expires: Date.now() + 120000,
		access: "fake-access",
		accountId: "test-account",
		refresh: () => {},
		multiple: false,
	};
	const server = {
		...BACKGROUND_CONTEXT,
		get: async (
			contract: unknown,
			{ thing, workspace, agents }: { thing: string; workspace: string; agents: string },
		) => {
			if (contract === SessionModels) {
				calls.push(`scope:${workspace}:${agents}`);
				if (!grants.has(workspace)) throw new Error("Unavailable");
				return {
					complete: constant(true),
					providers: {
						get value() {
							return grants.get(workspace);
						},
					},
					listed: constant({ rows: rows.map((r) => ({ provider: r.thing, name: r.name })) }),
				};
			}
			if (contract === Things)
				return {
					kindOf: async ({ thing }: { thing: string }) => {
						calls.push(`kind:${thing}`);
						return rows.find((r) => r.thing === thing)?.kind;
					},
				};
			if (contract === OneThing) return { thing: constant("radius-account") };
			if (contract === ThingRecords)
				return {
					records: {
						ofThing: {
							page: async ({ thing }: { thing: string }) => {
								calls.push(`records:${thing}`);
								if (thing === "key") return { items: [] };
								return { items: state.multiple ? [{ token: "a" }, { token: "b" }] : [{ token: "a" }] };
							},
						},
					},
				};
			if (contract === Secrets) {
				calls.push("secrets");
				return {
					get: async ({ thing }: { thing: string }) => {
						calls.push(`vault:${thing}`);
						return new TextEncoder().encode(
							JSON.stringify({
								type: "oauth",
								access: state.access,
								expires: state.expires,
								accountId: state.accountId,
							}),
						);
					},
				};
			}
			const providerType = types.get(thing);
			if (providerType && contract === builtInKindOf(providerType)?.contract) {
				calls.push(`metadata:${thing}`);
				return {
					info:
						state.method === "missing"
							? undefined
							: constant({ providerType, method: state.method, status: state.status }),
					get source() {
						return state.source === "missing" ? undefined : constant({ kind: state.source, where: state.where });
					},
					authorize: async (target: object) => {
						assert.deepEqual(target, {});
						calls.push(`authorize:${thing}`);
						state.refresh();
						return { auth: { apiKey: "configured-key" } };
					},
				};
			}
			throw new Error("Unexpected server contract");
		},
	} as unknown as Ctx<PiRoamPrincipal>;
	return { calls, server, state, grants };
}

async function resolveSessionAccounts(server: Ctx<PiRoamPrincipal>, workspace: SessionId, provider?: ProviderId) {
	const scope = { workspace, agents: "own" } as const;
	const models = await server.get(SessionModels, scope);
	return resolveScopedAccounts(server, scope, models, (id) => models.providers.value.includes(id), provider);
}

it("classifies stored OAuth using both public fields before inspecting any OpenAI or Codex secret", async () => {
	for (const id of [direct, codex]) {
		for (const settings of [
			{ source: "config-value", where: "file" },
			{ source: "config-value", where: "app" },
			{ source: "none" },
			{ source: "missing" },
			{ method: "missing" },
			{ method: "api_key" },
		]) {
			const { calls, server, state, grants } = providers();
			grants.set(work, [direct, codex]);
			Object.assign(state, settings);
			assert.deepEqual(await resolveSessionAccounts(server, work, id), []);
			assert.deepEqual(calls, ["scope:work:own", `kind:${id}`, `metadata:${id}`]);
		}
	}
});

it("returns direct OAuth status only; a targeted read never opens the vault or refreshes Codex", async () => {
	const { calls, server, state } = providers();
	for (const status of ["signedIn", "signInAgain"]) {
		state.status = status;
		assert.deepEqual(await resolveSessionAccounts(server, work, direct), [
			{ providerId: direct, thingKind: "pi.providers.openai", accountName: direct, provider: "openai", status },
		]);
	}
	assert.deepEqual(
		calls.filter((c) => !c.startsWith("scope:")),
		["kind:direct", "metadata:direct", "kind:direct", "metadata:direct"],
	);
});

it("uses only fresh persisted Codex auth and its matching account after refresh", async () => {
	const { calls, server, state } = providers();
	state.expires = 1;
	assert.deepEqual(await resolveSessionAccounts(server, home), []);
	assert.ok(calls.includes("authorize:codex"));
	state.refresh = () => {
		state.expires = Date.now() + 120000;
		state.access = "rotated";
		state.accountId = "rotated-id";
	};
	const [account] = await resolveSessionAccounts(server, home);
	assert.ok(account && account.provider === "openai-codex");
	assert.equal(account.token, "rotated");
	assert.equal(account.accountId, "rotated-id");
	state.multiple = true;
	assert.deepEqual(await resolveSessionAccounts(server, home), []);
	state.multiple = false;
	state.expires = 1;
	state.refresh = () => {
		state.source = "config-value";
		state.expires = Date.now() + 120000;
	};
	calls.length = 0;
	assert.deepEqual(await resolveSessionAccounts(server, home), []);
	assert.equal(calls.filter((c) => c === "vault:codex").length, 1);
	const claim = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "other" } }),
	).toString("base64url");
	let requests = 0;
	await assert.rejects(
		fetchCodexSubscriptionUsage(
			`h.${claim}.sig`,
			async () => {
				requests++;
				return new Response();
			},
			"old",
		),
		/account changed/,
	);
	assert.equal(requests, 0);
});

it("retains key-based adapters and resolves the singleton Radius account only with model Use", async () => {
	const { server, state, grants, calls } = providers();
	state.source = "config-value";
	grants.set(work, ["key", "radius"]);
	const [key, radius] = await resolveSessionAccounts(server, work);
	assert.ok(key && key.provider === "openrouter" && key.token === "configured-key");
	assert.ok(radius && radius.provider === "radius" && radius.token === "fake-access");
	assert.deepEqual(
		calls.filter((c) => c.startsWith("vault")),
		["vault:radius-account"],
	);
});

for (const provider of ["mistral", "minimax", "minimax-cn", "zai", "zai-coding-cn"] as const) {
	it(`only authorizes the effective ${provider} API key with Use and without opening Secrets`, async () => {
		const { calls, server, grants, state } = providers();
		const id = provider as ProviderId;
		const inspect = ["scope:work:own", `kind:${id}`, `metadata:${id}`];
		const authorize = [...inspect, `authorize:${id}`];
		state.method = "api_key";
		assert.deepEqual(await resolveSessionAccounts(server, work, id), []);
		assert.deepEqual(calls.splice(0), ["scope:work:own"]);

		grants.set(work, [id]);
		state.method = "oauth";
		assert.deepEqual(await resolveSessionAccounts(server, work, id), [], "never uses an OAuth token");
		assert.deepEqual(calls.splice(0), inspect);

		state.method = "api_key";
		const [account] = await resolveSessionAccounts(server, work, id);
		assert.ok(account && account.provider === provider);
		assert.equal(account.token, "configured-key");
		assert.deepEqual(calls.splice(0), authorize);

		state.refresh = () => {
			throw new Error("This key requires a model binding");
		};
		assert.deepEqual(await resolveSessionAccounts(server, work, id), []);
		assert.deepEqual(calls.splice(0), authorize);

		state.refresh = () => grants.set(work, []);
		assert.deepEqual(await resolveSessionAccounts(server, work, id), []);
		assert.deepEqual(calls, authorize);
	});
}

function workerReader(server: Ctx<PiRoamPrincipal>) {
	type Reader = {
		list: (
			args: { refresh: boolean; providerId?: ProviderId },
			ctx: unknown,
		) => Promise<{ accounts: SubscriptionAccount[] }>;
	};
	type Admission = { kind: string; value?: { session: string } };
	type Factory = (params: object, principal: object, admitted: object, self: object) => Reader;
	type Options = { admit: (params: object, principal: object) => { value: Admission } };
	let factory!: Factory;
	let options!: Options;
	const host = {
		serve(contract: unknown, make: Factory, policy: Options) {
			if (contract === SubscriptionsWorkerReader) {
				factory = make;
				options = policy;
			}
		},
	};
	facet.setup(
		host as unknown as Parameters<typeof facet.setup>[0],
		{ contribute: () => {} } as unknown as Parameters<typeof facet.setup>[1],
	);
	for (const kind of ["server", "person"]) assert.equal(options.admit({}, { kind }).value.kind, "deny");
	function reader(session: string) {
		const principal = { kind: "worker", session };
		const admission = options.admit({}, principal).value;
		assert.deepEqual(admission, { kind: "allow", value: { session } });
		const runtime = { host: { root: async (fn: (ctx: unknown) => Promise<unknown>) => fn(server) } };
		const service = factory({}, principal, admission.value!, { registry: () => ({ value: runtime }) });
		return async (providerId?: ProviderId) =>
			(await service.list({ refresh: true, ...(providerId ? { providerId } : {}) }, BACKGROUND_CONTEXT)).accounts;
	}
	return reader;
}

it("binds the worker reader to its authenticated session and filters before metadata, credentials and usage", async (t) => {
	const { server, calls, grants } = providers();
	let requests = 0;
	t.mock.method(globalThis, "fetch", async () => {
		requests++;
		return Response.json({ plan_type: "pro" });
	});
	const reader = workerReader(server);
	const one = reader(work),
		two = reader(home);
	assert.deepEqual(await one(codex), []);
	assert.deepEqual(await reader("missing")(), []);
	assert.deepEqual(calls, ["scope:work:own", "scope:missing:own"]);
	assert.deepEqual(
		(await one()).map((a) => a.providerId),
		[direct],
	);
	assert.equal(requests, 0);
	assert.ok(!calls.some((c) => /codex|vault|authorize/.test(c)));
	const accounts = await two();
	assert.deepEqual(
		accounts.map((a) => [a.providerId, a.usage?.plan]),
		[[codex, "pro"]],
	);
	assert.doesNotMatch(JSON.stringify(accounts), /fake-access|test-account/);
	assert.equal(requests, 1);
	calls.length = 0;
	grants.set(home, []);
	assert.deepEqual(await two(), []);
	assert.deepEqual(calls, ["scope:home:own"]);
	assert.equal(requests, 1);
});

it("drops a ready status row when its Use grant is revoked during another provider's fetch", async (t) => {
	const { server, grants, calls } = providers();
	grants.set(work, [direct, codex]);
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	t.mock.method(globalThis, "fetch", async () => {
		started.resolve();
		await release.promise;
		return Response.json({ plan_type: "pro" });
	});
	const pending = workerReader(server)(work)();
	await started.promise;
	grants.set(work, [codex]);
	release.resolve();
	assert.deepEqual(
		(await pending).map((a) => a.providerId),
		[codex],
	);
	// Initial read and Codex's credential recheck only; final scope checking cannot open the vault.
	assert.deepEqual(
		calls.filter((c) => c.startsWith("vault:")),
		["vault:codex", "vault:codex"],
	);
});

function ownerBinding() {
	type Reader = {
		list: (
			args: { refresh?: boolean; providerId?: ProviderId },
			ctx: Context,
		) => Promise<{ accounts: SubscriptionAccount[] }>;
	};
	type Factory = (scope: SubscriptionScope, principal: object, admitted: object, self: object) => Reader;
	type Options = { admit: (scope: SubscriptionScope, principal: object, self: object) => { value: { kind: string } } };
	let factory!: Factory;
	let options!: Options;
	facet.setup(
		{
			serve(contract: unknown, make: Factory, policy: Options) {
				if (contract === Subscriptions) {
					factory = make;
					options = policy;
				}
			},
		} as unknown as Parameters<typeof facet.setup>[0],
		{
			contribute: () => {},
		} as unknown as Parameters<typeof facet.setup>[1],
	);
	return { factory, options };
}

function ownerReader(server: Ctx<PiRoamPrincipal>) {
	const { factory, options } = ownerBinding();
	const flags = { owner: true, sessionTicks: ["read"], present: true, canMake: true };
	const self = {
		get(contract: unknown, key: { workspace?: string; session?: string }) {
			if (contract === OwnerAccess)
				return {
					owner: {
						get value() {
							return flags.owner;
						},
					},
				};
			if (contract === SessionAccess)
				return {
					answer: {
						get value() {
							return { ticks: flags.sessionTicks };
						},
					},
				};
			if (contract === Gives)
				return {
					answers: {
						get value() {
							return flags.present
								? { [key.workspace!]: { makes: flags.canMake ? ["pi.sessions.session"] : [] } }
								: {};
						},
					},
				};
			throw new Error("Unexpected access contract");
		},
		derive(sources: { value: unknown }[], fn: (values: unknown[]) => unknown) {
			return {
				get value() {
					return fn(sources.map((source) => source.value));
				},
			};
		},
	};
	const person = { kind: "person", person: "viewer" };
	return {
		flags,
		admit: (scope: SubscriptionScope, principal: object = person) => options.admit(scope, principal, self),
		hold(scope: SubscriptionScope, principal: object = person) {
			const admission = options.admit(scope, principal, self);
			assert.equal(admission.value.kind, "allow");
			const runtime = { host: { root: async (fn: (ctx: unknown) => Promise<unknown>) => fn(server) } };
			const model = factory(scope, principal, {}, { registry: () => ({ value: runtime }) });
			return async (providerId?: ProviderId) =>
				(await model.list({ refresh: true, providerId }, BACKGROUND_CONTEXT)).accounts;
		},
	};
}

it("requires a person who is owner and still has session Read or can make a session, according to the requested mode", () => {
	const { server } = providers();
	const reader = ownerReader(server);
	const own = { workspace: work, agents: "own" } as const;
	const start = { workspace: work, agents: "new" } as const;
	for (const kind of ["server", "worker"]) assert.equal(reader.admit(own, { kind }).value.kind, "deny");
	const sessionAdmission = reader.admit(own);
	const startAdmission = reader.admit(start);
	assert.equal(sessionAdmission.value.kind, "allow");
	assert.equal(startAdmission.value.kind, "allow");
	reader.flags.owner = false;
	assert.equal(sessionAdmission.value.kind, "deny");
	assert.equal(startAdmission.value.kind, "deny");
	reader.flags.owner = true;
	reader.flags.sessionTicks = ["use"];
	assert.equal(sessionAdmission.value.kind, "deny");
	assert.equal(startAdmission.value.kind, "allow", "start uses workspace Make, not the session's Read tick");
	reader.flags.canMake = false;
	assert.equal(startAdmission.value.kind, "deny", "new mode cannot bypass Make even if the owner stays present");
	reader.flags.canMake = true;
	reader.flags.present = false;
	assert.equal(startAdmission.value.kind, "deny");
});

it("scopes owner UI refreshes before credential reads and keeps a late result out of another scope and the worker cache", async (t) => {
	const { server, calls, grants } = providers();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const requests: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string) => {
		requests.push(url);
		if (requests.length === 1) {
			started.resolve();
			await release.promise;
		}
		return Response.json({ plan_type: "pro" });
	});
	const reader = ownerReader(server);
	const one = reader.hold({ workspace: work, agents: "own" });
	const two = reader.hold({ workspace: home, agents: "new" });
	assert.deepEqual(await one(codex), []);
	assert.deepEqual(await two(direct), []);
	assert.deepEqual(calls, ["scope:work:own", "scope:home:new"], "forged refreshes cannot touch metadata or secrets");
	const late = two();
	try {
		await Promise.race([
			started.promise,
			late.then(() => {
				throw new Error("No Codex request started");
			}),
		]);
		assert.deepEqual(
			(await one()).map((account) => account.providerId),
			[direct],
		);
		// Use disappears while a provider responds. Do not publish it or let it prime either cache.
		grants.set(home, []);
	} finally {
		release.resolve();
	}
	assert.deepEqual(await late, []);
	assert.deepEqual(await two(), []);
	assert.equal(requests.length, 1);
	grants.set(home, [codex]);
	assert.deepEqual(
		(await two()).map((account) => [account.providerId, account.usage?.plan]),
		[[codex, "pro"]],
	);
	assert.equal(requests.length, 2);
	assert.equal((await workerReader(server)(home)()).length, 1);
	assert.equal(requests.length, 3, "the worker cannot reuse richer owner UI responses");
});

for (const revoked of ["Make", "Read", "owner"] as const) {
	it(
		`withdraws an admitted hold and aborts its in-flight provider read when ${revoked} is lost`,
		{ timeout: 5000 },
		async (t) => {
			const { server } = providers();
			const { factory } = ownerBinding();
			const principal = { kind: "person", person: ids.person("owner"), name: "Owner" } as const;
			const owner = standInValue<boolean>(true);
			const access = standInValue({ agentThing: ids.thing("agent", ModelProvider), ticks: ["read"] });
			const workspace = {
				kind: ids.kind("pi.things.workspace"),
				version: 1,
				ticks: ["present", "make"],
				depth: 0,
				name: "A workspace",
				implements: ids.kind(""),
				makes: [SessionWorkspace.name],
			};
			const given = standInValue({ [home]: workspace });
			const started = Promise.withResolvers<AbortSignal>();
			const released = Promise.withResolvers<void>();
			t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
				assert.ok(init.signal);
				started.resolve(init.signal);
				await released.promise;
				return Response.json({ plan_type: "discard me" });
			});
			const errors: unknown[] = [];
			const host = createHost<PiRoamPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: (error) => {
					errors.push(error);
				},
			});
			const isolated = defineFacet((host) => {
				host.serve(OwnerAccess, (_params, self) => ({ owner: owner.watch(self) }));
				host.serve(Gives, (_params, self) => ({ answers: given.watch(self) }));
				host.serve(SessionAccess, (_params, _principal, self) => ({ answer: access.watch(self) }));
				host.serve(
					Subscriptions,
					(params, actor, admitted) =>
						factory(params, actor, admitted, {
							registry: () => ({
								value: {
									host: {
										root: (fn: (ctx: unknown) => Promise<unknown>, ctx: Context) =>
											fn({ ...server, abortSignal: ctx.abortSignal }),
									},
								},
							}),
						}),
					{ admit: admitSubscriptions },
				);
			});
			try {
				const { failed } = await host.load([{ name: "test.subscriptions", facet: isolated }], BACKGROUND_CONTEXT);
				assert.equal(failed.length, 0, String(failed[0]?.error));
				await host.root(
					async (ctx) => {
						const ref = await ctx.get(Subscriptions, {
							workspace: home,
							agents: revoked === "Make" ? "new" : "own",
						});
						const result = ref.list({}, ctx).then(
							() => "published",
							() => "refused",
						);
						const signal = await Promise.race([started.promise, result]);
						assert.equal(typeof signal === "object", true, `provider read must start, got ${String(signal)}`);
						if (revoked === "Make")
							given.set({ [home]: { ...workspace, makes: [ids.kind("pi.coding.project")] } });
						else if (revoked === "Read") access.set({ ...access.value, ticks: ["use"] });
						else owner.set(false);
						await until(ref.state, (state) => state.kind === "failed", ctx);
						assert.equal((signal as AbortSignal).aborted, true);
						assert.equal(await result, "refused");
					},
					withAbortSignal(AbortSignal.timeout(3000), BACKGROUND_CONTEXT),
					{ principal },
				);
			} finally {
				released.resolve();
				await host.close(BACKGROUND_CONTEXT);
			}
			assert.deepEqual(errors, []);
		},
	);
}
