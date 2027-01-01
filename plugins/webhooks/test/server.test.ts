import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type WebhookId,
	WebhookKind,
	WebhookKindV1,
	type WebhookLimitsId,
	WebhookLimitsKind,
	type WebhookMethod,
	type WebhookSettingsPatch,
	webhookUrl,
} from "../contract.ts";
import { STARTERS } from "../starters.ts";
import { stageWebhooks } from "./source.ts";

async function targetMachine(server: TestServer): Promise<MachineId> {
	return server.host.root(async (call) => {
		const list = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
		const watched = await list.list.watch(call);
		try {
			const row = watched.value.rows.find((found) => !found.hidden);
			const machine = row === undefined ? undefined : idOf(Machine, row);
			assert.ok(machine, "test machine is available");
			return machine;
		} finally {
			await watched.stop();
			list.release();
		}
	}, context);
}

async function targetModel(harness: TestHarness): Promise<ModelChoice> {
	const open = await harness.harness(context);
	const agent = open.objects?.agent;
	assert.ok(agent, "target agent thing is available");
	const model = await until(agent.model, (value) => value !== null, context);
	assert.ok(model, "target session has a model");
	return model;
}

test(
	"a webhook thing is token-gated, runs its script, enforces model and folder, throttles and records history",
	{ timeout: 90_000 },
	async () => {
		const source = await stageWebhooks();
		const server = await testServer({ plugins: [source, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		let harness: TestHarness | undefined;
		try {
			harness = await testHarness(server, { plugins: [source, TEST_PLACES], settings: "agent thing" }, context);
			const session = harness.session as unknown as WorkspaceId;
			const admin = await server.client(await owner(server, context), context);
			const model = await targetModel(harness);
			const machine = await targetMachine(server);

			// The owner makes the webhook in the session (Editor there), enforcing the model and a folder.
			const webhook = await admin.root(async (call) => {
				const place = await call.get(Workspace, { workspace: session });
				await until(place.state, () => place.makeThing !== undefined, call);
				const made = await place.makeThing!(
					{
						kind: WebhookKind.name,
						name: "Deploy notices",
						input: { model, location: { machine, folder: server.home as FolderPath } },
					},
					call,
				);
				return made.thing as WebhookId;
			}, context);

			// Only a session can hold one: it delivers to the session it lives in.
			await assert.rejects(
				admin.root(async (call) => {
					const place = await call.get(Workspace, { workspace: PI_WORKSPACE });
					await until(place.state, () => place.makeThing !== undefined, call);
					return place.makeThing!({ kind: WebhookKind.name, name: "Nowhere", input: {} }, call);
				}, context),
				/only from inside a session/,
			);

			const hold = <T>(
				use: (ref: Awaited<ReturnType<typeof getRef>>, call: Parameters<typeof getRef>[0]) => Promise<T>,
			) =>
				admin.root(async (call) => {
					const ref = await getRef(call);
					try {
						return await use(ref, call);
					} finally {
						ref.release();
					}
				}, context);
			const getRef = (call: Parameters<Parameters<typeof admin.root>[0]>[0]) =>
				call.get(WebhookKind.contract, { workspace: session, thing: webhook });

			const { token, address } = await hold(async (ref, call) => {
				assert.ok(ref.token, "the owner may read the token");
				return {
					token: (await ref.token(call)).token,
					address: await until(ref.address!, () => true, call),
				};
			});
			assert.equal(address.path, `/x/rcarmo.webhooks/${encodeURIComponent(webhook)}`);
			const url = webhookUrl(`http://127.0.0.1:${server.port}`, address.path);
			const post = (headers: Record<string, string>, body = '{"ok":true}', target = url) =>
				fetch(target, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

			// Bookmarklet requests are admitted by the host, but still need the same token as API callers.
			const crossSite = { origin: "https://sender.example", "sec-fetch-site": "cross-site" };
			const missing = await post(crossSite);
			assert.equal(missing.status, 401);
			const unauthorized = await missing.json();
			for (const refused of [
				await post({ authorization: "Bearer wrong" }),
				await fetch(`${url}?token=wrong`),
				await post({ authorization: `Bearer ${token}` }, "{}", url.replace(webhook, "nope")),
				await post({ authorization: `Bearer ${token}` }, "{}", url.replace(webhook, crypto.randomUUID())),
			]) {
				assert.equal(refused.status, 401);
				assert.deepEqual(await refused.json(), unauthorized);
			}
			assert.equal((await hold((ref, call) => until(ref.history!, () => true, call))).total, 0);

			// With the Bearer token it delivers, enforcing the model and the folder.
			const delivered = await post({ authorization: `Bearer ${token}`, "x-pi-delivery-id": "d1" });
			assert.equal(delivered.status, 200, await delivered.clone().text());
			assert.equal((await delivered.json()).sent, true);
			const retried = await post({ authorization: `Bearer ${token}`, "x-pi-delivery-id": "d1" });
			assert.equal((await retried.json()).duplicate, true);
			const open = await harness.harness(context);
			const settings = await until(
				open.objects!.agent!.settings,
				(value) => value.rows.some((row) => row.conversation === "1" && row.location !== null),
				context,
			);
			const main = settings.rows.find((row) => row.conversation === "1");
			assert.equal(main?.model?.model, model.model);
			assert.equal(main?.location?.folder, server.home);

			// GET is refused until it is accepted; then the query token works (a bookmarklet's form).
			assert.equal((await fetch(`${url}?token=${encodeURIComponent(token)}`)).status, 405);
			await hold((ref, call) =>
				ref.configure!(
					{
						methods: ["GET", "POST"],
						script: 'if (request.query.skip) return null; return { prompt: "Ref " + request.query.ref };',
					},
					call,
				),
			);
			const viaQuery = await fetch(`${url}?token=${encodeURIComponent(token)}&ref=main`);
			assert.equal(viaQuery.status, 200);
			const ignored = await fetch(`${url}?token=${encodeURIComponent(token)}&skip=1&echo=${token}`, {
				headers: { ...crossSite, "x-pi-delivery-id": `echo-${token}` },
			});
			assert.equal(ignored.status, 202);
			assert.equal(ignored.headers.get("cache-control"), "no-store");
			assert.equal(ignored.headers.get("access-control-allow-origin"), null);
			const ignoredResult = await ignored.json();
			assert.equal(ignoredResult.sent, false);
			assert.ok(!ignoredResult.requestId.includes(token));

			// Test can run either the saved script or a draft, without saving it or adding history.
			const request = { method: "GET", query: "ref=dev" } as const;
			const totalBeforeTest = (await hold((ref, call) => until(ref.history!, () => true, call))).total;
			const tested = await hold((ref, call) => ref.test!({ request }, call));
			assert.deepEqual([tested.ok, tested.prompt], [true, "Ref dev"]);
			const draft = await hold((ref, call) => ref.test!({ request, script: 'return { prompt: "Draft" };' }, call));
			assert.deepEqual([draft.ok, draft.prompt], [true, "Draft"]);
			const empty = await hold((ref, call) => ref.test!({ request, script: "" }, call));
			assert.match(empty.prompt ?? "", /^Webhook "Deploy notices" received a GET request\./);
			assert.equal((await hold((ref, call) => ref.test!({ request }, call))).prompt, "Ref dev");
			assert.equal((await hold((ref, call) => until(ref.history!, () => true, call))).total, totalBeforeTest);

			// A disabled webhook refuses; the Pi-wide body cap and the webhook's own rate limit apply.
			await hold((ref, call) => ref.configure!({ enabled: false, script: "" }, call));
			assert.equal((await post({ authorization: `Bearer ${token}` })).status, 403);
			await hold((ref, call) => ref.configure!({ enabled: true }, call));
			const limits = await admin.root(async (call) => {
				const list = await call.get(ThingsList, {
					workspace: PI_WORKSPACE,
					kind: WebhookLimitsKind.name,
					from: "",
				});
				try {
					const listed = await until(list.list, (value) => value.rows.length > 0, call);
					return idOf(WebhookLimitsKind, listed.rows[0]!) as WebhookLimitsId;
				} finally {
					list.release();
				}
			}, context);
			await admin.root(async (call) => {
				const ref = await call.get(WebhookLimitsKind.contract, { workspace: PI_WORKSPACE, thing: limits });
				try {
					await ref.change!({ maxPayloadBytes: 1_024 }, call);
				} finally {
					ref.release();
				}
			}, context);
			assert.equal((await post({}, "x".repeat(2_048))).status, 401);
			assert.equal((await post({ authorization: `Bearer ${token}` }, "x".repeat(2_048))).status, 413);
			await hold((ref, call) => ref.setRateLimit!({ perMinute: 1 }, call));
			assert.equal((await post({ authorization: `Bearer ${token}` })).status, 200);
			const throttled = await post({ authorization: `Bearer ${token}` });
			assert.equal(throttled.status, 429);
			const wait = Number(throttled.headers.get("retry-after"));
			assert.ok(wait >= 1 && wait <= 60, `Retry-After ${wait}`);
			assert.equal((await throttled.json()).retryAfter, wait);
			// The Pi-wide limit answers 429 too, for every webhook.
			await hold((ref, call) => ref.setRateLimit!({ perMinute: 0 }, call));
			await admin.root(async (call) => {
				const ref = await call.get(WebhookLimitsKind.contract, { workspace: PI_WORKSPACE, thing: limits });
				try {
					await ref.change!({ perMinute: 1 }, call);
				} finally {
					ref.release();
				}
			}, context);
			const global = await post({ authorization: `Bearer ${token}` });
			assert.equal(global.status, 429);
			assert.ok(Number(global.headers.get("retry-after")) >= 1);

			// Rotating the token retires the old one.
			const rotated = await hold(async (ref, call) => (await ref.rotateToken!(call)).token);
			assert.notEqual(rotated, token);
			assert.equal((await post({ authorization: `Bearer ${token}` })).status, 401);

			const history = await hold((ref, call) =>
				until(ref.history!, (value) => value.rows.some((row) => row.status === "throttled"), call),
			);
			assert.deepEqual(
				history.rows.map((row) => row.status),
				["throttled", "throttled", "delivered", "ignored", "delivered", "duplicate", "delivered"],
			);
			assert.ok(history.rows.find((row) => row.status === "ignored")?.payloadPreview.includes("redacted"));
			assert.ok(!JSON.stringify(history).includes(token));

			// Too many refused tokens from one client: 429 before any lookup, for any id.
			let refusedStatus = 0;
			for (let attempt = 0; attempt < 40 && refusedStatus !== 429; attempt++) {
				refusedStatus = (await post({ authorization: "Bearer guess" })).status;
			}
			assert.equal(refusedStatus, 429);
			assert.equal((await post({ authorization: `Bearer ${rotated}` })).status, 429);
		} finally {
			if (harness) await harness.close(context);
			await server.close(context);
			await rm(source, { recursive: true, force: true });
		}
	},
);

test(
	"redirects are authenticated, allowlisted, script-controlled and replayed without submitting twice",
	{ timeout: 90_000 },
	async () => {
		const source = await stageWebhooks();
		const server = await testServer({ plugins: [source, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
		let harness: TestHarness | undefined;
		try {
			harness = await testHarness(server, { plugins: [source, TEST_PLACES], settings: "agent thing" }, context);
			const admin = await server.client(await owner(server, context), context);
			const fallback = "https://example.org/done";
			const thanks = "https://example.org/thanks";
			const redirects = { defaultUrl: fallback, named: [{ name: "thanks", url: thanks }] };
			const session = harness.workspace;
			const webhook = await makeHook(admin, session, { redirects, methods: ["POST", "GET"] });
			const hold = <T>(run: (ref: Awaited<ReturnType<typeof getHook>>, ctx: Call) => Promise<T>) =>
				admin.root(async (ctx) => {
					const ref = await getHook(ctx, session, webhook);
					try {
						return await run(ref, ctx);
					} finally {
						ref.release();
					}
				}, context);
			const configure = (patch: WebhookSettingsPatch) => hold((ref, call) => ref.configure!(patch, call));
			const token = await hold(async (ref, call) => (await ref.token!(call)).token);
			const url = `http://127.0.0.1:${server.port}/x/rcarmo.webhooks/${webhook}`;
			const invoke = (id: string, method: WebhookMethod = "POST", key: string | null = token) =>
				fetch(`${url}?next=https://sender.example&v=1`, {
					method,
					redirect: "manual",
					headers: {
						...(key === null ? {} : { authorization: `Bearer ${key}` }),
						"x-pi-delivery-id": id,
						origin: "https://caller.example",
						"x-data": "do not forward",
					},
					...(method === "POST" ? { body: "private request body" } : {}),
				});
			const expectRedirect = (response: Response, target: string) => {
				assert.equal(response.status, 303);
				assert.equal(response.headers.get("location"), target);
				assert.equal(response.headers.get("cache-control"), "no-store");
				assert.equal(response.headers.get("referrer-policy"), "no-referrer");
				assert.equal(response.headers.get("access-control-allow-origin"), null);
			};
			for (const request of [await invoke("first", "POST", "fake"), await invoke("first", "POST", null)]) {
				assert.equal(request.status, 401);
				assert.equal(request.headers.get("location"), null);
			}
			expectRedirect(await invoke("first"), fallback);
			expectRedirect(await invoke("first"), fallback);
			expectRedirect(await fetch(`${url}?token=${token}`, { redirect: "manual" }), fallback);
			await assert.rejects(
				configure({ redirects: { defaultUrl: `https://example.org/x/rcarmo.webhooks/${webhook}`, named: [] } }),
				/webhook path/,
			);
			await assert.rejects(
				configure({ redirects, expectedRedirects: { defaultUrl: null, named: [] } }),
				/destinations changed/,
			);

			await configure({ script: 'return { redirect: { to: "thanks" } };' });
			expectRedirect(await invoke("alias"), thanks);
			const preview = await hold((ref, call) => ref.test!({ request: { method: "GET" } }, call));
			assert.deepEqual([preview.ok, preview.prompt, preview.redirect], [true, null, { to: "thanks", url: thanks }]);
			await configure({ script: "return null;" });
			assert.equal((await invoke("ignore")).status, 202);
			await configure({ redirects: { defaultUrl: fallback, named: [] } });
			const noReplay = await invoke("alias");
			assert.equal(noReplay.status, 200);
			assert.equal(noReplay.headers.get("location"), null);
			assert.equal((await noReplay.json()).duplicate, true);

			await configure({ script: 'return { prompt: "No prompt may escape", redirect: { to: "thanks" } };' });
			const unavailable = await invoke("unconfigured");
			assert.equal(unavailable.status, 502);
			assert.equal(unavailable.headers.get("location"), null);
			const missing = await hold((ref, call) => ref.test!({ request: { method: "POST" } }, call));
			assert.deepEqual(missing.redirect, { to: "thanks", url: null });
			await configure({ script: "return { redirect: { to: request.query.next } };" });
			assert.equal((await invoke("injection")).status, 502);
			await assert.rejects(
				configure({ redirects: { defaultUrl: `https://example.org/${token}`, named: [] } }),
				(error: Error) =>
					error.message.includes("cannot contain the webhook token") && !error.message.includes(token),
			);

			await configure({ redirects, script: 'return { prompt: "Admit this once", redirect: { to: "thanks" } };' });
			const [a, b] = await Promise.all([invoke("pair"), invoke("pair")]);
			expectRedirect(a, thanks);
			expectRedirect(b, thanks);
			const legacy = await admin.root(async (call) => {
				const ref = await call.get(WebhookKindV1.contract, { workspace: session, thing: webhook });
				try {
					const settings = await ref.configure!({ script: 'return { redirect: { to: "default" } };' }, call);
					assert.ok(!("redirects" in settings));
					const preview = await ref.test!({ request: { method: "POST" } }, call);
					assert.ok(!("redirect" in preview));
					const history = await until(ref.history!, () => true, call);
					return history.rows;
				} finally {
					ref.release();
				}
			}, context);
			assert.equal(
				legacy.find(({ requestId, status }) => requestId === "first" && status !== "duplicate")?.status,
				"delivered",
			);
			assert.deepEqual((await hold((ref, call) => until(ref.settings!, () => true, call))).redirects, redirects);

			// Run the shipped signature fixture through the real request body and sandbox.
			const ci = STARTERS.find(({ id }) => id === "ci")!;
			await configure({ script: ci.script });
			const signed = (body: string, bearer?: string) =>
				fetch(url, {
					method: "POST",
					redirect: "manual",
					headers: Object.fromEntries(
						[
							...ci.request.headers!,
							...(bearer ? [{ name: "authorization", value: `Bearer ${bearer}` }] : []),
						].map(({ name, value }) => [name, value]),
					),
					body,
				});
			assert.equal((await signed(ci.request.body!)).status, 401);
			assert.equal((await signed(`${ci.request.body}\n`, token)).status, 202);
			assert.equal((await signed(ci.request.body!, token)).status, 200);

			// If the folder move fails, the combined decision never returns Location or submits a prompt.
			const machine = await targetMachine(server);
			await configure({
				script: 'return { prompt: "No submission", redirect: { to: "thanks" } };',
				location: { machine, folder: `${server.home}/missing-${crypto.randomUUID()}` as FolderPath },
			});
			const folderFailure = await invoke("unavailable-folder");
			assert.equal(folderFailure.status, 502, await folderFailure.clone().text());
			assert.equal(folderFailure.headers.get("location"), null);
			await configure({ script: 'return { redirect: { to: "default" } };' });
			expectRedirect(await invoke("no-folder-access"), fallback);

			await hold((ref, call) => ref.setRateLimit!({ perMinute: 1 }, call));
			expectRedirect(await invoke("first-under-limit"), fallback);
			const limited = await invoke("throttled");
			assert.equal(limited.status, 429);
			assert.equal(limited.headers.get("location"), null);
			const history = await hold((ref, call) => until(ref.history!, () => true, call));
			assert.equal(history.rows.filter((row) => row.requestId === "pair" && row.status === "redirected").length, 1);
			assert.ok(!JSON.stringify(history).includes(token));
		} finally {
			if (harness) await harness.close(context);
			await server.close(context);
			await rm(source, { recursive: true, force: true });
		}
	},
);

type Admin = Awaited<ReturnType<TestServer["client"]>>;
type Call = Parameters<Parameters<Admin["root"]>[0]>[0];

const getHook = (call: Call, workspace: WorkspaceId, thing: WebhookId) =>
	call.get(WebhookKind.contract, { workspace, thing });

async function makeHook(admin: Admin, workspace: WorkspaceId, input: WebhookSettingsPatch): Promise<WebhookId> {
	return admin.root(async (call) => {
		const place = await call.get(Workspace, { workspace });
		try {
			await until(place.state, () => place.makeThing !== undefined, call);
			return (await place.makeThing!({ kind: WebhookKind.name, name: "Redirect demo", input }, call))
				.thing as WebhookId;
		} finally {
			place.release();
		}
	}, context);
}

async function makeColdSession(admin: Admin): Promise<WorkspaceId> {
	return admin.root(async (call) => {
		const place = await call.get(Workspace, { workspace: PI_WORKSPACE });
		try {
			await until(place.state, () => place.makeWorkspace !== undefined, call);
			return (
				await place.makeWorkspace!(
					{ kind: SessionWorkspace.name, name: "Cold", input: { model: null, location: null } },
					call,
				)
			).workspace;
		} finally {
			place.release();
		}
	}, context);
}

test(
	"a scriptless redirect and a Test preview leave a cold session's worker stopped; archived scope cannot replay",
	{ timeout: 75_000 },
	async () => {
		const source = await stageWebhooks();
		const server = await testServer({ plugins: [source] }, context);
		try {
			const admin = await server.client(await owner(server, context), context);
			const session = await makeColdSession(admin);
			const webhook = await makeHook(admin, session, {
				redirects: { defaultUrl: "https://example.org/thanks", named: [] },
			});
			const token = await admin.root(async (call) => {
				const ref = await getHook(call, session, webhook);
				try {
					assert.deepEqual((await ref.test!({ request: { method: "GET" } }, call)).redirect, {
						to: "default",
						url: "https://example.org/thanks",
					});
					return (await ref.token!(call)).token;
				} finally {
					ref.release();
				}
			}, context);
			const url = `http://127.0.0.1:${server.port}/x/rcarmo.webhooks/${webhook}`;
			const invoke = () =>
				fetch(url, {
					method: "POST",
					redirect: "manual",
					headers: { authorization: `Bearer ${token}`, "idempotency-key": "retry" },
				});
			assert.equal((await invoke()).status, 303);
			assert.deepEqual(await server.workers(context), {});
			await admin.root(async (call) => {
				const place = await call.get(Workspace, { workspace: PI_WORKSPACE });
				try {
					await until(place.state, () => place.archiveWorkspace !== undefined, call);
					await place.archiveWorkspace!({ workspace: session, archived: true }, call);
				} finally {
					place.release();
				}
			}, context);
			const replay = await invoke();
			assert.notEqual(replay.status, 303);
			assert.equal(replay.headers.get("location"), null);
			assert.deepEqual(await server.workers(context), {});
		} finally {
			await server.close(context);
			await rm(source, { recursive: true, force: true });
		}
	},
);

test("authenticated HEAD is refused before webhook work, history or rate admission", { timeout: 75_000 }, async () => {
	const source = await stageWebhooks();
	const server = await testServer({ plugins: [source] }, context);
	try {
		const admin = await server.client(await owner(server, context), context);
		const session = await makeColdSession(admin);
		const script = 'return { prompt: "A HEAD must not reach this script" };';
		const redirects = { defaultUrl: "https://example.org/thanks", named: [] };
		const webhook = await makeHook(admin, session, { redirects, script });
		const origin = `http://127.0.0.1:${server.port}`;
		const path = `/x/rcarmo.webhooks/${webhook}`;
		await admin.root(async (call) => {
			const list = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: WebhookLimitsKind.name, from: "" });
			try {
				const rows = await until(list.list, (value) => value.rows.length > 0, call);
				const thing = idOf(WebhookLimitsKind, rows.rows[0]!) as WebhookLimitsId;
				const limits = await call.get(WebhookLimitsKind.contract, { workspace: PI_WORKSPACE, thing });
				try {
					await limits.change!({ perMinute: 1 }, call);
				} finally {
					limits.release();
				}
			} finally {
				list.release();
			}
		}, context);
		await admin.root(async (call) => {
			const ref = await getHook(call, session, webhook);
			try {
				const { token } = await ref.token!(call);
				await ref.setRateLimit!({ perMinute: 1 }, call);
				const head = (bearer?: string, at = path) =>
					fetch(`${origin}${at}`, {
						method: "HEAD",
						redirect: "manual",
						headers: bearer ? { authorization: `Bearer ${bearer}`, "x-pi-delivery-id": "same-key" } : {},
					});
				for (const response of [
					await head(),
					await head("wrong"),
					await head(token, `/x/rcarmo.webhooks/${crypto.randomUUID()}`),
				]) {
					assert.equal(response.status, 401);
					assert.equal(response.headers.get("location"), null);
					assert.equal(response.headers.get("allow"), null);
					assert.equal(await response.text(), "");
				}
				for (const methods of [["POST"], ["POST", "GET"], ["GET"]] satisfies WebhookMethod[][]) {
					const configured = await ref.configure!({ methods }, call);
					const response = await head(token);
					assert.equal(response.status, 405, `HEAD with ${methods.join("/")} enabled`);
					assert.equal(response.headers.get("location"), null);
					assert.equal(response.headers.get("allow"), methods.join(", "));
					assert.equal(await response.text(), "");
					assert.deepEqual(await until(ref.settings!, () => true, call), configured);
				}
				await ref.configure!({ enabled: false }, call);
				assert.equal((await head(token)).status, 403);
				assert.equal((await head()).status, 401);
				assert.deepEqual(await until(ref.history!, () => true, call), { rows: [], total: 0 });
				assert.deepEqual(await server.workers(context), {});

				// With both rate limits at one, the first real request must still admit the same key.
				await ref.configure!({ enabled: true, script: "", methods: ["POST"] }, call);
				const post = () =>
					fetch(`${origin}${path}`, {
						method: "POST",
						redirect: "manual",
						headers: { authorization: `Bearer ${token}`, "x-pi-delivery-id": "same-key" },
					});
				assert.equal((await post()).status, 303);
				assert.equal((await post()).status, 429);
			} finally {
				ref.release();
			}
		}, context);
	} finally {
		await server.close(context);
		await rm(source, { recursive: true, force: true });
	}
});

test("version 1 settings survive apply, a version 2 update and a cold restart", { timeout: 90_000 }, async () => {
	const source = await stageWebhooks();
	const entry = join(source, "plugins", "webhooks", "server.ts");
	const version2 = await readFile(entry, "utf8");
	await writeFile(entry, 'export { default } from "./test/fixtures/v1-settings-server.ts";\n');
	let server: TestServer | undefined;
	try {
		server = await testServer({ plugins: [source] }, context);
		const person = await owner(server, context);
		const admin = await server.client(person, context);
		const session = await makeColdSession(admin);
		const previous = { methods: ["GET"] as const, script: 'return { prompt: "Legacy" };', enabled: false };
		const webhook = await makeHook(admin, session, { ...previous, methods: [...previous.methods] });
		await writeFile(entry, version2);
		const applied = await server.apply(context);
		const loaded = applied.steps
			.find((step) => step.name === "server")
			?.hosts.find((host) => host.kind === "reloaded");
		assert.ok(loaded?.kind === "reloaded");
		assert.deepEqual(loaded.report.failed, []);
		const expected = { ...previous, model: null, location: null, redirects: { defaultUrl: null, named: [] } };
		const redirects = { defaultUrl: "https://example.org/ready", named: [] };
		await admin.root(async (call) => {
			const ref = await getHook(call, session, webhook);
			try {
				assert.deepEqual(await until(ref.settings!, () => true, call), expected);
				assert.deepEqual(await ref.configure!({ redirects }, call), { ...expected, redirects });
			} finally {
				ref.release();
			}
		}, context);
		server = await server.restart(context);
		const reopened = await server.client(person, context);
		await reopened.root(async (call) => {
			const ref = await getHook(call, session, webhook);
			try {
				assert.deepEqual(await until(ref.settings!, () => true, call), { ...expected, redirects });
			} finally {
				ref.release();
			}
		}, context);
	} finally {
		await server?.close(context);
		await rm(source, { recursive: true, force: true });
	}
});
