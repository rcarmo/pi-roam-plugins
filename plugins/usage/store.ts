// Local 30-day SQLite WAL usage & prompt-cache ledger for `rcarmo.usage`.
// Automatically migrates existing `sources`, `counters`, and `providers` baselines from `telemetry/usage.sqlite`
// on first start so splitting `rcarmo.telemetry` into `rcarmo.usage` + `rcarmo.telemetry` never double-counts turns.

import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UsageDeltaRecord } from "./contract.server.ts";
import {
	ACCOUNTING_FIELDS,
	type CacheRebillEvent,
	cacheUsageComplete,
	counterDelta,
	DAY_MS,
	emptyUsageReport,
	RETENTION_DAYS,
	type TokenUsage,
	type UsageDayBucket,
	type UsageModelSeries,
	type UsageReport,
	type UsageWindowDays,
	utcWindowDays,
} from "./contract.ts";

export const MAX_RETENTION_MS = RETENTION_DAYS * DAY_MS;
export const MAX_SOURCE_ROWS = 4_000;
export const MAX_COUNTER_ROWS = 20_000;
export const MAX_REBILL_ROWS = 500;
const INCREMENTAL_VACUUM_PAGES = 256;

export interface CounterIngestionRecord {
	readonly id: string;
	readonly provider: string;
	readonly model: string;
	readonly latestAt?: number;
	readonly usage: TokenUsage;
}

export class LocalUsageStore {
	readonly db: DatabaseSync;
	readonly #path: string;
	#txDepth = 0;
	#needsReclaim = false;

	constructor(path: string, legacyTelemetryDbPath?: string) {
		this.#path = path;
		if (path !== ":memory:") {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		}
		this.db = new DatabaseSync(path);
		this.#ensureIncrementalAutoVacuum();
		this.db.exec(`
			PRAGMA journal_mode = WAL;
			PRAGMA synchronous = NORMAL;
			PRAGMA wal_autocheckpoint = 1000;
			PRAGMA busy_timeout = 2000;
		`);
		this.#chmodSidecars();
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS sources (source TEXT PRIMARY KEY, updated INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS counters (
				source TEXT NOT NULL,
				id TEXT NOT NULL,
				usage TEXT NOT NULL,
				updated INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY(source, id)
			);
			CREATE TABLE IF NOT EXISTS providers (
				thing TEXT PRIMARY KEY,
				slug TEXT NOT NULL,
				updated INTEGER NOT NULL DEFAULT 0
			);
			CREATE TABLE IF NOT EXISTS daily_usage (
				day TEXT NOT NULL,
				session TEXT NOT NULL,
				provider TEXT NOT NULL,
				model TEXT NOT NULL,
				batches INTEGER NOT NULL DEFAULT 0,
				cache_batches INTEGER NOT NULL DEFAULT 0,
				input REAL NOT NULL DEFAULT 0,
				output REAL NOT NULL DEFAULT 0,
				cache_read REAL NOT NULL DEFAULT 0,
				cache_write REAL NOT NULL DEFAULT 0,
				reasoning REAL NOT NULL DEFAULT 0,
				total REAL NOT NULL DEFAULT 0,
				cost REAL NOT NULL DEFAULT 0,
				updated INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY(day, session, provider, model)
			);
			CREATE TABLE IF NOT EXISTS cache_rebills (
				id TEXT PRIMARY KEY,
				session TEXT NOT NULL,
				conversation TEXT NOT NULL,
				entry_id INTEGER NOT NULL,
				timestamp INTEGER NOT NULL,
				provider TEXT NOT NULL,
				model TEXT NOT NULL,
				prev_prompt REAL NOT NULL,
				rebilled REAL NOT NULL,
				cache_read REAL NOT NULL,
				extra_cost REAL NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_sources_updated ON sources(updated);
			CREATE INDEX IF NOT EXISTS idx_counters_updated ON counters(updated);
			CREATE INDEX IF NOT EXISTS idx_daily_usage_day ON daily_usage(day);
			CREATE INDEX IF NOT EXISTS idx_daily_usage_updated ON daily_usage(updated);
			CREATE INDEX IF NOT EXISTS idx_cache_rebills_ts ON cache_rebills(timestamp);
		`);

		if (legacyTelemetryDbPath && existsSync(legacyTelemetryDbPath)) {
			this.#migrateFromTelemetryIfNeeded(legacyTelemetryDbPath);
		}
	}

	#chmodSidecars(): void {
		if (this.#path === ":memory:") return;
		for (const candidate of [this.#path, `${this.#path}-wal`, `${this.#path}-shm`]) {
			if (existsSync(candidate)) {
				try {
					chmodSync(candidate, 0o600);
				} catch {
					// Ignore transient journal races.
				}
			}
		}
	}

	#ensureIncrementalAutoVacuum(): void {
		const row = this.db.prepare("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | undefined;
		if (row?.auto_vacuum === 2) return;
		const tables = this.db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'").get() as {
			count: number | bigint;
		};
		if (Number(tables.count) > 0) {
			this.db.exec("PRAGMA journal_mode = DELETE; PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
		} else {
			this.db.exec("PRAGMA auto_vacuum = INCREMENTAL");
		}
	}

	#migrateFromTelemetryIfNeeded(legacyPath: string): void {
		if (this.state("migratedFromTelemetry") === "1") return;
		try {
			const legacy = new DatabaseSync(legacyPath, { open: true, readOnly: true });
			try {
				const hasTable = (name: string): boolean => {
					const row = legacy
						.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
						.get(name) as { ok?: number } | undefined;
					return row?.ok === 1;
				};

				this.transaction(() => {
					if (hasTable("sources")) {
						const rows = legacy.prepare("SELECT source, updated FROM sources").all() as {
							source: string;
							updated: number;
						}[];
						const stmt = this.db.prepare(
							"INSERT INTO sources(source, updated) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET updated = MAX(sources.updated, excluded.updated)",
						);
						for (const r of rows) stmt.run(r.source, Number(r.updated));
					}
					if (hasTable("counters")) {
						const rows = legacy.prepare("SELECT source, id, usage, updated FROM counters").all() as {
							source: string;
							id: string;
							usage: string;
							updated: number;
						}[];
						const stmt = this.db.prepare(
							"INSERT INTO counters(source, id, usage, updated) VALUES (?, ?, ?, ?) ON CONFLICT(source, id) DO NOTHING",
						);
						for (const r of rows) stmt.run(r.source, r.id, r.usage, Number(r.updated ?? 0));
					}
					if (hasTable("providers")) {
						const rows = legacy.prepare("SELECT thing, slug, updated FROM providers").all() as {
							thing: string;
							slug: string;
							updated: number;
						}[];
						const stmt = this.db.prepare(
							"INSERT INTO providers(thing, slug, updated) VALUES (?, ?, ?) ON CONFLICT(thing) DO UPDATE SET slug = excluded.slug",
						);
						for (const r of rows) stmt.run(r.thing, r.slug, Number(r.updated ?? 0));
					}
					this.setState("migratedFromTelemetry", "1");
				});
			} finally {
				legacy.close();
			}
		} catch {
			// Still mark checked if legacy file was unreadable or incomplete.
			this.setState("migratedFromTelemetry", "1");
		}
	}

	#reclaimPages(pages = INCREMENTAL_VACUUM_PAGES): void {
		if (this.#txDepth > 0) {
			this.#needsReclaim = true;
			return;
		}
		this.#needsReclaim = false;
		this.db.exec(`PRAGMA incremental_vacuum(${Math.max(1, Math.trunc(pages))})`);
		if (this.#path !== ":memory:") {
			this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
			this.#chmodSidecars();
		}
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
			} catch (err) {
				this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
				this.db.exec(`RELEASE SAVEPOINT ${sp}`);
				throw err;
			} finally {
				this.#txDepth -= 1;
			}
		}
		this.#txDepth += 1;
		this.db.exec("BEGIN IMMEDIATE");
		let committed = false;
		try {
			const out = run();
			this.db.exec("COMMIT");
			committed = true;
			return out;
		} catch (err) {
			this.db.exec("ROLLBACK");
			this.#needsReclaim = false;
			throw err;
		} finally {
			this.#txDepth -= 1;
			if (committed && this.#needsReclaim) {
				this.#reclaimPages();
			}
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

	epoch(): number {
		return Number(this.state("epoch") ?? 1);
	}

	providerSlug(thing: string, now = Date.now()): string | undefined {
		const row = this.db.prepare("SELECT slug FROM providers WHERE thing = ?").get(thing) as
			| { slug?: string }
			| undefined;
		if (typeof row?.slug !== "string") return undefined;
		this.db.prepare("UPDATE providers SET updated = ? WHERE thing = ?").run(now, thing);
		return row.slug;
	}

	saveProviderSlug(thing: string, slug: string, now = Date.now()): void {
		this.db
			.prepare(
				"INSERT INTO providers(thing, slug, updated) VALUES (?, ?, ?) ON CONFLICT(thing) DO UPDATE SET slug = excluded.slug, updated = excluded.updated",
			)
			.run(thing, slug, now);
	}

	hasSource(source: string): boolean {
		const row = this.db.prepare("SELECT 1 AS ok FROM sources WHERE source = ?").get(source) as
			| { ok?: number }
			| undefined;
		return row?.ok === 1;
	}

	markSource(source: string, now = Date.now()): void {
		this.db
			.prepare(
				"INSERT INTO sources(source, updated) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET updated = excluded.updated",
			)
			.run(source, now);
	}

	/**
	 * Ingests cumulative worker counters for `source` (`session`), returning positive deltas for downstream exporters.
	 * When `baseline === true` (first report from a newly discovered existing session), establishes baseline without counting prior turns.
	 */
	ingestCounters(
		session: string,
		records: readonly CounterIngestionRecord[],
		options: { readonly baseline?: boolean; readonly now?: number } = {},
	): UsageDeltaRecord[] {
		const now = options.now ?? Date.now();
		const dayKey = new Date(now).toISOString().slice(0, 10);
		const isFirstForSource = !this.hasSource(session);
		const treatAsBaseline = Boolean(options.baseline && isFirstForSource);
		const emittedDeltas: UsageDeltaRecord[] = [];

		this.transaction(() => {
			this.markSource(session, now);
			const readCounter = this.db.prepare("SELECT usage FROM counters WHERE source = ? AND id = ?");
			const writeCounter = this.db.prepare(
				"INSERT INTO counters(source, id, usage, updated) VALUES (?, ?, ?, ?) ON CONFLICT(source, id) DO UPDATE SET usage = excluded.usage, updated = excluded.updated",
			);
			const upsertDaily = this.db.prepare(`
				INSERT INTO daily_usage(
					day, session, provider, model, batches, cache_batches,
					input, output, cache_read, cache_write, reasoning, total, cost, updated
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(day, session, provider, model) DO UPDATE SET
					batches = daily_usage.batches + excluded.batches,
					cache_batches = daily_usage.cache_batches + excluded.cache_batches,
					input = daily_usage.input + excluded.input,
					output = daily_usage.output + excluded.output,
					cache_read = daily_usage.cache_read + excluded.cache_read,
					cache_write = daily_usage.cache_write + excluded.cache_write,
					reasoning = daily_usage.reasoning + excluded.reasoning,
					total = daily_usage.total + excluded.total,
					cost = daily_usage.cost + excluded.cost,
					updated = excluded.updated
			`);

			for (const rec of records) {
				const existingRow = readCounter.get(session, rec.id) as { usage?: string } | undefined;
				const previous =
					typeof existingRow?.usage === "string" ? (JSON.parse(existingRow.usage) as TokenUsage) : undefined;

				if (!treatAsBaseline) {
					const delta = previous ? counterDelta(rec.usage, previous) : rec.usage;
					const hasPositive = ACCOUNTING_FIELDS.some((f) => (delta[f] ?? 0) > 0);
					if (hasPositive) {
						const complete = cacheUsageComplete(delta);
						upsertDaily.run(
							dayKey,
							session,
							rec.provider,
							rec.model,
							1,
							complete ? 1 : 0,
							delta.input,
							delta.output,
							delta.cache_read ?? 0,
							delta.cache_write ?? 0,
							delta.reasoning ?? 0,
							delta.total,
							delta.cost ?? 0,
							now,
						);
						emittedDeltas.push({
							session,
							provider: rec.provider,
							model: rec.model,
							timestamp: rec.latestAt ?? now,
							delta,
						});
					}
				}

				const merged: Record<string, unknown> = previous && !treatAsBaseline ? { ...previous } : { ...rec.usage };
				for (const key of ACCOUNTING_FIELDS) {
					const val = rec.usage[key];
					if (val !== undefined) {
						const prevVal = typeof merged[key] === "number" ? merged[key] : 0;
						merged[key] = Math.max(prevVal, val);
					}
				}
				if (rec.usage.cache_complete !== undefined) {
					merged.cache_complete = rec.usage.cache_complete;
				} else {
					delete merged.cache_complete;
				}
				writeCounter.run(session, rec.id, JSON.stringify(merged), now);
			}

			this.trim(now);
		});

		return emittedDeltas;
	}

	recordRebills(events: readonly CacheRebillEvent[], now = Date.now()): void {
		if (events.length === 0) return;
		this.transaction(() => {
			const stmt = this.db.prepare(`
				INSERT INTO cache_rebills(
					id, session, conversation, entry_id, timestamp, provider, model,
					prev_prompt, rebilled, cache_read, extra_cost
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO NOTHING
			`);
			for (const ev of events) {
				stmt.run(
					ev.id,
					ev.session,
					ev.conversation,
					ev.entryId,
					ev.timestamp,
					ev.provider,
					ev.model,
					ev.prevPromptTokens,
					ev.reBilledTokens,
					ev.cacheReadTokens,
					ev.estimatedExtraCost,
				);
			}
			this.trim(now);
		});
	}

	/** Enforces 30-day retention across daily buckets, deduplication state, and cache-rebill diagnostics. */
	trim(now = Date.now()): void {
		const cutoffMs = now - MAX_RETENTION_MS;
		const cutoffDay = new Date(Math.floor(cutoffMs / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
		let deletedAny = false;

		const droppedDays = Number(this.db.prepare("DELETE FROM daily_usage WHERE day < ?").run(cutoffDay).changes);
		if (droppedDays > 0) deletedAny = true;

		const droppedRebills = Number(
			this.db.prepare("DELETE FROM cache_rebills WHERE timestamp < ?").run(cutoffMs).changes,
		);
		if (droppedRebills > 0) deletedAny = true;

		const rebillsOverflow =
			Number((this.db.prepare("SELECT count(*) AS c FROM cache_rebills").get() as { c: number | bigint }).c) -
			MAX_REBILL_ROWS;
		if (rebillsOverflow > 0) {
			this.db
				.prepare(
					"DELETE FROM cache_rebills WHERE id IN (SELECT id FROM cache_rebills ORDER BY timestamp ASC LIMIT ?)",
				)
				.run(rebillsOverflow);
			deletedAny = true;
		}

		const staleSources = this.db.prepare("SELECT source FROM sources WHERE updated < ?").all(cutoffMs) as {
			source: string;
		}[];
		if (staleSources.length > 0) {
			const delC = this.db.prepare("DELETE FROM counters WHERE source = ?");
			const delS = this.db.prepare("DELETE FROM sources WHERE source = ?");
			for (const { source } of staleSources) {
				delC.run(source);
				delS.run(source);
			}
			deletedAny = true;
		}

		if (deletedAny) this.#needsReclaim = true;
	}

	queryReport(options: {
		readonly windowDays: UsageWindowDays;
		readonly session?: string;
		readonly includeAggregateRebills?: boolean;
		readonly now?: number;
		readonly targetLabel?: string;
		readonly remoteAvailable?: boolean;
		readonly remoteConfigured?: boolean;
		readonly remoteLabel?: string | null;
	}): UsageReport {
		const now = options.now ?? Date.now();
		const windowDays = options.windowDays;
		const dayKeys = utcWindowDays(now, windowDays);
		const startDay = dayKeys[0]!;
		const endDay = dayKeys[dayKeys.length - 1]!;
		const dayIndexByKey = new Map<string, number>(dayKeys.map((d, idx) => [d, idx]));

		type DailyRow = {
			day: string;
			session: string;
			provider: string;
			model: string;
			batches: number;
			cache_batches: number;
			input: number;
			output: number;
			cache_read: number;
			cache_write: number;
			reasoning: number;
			total: number;
			cost: number;
			updated: number;
		};

		const rows = (
			options.session !== undefined
				? this.db
						.prepare("SELECT * FROM daily_usage WHERE day >= ? AND day <= ? AND session = ? ORDER BY day ASC")
						.all(startDay, endDay, options.session)
				: this.db
						.prepare("SELECT * FROM daily_usage WHERE day >= ? AND day <= ? ORDER BY day ASC")
						.all(startDay, endDay)
		) as DailyRow[];

		const base = emptyUsageReport({
			now,
			scope: "instance",
			windowDays,
			source: "local",
			remoteAvailable: options.remoteAvailable ?? false,
			remoteConfigured: options.remoteConfigured ?? false,
			remoteLabel: options.remoteLabel ?? null,
			targetLabel:
				options.targetLabel ?? (options.session ? `Session ${options.session.slice(0, 8)}` : "This instance"),
		});

		const dayAcc = dayKeys.map((day) => ({
			day,
			partial: day === endDay,
			observed: false,
			batches: 0,
			cacheReportedBatches: 0,
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			reasoning: 0,
			total: 0,
			cost: 0,
		}));

		const routeMap = new Map<
			string,
			{
				provider: string;
				model: string;
				batches: number;
				cacheBatches: number;
				input: number;
				output: number;
				cacheRead: number;
				cacheWrite: number;
				reasoning: number;
				total: number;
				cost: number;
				dailyTokens: number[];
			}
		>();

		let minUpdated = Infinity;
		let maxUpdated = -Infinity;

		for (const row of rows) {
			const dIdx = dayIndexByKey.get(row.day);
			if (dIdx === undefined) continue;
			const bucket = dayAcc[dIdx]!;
			bucket.observed = true;
			bucket.batches += Number(row.batches);
			bucket.cacheReportedBatches += Number(row.cache_batches);
			bucket.input += Number(row.input);
			bucket.output += Number(row.output);
			bucket.cacheRead += Number(row.cache_read);
			bucket.cacheWrite += Number(row.cache_write);
			bucket.reasoning += Number(row.reasoning);
			bucket.total += Number(row.total);
			bucket.cost += Number(row.cost);

			if (row.updated > 0) {
				if (row.updated < minUpdated) minUpdated = row.updated;
				if (row.updated > maxUpdated) maxUpdated = row.updated;
			}

			const routeKey = `${row.provider}/${row.model}`;
			let series = routeMap.get(routeKey);
			if (!series) {
				series = {
					provider: row.provider,
					model: row.model,
					batches: 0,
					cacheBatches: 0,
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					reasoning: 0,
					total: 0,
					cost: 0,
					dailyTokens: new Array<number>(windowDays).fill(0),
				};
				routeMap.set(routeKey, series);
			}
			series.batches += Number(row.batches);
			series.cacheBatches += Number(row.cache_batches);
			series.input += Number(row.input);
			series.output += Number(row.output);
			series.cacheRead += Number(row.cache_read);
			series.cacheWrite += Number(row.cache_write);
			series.reasoning += Number(row.reasoning);
			series.total += Number(row.total);
			series.cost += Number(row.cost);
			series.dailyTokens[dIdx]! += Number(row.total);
		}

		const computeRates = (
			input: number,
			cacheRead: number,
			cacheWrite: number,
			batches: number,
			cacheBatches: number,
		) => {
			const promptTokens = input + cacheRead + cacheWrite;
			const complete = batches > 0 && cacheBatches === batches && promptTokens > 0;
			return {
				promptTokens,
				hitRatePercent: complete ? Number(((cacheRead / promptTokens) * 100).toFixed(2)) : null,
				writeRatePercent: complete ? Number(((cacheWrite / promptTokens) * 100).toFixed(2)) : null,
			};
		};

		const days: UsageDayBucket[] = dayAcc.map((b) => {
			const rates = computeRates(b.input, b.cacheRead, b.cacheWrite, b.batches, b.cacheReportedBatches);
			return {
				...b,
				promptTokens: rates.promptTokens,
				hitRatePercent: rates.hitRatePercent,
				writeRatePercent: rates.writeRatePercent,
			};
		});

		const series: UsageModelSeries[] = [...routeMap.values()]
			.sort((a, b) => b.total - a.total || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
			.map((s) => {
				const rates = computeRates(s.input, s.cacheRead, s.cacheWrite, s.batches, s.cacheBatches);
				return {
					provider: s.provider,
					model: s.model,
					batches: s.batches,
					input: s.input,
					output: s.output,
					cacheRead: s.cacheRead,
					cacheWrite: s.cacheWrite,
					reasoning: s.reasoning,
					total: s.total,
					promptTokens: rates.promptTokens,
					cost: s.cost,
					hitRatePercent: rates.hitRatePercent,
					dailyTokens: s.dailyTokens,
				};
			});

		const totBatches = days.reduce((a, d) => a + d.batches, 0);
		const totCacheBatches = days.reduce((a, d) => a + d.cacheReportedBatches, 0);
		const totIn = days.reduce((a, d) => a + d.input, 0);
		const totOut = days.reduce((a, d) => a + d.output, 0);
		const totCr = days.reduce((a, d) => a + d.cacheRead, 0);
		const totCw = days.reduce((a, d) => a + d.cacheWrite, 0);
		const totReas = days.reduce((a, d) => a + d.reasoning, 0);
		const totTokens = days.reduce((a, d) => a + d.total, 0);
		const totCost = days.reduce((a, d) => a + d.cost, 0);
		const totRates = computeRates(totIn, totCr, totCw, totBatches, totCacheBatches);

		const windowStartMs = Math.floor(now / DAY_MS) * DAY_MS - (windowDays - 1) * DAY_MS;
		type RebillRow = {
			id: string;
			session: string;
			conversation: string;
			entry_id: number;
			timestamp: number;
			provider: string;
			model: string;
			prev_prompt: number;
			rebilled: number;
			cache_read: number;
			extra_cost: number;
		};
		const rebillRows = (
			options.session !== undefined
				? this.db
						.prepare(
							"SELECT * FROM cache_rebills WHERE timestamp >= ? AND session = ? ORDER BY timestamp DESC LIMIT 50",
						)
						.all(windowStartMs, options.session)
				: options.includeAggregateRebills
					? this.db
							.prepare("SELECT * FROM cache_rebills WHERE timestamp >= ? ORDER BY timestamp DESC LIMIT 50")
							.all(windowStartMs)
					: []
		) as RebillRow[];

		const cacheRebills: CacheRebillEvent[] = rebillRows.map((r) => ({
			id: r.id,
			session: r.session,
			conversation: r.conversation,
			entryId: Number(r.entry_id),
			timestamp: Number(r.timestamp),
			provider: r.provider,
			model: r.model,
			prevPromptTokens: Number(r.prev_prompt),
			reBilledTokens: Number(r.rebilled),
			cacheReadTokens: Number(r.cache_read),
			estimatedExtraCost: Number(r.extra_cost),
		}));

		return {
			...base,
			observedFirst: Number.isFinite(minUpdated) ? new Date(minUpdated).toISOString() : null,
			observedLast: Number.isFinite(maxUpdated) ? new Date(maxUpdated).toISOString() : null,
			days,
			series,
			totals: {
				batches: totBatches,
				cacheReportedBatches: totCacheBatches,
				input: totIn,
				output: totOut,
				cacheRead: totCr,
				cacheWrite: totCw,
				reasoning: totReas,
				total: totTokens,
				promptTokens: totRates.promptTokens,
				cost: totCost,
				hitRatePercent: totRates.hitRatePercent,
				writeRatePercent: totRates.writeRatePercent,
			},
			cacheRebills,
		};
	}

	close(): void {
		this.db.close();
	}
}
