// Versioned SQLite WAL store for `rcarmo.scheduler` with atomic lease/fence claims and bounded run history.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	defaultSystemTimezone,
	isValidIanaTimezone,
	type MakeScheduledTaskInput,
	nextCronFireMs,
	parseClockHhMm,
	parseCronExpression,
	type QuietHours,
	type ScheduledTask,
	type ScheduledTaskRun,
	type ScheduleKind,
	type TaskRunStatus,
	type UpdateScheduledTaskInput,
} from "./contract.ts";

const MAX_RUN_HISTORY = 200;
const DEFAULT_LEASE_MS = 60_000;

interface TaskRow {
	id: string;
	name: string;
	session: string;
	conversation: string;
	kind: string;
	cron: string | null;
	run_at_ms: number | null;
	timezone: string;
	prompt: string;
	model_override_json: string | null;
	quiet_start: string | null;
	quiet_end: string | null;
	enabled: number;
	muted: number;
	lease_token: string | null;
	lease_until_ms: number | null;
	next_run_ms: number | null;
	last_run_ms: number | null;
	last_status: string | null;
	created_at_ms: number;
	updated_at_ms: number;
}

interface RunRow {
	run_id: string;
	task_id: string;
	task_name: string;
	session: string;
	trigger_kind: string;
	status: string;
	started_at_ms: number;
	finished_at_ms: number;
	error: string | null;
	request_id: string;
}

export interface ClaimedDueTask {
	readonly task: ScheduledTask;
	readonly leaseToken: string;
	readonly runId: string;
	readonly requestId: string;
}

function rowToTask(row: TaskRow): ScheduledTask {
	let modelOverride: ModelChoice | null = null;
	if (row.model_override_json) {
		try {
			modelOverride = JSON.parse(row.model_override_json) as ModelChoice;
		} catch {
			modelOverride = null;
		}
	}
	const quietHours: QuietHours | null =
		row.quiet_start && row.quiet_end ? { start: row.quiet_start, end: row.quiet_end } : null;
	return {
		id: row.id,
		name: row.name,
		session: row.session as SessionId,
		conversation: row.conversation as ConversationKey,
		kind: row.kind as ScheduleKind,
		cron: row.cron,
		runAtMs: row.run_at_ms,
		timezone: row.timezone,
		prompt: row.prompt,
		modelOverride,
		quietHours,
		enabled: row.enabled === 1,
		muted: row.muted === 1,
		nextRunMs: row.next_run_ms,
		lastRunMs: row.last_run_ms,
		lastStatus: (row.last_status as TaskRunStatus | null) ?? null,
		createdAtMs: row.created_at_ms,
		updatedAtMs: row.updated_at_ms,
	};
}

function rowToRun(row: RunRow): ScheduledTaskRun {
	return {
		runId: row.run_id,
		taskId: row.task_id,
		taskName: row.task_name,
		session: row.session as SessionId,
		trigger: row.trigger_kind === "manual" ? "manual" : "schedule",
		status: row.status as TaskRunStatus,
		startedAtMs: row.started_at_ms,
		finishedAtMs: row.finished_at_ms,
		error: row.error,
		requestId: row.request_id,
	};
}

function parseRunAtMs(runAt: string | undefined): number {
	if (!runAt) throw new Error("One-shot scheduled task requires an ISO timestamp (`runAt`).");
	const parsed = Date.parse(runAt);
	if (!Number.isFinite(parsed)) {
		throw new Error(`Invalid ISO timestamp for runAt: "${runAt}"`);
	}
	return Math.floor(parsed);
}

export class SchedulerStore {
	readonly #db: DatabaseSync;

	constructor(dbPath: string) {
		if (dbPath !== ":memory:") {
			mkdirSync(dirname(dbPath), { recursive: true });
		}
		this.#db = new DatabaseSync(dbPath);
		this.#db.exec("PRAGMA journal_mode = WAL;");
		this.#db.exec("PRAGMA busy_timeout = 5000;");
		this.#migrate();
	}

	#migrate(): void {
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS scheduler_meta (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
			INSERT OR IGNORE INTO scheduler_meta (key, value) VALUES ('schema_version', '1');

			CREATE TABLE IF NOT EXISTS scheduled_tasks (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				session TEXT NOT NULL,
				conversation TEXT NOT NULL,
				kind TEXT NOT NULL,
				cron TEXT,
				run_at_ms INTEGER,
				timezone TEXT NOT NULL,
				prompt TEXT NOT NULL,
				model_override_json TEXT,
				quiet_start TEXT,
				quiet_end TEXT,
				enabled INTEGER NOT NULL DEFAULT 1,
				muted INTEGER NOT NULL DEFAULT 0,
				lease_token TEXT,
				lease_until_ms INTEGER,
				next_run_ms INTEGER,
				last_run_ms INTEGER,
				last_status TEXT,
				created_at_ms INTEGER NOT NULL,
				updated_at_ms INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due ON scheduled_tasks (enabled, next_run_ms);
			CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_session ON scheduled_tasks (session);

			CREATE TABLE IF NOT EXISTS task_runs (
				run_id TEXT PRIMARY KEY,
				task_id TEXT NOT NULL,
				task_name TEXT NOT NULL,
				session TEXT NOT NULL,
				trigger_kind TEXT NOT NULL,
				status TEXT NOT NULL,
				started_at_ms INTEGER NOT NULL,
				finished_at_ms INTEGER NOT NULL,
				error TEXT,
				request_id TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_task_runs_started ON task_runs (started_at_ms DESC);
			CREATE INDEX IF NOT EXISTS idx_task_runs_task ON task_runs (task_id, started_at_ms DESC);
		`);
	}

	close(): void {
		this.#db.close();
	}

	getTask(id: string): ScheduledTask | null {
		const row = this.#db.prepare("SELECT * FROM scheduled_tasks WHERE id = ?").get(id) as TaskRow | undefined;
		return row ? rowToTask(row) : null;
	}

	listTasks(session?: SessionId): ScheduledTask[] {
		const rows = (session
			? this.#db.prepare("SELECT * FROM scheduled_tasks WHERE session = ? ORDER BY created_at_ms DESC").all(session)
			: this.#db.prepare("SELECT * FROM scheduled_tasks ORDER BY created_at_ms DESC").all()) as unknown as TaskRow[];
		return rows.map(rowToTask);
	}

	listRuns(opts?: { taskId?: string; session?: SessionId; limit?: number }): ScheduledTaskRun[] {
		const limit = Math.max(1, Math.min(MAX_RUN_HISTORY, opts?.limit ?? 40));
		let rows: RunRow[];
		if (opts?.taskId) {
			rows = this.#db
				.prepare("SELECT * FROM task_runs WHERE task_id = ? ORDER BY started_at_ms DESC LIMIT ?")
				.all(opts.taskId, limit) as unknown as RunRow[];
		} else if (opts?.session) {
			rows = this.#db
				.prepare("SELECT * FROM task_runs WHERE session = ? ORDER BY started_at_ms DESC LIMIT ?")
				.all(opts.session, limit) as unknown as RunRow[];
		} else {
			rows = this.#db
				.prepare("SELECT * FROM task_runs ORDER BY started_at_ms DESC LIMIT ?")
				.all(limit) as unknown as RunRow[];
		}
		return rows.map(rowToRun);
	}

	createTask(
		input: MakeScheduledTaskInput & { readonly session: SessionId; readonly conversation: ConversationKey },
		nowMs = Date.now(),
	): ScheduledTask {
		const timezone = input.timezone?.trim() || defaultSystemTimezone();
		if (!isValidIanaTimezone(timezone)) {
			throw new Error(`Invalid IANA timezone: "${timezone}"`);
		}
		if (input.quietHours) {
			parseClockHhMm(input.quietHours.start);
			parseClockHhMm(input.quietHours.end);
		}

		let cron: string | null = null;
		let runAtMs: number | null = null;
		let nextRunMs: number | null = null;
		const enabled = input.enabled !== false;
		const muted = input.muted === true;

		if (input.kind === "cron") {
			if (!input.cron?.trim()) throw new Error("Cron task requires a `cron` expression.");
			cron = input.cron.trim();
			parseCronExpression(cron);
			nextRunMs = enabled ? nextCronFireMs(cron, timezone, nowMs, input.quietHours ?? null) : null;
		} else {
			runAtMs = parseRunAtMs(input.runAt);
			nextRunMs = enabled ? runAtMs : null;
		}

		const id = uuidv7();
		this.#db
			.prepare(
				`INSERT INTO scheduled_tasks (
					id, name, session, conversation, kind, cron, run_at_ms, timezone, prompt,
					model_override_json, quiet_start, quiet_end, enabled, muted,
					lease_token, lease_until_ms, next_run_ms, last_run_ms, last_status,
					created_at_ms, updated_at_ms
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?, ?)`,
			)
			.run(
				id,
				input.name.trim(),
				input.session,
				input.conversation,
				input.kind,
				cron,
				runAtMs,
				timezone,
				input.prompt,
				input.modelOverride ? JSON.stringify(input.modelOverride) : null,
				input.quietHours?.start ?? null,
				input.quietHours?.end ?? null,
				enabled ? 1 : 0,
				muted ? 1 : 0,
				nextRunMs,
				nowMs,
				nowMs,
			);
		return this.getTask(id)!;
	}

	updateTask(input: UpdateScheduledTaskInput, nowMs = Date.now()): ScheduledTask {
		const existing = this.getTask(input.id);
		if (!existing) throw new Error(`Scheduled task "${input.id}" not found.`);

		const name = input.name !== undefined ? input.name.trim() : existing.name;
		const timezone = input.timezone !== undefined ? input.timezone.trim() : existing.timezone;
		if (!isValidIanaTimezone(timezone)) {
			throw new Error(`Invalid IANA timezone: "${timezone}"`);
		}

		const quietHours = input.quietHours !== undefined ? input.quietHours : existing.quietHours;
		if (quietHours) {
			parseClockHhMm(quietHours.start);
			parseClockHhMm(quietHours.end);
		}

		const prompt = input.prompt !== undefined ? input.prompt : existing.prompt;
		const modelOverride = input.modelOverride !== undefined ? input.modelOverride : existing.modelOverride;
		const enabled = input.enabled !== undefined ? input.enabled : existing.enabled;
		const muted = input.muted !== undefined ? input.muted : existing.muted;

		let cron = existing.cron;
		let runAtMs = existing.runAtMs;
		let nextRunMs: number | null = null;

		if (existing.kind === "cron") {
			if (input.cron !== undefined) cron = input.cron.trim();
			if (!cron) throw new Error("Cron task requires a `cron` expression.");
			parseCronExpression(cron);
			nextRunMs = enabled ? nextCronFireMs(cron, timezone, nowMs, quietHours) : null;
		} else {
			if (input.runAt !== undefined) runAtMs = parseRunAtMs(input.runAt);
			nextRunMs = enabled && runAtMs !== null ? runAtMs : null;
		}

		this.#db
			.prepare(
				`UPDATE scheduled_tasks SET
					name = ?, cron = ?, run_at_ms = ?, timezone = ?, prompt = ?,
					model_override_json = ?, quiet_start = ?, quiet_end = ?,
					enabled = ?, muted = ?, next_run_ms = ?, updated_at_ms = ?
				WHERE id = ?`,
			)
			.run(
				name,
				cron,
				runAtMs,
				timezone,
				prompt,
				modelOverride ? JSON.stringify(modelOverride) : null,
				quietHours?.start ?? null,
				quietHours?.end ?? null,
				enabled ? 1 : 0,
				muted ? 1 : 0,
				nextRunMs,
				nowMs,
				input.id,
			);

		return this.getTask(input.id)!;
	}

	setEnabled(id: string, enabled: boolean, nowMs = Date.now()): ScheduledTask {
		return this.updateTask({ id, enabled }, nowMs);
	}

	removeTask(id: string): boolean {
		const res = this.#db.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id);
		return Number(res.changes) > 0;
	}

	/**
	 * Atomically claims due tasks whose `next_run_ms <= nowMs` and whose lease is absent or expired.
	 * Advances `next_run_ms` (or disables `once` tasks) immediately inside the SQLite transaction so a
	 * mid-dispatch crash never double-fires uncertain external side effects on restart.
	 */
	claimDueTasks(nowMs = Date.now(), leaseMs = DEFAULT_LEASE_MS): ClaimedDueTask[] {
		this.#db.exec("BEGIN IMMEDIATE;");
		try {
			const dueRows = this.#db
				.prepare(
					`SELECT * FROM scheduled_tasks
					 WHERE enabled = 1
					   AND next_run_ms IS NOT NULL
					   AND next_run_ms <= ?
					   AND (lease_until_ms IS NULL OR lease_until_ms <= ?)
					 ORDER BY next_run_ms ASC
					 LIMIT 16`,
				)
				.all(nowMs, nowMs) as unknown as TaskRow[];

			const claimed: ClaimedDueTask[] = [];
			for (const row of dueRows) {
				const task = rowToTask(row);
				const leaseToken = uuidv7();
				const runId = uuidv7();
				const requestId = `rcarmo.scheduler:${runId}`;
				const nextRunMs =
					task.kind === "cron" && task.cron
						? nextCronFireMs(task.cron, task.timezone, nowMs, task.quietHours)
						: null;
				const nextEnabled = task.kind === "cron" ? 1 : 0;

				this.#db
					.prepare(
						`UPDATE scheduled_tasks SET
							lease_token = ?,
							lease_until_ms = ?,
							enabled = ?,
							next_run_ms = ?,
							updated_at_ms = ?
						WHERE id = ?`,
					)
					.run(leaseToken, nowMs + leaseMs, nextEnabled, nextRunMs, nowMs, task.id);

				claimed.push({
					task: this.getTask(task.id)!,
					leaseToken,
					runId,
					requestId,
				});
			}
			this.#db.exec("COMMIT;");
			return claimed;
		} catch (err) {
			try {
				this.#db.exec("ROLLBACK;");
			} catch {
				// Ignore rollback error.
			}
			throw err;
		}
	}

	completeRun(entry: {
		readonly runId: string;
		readonly taskId: string;
		readonly taskName: string;
		readonly session: SessionId;
		readonly trigger: "schedule" | "manual";
		readonly status: TaskRunStatus;
		readonly startedAtMs: number;
		readonly finishedAtMs: number;
		readonly error: string | null;
		readonly requestId: string;
		readonly leaseToken?: string | undefined;
	}): ScheduledTaskRun {
		this.#db.exec("BEGIN IMMEDIATE;");
		try {
			this.#db
				.prepare(
					`INSERT INTO task_runs (
						run_id, task_id, task_name, session, trigger_kind, status,
						started_at_ms, finished_at_ms, error, request_id
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					entry.runId,
					entry.taskId,
					entry.taskName,
					entry.session,
					entry.trigger,
					entry.status,
					entry.startedAtMs,
					entry.finishedAtMs,
					entry.error,
					entry.requestId,
				);

			this.#db
				.prepare(
					`UPDATE scheduled_tasks SET
						last_run_ms = ?,
						last_status = ?,
						lease_token = CASE WHEN lease_token = ? THEN NULL ELSE lease_token END,
						lease_until_ms = CASE WHEN lease_token = ? THEN NULL ELSE lease_until_ms END,
						updated_at_ms = ?
					WHERE id = ?`,
				)
				.run(
					entry.finishedAtMs,
					entry.status,
					entry.leaseToken ?? "",
					entry.leaseToken ?? "",
					entry.finishedAtMs,
					entry.taskId,
				);

			// Prune bounded run history (`MAX_RUN_HISTORY` total).
			this.#db
				.prepare(
					`DELETE FROM task_runs WHERE run_id NOT IN (
						SELECT run_id FROM task_runs ORDER BY started_at_ms DESC LIMIT ?
					)`,
				)
				.run(MAX_RUN_HISTORY);

			this.#db.exec("COMMIT;");
		} catch (err) {
			try {
				this.#db.exec("ROLLBACK;");
			} catch {
				// Ignore rollback error.
			}
			throw err;
		}

		return {
			runId: entry.runId,
			taskId: entry.taskId,
			taskName: entry.taskName,
			session: entry.session,
			trigger: entry.trigger,
			status: entry.status,
			startedAtMs: entry.startedAtMs,
			finishedAtMs: entry.finishedAtMs,
			error: entry.error,
			requestId: entry.requestId,
		};
	}
}
