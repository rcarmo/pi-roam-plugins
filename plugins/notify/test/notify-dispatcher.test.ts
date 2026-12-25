import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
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
import { DEFAULT_NOTIFY_SUMMARIZER_PROMPT, NotifyAdmin } from "../contract.ts";
import {
	NotifyStore,
	PUSHOVER_API_URL,
	signWebhookPayload,
	stripNotifyMarkdown,
	validateHttpsDestinationUrl,
} from "../dispatcher.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const USAGE_ROOT = fileURLToPath(new URL("../../usage/", import.meta.url));
const fakeVaultId = ids.thing("vault") as ThingId;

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
	const fetch = globalThis.fetch;
	const fixtureWebhook = "https://notify.invalid/hook";
	let webhookRequests = 0;
	test.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
		if (args[0] !== fixtureWebhook) return fetch(...args);
		webhookRequests++;
		return new Response("ok");
	});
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
			assert.equal(webhookRequests, 1);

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
