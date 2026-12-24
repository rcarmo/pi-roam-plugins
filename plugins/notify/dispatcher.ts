// Outbound HTTPS policy validation, quiet-hour suppression, Markdown stripping, HMAC-SHA256 signing,
// Pushover + Web Push / Webhook delivery, and sealed-envelope SQLite store for `rcarmo.notify`.

import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	DEFAULT_NOTIFY_QUIET_HOURS,
	DEFAULT_NOTIFY_TRIGGERS,
	NOTIFY_RETENTION_MS,
	type NotifyDeliveryRecord,
	type NotifyPriority,
	type NotifyPublicStatus,
	type NotifyQuietHours,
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

export { isQuietNow, shouldSuppressAlert, stripNotifyMarkdown, validateHttpsDestinationUrl };
export const PUSHOVER_API_URL = "https://api.pushover.net/1/messages.json";
const MAX_DELIVERY_HISTORY = 500;
const STATUS_DELIVERY_LIMIT = 200;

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

export type NotifyFetchFn = (
	url: string,
	init: RequestInit,
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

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
}

export class NotifyStore {
	readonly #db: DatabaseSync;
	readonly #vault: SecretVaultSealAdapter;
	readonly #fetchFn: NotifyFetchFn;

	constructor(
		dbPath: string,
		vault: SecretVaultSealAdapter,
		fetchFn: NotifyFetchFn = (url, init) => fetch(url, init),
	) {
		if (dbPath !== ":memory:") {
			mkdirSync(dirname(dbPath), { recursive: true });
		}
		this.#db = new DatabaseSync(dbPath);
		this.#vault = vault;
		this.#fetchFn = fetchFn;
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
				timestamp_ms INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_notify_deliveries_ts ON notify_deliveries (timestamp_ms DESC);
		`);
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

	status(nowMs = Date.now()): NotifyPublicStatus {
		this.pruneExpired(nowMs);
		const pushRow = this.#db.prepare("SELECT hint FROM notify_sealed_secrets WHERE channel = 'pushover'").get() as
			| { hint: string }
			| undefined;
		const webRow = this.#db.prepare("SELECT hint FROM notify_sealed_secrets WHERE channel = 'webhook'").get() as
			| { hint: string }
			| undefined;
		const rows = this.#db
			.prepare("SELECT * FROM notify_deliveries ORDER BY timestamp_ms DESC LIMIT ?")
			.all(STATUS_DELIVERY_LIMIT) as unknown as DeliveryRow[];

		return {
			pushoverConfigured: pushRow !== undefined,
			pushoverHint: pushRow?.hint ?? null,
			webhookConfigured: webRow !== undefined,
			webhookHostHint: webRow?.hint ?? null,
			stripMarkdown: this.stripMarkdown(),
			triggers: this.triggers(),
			quietHours: this.quietHours(),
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
		readonly title: string;
		readonly message: string;
		readonly priority?: NotifyPriority;
		readonly force?: boolean;
		readonly nowMs?: number;
	}): Promise<NotifyDeliveryRecord> {
		const nowMs = opts.nowMs ?? Date.now();
		const priority = opts.priority ?? (opts.trigger === "failed" ? "high" : "normal");
		const triggers = this.triggers();
		const strip = this.stripMarkdown();

		const rawTitle = opts.title.trim();
		const rawMessage = opts.message.trim();
		const title = strip ? stripNotifyMarkdown(rawTitle) || rawTitle : rawTitle;
		const message = strip ? stripNotifyMarkdown(rawMessage) || rawMessage : rawMessage;

		// Check per-trigger enablement for automatic session transitions.
		if (!opts.force) {
			if (opts.trigger === "failed" && !triggers.onFailed) {
				return this.#record({
					trigger: opts.trigger,
					priority,
					title,
					message,
					channels: [],
					status: "skipped_disabled_trigger",
					error: null,
					timestampMs: nowMs,
				});
			}
			if (opts.trigger === "needs_you" && !triggers.onNeedsYou) {
				return this.#record({
					trigger: opts.trigger,
					priority,
					title,
					message,
					channels: [],
					status: "skipped_disabled_trigger",
					error: null,
					timestampMs: nowMs,
				});
			}
			if (opts.trigger === "completed" && !triggers.onCompleted) {
				return this.#record({
					trigger: opts.trigger,
					priority,
					title,
					message,
					channels: [],
					status: "skipped_disabled_trigger",
					error: null,
					timestampMs: nowMs,
				});
			}
		}

		// Quiet-hour suppression check.
		const quiet = this.quietHours();
		if (shouldSuppressAlert(nowMs, quiet, priority, opts.force === true)) {
			return this.#record({
				trigger: opts.trigger,
				priority,
				title,
				message,
				channels: [],
				status: "suppressed_quiet_hours",
				error: null,
				timestampMs: nowMs,
			});
		}

		const [pushover, webhook] = await Promise.all([
			this.#unsealChannel<PushoverPlainSecret>("pushover"),
			this.#unsealChannel<WebhookPlainSecret>("webhook"),
		]);

		if (!pushover && !webhook) {
			return this.#record({
				trigger: opts.trigger,
				priority,
				title,
				message,
				channels: [],
				status: "skipped_unconfigured",
				error: "No notification channels configured.",
				timestampMs: nowMs,
			});
		}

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
				const res = await this.#fetchFn(PUSHOVER_API_URL, {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: form.toString(),
				});
				if (!res.ok) {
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
				const res = await this.#fetchFn(validated.toString(), {
					method: "POST",
					headers,
					body: payloadJson,
				});
				if (!res.ok) {
					errors.push(`Webhook HTTP ${res.status}`);
				} else {
					sentChannels.push("webhook");
				}
			} catch (err) {
				errors.push(`Webhook: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		return this.#record({
			trigger: opts.trigger,
			priority,
			title,
			message,
			channels: sentChannels,
			status: sentChannels.length > 0 ? "sent" : "failed",
			error: errors.length > 0 ? errors.join("; ") : null,
			timestampMs: nowMs,
		});
	}

	#record(entry: Omit<NotifyDeliveryRecord, "id">): NotifyDeliveryRecord {
		const id = uuidv7();
		this.#db
			.prepare(
				`INSERT INTO notify_deliveries (
					id, trigger_kind, priority, title, message, channels_json, status, error, timestamp_ms
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
