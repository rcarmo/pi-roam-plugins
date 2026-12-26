import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { LinkPreview } from "./contract.ts";

const MAX_ENTRIES = 128;
const MAX_BYTES = 12 * 1024 * 1024;
const PREVIEW_TTL = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL = 5 * 60 * 1000;
const MAX_TIMER_DELAY = 2_147_483_647;
// Version 0 saved truncated text and no original image metadata.
const PAYLOAD_VERSION = 1;

// Keep the raw URL and person ID out of the database. The key is scoped to the reader.
export function previewCacheKey(person: string, url: URL): string {
	return createHash("sha256")
		.update(JSON.stringify([person, url.href]))
		.digest("hex");
}

export interface PreviewCache {
	get(key: string): LinkPreview | null | undefined;
	put(key: string, value: LinkPreview | null): void;
}

export class SqlitePreviewCache implements PreviewCache {
	readonly #db: DatabaseSync;
	readonly #now: () => number;
	readonly #maxEntries: number;
	readonly #maxBytes: number;
	#expiryTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(file: string, now = Date.now, maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES) {
		this.#now = now;
		this.#maxEntries = maxEntries;
		this.#maxBytes = maxBytes;
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		this.#db = new DatabaseSync(file);
		try {
			chmodSync(file, 0o600);
			// Use a small SQLite page cache. Keep access updates separate from image bytes.
			this.#db.exec(`
				PRAGMA auto_vacuum = FULL;
				PRAGMA secure_delete = ON;
				PRAGMA foreign_keys = ON;
				PRAGMA cache_size = -256;
				PRAGMA mmap_size = 0;
				CREATE TABLE IF NOT EXISTS preview_entries (
					key TEXT PRIMARY KEY NOT NULL,
					expires INTEGER NOT NULL,
					used INTEGER NOT NULL,
					bytes INTEGER NOT NULL
				);
				CREATE TABLE IF NOT EXISTS preview_payloads (
					key TEXT PRIMARY KEY NOT NULL REFERENCES preview_entries(key) ON DELETE CASCADE,
					body TEXT NOT NULL
				);
				CREATE INDEX IF NOT EXISTS preview_expiry ON preview_entries(expires);
				CREATE INDEX IF NOT EXISTS preview_recency ON preview_entries(used);
			`);
			this.#upgradePayloads();
			this.#expire();
		} catch (error) {
			this.#db.close();
			throw error;
		}
	}

	get(key: string): LinkPreview | null | undefined {
		using read = this.#prepare(
			"SELECT body FROM preview_payloads JOIN preview_entries USING (key) WHERE key = ? AND expires > ?",
		);
		const row = read.get(key, this.#now());
		if (typeof row?.body !== "string") return undefined;
		const value = JSON.parse(row.body) as LinkPreview | null;
		try {
			using touch = this.#prepare(
				"UPDATE preview_entries SET used = (SELECT COALESCE(MAX(used), 0) + 1 FROM preview_entries) WHERE key = ?",
			);
			touch.run(key);
		} catch {
			// A failed recency update does not invalidate a readable result.
		}
		return value;
	}

	put(key: string, value: LinkPreview | null): void {
		const body = JSON.stringify(value);
		const size = Buffer.byteLength(key) + Buffer.byteLength(body);
		if (this.#maxEntries < 1 || size > this.#maxBytes) return;
		const now = this.#now();
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			using drop = this.#prepare("DELETE FROM preview_entries WHERE key = ? OR expires <= ?");
			drop.run(key, now);
			using select = this.#prepare("SELECT key, bytes FROM preview_entries ORDER BY used, key");
			const older = select.all() as { key: string; bytes: number }[];
			let remaining = older.reduce((bytes, row) => bytes + row.bytes, 0);
			using evict = this.#prepare("DELETE FROM preview_entries WHERE key = ?");
			for (const [i, row] of older.entries()) {
				if (older.length - i < this.#maxEntries && remaining + size <= this.#maxBytes) break;
				evict.run(row.key);
				remaining -= row.bytes;
			}
			using entry = this.#prepare(
				"INSERT INTO preview_entries VALUES (?, ?, (SELECT COALESCE(MAX(used), 0) + 1 FROM preview_entries), ?)",
			);
			entry.run(key, now + (value ? PREVIEW_TTL : MISS_TTL), size);
			using payload = this.#prepare("INSERT INTO preview_payloads VALUES (?, ?)");
			payload.run(key, body);
			this.#db.exec("COMMIT");
		} catch (error) {
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			throw error;
		}
		this.#scheduleExpiry();
	}

	close(): void {
		this.#clearTimer();
		this.#db.close();
	}

	#upgradePayloads(): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			using version = this.#prepare("PRAGMA user_version");
			const current = version.get()?.user_version;
			if (current === 0) {
				// Regenerate obsolete previews on demand. The foreign key also removes each JSON payload.
				this.#db.exec(`DELETE FROM preview_entries; PRAGMA user_version = ${PAYLOAD_VERSION};`);
			} else if (current !== PAYLOAD_VERSION) {
				throw new Error(`Unsupported PowerToys preview cache payload version: ${current}`);
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#prepare(sql: string): StatementSync & Disposable {
		// Node 26 can finalise statements; the repo's Node 22 types predate this.
		// Finalise promptly so SQLite releases the bound image text after each insert.
		return this.#db.prepare(sql) as StatementSync & Disposable;
	}

	#clearTimer(): void {
		clearTimeout(this.#expiryTimer);
		this.#expiryTimer = undefined;
	}

	#scheduleExpiry(): void {
		using next = this.#prepare("SELECT MIN(expires) AS expiry FROM preview_entries");
		const expiry = next.get()?.expiry;
		this.#clearTimer();
		if (typeof expiry === "number") this.#schedule(Math.min(MAX_TIMER_DELAY, Math.max(0, expiry - this.#now())));
	}

	#schedule(delay: number): void {
		this.#expiryTimer = setTimeout(() => {
			try {
				this.#expire();
			} catch {
				// A transient filesystem error must not stop scheduled pruning permanently.
				this.#schedule(60_000);
			}
		}, delay).unref();
	}

	#expire(): void {
		using remove = this.#prepare("DELETE FROM preview_entries WHERE expires <= ?");
		remove.run(this.#now());
		this.#scheduleExpiry();
	}
}
