// Derived SQLite FTS5 Markdown chunk index, fail-closed SHA-256 `source_stale` verifier,
// and 4-phase Dream consolidation engine (`Orient -> Signal -> Consolidate -> Prune & Index`).

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import type { DreamChunkCitation, DreamRunRecord, DreamStatus } from "./contract.ts";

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
		// Trim leading/trailing blank lines while adjusting 1-based line bounds accurately!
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
}

export class DreamIndexStore {
	readonly #db: DatabaseSync;
	#notesDir: string;

	constructor(dbPath: string, initialNotesDir: string) {
		if (dbPath !== ":memory:") {
			mkdirSync(dirname(dbPath), { recursive: true });
		}
		this.#notesDir = resolve(initialNotesDir);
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
				error TEXT
			);
			CREATE INDEX IF NOT EXISTS idx_dream_runs_started ON dream_runs (started_at_ms DESC);
		`);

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

	configure(opts: {
		readonly notesDir?: string;
		readonly autoDreamEnabled?: boolean;
		readonly autoDreamCron?: string;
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
	runDream(opts?: {
		readonly days?: number;
		readonly force?: boolean;
		readonly trigger?: "manual" | "scheduled";
		readonly nowMs?: number;
	}): { readonly run: DreamRunRecord; readonly status: DreamStatus } {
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

		// Phase 3: Consolidate — append durable synthesis into `notes/daily/YYYY-MM-DD.md` and refresh `notes/MEMORY.md`.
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

		const sectionLines: string[] = [`## Consolidation (${timeStr} UTC)`];
		if (bySession.size === 0) {
			sectionLines.push("", "- Manual consolidation checkpoint (no new session turn signals in window).");
		} else {
			sectionLines.push("");
			for (const [sess, items] of bySession) {
				const latest = items.slice(-3);
				sectionLines.push(
					`### Session \`${sess.slice(0, 8)}\` (${items.length} turn signal${items.length === 1 ? "" : "s"})`,
				);
				for (const item of latest) {
					sectionLines.push(`- ${item}`);
				}
				sectionLines.push("");
			}
		}
		writeFileSync(journalFull, `${headerIfNew}${sectionLines.join("\n").trimEnd()}\n`, "utf8");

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
		});

		return { run: recorded, status: this.status() };
	}

	#recordRun(entry: DreamRunRecord): DreamRunRecord {
		this.#db
			.prepare(
				`INSERT INTO dream_runs (
					run_id, trigger_kind, days_window, status, signals_processed,
					files_indexed, chunks_indexed, journal_path, started_at_ms, finished_at_ms, error
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

	status(): DreamStatus {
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
			notesDir: this.#notesDir,
			autoDreamEnabled,
			autoDreamCron,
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
			})),
		};
	}
}
