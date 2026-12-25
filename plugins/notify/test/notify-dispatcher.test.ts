import assert from "node:assert/strict";
import dns, { type LookupAddress, type LookupAllOptions } from "node:dns";
import { EventEmitter } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type MockTracker } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type ThingId } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { UsageAdmin } from "../../usage/contract.ts";
import { DEFAULT_NOTIFY_SUMMARIZER_PROMPT, NotifyAdmin, NotifyWorkerGateway } from "../contract.ts";
import {
	NotifyStore,
	PUSHOVER_API_URL,
	signWebhookPayload,
	stripNotifyMarkdown,
	validateHttpsDestinationUrl,
} from "../dispatcher.ts";
import { postPublicWebhook } from "../webhook-transport.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const USAGE_ROOT = fileURLToPath(new URL("../../usage/", import.meta.url));
const fakeVaultId = ids.thing("vault") as ThingId;

const fixtureWebhook = "https://notify.invalid/hook";
// Synthetic resolver answers; all dialing is intercepted below.
const fixtureAddresses = [{ address: "2003:abcd::2", family: 6 }] satisfies LookupAddress[];

function stubWebhook(mock: MockTracker, status: number, answers: LookupAddress[] | null = fixtureAddresses) {
	const realLookup = dns.lookup;
	const resolve = mock.method(dns, "lookup", ((
		hostname: string,
		opts: LookupAllOptions,
		callback: (error: null, addresses: LookupAddress[]) => void,
	) => {
		// The in-process server listens on loopback; a numeric address cannot perform DNS.
		if (hostname === "127.0.0.1" || hostname === "::1") {
			return Reflect.apply(realLookup, dns, [hostname, opts, callback]);
		}
		assert.equal(hostname, "notify.invalid.");
		assert.deepEqual(opts, { all: true });
		if (answers) queueMicrotask(() => callback(null, answers));
	}) as typeof dns.lookup);
	const connected: LookupAddress[][] = [];
	const requests = mock.method(https, "request", ((
		url: URL,
		opts: https.RequestOptions,
		callback: (response: IncomingMessage) => void,
	) => {
		assert.equal(url.toString(), fixtureWebhook);
		assert.equal(opts.agent, false);
		assert.equal(opts.rejectUnauthorized, true);
		assert.equal(opts.method, "POST");
		const { signal, lookup, headers } = opts;
		assert.ok(signal && lookup && headers);
		const request = Object.assign(new EventEmitter(), {
			end: (body: string) => {
				assert.equal((headers as Record<string, unknown>)["content-length"], Buffer.byteLength(body));
				const onAbort = () => request.emit("error", signal.reason);
				signal.addEventListener("abort", onAbort, { once: true });
				lookup(url.hostname, { all: true }, (error, addresses) => {
					signal.removeEventListener("abort", onAbort);
					if (signal.aborted) return;
					if (error) return request.emit("error", error);
					assert.ok(Array.isArray(addresses));
					connected.push(addresses);
					callback({
						statusCode: status,
						headers: status === 307 ? { location: "https://next.invalid/hook" } : {},
						destroy() {},
					} as IncomingMessage);
				});
			},
		});
		return request;
	}) as typeof https.request);
	return { requests, resolve, connected };
}

it("permits public HTTPS names and refuses nonpublic literal and local-name classes", () => {
	for (const host of [
		"100.64.0.1",
		"192.0.2.1",
		"[::ffff:192.0.2.1]",
		"[fe80::1]",
		"[2001:db8::1]",
		"fixture",
		"fixture.ts.net.",
		"test.home.arpa",
	]) {
		assert.throws(() => validateHttpsDestinationUrl(`https://${host}/hook`), /restricted by policy/);
	}
	assert.equal(validateHttpsDestinationUrl("https://fc-notify.example.com/hook").hostname, "fc-notify.example.com");
	assert.equal(validateHttpsDestinationUrl("https://[2003:abcd::2]/hook").hostname, "[2003:abcd::2]");
});

it("uses only checked socket addresses and refuses redirects without another request", async (test) => {
	const { requests, resolve, connected } = stubWebhook(test.mock, 307);
	const result = await postPublicWebhook(fixtureWebhook, {}, "fixture", AbortSignal.timeout(1000));
	assert.deepEqual(result, { ok: false, status: 307 });
	assert.deepEqual(connected, [fixtureAddresses]);
	assert.equal(requests.mock.callCount(), 1);
	assert.equal(resolve.mock.callCount(), 1);
});

it("does not connect when DNS answers include a nonpublic address", async (test) => {
	const { connected } = stubWebhook(test.mock, 204, [...fixtureAddresses, { address: "192.0.2.42", family: 4 }]);
	await assert.rejects(
		postPublicWebhook(fixtureWebhook, {}, "fixture", AbortSignal.timeout(1000)),
		/public addresses/,
	);
	assert.deepEqual(connected, []);
});

it("times out a webhook whose name lookup has not completed", async (test) => {
	const { connected, resolve } = stubWebhook(test.mock, 204, null);
	// AbortSignal.timeout is unref'ed; keep the offline fixture alive until the signal fires.
	const keepAlive = setInterval(() => {}, 1000);
	try {
		const pending = postPublicWebhook(fixtureWebhook, {}, "fixture", AbortSignal.timeout(10));
		assert.equal(resolve.mock.callCount(), 1);
		await assert.rejects(pending, { name: "TimeoutError" });
		assert.deepEqual(connected, []);
	} finally {
		clearInterval(keepAlive);
	}
});

it("strips CommonMark and GFM syntax into clean plain text while preserving snake_case and code spans", () => {
	const md = [
		"### **Deploy failed** in `prod_us_east` ###",
		"",
		'> Check [CI logs](https://ci.example.com/run/42 "Run 42") and ~~old_job~~ _now_.',
		"- [x] Verified `a * b < c`",
		"1. Re-run build<br>immediately",
		"",
		"| Service | Status |",
		"| --- | :---: |",
		"| api_gw | **down** |",
		"",
		"```sh",
		"bun run check && echo *literal*",
		"```",
	].join("\n");

	assert.equal(
		stripNotifyMarkdown(md),
		[
			"Deploy failed in prod_us_east",
			"",
			"Check CI logs and old_job now.",
			"Verified a * b < c",
			"Re-run build",
			"immediately",
			"",
			"Service · Status",
			"api_gw · down",
			"",
			"bun run check && echo *literal*",
		].join("\n"),
	);
	assert.equal(stripNotifyMarkdown("[](https://status.example.com)"), "https://status.example.com");
	assert.equal(stripNotifyMarkdown("![Build badge](https://img.example.com/b.svg)"), "Build badge");
});

it("seals secrets, defaults summarizer to off, skips LLM spend on suppressed alerts, and tracks summarizer tokens", async () => {
	assert.throws(() => validateHttpsDestinationUrl("http://notify.example.com/hook"), /must use https:/);
	assert.throws(() => validateHttpsDestinationUrl("https://localhost:8443/hook"), /restricted by policy/);
	assert.throws(() => validateHttpsDestinationUrl("https://192.168.1.50/hook"), /restricted by policy/);
	assert.equal(validateHttpsDestinationUrl("https://notify.example.com/hook").hostname, "notify.example.com");

	const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
	let synthesizeCalls = 0;
	const reportedCounters: Array<{ total: number; costUSD: number }> = [];

	const xorSeal = {
		seal: async (plain: string): Promise<Sealed> => ({
			vault: fakeVaultId,
			fingerprint: "a".repeat(64),
			nonce: "nonce1",
			ciphertext: Buffer.from(Buffer.from(plain, "utf8").map((b) => b ^ 0x5a)).toString("base64"),
			tag: "tag1",
		}),
		unseal: async (s: Sealed): Promise<string> =>
			Buffer.from(Buffer.from(s.ciphertext, "base64").map((b) => b ^ 0x5a)).toString("utf8"),
	};

	const store = new NotifyStore(
		":memory:",
		xorSeal,
		async (url, init) => {
			assert.equal(init.redirect, "error");
			assert.equal(init.signal?.aborted, false);
			calls.push({
				url,
				headers: (init.headers as Record<string, string>) ?? {},
				body: String(init.body ?? ""),
			});
			return { ok: true, status: 200, text: async () => "ok" };
		},
		{
			synthesize: async ({ choice, prompt }) => {
				synthesizeCalls += 1;
				return {
					synthesizedMessage: `**Summary (${choice.model}):** ${prompt.slice(0, 18)}`,
					spend: {
						providerRef: choice.provider,
						providerKind: "pi.providers.openai",
						providerName: "OpenAI",
						model: choice.model,
						input: 40,
						output: 12,
						cacheRead: 0,
						cacheWrite: 0,
						reasoning: 0,
						total: 52,
						costUSD: 0.0005,
					},
				};
			},
			onSummarizerCounter: (counter) => {
				reportedCounters.push({ total: counter.total, costUSD: counter.costUSD });
			},
		},
	);

	try {
		await store.setPushoverSecret({ appToken: "SUPER_SECRET_APP_TOKEN", userKey: "SUPER_SECRET_USER_9876" });
		await store.setWebhookSecret({
			url: "https://hooks.example.com/alerts",
			signingSecret: "WEBHOOK_HMAC_SECRET",
		});

		// Verify raw SQLite storage contains ZERO plaintext token characters and summarizer defaults to OFF.
		const rawPush = store.rawSealedJsonFor("pushover") ?? "";
		assert.equal(rawPush.includes("SUPER_SECRET"), false);
		assert.equal(store.status().pushoverHint, "user ••••9876");
		assert.equal(store.status().stripMarkdown, false);
		assert.equal(store.status().summarizer.enabled, false);
		assert.equal(store.status().summarizer.model, null);
		assert.equal(store.status().summarizer.prompt, DEFAULT_NOTIFY_SUMMARIZER_PROMPT);
		assert.equal(store.status().summarizerUsage.totalTokens, 0);

		// Enable summarizer with a selected model + custom prompt, plus quiet hours 23:00–07:00 UTC.
		store.setSummarizer({
			enabled: true,
			model: {
				provider: ids.thing("openai") as never,
				model: "gpt-6.2-sol" as ModelId,
				thinking: "off",
			},
			prompt: "Focus on actionable errors",
		});
		store.setQuietHours({ enabled: true, start: "23:00", end: "07:00", timezone: "UTC" });
		const lateMs = Date.parse("2026-12-24T23:30:00Z");

		// Quiet-hour suppressed alert MUST NOT invoke the LLM summarizer (zero wasted tokens).
		const suppressed = await store.dispatch({
			trigger: "agent",
			title: "Progress",
			message: "Halfway done",
			priority: "normal",
			nowMs: lateMs,
		});
		assert.equal(suppressed.status, "suppressed_quiet_hours");
		assert.equal(synthesizeCalls, 0);
		assert.equal(calls.length, 0);

		// Enable Markdown stripping alongside summarizer: high-priority alert synthesizes AND strips Markdown!
		store.setStripMarkdown(true);
		const urgent = await store.dispatch({
			trigger: "failed",
			title: "## **Build failed**",
			message: "Verbose build failure log...",
			priority: "high",
			nowMs: lateMs,
		});
		assert.equal(urgent.status, "sent");
		assert.equal(synthesizeCalls, 1);
		assert.equal(urgent.summarized, true);
		assert.equal(urgent.summarizerTokens, 52);
		assert.equal(urgent.title, "Build failed");
		assert.equal(urgent.message, "Summary (gpt-6.2-sol): Focus on actionabl");
		assert.equal(store.status().summarizerUsage.calls, 1);
		assert.equal(store.status().summarizerUsage.totalTokens, 52);
		assert.equal(reportedCounters.length, 1);
		assert.equal(reportedCounters[0]!.total, 52);
		assert.equal(calls.length, 2);
		assert.equal(calls[0]!.url, PUSHOVER_API_URL);
		assert.equal(calls[1]!.headers["x-notify-signature"], signWebhookPayload(calls[1]!.body, "WEBHOOK_HMAC_SECRET"));

		// Verify 30-day retention cap and explicit log clear.
		const baseMs = Date.parse("2027-02-01T12:00:00Z");
		const dayMs = 86_400_000;
		store.setQuietHours({ enabled: false, start: "23:00", end: "07:00", timezone: "UTC" });
		store.setSummarizer({ enabled: false, model: null, prompt: DEFAULT_NOTIFY_SUMMARIZER_PROMPT });
		await store.dispatch({
			trigger: "agent",
			title: "Expired entry",
			message: "Older than 30 days",
			nowMs: baseMs - 31 * dayMs,
		});
		await store.dispatch({
			trigger: "agent",
			title: "Recent entry",
			message: "Within 30 days",
			nowMs: baseMs - 29 * dayMs,
		});
		const afterRetention = store.status(baseMs).recentDeliveries.map((d) => d.title);
		assert.equal(afterRetention.includes("Expired entry"), false);
		assert.equal(afterRetention.includes("Recent entry"), true);

		assert.ok(store.clearDeliveries() >= 1);
		assert.equal(store.status(baseMs).recentDeliveries.length, 0);
	} finally {
		store.close();
	}
});

it("synthesizes notifications with a selected ModelProvider and tracks spent tokens in rcarmo.usage", async (test) => {
	const { connected } = stubWebhook(test.mock, 204);
	const isolated = await mkdtemp(join(tmpdir(), "notify-isolated-"));
	await cp(ROOT, join(isolated, "notify"), { recursive: true });
	await cp(USAGE_ROOT, join(isolated, "usage"), { recursive: true });
	const notifyDir = join(isolated, "notify");
	const usageDir = join(isolated, "usage");

	const server = await testServer({ plugins: [notifyDir, usageDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const user = await owner(server, context);
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const fauxProviderId = await testModelProvider(
			server,
			{
				workspace: pi,
				by: user,
				script: ["Synthesized alert: production deploy awaits approval."],
			},
			context,
		);

		// Configure webhook channel + enable summarizer on `faux-1` as the owner.
		await server.host.root(
			async (ctx) => {
				const admin = await ctx.get(NotifyAdmin, {});
				try {
					const initial = await admin.status({}, ctx);
					assert.equal(initial.summarizer.enabled, false);
					await admin.configure(
						{
							webhook: { url: fixtureWebhook },
							summarizer: {
								enabled: true,
								model: {
									provider: fauxProviderId,
									model: "faux-1" as ModelId,
									thinking: "off",
								},
								prompt: "Synthesize into one sentence.",
							},
						},
						ctx,
					);
				} finally {
					admin.release();
				}
			},
			context,
			{ principal: user },
		);

		const harness = await testHarness(server, { plugins: [notifyDir, usageDir, TEST_PLACES] }, context);
		try {
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const sent = await tools.rcarmo__notify__push__send({
									title: "Deployment check",
									message: "Long verbose deployment log with 14 steps that completed and now awaits approval.",
									priority: "normal"
								});
								const st = await tools.rcarmo__notify__status({});
								await tools.rcarmo__notify__pane__open({});
								await tools.rcarmo__notify__pane__close({});
								return {
									message: sent.delivery.message,
									summarized: sent.delivery.summarized ?? false,
									calls: st.summarizerUsage.calls,
									tokens: st.summarizerUsage.totalTokens
								};
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Notification dispatched.");
				},
			]);

			const turn = await harness.ask("Send operator nudge", context);
			assert.equal(turn.status, "done");
			assert.match(toolOutput, /Synthesized alert: production deploy awaits approval\./);
			assert.match(toolOutput, /\\"summarized\\":true/);
			assert.match(toolOutput, /\\"calls\\":1/);
			assert.deepEqual(connected, [fixtureAddresses]);

			// Confirm summarizer token spend was recorded in `rcarmo.usage`'s 30-day ledger!
			const usageReport = await server.host.root(
				async (ctx) => {
					const usageAdmin = await ctx.get(UsageAdmin, {});
					try {
						return await usageAdmin.queryUsage({ scope: "instance", windowDays: 7 }, ctx);
					} finally {
						usageAdmin.release();
					}
				},
				context,
				{ principal: user },
			);
			const fauxSeries = usageReport.series.find((s) => s.model === "faux-1");
			assert.ok(fauxSeries !== undefined, "expected faux-1 summarizer series in Usage ledger");
			assert.ok(fauxSeries.total > 0, "expected positive token count tracked in Usage ledger");
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});

it("worker history is scoped to the authenticated session; the owner keeps all rows", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "notify-history-"));
	const notifyDir = join(isolated, "notify");
	await cp(ROOT, notifyDir, { recursive: true });
	const server = await testServer({ plugins: [notifyDir, TEST_PLACES] }, context);
	try {
		const user = await owner(server, context);
		const first = ids.session("notify-one");
		const second = ids.session("notify-two");
		const asWorker = (session: typeof first, body: Parameters<typeof server.host.root>[0]) =>
			server.host.root(body, context, { principal: { kind: "worker", session } });
		await asWorker(first, async (ctx) => {
			const worker = await ctx.get(NotifyWorkerGateway, {});
			try {
				await worker.sendPush({ session: first, title: "First", message: "First session" }, ctx);
				await assert.rejects(worker.sendPush({ session: second, message: "Not mine" }, ctx), /own session/);
				await assert.rejects(
					worker.reportTransition({ session: second, kind: "failed", summary: "Not mine" }, ctx),
					/own session/,
				);
			} finally {
				worker.release();
			}
		});
		await asWorker(second, async (ctx) => {
			const worker = await ctx.get(NotifyWorkerGateway, {});
			try {
				assert.deepEqual((await worker.status({}, ctx)).recentDeliveries, []);
				await worker.reportTransition({ session: second, kind: "completed", summary: "Second session" }, ctx);
				assert.deepEqual(
					(await worker.status({}, ctx)).recentDeliveries.map((row) => row.message),
					["Second session"],
				);
			} finally {
				worker.release();
			}
		});
		await server.host.root(
			async (ctx) => {
				const admin = await ctx.get(NotifyAdmin, {});
				try {
					await admin.sendTest({ message: "Owner test" }, ctx);
					const status = await admin.status({}, ctx);
					assert.deepEqual(status.recentDeliveries.map((row) => row.message).sort(), [
						"First session",
						"Owner test",
						"Second session",
					]);
				} finally {
					admin.release();
				}
			},
			context,
			{ principal: user },
		);
		await asWorker(first, async (ctx) => {
			const worker = await ctx.get(NotifyWorkerGateway, {});
			try {
				assert.deepEqual(
					(await worker.status({}, ctx)).recentDeliveries.map((row) => row.message),
					["First session"],
				);
			} finally {
				worker.release();
			}
		});
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});

it("migrates an unscoped legacy delivery without disclosing it to workers", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "notify-migration-"));
	const path = join(isolated, "notify.sqlite");
	try {
		const db = new DatabaseSync(path);
		try {
			db.exec(`CREATE TABLE notify_deliveries (
				id TEXT PRIMARY KEY, trigger_kind TEXT NOT NULL, priority TEXT NOT NULL, title TEXT NOT NULL,
				message TEXT NOT NULL, channels_json TEXT NOT NULL, status TEXT NOT NULL, error TEXT, timestamp_ms INTEGER NOT NULL
			);`);
			db.prepare(
				"INSERT INTO notify_deliveries VALUES ('legacy', 'agent', 'normal', 'Old', 'Legacy', '[]', 'sent', NULL, ?)",
			).run(Date.now());
		} finally {
			db.close();
		}
		const unused = async () => {
			throw new Error("This test does not use a vault");
		};
		const store = new NotifyStore(path, { seal: unused, unseal: unused });
		try {
			assert.deepEqual(
				store.status().recentDeliveries.map((row) => row.message),
				["Legacy"],
			);
			assert.deepEqual(store.workerStatus(ids.session("notify-one")).recentDeliveries, []);
			assert.deepEqual(store.workerStatus(undefined).recentDeliveries, []);
		} finally {
			store.close();
		}
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
});
