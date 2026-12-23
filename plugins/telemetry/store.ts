// SQLite persistence for `rcarmo.telemetry` (adapted from Kintsugi's `TokenTelemetryStore` under MIT license).
// Retains only token counts, estimated USD costs, provider slugs, and opaque deduplication keys; never conversation text.

import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ACCOUNTING_FIELDS,
	assertValidTokenUsage,
	cacheUsageComplete,
	counterDelta,
	metricPoints,
	type TelemetryConfig,
	type TelemetryUsage,
	type TokenUsage,
} from "./contract.ts";

export const MAX_TELEMETRY_SPOOL_BYTES = 10 * 1024 * 1024;
export const MAX_TELEMETRY_SPOOL_AGE_MS = 7 * 24 * 60 * 60_000;
export const MAX_PENDING_SERIES = 256;
export const MAX_BATCHES_PER_SEND = 128;
export const MAX_SEND_BYTES = 4 * 1024 * 1024;

export interface QueuedCarbonBatch {
	readonly id: number;
	readonly created: number;
	readonly payload: string;
}

export class TokenTelemetryStore {
	readonly db: DatabaseSync;
	#txDepth = 0;

	constructor(path: string) {
		if (path !== ":memory:") {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		}
		this.db = new DatabaseSync(path);
		if (path !== ":memory:") {
			chmodSync(path, 0o600);
		}
		this.db.exec(`
			PRAGMA journal_mode = DELETE;
			PRAGMA busy_timeout = 2000;
			CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, usage TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS counters (source TEXT NOT NULL, id TEXT NOT NULL, usage TEXT NOT NULL, PRIMARY KEY(source, id));
			CREATE TABLE IF NOT EXISTS providers (thing TEXT PRIMARY KEY, slug TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS pending (provider TEXT NOT NULL, model TEXT NOT NULL, usage TEXT NOT NULL, PRIMARY KEY(provider, model));
			CREATE TABLE IF NOT EXISTS batches (id INTEGER PRIMARY KEY, created INTEGER NOT NULL, payload TEXT NOT NULL);
		`);
	}

	transaction<T>(run: () => T): T {
		if (this.#txDepth > 0) {
			const sp = `sp_${this.#txDepth}`;
			this.#txDepth += 1;
			this.db.exec(`SAVEPOINT ${sp}`);
			try {
				const out = run();
				this.db.exec(`RELEASE SAVEPOINT ${sp}`);
				return out;
			} catch (error) {
				this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
				this.db.exec(`RELEASE SAVEPOINT ${sp}`);
				throw error;
			} finally {
				this.#txDepth -= 1;
			}
		}
		this.#txDepth += 1;
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const out = run();
			this.db.exec("COMMIT");
			return out;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		} finally {
			this.#txDepth -= 1;
		}
	}

	state(key: string): string | undefined {
		const row = this.db.prepare("SELECT value FROM state WHERE key = ?").get(key) as { value?: string } | undefined;
		return typeof row?.value === "string" ? row.value : undefined;
	}

	setState(key: string, value: string): void {
		this.db
			.prepare("INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
			.run(key, value);
	}

	increment(key: string, amount = 1): void {
		this.setState(key, String(Number(this.state(key) ?? 0) + amount));
	}

	providerSlug(thing: string): string | undefined {
		const row = this.db.prepare("SELECT slug FROM providers WHERE thing = ?").get(thing) as
			| { slug?: string }
			| undefined;
		return typeof row?.slug === "string" ? row.slug : undefined;
	}

	saveProviderSlug(thing: string, slug: string): void {
		this.db
			.prepare("INSERT INTO providers VALUES (?, ?) ON CONFLICT(thing) DO UPDATE SET slug = excluded.slug")
			.run(thing, slug);
	}

	#parseUsage(text: string): TokenUsage {
		const parsed: unknown = JSON.parse(text);
		assertValidTokenUsage(parsed);
		return parsed;
	}

	#addPending(provider: string, model: string, usage: TokenUsage): void {
		assertValidTokenUsage(usage);
		if (!ACCOUNTING_FIELDS.some((field) => (usage[field] ?? 0) > 0)) return;
		const row = this.db.prepare("SELECT usage FROM pending WHERE provider = ? AND model = ?").get(provider, model) as
			| { usage?: string }
			| undefined;
		if (!row && this.pending() >= MAX_PENDING_SERIES) {
			throw new Error(
				`Token telemetry has ${MAX_PENDING_SERIES} pending provider/model series; waiting for the next bounded export batch.`,
			);
		}
		const previous = typeof row?.usage === "string" ? this.#parseUsage(row.usage) : undefined;
		const combined: {
			cache_complete?: boolean;
			input: number;
			output: number;
			cache_read?: number;
			cache_write?: number;
			reasoning?: number;
			cache_write_1h?: number;
			total: number;
			cost?: number;
		} = previous ? { ...previous } : { input: 0, output: 0, total: 0 };
		combined.cache_complete = (!previous || combined.cache_complete === true) && cacheUsageComplete(usage);
		for (const key of ACCOUNTING_FIELDS) {
			const val = usage[key];
			if (val !== undefined) {
				combined[key] = (combined[key] ?? 0) + val;
			}
		}
		assertValidTokenUsage(combined);
		this.db
			.prepare(
				"INSERT INTO pending VALUES (?, ?, ?) ON CONFLICT(provider, model) DO UPDATE SET usage = excluded.usage",
			)
			.run(provider, model, JSON.stringify(combined));
	}

	event(record: TelemetryUsage): void {
		const row = this.db.prepare("SELECT usage FROM events WHERE id = ?").get(record.id) as
			| { usage?: string }
			| undefined;
		const previous = typeof row?.usage === "string" ? this.#parseUsage(row.usage) : undefined;
		const delta = previous ? counterDelta(record.usage, previous) : record.usage;
		this.#addPending(record.provider, record.model, delta);

		// Keep maxima: a partial replay must never lower the deduplication baseline.
		const stored: Record<string, unknown> = previous ? { ...previous } : { ...record.usage };
		for (const key of ACCOUNTING_FIELDS) {
			const val = record.usage[key];
			if (val !== undefined) {
				const prevVal = typeof stored[key] === "number" ? stored[key] : 0;
				stored[key] = Math.max(prevVal, val);
			}
		}
		if (record.usage.cache_complete !== undefined) {
			stored.cache_complete = record.usage.cache_complete;
		} else {
			delete stored.cache_complete;
		}
		this.db
			.prepare("INSERT INTO events VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET usage = excluded.usage")
			.run(record.id, JSON.stringify(stored));
	}

	counter(source: string, record: TelemetryUsage, baseline = false): void {
		const row = this.db.prepare("SELECT usage FROM counters WHERE source = ? AND id = ?").get(source, record.id) as
			| { usage?: string }
			| undefined;
		const previous = typeof row?.usage === "string" ? this.#parseUsage(row.usage) : undefined;
		if (!baseline) {
			this.#addPending(
				record.provider,
				record.model,
				previous ? counterDelta(record.usage, previous) : record.usage,
			);
		}
		const stored: Record<string, unknown> = previous && !baseline ? { ...previous } : { ...record.usage };
		for (const key of ACCOUNTING_FIELDS) {
			const val = record.usage[key];
			if (val !== undefined) {
				const prevVal = typeof stored[key] === "number" ? stored[key] : 0;
				stored[key] = Math.max(prevVal, val);
			}
		}
		if (record.usage.cache_complete !== undefined) {
			stored.cache_complete = record.usage.cache_complete;
		} else {
			delete stored.cache_complete;
		}
		this.db
			.prepare("INSERT INTO counters VALUES (?, ?, ?) ON CONFLICT(source, id) DO UPDATE SET usage = excluded.usage")
			.run(source, record.id, JSON.stringify(stored));
	}

	hasSource(source: string): boolean {
		return Boolean(this.state(`source:${source}`));
	}

	markSource(source: string): void {
		this.setState(`source:${source}`, "1");
	}

	clearBaselines(): void {
		this.db.exec("DELETE FROM counters; DELETE FROM state WHERE key LIKE 'source:%'");
	}

	pending(): number {
		const row = this.db.prepare("SELECT count(*) AS count FROM pending").get() as { count: number | bigint };
		return Number(row.count);
	}

	batch(config: Pick<TelemetryConfig, "prefix" | "instance">, now: number): number {
		const rows = this.db.prepare("SELECT provider, model, usage FROM pending ORDER BY provider, model").all() as {
			provider: string;
			model: string;
			usage: string;
		}[];
		const points = metricPoints(
			config,
			rows.map((row) => ({
				provider: row.provider,
				model: row.model,
				usage: this.#parseUsage(row.usage),
			})),
			Math.floor(now / 1000),
		);
		if (points.length > 0) {
			const payload = points.map((point) => `${point.path} ${point.value} ${point.timestamp}\n`).join("");
			this.db.prepare("INSERT INTO batches(created, payload) VALUES (?, ?)").run(now, payload);
			this.db.exec("DELETE FROM pending");
		}
		this.setState("lastBatch", String(now));
		this.trim(now);
		return points.length;
	}

	trim(now: number): void {
		const expired = Number(
			this.db.prepare("DELETE FROM batches WHERE created < ?").run(now - MAX_TELEMETRY_SPOOL_AGE_MS).changes,
		);
		if (expired > 0) this.increment("droppedBatches", expired);
		while (this.spoolBytes() > MAX_TELEMETRY_SPOOL_BYTES) {
			this.db.exec("DELETE FROM batches WHERE id = (SELECT min(id) FROM batches)");
			this.increment("droppedBatches");
		}
	}

	spoolBytes(): number {
		const row = this.db
			.prepare("SELECT coalesce(sum(length(CAST(payload AS BLOB))), 0) AS bytes FROM batches")
			.get() as { bytes: number | bigint };
		return Number(row.bytes);
	}

	queued(): number {
		const row = this.db.prepare("SELECT count(*) AS count FROM batches").get() as { count: number | bigint };
		return Number(row.count);
	}

	nextBatch(): QueuedCarbonBatch | undefined {
		const row = this.db.prepare("SELECT id, created, payload FROM batches ORDER BY id LIMIT 1").get() as
			| { id: number | bigint; created: number | bigint; payload: string }
			| undefined;
		return row ? { id: Number(row.id), created: Number(row.created), payload: row.payload } : undefined;
	}

	nextBatches(): QueuedCarbonBatch[] {
		const rows = this.db.prepare("SELECT id, created, payload FROM batches ORDER BY id").all() as {
			id: number | bigint;
			created: number | bigint;
			payload: string;
		}[];
		const batches: QueuedCarbonBatch[] = [];
		let bytes = 0;
		for (const row of rows) {
			const size = Buffer.byteLength(row.payload);
			if (bytes + size > MAX_SEND_BYTES) break;
			batches.push({ id: Number(row.id), created: Number(row.created), payload: row.payload });
			bytes += size;
			if (batches.length === MAX_BATCHES_PER_SEND) break;
		}
		return batches;
	}

	delivered(id: number, now: number): void {
		this.db.prepare("DELETE FROM batches WHERE id = ?").run(id);
		this.setState("lastSuccess", String(now));
		this.setState("lastError", "");
	}

	discard(): void {
		const count = this.queued();
		this.db.exec("DELETE FROM batches; DELETE FROM pending");
		if (count > 0) this.increment("droppedBatches", count);
		this.setState("lastError", "");
	}

	close(): void {
		this.db.close();
	}
}
