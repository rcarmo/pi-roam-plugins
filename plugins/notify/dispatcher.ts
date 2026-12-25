// Outbound HTTPS policy validation, quiet-hour suppression, Markdown stripping, optional LLM summarizer,
// HMAC-SHA256 signing, Pushover + Web Push / Webhook delivery, and sealed-envelope SQLite store for `rcarmo.notify`.

import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type SessionId, uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	DEFAULT_NOTIFY_QUIET_HOURS,
	DEFAULT_NOTIFY_SUMMARIZER,
	DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
	DEFAULT_NOTIFY_TRIGGERS,
	EMPTY_NOTIFY_SUMMARIZER_USAGE,
	NOTIFY_RETENTION_MS,
	type NotifyDeliveryRecord,
	type NotifyPriority,
	type NotifyPublicStatus,
	type NotifyQuietHours,
	type NotifySummarizerConfig,
	type NotifySummarizerUsage,
	type NotifyTriggerKind,
	type NotifyTriggersConfig,
} from "./contract.ts";
import {
	isQuietNow,
	parseNotifyClockMinutes,
	shouldSuppressAlert,
	stripNotifyMarkdown,
	validateHttpsDestinationUrl,
} from "./policy.ts";
import type { CumulativeSummarizerCounter, SummarizerCallOutcome, SummarizerTokenSpend } from "./summarizer.ts";
import { postPublicWebhook } from "./webhook-transport.ts";

export { isQuietNow, shouldSuppressAlert, stripNotifyMarkdown, validateHttpsDestinationUrl };
export const PUSHOVER_API_URL = "https://api.pushover.net/1/messages.json";
const MAX_DELIVERY_HISTORY = 500;
const STATUS_DELIVERY_LIMIT = 200;
const DELIVERY_TIMEOUT_MS = 10_000;

export interface PushoverPlainSecret {
	readonly appToken: string;
	readonly userKey: string;
	readonly device?: string | undefined;
}

export interface WebhookPlainSecret {
	readonly url: string;
	readonly signingSecret?: string | undefined;
	readonly vapidPublicKey?: string | undefined;
}

export function signWebhookPayload(bodyJson: string, signingSecret: string): string {
	return `sha256=${createHmac("sha256", signingSecret).update(bodyJson, "utf8").digest("hex")}`;
}

export type NotifyFetchFn = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

export type NotifySynthesizeFn = (args: {
	readonly choice: ModelChoice;
	readonly prompt: string;
	readonly trigger: NotifyTriggerKind;
	readonly priority: NotifyPriority;
	readonly title: string;
	readonly message: string;
}) => Promise<SummarizerCallOutcome>;

export interface NotifyStoreHooks {
	readonly synthesize?: NotifySynthesizeFn | undefined;
	readonly onSummarizerCounter?: ((counter: CumulativeSummarizerCounter) => Promise<void> | void) | undefined;
}

export interface SecretVaultSealAdapter {
	seal(plaintextJson: string): Promise<Sealed>;
	unseal(sealed: Sealed): Promise<string>;
}

interface DeliveryRow {
	id: string;
	trigger_kind: string;
	priority: string;
	title: string;
	message: string;
	channels_json: string;
	status: string;
	error: string | null;
	timestamp_ms: number;
	summarized?: number | null;
	summarizer_tokens?: number | null;
}

interface SummarizerUsageAggregateRow {
	calls: number | null;
	input_tokens: number | null;
	output_tokens: number | null;
	cache_read_tokens: number | null;
	cache_write_tokens: number | null;
	reasoning_tokens: number | null;
	total_tokens: number | null;
	cost_usd: number | null;
}

interface SummarizerCounterRow {
	counter_id: string;
	provider_ref: string;
	provider_kind: string | null;
	provider_name: string | null;
	model: string;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	reasoning_tokens: number;
	total_tokens: number;
	cost_usd: number;
	updated_at_ms: number;
}

export class NotifyStore {
	readonly #db: DatabaseSync;
	readonly #vault: SecretVaultSealAdapter;
	readonly #fetchFn: NotifyFetchFn | undefined;
	readonly #hooks: NotifyStoreHooks;

	constructor(dbPath: string, vault: SecretVaultSealAdapter, fetchFn?: NotifyFetchFn, hooks: NotifyStoreHooks = {}) {
		if (dbPath !== ":memory:") {
			mkdirSync(dirname(dbPath), { recursive: true });
		}
		this.#db = new DatabaseSync(dbPath);
		this.#vault = vault;
		this.#fetchFn = fetchFn;
		this.#hooks = hooks;
		this.#db.exec("PRAGMA journal_mode = WAL;");
		this.#db.exec("PRAGMA busy_timeout = 5000;");
		this.#migrate();
		this.pruneExpired();
	}

	#migrate(): void {
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS notify_config (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS notify_sealed_secrets (
				channel TEXT PRIMARY KEY,
				hint TEXT NOT NULL,
				sealed_json TEXT NOT NULL,
				updated_at_ms INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS notify_deliveries (
				id TEXT PRIMARY KEY,
				trigger_kind TEXT NOT NULL,
				priority TEXT NOT NULL,
				title TEXT NOT NULL,
				message TEXT NOT NULL,
				channels_json TEXT NOT NULL,
				status TEXT NOT NULL,
				error TEXT,
				timestamp_ms INTEGER NOT NULL,
				summarized INTEGER NOT NULL DEFAULT 0,
				summarizer_tokens INTEGER,
				session_id TEXT
			);
			CREATE INDEX IF NOT EXISTS idx_notify_deliveries_ts ON notify_deliveries (timestamp_ms DESC);
			CREATE TABLE IF NOT EXISTS notify_summarizer_usage (
				counter_id TEXT PRIMARY KEY,
				provider_ref TEXT NOT NULL,
				provider_kind TEXT,
				provider_name TEXT,
				model TEXT NOT NULL,
				calls INTEGER NOT NULL DEFAULT 0,
				input_tokens INTEGER NOT NULL DEFAULT 0,
				output_tokens INTEGER NOT NULL DEFAULT 0,
				cache_read_tokens INTEGER NOT NULL DEFAULT 0,
				cache_write_tokens INTEGER NOT NULL DEFAULT 0,
				reasoning_tokens INTEGER NOT NULL DEFAULT 0,
				total_tokens INTEGER NOT NULL DEFAULT 0,
				cost_usd REAL NOT NULL DEFAULT 0,
				updated_at_ms INTEGER NOT NULL
			);
		`);

		// Add missing columns without assigning legacy deliveries to a session.
		const cols = new Set(
			(this.#db.prepare("PRAGMA table_info(notify_deliveries)").all() as Array<{ name: string }>).map((c) => c.name),
		);
		if (!cols.has("summarized")) {
			this.#db.exec("ALTER TABLE notify_deliveries ADD COLUMN summarized INTEGER NOT NULL DEFAULT 0;");
		}
		if (!cols.has("summarizer_tokens")) {
			this.#db.exec("ALTER TABLE notify_deliveries ADD COLUMN summarizer_tokens INTEGER;");
		}
		if (!cols.has("session_id")) {
			this.#db.exec("ALTER TABLE notify_deliveries ADD COLUMN session_id TEXT;");
		}
		this.#db.exec(`CREATE INDEX IF NOT EXISTS idx_notify_deliveries_session_ts
			ON notify_deliveries (session_id, timestamp_ms DESC);`);
	}

	close(): void {
		this.#db.close();
	}

	hasConfig(key: string): boolean {
		const row = this.#db.prepare("SELECT 1 AS present FROM notify_config WHERE key = ?").get(key) as
			| { present: number }
			| undefined;
		return row !== undefined;
	}

	#getConfig<T>(key: string, fallback: T): T {
		const row = this.#db.prepare("SELECT value FROM notify_config WHERE key = ?").get(key) as
			| { value: string }
			| undefined;
		if (!row) return fallback;
		try {
			return JSON.parse(row.value) as T;
		} catch {
			return fallback;
		}
	}

	#setConfig(key: string, value: unknown): void {
		this.#db
			.prepare(
				"INSERT INTO notify_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			)
			.run(key, JSON.stringify(value));
	}

	/** Raw inspection helper for security tests: verifies `notify_sealed_secrets` never contains plaintext tokens! */
	rawSealedJsonFor(channel: "pushover" | "webhook"): string | null {
		const row = this.#db.prepare("SELECT sealed_json FROM notify_sealed_secrets WHERE channel = ?").get(channel) as
			| { sealed_json: string }
			| undefined;
		return row?.sealed_json ?? null;
	}

	async setPushoverSecret(secret: PushoverPlainSecret | null): Promise<void> {
		if (secret === null) {
			this.#db.prepare("DELETE FROM notify_sealed_secrets WHERE channel = 'pushover'").run();
			return;
		}
		const appToken = secret.appToken.trim();
		const userKey = secret.userKey.trim();
		const device = secret.device?.trim();
		if (!appToken || !userKey) throw new Error("Pushover requires both appToken and userKey.");
		const sealed = await this.#vault.seal(
			JSON.stringify({
				appToken,
				userKey,
				...(device ? { device } : {}),
			}),
		);
		const hint = device ? `user ••••${userKey.slice(-4)} (${device})` : `user ••••${userKey.slice(-4)}`;
		this.#db
			.prepare(
				`INSERT INTO notify_sealed_secrets (channel, hint, sealed_json, updated_at_ms)
				 VALUES ('pushover', ?, ?, ?)
				 ON CONFLICT(channel) DO UPDATE SET hint = excluded.hint, sealed_json = excluded.sealed_json, updated_at_ms = excluded.updated_at_ms`,
			)
			.run(hint, JSON.stringify(sealed), Date.now());
	}

	async setWebhookSecret(secret: WebhookPlainSecret | null): Promise<void> {
		if (secret === null) {
			this.#db.prepare("DELETE FROM notify_sealed_secrets WHERE channel = 'webhook'").run();
			return;
		}
		const validated = validateHttpsDestinationUrl(secret.url);
		const sealed = await this.#vault.seal(
			JSON.stringify({
				url: validated.toString(),
				...(secret.signingSecret?.trim() ? { signingSecret: secret.signingSecret.trim() } : {}),
				...(secret.vapidPublicKey?.trim() ? { vapidPublicKey: secret.vapidPublicKey.trim() } : {}),
			}),
		);
		const hint = `https://${validated.host}`;
		this.#db
			.prepare(
				`INSERT INTO notify_sealed_secrets (channel, hint, sealed_json, updated_at_ms)
				 VALUES ('webhook', ?, ?, ?)
				 ON CONFLICT(channel) DO UPDATE SET hint = excluded.hint, sealed_json = excluded.sealed_json, updated_at_ms = excluded.updated_at_ms`,
			)
			.run(hint, JSON.stringify(sealed), Date.now());
	}

	setStripMarkdown(enabled: boolean): void {
		this.#setConfig("strip_markdown", Boolean(enabled));
	}

	stripMarkdown(): boolean {
		return Boolean(this.#getConfig<boolean>("strip_markdown", false));
	}

	setTriggers(triggers: NotifyTriggersConfig): void {
		this.#setConfig("triggers", triggers);
	}

	setQuietHours(quiet: NotifyQuietHours): void {
		parseNotifyClockMinutes(quiet.start);
		parseNotifyClockMinutes(quiet.end);
		new Intl.DateTimeFormat("en-US", { timeZone: quiet.timezone || "UTC" });
		this.#setConfig("quiet_hours", quiet);
	}

	setSummarizer(config: NotifySummarizerConfig): void {
		const prompt = config.prompt.trim() || DEFAULT_NOTIFY_SUMMARIZER_PROMPT;
		this.#setConfig("summarizer", {
			enabled: Boolean(config.enabled),
			model: config.model,
			prompt,
		});
	}

	summarizer(): NotifySummarizerConfig {
		const raw = this.#getConfig<NotifySummarizerConfig>("summarizer", DEFAULT_NOTIFY_SUMMARIZER);
		return {
			enabled: Boolean(raw.enabled),
			model: raw.model ?? null,
			prompt: typeof raw.prompt === "string" && raw.prompt.trim() ? raw.prompt : DEFAULT_NOTIFY_SUMMARIZER_PROMPT,
		};
	}

	recordSummarizerSpend(spend: SummarizerTokenSpend, nowMs = Date.now()): CumulativeSummarizerCounter {
		const counterId = `notify:summarizer:${spend.providerRef}:${spend.model}`;
		this.#db
			.prepare(
				`INSERT INTO notify_summarizer_usage (
					counter_id, provider_ref, provider_kind, provider_name, model,
					calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
					reasoning_tokens, total_tokens, cost_usd, updated_at_ms
				) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(counter_id) DO UPDATE SET
					provider_kind = COALESCE(excluded.provider_kind, notify_summarizer_usage.provider_kind),
					provider_name = COALESCE(excluded.provider_name, notify_summarizer_usage.provider_name),
					calls = notify_summarizer_usage.calls + 1,
					input_tokens = notify_summarizer_usage.input_tokens + excluded.input_tokens,
					output_tokens = notify_summarizer_usage.output_tokens + excluded.output_tokens,
					cache_read_tokens = notify_summarizer_usage.cache_read_tokens + excluded.cache_read_tokens,
					cache_write_tokens = notify_summarizer_usage.cache_write_tokens + excluded.cache_write_tokens,
					reasoning_tokens = notify_summarizer_usage.reasoning_tokens + excluded.reasoning_tokens,
					total_tokens = notify_summarizer_usage.total_tokens + excluded.total_tokens,
					cost_usd = notify_summarizer_usage.cost_usd + excluded.cost_usd,
					updated_at_ms = excluded.updated_at_ms`,
			)
			.run(
				counterId,
				spend.providerRef,
				spend.providerKind ?? null,
				spend.providerName ?? null,
				spend.model,
				spend.input,
				spend.output,
				spend.cacheRead,
				spend.cacheWrite,
				spend.reasoning,
				spend.total,
				spend.costUSD,
				nowMs,
			);

		const row = this.#db
			.prepare("SELECT * FROM notify_summarizer_usage WHERE counter_id = ?")
			.get(counterId) as unknown as SummarizerCounterRow;

		return {
			counterId: row.counter_id,
			providerRef: row.provider_ref,
			providerKind: row.provider_kind ?? undefined,
			providerName: row.provider_name ?? undefined,
			model: row.model,
			updatedAtMs: row.updated_at_ms,
			input: row.input_tokens,
			output: row.output_tokens,
			cacheRead: row.cache_read_tokens,
			cacheWrite: row.cache_write_tokens,
			reasoning: row.reasoning_tokens,
			total: row.total_tokens,
			costUSD: row.cost_usd,
		};
	}

	summarizerUsage(): NotifySummarizerUsage {
		const row = this.#db
			.prepare(
				`SELECT
					SUM(calls) AS calls,
					SUM(input_tokens) AS input_tokens,
					SUM(output_tokens) AS output_tokens,
					SUM(cache_read_tokens) AS cache_read_tokens,
					SUM(cache_write_tokens) AS cache_write_tokens,
					SUM(reasoning_tokens) AS reasoning_tokens,
					SUM(total_tokens) AS total_tokens,
					SUM(cost_usd) AS cost_usd
				 FROM notify_summarizer_usage`,
			)
			.get() as SummarizerUsageAggregateRow | undefined;

		if (!row || row.calls === null) return EMPTY_NOTIFY_SUMMARIZER_USAGE;
		return {
			calls: Math.max(0, Math.trunc(row.calls ?? 0)),
			inputTokens: Math.max(0, Math.trunc(row.input_tokens ?? 0)),
			outputTokens: Math.max(0, Math.trunc(row.output_tokens ?? 0)),
			cacheReadTokens: Math.max(0, Math.trunc(row.cache_read_tokens ?? 0)),
			cacheWriteTokens: Math.max(0, Math.trunc(row.cache_write_tokens ?? 0)),
			reasoningTokens: Math.max(0, Math.trunc(row.reasoning_tokens ?? 0)),
			totalTokens: Math.max(0, Math.trunc(row.total_tokens ?? 0)),
			costUSD: Math.max(0, Number(row.cost_usd ?? 0)),
		};
	}

	triggers(): NotifyTriggersConfig {
		return this.#getConfig<NotifyTriggersConfig>("triggers", DEFAULT_NOTIFY_TRIGGERS);
	}

	quietHours(): NotifyQuietHours {
		return this.#getConfig<NotifyQuietHours>("quiet_hours", DEFAULT_NOTIFY_QUIET_HOURS);
	}

	/** Prunes delivery rows older than the 30-day retention window relative to `nowMs`. */
	pruneExpired(nowMs = Date.now()): number {
		const cutoffMs = nowMs - NOTIFY_RETENTION_MS;
		const res = this.#db.prepare("DELETE FROM notify_deliveries WHERE timestamp_ms < ?").run(cutoffMs);
		return Number(res.changes);
	}

	/** Clears all locally stored notification delivery records. */
	clearDeliveries(): number {
		const res = this.#db.prepare("DELETE FROM notify_deliveries").run();
		return Number(res.changes);
	}

	status(nowMs = Date.now(), piWorkspace?: WorkspaceId): NotifyPublicStatus {
		return this.#status(nowMs, "owner", piWorkspace);
	}

	workerStatus(session: SessionId | undefined, nowMs = Date.now()): NotifyPublicStatus {
		return this.#status(nowMs, { session });
	}

	#status(
		nowMs: number,
		scope: "owner" | { session: SessionId | undefined },
		piWorkspace?: WorkspaceId,
	): NotifyPublicStatus {
		this.pruneExpired(nowMs);
		const pushRow = this.#db.prepare("SELECT hint FROM notify_sealed_secrets WHERE channel = 'pushover'").get() as
			| { hint: string }
			| undefined;
		const webRow = this.#db.prepare("SELECT hint FROM notify_sealed_secrets WHERE channel = 'webhook'").get() as
			| { hint: string }
			| undefined;
		const rows = (scope === "owner"
			? this.#db
					.prepare("SELECT * FROM notify_deliveries ORDER BY timestamp_ms DESC LIMIT ?")
					.all(STATUS_DELIVERY_LIMIT)
			: this.#db
					.prepare("SELECT * FROM notify_deliveries WHERE session_id = ? ORDER BY timestamp_ms DESC LIMIT ?")
					.all(scope.session ?? null, STATUS_DELIVERY_LIMIT)) as unknown as DeliveryRow[];

		return {
			...(piWorkspace !== undefined ? { piWorkspace } : {}),
			pushoverConfigured: pushRow !== undefined,
			pushoverHint: pushRow?.hint ?? null,
			webhookConfigured: webRow !== undefined,
			webhookHostHint: webRow?.hint ?? null,
			stripMarkdown: this.stripMarkdown(),
			triggers: this.triggers(),
			quietHours: this.quietHours(),
			summarizer: this.summarizer(),
			summarizerUsage: this.summarizerUsage(),
			recentDeliveries: rows.map((r) => ({
				id: r.id,
				trigger: r.trigger_kind as NotifyTriggerKind,
				priority: r.priority as NotifyPriority,
				title: r.title,
				message: r.message,
				channels: JSON.parse(r.channels_json) as string[],
				status: r.status as NotifyDeliveryStatusFromRow,
				error: r.error,
				timestampMs: r.timestamp_ms,
				...(r.summarized ? { summarized: true } : {}),
				...(typeof r.summarizer_tokens === "number" && r.summarizer_tokens > 0
					? { summarizerTokens: r.summarizer_tokens }
					: {}),
			})),
		};
	}

	async #unsealChannel<T>(channel: "pushover" | "webhook"): Promise<T | null> {
		const row = this.#db.prepare("SELECT sealed_json FROM notify_sealed_secrets WHERE channel = ?").get(channel) as
			| { sealed_json: string }
			| undefined;
		if (!row) return null;
		const sealed = JSON.parse(row.sealed_json) as Sealed;
		const plain = await this.#vault.unseal(sealed);
		return JSON.parse(plain) as T;
	}

	async dispatch(opts: {
		readonly trigger: NotifyTriggerKind;
		readonly session?: SessionId;
		readonly title: string;
		readonly message: string;
		readonly priority?: NotifyPriority;
		readonly force?: boolean;
		readonly nowMs?: number;
	}): Promise<NotifyDeliveryRecord> {
		const nowMs = opts.nowMs ?? Date.now();
		const record = (entry: Omit<NotifyDeliveryRecord, "id">) => this.#record(entry, opts.session);
		const priority = opts.priority ?? (opts.trigger === "failed" ? "high" : "normal");
		const triggers = this.triggers();
		const strip = this.stripMarkdown();

		const rawTitle = opts.title.trim();
		const rawMessage = opts.message.trim();
		const formatTitle = (t: string) => (strip ? stripNotifyMarkdown(t) || t : t);
		const formatMessage = (m: string) => (strip ? stripNotifyMarkdown(m) || m : m);

		// 1. Check per-trigger enablement for automatic session transitions (before any LLM spend).
		if (!opts.force) {
			if (opts.trigger === "failed" && !triggers.onFailed) {
				return record({
					trigger: opts.trigger,
					priority,
					title: formatTitle(rawTitle),
					message: formatMessage(rawMessage),
					channels: [],
					status: "skipped_disabled_trigger",
					error: null,
					timestampMs: nowMs,
				});
			}
			if (opts.trigger === "needs_you" && !triggers.onNeedsYou) {
				return record({
					trigger: opts.trigger,
					priority,
					title: formatTitle(rawTitle),
					message: formatMessage(rawMessage),
					channels: [],
					status: "skipped_disabled_trigger",
					error: null,
					timestampMs: nowMs,
				});
			}
			if (opts.trigger === "completed" && !triggers.onCompleted) {
				return record({
					trigger: opts.trigger,
					priority,
					title: formatTitle(rawTitle),
					message: formatMessage(rawMessage),
					channels: [],
					status: "skipped_disabled_trigger",
					error: null,
					timestampMs: nowMs,
				});
			}
		}

		// 2. Quiet-hour suppression check (before any LLM spend).
		const quiet = this.quietHours();
		if (shouldSuppressAlert(nowMs, quiet, priority, opts.force === true)) {
			return record({
				trigger: opts.trigger,
				priority,
				title: formatTitle(rawTitle),
				message: formatMessage(rawMessage),
				channels: [],
				status: "suppressed_quiet_hours",
				error: null,
				timestampMs: nowMs,
			});
		}

		// 3. Unseal configured channels (skip LLM synthesis if no outbound channel is configured).
		const [pushover, webhook] = await Promise.all([
			this.#unsealChannel<PushoverPlainSecret>("pushover"),
			this.#unsealChannel<WebhookPlainSecret>("webhook"),
		]);

		if (!pushover && !webhook) {
			return record({
				trigger: opts.trigger,
				priority,
				title: formatTitle(rawTitle),
				message: formatMessage(rawMessage),
				channels: [],
				status: "skipped_unconfigured",
				error: "No notification channels configured.",
				timestampMs: nowMs,
			});
		}

		// 4. Optional model-backed synthesis for outbound sent notifications (tracks token spend).
		let candidateMessage = rawMessage;
		let summarized = false;
		let summarizerTokens: number | undefined;
		const summarizer = this.summarizer();
		if (summarizer.enabled && summarizer.model !== null && this.#hooks.synthesize) {
			const outcome = await this.#hooks.synthesize({
				choice: summarizer.model,
				prompt: summarizer.prompt,
				trigger: opts.trigger,
				priority,
				title: rawTitle,
				message: rawMessage,
			});
			if (outcome.spend) {
				summarizerTokens = outcome.spend.total;
				const cumulative = this.recordSummarizerSpend(outcome.spend, nowMs);
				if (this.#hooks.onSummarizerCounter) {
					await Promise.resolve(this.#hooks.onSummarizerCounter(cumulative)).catch(() => {});
				}
			}
			if (outcome.synthesizedMessage) {
				candidateMessage = outcome.synthesizedMessage;
				summarized = true;
			}
		}

		const title = formatTitle(rawTitle);
		const message = formatMessage(candidateMessage);

		const sentChannels: string[] = [];
		const errors: string[] = [];

		if (pushover) {
			try {
				const form = new URLSearchParams({
					token: pushover.appToken,
					user: pushover.userKey,
					title,
					message,
					priority: priority === "high" ? "1" : priority === "low" ? "-1" : "0",
				});
				if (pushover.device) form.set("device", pushover.device);
				const init: RequestInit = {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: form.toString(),
					redirect: "error",
					signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
				};
				const res = this.#fetchFn
					? await this.#fetchFn(PUSHOVER_API_URL, init)
					: await fetch(PUSHOVER_API_URL, init);
				if (res instanceof Response) void res.body?.cancel().catch(() => {});
				if (!res.ok || res.status < 200 || res.status >= 300) {
					errors.push(`Pushover HTTP ${res.status}`);
				} else {
					sentChannels.push("pushover");
				}
			} catch (err) {
				errors.push(`Pushover: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		if (webhook) {
			try {
				const validated = validateHttpsDestinationUrl(webhook.url);
				const payloadJson = JSON.stringify({
					trigger: opts.trigger,
					priority,
					title,
					message,
					timestamp: new Date(nowMs).toISOString(),
				});
				const headers: Record<string, string> = {
					"content-type": "application/json",
				};
				if (webhook.signingSecret) {
					headers["x-notify-signature"] = signWebhookPayload(payloadJson, webhook.signingSecret);
				}
				const signal = AbortSignal.timeout(DELIVERY_TIMEOUT_MS);
				const res = this.#fetchFn
					? await this.#fetchFn(validated.toString(), {
							method: "POST",
							headers,
							body: payloadJson,
							redirect: "error",
							signal,
						})
					: await postPublicWebhook(validated.toString(), headers, payloadJson, signal);
				if (!res.ok || res.status < 200 || res.status >= 300) {
					errors.push(`Webhook HTTP ${res.status}`);
				} else {
					sentChannels.push("webhook");
				}
			} catch (err) {
				errors.push(`Webhook: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		return record({
			trigger: opts.trigger,
			priority,
			title,
			message,
			channels: sentChannels,
			status: sentChannels.length > 0 ? "sent" : "failed",
			error: errors.length > 0 ? errors.join("; ") : null,
			timestampMs: nowMs,
			...(summarized ? { summarized: true } : {}),
			...(summarizerTokens !== undefined ? { summarizerTokens } : {}),
		});
	}

	#record(entry: Omit<NotifyDeliveryRecord, "id">, session: SessionId | undefined): NotifyDeliveryRecord {
		const id = uuidv7();
		this.#db
			.prepare(
				`INSERT INTO notify_deliveries (
					id, trigger_kind, priority, title, message, channels_json, status, error, timestamp_ms,
					summarized, summarizer_tokens, session_id
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				entry.trigger,
				entry.priority,
				entry.title,
				entry.message,
				JSON.stringify(entry.channels),
				entry.status,
				entry.error,
				entry.timestampMs,
				entry.summarized ? 1 : 0,
				entry.summarizerTokens ?? null,
				session ?? null,
			);
		this.pruneExpired(entry.timestampMs);
		this.#db
			.prepare(
				`DELETE FROM notify_deliveries WHERE id NOT IN (
					SELECT id FROM notify_deliveries ORDER BY timestamp_ms DESC LIMIT ?
				)`,
			)
			.run(MAX_DELIVERY_HISTORY);
		return { id, ...entry };
	}
}

type NotifyDeliveryStatusFromRow = NotifyDeliveryRecord["status"];
