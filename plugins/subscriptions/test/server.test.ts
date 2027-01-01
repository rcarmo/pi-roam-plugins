import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { collectedByKey, BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testPlugin,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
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
} from "../adapters.ts";
import { estimatedTimeToHitLimitSeconds, RailPanelPreference, usageWindowTiming } from "../contract.ts";
import { createSubscriptionService, defaultRedact } from "../service.ts";
import {
	isExhaustedWindow,
	SubscriptionAccessError,
	SubscriptionUsageError,
	selectSummaryWindow,
} from "../window-math.ts";

const preferencesStub = defineFacet((host) => {
	host.serve(Preferences, {
		compose: (entries, { report }) => collectedByKey(entries, ({ name }) => name, report),
	});
});

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

it("binds Radius billing to this Pi’s configured issuer, not credential metadata", async () => {
	const calls: string[] = [];
	const fetcher = async (url: string, init: RequestInit) => {
		calls.push(url);
		assert.equal(init.redirect, "error");
		return jsonResponse({
			currency: "USD",
			balance: { available: 2 },
			current_period: { ends_at: "", actual_charged: 0 },
		});
	};
	const before = process.env.PI_ROAM_RADIUS_GATEWAY;
	try {
		delete process.env.PI_ROAM_RADIUS_GATEWAY;
		for (const raw of ["", "https://different.example.invalid", "https://other.pi.dev", "http://radius.pi.dev"]) {
			await assert.rejects(fetchRadiusUsage("fixture", fetcher, raw), /Sign in to Radius again/);
		}
		assert.deepEqual(calls, []);
		await fetchRadiusUsage("fixture", fetcher);
		assert.deepEqual(calls.splice(0), ["https://radius.pi.dev/v1/billing"]);

		const configured = "https://radius.example.invalid:9443";
		process.env.PI_ROAM_RADIUS_GATEWAY = configured;
		for (const [legacy, canonical] of [
			[undefined, undefined],
			[undefined, "https://radius.pi.dev"],
			["https://different.example.invalid", configured],
			[configured, "https://different.example.invalid"],
			[undefined, `${configured}/billing`],
		] as const) {
			await assert.rejects(fetchRadiusUsage("fixture", fetcher, legacy, canonical), /Sign in to Radius again/);
		}
		assert.deepEqual(calls, []);
		await fetchRadiusUsage("fixture", fetcher, undefined, configured);
		assert.deepEqual(calls, [`${configured}/v1/billing`]);
	} finally {
		if (before === undefined) delete process.env.PI_ROAM_RADIUS_GATEWAY;
		else process.env.PI_ROAM_RADIUS_GATEWAY = before;
	}
});

it("normalises payloads across all eleven Pi Roam subscription and credit usage adapters", async () => {
	const anthropic = await fetchAnthropicSubscriptionUsage("tok-ant", async () =>
		jsonResponse({
			five_hour: { utilization: 42, resets_at: "2026-12-23T20:00:00Z" },
			seven_day_opus: { utilization: 18, resets_at: "2026-12-28T00:00:00Z" },
			extra_usage: { is_enabled: true },
		}),
	);
	assert.equal(anthropic.windows.length, 2);
	assert.equal(anthropic.windows[0]?.limitName, "Claude");
	assert.equal(anthropic.windows[0]?.kind, "primary");
	assert.equal(anthropic.details?.[0]?.value, "On");

	const fakeJwt = `eyJhbGciOiJub25lIn0.${Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } }),
	).toString("base64url")}.sig`;
	const codex = await fetchCodexSubscriptionUsage(fakeJwt, async (_url, init) => {
		const h = new Headers(init.headers);
		assert.equal(h.get("ChatGPT-Account-Id"), "acct_123");
		return jsonResponse({
			plan_type: "pro",
			rate_limit: {
				allowed: true,
				limit_reached: false,
				primary_window: { used_percent: 31, limit_window_seconds: 18_000, reset_at: 1_798_060_000 },
			},
			credits: { unlimited: false, balance: "120.5" },
		});
	});
	assert.equal(codex.plan, "pro");
	assert.equal(codex.windows[0]?.usedPercent, 31);
	assert.equal(codex.credits?.balance, "120.5");

	const copilot = await fetchGitHubCopilotSubscriptionUsage("gho_123", async () =>
		jsonResponse({
			login: "octocat",
			chat_enabled: true,
			organization_login_list: ["acme"],
			copilot_plan: "enterprise",
			token_based_billing: true,
			quota_reset_date_utc: "2027-01-01T00:00:00Z",
			quota_snapshots: {
				premium_interactions: {
					entitlement: 1_000_000,
					remaining: 285_825.7,
					percent_remaining: 28.5,
					credits_used: 713_133,
					overage_permitted: true,
					snapshot_id: "snap_extra_field",
				},
			},
		}),
	);
	assert.equal(copilot.plan, "enterprise");
	assert.equal(copilot.windows[0]?.usedPercent, 71.5);

	const opencode = await fetchOpenCodeGoSubscriptionUsage("oc_123", async (url, init) => {
		assert.equal(url, "https://opencode.ai/inference/go/v1/usage");
		assert.equal(new Headers(init.headers).get("Authorization"), "Bearer oc_123");
		assert.equal(init.redirect, "error");
		return jsonResponse({
			usage: {
				rolling: { status: "ok", percent: 30, resetsAt: "2026-11-21T15:00:00.000Z" },
				weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-11-23T00:00:00.000Z" },
				monthly: { status: "ok", percent: 50, resetsAt: "2026-12-01T00:00:00.000Z" },
			},
		});
	});
	assert.deepEqual(
		opencode.windows.map((w) => [w.usedPercent, w.limitReached]),
		[
			[30, false],
			[100, true],
			[50, false],
		],
	);
	assert.equal(opencode.allowed, false);

	const radius = await fetchRadiusUsage("rad_123", async () =>
		jsonResponse({
			currency: "USD",
			balance: { available: 42.5 },
			current_period: { ends_at: "2027-01-01T00:00:00Z", actual_charged: 7.5 },
		}),
	);
	assert.equal(radius.balance?.available, 42.5);
	assert.equal(radius.balance?.monthSpend, 7.5);

	const xai = await fetchXaiSubscriptionUsage("xai_123", async () =>
		jsonResponse({
			subscriptionTier: "SuperGrok",
			config: {
				currentPeriod: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" },
				creditUsagePercent: 55,
				prepaidBalance: { val: 1500 },
			},
		}),
	);
	assert.equal(xai.plan, "SuperGrok");
	assert.equal(xai.windows[0]?.usedPercent, 55);
	assert.equal(xai.balance?.available, 15);

	const openrouter = await fetchOpenRouterUsage("or_123", async () =>
		jsonResponse({
			data: {
				usage: 15,
				limit: 50,
				limit_remaining: 35,
				usage_monthly: 10,
			},
		}),
	);
	assert.equal(openrouter.windows[0]?.usedPercent, 30);
	assert.equal(openrouter.balance?.available, 35);

	const deepseek = await fetchDeepSeekUsage("ds_123", async () =>
		jsonResponse({
			is_available: true,
			balance_infos: [
				{ currency: "USD", total_balance: "18.75", topped_up_balance: "20.00", granted_balance: "0.00" },
			],
		}),
	);
	assert.equal(deepseek.balance?.currency, "USD");
	assert.equal(deepseek.balance?.available, 18.75);

	const moonshot = await fetchMoonshotUsage("ms_123", async () =>
		jsonResponse({
			data: { available_balance: 32.4, cash_balance: 30.0, voucher_balance: 2.4 },
		}),
	);
	assert.equal(moonshot.balance?.currency, "USD");
	assert.equal(moonshot.balance?.available, 32.4);

	const moonshotCn = await fetchMoonshotUsage(
		"ms_cn_123",
		async (url) => {
			assert.equal(url, "https://api.moonshot.cn/v1/users/me/balance");
			return jsonResponse({ data: { available_balance: 88.0 } });
		},
		"cn",
	);
	assert.equal(moonshotCn.balance?.currency, "CNY");
	assert.equal(moonshotCn.balance?.available, 88);
});

const BILLING_AT = Date.parse("2026-12-28T12:00:00Z");
const CODEX_BILLING = {
	plan_type: "business",
	rate_limit: { allowed: true, primary_window: { used_percent: 36, limit_window_seconds: 18_000 } },
	credits: { balance: "100.50", unlimited: false },
	rate_limit_reset_credits: { available_count: 2 },
	spend_control: {},
};

it("uses only matching-account Codex billing reads and returns exact monthly usage and actionable expiries", async () => {
	const urls: string[] = [];
	const usage = await fetchCodexSubscriptionUsage(
		"fixture-token",
		async (url, init) => {
			urls.push(url);
			const headers = new Headers(init.headers);
			assert.equal(headers.get("ChatGPT-Account-Id"), "account-123");
			assert.equal(headers.get("Authorization"), "Bearer fixture-token");
			assert.equal(headers.has("Cookie"), false);
			assert.equal(init.method ?? "GET", "GET");
			assert.equal(init.redirect, "error");
			assert.equal(init.signal instanceof AbortSignal, true);
			if (url.endsWith("/wham/usage")) return jsonResponse(CODEX_BILLING);
			if (url.endsWith("/rate-limit-reset-credits"))
				return jsonResponse({
					account_id: "account-123",
					available_count: 2,
					credits: [
						{ id: "private-id", status: "available", expires_at: "2027-01-03T02:00:00Z" },
						{ id: "private-id-2", status: "available", expires_at: "2027-01-02T03:00:00Z" },
						{ status: "available", expires_at: "2026-12-27T00:00:00Z" },
						{ status: "redeemed", expires_at: "2026-12-30T00:00:00Z" },
						{ status: "available", expires_at: "2026-12-29" },
						{ status: "unrecognised", expires_at: "2026-12-29T00:00:00Z" },
					],
				});
			return jsonResponse({
				balance_unit: "credit",
				current_month_usage: "123.456",
				effective_monthly_limit: { limit: 500 },
			});
		},
		"account-123",
		{ billingDetails: true, now: () => BILLING_AT },
	);
	assert.deepEqual(urls.sort(), [
		"https://chatgpt.com/backend-api/accounts/account-123/spend-controls/current-user/monthly-usage",
		"https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
		"https://chatgpt.com/backend-api/wham/usage",
	]);
	assert.deepEqual(usage.resets, { available: 2, expiries: ["2027-01-02T03:00:00.000Z", "2027-01-03T02:00:00.000Z"] });
	assert.deepEqual(usage.monthlyCredits, { used: 123.456, limit: 500 });
	assert.deepEqual(usage.credits, { balance: "100.50", unlimited: false });
	assert.equal(usage.windows[0]?.usedPercent, 36);
	assert.doesNotMatch(JSON.stringify(usage), /fixture-token|private-id|account-123/);
});

it("accepts confirmed uncapped usage without a gauge and preserves normal readings on optional refusal", async () => {
	for (const monthly of [
		{ payload: { current_month_usage: 300, effective_monthly_limit: null }, expected: { used: 300, limit: null } },
		{
			payload: {
				balance_unit: "Credit",
				current_month_usage: 300,
				effective_monthly_limit: { limit: 500, enforcement_mode: "OFF" },
			},
			expected: { used: 300, limit: null },
		},
		{
			payload: {
				current_month_usage: 300,
				effective_monthly_limit: { limit: "unknown", enforcement_mode: "other" },
			},
			expected: undefined,
		},
		{
			payload: {
				account_id: "account-123",
				accountId: "conflicting",
				current_month_usage: 300,
				effective_monthly_limit: null,
			},
			expected: undefined,
		},
		{ payload: { current_month_usage: 300 }, expected: undefined },
		{
			payload: { account_id: "other", current_month_usage: 300, effective_monthly_limit: null },
			expected: undefined,
		},
		{
			payload: { balance_unit: "USD", current_month_usage: 300, effective_monthly_limit: null },
			expected: undefined,
		},
	] as const) {
		const record = await fetchCodexSubscriptionUsage(
			"fixture",
			async (url) => {
				if (url.endsWith("/wham/usage")) return jsonResponse(CODEX_BILLING);
				if (url.endsWith("/rate-limit-reset-credits")) return jsonResponse({}, 403);
				return jsonResponse(monthly.payload);
			},
			"account-123",
			{ billingDetails: true },
		);
		assert.equal(record.windows.length, 1, "the quota remains and no window is invented");
		assert.deepEqual(record.monthlyCredits, monthly.expected);
		assert.deepEqual(record.resets, { available: 2 });
	}
});

it("does not enrich worker quota reads or contradict a known positive Codex cap", async () => {
	const calls: string[] = [];
	const inline = { ...CODEX_BILLING, individual_limit: { limit: 400, remaining_percent: 20 } };
	const fetcher = async (url: string) => {
		calls.push(url);
		return url.endsWith("/wham/usage")
			? jsonResponse(inline)
			: url.endsWith("/rate-limit-reset-credits")
				? jsonResponse({ account_id: "different", available_count: 99 })
				: jsonResponse({ current_month_usage: 300, effective_monthly_limit: null });
	};
	const worker = await fetchCodexSubscriptionUsage("fixture", fetcher, "account-123");
	assert.deepEqual(worker.resets, { available: 2 });
	assert.equal(worker.monthlyCredits, undefined);
	assert.equal(worker.windows[1]?.usedPercent, 80);
	assert.equal(calls.length, 1);
	const owner = await fetchCodexSubscriptionUsage("fixture", fetcher, "account-123", { billingDetails: true });
	assert.equal(owner.monthlyCredits, undefined);
	assert.deepEqual(owner.resets, { available: 2 });
	assert.equal(owner.windows[1]?.usedPercent, 80);
	assert.equal(calls.length, 4);
});

it("uses inline Codex details without supplementary reads and skips unsafe account paths", async () => {
	const expires = "2027-01-04T00:00:00.000Z";
	let calls = 0;
	const record = await fetchCodexSubscriptionUsage(
		"fixture",
		async () => {
			calls++;
			return jsonResponse({
				...CODEX_BILLING,
				individual_limit: { limit: 1000, used: 9.125 },
				rate_limit_reset_credits: { available_count: 1, credits: [{ status: "available", expires_at: expires }] },
			});
		},
		"account-123",
		{ billingDetails: true, now: () => BILLING_AT },
	);
	assert.equal(calls, 1);
	assert.deepEqual(record.monthlyCredits, { used: 9.125, limit: 1000 });
	assert.deepEqual(record.resets, { available: 1, expiries: [expires] });
	await fetchCodexSubscriptionUsage(
		"fixture",
		async () => {
			calls++;
			return jsonResponse(CODEX_BILLING);
		},
		"../unverified",
		{ billingDetails: true },
	);
	assert.equal(calls, 2);
});

it("requires a fresh Steward grant for each supplementary billing request", async () => {
	let queries = 0;
	let granted = true;
	const service = createSubscriptionService({
		billingDetails: true,
		listAccounts: async () => [
			{
				providerId: "fixture" as ProviderId,
				provider: "openai-codex",
				accountName: "Fixture",
				accountId: "account-123",
				token: "fixture",
				verifyDelegation: async () => granted,
			},
		],
		fetcher: async () => {
			queries++;
			granted = false;
			return jsonResponse(CODEX_BILLING);
		},
	});
	const result = await service();
	assert.equal(queries, 1);
	assert.equal(result.length, 0);
});

it("discards all optional Codex readings if the credential changes before publication", async () => {
	let account = "account-123";
	const started = Promise.withResolvers<void>();
	const pending = Promise.withResolvers<Response>();
	const service = createSubscriptionService({
		billingDetails: true,
		listAccounts: async () => [
			{
				providerId: "fixture" as ProviderId,
				provider: "openai-codex",
				accountName: "Fixture",
				accountId: account,
				token: "token",
			},
		],
		fetcher: async (url) => {
			if (url.endsWith("/wham/usage")) return jsonResponse(CODEX_BILLING);
			if (url.endsWith("/rate-limit-reset-credits")) return jsonResponse({ available_count: 2 });
			started.resolve();
			return pending.promise;
		},
	});
	const read = service();
	await started.promise;
	account = "account-other";
	pending.resolve(jsonResponse({ current_month_usage: 214, effective_monthly_limit: { limit: 400 } }));
	assert.deepEqual(await read, []);
});

it("reads Mistral API and Vibe allowances independently on the same key-authenticated route", async () => {
	const api = { usage_percentage: "42.5", initial_budget: "300", reset_at: "2026-08-01T00:00:00Z", currency: "EUR" };
	const vibe = { ...api, usage_percentage: "100", initial_budget: "50" };
	const usage = await fetchMistralSubscriptionUsage(
		"fixture-key",
		async (url, init) => {
			assert.equal(url, "https://api.mistral.ai/v1/billing/budget");
			assert.equal(init.redirect, "error");
			const headers = new Headers(init.headers);
			assert.equal(headers.get("Authorization"), "Bearer fixture-key");
			assert.equal(headers.has("Cookie"), false);
			return jsonResponse({ api_budget: api, vibe_budget: vibe });
		},
		{ billingDetails: true },
	);
	assert.deepEqual(
		usage.windows.map((w) => [w.limitName, w.usedPercent, w.durationSeconds, w.resetsAt]),
		[
			["API month", 42.5, 31 * 86400, "2026-08-01T00:00:00.000Z"],
			["Vibe month", 100, 31 * 86400, "2026-08-01T00:00:00.000Z"],
		],
	);
	assert.equal(usage.limitReached, false);
	assert.equal(usage.balance, undefined);
	const euro = new Intl.NumberFormat(undefined, { style: "currency", currency: "EUR" });
	assert.deepEqual(
		usage.details?.map(({ value }) => value),
		[300, 127.5, 50, 50].map((v) => euro.format(v)),
	);
	const worker = await fetchMistralSubscriptionUsage("fixture-key", async () =>
		jsonResponse({ api_budget: api, vibe_budget: vibe }),
	);
	assert.deepEqual(
		worker.windows.map((w) => w.limitName),
		["API month"],
	);
	for (const usage_percentage of ["", false, "101", "NaN", null]) {
		const apiBad = { ...api, usage_percentage };
		const retained = await fetchMistralSubscriptionUsage(
			"fixture-key",
			async () => jsonResponse({ api_budget: apiBad, vibe_budget: vibe }),
			{ billingDetails: true },
		);
		assert.deepEqual(
			retained.windows.map((w) => w.limitName),
			["Vibe month"],
		);
		await assert.rejects(
			fetchMistralSubscriptionUsage("fixture-key", async () => jsonResponse({ api_budget: apiBad })),
			/unrecognized/,
		);
	}
	const withInvalidVibe = await fetchMistralSubscriptionUsage(
		"fixture-key",
		async () => jsonResponse({ api_budget: api, vibe_budget: { ...vibe, reset_at: "not a date" } }),
		{ billingDetails: true },
	);
	assert.deepEqual(
		withInvalidVibe.windows.map((w) => w.limitName),
		["API month"],
	);
	const missingCurrency = await fetchMistralSubscriptionUsage("fixture-key", async () =>
		jsonResponse({ api_budget: { ...api, currency: null } }),
	);
	assert.equal(missingCurrency.details, undefined);
	await assert.rejects(
		fetchMistralSubscriptionUsage("fixture-key", async () => jsonResponse({}, 403)),
		SubscriptionAccessError,
	);
});

it("reads the MiniMax M Plan windows by region, and refusals MiniMax sends with HTTP 200", async () => {
	// The example response of MiniMax's M Plan usage documentation.
	const general = {
		model_name: "general",
		current_interval_used_percent: "8%",
		current_interval_total_percent: "100%",
		current_interval_status: 1,
		end_time: 1796731215319,
		remains_time: 1553506,
		current_weekly_used_percent: "19%",
		current_weekly_total_percent: "100%",
		current_weekly_status: 1,
		weekly_end_time: 1797274352477,
		weekly_remains_time: 544690664,
	};
	const read = (plan: object, region?: "global" | "cn") =>
		fetchMiniMaxSubscriptionUsage(
			"fixture-key",
			async (url, init) => {
				const host = region === "cn" ? "api.minimax.cn" : "api.minimax.io";
				assert.equal(url, `https://${host}/backend/account/token_plan/remains_percent`);
				assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture-key");
				return jsonResponse({ model_remains: [{ ...general, ...plan }], base_resp: { status_code: 0 } });
			},
			region,
		);
	const rounded = await read({ current_interval_used_percent: "100%", current_weekly_used_percent: "100%" });
	assert.equal(rounded.limitReached, false);
	assert.deepEqual(
		rounded.windows.map((window) => [window.usedPercent, window.limitReached]),
		[
			[100, false],
			[100, false],
		],
	);
	assert.ok(rounded.windows.every((window) => !isExhaustedWindow(window, new Date(general.end_time - 1000))));

	for (const region of [undefined, "cn"] as const) {
		const usage = await read({}, region);
		assert.equal(usage.limitReached, false);
		assert.deepEqual(usage.windows, [
			{
				limitName: "M Plan",
				meteredFeature: null,
				usedPercent: 8,
				limitReached: false,
				durationSeconds: 18_000,
				resetsAt: new Date(general.end_time).toISOString(),
				kind: "secondary",
			},
			{
				limitName: "M Plan",
				meteredFeature: null,
				usedPercent: 19,
				limitReached: false,
				durationSeconds: 604_800,
				resetsAt: new Date(general.weekly_end_time).toISOString(),
				kind: "primary",
			},
		]);
	}

	const scale = await read({
		current_interval_status: 3,
		current_weekly_used_percent: "100%",
		current_weekly_status: 2,
	});
	assert.deepEqual(
		scale.windows.map((w) => [w.durationSeconds, w.kind, w.limitReached]),
		[[604_800, "primary", true]],
		"Scale has a weekly limit only",
	);
	assert.equal(scale.limitReached, true);

	const fiveHoursGone = await read({ current_interval_used_percent: "100%", current_interval_status: 2 });
	assert.equal(fiveHoursGone.windows[0]?.limitReached, true);
	assert.equal(fiveHoursGone.limitReached, false, "models on the weekly limit still run");

	// M4 counts towards the weekly limit only: the summary must not show the untouched 5-hour window.
	const end = Date.parse("2027-01-08T00:00:00Z");
	const m4 = await read({
		current_interval_used_percent: "0%",
		current_weekly_used_percent: "20%",
		weekly_end_time: end,
	});
	assert.equal(selectSummaryWindow(m4.windows, new Date(end - 2 * 86_400_000))?.usedPercent, 20);

	const unused = await read({ current_interval_used_percent: "0%", end_time: 0 });
	assert.equal(unused.windows[0]?.resetsAt, null);
	for (const invalid of [
		{ current_weekly_used_percent: null },
		{ end_time: -1 },
		{ weekly_end_time: -1 },
		{ current_interval_total_percent: "0%" },
		{ current_interval_total_percent: `${"9".repeat(310)}%` },
		{ current_interval_used_percent: `${"9".repeat(308)}%`, current_interval_total_percent: "1%" },
	]) {
		await assert.rejects(read(invalid), /unrecognized/);
	}

	const answer = (body: object) => fetchMiniMaxSubscriptionUsage("fixture-key", async () => jsonResponse(body));
	for (const status_code of [1016, 1003]) {
		await assert.rejects(answer({ base_resp: { status_code } }), SubscriptionAccessError);
	}
	for (const status_code of [1000, -1]) {
		await assert.rejects(answer({ base_resp: { status_code } }), new RegExp(`code ${status_code}`));
	}
	await assert.rejects(answer({ base_resp: { status_code: 0 }, model_remains: [] }), /unrecognized/);
});

// Synthetic quota rows following the shapes documented by the ZCode client.
const ZAI_FIVE_HOURS = { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 15, nextResetTime: 1796731215319 };
const ZAI_WEEK = { type: "TOKENS_LIMIT", unit: 6, percentage: 53, nextResetTime: 1797274352477 };
const ZAI_TOOLS = {
	type: "TIME_LIMIT",
	unit: 5,
	number: 1,
	usage: 1000,
	currentValue: 128,
	remaining: 872,
	usageDetails: [{ modelCode: "fixture-search", usage: 100 }],
};
const ZAI_KEY = "  id.secret\n";
const zaiPayload = (limits: unknown[], level: string | null = "  PRO  ", code = 0) => ({
	code,
	msg: "ok",
	success: true,
	data: { level, limits },
});
const readZai = (limits: unknown[], level?: string | null) =>
	fetchZaiCodingPlanUsage(ZAI_KEY, async () => jsonResponse(zaiPayload(limits, level)));

it("reads the Z.AI GLM Coding Plan by region using the trimmed raw key", async () => {
	for (const [region, host, code] of [
		[undefined, "api.z.ai", 200],
		["cn", "open.bigmodel.cn", 0],
	] as const) {
		const calls: [string, RequestInit][] = [];
		const usage = await fetchZaiCodingPlanUsage(
			ZAI_KEY,
			async (url, init) => {
				calls.push([url, init]);
				return jsonResponse(
					zaiPayload(
						[
							null,
							{ type: "NEW_LIMIT", metadata: "fixture" },
							ZAI_WEEK,
							{ ...ZAI_TOOLS, unit: 6, usage: 99 },
							{ ...ZAI_TOOLS, number: undefined, usage: 99 },
							ZAI_TOOLS,
							ZAI_FIVE_HOURS,
						],
						undefined,
						code,
					),
				);
			},
			region,
		);
		assert.equal(calls.length, 1);
		const [url, init] = calls[0]!;
		assert.equal(url, `https://${host}/api/monitor/usage/quota/limit`);
		assert.deepEqual(init.headers, { Authorization: "id.secret", Accept: "application/json" });
		assert.equal(init.redirect, "error");
		assert.equal(usage.plan, "GLM Coding Pro");
		assert.equal(usage.limitReached, null);
		assert.deepEqual(usage.details, [{ label: "Tool calls this month", value: "128 of 1000" }]);
		assert.deepEqual(usage.windows, [
			{
				limitName: "GLM Coding Plan",
				meteredFeature: null,
				usedPercent: 15,
				limitReached: false,
				durationSeconds: 18_000,
				resetsAt: new Date(ZAI_FIVE_HOURS.nextResetTime).toISOString(),
				kind: "primary",
			},
			{
				limitName: "GLM Coding Plan",
				meteredFeature: null,
				usedPercent: 53,
				limitReached: false,
				durationSeconds: 604_800,
				resetsAt: new Date(ZAI_WEEK.nextResetTime).toISOString(),
				kind: "secondary",
			},
		]);
	}
	await assert.rejects(
		fetchZaiCodingPlanUsage("  \n", async () => assert.fail("must not fetch")),
		SubscriptionAccessError,
	);
});

it("treats rounded Z.AI 100% as unconfirmed and promotes the weekly window only for an earlier forecast", async () => {
	const at = new Date("2026-12-08T08:00:00Z");
	const afterHours = (hours: number) => +at + hours * 3600_000;
	const five = { ...ZAI_FIVE_HOURS, percentage: 100, nextResetTime: afterHours(2) };
	const week = { ...ZAI_WEEK, percentage: 100, nextResetTime: afterHours(24) };
	const rounded = await readZai([five, week]);
	assert.equal(rounded.limitReached, null);
	assert.equal(rounded.windows.length, 2);
	for (const reported of rounded.windows) {
		assert.equal(reported.usedPercent, 100);
		assert.equal(reported.limitReached, false);
		assert.equal(isExhaustedWindow(reported, at), false);
		const timing = usageWindowTiming(reported, at);
		assert.equal(timing.state, "active");
		assert.equal(estimatedTimeToHitLimitSeconds({ reported, timing }), Infinity);
	}
	const retained = await readZai([five, { ...week, percentage: 20 }]);
	assert.equal(selectSummaryWindow(retained.windows, at), retained.windows[0]);
	const promoted = await readZai([
		{ ...five, percentage: 95 },
		{ ...week, percentage: 99.99 },
	]);
	assert.equal(selectSummaryWindow(promoted.windows, at), promoted.windows[1]);
});

it("accepts individual Z.AI credit windows and leaves invalid optional tool counts out", async () => {
	const five = { ...ZAI_FIVE_HOURS, type: "CREDIT_LIMIT", nextResetTime: undefined };
	const lite = await readZai([five], null);
	assert.equal(lite.plan, null);
	assert.deepEqual(
		lite.windows.map((w) => [w.durationSeconds, w.kind, w.limitReached, w.resetsAt]),
		[[18_000, "primary", false, null]],
	);
	const weekly = await readZai([{ ...ZAI_WEEK, number: 1, nextResetTime: 0 }], " GLM Coding Max ");
	assert.equal(weekly.plan, "GLM Coding Max");
	assert.deepEqual(
		weekly.windows.map((w) => [w.durationSeconds, w.kind, w.resetsAt]),
		[[604_800, "primary", null]],
	);
	const fallback = await readZai([five, { ...ZAI_TOOLS, currentValue: undefined }]);
	assert.deepEqual(fallback.details, [{ label: "Tool calls this month", value: "128 of 1000" }]);
	for (const invalid of [
		{ unit: undefined },
		{ unit: 6 },
		{ number: 2 },
		{ usage: "1000" },
		{ usage: -1 },
		{ currentValue: -1 },
		{ currentValue: undefined, remaining: 1001 },
	]) {
		const usage = await readZai([five, { ...ZAI_TOOLS, ...invalid }]);
		assert.equal(usage.details, undefined);
		assert.equal(usage.windows.length, 1);
	}
});

it("rejects malformed matched Z.AI prompt rows and treats a missing plan as refusal", async () => {
	for (const malformed of [
		{ percentage: -1 },
		{ percentage: "15%" },
		{ nextResetTime: -1 },
		{ nextResetTime: 9e15 },
	]) {
		await assert.rejects(readZai([ZAI_WEEK, { ...ZAI_FIVE_HOURS, ...malformed }]), /unrecognized/);
	}
	await assert.rejects(readZai([ZAI_FIVE_HOURS, { ...ZAI_WEEK, percentage: undefined }]), /unrecognized/);
	await assert.rejects(readZai([ZAI_TOOLS]), SubscriptionAccessError);
	await assert.rejects(
		readZai([
			{ ...ZAI_FIVE_HOURS, number: 4 },
			{ ...ZAI_WEEK, number: 2 },
		]),
		SubscriptionAccessError,
	);
});

const ZAI_REFUSALS: { status?: number; body: unknown; error: RegExp }[] = [
	{ status: 401, body: { message: "Authorization: id.secret" }, error: /rejected the credentials/ },
	{ status: 403, body: { message: "Authorization: id.secret" }, error: /did not grant/ },
	...[401, 1001, 1002, 1003, 1004, 1006].map((code) => ({ body: { code }, error: /rejected the credentials/ })),
	{ body: { code: 403 }, error: /no GLM Coding Plan/ },
	{ body: { code: 1309, success: false }, error: /no GLM Coding Plan/ },
	{ body: { code: 500, success: false, msg: "当前用户不存在coding plan" }, error: /no GLM Coding Plan/ },
	{
		body: { code: 500, success: false, message: "Coding plan expired: Authorization: id.secret" },
		error: /no GLM Coding Plan/,
	},
	{ body: zaiPayload([]), error: /no GLM Coding Plan/ },
];

it("classifies Z.AI HTTP and business refusals without exposing vendor error text", async () => {
	for (const { status, body, error } of ZAI_REFUSALS) {
		await assert.rejects(
			fetchZaiCodingPlanUsage(ZAI_KEY, async () => jsonResponse(body, status, { "Retry-After": "20" })),
			(err) =>
				err instanceof SubscriptionAccessError &&
				err.retryAfterSeconds === 20 &&
				error.test(err.message) &&
				!err.message.includes("id.secret"),
		);
	}
	for (const [code, success] of [
		[500, false],
		[200, false],
		[0, false],
	] as const) {
		await assert.rejects(
			fetchZaiCodingPlanUsage(ZAI_KEY, async () => jsonResponse({ code, success, msg: "boom id.secret" })),
			(err) =>
				err instanceof SubscriptionUsageError &&
				!(err instanceof SubscriptionAccessError) &&
				err.message === `Z.AI usage is unavailable (code ${code}). Try again later.`,
		);
	}
});

it("retains readings on transient Z.AI failures but clears them on each confirmed refusal", async () => {
	let now = 0;
	let reply = () => jsonResponse(zaiPayload([ZAI_FIVE_HOURS]));
	const poll = createSubscriptionService({
		now: () => now,
		listAccounts: async () => [
			{ providerId: "fixture" as ProviderId, provider: "zai", accountName: "Fixture", token: ZAI_KEY },
		],
		fetcher: async () => reply(),
	});
	const refresh = async (next: () => Response) => {
		reply = next;
		now += 16_000;
		const [row] = await poll(undefined, true);
		assert.ok(row);
		assert.doesNotMatch(JSON.stringify(row), /id\.secret|Authorization|boom/);
		return row;
	};
	const transient = () => jsonResponse({ code: 500, success: false, message: "boom Authorization: id.secret" });
	for (const { status, body, error } of ZAI_REFUSALS) {
		const fresh = await refresh(() => jsonResponse(zaiPayload([ZAI_FIVE_HOURS])));
		assert.equal(fresh.usage?.windows[0]?.usedPercent, 15);
		const stale = await refresh(transient);
		assert.equal(stale.stale, true);
		assert.deepEqual(stale.usage, fresh.usage);
		const refused = await refresh(() => jsonResponse(body, status));
		assert.equal(refused.usage, null);
		assert.equal(refused.stale, false);
		assert.match(refused.error ?? "", error);
		assert.equal((await refresh(transient)).usage, null);
	}
});

it("scrubs raw Authorization values and both forms of a padded key in service errors", () => {
	assert.equal(
		defaultRedact(`literal ${ZAI_KEY} trimmed id.secret Authorization: raw.key`, ZAI_KEY),
		"literal [redacted] trimmed [redacted] Authorization: [redacted]",
	);
	assert.equal(defaultRedact('{"authorization":"raw.key"}', ""), '{"authorization":"[redacted]"}');
});

it("selects a confirmed exhausted or sooner forecast window without guessing a reset", () => {
	const at = new Date("2026-12-26T08:00:00Z");
	const after = (seconds: number) => new Date(+at + seconds * 1000).toISOString();
	const rolling = {
		limitName: "Rolling",
		meteredFeature: null,
		kind: "primary",
		usedPercent: 25,
		durationSeconds: 5 * 3600,
		resetsAt: after(4 * 3600),
	} as const;
	const weekly = { ...rolling, limitName: "Weekly", kind: "secondary", durationSeconds: 7 * 86400 } as const;
	const calm = { ...weekly, usedPercent: 50, resetsAt: after(3600) };
	const forecast = { ...weekly, usedPercent: 45, resetsAt: after(7 * 86400 - 900) };
	const exhausted = { ...weekly, usedPercent: 85, resetsAt: null, limitReached: true };
	const due = { ...exhausted, usedPercent: 100, resetsAt: after(0) };
	assert.equal(selectSummaryWindow([], at), undefined);
	assert.equal(selectSummaryWindow([calm, rolling], at), rolling);
	assert.equal(selectSummaryWindow([rolling, forecast], at), forecast);
	assert.equal(selectSummaryWindow([rolling, forecast, exhausted], at), exhausted);
	assert.equal(selectSummaryWindow([due, rolling], at), rolling);
	assert.equal(selectSummaryWindow([due], at)?.usedPercent, 100, "keeps the only reading after reset is due");
	const rounded = { ...weekly, usedPercent: 100, limitReached: false };
	assert.equal(selectSummaryWindow([rolling, rounded], at), rolling);
	assert.equal(
		estimatedTimeToHitLimitSeconds({ reported: rounded, timing: usageWindowTiming(rounded, at) }),
		Infinity,
	);
});

it("keeps a reading through transient failures but clears it on revoked usage access", async () => {
	let now = 0;
	let status = 200;
	const window = { status: "ok", percent: 25, resetsAt: "2026-12-23T21:00:00Z" };
	const poll = createSubscriptionService({
		now: () => now,
		listAccounts: async () => [
			{ providerId: "fixture" as ProviderId, provider: "opencode-go", accountName: "Fixture", token: "fake-token" },
		],
		fetcher: async () =>
			status === 200
				? jsonResponse({ usage: { rolling: window, weekly: window, monthly: window } })
				: jsonResponse({ message: "Bearer fake-token" }, status),
	});
	const refresh = async (code: number) => {
		status = code;
		now += 16000;
		const [row] = await poll(undefined, true);
		assert.ok(row);
		assert.doesNotMatch(JSON.stringify(row), /fake-token/);
		return row;
	};
	for (const denied of [401, 403]) {
		const fresh = await refresh(200);
		assert.equal(fresh.usage?.windows[0]?.usedPercent, 25);
		const stale = await refresh(503);
		assert.equal(stale.stale, true);
		assert.deepEqual(stale.usage, fresh.usage);
		const refused = await refresh(denied);
		assert.equal(refused.usage, null);
		assert.equal(refused.stale, false);
		assert.ok(refused.error);
		assert.equal((await refresh(503)).usage, null, "a transient failure cannot resurrect a refused reading");
	}
});

it("invalidates an explicitly refused reading even if the credential recheck does not publish", async () => {
	for (const recheck of ["revoked", "error"] as const) {
		let now = 0;
		let calls = 0;
		let check = false;
		const window = { status: "ok", percent: 25, resetsAt: "2026-12-23T21:00:00Z" };
		const poll = createSubscriptionService({
			now: () => now,
			listAccounts: async () => {
				if (check) {
					if (recheck === "error") throw new Error("Credential recheck failed");
					return [];
				}
				return [
					{
						providerId: "fixture" as ProviderId,
						provider: "opencode-go",
						accountName: "Fixture",
						token: "fake-token",
					},
				];
			},
			fetcher: async () => {
				calls++;
				if (calls === 1) return jsonResponse({ usage: { rolling: window, weekly: window, monthly: window } });
				if (calls === 2) check = true;
				return jsonResponse({}, 401);
			},
		});
		assert.equal((await poll())[0]?.usage?.windows[0]?.usedPercent, 25);
		now += 16000;
		assert.deepEqual(await poll(undefined, true), []);
		check = false;
		const [restored] = await poll();
		assert.equal(calls, 3, "automatic polling must not serve the old cached row");
		assert.equal(restored?.usage, null);
		assert.equal(restored?.stale, false);
	}
});

it("keeps ChatGPT sign-in separate from Codex usage, including on manual refresh", async () => {
	const direct = {
		providerId: "direct" as ProviderId,
		accountName: "OpenAI",
		provider: "openai",
		status: "signedIn",
		// Simulate the old resolver passing a direct token without a Codex account claim.
		token: "header.e30.signature",
	} as const;
	const codex = {
		providerId: "codex" as ProviderId,
		accountName: "OpenAI Codex",
		provider: "openai-codex",
		token: "codex-token",
		accountId: "codex-account",
	} as const;
	const requests: string[][] = [];
	const poll = createSubscriptionService({
		listAccounts: async () => [direct, codex],
		fetcher: async (url, init) => {
			const headers = new Headers(init.headers);
			const auth = headers.get("Authorization");
			requests.push([url, auth ?? "", headers.get("ChatGPT-Account-Id") ?? ""]);
			if (auth !== "Bearer codex-token") return jsonResponse({}, 401);
			return jsonResponse({ plan_type: "pro" });
		},
	});

	const [chatgpt, metered] = await poll();
	assert.equal(chatgpt?.error, null);
	assert.equal(chatgpt?.usage, null);
	assert.equal(chatgpt?.providerId, direct.providerId);
	assert.equal(metered?.usage?.plan, "pro");
	assert.deepEqual(await poll(direct.providerId, true), [chatgpt]);
	assert.deepEqual(requests, [["https://chatgpt.com/backend-api/wham/usage", "Bearer codex-token", "codex-account"]]);
	assert.ok(!JSON.stringify(chatgpt).includes(direct.token));
});

it("asks for ChatGPT sign-in only when Pi Roam requires it", async () => {
	const poll = createSubscriptionService({
		listAccounts: async () => [
			{ providerId: "direct" as ProviderId, accountName: "Work", provider: "openai", status: "signInAgain" },
		],
	});
	const [account] = await poll();
	assert.equal(account?.error, "Sign in to OpenAI again with ChatGPT.");
	assert.equal(account?.usage, null);
});

it("computes linear pacing, caches with Retry-After cooldowns, and scrubs secrets from errors", async () => {
	const timing = usageWindowTiming(
		{
			limitName: "Claude",
			meteredFeature: null,
			kind: "primary",
			usedPercent: 60,
			durationSeconds: 3600,
			resetsAt: "2026-12-23T18:00:00Z",
		},
		new Date("2026-12-23T17:30:00Z"),
	);
	assert.equal(timing.state, "active");
	if (timing.state === "active") {
		assert.equal(Math.round(timing.elapsedPercent), 50);
		assert.equal(Math.round(timing.paceDifferencePoints ?? 0), 10);
	}
	const est = estimatedTimeToHitLimitSeconds({
		reported: {
			limitName: "Claude",
			meteredFeature: null,
			kind: "primary",
			usedPercent: 60,
			durationSeconds: 3600,
			resetsAt: "2026-12-23T18:00:00Z",
		},
		timing,
	});
	assert.equal(Math.round(est), 1200);

	let clock = 1_000_000;
	let calls = 0;
	let shouldFail = false;
	const p1 = "prov-ant-1" as ProviderId;

	const poll = createSubscriptionService({
		now: () => clock,
		listAccounts: async () => [
			{
				providerId: p1,
				accountName: "Anthropic Work",
				provider: "anthropic",
				token: "secret-ant-token",
			},
		],
		fetcher: async () => {
			calls++;
			if (shouldFail) {
				return jsonResponse({ error: "rate limited Bearer secret-ant-token" }, 429, { "Retry-After": "120" });
			}
			return jsonResponse({
				five_hour: { utilization: 25, resets_at: "2026-12-23T20:00:00Z" },
			});
		},
	});

	const first = await poll();
	assert.equal(calls, 1);
	assert.equal(first[0]?.accountName, "Anthropic Work");
	assert.equal(first[0]?.stale, false);

	// Within 60s Anthropic cooldown, even manual=true returns cached result without hitting upstream
	clock += 30_000;
	await poll(undefined, true);
	assert.equal(calls, 1);

	// Past 60s cooldown, manual=true refreshes; on 429, preserves cached usage as stale and honours Retry-After
	clock += 35_000;
	shouldFail = true;
	const staleRes = await poll(undefined, true);
	assert.equal(calls, 2);
	assert.equal(staleRes[0]?.stale, true);
	assert.equal(staleRes[0]?.usage?.windows[0]?.usedPercent, 25);
	assert.ok(!staleRes[0]?.error?.includes("secret-ant-token"));
});

it("builds, loads the server facet, and executes rcarmo__subscriptions__pane__close in Code Mode", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "subscriptions-isolated-"));
	const pluginDir = await stagePlugin(isolated, "subscriptions");
	const tested = await testPlugin(
		pluginDir,
		{ kind: "server", stubs: [{ name: "pi.preferences", facet: preferencesStub }] },
		context,
	);
	try {
		const declared = (await tested.host.registry(Preferences, context)).value;
		assert.equal(declared.get(RailPanelPreference.name)?.value.default, true);
	} finally {
		await tested.close(context);
	}

	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [isolated, TEST_PLACES] }, context);
		try {
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								await tools.rcarmo__subscriptions__pane__open({});
								return await tools.rcarmo__subscriptions__pane__close({});
							`,
						}),
						{ stopReason: "toolUse" },
					),
				() => fauxAssistantMessage("Closed Subscriptions pane."),
			]);
			const sub = await harness.ask("Open and close Subscriptions pane", context);
			assert.equal(sub.status, "done");
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
