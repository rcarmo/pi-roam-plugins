// Upstream subscription and credit usage adapters (see `KINTSUGI-LICENSE.txt`),
// validated with Pi Roam's built-in `@earendil-works/pi-roam/v1` schemas.

import {
	arr,
	bool,
	int,
	lit,
	map,
	nul,
	num,
	obj,
	opt,
	checkValue as rawCheckValue,
	type Schema,
	type Static,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { radiusGateway } from "@earendil-works/pi-roam/v1/server";
import {
	MAX_RESET_CREDIT_EXPIRIES,
	MISTRAL_VIBE_FEATURE,
	type ReportedAllowance,
	type SubscriptionUsage,
	type UsageWindow,
} from "./contract.ts";
import {
	monthlyDurationSeconds,
	parseSubscriptionUsageDate,
	SubscriptionAccessError,
	SubscriptionUsageError,
} from "./window-math.ts";

const openSchemaCache = new WeakMap<object, Schema<unknown>>();

function toOpenSchema<T>(s: T): T {
	if (s === null || typeof s !== "object") return s;
	if (Array.isArray(s)) return s.map(toOpenSchema) as unknown as T;
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(s as Record<string, unknown>)) {
		if (k === "additionalProperties" && v === false) continue;
		out[k] = toOpenSchema(v);
	}
	return out as T;
}

/** Validates external API payloads against `schema` while ignoring extra undocumented vendor fields. */
function checkValue<T>(schema: Schema<T>, value: unknown): string | undefined {
	let opened = openSchemaCache.get(schema as unknown as object);
	if (opened === undefined) {
		opened = toOpenSchema(schema as Schema<unknown>);
		openSchemaCache.set(schema as unknown as object, opened);
	}
	return rawCheckValue(opened, value);
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const MAX_USAGE_BYTES = 256 * 1024;

export interface SubscriptionUsageMessages {
	readonly unreachable: string;
	readonly rejected: string;
	readonly unavailable: (status: number) => string;
	readonly invalid: string;
	readonly unrecognized: string;
}

export function subscriptionUsageMessages(provider: string, reconnect = provider): SubscriptionUsageMessages {
	return {
		unreachable: `Could not reach ${provider} to check subscription usage. Try again.`,
		rejected: `${provider} rejected the credentials. Reconnect ${reconnect}.`,
		unavailable: (status) => `${provider} usage is unavailable (HTTP ${status}). Try again later.`,
		invalid: `${provider} returned an invalid usage response.`,
		unrecognized: `${provider} returned an unrecognized usage response.`,
	};
}

/** Wraps `fetcher` with a strict `256 KiB` response body cap. */
export function boundedUsageFetcher(fetcher: Fetcher): Fetcher {
	return async (url, init) => {
		const response = await fetcher(url, init);
		if (!response.ok || !response.body) {
			await response.body?.cancel();
			return response;
		}
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let size = 0;
		let body = "";
		try {
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) break;
				size += chunk.value.byteLength;
				if (size > MAX_USAGE_BYTES) {
					await reader.cancel();
					throw new Error("Allowance response too large");
				}
				body += decoder.decode(chunk.value, { stream: true });
			}
			return new Response(body + decoder.decode(), { status: response.status, headers: response.headers });
		} finally {
			reader.releaseLock();
		}
	};
}

export function usageRetryAfter(response: Response): number | null {
	const value = response.headers.get("Retry-After")?.trim();
	if (!value) return null;
	const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
	return Number.isFinite(seconds) ? Math.min(7 * 86400, Math.max(0, seconds)) : null;
}

async function requestSubscriptionUsage(
	url: string,
	init: RequestInit,
	unreachable: string,
	fetcher: Fetcher,
): Promise<Response> {
	try {
		return await fetcher(url, { ...init, signal: AbortSignal.timeout(10_000), redirect: "error" });
	} catch {
		throw new SubscriptionUsageError(unreachable);
	}
}

async function readSubscriptionUsageJson<S extends Schema<unknown>>(
	response: Response,
	schema: S,
	msgs: Pick<SubscriptionUsageMessages, "invalid" | "unrecognized">,
): Promise<Static<S>> {
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new SubscriptionUsageError(msgs.invalid);
	}
	if (checkValue(schema, payload) !== undefined) throw new SubscriptionUsageError(msgs.unrecognized);
	return payload as Static<S>;
}

async function fetchSubscriptionUsageJson<S extends Schema<unknown>>(
	url: string,
	init: RequestInit,
	schema: S,
	msgs: SubscriptionUsageMessages,
	fetcher: Fetcher,
): Promise<Static<S>> {
	const response = await requestSubscriptionUsage(url, init, msgs.unreachable, fetcher);
	if (response.status === 401) throw new SubscriptionAccessError(msgs.rejected, usageRetryAfter(response));
	if (!response.ok) throw new SubscriptionUsageError(msgs.unavailable(response.status), usageRetryAfter(response));
	return readSubscriptionUsageJson(response, schema, msgs);
}

// ---------------------------------------------------------------------------
// 1. Anthropic (`https://api.anthropic.com/api/oauth/usage`)
// ---------------------------------------------------------------------------

const anthropicWindowSchema = obj({
	utilization: opt(union([num({ min: 0 }), nul()])),
	resets_at: opt(union([str(), nul()])),
});

const anthropicScopedSchema = obj({
	kind: lit("weekly_scoped"),
	group: lit("weekly"),
	percent: num({ min: 0 }),
	resets_at: opt(union([str(), nul()])),
	scope: obj({
		model: obj({
			id: opt(union([str(), nul()])),
			display_name: str({ min: 1 }),
		}),
	}),
});

const UNIT_SECONDS = new Map<string, number>([
	["hour", 3600],
	["day", 86400],
]);
const FEATURE_NAMES = new Map<string, string>([
	["oi", "Fable"],
	["overage_included", "Fable"],
	["opus", "Opus"],
	["sonnet", "Sonnet"],
]);
const NUMBER_WORDS = new Map<string, number>(
	["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].map((w, i) => [w, i + 1]),
);

export async function fetchAnthropicSubscriptionUsage(
	accessToken: string,
	fetcher: Fetcher = fetch,
): Promise<SubscriptionUsage> {
	const unrecognizedMsg = "Anthropic returned an unrecognized usage response.";
	const response = await requestSubscriptionUsage(
		"https://api.anthropic.com/api/oauth/usage",
		{
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"anthropic-beta": "oauth-2025-04-20",
				Accept: "application/json",
			},
		},
		"Could not reach Anthropic to check subscription usage. Try again.",
		fetcher,
	);
	if (response.status === 401) {
		throw new SubscriptionAccessError(
			"Anthropic rejected the credentials. Reconnect Anthropic.",
			usageRetryAfter(response),
		);
	}
	if (response.status === 403) {
		throw new SubscriptionAccessError(
			"Anthropic denied subscription usage access (HTTP 403). Reconnect Anthropic with subscription OAuth sign-in.",
			usageRetryAfter(response),
		);
	}
	if (!response.ok) {
		throw new SubscriptionUsageError(
			`Anthropic usage is unavailable (HTTP ${response.status}). Try again later.`,
			usageRetryAfter(response),
		);
	}
	const payload = await readSubscriptionUsageJson(response, map(unknown()), {
		invalid: "Anthropic returned an invalid usage response.",
		unrecognized: unrecognizedMsg,
	});
	const resetTime = (val: string | null | undefined) =>
		parseSubscriptionUsageDate(val, unrecognizedMsg)?.toISOString() ?? null;

	const named = Object.entries(payload).flatMap(([key, raw]) => {
		const m = /^([a-z]+)_(hour|day)(?:_(.+))?$/.exec(key);
		const count = m ? NUMBER_WORDS.get(m[1]!) : undefined;
		if (!count || raw === null) return [];
		if (checkValue(anthropicWindowSchema, raw) !== undefined) throw new SubscriptionUsageError(unrecognizedMsg);
		const w = raw as Static<typeof anthropicWindowSchema>;
		if (w.utilization == null) return [];
		return [
			{
				count,
				unit: m![2]!,
				feature: m![3],
				label: undefined as string | undefined,
				usedPercent: w.utilization,
				resetsAt: resetTime(w.resets_at),
			},
		];
	});

	const scoped = (Array.isArray(payload.limits) ? payload.limits : []).flatMap((item) => {
		if (checkValue(anthropicScopedSchema, item) !== undefined) return [];
		const limit = item as Static<typeof anthropicScopedSchema>;
		const label = limit.scope.model.display_name.trim();
		const feature = label
			.toLowerCase()
			.replace(/[^\p{L}\p{N}]+/gu, "_")
			.replace(/^_|_$/g, "");
		const modelId = (limit.scope.model.id ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
		if (!feature || feature === "all_models" || modelId === "all_models" || modelId.endsWith("_all_models"))
			return [];
		let reset: Date | null;
		try {
			reset = parseSubscriptionUsageDate(limit.resets_at, unrecognizedMsg);
		} catch (err) {
			if (err instanceof SubscriptionUsageError) return [];
			throw err;
		}
		return [
			{
				count: 7,
				unit: "day",
				feature,
				label,
				usedPercent: limit.percent,
				resetsAt: reset?.toISOString() ?? null,
			},
		];
	});

	const combined = [...named, ...scoped].map((w) => ({
		limitName:
			w.label ??
			(w.feature
				? (FEATURE_NAMES.get(w.feature) ?? w.feature.replaceAll("_", " ").replace(/^./, (ch) => ch.toUpperCase()))
				: "Claude"),
		meteredFeature: w.feature ?? null,
		usedPercent: w.usedPercent,
		durationSeconds: w.count * UNIT_SECONDS.get(w.unit)!,
		resetsAt: w.resetsAt,
		...(w.feature !== undefined && w.usedPercent >= 100 ? { limitReached: true as const } : {}),
	}));
	const shortest = Math.min(...combined.map((w) => w.durationSeconds));
	const typedWindows: UsageWindow[] = combined.map((w) => ({
		...w,
		kind: w.durationSeconds === shortest ? "primary" : "secondary",
	}));

	const keyOf = (w: UsageWindow) => `${w.durationSeconds} ${w.meteredFeature === null ? "" : w.limitName}`;
	const reached = new Map(typedWindows.filter((w) => w.limitReached).map((w) => [keyOf(w), w]));
	const seen = new Set<string>();
	const unique = typedWindows
		.filter((w) => {
			const k = keyOf(w);
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		})
		.map((w) => {
			const ex = reached.get(keyOf(w));
			return ex ? { ...w, limitReached: true, resetsAt: w.resetsAt ?? ex.resetsAt } : w;
		});

	const extra = payload.extra_usage;
	const details =
		extra !== null && typeof extra === "object" && "is_enabled" in extra && typeof extra.is_enabled === "boolean"
			? [{ label: "Extra usage", value: extra.is_enabled ? "On" : "Off" }]
			: undefined;

	return {
		plan: null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		limitReached: null,
		windows: unique,
		...(details ? { details } : {}),
	};
}

// ---------------------------------------------------------------------------
// 2. OpenAI Codex (`https://chatgpt.com/backend-api/wham/usage`)
// ---------------------------------------------------------------------------

const codexWindowSchema = obj({
	used_percent: num({ min: 0 }),
	limit_window_seconds: opt(union([int({ min: 0, max: 8_640_000_000_000 }), nul()])),
	reset_at: opt(union([int({ min: 0, max: 8_640_000_000_000 }), nul()])),
});

const codexAmountSchema = union([num(), str({ pattern: "^\\s*-?\\d+(?:\\.\\d+)?\\s*$" }), nul()]);

const codexLimitsSchema = obj({
	allowed: opt(bool()),
	limit_reached: opt(bool()),
	individual_limit: opt(unknown()),
	individualLimit: opt(unknown()),
	primary_window: opt(union([codexWindowSchema, nul()])),
	secondary_window: opt(union([codexWindowSchema, nul()])),
});

const codexPayloadSchema = obj({
	plan_type: opt(union([str(), nul()])),
	credits: opt(union([obj({ unlimited: opt(bool()), balance: opt(codexAmountSchema) }), nul()])),
	individual_limit: opt(unknown()),
	individualLimit: opt(unknown()),
	spend_control: opt(unknown()),
	spendControl: opt(unknown()),
	rate_limit_reset_credits: opt(unknown()),
	chatpass: opt(unknown()),
	rate_limit: opt(union([codexLimitsSchema, nul()])),
	code_review_rate_limit: opt(unknown()),
	additional_rate_limits: opt(unknown()),
});

const codexAdditionalEntrySchema = obj({
	limit_name: opt(union([str(), nul()])),
	metered_feature: opt(union([str(), nul()])),
	rate_limit: opt(unknown()),
});

const codexAdditionalWindowsSchema = obj({
	primary_window: opt(unknown()),
	secondary_window: opt(unknown()),
});

function extractCodexAccountId(accessToken: string): string | undefined {
	const rawPart = accessToken.split(".")[1];
	if (!rawPart) throw new Error("missing jwt payload");
	const parsed = JSON.parse(Buffer.from(rawPart, "base64url").toString("utf8")) as Record<string, unknown>;
	const authClaim = parsed["https://api.openai.com/auth"];
	if (authClaim !== null && typeof authClaim === "object") {
		const id = (authClaim as Record<string, unknown>).chatgpt_account_id;
		if (typeof id === "string" && id.length > 0) return id;
	}
	return undefined;
}

function codexAmount(value: Static<typeof codexAmountSchema> | undefined): number | undefined {
	if (value === null || value === undefined) return undefined;
	const n = Number(value);
	if (!Number.isFinite(n)) throw new SubscriptionUsageError("OpenAI returned an unrecognized usage response.");
	return n;
}

function normalizeCodexWindow(
	w: Static<typeof codexWindowSchema>,
	limitName: string,
	meteredFeature: string | null,
	kind: "primary" | "secondary",
): UsageWindow {
	return {
		limitName,
		meteredFeature,
		kind,
		usedPercent: w.used_percent,
		durationSeconds: w.limit_window_seconds || null,
		resetsAt: w.reset_at ? new Date(w.reset_at * 1000).toISOString() : null,
	};
}

function collectCodexWindows(
	raw: Static<typeof codexAdditionalWindowsSchema> | null | undefined,
	limitName: string,
	meteredFeature: string | null,
): UsageWindow[] {
	if (!raw) return [];
	return (["primary", "secondary"] as const).flatMap((kind) => {
		const candidate = raw[`${kind}_window`];
		return checkValue(codexWindowSchema, candidate) === undefined
			? [normalizeCodexWindow(candidate as Static<typeof codexWindowSchema>, limitName, meteredFeature, kind)]
			: [];
	});
}

const CODEX_ORIGIN = "https://chatgpt.com/backend-api";
const OPTIONAL_BILLING_TIMEOUT = 2_500;
type MonthlyCredits = NonNullable<SubscriptionUsage["monthlyCredits"]>;
type ResetCredits = NonNullable<SubscriptionUsage["resets"]>;

function billingObject(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function positiveOrZero(value: unknown): number | undefined {
	if (value === undefined || value === null || checkValue(codexAmountSchema, value) !== undefined) return undefined;
	const number = Number(value);
	return Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER ? number : undefined;
}

function readInlineMonthly(raw: unknown): { window?: UsageWindow; credits?: MonthlyCredits } {
	const source = billingObject(raw);
	if (!source) return {};
	const limit = positiveOrZero(source.limit);
	if (!limit) return {};
	const used = positiveOrZero(source.used);
	const remaining = positiveOrZero(source.remaining_percent ?? source.remainingPercent);
	const usedPercent =
		remaining !== undefined && remaining <= 100
			? 100 - remaining
			: used !== undefined
				? (used / limit) * 100
				: undefined;
	const seconds = positiveOrZero(source.resets_at ?? source.reset_at ?? source.resetsAt);
	const reset = seconds && seconds <= 8_640_000_000_000 ? new Date(Math.floor(seconds) * 1_000) : null;
	return {
		...(used !== undefined ? { credits: { used, limit } } : {}),
		...(usedPercent !== undefined && Number.isFinite(usedPercent)
			? {
					window: {
						limitName: "Monthly credits",
						meteredFeature: "credits",
						kind: "primary",
						usedPercent,
						durationSeconds: monthlyDurationSeconds(reset),
						resetsAt: reset?.toISOString() ?? null,
						periodBasis: "calendar-month-estimate",
					},
				}
			: {}),
	};
}

function readMonthlyCredits(body: Record<string, unknown> | undefined): MonthlyCredits | undefined {
	if (!body) return undefined;
	const unit = body.balance_unit;
	if (unit != null && (typeof unit !== "string" || unit.toLowerCase() !== "credit")) return undefined;
	const used = positiveOrZero(body.current_month_usage);
	if (used === undefined) return undefined;
	if (body.effective_monthly_limit === null) return { used, limit: null };
	const effective = billingObject(body.effective_monthly_limit);
	if (!effective) return undefined;
	const mode = effective.enforcement_mode;
	// Missing or unrecognised data cannot turn a limited balance into an unlimited one.
	if (mode != null && typeof mode !== "string") return undefined;
	if (mode && ["none", "off", "disabled", "no_limit"].includes(mode.toLowerCase())) return { used, limit: null };
	const limit = positiveOrZero(effective.limit);
	return limit && limit > 0 ? { used, limit } : effective.limit === null ? { used, limit: null } : undefined;
}

function readResetCredits(raw: unknown, now: number, withDates: boolean): ResetCredits | undefined {
	const summary = billingObject(raw);
	const count = summary?.available_count;
	if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return undefined;
	if (!withDates || !count || !Array.isArray(summary?.credits)) return { available: count };
	const expiries = summary.credits
		.flatMap((item) => {
			const credit = billingObject(item);
			if (
				credit?.status !== "available" ||
				typeof credit.expires_at !== "string" ||
				!credit.expires_at.includes("T")
			)
				return [];
			try {
				const date = parseSubscriptionUsageDate(credit.expires_at, "Invalid credit expiry");
				return date && date.getTime() > now ? [date.toISOString()] : [];
			} catch {
				return [];
			}
		})
		.sort()
		.slice(0, Math.min(MAX_RESET_CREDIT_EXPIRIES, count));
	return { available: count, ...(expiries.length > 0 ? { expiries } : {}) };
}

async function readOptionalCodexBilling(
	path: string,
	headers: Headers,
	account: string,
	fetcher: Fetcher,
): Promise<Record<string, unknown> | undefined> {
	try {
		const reply = await fetcher(`${CODEX_ORIGIN}${path}`, {
			headers,
			redirect: "error",
			signal: AbortSignal.timeout(OPTIONAL_BILLING_TIMEOUT),
		});
		if (!reply.ok) {
			await reply.body?.cancel();
			return undefined;
		}
		const data = billingObject(await reply.json());
		if ([data?.account_id, data?.accountId].some((claim) => claim !== undefined && claim !== account))
			return undefined;
		return data;
	} catch {
		return undefined;
	}
}

export async function fetchCodexSubscriptionUsage(
	accessToken: string,
	fetcher: Fetcher = fetch,
	storedAccountId?: string,
	options?: { billingDetails?: boolean; now?: () => number },
): Promise<SubscriptionUsage> {
	let claim: string | undefined;
	try {
		if (!storedAccountId || accessToken.split(".").length === 3) claim = extractCodexAccountId(accessToken);
	} catch {
		throw new SubscriptionAccessError("OpenAI credentials are invalid. Reconnect OpenAI Codex.");
	}
	if (claim && storedAccountId && claim !== storedAccountId) {
		throw new SubscriptionAccessError("OpenAI Codex account changed. Reconnect OpenAI Codex.");
	}
	const accountId = claim ?? storedAccountId;
	const headers = new Headers({ Authorization: `Bearer ${accessToken}`, Accept: "application/json" });
	if (accountId) headers.set("ChatGPT-Account-Id", accountId);
	const payload = await fetchSubscriptionUsageJson(
		`${CODEX_ORIGIN}/wham/usage`,
		{ headers },
		codexPayloadSchema,
		subscriptionUsageMessages("OpenAI", "OpenAI Codex"),
		fetcher,
	);
	const knownKeys = [
		"plan_type",
		"rate_limit",
		"credits",
		"code_review_rate_limit",
		"additional_rate_limits",
		"individual_limit",
		"individualLimit",
		"spend_control",
		"spendControl",
		"chatpass",
		"rate_limit_reset_credits",
	];
	if (!Object.keys(payload).some((k) => knownKeys.includes(k))) {
		throw new SubscriptionUsageError("OpenAI returned an unrecognized usage response.");
	}

	const limits = payload.rate_limit;
	const additional = (Array.isArray(payload.additional_rate_limits) ? payload.additional_rate_limits : []).flatMap(
		(entry) => {
			if (
				checkValue(codexAdditionalEntrySchema, entry) !== undefined ||
				checkValue(
					codexAdditionalWindowsSchema,
					(entry as Static<typeof codexAdditionalEntrySchema>).rate_limit,
				) !== undefined
			) {
				return [];
			}
			const typed = entry as Static<typeof codexAdditionalEntrySchema>;
			return collectCodexWindows(
				typed.rate_limit as Static<typeof codexAdditionalWindowsSchema>,
				typed.limit_name ?? typed.metered_feature ?? "Additional allowance",
				typed.metered_feature ?? null,
			);
		},
	);
	const review =
		checkValue(codexAdditionalWindowsSchema, payload.code_review_rate_limit) === undefined
			? collectCodexWindows(
					payload.code_review_rate_limit as Static<typeof codexAdditionalWindowsSchema>,
					"Code review",
					"code_review",
				)
			: [];
	const chatpassRaw =
		payload.chatpass !== null && typeof payload.chatpass === "object"
			? (payload.chatpass as { windows?: unknown }).windows
			: undefined;
	const chatpass = Array.isArray(chatpassRaw)
		? chatpassRaw
				.filter((w): w is Static<typeof codexWindowSchema> => checkValue(codexWindowSchema, w) === undefined)
				.map((w) => normalizeCodexWindow(w, "Chatpass", "chatpass", "primary"))
		: [];

	const spendControl = billingObject(payload.spend_control ?? payload.spendControl);
	const individual =
		payload.individual_limit ??
		payload.individualLimit ??
		limits?.individual_limit ??
		limits?.individualLimit ??
		spendControl?.individual_limit ??
		spendControl?.individualLimit;
	const monthly = readInlineMonthly(individual);
	const windows = [...collectCodexWindows(limits, "Codex", null), ...review, ...additional, ...chatpass];
	if (monthly.window) windows.push(monthly.window);

	const at = options?.now?.() ?? Date.now();
	const usage: SubscriptionUsage = {
		plan: payload.plan_type ?? null,
		checkedAt: new Date(at).toISOString(),
		allowed: limits?.allowed ?? null,
		limitReached: limits?.limit_reached ?? null,
		windows,
	};
	if (payload.credits) {
		codexAmount(payload.credits.balance);
		usage.credits = {
			unlimited: payload.credits.unlimited ?? false,
			balance: payload.credits.balance == null ? null : String(payload.credits.balance).trim(),
		};
	}
	const resets = readResetCredits(payload.rate_limit_reset_credits, at, options?.billingDetails === true);
	if (resets) usage.resets = resets;
	if (options?.billingDetails) {
		if (monthly.credits) usage.monthlyCredits = monthly.credits;
		// Only select an explicit account already verified by the quota request. Do not fetch a different profile.
		if (accountId && /^[a-zA-Z0-9_-]{1,128}$/.test(accountId)) {
			const accountPath = `/accounts/${accountId}`;
			const readMonthly =
				!monthly.credits && (spendControl !== undefined || billingObject(individual) !== undefined);
			const readInventory =
				resets && (resets.expiries?.length ?? 0) < Math.min(resets.available, MAX_RESET_CREDIT_EXPIRIES);
			const [spend, inventory] = await Promise.all([
				readMonthly
					? readOptionalCodexBilling(
							`${accountPath}/spend-controls/current-user/monthly-usage`,
							headers,
							accountId,
							fetcher,
						)
					: undefined,
				readInventory
					? readOptionalCodexBilling(
							"/wham/rate-limit-reset-credits",
							new Headers([...headers, ["OpenAI-Beta", "codex-1"]]),
							accountId,
							fetcher,
						)
					: undefined,
			]);
			const exact = readMonthlyCredits(spend);
			// Do not contradict the positive cap returned by the regular quota read.
			const inlineCap = positiveOrZero(billingObject(individual)?.limit);
			if (exact && (!inlineCap || exact.limit === inlineCap)) usage.monthlyCredits = exact;
			const refreshed = readResetCredits(inventory, options.now?.() ?? Date.now(), true);
			if (refreshed) usage.resets = refreshed;
		}
	}
	return usage;
}

// ---------------------------------------------------------------------------
// 3. GitHub Copilot (`https://api.github.com/copilot_internal/user`)
// ---------------------------------------------------------------------------

const copilotCountSchema = union([num(), str({ pattern: "^-?\\d+(?:\\.\\d+)?$" })]);
const copilotQuotaSchema = obj({
	unlimited: opt(bool()),
	percent_remaining: opt(copilotCountSchema),
	remaining: opt(copilotCountSchema),
	quota_remaining: opt(copilotCountSchema),
	credits_used: opt(copilotCountSchema),
	entitlement: opt(copilotCountSchema),
	overage_permitted: opt(bool()),
	overage_count: opt(copilotCountSchema),
	quota_id: opt(str()),
	quota_reset_at: opt(union([num({ min: 0, max: 8_640_000_000_000 }), nul()])),
});
type CopilotQuota = Static<typeof copilotQuotaSchema>;

const copilotQuotaCountsSchema = opt(
	union([obj({ chat: opt(copilotCountSchema), completions: opt(copilotCountSchema) }), nul()]),
);

const copilotPayloadSchema = obj({
	copilot_plan: opt(str()),
	access_type_sku: opt(str()),
	quota_reset_date: opt(union([str(), nul()])),
	quota_reset_date_utc: opt(union([str(), nul()])),
	limited_user_reset_date: opt(union([str(), nul()])),
	token_based_billing: opt(bool()),
	monthly_quotas: copilotQuotaCountsSchema,
	limited_user_quotas: copilotQuotaCountsSchema,
	quota_snapshots: opt(union([map(unknown()), nul()])),
});

const COPILOT_FEATURES = ["premium_models", "premium_interactions", "chat", "completions"] as const;
type CopilotFeature = (typeof COPILOT_FEATURES)[number];
const COPILOT_FEATURE_SET = new Set<string>(COPILOT_FEATURES);

function copilotUsageEndpoint(enterpriseUrl: string | undefined): string {
	const host = enterpriseUrl?.trim();
	if (!host) return "https://api.github.com/copilot_internal/user";
	const invalidHost = () =>
		new SubscriptionUsageError("GitHub Copilot enterprise sign-in metadata is invalid. Reconnect GitHub Copilot.");
	let url: URL;
	try {
		url = new URL(host.includes("://") ? host : `https://${host}`);
	} catch {
		throw invalidHost();
	}
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.port ||
		url.pathname !== "/" ||
		url.search ||
		url.hash
	) {
		throw invalidHost();
	}
	const domain = url.hostname;
	if (domain === "github.com" || domain === "api.github.com") return "https://api.github.com/copilot_internal/user";
	if (!/^(?:api\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ghe\.com$/.test(domain)) throw invalidHost();
	const apiHost = domain.startsWith("api.") ? domain : `api.${domain}`;
	return `https://${apiHost}/copilot_internal/user`;
}

export async function fetchGitHubCopilotSubscriptionUsage(
	githubToken: string,
	fetcher: Fetcher = fetch,
	enterpriseUrl?: string,
): Promise<SubscriptionUsage> {
	const msgs = subscriptionUsageMessages("GitHub Copilot");
	const payload = await fetchSubscriptionUsageJson(
		copilotUsageEndpoint(enterpriseUrl),
		{
			headers: {
				Authorization: `token ${githubToken}`,
				Accept: "application/json",
				"Editor-Version": "vscode/1.96.2",
				"Editor-Plugin-Version": "copilot-chat/0.26.7",
				"User-Agent": "GitHubCopilotChat/0.26.7",
				"X-Github-Api-Version": "2025-04-01",
			},
		},
		copilotPayloadSchema,
		{
			...msgs,
			unavailable: (status) =>
				status === 403
					? "GitHub denied the usage check (HTTP 403). Check your account access or policy."
					: status === 429
						? "GitHub rate-limited usage checks (HTTP 429). Try again later."
						: msgs.unavailable(status),
		},
		fetcher,
	);

	const accountReset = parseSubscriptionUsageDate(
		payload.quota_reset_date_utc ?? payload.quota_reset_date ?? payload.limited_user_reset_date,
		msgs.unrecognized,
	);
	const checkedAt = new Date();
	const snapshots: Partial<Record<CopilotFeature, CopilotQuota>> = {};
	for (const feature of COPILOT_FEATURES) {
		const q = payload.quota_snapshots?.[feature];
		if (q == null) continue;
		if (checkValue(copilotQuotaSchema, q) !== undefined) throw new SubscriptionUsageError(msgs.unrecognized);
		snapshots[feature] = q as CopilotQuota;
	}
	const isMeteredQuota = (q: CopilotQuota) => {
		const ent = q.entitlement === undefined ? undefined : Number(q.entitlement);
		const rem = q.percent_remaining === undefined ? undefined : Number(q.percent_remaining);
		const qty = q.quota_remaining ?? q.remaining ?? q.credits_used;
		return (
			!q.unlimited &&
			ent !== 0 &&
			ent !== -1 &&
			((rem !== undefined && Number.isFinite(rem)) ||
				(ent !== undefined && ent > 0 && Number.isFinite(ent) && qty !== undefined && Number.isFinite(Number(qty))))
		);
	};
	for (const [key, raw] of Object.entries(payload.quota_snapshots ?? {})) {
		if (COPILOT_FEATURE_SET.has(key) || checkValue(copilotQuotaSchema, raw) !== undefined) continue;
		const q = raw as CopilotQuota;
		const lower = key.toLowerCase();
		const feature: CopilotFeature | undefined = lower.includes("chat")
			? "chat"
			: lower.includes("premium")
				? "premium_interactions"
				: lower.includes("completion") || lower.includes("code")
					? "completions"
					: undefined;
		if (!feature) continue;
		const existing = snapshots[feature];
		if (!existing || (!isMeteredQuota(existing) && isMeteredQuota(q))) {
			snapshots[feature] = { quota_id: key, ...q, credits_used: q.credits_used ?? existing?.credits_used };
		}
	}

	const free = payload.copilot_plan === "free" || payload.access_type_sku === "free_limited_copilot";
	const premiumLabel =
		payload.token_based_billing === true
			? "AI credits"
			: payload.token_based_billing === false
				? "Premium requests"
				: "Premium allowance";
	const allowances: ReportedAllowance[] = [];

	const toAllowance = (feature: CopilotFeature, q: CopilotQuota): ReportedAllowance => {
		const entitlement = q.entitlement === undefined ? undefined : Number(q.entitlement);
		if (entitlement !== undefined && (!Number.isFinite(entitlement) || (entitlement < 0 && entitlement !== -1))) {
			throw new SubscriptionUsageError(msgs.unrecognized);
		}
		const remainingCount = q.quota_remaining ?? q.remaining;
		const remainingQuantity = remainingCount === undefined ? null : Number(remainingCount);
		let remaining = q.percent_remaining === undefined ? undefined : Number(q.percent_remaining);
		if (remaining === undefined && entitlement !== undefined && entitlement > 0) {
			if (remainingQuantity !== null) remaining = (remainingQuantity / entitlement) * 100;
			else if (q.credits_used !== undefined) remaining = 100 - (Number(q.credits_used) / entitlement) * 100;
		}
		const overageCount = q.overage_count === undefined ? null : Number(q.overage_count);
		const creditsUsed = q.credits_used === undefined ? null : Number(q.credits_used);
		if (
			(remaining !== undefined && !Number.isFinite(remaining)) ||
			(remainingQuantity !== null && !Number.isFinite(remainingQuantity)) ||
			(overageCount !== null && (!Number.isFinite(overageCount) || overageCount < 0)) ||
			(creditsUsed !== null && (!Number.isFinite(creditsUsed) || creditsUsed < 0))
		) {
			throw new SubscriptionUsageError(msgs.unrecognized);
		}
		const quotaReset =
			q.quota_reset_at != null && q.quota_reset_at > 0 ? new Date(Math.floor(q.quota_reset_at) * 1000) : null;
		const staleQuota = quotaReset !== null && quotaReset.getTime() <= checkedAt.getTime();
		const futureAccount = accountReset !== null && accountReset.getTime() > checkedAt.getTime();
		const reset = staleQuota && futureAccount ? accountReset : (quotaReset ?? accountReset);
		const label =
			feature === "chat" ? "Chat requests" : feature === "completions" ? "Code completions" : premiumLabel;
		return {
			quotaId: feature,
			sourceQuotaId: q.quota_id ?? null,
			label,
			unit:
				feature === "chat"
					? "requests"
					: feature === "completions"
						? "completions"
						: payload.token_based_billing === true
							? "credits"
							: payload.token_based_billing === false
								? "requests"
								: "unknown",
			selected: false,
			entitlement: entitlement ?? null,
			remaining: remainingQuantity,
			remainingPercent: remaining === undefined ? null : Math.max(0, Math.min(100, remaining)),
			remainingPercentSource:
				q.percent_remaining !== undefined ? "reported" : remaining === undefined ? "unknown" : "quantity-estimate",
			unlimited: q.unlimited === true || entitlement === -1,
			overageCount,
			overagePermitted: q.overage_permitted ?? null,
			creditsUsed,
			resetsAt: reset?.toISOString() ?? null,
		};
	};

	const isMetered = (entry: ReportedAllowance | undefined) =>
		entry !== undefined && !entry.unlimited && entry.entitlement !== 0 && entry.remainingPercent !== null;

	for (const feature of COPILOT_FEATURES) {
		const q = snapshots[feature];
		if (q) allowances.push(toAllowance(feature, q));
	}
	for (const feature of ["chat", "completions"] as const) {
		const total = payload.monthly_quotas?.[feature];
		const left = payload.limited_user_quotas?.[feature];
		if (total === undefined || left === undefined || Number(total) <= 0) continue;
		const idx = allowances.findIndex((a) => a.quotaId === feature);
		if (isMetered(allowances[idx])) continue;
		const fb = toAllowance(feature, { entitlement: total, remaining: left, quota_id: "monthly_quotas" });
		if (idx === -1) allowances.push(fb);
		else allowances[idx] = { ...fb, creditsUsed: allowances[idx]!.creditsUsed };
	}

	const find = (f: CopilotFeature) => allowances.find((a) => a.quotaId === f);
	const premium = (["premium_models", "premium_interactions"] as const)
		.map(find)
		.find((a) => a !== undefined && a.entitlement !== 0);
	const monthlyCompletions = find("completions");
	const primary = free
		? find("chat")
		: isMetered(premium)
			? premium
			: monthlyCompletions?.sourceQuotaId === "monthly_quotas" && isMetered(monthlyCompletions)
				? monthlyCompletions
				: (premium ??
					(isMetered(monthlyCompletions) ? monthlyCompletions : undefined) ??
					find("premium_models") ??
					find("premium_interactions") ??
					find("chat"));

	if (primary) primary.selected = true;
	if (find("premium_models") && find("premium_interactions")) {
		find("premium_interactions")!.label = "Premium interactions";
	}
	const windows: UsageWindow[] = [];
	if (primary && isMetered(primary)) {
		const reset = primary.resetsAt === null ? null : new Date(primary.resetsAt);
		windows.push({
			periodBasis: "calendar-month-estimate",
			limitName: primary.label,
			meteredFeature: primary.quotaId,
			kind: "primary",
			usedPercent: 100 - primary.remainingPercent!,
			durationSeconds: monthlyDurationSeconds(reset),
			resetsAt: primary.resetsAt,
		});
	}

	return {
		plan: payload.copilot_plan ?? null,
		checkedAt: checkedAt.toISOString(),
		allowed: null,
		limitReached: null,
		allowances,
		windows,
	};
}

// ---------------------------------------------------------------------------
// 4. OpenCode Go (`https://opencode.ai/inference/go/v1/usage`)
// ---------------------------------------------------------------------------

const openCodeWindowSchema = obj({
	status: union([lit("ok"), lit("rate-limited")]),
	percent: num({ min: 0, max: 100 }),
	resetsAt: str(),
});
const openCodePayloadSchema = obj({
	usage: obj({
		rolling: openCodeWindowSchema,
		weekly: openCodeWindowSchema,
		monthly: openCodeWindowSchema,
	}),
});

export async function fetchOpenCodeGoSubscriptionUsage(
	apiKey: string,
	fetcher: Fetcher = fetch,
): Promise<SubscriptionUsage> {
	const msgs = subscriptionUsageMessages("OpenCode Go");
	const response = await requestSubscriptionUsage(
		"https://opencode.ai/inference/go/v1/usage",
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
		msgs.unreachable,
		fetcher,
	);
	if (response.status === 401) throw new SubscriptionAccessError(msgs.rejected, usageRetryAfter(response));
	if (response.status === 403) {
		throw new SubscriptionAccessError(
			"This API key does not have an OpenCode Go subscription. Check your subscription in OpenCode Console.",
			usageRetryAfter(response),
		);
	}
	if (!response.ok) throw new SubscriptionUsageError(msgs.unavailable(response.status), usageRetryAfter(response));
	const { usage } = await readSubscriptionUsageJson(response, openCodePayloadSchema, msgs);
	const specs = [
		["rolling", "Rolling", 5 * 3600],
		["weekly", "Weekly", 7 * 86400],
		["monthly", "Monthly", null],
	] as const;
	const windows: UsageWindow[] = specs.map(([key, limitName, durationSeconds]) => {
		const w = usage[key];
		const reset = parseSubscriptionUsageDate(w.resetsAt, msgs.unrecognized);
		if (!reset) throw new SubscriptionUsageError(msgs.unrecognized);
		return {
			limitName,
			meteredFeature: null,
			kind: key === "rolling" ? "primary" : "secondary",
			usedPercent: w.percent,
			durationSeconds,
			resetsAt: reset.toISOString(),
			limitReached: w.status === "rate-limited",
		};
	});
	const limitReached = Object.values(usage).some((w) => w.status === "rate-limited");
	return { plan: null, checkedAt: new Date().toISOString(), allowed: !limitReached, limitReached, windows };
}

// ---------------------------------------------------------------------------
// 5. Radius (`https://radius.pi.dev/v1/billing`)
// ---------------------------------------------------------------------------

const radiusPayloadSchema = obj({
	currency: str({ pattern: "^[A-Za-z]{3}$" }),
	balance: obj({ available: num() }),
	current_period: obj({ ends_at: str(), actual_charged: num({ min: 0 }) }),
});

const DEFAULT_RADIUS_ORIGIN = "https://radius.pi.dev";

function issuerOrigin(raw: string): string | undefined {
	const value = raw.trim();
	if (!value) return undefined;
	const parsed = URL.parse(value.includes("://") ? value : `https://${value}`);
	if (parsed && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash)
		return parsed.origin;
}

function radiusBillingOrigin(gatewayUrl?: string, gateway?: string): string {
	let configured: string;
	try {
		configured = radiusGateway();
	} catch {
		throw new SubscriptionUsageError("Check this Pi’s configured Radius gateway.");
	}
	// Missing issuer metadata belongs to the default gateway, as in Pi's native sign-in.
	// Metadata may confirm the configured issuer, never choose where the token goes.
	const issuers = [gatewayUrl, gateway].filter((value) => value !== undefined);
	if (
		issuers.length === 0
			? configured !== DEFAULT_RADIUS_ORIGIN
			: issuers.some((raw) => issuerOrigin(raw) !== configured)
	)
		throw new SubscriptionAccessError("Sign in to Radius again on this Pi’s configured gateway.");
	return configured;
}

export async function fetchRadiusUsage(
	accessToken: string,
	fetcher: Fetcher = fetch,
	gatewayUrl?: string | undefined,
	gateway?: string | undefined,
): Promise<SubscriptionUsage> {
	const origin = radiusBillingOrigin(gatewayUrl, gateway);
	const payload = await fetchSubscriptionUsageJson(
		`${origin}/v1/billing`,
		{ headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } },
		radiusPayloadSchema,
		{
			unreachable: "Could not reach Radius to check credits. Try again.",
			rejected: "Radius rejected the credentials. Reconnect Radius.",
			unavailable: (status) => `Radius credits are unavailable (HTTP ${status}). Try again later.`,
			invalid: "Radius returned an invalid billing response.",
			unrecognized: "Radius returned an unrecognized billing response.",
		},
		fetcher,
	);
	return {
		plan: null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		limitReached: null,
		windows: [],
		balance: {
			currency: payload.currency,
			available: payload.balance.available,
			monthSpend: payload.current_period.actual_charged,
		},
	};
}

// ---------------------------------------------------------------------------
// 6. xAI (`https://cli-chat-proxy.grok.com/v1/billing?format=credits`)
// ---------------------------------------------------------------------------

const xaiNumberSchema = union([num(), str({ pattern: "^-?\\d+(?:\\.\\d+)?$" })]);
const xaiAmountSchema = opt(union([obj({ val: opt(xaiNumberSchema) }), nul()]));
const xaiNullableString = opt(union([str(), nul()]));
const xaiWalletSchema = obj({ val: opt(xaiNumberSchema) });
const xaiPayloadSchema = obj({
	subscriptionTier: xaiNullableString,
	config: obj({
		currentPeriod: opt(union([obj({ start: xaiNullableString, end: xaiNullableString }), nul()])),
		billingPeriodStart: xaiNullableString,
		billingPeriodEnd: xaiNullableString,
		creditUsagePercent: opt(union([num({ min: 0 }), nul()])),
		onDemandCap: xaiAmountSchema,
		onDemandUsed: xaiAmountSchema,
		subscriptionTier: xaiNullableString,
		prepaidBalance: opt(unknown()),
	}),
});

export async function fetchXaiSubscriptionUsage(
	accessToken: string,
	fetcher: Fetcher = fetch,
): Promise<SubscriptionUsage> {
	const msgs = subscriptionUsageMessages("xAI");
	const payload = await fetchSubscriptionUsageJson(
		"https://cli-chat-proxy.grok.com/v1/billing?format=credits",
		{
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"X-XAI-Token-Auth": "xai-grok-cli",
				Accept: "application/json",
			},
		},
		xaiPayloadSchema,
		msgs,
		fetcher,
	);
	const { config } = payload;
	const [periodStart, periodEnd] = config.currentPeriod?.end
		? [config.currentPeriod.start, config.currentPeriod.end]
		: [config.billingPeriodStart, config.billingPeriodEnd];
	const end = parseSubscriptionUsageDate(periodEnd, msgs.unrecognized);
	const start = parseSubscriptionUsageDate(periodStart, msgs.unrecognized);
	const cap = config.onDemandCap == null ? undefined : Number(config.onDemandCap.val ?? 0);
	const used = config.onDemandUsed == null ? undefined : Number(config.onDemandUsed.val ?? 0);
	if ([cap, used].some((v) => v !== undefined && (!Number.isFinite(v) || v < 0))) {
		throw new SubscriptionUsageError(msgs.unrecognized);
	}
	const onDemandPercent = cap !== undefined && cap > 0 && used !== undefined ? (used / cap) * 100 : undefined;
	const usedPercent = config.creditUsagePercent ?? onDemandPercent;
	if (usedPercent !== undefined && !Number.isFinite(usedPercent)) throw new SubscriptionUsageError(msgs.unrecognized);

	const cents =
		checkValue(xaiWalletSchema, config.prepaidBalance) === undefined
			? Number((config.prepaidBalance as Static<typeof xaiWalletSchema>).val ?? 0)
			: undefined;
	const walletUsd = cents !== undefined && Number.isSafeInteger(cents) && cents >= 0 ? cents / 100 : undefined;
	if (usedPercent === undefined && end === null && walletUsd === undefined) {
		throw new SubscriptionUsageError(msgs.unrecognized);
	}
	const duration =
		start !== null && end !== null && end > start ? Math.round((end.getTime() - start.getTime()) / 1000) : null;

	const usage: SubscriptionUsage = {
		plan: config.subscriptionTier ?? payload.subscriptionTier ?? null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		limitReached: usedPercent === undefined ? null : usedPercent >= 100,
		windows:
			usedPercent === undefined
				? []
				: [
						{
							limitName: "Grok",
							meteredFeature: null,
							kind: "primary",
							usedPercent,
							durationSeconds: duration !== null && duration > 0 ? duration : null,
							resetsAt: end?.toISOString() ?? null,
						},
					],
	};
	if (walletUsd !== undefined) {
		usage.balance = { currency: "USD", available: walletUsd, monthSpend: null };
	}
	return usage;
}

// ---------------------------------------------------------------------------
// 7. OpenRouter (`https://openrouter.ai/api/v1/key`)
// ---------------------------------------------------------------------------

const openRouterDataSchema = obj({
	label: opt(union([str(), nul()])),
	usage: num({ min: 0 }),
	limit: opt(union([num({ min: 0 }), nul()])),
	limit_remaining: opt(union([num(), nul()])),
	limit_reset: opt(union([str(), nul()])),
	usage_daily: opt(union([num({ min: 0 }), nul()])),
	usage_weekly: opt(union([num({ min: 0 }), nul()])),
	usage_monthly: opt(union([num({ min: 0 }), nul()])),
	is_free_tier: opt(union([bool(), nul()])),
});
const openRouterPayloadSchema = obj({ data: openRouterDataSchema });

export async function fetchOpenRouterUsage(apiKey: string, fetcher: Fetcher = fetch): Promise<SubscriptionUsage> {
	const msgs = subscriptionUsageMessages("OpenRouter");
	const { data } = await fetchSubscriptionUsageJson(
		"https://openrouter.ai/api/v1/key",
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
		openRouterPayloadSchema,
		msgs,
		fetcher,
	);
	const limit = data.limit ?? null;
	const remaining = data.limit_remaining ?? (limit !== null ? Math.max(0, limit - data.usage) : null);
	const windows: UsageWindow[] = [];
	if (limit !== null && limit > 0) {
		const usedPercent = Math.max(0, Math.min(100, (data.usage / limit) * 100));
		windows.push({
			limitName: "Key limit",
			meteredFeature: null,
			kind: "primary",
			usedPercent,
			durationSeconds: null,
			resetsAt: null,
			...(usedPercent >= 100 ? { limitReached: true } : {}),
		});
	}
	const details: { label: string; value: string }[] = [];
	const usd = (val: number) => `$${val.toFixed(2)}`;
	details.push({ label: "Total key spend", value: usd(data.usage) });
	if (data.usage_daily != null) details.push({ label: "Today", value: usd(data.usage_daily) });
	if (data.usage_weekly != null) details.push({ label: "This week", value: usd(data.usage_weekly) });
	if (data.usage_monthly != null) details.push({ label: "This month", value: usd(data.usage_monthly) });
	if (data.limit_reset) details.push({ label: "Limit reset", value: data.limit_reset });

	return {
		plan: data.is_free_tier === true ? "Free tier" : null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		limitReached: remaining !== null ? remaining <= 0 : null,
		windows,
		...(remaining !== null
			? { balance: { currency: "USD", available: remaining, monthSpend: data.usage_monthly ?? null } }
			: {}),
		details,
	};
}

// ---------------------------------------------------------------------------
// 8. DeepSeek (`https://api.deepseek.com/user/balance`)
// ---------------------------------------------------------------------------

const deepSeekBalanceInfoSchema = obj({
	currency: str(),
	total_balance: str(),
	granted_balance: opt(str()),
	topped_up_balance: opt(str()),
});
const deepSeekPayloadSchema = obj({
	is_available: opt(bool()),
	balance_infos: arr(deepSeekBalanceInfoSchema),
});

export async function fetchDeepSeekUsage(apiKey: string, fetcher: Fetcher = fetch): Promise<SubscriptionUsage> {
	const msgs = subscriptionUsageMessages("DeepSeek");
	const payload = await fetchSubscriptionUsageJson(
		"https://api.deepseek.com/user/balance",
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
		deepSeekPayloadSchema,
		msgs,
		fetcher,
	);
	const chosen =
		payload.balance_infos.find((b) => b.currency.toUpperCase() === "USD") ?? payload.balance_infos[0] ?? undefined;
	if (!chosen) throw new SubscriptionUsageError(msgs.unrecognized);
	const available = Number.parseFloat(chosen.total_balance);
	if (!Number.isFinite(available)) throw new SubscriptionUsageError(msgs.unrecognized);
	const details: { label: string; value: string }[] = [];
	const sym = chosen.currency.toUpperCase() === "USD" ? "$" : `${chosen.currency.toUpperCase()} `;
	if (chosen.topped_up_balance !== undefined) {
		const topUp = Number.parseFloat(chosen.topped_up_balance);
		if (Number.isFinite(topUp)) details.push({ label: "Topped up", value: `${sym}${topUp.toFixed(2)}` });
	}
	if (chosen.granted_balance !== undefined) {
		const granted = Number.parseFloat(chosen.granted_balance);
		if (Number.isFinite(granted) && granted > 0) {
			details.push({ label: "Granted", value: `${sym}${granted.toFixed(2)}` });
		}
	}
	const limitReached = payload.is_available === false || available <= 0;
	return {
		plan: null,
		checkedAt: new Date().toISOString(),
		allowed: payload.is_available ?? available > 0,
		limitReached,
		windows: [],
		balance: { currency: chosen.currency.toUpperCase(), available, monthSpend: null },
		...(details.length > 0 ? { details } : {}),
	};
}

// ---------------------------------------------------------------------------
// 9. Moonshot AI / Kimi (`https://api.moonshot.ai/v1/users/me/balance` & `.cn`)
// ---------------------------------------------------------------------------

const moonshotPayloadSchema = obj({
	data: obj({
		available_balance: num(),
		voucher_balance: opt(num()),
		cash_balance: opt(num()),
	}),
});

export async function fetchMoonshotUsage(
	apiKey: string,
	fetcher: Fetcher = fetch,
	region: "global" | "cn" = "global",
): Promise<SubscriptionUsage> {
	const label = region === "cn" ? "Moonshot AI CN" : "Moonshot AI";
	const host = region === "cn" ? "https://api.moonshot.cn" : "https://api.moonshot.ai";
	const currency = region === "cn" ? "CNY" : "USD";
	const sym = region === "cn" ? "CN¥" : "$";
	const msgs = subscriptionUsageMessages(label);
	const { data } = await fetchSubscriptionUsageJson(
		`${host}/v1/users/me/balance`,
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
		moonshotPayloadSchema,
		msgs,
		fetcher,
	);
	const details: { label: string; value: string }[] = [];
	if (data.cash_balance !== undefined) {
		details.push({ label: "Cash", value: `${sym}${data.cash_balance.toFixed(2)}` });
	}
	if (data.voucher_balance !== undefined && data.voucher_balance > 0) {
		details.push({ label: "Vouchers", value: `${sym}${data.voucher_balance.toFixed(2)}` });
	}
	return {
		plan: null,
		checkedAt: new Date().toISOString(),
		allowed: data.available_balance > 0,
		limitReached: data.available_balance <= 0,
		windows: [],
		balance: { currency, available: data.available_balance, monthSpend: null },
		...(details.length > 0 ? { details } : {}),
	};
}

// ---------------------------------------------------------------------------
// 10. Mistral API and Vibe allowances (beta; not prepaid credits)
// ---------------------------------------------------------------------------

const mistralDecimal = union([num({ min: 0 }), str({ pattern: "^\\d+(?:\\.\\d+)?$" })]);
const mistralBudgetSchema = obj({
	usage_percentage: mistralDecimal,
	reset_at: opt(union([str(), nul()])),
	initial_budget: opt(unknown()),
	currency: opt(unknown()),
});
const mistralBudgetsSchema = obj({ api_budget: opt(unknown()), vibe_budget: opt(unknown()) });

function mistralAllowance(raw: unknown, feature: "api" | "vibe", invalid: string) {
	if (checkValue(mistralBudgetSchema, raw) !== undefined) return undefined;
	const budget = raw as Static<typeof mistralBudgetSchema>;
	const usedPercent = Number(budget.usage_percentage);
	if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) return undefined;
	let reset: Date | null;
	try {
		reset = parseSubscriptionUsageDate(budget.reset_at, invalid);
	} catch {
		return undefined;
	}
	const window: UsageWindow = {
		limitName: feature === "api" ? "API month" : "Vibe month",
		meteredFeature: feature === "api" ? null : MISTRAL_VIBE_FEATURE,
		kind: feature === "api" ? "primary" : "secondary",
		usedPercent,
		durationSeconds: monthlyDurationSeconds(reset),
		resetsAt: reset?.toISOString() ?? null,
		...(reset !== null ? { periodBasis: "calendar-month-estimate" } : {}),
	};
	const cap = positiveOrZero(budget.initial_budget);
	const currency =
		typeof budget.currency === "string" && /^[A-Z]{3}$/.test(budget.currency) ? budget.currency : undefined;
	const details = [];
	if (cap && currency) {
		const money = new Intl.NumberFormat(undefined, { style: "currency", currency });
		const label = feature === "api" ? "API" : "Vibe";
		details.push(
			{ label: `${label} allowance`, value: money.format(cap) },
			{ label: `Estimated ${label} allowance used`, value: money.format(cap * (usedPercent / 100)) },
		);
	}
	return { window, details };
}

export async function fetchMistralSubscriptionUsage(
	apiKey: string,
	fetcher: Fetcher = fetch,
	options?: { billingDetails?: boolean },
): Promise<SubscriptionUsage> {
	const msgs = subscriptionUsageMessages("Mistral");
	const response = await requestSubscriptionUsage(
		"https://api.mistral.ai/v1/billing/budget",
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
		msgs.unreachable,
		fetcher,
	);
	if (response.status === 401) throw new SubscriptionAccessError(msgs.rejected, usageRetryAfter(response));
	if (response.status === 403) {
		throw new SubscriptionAccessError(
			"Mistral did not grant this API key access to its beta billing budget.",
			usageRetryAfter(response),
		);
	}
	if (!response.ok) throw new SubscriptionUsageError(msgs.unavailable(response.status), usageRetryAfter(response));
	const { api_budget: rawApi, vibe_budget: rawVibe } = await readSubscriptionUsageJson(
		response,
		mistralBudgetsSchema,
		msgs,
	);
	const allowances = [
		mistralAllowance(rawApi, "api", msgs.unrecognized),
		options?.billingDetails ? mistralAllowance(rawVibe, "vibe", msgs.unrecognized) : undefined,
	];
	const windows = allowances.flatMap((allowance) => (allowance ? [allowance.window] : []));
	if (windows.length === 0) throw new SubscriptionUsageError(msgs.unrecognized);
	const details = allowances.flatMap((allowance) => allowance?.details ?? []);
	return {
		plan: null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		limitReached: windows.every((window) => window.usedPercent >= 100),
		windows,
		...(details.length > 0 ? { details } : {}),
	};
}

// ---------------------------------------------------------------------------
// 11. MiniMax M Plan (`https://api.minimax.io/backend/account/token_plan/remains_percent` & `.cn`)
// ---------------------------------------------------------------------------

const miniMaxPercent = opt(union([str({ pattern: "^\\d+(?:\\.\\d+)?%$" }), nul()]));
const miniMaxInt = opt(union([int({ min: 0 }), nul()]));
const miniMaxPayloadSchema = obj({
	base_resp: obj({ status_code: int() }),
	model_remains: opt(
		union([
			arr(
				obj({
					model_name: str(),
					current_interval_used_percent: miniMaxPercent,
					current_interval_total_percent: miniMaxPercent,
					current_interval_status: miniMaxInt,
					end_time: miniMaxInt,
					current_weekly_used_percent: miniMaxPercent,
					current_weekly_total_percent: miniMaxPercent,
					current_weekly_status: miniMaxInt,
					weekly_end_time: miniMaxInt,
				}),
			),
			nul(),
		]),
	),
});

const MINIMAX_ACTIVE = 1;
const MINIMAX_EXHAUSTED = 2;
const MINIMAX_NO_LIMIT = 3;

interface MiniMaxWindow {
	readonly used: string | null | undefined;
	readonly total: string | null | undefined;
	readonly status: number | null | undefined;
	readonly endsAt: number | null | undefined;
	readonly durationSeconds: number;
}

function miniMaxWindow(raw: MiniMaxWindow, unrecognized: string): Omit<UsageWindow, "kind"> | undefined {
	// Scale has no 5-hour limit: the plan reports the window, but nothing counts towards it.
	if (raw.status === MINIMAX_NO_LIMIT) return undefined;
	const used = Number.parseFloat(raw.used ?? "");
	const total = Number.parseFloat(raw.total ?? "100%");
	const usedPercent = (used / total) * 100;
	if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(usedPercent)) {
		throw new SubscriptionUsageError(unrecognized);
	}
	// A window starts with its first use, so an unused one may have no reset time.
	const reset = raw.endsAt ? new Date(raw.endsAt) : null;
	if (reset && !Number.isFinite(reset.getTime())) throw new SubscriptionUsageError(unrecognized);
	return {
		limitName: "M Plan",
		meteredFeature: null,
		usedPercent,
		durationSeconds: raw.durationSeconds,
		resetsAt: reset?.toISOString() ?? null,
		...(raw.status === MINIMAX_ACTIVE || raw.status === MINIMAX_EXHAUSTED
			? { limitReached: raw.status === MINIMAX_EXHAUSTED }
			: {}),
	};
}

export async function fetchMiniMaxSubscriptionUsage(
	apiKey: string,
	fetcher: Fetcher = fetch,
	region: "global" | "cn" = "global",
): Promise<SubscriptionUsage> {
	const label = region === "cn" ? "MiniMax CN" : "MiniMax";
	const host = region === "cn" ? "https://api.minimax.cn" : "https://api.minimax.io";
	const msgs = subscriptionUsageMessages(label);
	const payload = await fetchSubscriptionUsageJson(
		`${host}/backend/account/token_plan/remains_percent`,
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
		miniMaxPayloadSchema,
		msgs,
		fetcher,
	);
	// MiniMax refuses a key with HTTP 200 and the reason in the body.
	const code = payload.base_resp.status_code;
	if (code === 1016) throw new SubscriptionAccessError(msgs.rejected);
	if (code === 1003) {
		throw new SubscriptionAccessError(
			`${label} did not grant this API key access to M Plan usage. Use an M Plan key.`,
		);
	}
	if (code !== 0) throw new SubscriptionUsageError(`${label} usage is unavailable (code ${code}). Try again later.`);
	const plan = payload.model_remains?.find((entry) => entry.model_name === "general");
	if (!plan) throw new SubscriptionUsageError(msgs.unrecognized);
	const windows = [
		miniMaxWindow(
			{
				used: plan.current_interval_used_percent,
				total: plan.current_interval_total_percent,
				status: plan.current_interval_status,
				endsAt: plan.end_time,
				durationSeconds: 5 * 3600,
			},
			msgs.unrecognized,
		),
		miniMaxWindow(
			{
				used: plan.current_weekly_used_percent,
				total: plan.current_weekly_total_percent,
				status: plan.current_weekly_status,
				endsAt: plan.weekly_end_time,
				durationSeconds: 7 * 86400,
			},
			msgs.unrecognized,
		),
	].flatMap((window) => (window ? [window] : []));
	return {
		plan: null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		// The weekly limit covers every model; past the 5-hour one, some models still run.
		limitReached: plan.current_weekly_status === MINIMAX_EXHAUSTED,
		// Some models never count towards the 5-hour window, so the weekly one is the account's summary.
		windows: windows.map((window) => ({
			...window,
			kind: window.durationSeconds === 7 * 86400 || windows.length === 1 ? "primary" : "secondary",
		})),
	};
}

// ---------------------------------------------------------------------------
// 12. Z.AI GLM Coding Plan (`https://api.z.ai/api/monitor/usage/quota/limit` & `open.bigmodel.cn`)
// ---------------------------------------------------------------------------

// Z.AI does not document this endpoint; its ZCode client reads it, so the schema follows
// https://github.com/zai-org/ZCode/blob/main/docs/bigmodel-coding-plan-usage-quota.md
const zaiPromptSchema = obj({
	percentage: num({ min: 0 }),
	nextResetTime: opt(union([int({ min: 0 }), nul()])),
});
const zaiPayloadSchema = obj({
	code: int(),
	msg: opt(union([str(), nul()])),
	message: opt(union([str(), nul()])),
	success: opt(bool()),
	data: opt(
		union([
			obj({
				level: opt(union([str(), nul()])),
				limits: opt(union([arr(unknown()), nul()])),
			}),
			nul(),
		]),
	),
});

const ZAI_NO_PLAN = /不存在\s*coding\s*plan|没有资格|no\s+coding\s+plan|coding\s+plan.*(?:not\s+exist|expired)/i;

function zaiWindow(
	raw: Record<string, unknown>,
	durationSeconds: number,
	unrecognized: string,
): Omit<UsageWindow, "kind"> {
	if (checkValue(zaiPromptSchema, raw) !== undefined) throw new SubscriptionUsageError(unrecognized);
	const limit = raw as Static<typeof zaiPromptSchema>;
	const reset = limit.nextResetTime ? new Date(limit.nextResetTime) : null;
	if (reset && !Number.isFinite(reset.getTime())) throw new SubscriptionUsageError(unrecognized);
	return {
		limitName: "GLM Coding Plan",
		meteredFeature: null,
		usedPercent: limit.percentage,
		// A rounded percentage of 100 does not confirm exhaustion.
		limitReached: false,
		durationSeconds,
		resetsAt: reset?.toISOString() ?? null,
	};
}

function zaiCount(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function zaiToolCalls(row: Record<string, unknown> | undefined) {
	const total = zaiCount(row?.usage);
	if (total === undefined) return undefined;
	const remaining = zaiCount(row?.remaining);
	const used =
		row?.currentValue == null && remaining !== undefined && remaining <= total
			? total - remaining
			: zaiCount(row?.currentValue);
	return used === undefined ? undefined : { label: "Tool calls this month", value: `${used} of ${total}` };
}

export async function fetchZaiCodingPlanUsage(
	apiKey: string,
	fetcher: Fetcher = fetch,
	region: "global" | "cn" = "global",
): Promise<SubscriptionUsage> {
	const label = region === "cn" ? "Z.AI Coding CN" : "Z.AI";
	const host = region === "cn" ? "https://open.bigmodel.cn" : "https://api.z.ai";
	const msgs = subscriptionUsageMessages(label);
	const key = apiKey.trim();
	if (!key) throw new SubscriptionAccessError(msgs.rejected);
	// This endpoint takes the raw key: a `Bearer` prefix fails authentication.
	const response = await requestSubscriptionUsage(
		`${host}/api/monitor/usage/quota/limit`,
		{ headers: { Authorization: key, Accept: "application/json" } },
		msgs.unreachable,
		fetcher,
	);
	const retryAfter = usageRetryAfter(response);
	if (response.status === 401) throw new SubscriptionAccessError(msgs.rejected, retryAfter);
	if (response.status === 403) {
		throw new SubscriptionAccessError(
			`${label} did not grant this API key access to GLM Coding Plan usage. Use a Coding Plan key.`,
			retryAfter,
		);
	}
	if (!response.ok) throw new SubscriptionUsageError(msgs.unavailable(response.status), retryAfter);

	const payload = await readSubscriptionUsageJson(response, zaiPayloadSchema, msgs);
	const { code } = payload;
	if (code === 401 || (code >= 1001 && code <= 1004) || code === 1006) {
		throw new SubscriptionAccessError(msgs.rejected, retryAfter);
	}
	const noPlan = `${label} reports no GLM Coding Plan for this API key. Use a Coding Plan key.`;
	if (code === 403 || code === 1309 || ZAI_NO_PLAN.test(`${payload.msg ?? ""} ${payload.message ?? ""}`)) {
		throw new SubscriptionAccessError(noPlan, retryAfter);
	}
	if ((code !== 200 && code !== 0) || payload.success === false) {
		throw new SubscriptionUsageError(`${label} usage is unavailable (code ${code}). Try again later.`, retryAfter);
	}

	let fiveHours: Omit<UsageWindow, "kind"> | undefined;
	let week: Omit<UsageWindow, "kind"> | undefined;
	let tools: Record<string, unknown> | undefined;
	for (const raw of payload.data?.limits ?? []) {
		const row = billingObject(raw);
		if (!row) continue;
		// Plans since 2026-07 report credits, older ones tokens.
		if (row.type === "TOKENS_LIMIT" || row.type === "CREDIT_LIMIT") {
			if (row.unit === 3 && row.number === 5) {
				const window = zaiWindow(row, 5 * 3600, msgs.unrecognized);
				fiveHours ??= window;
			} else if (row.unit === 6 && (row.number == null || row.number === 1)) {
				const window = zaiWindow(row, 7 * 86400, msgs.unrecognized);
				week ??= window;
			}
		} else if (row.type === "TIME_LIMIT" && row.unit === 5 && row.number === 1) {
			tools ??= row;
		}
	}
	if (!fiveHours && !week) throw new SubscriptionAccessError(noPlan, retryAfter);
	const windows: UsageWindow[] = [];
	if (fiveHours) windows.push({ ...fiveHours, kind: "primary" });
	if (week) windows.push({ ...week, kind: fiveHours ? "secondary" : "primary" });
	const toolCalls = zaiToolCalls(tools);
	const level = payload.data?.level?.trim();
	const plan =
		level && !/^glm\s/i.test(level)
			? `GLM Coding ${level.charAt(0).toUpperCase()}${level.slice(1).toLowerCase()}`
			: level;
	return {
		plan: plan || null,
		checkedAt: new Date().toISOString(),
		allowed: null,
		limitReached: null,
		windows,
		...(toolCalls ? { details: [toolCalls] } : {}),
	};
}
