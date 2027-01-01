// SQLite log of `rcarmo.webhooks` invocations: one row per request whose token was accepted, kept 30 days.
// Webhook settings, limits and tokens are the things' own (thing values and Pi's vault); this log holds no secret.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Invocation,
	type InvocationStatus,
	WEBHOOK_HISTORY_SHOWN,
	WEBHOOK_RETENTION_MS,
	type WebhookHistory,
	type WebhookMethod,
} from "./contract.ts";

type InvocationRow = {
	id: string;
	webhook: string;
	method: string;
	request_id: string;
	status: string;
	error: string | null;
	payload_preview: string;
	timestamp_ms: number;
};

/** What a new invocation records. */
export type InvocationWrite = {
	readonly webhook: string;
	readonly method: WebhookMethod;
	readonly requestId: string;
	readonly status: InvocationStatus;
	readonly error: string | null;
	readonly payloadPreview: string;
	/** Internal fingerprint of a completed redirect; absent from public history. */
	readonly redirectKey?: string;
};

function invocationOf(row: InvocationRow): Invocation {
	return {
		id: row.id,
		method: row.method === "GET" ? "GET" : "POST",
		requestId: row.request_id,
		status: row.status as InvocationStatus,
		error: row.error,
		payloadPreview: row.payload_preview,
		timestampMs: row.timestamp_ms,
	};
}

export class InvocationLog {
	readonly #db: DatabaseSync;
	readonly #now: () => number;

	constructor(path: string, now: () => number = Date.now) {
		if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
		this.#db = new DatabaseSync(path);
		this.#now = now;
		this.#db.exec("PRAGMA journal_mode = WAL;");
		this.#db.exec("PRAGMA busy_timeout = 5000;");
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS invocations (
				id TEXT PRIMARY KEY,
				webhook TEXT NOT NULL,
				method TEXT NOT NULL,
				request_id TEXT NOT NULL,
				status TEXT NOT NULL,
				error TEXT,
				payload_preview TEXT NOT NULL,
				timestamp_ms INTEGER NOT NULL,
				redirect_key TEXT
			);
			CREATE INDEX IF NOT EXISTS idx_invocations_webhook_ts ON invocations (webhook, timestamp_ms DESC, id DESC);
			CREATE INDEX IF NOT EXISTS idx_invocations_request ON invocations (webhook, request_id);
			CREATE INDEX IF NOT EXISTS idx_invocations_ts ON invocations (timestamp_ms);
		`);
		if (
			!this.#db
				.prepare("PRAGMA table_info(invocations)")
				.all()
				.some((column) => column.name === "redirect_key")
		) {
			this.#db.exec("ALTER TABLE invocations ADD COLUMN redirect_key TEXT");
		}
		this.prune();
	}

	close(): void {
		this.#db.close();
	}

	/** Removes invocations older than 30 days; answers how many went. */
	prune(nowMs: number = this.#now()): number {
		const result = this.#db
			.prepare("DELETE FROM invocations WHERE timestamp_ms < ?")
			.run(nowMs - WEBHOOK_RETENTION_MS);
		return Number(result.changes);
	}

	record(input: InvocationWrite, nowMs: number = this.#now()): Invocation {
		const id = uuidv7();
		this.#db
			.prepare(
				`INSERT INTO invocations (id, webhook, method, request_id, status, error, payload_preview, timestamp_ms, redirect_key)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				input.webhook,
				input.method,
				input.requestId,
				input.status,
				input.error,
				input.payloadPreview,
				nowMs,
				input.redirectKey ?? null,
			);
		this.prune(nowMs);
		return {
			id,
			method: input.method,
			requestId: input.requestId,
			status: input.status,
			error: input.error,
			payloadPreview: input.payloadPreview,
			timestampMs: nowMs,
		};
	}

	/** Original completion within retention, if any. Duplicate and failure rows never change the replay target. */
	completed(webhook: string, requestId: string): { readonly redirectKey: string | null } | undefined {
		return this.#db
			.prepare(`SELECT redirect_key AS redirectKey FROM invocations
			WHERE webhook = ? AND request_id = ? AND timestamp_ms >= ?
			  AND status IN ('delivered', 'ignored', 'redirected')
			ORDER BY timestamp_ms, id LIMIT 1`)
			.get(webhook, requestId, this.#now() - WEBHOOK_RETENTION_MS) as { redirectKey: string | null } | undefined;
	}

	/** The newest invocations of `webhook` and its 30-day count. */
	history(webhook: string, nowMs: number = this.#now()): WebhookHistory {
		this.prune(nowMs);
		const rows = this.#db
			.prepare("SELECT * FROM invocations WHERE webhook = ? ORDER BY timestamp_ms DESC, id DESC LIMIT ?")
			.all(webhook, WEBHOOK_HISTORY_SHOWN) as unknown as InvocationRow[];
		const total = this.#db.prepare("SELECT COUNT(*) AS n FROM invocations WHERE webhook = ?").get(webhook) as {
			n: number;
		};
		return { rows: rows.map(invocationOf), total: Number(total.n) };
	}

	/** Forgets a deleted webhook's invocations. */
	forget(webhook: string): void {
		this.#db.prepare("DELETE FROM invocations WHERE webhook = ?").run(webhook);
	}
}
