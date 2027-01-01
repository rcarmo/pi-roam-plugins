import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PersonId, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { prepareCronSchedule } from "../../shared/cron/cron.ts";
import type { ScheduleAudit, ScheduleStatus } from "./contract.ts";

// One claim can start per tick; a second concurrent scheduled backup is never queued.
const BATCH = 16;
const LATE_MS = 60_000;

export type Schedule = {
	thing: ThingId;
	workspace: WorkspaceId;
	person: PersonId;
	configRevision: number;
	cron: string;
	timezone: string;
	revision: string;
	nextAt: number | null;
	/** Concrete reviewed rotation approval; absent means off. */
	autoRotate: boolean;
	autoRotateBy: PersonId | null;
	rotationHost: string | null;
	rotationMaxDeletes: number | null;
	rotationConfigRevision: number | null;
	rotationDisarmed: string | null;
};
export type RotationJournal = { thing: ThingId; token: string; ids: string[]; authorizer: PersonId; at: number };
export type Claim = { thing: ThingId; workspace: WorkspaceId; token: string };
type Outcome =
	| "missed"
	| "interrupted"
	| "busy"
	| "blocked"
	| "succeeded"
	| "failed"
	| "rotated"
	| "rotation-failed"
	| "rotation-uncertain";

export function nextSchedule(cron: string, timezone: string, now: number): number {
	if (/^[+-]/.test(timezone)) throw new Error("Use an IANA timezone name, not a UTC offset.");
	const schedule = prepareCronSchedule(cron, timezone);
	if ("impossible" in schedule) throw schedule.impossible;
	const next = schedule.nextAfter(now);
	if (next === null) throw new Error("This schedule has no future firing.");
	return next;
}

/** A separate per-Thing store. It contains no repository paths, credential tokens or subprocess output. */
export class ScheduleStore {
	readonly #db: DatabaseSync;
	constructor(path: string) {
		if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		this.#db = new DatabaseSync(path);
		try {
			this.#db.exec(`
				PRAGMA journal_mode = WAL;
				PRAGMA busy_timeout = 1000;
				PRAGMA foreign_keys = ON;
				CREATE TABLE IF NOT EXISTS schedule (
					thing TEXT PRIMARY KEY, workspace TEXT NOT NULL, person TEXT NOT NULL,
					configRevision INTEGER NOT NULL, cron TEXT NOT NULL, timezone TEXT NOT NULL,
					revision TEXT NOT NULL, nextAt INTEGER, token TEXT UNIQUE, begun INTEGER NOT NULL DEFAULT 0, claimedAt INTEGER,
					autoRotate INTEGER NOT NULL DEFAULT 0, autoRotateBy TEXT,
					rotationHost TEXT, rotationMaxDeletes INTEGER, rotationConfigRevision INTEGER,
					rotationDisarmed TEXT
				);
				CREATE INDEX IF NOT EXISTS schedule_due ON schedule(nextAt, thing) WHERE nextAt IS NOT NULL;
				CREATE TABLE IF NOT EXISTS schedule_events (
					id INTEGER PRIMARY KEY, thing TEXT NOT NULL REFERENCES schedule(thing) ON DELETE CASCADE,
					at INTEGER NOT NULL, outcome TEXT NOT NULL, authorizer TEXT, detail TEXT
				);
				CREATE INDEX IF NOT EXISTS schedule_history ON schedule_events(thing, id DESC);
				CREATE TABLE IF NOT EXISTS rotation_journal (
					thing TEXT PRIMARY KEY REFERENCES schedule(thing) ON DELETE CASCADE,
					token TEXT NOT NULL, scheduleRevision TEXT NOT NULL, configRevision INTEGER NOT NULL,
					authorizer TEXT NOT NULL, at INTEGER NOT NULL, ids TEXT NOT NULL
				);
			`);
			// Earlier scheduled history didn't record who authorized a firing. Leave those IDs unknown.
			this.#transaction(() => {
				const fields = this.#db.prepare("PRAGMA table_info(schedule_events)").all();
				if (!fields.some((column) => column.name === "authorizer")) {
					this.#db.exec("ALTER TABLE schedule_events ADD COLUMN authorizer TEXT");
				}
				if (!fields.some((column) => column.name === "detail")) {
					this.#db.exec("ALTER TABLE schedule_events ADD COLUMN detail TEXT");
				}
				// Automated rotation is a new opt-in; existing schedules start with it off.
				const scheduleFields = this.#db.prepare("PRAGMA table_info(schedule)").all();
				if (!scheduleFields.some((column) => column.name === "autoRotate")) {
					this.#db.exec("ALTER TABLE schedule ADD COLUMN autoRotate INTEGER NOT NULL DEFAULT 0");
				}
				if (!scheduleFields.some((column) => column.name === "autoRotateBy")) {
					this.#db.exec("ALTER TABLE schedule ADD COLUMN autoRotateBy TEXT");
				}
				const legacyRotation = !scheduleFields.some((field) => field.name === "rotationHost");
				for (const column of [
					["rotationHost", "TEXT"],
					["rotationMaxDeletes", "INTEGER"],
					["rotationConfigRevision", "INTEGER"],
					["rotationDisarmed", "TEXT"],
				] as const) {
					if (!scheduleFields.some((field) => field.name === column[0]))
						this.#db.exec(`ALTER TABLE schedule ADD COLUMN ${column[0]} ${column[1]}`);
				}
				// A v4 boolean cannot carry the reviewed host or cap. Preserve backup scheduling, disarm deletion once.
				if (legacyRotation)
					this.#db
						.prepare(`UPDATE schedule SET autoRotate=0, autoRotateBy=NULL, rotationHost=NULL,
						rotationMaxDeletes=NULL, rotationConfigRevision=NULL,
						rotationDisarmed=CASE WHEN autoRotate<>0 THEN ? ELSE rotationDisarmed END`)
						.run("Rotation needs a fresh reviewed host and deletion limit.");
			});
		} catch (error) {
			this.#db.close();
			throw error;
		}
	}

	#transaction<T>(run: () => T): T {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = run();
			this.#db.exec("COMMIT");
			return result;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#event(thing: ThingId, at: number, outcome: Outcome): void {
		// Snapshot the authorizer under the same transaction as the outcome, never at display time.
		this.#db
			.prepare(`INSERT INTO schedule_events (thing, at, outcome, authorizer)
			SELECT thing, ?, ?, person FROM schedule WHERE thing=?`)
			.run(at, outcome, thing);
		this.#db
			.prepare(`DELETE FROM schedule_events WHERE thing = ? AND id IN
			(SELECT id FROM schedule_events WHERE thing = ? ORDER BY id DESC LIMIT -1 OFFSET 20)`)
			.run(thing, thing);
	}

	status(thing: ThingId): ScheduleStatus | null {
		const row = this.#db
			.prepare(
				"SELECT cron, timezone, revision, nextAt, configRevision, token, autoRotate, rotationHost, rotationMaxDeletes, rotationDisarmed FROM schedule WHERE thing = ?",
			)
			.get(thing) as
			| (Pick<Schedule, "cron" | "timezone" | "revision" | "nextAt" | "configRevision"> & {
					token: string | null;
					autoRotate: number;
					rotationHost: string | null;
					rotationMaxDeletes: number | null;
					rotationDisarmed: string | null;
			  })
			| undefined;
		if (!row) return null;
		const { token, autoRotate, rotationHost, rotationMaxDeletes, rotationDisarmed, ...summary } = row;
		const last = this.#db
			.prepare("SELECT at, outcome FROM schedule_events WHERE thing = ? ORDER BY id DESC LIMIT 1")
			.get(thing) as { at: number; outcome: Outcome } | undefined;
		return {
			...summary,
			running: token !== null,
			autoRotate: autoRotate !== 0,
			...(rotationHost ? { rotationHost } : {}),
			...(rotationMaxDeletes !== null ? { rotationMaxDeletes } : {}),
			...(rotationDisarmed ? { rotationDisarmed } : {}),
			last: last ?? null,
		};
	}

	audit(thing: ThingId): ScheduleAudit {
		const rows = this.#db
			.prepare("SELECT at, outcome, authorizer, detail FROM schedule_events WHERE thing=? ORDER BY id DESC LIMIT 20")
			.all(thing) as unknown as ScheduleAudit;
		return rows.map(({ detail, ...row }) => ({ ...row, ...(detail ? { detail } : {}) }));
	}

	save(
		input: Omit<
			Schedule,
			| "revision"
			| "nextAt"
			| "autoRotate"
			| "autoRotateBy"
			| "rotationHost"
			| "rotationMaxDeletes"
			| "rotationConfigRevision"
			| "rotationDisarmed"
		> & { rotation?: { host: string; maxDeletes: number } },
		expected: string | null,
		now: number,
	): string {
		const next = nextSchedule(input.cron, input.timezone, now);
		const revision = randomUUID();
		this.#transaction(() => {
			const current = this.status(input.thing);
			if ((current?.revision ?? null) !== expected)
				throw new Error("The backup schedule changed. Reload Settings and review again.");
			if (current?.running)
				throw new Error("The scheduled backup is still finishing. Try again after it has settled.");
			const autoRotate = input.rotation !== undefined;
			if (autoRotate && (input.rotation!.host.length === 0 || input.rotation!.maxDeletes !== 32))
				throw new Error("Rotation needs a reviewed host and the fixed limit of 32 deletions.");
			this.#db
				.prepare(`INSERT INTO schedule (thing, workspace, person, configRevision, cron, timezone, revision, nextAt,
				autoRotate, autoRotateBy, rotationHost, rotationMaxDeletes, rotationConfigRevision, rotationDisarmed)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL) ON CONFLICT(thing) DO UPDATE SET workspace=excluded.workspace,
				person=excluded.person, configRevision=excluded.configRevision, cron=excluded.cron, timezone=excluded.timezone,
				revision=excluded.revision, nextAt=excluded.nextAt, token=NULL, begun=0,
				autoRotate=excluded.autoRotate, autoRotateBy=excluded.autoRotateBy, rotationHost=excluded.rotationHost,
				rotationMaxDeletes=excluded.rotationMaxDeletes, rotationConfigRevision=excluded.rotationConfigRevision,
				rotationDisarmed=NULL`)
				.run(
					input.thing,
					input.workspace,
					input.person,
					input.configRevision,
					input.cron,
					input.timezone,
					revision,
					next,
					autoRotate ? 1 : 0,
					autoRotate ? input.person : null,
					input.rotation?.host ?? null,
					input.rotation?.maxDeletes ?? null,
					autoRotate ? input.configRevision : null,
				);
		});
		return revision;
	}

	pause(thing: ThingId, expected: string): string {
		const revision = randomUUID();
		if (
			!this.#db
				.prepare("UPDATE schedule SET nextAt=NULL, revision=? WHERE thing=? AND revision=?")
				.run(revision, thing, expected).changes
		) {
			throw new Error("The backup schedule changed. Reload Settings and review again.");
		}
		return revision;
	}

	remove(thing: ThingId): void {
		this.#db.prepare("DELETE FROM schedule WHERE thing=?").run(thing);
	}

	/** The server dispatch passes an opaque claim only. Authorizer and workspace always come from storage. */
	claimed(thing: ThingId, workspace: WorkspaceId, token: string): Schedule | undefined {
		const row = this.#db
			.prepare("SELECT * FROM schedule WHERE thing=? AND workspace=? AND token=? AND nextAt IS NOT NULL")
			.get(thing, workspace, token) as (Omit<Schedule, "autoRotate"> & { autoRotate: number }) | undefined;
		return row ? { ...row, autoRotate: row.autoRotate !== 0 } : undefined;
	}

	disarmRotation(thing: ThingId, reason: string): string {
		const revision = randomUUID();
		this.#db
			.prepare(`UPDATE schedule SET autoRotate=0, autoRotateBy=NULL, rotationHost=NULL,
				rotationMaxDeletes=NULL, rotationConfigRevision=NULL, rotationDisarmed=?, revision=? WHERE thing=?`)
			.run(reason.slice(0, 512), revision, thing);
		return revision;
	}

	/** Journal exact IDs immediately before the destructive process starts, while the claim is still current. */
	journalRotation(claim: Claim, saved: Schedule, ids: readonly string[], authorizer: PersonId, at: number): boolean {
		if (!ids.length || ids.length > 32 || ids.some((id) => !/^[0-9a-f]{64}$/.test(id))) return false;
		return this.#transaction(() => {
			const current = this.claimed(claim.thing, claim.workspace, claim.token);
			if (
				!current?.autoRotate ||
				current.revision !== saved.revision ||
				current.configRevision !== saved.configRevision ||
				current.autoRotateBy !== authorizer ||
				!current.rotationHost ||
				current.rotationMaxDeletes !== 32 ||
				current.rotationConfigRevision !== saved.configRevision
			)
				return false;
			const existing = this.#db.prepare("SELECT 1 FROM rotation_journal WHERE thing=?").get(claim.thing);
			if (existing) return false;
			this.#db
				.prepare(`INSERT INTO rotation_journal (thing, token, scheduleRevision, configRevision, authorizer, at, ids)
				VALUES (?, ?, ?, ?, ?, ?, ?)`)
				.run(
					claim.thing,
					claim.token,
					saved.revision,
					saved.configRevision,
					authorizer,
					at,
					JSON.stringify([...ids].sort()),
				);
			return true;
		});
	}

	hasRotationJournal(thing: ThingId, token?: string): boolean {
		const row = this.#db.prepare("SELECT token FROM rotation_journal WHERE thing=?").get(thing) as
			| { token: string }
			| undefined;
		return !!row && (token === undefined || row.token === token);
	}

	/** Settle a journal and retain exact intended IDs. A failed apply is explicitly uncertain. */
	settleRotation(
		claim: Claim,
		now: number,
		outcome: "rotated" | "rotation-failed" | "rotation-uncertain",
		reason: string,
	): void {
		this.#transaction(() => {
			const journal = this.#db
				.prepare("SELECT token, authorizer, ids FROM rotation_journal WHERE thing=?")
				.get(claim.thing) as { token: string; authorizer: string; ids: string } | undefined;
			if (!journal || journal.token !== claim.token) throw new Error("Rotation journal changed before settlement.");
			const ids = JSON.parse(journal.ids) as string[];
			const detail = `intended ${ids.join(", ")}; ${reason}`.slice(0, 66_000);
			this.#db
				.prepare("INSERT INTO schedule_events (thing, at, outcome, authorizer, detail) VALUES (?, ?, ?, ?, ?)")
				.run(claim.thing, now, outcome, journal.authorizer, detail);
			this.#db.prepare("DELETE FROM rotation_journal WHERE thing=? AND token=?").run(claim.thing, claim.token);
			if (outcome !== "rotated") this.disarmRotation(claim.thing, reason);
			this.#db
				.prepare(`DELETE FROM schedule_events WHERE thing = ? AND id IN
					(SELECT id FROM schedule_events WHERE thing = ? ORDER BY id DESC LIMIT -1 OFFSET 20)`)
				.run(claim.thing, claim.thing);
		});
	}

	/** Record a pre-apply refusal, disarm rotation, and retain a visible reason. */
	refuseRotation(thing: ThingId, at: number, detail: string, authorizer: PersonId): void {
		this.#transaction(() => {
			this.#db
				.prepare(
					"INSERT INTO schedule_events (thing, at, outcome, authorizer, detail) VALUES (?, ?, 'rotation-failed', ?, ?)",
				)
				.run(thing, at, authorizer, detail.slice(0, 66_000));
			this.disarmRotation(thing, detail);
		});
	}

	begin(thing: ThingId, workspace: WorkspaceId, token: string): boolean {
		return (
			this.#db
				.prepare(`UPDATE schedule SET begun=1
			WHERE thing=? AND workspace=? AND token=? AND nextAt IS NOT NULL AND begun=0`)
				.run(thing, workspace, token).changes !== 0
		);
	}

	/** Reap in bounded batches. The caller must exclusively own the loop, including drain on reload. */
	interrupt(now: number): ThingId[] {
		return this.#transaction(() => {
			const pending = this.#db.prepare("SELECT thing, token, authorizer, ids FROM rotation_journal").all() as {
				thing: ThingId;
				token: string;
				authorizer: string;
				ids: string;
			}[];
			for (const journal of pending) {
				this.#db
					.prepare(
						"INSERT INTO schedule_events (thing, at, outcome, authorizer, detail) VALUES (?, ?, 'rotation-uncertain', ?, ?)",
					)
					.run(
						journal.thing,
						now,
						journal.authorizer,
						`intended ${((JSON.parse(journal.ids) as string[]) ?? []).join(", ")}; interrupted before reconciliation`.slice(
							0,
							66_000,
						),
					);
				this.#db
					.prepare("DELETE FROM rotation_journal WHERE thing=? AND token=?")
					.run(journal.thing, journal.token);
				this.disarmRotation(
					journal.thing,
					"Automated rotation was interrupted before a verified outcome. Review again.",
				);
			}
			const rows = this.#db.prepare("SELECT thing FROM schedule WHERE token IS NOT NULL LIMIT ?").all(BATCH) as {
				thing: ThingId;
			}[];
			for (const { thing } of rows) {
				this.#db.prepare("UPDATE schedule SET token=NULL, begun=0 WHERE thing=?").run(thing);
				this.#event(thing, now, "interrupted");
			}
			return rows.map(({ thing }) => thing);
		});
	}

	tick(now: number, startedAt: number, busy: boolean): { touched: ThingId[]; claim?: Claim } {
		return this.#transaction(() => {
			const rows = this.#db
				.prepare(
					"SELECT * FROM schedule WHERE nextAt IS NOT NULL AND nextAt<=? ORDER BY nextAt, claimedAt, thing LIMIT ?",
				)
				.all(now, BATCH) as unknown as (Schedule & { nextAt: number; token: string | null })[];
			let claim: Claim | undefined;
			for (const row of rows) {
				let next: number;
				try {
					next = nextSchedule(row.cron, row.timezone, now);
				} catch {
					this.#db.prepare("UPDATE schedule SET nextAt=NULL WHERE thing=?").run(row.thing);
					this.#event(row.thing, row.nextAt, "blocked");
					continue;
				}
				const missed = row.nextAt <= startedAt || now - row.nextAt >= LATE_MS;
				const blocked = busy || claim !== undefined || row.token !== null;
				const token = missed || blocked ? row.token : randomUUID();
				// With equal due times, favour the repository that has waited longest for a slot.
				this.#db
					.prepare("UPDATE schedule SET nextAt=?, token=?, claimedAt=coalesce(?, claimedAt) WHERE thing=?")
					.run(next, token, missed || blocked ? null : now, row.thing);
				if (missed || blocked) this.#event(row.thing, row.nextAt, missed ? "missed" : "busy");
				else if (token) claim = { thing: row.thing, workspace: row.workspace, token };
			}
			return { touched: rows.map(({ thing }) => thing), ...(claim ? { claim } : {}) };
		});
	}

	finish(claim: Claim, now: number, outcome: Exclude<Outcome, "missed" | "rotated" | "rotation-failed">): void {
		this.#transaction(() => {
			const next = outcome === "blocked" ? "nextAt=NULL," : "";
			if (
				this.#db
					.prepare(`UPDATE schedule SET ${next} token=NULL, begun=0 WHERE thing=? AND token=?`)
					.run(claim.thing, claim.token).changes
			) {
				this.#event(claim.thing, now, outcome);
			}
		});
	}

	close(): void {
		this.#db.close();
	}
}
