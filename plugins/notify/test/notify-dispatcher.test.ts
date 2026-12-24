import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type ThingId } from "@earendil-works/pi-roam/v1";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import { ids, TEST_MODEL_PROVIDER, TEST_PLACES, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import {
	NotifyStore,
	PUSHOVER_API_URL,
	signWebhookPayload,
	stripNotifyMarkdown,
	validateHttpsDestinationUrl,
} from "../dispatcher.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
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

it("seals secrets without plaintext leakage, strips Markdown when enabled, suppresses quiet hours, and delivers Pushover + HMAC webhooks", async () => {
	// URL destination bounds
	assert.throws(() => validateHttpsDestinationUrl("http://notify.example.com/hook"), /must use https:/);
	assert.throws(() => validateHttpsDestinationUrl("https://localhost:8443/hook"), /restricted by policy/);
	assert.throws(() => validateHttpsDestinationUrl("https://192.168.1.50/hook"), /restricted by policy/);
	assert.equal(validateHttpsDestinationUrl("https://notify.example.com/hook").hostname, "notify.example.com");

	const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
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

	const store = new NotifyStore(":memory:", xorSeal, async (url, init) => {
		calls.push({
			url,
			headers: (init.headers as Record<string, string>) ?? {},
			body: String(init.body ?? ""),
		});
		return { ok: true, status: 200, text: async () => "ok" };
	});

	try {
		await store.setPushoverSecret({ appToken: "SUPER_SECRET_APP_TOKEN", userKey: "SUPER_SECRET_USER_9876" });
		await store.setWebhookSecret({
			url: "https://hooks.example.com/alerts",
			signingSecret: "WEBHOOK_HMAC_SECRET",
		});

		// Verify raw SQLite storage contains ZERO plaintext token characters!
		const rawPush = store.rawSealedJsonFor("pushover") ?? "";
		assert.equal(rawPush.includes("SUPER_SECRET"), false);
		assert.equal(store.status().pushoverHint, "user ••••9876");
		assert.equal(store.status().stripMarkdown, false);

		// Configure quiet hours 23:00–07:00 UTC: normal alert at 23:30 UTC is suppressed, high-priority delivers!
		store.setQuietHours({ enabled: true, start: "23:00", end: "07:00", timezone: "UTC" });
		const lateMs = Date.parse("2026-12-24T23:30:00Z");

		const suppressed = await store.dispatch({
			trigger: "agent",
			title: "Progress",
			message: "Halfway done",
			priority: "normal",
			nowMs: lateMs,
		});
		assert.equal(suppressed.status, "suppressed_quiet_hours");
		assert.equal(calls.length, 0);

		// Enable Markdown stripping and verify both Pushover and signed webhook payloads receive stripped plain text.
		store.setStripMarkdown(true);
		assert.equal(store.status().stripMarkdown, true);

		const urgent = await store.dispatch({
			trigger: "failed",
			title: "## **Build failed**",
			message: "Check [CI logs](https://ci.example.com) for `api_service`.",
			priority: "high",
			nowMs: lateMs,
		});
		assert.equal(urgent.status, "sent");
		assert.equal(urgent.title, "Build failed");
		assert.equal(urgent.message, "Check CI logs for api_service.");
		assert.deepEqual(urgent.channels, ["pushover", "webhook"]);
		assert.equal(calls.length, 2);
		assert.equal(calls[0]!.url, PUSHOVER_API_URL);
		const pushParams = new URLSearchParams(calls[0]!.body);
		assert.equal(pushParams.get("title"), "Build failed");
		assert.equal(pushParams.get("message"), "Check CI logs for api_service.");
		const webhookBody = JSON.parse(calls[1]!.body) as { title: string; message: string };
		assert.equal(webhookBody.title, "Build failed");
		assert.equal(webhookBody.message, "Check CI logs for api_service.");
		assert.equal(calls[1]!.headers["x-notify-signature"], signWebhookPayload(calls[1]!.body, "WEBHOOK_HMAC_SECRET"));

		// Verify 30-day retention cap: a delivery 31 days before `now` is pruned, while one 29 days old stays.
		const baseMs = Date.parse("2027-02-01T12:00:00Z");
		const dayMs = 86_400_000;
		store.setQuietHours({ enabled: false, start: "23:00", end: "07:00", timezone: "UTC" });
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

		// Verify explicit log clear wipes all stored entries.
		assert.ok(store.clearDeliveries() >= 1);
		assert.equal(store.status(baseMs).recentDeliveries.length, 0);
	} finally {
		store.close();
	}
});

it("executes rcarmo__notify__push__send end-to-end from an isolated session worker", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "notify-isolated-"));
	await cp(ROOT, join(isolated, "notify"), { recursive: true });
	const pluginDir = join(isolated, "notify");

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			let toolOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const st = await tools.rcarmo__notify__status({});
								const sent = await tools.rcarmo__notify__push__send({
									title: "Deployment check",
									message: "Awaiting approval",
									priority: "normal"
								});
								await tools.rcarmo__notify__pane__open({});
								return {
									pushoverConfigured: st.pushoverConfigured,
									stripMarkdown: st.stripMarkdown,
									deliveryStatus: sent.delivery.status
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
			assert.match(toolOutput, /\\"pushoverConfigured\\":false/);
			assert.match(toolOutput, /\\"stripMarkdown\\":false/);
			assert.match(toolOutput, /\\"deliveryStatus\\":\\"skipped_unconfigured\\"/);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
