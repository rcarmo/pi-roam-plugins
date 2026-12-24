// Derived SQLite FTS5 Markdown chunk index, fail-closed SHA-256 `source_stale` verifier,
// and 4-phase Dream consolidation engine (`Orient -> Signal -> Consolidate -> Prune & Index`).

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	DEFAULT_DREAM_PROMPT,
	DEFAULT_DREAM_SYNTHESIZER,
	type DreamChunkCitation,
	type DreamModelUsage,
	type DreamRunRecord,
	type DreamStatus,
	type DreamSynthesizerConfig,
	EMPTY_DREAM_MODEL_USAGE,
} from "./contract.ts";
import type { CumulativeDreamCounter, DreamSynthesizeOutcome, DreamTokenSpend } from "./synthesizer.ts";

const MAX_CHUNK_LINES = 48;
const MAX_RUN_RECORDS = 50;

export class SourceStaleError extends Error {
	readonly code = "source_stale" as const;
	readonly chunkId: string;
	readonly path: string;

	constructor(chunkId: string, path: string, detail: string) {
		super(`source_stale: ${detail}`);
		this.name = "SourceStaleError";
		this.chunkId = chunkId;
		this.path = path;
	}
}

export function computeSha256Hex(content: string): string {
	return createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16);
}

export interface MarkdownChunkSlice {
	readonly chunkId: string;
	readonly path: string;
	readonly sourceRevision: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly text: string;
}

export type DreamSynthesizeFn = (args: {
	readonly choice: ModelChoice;
	readonly prompt: string;
	readonly dayIso: string;
	readonly timeStr: string;
	readonly signalsCount: number;
	readonly rawDigest: string;
}) => Promise<DreamSynthesizeOutcome>;

export interface DreamStoreHooks {
	readonly synthesize?: DreamSynthesizeFn | undefined;
	readonly onModelCounter?: ((counter: CumulativeDreamCounter) => Promise<void> | void) | undefined;
}

/**
 * Splits a Markdown document into deterministic heading / paragraph-bounded chunks
 * preserving exact 1-based `startLine` and `endLine` numbers.
 */
export function chunkMarkdownDocument(relPath: string, content: string): MarkdownChunkSlice[] {
	const normalizedRel = relPath.replaceAll("\\", "/");
	const sourceRevision = computeSha256Hex(content);
	const rawLines = content.split(/\r?\n/);
	// Drop a single trailing empty line produced by final newline without shifting line numbers.
	const lines = rawLines.length > 1 && rawLines.at(-1) === "" ? rawLines.slice(0, -1) : rawLines;
	if (lines.length === 0 || content.trim() === "") return [];

	const chunks: MarkdownChunkSlice[] = [];
	let startIdx = 0;

	const emitSlice = (fromIdx: number, toIdxInclusive: number) => {
		let s = fromIdx;
		let e = toIdxInclusive;
		while (s <= e && lines[s]?.trim() === "") s += 1;
		while (e >= s && lines[e]?.trim() === "") e -= 1;
		if (s > e) return;
		const startLine = s + 1;
		const endLine = e + 1;
		const text = lines.slice(s, e + 1).join("\n");
		const chunkHash = createHash("sha256")
			.update(`${normalizedRel}:${startLine}-${endLine}:${sourceRevision}`)
			.digest("hex")
			.slice(0, 12);
		chunks.push({
			chunkId: `${normalizedRel}#L${startLine}-L${endLine}@${chunkHash}`,
			path: normalizedRel,
			sourceRevision,
			startLine,
			endLine,
			text,
		});
	};

	for (let i = 1; i < lines.length; i += 1) {
		const line = lines[i]!;
		const isHeading = /^#{1,4}\s+\S/.test(line);
		const spanLen = i - startIdx;
		const isBlankBoundary = spanLen >= MAX_CHUNK_LINES && line.trim() === "";
		if (isHeading || isBlankBoundary) {
			emitSlice(startIdx, i - 1);
			startIdx = i;
		}
	}
	emitSlice(startIdx, lines.length - 1);

	return chunks;
}

function walkMarkdownFiles(rootDir: string, currentDir = rootDir, acc: string[] = []): string[] {
	if (!existsSync(currentDir)) return acc;
	for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
		if (entry.name.startsWith(".")) continue;
		const full = join(currentDir, entry.name);
		if (entry.isDirectory()) {
			walkMarkdownFiles(rootDir, full, acc);
		} else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
			acc.push(relative(rootDir, full).replaceAll("\\", "/"));
		}
	}
	return acc.sort();
}

function sanitizeFtsQuery(raw: string): string {
	const tokens = raw
		.replace(/[^\p{L}\p{N}_-]+/gu, " ")
		.trim()
		.split(/\s+/)
		.filter((t) => t.length > 0);
	if (tokens.length === 0) return "";
	return tokens.map((t) => `"${t.replaceAll('"', '""')}"*`).join(" AND ");
}

interface ChunkRow {
	chunk_id: string;
	rel_path: string;
	source_revision: string;
	start_line: number;
	end_line: number;
	body: string;
}

interface SignalRow {
	id: number;
	session: string;
	excerpt: string;
	timestamp_ms: number;
}

interface RunRow {
	run_id: string;
	trigger_kind: string;
	days_window: number;
	status: string;
	signals_processed: number;
	files_indexed: number;
	chunks_indexed: number;
	journal_path: string | null;
	started_at_ms: number;
	finished_at_ms: number;
	error: string | null;
	synthesized?: number | null;
	dream_tokens?: number | null;
}

interface ModelUsageAggregateRow {
	calls: number | null;
	input_tokens: number | null;
	output_tokens: number | null;
	cache_read_tokens: number | null;
	cache_write_tokens: number | null;
	reasoning_tokens: number | null;
	total_tokens: number | null;
	cost_usd: number | null;
}

interface ModelCounterRow {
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

export class DreamIndexStore {
	readonly #db: DatabaseSync;
	readonly #hooks: DreamStoreHooks;
	#notesDir: string;

	constructor(dbPath: string, initialNotesDir: string, hooks: DreamStoreHooks = {}) {
		if (dbPath !== ":memory:") {
			mkdirSync(dirname(dbPath), { recursive: true });
		}
		this.#notesDir = resolve(initialNotesDir);
		this.#hooks = hooks;
		mkdirSync(this.#notesDir, { recursive: true });
		this.#db = new DatabaseSync(dbPath);
		this.#db.exec("PRAGMA journal_mode = WAL;");
		this.#db.exec("PRAGMA busy_timeout = 5000;");
		this.#migrate();
	}

	#migrate(): void {
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS dream_config (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);

			CREATE TABLE IF NOT EXISTS dream_chunks (
				chunk_id TEXT PRIMARY KEY,
				rel_path TEXT NOT NULL,
				source_revision TEXT NOT NULL,
				start_line INTEGER NOT NULL,
				end_line INTEGER NOT NULL,
				body TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_dream_chunks_path ON dream_chunks (rel_path);

			CREATE VIRTUAL TABLE IF NOT EXISTS dream_chunks_fts USING fts5(
				chunk_id UNINDEXED,
				rel_path,
				body
			);

			CREATE TABLE IF NOT EXISTS dream_signals (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				session TEXT NOT NULL,
				excerpt TEXT NOT NULL,
				timestamp_ms INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_dream_signals_ts ON dream_signals (timestamp_ms ASC);

			CREATE TABLE IF NOT EXISTS dream_runs (
				run_id TEXT PRIMARY KEY,
				trigger_kind TEXT NOT NULL,
				days_window INTEGER NOT NULL,
				status TEXT NOT NULL,
				signals_processed INTEGER NOT NULL,
				files_indexed INTEGER NOT NULL,
				chunks_indexed INTEGER NOT NULL,
				journal_path TEXT,
				started_at_ms INTEGER NOT NULL,
				finished_at_ms INTEGER NOT NULL,
				error TEXT,
				synthesized INTEGER NOT NULL DEFAULT 0,
				dream_tokens INTEGER
			);
			CREATE INDEX IF NOT EXISTS idx_dream_runs_started ON dream_runs (started_at_ms DESC);

			CREATE TABLE IF NOT EXISTS dream_model_usage (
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

		// Seamless schema upgrade for pre-v0.2.0 `dream_runs` tables.
		const cols = new Set(
			(this.#db.prepare("PRAGMA table_info(dream_runs)").all() as Array<{ name: string }>).map((c) => c.name),
		);
		if (!cols.has("synthesized")) {
			this.#db.exec("ALTER TABLE dream_runs ADD COLUMN synthesized INTEGER NOT NULL DEFAULT 0;");
		}
		if (!cols.has("dream_tokens")) {
			this.#db.exec("ALTER TABLE dream_runs ADD COLUMN dream_tokens INTEGER;");
		}

		// Ensure persisted notesDir / autoDream defaults exist.
		const savedNotes = this.#getMeta("notes_dir");
		if (savedNotes) {
			this.#notesDir = resolve(savedNotes);
			mkdirSync(this.#notesDir, { recursive: true });
		} else {
			this.#setMeta("notes_dir", this.#notesDir);
		}
		if (this.#getMeta("auto_dream_enabled") === null) {
			this.#setMeta("auto_dream_enabled", "true");
		}
		if (this.#getMeta("auto_dream_cron") === null) {
			this.#setMeta("auto_dream_cron", "0 3 * * *");
		}
	}

	close(): void {
		this.#db.close();
	}

	hasMeta(key: string): boolean {
		return this.#getMeta(key) !== null;
	}

	#getMeta(key: string): string | null {
		const row = this.#db.prepare("SELECT value FROM dream_config WHERE key = ?").get(key) as
			| { value: string }
			| undefined;
		return row?.value ?? null;
	}

	#setMeta(key: string, value: string): void {
		this.#db
			.prepare(
				"INSERT INTO dream_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			)
			.run(key, value);
	}

	get notesDir(): string {
		return this.#notesDir;
	}

	synthesizer(): DreamSynthesizerConfig {
		const raw = this.#getMeta("synthesizer_json");
		if (!raw) return DEFAULT_DREAM_SYNTHESIZER;
		try {
			const parsed = JSON.parse(raw) as Partial<DreamSynthesizerConfig>;
			return {
				enabled: Boolean(parsed.enabled),
				model: parsed.model ?? null,
				prompt: typeof parsed.prompt === "string" && parsed.prompt.trim() ? parsed.prompt : DEFAULT_DREAM_PROMPT,
			};
		} catch {
			return DEFAULT_DREAM_SYNTHESIZER;
		}
	}

	setSynthesizer(config: DreamSynthesizerConfig): void {
		const normalized: DreamSynthesizerConfig = {
			enabled: Boolean(config.enabled),
			model: config.model ?? null,
			prompt: config.prompt.trim() || DEFAULT_DREAM_PROMPT,
		};
		this.#setMeta("synthesizer_json", JSON.stringify(normalized));
	}

	recordModelSpend(spend: DreamTokenSpend, nowMs = Date.now()): CumulativeDreamCounter {
		const counterId = `dream:consolidate:${spend.providerRef}:${spend.model}`;
		this.#db
			.prepare(
				`INSERT INTO dream_model_usage (
					counter_id, provider_ref, provider_kind, provider_name, model,
					calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
					reasoning_tokens, total_tokens, cost_usd, updated_at_ms
				) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(counter_id) DO UPDATE SET
					provider_kind = COALESCE(excluded.provider_kind, dream_model_usage.provider_kind),
					provider_name = COALESCE(excluded.provider_name, dream_model_usage.provider_name),
					calls = dream_model_usage.calls + 1,
					input_tokens = dream_model_usage.input_tokens + excluded.input_tokens,
					output_tokens = dream_model_usage.output_tokens + excluded.output_tokens,
					cache_read_tokens = dream_model_usage.cache_read_tokens + excluded.cache_read_tokens,
					cache_write_tokens = dream_model_usage.cache_write_tokens + excluded.cache_write_tokens,
					reasoning_tokens = dream_model_usage.reasoning_tokens + excluded.reasoning_tokens,
					total_tokens = dream_model_usage.total_tokens + excluded.total_tokens,
					cost_usd = dream_model_usage.cost_usd + excluded.cost_usd,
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
			.prepare("SELECT * FROM dream_model_usage WHERE counter_id = ?")
			.get(counterId) as unknown as ModelCounterRow;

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

	synthesizerUsage(): DreamModelUsage {
		const row = this.#db
			.prepare(
				`SELECT
					SUM(calls) AS calls,
					SUM(input_tokens) AS input_tokens,
					SUM(output_tokens) AS output_tokens,
					cache_read_tokens,
					SUM(cache_read_tokens) AS sum_cache_read,
					SUM(cache_write_tokens) AS sum_cache_write,
					SUM(reasoning_tokens) AS sum_reasoning,
					SUM(total_tokens) AS total_tokens,
					SUM(cost_usd) AS cost_usd
				 FROM dream_model_usage`,
			)
			.get() as
			| (ModelUsageAggregateRow & {
					sum_cache_read: number | null;
					sum_cache_write: number | null;
					sum_reasoning: number | null;
			  })
			| undefined;

		if (!row || row.calls === null) return EMPTY_DREAM_MODEL_USAGE;
		return {
			calls: Math.max(0, Math.trunc(row.calls ?? 0)),
			inputTokens: Math.max(0, Math.trunc(row.input_tokens ?? 0)),
			outputTokens: Math.max(0, Math.trunc(row.output_tokens ?? 0)),
			cacheReadTokens: Math.max(0, Math.trunc(row.sum_cache_read ?? 0)),
			cacheWriteTokens: Math.max(0, Math.trunc(row.sum_cache_write ?? 0)),
			reasoningTokens: Math.max(0, Math.trunc(row.sum_reasoning ?? 0)),
			totalTokens: Math.max(0, Math.trunc(row.total_tokens ?? 0)),
			costUSD: Math.max(0, Number(row.cost_usd ?? 0)),
		};
	}

	configure(opts: {
		readonly notesDir?: string;
		readonly autoDreamEnabled?: boolean;
		readonly autoDreamCron?: string;
		readonly synthesizer?: DreamSynthesizerConfig;
	}): DreamStatus {
		if (opts.notesDir?.trim()) {
			this.#notesDir = resolve(opts.notesDir.trim());
			mkdirSync(this.#notesDir, { recursive: true });
			this.#setMeta("notes_dir", this.#notesDir);
			this.rebuildIndex();
		}
		if (opts.autoDreamEnabled !== undefined) {
			this.#setMeta("auto_dream_enabled", opts.autoDreamEnabled ? "true" : "false");
		}
		if (opts.autoDreamCron?.trim()) {
			this.#setMeta("auto_dream_cron", opts.autoDreamCron.trim());
		}
		if (opts.synthesizer !== undefined) {
			this.setSynthesizer(opts.synthesizer);
		}
		return this.status();
	}

	/** Rebuilds the strictly-derived SQLite + FTS5 tables from authoritative Markdown files on disk. */
	rebuildIndex(nowMs = Date.now()): DreamStatus {
		mkdirSync(this.#notesDir, { recursive: true });
		const relFiles = walkMarkdownFiles(this.#notesDir);

		this.#db.exec("BEGIN IMMEDIATE;");
		try {
			this.#db.exec("DELETE FROM dream_chunks;");
			this.#db.exec("DELETE FROM dream_chunks_fts;");

			const insChunk = this.#db.prepare(
				"INSERT INTO dream_chunks (chunk_id, rel_path, source_revision, start_line, end_line, body) VALUES (?, ?, ?, ?, ?, ?)",
			);
			const insFts = this.#db.prepare("INSERT INTO dream_chunks_fts (chunk_id, rel_path, body) VALUES (?, ?, ?)");

			let chunkCount = 0;
			for (const rel of relFiles) {
				const full = join(this.#notesDir, rel);
				const content = readFileSync(full, "utf8");
				const slices = chunkMarkdownDocument(rel, content);
				for (const s of slices) {
					insChunk.run(s.chunkId, s.path, s.sourceRevision, s.startLine, s.endLine, s.text);
					insFts.run(s.chunkId, s.path, s.text);
					chunkCount += 1;
				}
			}

			this.#setMeta("files_indexed", String(relFiles.length));
			this.#setMeta("chunks_indexed", String(chunkCount));
			this.#setMeta("last_indexed_at_ms", String(nowMs));
			this.#db.exec("COMMIT;");
		} catch (err) {
			try {
				this.#db.exec("ROLLBACK;");
			} catch {
				// Ignore rollback error.
			}
			throw err;
		}
		return this.status();
	}

	/** Verifies the underlying Markdown file on disk still matches `row.source_revision` (and optional `expectedRevision`). */
	#verifyLiveChunk(row: ChunkRow, expectedRevision?: string): DreamChunkCitation {
		const fullPath = resolve(this.#notesDir, row.rel_path);
		if (!fullPath.startsWith(this.#notesDir) || !existsSync(fullPath)) {
			throw new SourceStaleError(row.chunk_id, row.rel_path, `File "${row.rel_path}" was removed or moved.`);
		}
		const liveContent = readFileSync(fullPath, "utf8");
		const liveRev = computeSha256Hex(liveContent);
		if (liveRev !== row.source_revision) {
			throw new SourceStaleError(
				row.chunk_id,
				row.rel_path,
				`File "${row.rel_path}" changed on disk (indexed ${row.source_revision}, current ${liveRev}). Rebuild the index.`,
			);
		}
		if (expectedRevision !== undefined && expectedRevision !== liveRev) {
			throw new SourceStaleError(
				row.chunk_id,
				row.rel_path,
				`Requested revision ${expectedRevision} does not match current ${liveRev}.`,
			);
		}
		return {
			chunkId: row.chunk_id,
			sourceRevision: row.source_revision,
			path: row.rel_path,
			startLine: row.start_line,
			endLine: row.end_line,
			text: row.body,
		};
	}

	queryNotes(query: string, limit = 10): DreamChunkCitation[] {
		const capped = Math.max(1, Math.min(50, limit));
		const ftsExpr = sanitizeFtsQuery(query);
		if (!ftsExpr) return [];

		const rows = this.#db
			.prepare(
				`SELECT c.chunk_id, c.rel_path, c.source_revision, c.start_line, c.end_line, c.body
				 FROM dream_chunks_fts f
				 JOIN dream_chunks c ON c.chunk_id = f.chunk_id
				 WHERE dream_chunks_fts MATCH ?
				 ORDER BY bm25(dream_chunks_fts) ASC
				 LIMIT ?`,
			)
			.all(ftsExpr, capped) as unknown as ChunkRow[];

		return rows.map((row) => this.#verifyLiveChunk(row));
	}

	getNoteChunk(chunkId: string, expectedRevision?: string): DreamChunkCitation {
		const row = this.#db
			.prepare(
				"SELECT chunk_id, rel_path, source_revision, start_line, end_line, body FROM dream_chunks WHERE chunk_id = ?",
			)
			.get(chunkId) as ChunkRow | undefined;
		if (!row) {
			throw new SourceStaleError(chunkId, "", `Chunk "${chunkId}" is not in the current index.`);
		}
		return this.#verifyLiveChunk(row, expectedRevision);
	}

	recordSignal(session: string, excerpt: string, timestampMs = Date.now()): void {
		const trimmed = excerpt.trim().slice(0, 1200);
		if (!trimmed) return;
		this.#db
			.prepare("INSERT INTO dream_signals (session, excerpt, timestamp_ms) VALUES (?, ?, ?)")
			.run(session, trimmed, timestampMs);
	}

	/**
	 * Executes 4-phase Dream consolidation (`Orient -> Signal -> Consolidate -> Prune & Index`).
	 * Skips automatically (`skipped_no_activity`) when no session signals arrived since `lastDreamAtMs` unless `force: true`.
	 */
	async runDream(opts?: {
		readonly days?: number;
		readonly force?: boolean;
		readonly trigger?: "manual" | "scheduled";
		readonly nowMs?: number;
	}): Promise<{ readonly run: DreamRunRecord; readonly status: DreamStatus }> {
		const startedAtMs = opts?.nowMs ?? Date.now();
		const daysWindow = Math.max(1, Math.min(30, opts?.days ?? 1));
		const trigger = opts?.trigger ?? "manual";
		const lastDreamMs = Number(this.#getMeta("last_dream_at_ms") ?? "0") || 0;
		const windowFloorMs = Math.max(lastDreamMs, startedAtMs - daysWindow * 86_400_000);

		// Phase 1: Orient — inspect notes hierarchy (`daily/`, `MEMORY.md`).
		const dailyDir = join(this.#notesDir, "daily");
		mkdirSync(dailyDir, { recursive: true });

		// Phase 2: Signal — gather session activity since the last consolidation.
		const signals = this.#db
			.prepare(
				"SELECT id, session, excerpt, timestamp_ms FROM dream_signals WHERE timestamp_ms > ? ORDER BY timestamp_ms ASC",
			)
			.all(opts?.force ? startedAtMs - daysWindow * 86_400_000 : windowFloorMs) as unknown as SignalRow[];

		if (signals.length === 0 && !opts?.force) {
			const curStatus = this.status();
			const skipped = this.#recordRun({
				runId: uuidv7(),
				trigger,
				daysWindow,
				status: "skipped_no_activity",
				signalsProcessed: 0,
				filesIndexed: curStatus.filesIndexed,
				chunksIndexed: curStatus.chunksIndexed,
				journalPath: null,
				startedAtMs,
				finishedAtMs: Date.now(),
				error: null,
			});
			return { run: skipped, status: this.status() };
		}

		// Phase 3: Consolidate — build fallback digest, optionally synthesize with selected model, and append to `notes/daily/YYYY-MM-DD.md`.
		const dayIso = new Date(startedAtMs).toISOString().slice(0, 10);
		const journalRel = `daily/${dayIso}.md`;
		const journalFull = join(this.#notesDir, journalRel);
		const headerIfNew = existsSync(journalFull)
			? `${readFileSync(journalFull, "utf8").trimEnd()}\n\n`
			: `# Daily Memory — ${dayIso}\n\n`;

		const timeStr = new Date(startedAtMs).toISOString().slice(11, 16);
		const bySession = new Map<string, string[]>();
		for (const sig of signals) {
			const list = bySession.get(sig.session) ?? [];
			list.push(sig.excerpt.replace(/\s+/g, " ").trim());
			bySession.set(sig.session, list);
		}

		const fallbackLines: string[] = [];
		if (bySession.size === 0) {
			fallbackLines.push("- Manual consolidation checkpoint (no new session turn signals in window).");
		} else {
			for (const [sess, items] of bySession) {
				const latest = items.slice(-3);
				fallbackLines.push(
					`### Session \`${sess.slice(0, 8)}\` (${items.length} turn signal${items.length === 1 ? "" : "s"})`,
				);
				for (const item of latest) {
					fallbackLines.push(`- ${item}`);
				}
				fallbackLines.push("");
			}
		}
		const fallbackBody = fallbackLines.join("\n").trimEnd();

		let consolidatedBody = fallbackBody;
		let synthesized = false;
		let dreamTokens: number | undefined;
		const synthConfig = this.synthesizer();

		if (synthConfig.enabled && synthConfig.model !== null && signals.length > 0 && this.#hooks.synthesize) {
			const outcome = await this.#hooks.synthesize({
				choice: synthConfig.model,
				prompt: synthConfig.prompt,
				dayIso,
				timeStr,
				signalsCount: signals.length,
				rawDigest: fallbackBody,
			});
			if (outcome.spend) {
				dreamTokens = outcome.spend.total;
				const cumulative = this.recordModelSpend(outcome.spend, startedAtMs);
				if (this.#hooks.onModelCounter) {
					await Promise.resolve(this.#hooks.onModelCounter(cumulative)).catch(() => {});
				}
			}
			if (outcome.synthesizedMarkdown) {
				consolidatedBody = outcome.synthesizedMarkdown;
				synthesized = true;
			}
		}

		const sectionText = `## Consolidation (${timeStr} UTC)\n\n${consolidatedBody}`;
		writeFileSync(journalFull, `${headerIfNew}${sectionText.trimEnd()}\n`, "utf8");

		// Maintain non-destructive index summary in `notes/MEMORY.md` if absent.
		const memoryRootPath = join(this.#notesDir, "MEMORY.md");
		if (!existsSync(memoryRootPath)) {
			writeFileSync(
				memoryRootPath,
				[
					"# Consolidated Workspace Memory",
					"",
					"Authoritative Markdown notes indexed by `rcarmo.dream` with revision-cited line spans.",
					"",
					`- Latest daily journal: \`${journalRel}\``,
					"",
				].join("\n"),
				"utf8",
			);
		}

		// Phase 4: Prune & Index — prune signals older than 30 days, advance `last_dream_at_ms`, and rebuild FTS5 index!
		const pruneBeforeMs = startedAtMs - 30 * 86_400_000;
		this.#db.prepare("DELETE FROM dream_signals WHERE timestamp_ms < ?").run(pruneBeforeMs);
		this.#setMeta("last_dream_at_ms", String(startedAtMs));
		const rebuilt = this.rebuildIndex(startedAtMs);

		const recorded = this.#recordRun({
			runId: uuidv7(),
			trigger,
			daysWindow,
			status: "consolidated",
			signalsProcessed: signals.length,
			filesIndexed: rebuilt.filesIndexed,
			chunksIndexed: rebuilt.chunksIndexed,
			journalPath: journalRel,
			startedAtMs,
			finishedAtMs: Date.now(),
			error: null,
			...(synthesized ? { synthesized: true } : {}),
			...(dreamTokens !== undefined ? { dreamTokens } : {}),
		});

		return { run: recorded, status: this.status() };
	}

	#recordRun(entry: DreamRunRecord): DreamRunRecord {
		this.#db
			.prepare(
				`INSERT INTO dream_runs (
					run_id, trigger_kind, days_window, status, signals_processed,
					files_indexed, chunks_indexed, journal_path, started_at_ms, finished_at_ms, error,
					synthesized, dream_tokens
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				entry.runId,
				entry.trigger,
				entry.daysWindow,
				entry.status,
				entry.signalsProcessed,
				entry.filesIndexed,
				entry.chunksIndexed,
				entry.journalPath,
				entry.startedAtMs,
				entry.finishedAtMs,
				entry.error,
				entry.synthesized ? 1 : 0,
				entry.dreamTokens ?? null,
			);
		this.#db
			.prepare(
				`DELETE FROM dream_runs WHERE run_id NOT IN (
					SELECT run_id FROM dream_runs ORDER BY started_at_ms DESC LIMIT ?
				)`,
			)
			.run(MAX_RUN_RECORDS);
		return entry;
	}

	status(piWorkspace?: WorkspaceId): DreamStatus {
		const lastDreamRaw = this.#getMeta("last_dream_at_ms");
		const lastDreamAtMs = lastDreamRaw ? Number(lastDreamRaw) : null;
		const lastIdxRaw = this.#getMeta("last_indexed_at_ms");
		const lastIndexedAtMs = lastIdxRaw ? Number(lastIdxRaw) : null;
		const filesIndexed = Number(this.#getMeta("files_indexed") ?? "0") || 0;
		const chunksIndexed = Number(this.#getMeta("chunks_indexed") ?? "0") || 0;
		const autoDreamEnabled = this.#getMeta("auto_dream_enabled") !== "false";
		const autoDreamCron = this.#getMeta("auto_dream_cron") ?? "0 3 * * *";

		const pendingRow = this.#db
			.prepare("SELECT COUNT(*) AS cnt FROM dream_signals WHERE timestamp_ms > ?")
			.get(lastDreamAtMs ?? 0) as { cnt: number };

		const runRows = this.#db
			.prepare("SELECT * FROM dream_runs ORDER BY started_at_ms DESC LIMIT 15")
			.all() as unknown as RunRow[];

		return {
			...(piWorkspace !== undefined ? { piWorkspace } : {}),
			notesDir: this.#notesDir,
			autoDreamEnabled,
			autoDreamCron,
			synthesizer: this.synthesizer(),
			synthesizerUsage: this.synthesizerUsage(),
			filesIndexed,
			chunksIndexed,
			pendingSignals: Number(pendingRow?.cnt ?? 0),
			lastIndexedAtMs,
			lastDreamAtMs,
			recentRuns: runRows.map((r) => ({
				runId: r.run_id,
				trigger: r.trigger_kind === "scheduled" ? "scheduled" : "manual",
				daysWindow: r.days_window,
				status: r.status as DreamRunRecord["status"],
				signalsProcessed: r.signals_processed,
				filesIndexed: r.files_indexed,
				chunksIndexed: r.chunks_indexed,
				journalPath: r.journal_path,
				startedAtMs: r.started_at_ms,
				finishedAtMs: r.finished_at_ms,
				error: r.error,
				...(r.synthesized ? { synthesized: true } : {}),
				...(typeof r.dream_tokens === "number" && r.dream_tokens > 0 ? { dreamTokens: r.dream_tokens } : {}),
			})),
		};
	}
}
