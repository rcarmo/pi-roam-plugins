import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { PersonId, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { nextSchedule, ScheduleStore } from "../schedule.server.ts";

const stamp = Date.UTC(2026, 11, 12, 12);
const minute = 60_000;
const thing = "fixture-repository" as ThingId;
const person = "fixture-person" as PersonId;
const workspace = "fixture-workspace" as WorkspaceId;
const settings = { thing, person, workspace, configRevision: 4, cron: "* * * * *", timezone: "UTC" };

test("durably claims a firing once, skips restart downtime, and never replays an interrupted claim", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "restic-schedule-test-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const db = join(root, "schedules.sqlite");
	const first = new ScheduleStore(db);
	try {
		const revision = first.save(settings, null, stamp);
		assert.throws(() => first.save(settings, null, stamp), /schedule changed/);
		assert.equal(first.status(thing)?.revision, revision);
		assert.equal(first.tick(stamp, stamp, false).claim, undefined);
		const due = first.tick(stamp + minute, stamp, false).claim!;
		assert.ok(due);
		assert.equal(first.tick(stamp + minute, stamp, false).claim, undefined);
		assert.equal(first.claimed(thing, "other workspace" as WorkspaceId, due.token), undefined);
		assert.equal(first.claimed(thing, workspace, due.token)?.person, person);
		assert.equal(first.begin(thing, workspace, due.token), true);
		assert.equal(first.begin(thing, workspace, due.token), false);
	} finally {
		first.close();
	}
	const restarted = new ScheduleStore(db);
	try {
		const now = stamp + 7 * minute;
		assert.deepEqual(restarted.interrupt(now), [thing]);
		assert.equal(restarted.status(thing)?.last?.outcome, "interrupted");
		assert.equal(restarted.tick(now, now, false).claim, undefined);
		assert.equal(restarted.status(thing)?.last?.outcome, "missed");
		assert.equal(restarted.status(thing)?.nextAt, now + minute);
		assert.deepEqual(restarted.interrupt(now), []);
		const due = restarted.tick(now + minute, now, false).claim!;
		assert.ok(due);
		restarted.finish(due, now + minute, "succeeded");
		assert.equal(restarted.status(thing)?.last?.outcome, "succeeded");
	} finally {
		restarted.close();
	}
});

test("skips a busy or late firing and bounds work per tick without building a queue", () => {
	const store = new ScheduleStore(":memory:");
	try {
		for (let i = 0; i < 36; i++) store.save({ ...settings, thing: `${thing}-${i}` as ThingId }, null, stamp);
		const due = store.tick(stamp + minute, stamp, true);
		assert.equal(due.touched.length, 16);
		assert.equal(due.claim, undefined);
		assert.equal(store.status(due.touched[0]!)?.last?.outcome, "busy");
		const late = store.tick(stamp + 10 * minute, stamp, false);
		assert.equal(late.claim, undefined);
		assert.equal(late.touched.length, 16);
		assert.equal(store.status(late.touched[0]!)?.last?.outcome, "missed");
	} finally {
		store.close();
	}
});

test("pause and denied authority prevent dispatch until a fresh authorization", () => {
	const store = new ScheduleStore(":memory:");
	try {
		const revision = store.save(settings, null, stamp);
		const pending = store.tick(stamp + minute, stamp, false).claim!;
		const paused = store.pause(thing, revision);
		assert.notEqual(revision, paused);
		assert.equal(store.claimed(thing, workspace, pending.token), undefined);
		assert.equal(store.begin(thing, workspace, pending.token), false);
		store.finish(pending, stamp + minute, "interrupted");
		assert.equal(store.status(thing)?.nextAt, null);
		store.save(settings, paused, stamp + minute);
		const blocked = store.tick(stamp + 2 * minute, stamp, false).claim!;
		store.finish(blocked, stamp + 2 * minute, "blocked");
		assert.equal(store.status(thing)?.last?.outcome, "blocked");
		assert.equal(store.status(thing)?.nextAt, null);
		assert.equal(store.tick(stamp + 3 * minute, stamp, false).claim, undefined);
		store.remove(thing);
		assert.equal(store.status(thing), null);
	} finally {
		store.close();
	}
});

test("rotates equally due repositories rather than always skipping the same one", () => {
	const store = new ScheduleStore(":memory:");
	try {
		const other = `${thing}-other` as ThingId;
		store.save(settings, null, stamp);
		store.save({ ...settings, thing: other }, null, stamp);
		const one = store.tick(stamp + minute, stamp, false).claim!;
		assert.equal(one.thing, thing);
		assert.equal(store.status(other)?.last?.outcome, "busy");
		store.finish(one, stamp + minute, "succeeded");
		const two = store.tick(stamp + 2 * minute, stamp, false).claim!;
		assert.equal(two.thing, other);
	} finally {
		store.close();
	}
});

test("requires valid cron and IANA zone settings", () => {
	assert.throws(() => nextSchedule("* * *", "UTC", stamp));
	assert.throws(() => nextSchedule("* * * * *", "not/a/zone", stamp), /timezone/);
	assert.throws(() => nextSchedule("* * * * *", "+01:00", stamp), /IANA timezone/);
	assert.equal(nextSchedule("0 8 * * *", "America/New_York", stamp), stamp + 60 * minute);
});

test("history keeps each attempt's original authorizer after a new person authorizes the schedule", () => {
	const store = new ScheduleStore(":memory:");
	try {
		const revision = store.save(settings, null, stamp);
		const claim = store.tick(stamp + minute, stamp, false).claim!;
		const secondPerson = "replacement-person" as PersonId;
		assert.throws(
			() => store.save({ ...settings, person: secondPerson }, revision, stamp + minute),
			/still finishing/,
		);
		store.finish(claim, stamp + minute, "succeeded");
		store.save({ ...settings, person: secondPerson }, revision, stamp + minute);
		const second = store.tick(stamp + 2 * minute, stamp, false).claim!;
		store.finish(second, stamp + 2 * minute, "succeeded");
		assert.deepEqual(
			store.audit(thing).map((attempt) => attempt.authorizer),
			[secondPerson, settings.person],
		);
	} finally {
		store.close();
	}
});

test("migrates unattributed scheduler history without assigning the current editor to old attempts", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "restic-legacy-schedule-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = join(root, "schedules.sqlite");
	const previous = new DatabaseSync(path);
	try {
		previous.exec("CREATE TABLE schedule_events(id INTEGER PRIMARY KEY, thing TEXT, at INTEGER, outcome TEXT)");
		previous.prepare("INSERT INTO schedule_events (thing, at, outcome) VALUES (?, ?, ?)").run(thing, stamp, "missed");
	} finally {
		previous.close();
	}
	const migrated = new ScheduleStore(path);
	try {
		migrated.save(settings, null, stamp);
		assert.deepEqual(migrated.audit(thing), [{ at: stamp, outcome: "missed", authorizer: null }]);
	} finally {
		migrated.close();
	}
});

test("journals a bounded rotation once and recovers pending apply as uncertain on restart", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "restic-rotation-journal-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = join(root, "schedules.sqlite");
	const approval = { host: "fixture-host", maxDeletes: 32 };
	const first = new ScheduleStore(path);
	try {
		first.save({ ...settings, rotation: approval }, null, stamp);
		const claim = first.tick(stamp + minute, stamp, false).claim!;
		assert.ok(first.begin(thing, workspace, claim.token));
		const saved = first.claimed(thing, workspace, claim.token)!;
		const ids = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(64, "0"));
		assert.ok(first.journalRotation(claim, saved, ids, person, stamp + 2 * minute));
		assert.equal(first.journalRotation(claim, saved, ids, person, stamp + 2 * minute), false);
		assert.equal(first.hasRotationJournal(thing, claim.token), true);
		assert.equal(first.journalRotation(claim, { ...saved, revision: "0".repeat(36) }, ids, person, stamp), false);
	} finally {
		first.close();
	}
	const restarted = new ScheduleStore(path);
	try {
		restarted.interrupt(stamp + 3 * minute);
		const status = restarted.status(thing)!;
		assert.equal(status.autoRotate, false);
		assert.match(status.rotationDisarmed ?? "", /interrupted/);
		const attempt = restarted.audit(thing).find((entry) => entry.outcome === "rotation-uncertain")!;
		assert.ok(attempt);
		assert.match(attempt.detail ?? "", /intended/);
		assert.equal(restarted.hasRotationJournal(thing), false);
		assert.deepEqual(restarted.interrupt(stamp + 4 * minute), []);
	} finally {
		restarted.close();
	}
});

test("migrates v4 boolean rotation to backup-only and requires a fresh reviewed scope", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "restic-v4-schedule-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = join(root, "schedules.sqlite");
	const legacy = new DatabaseSync(path);
	try {
		legacy.exec(`CREATE TABLE schedule (
			thing TEXT PRIMARY KEY, workspace TEXT NOT NULL, person TEXT NOT NULL, configRevision INTEGER NOT NULL,
			cron TEXT NOT NULL, timezone TEXT NOT NULL, revision TEXT NOT NULL, nextAt INTEGER,
			token TEXT UNIQUE, begun INTEGER NOT NULL DEFAULT 0, claimedAt INTEGER,
			autoRotate INTEGER NOT NULL DEFAULT 0, autoRotateBy TEXT
		);`);
		legacy
			.prepare(`INSERT INTO schedule VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, 1, ?)`)
			.run(thing, workspace, person, 4, "0 3 * * *", "UTC", "a".repeat(36), stamp, person);
	} finally {
		legacy.close();
	}
	const migrated = new ScheduleStore(path);
	try {
		assert.equal(migrated.status(thing)?.autoRotate, false);
		assert.match(migrated.status(thing)?.rotationDisarmed ?? "", /fresh reviewed host/);
		assert.equal(migrated.status(thing)?.nextAt, stamp, "backup-only cron is retained");
	} finally {
		migrated.close();
	}
});

test("disarming changes the schedule revision but retains the active claim for finish", () => {
	const store = new ScheduleStore(":memory:");
	try {
		const old = store.save({ ...settings, rotation: { host: "fixture-host", maxDeletes: 32 } }, null, stamp);
		const claim = store.tick(stamp + minute, stamp, false).claim!;
		assert.ok(store.begin(thing, workspace, claim.token));
		const revised = store.disarmRotation(thing, "unsafe rotation preview");
		assert.notEqual(old, revised);
		assert.equal(store.claimed(thing, workspace, claim.token)?.revision, revised);
		assert.throws(() => store.save(settings, old, stamp), /schedule changed/);
		store.finish(claim, stamp + minute, "succeeded");
		assert.equal(store.status(thing)?.running, false);
		assert.equal(store.status(thing)?.autoRotate, false);
		assert.equal(store.status(thing)?.rotationDisarmed, "unsafe rotation preview");
		assert.equal(store.status(thing)?.last?.outcome, "succeeded");
	} finally {
		store.close();
	}
});

test("automated rotation is a separate opt-in, off by default, with an audit detail", () => {
	const store = new ScheduleStore(":memory:");
	try {
		const revision = store.save(settings, null, stamp);
		assert.equal(store.status(thing)?.autoRotate, false);
		const claim = store.tick(stamp + minute, stamp, false).claim!;
		assert.equal(store.claimed(thing, workspace, claim.token)?.autoRotate, false);
		assert.equal(store.claimed(thing, workspace, claim.token)?.autoRotateBy, null);
		store.finish(claim, stamp + minute, "succeeded");

		const second = "rotation-editor" as PersonId;
		const opted = store.save(
			{ ...settings, person: second, rotation: { host: "fixture-host", maxDeletes: 32 } },
			revision,
			stamp + minute,
		);
		assert.equal(store.status(thing)?.autoRotate, true);
		const due = store.tick(stamp + 2 * minute, stamp, false).claim!;
		assert.equal(store.claimed(thing, workspace, due.token)?.autoRotate, true);
		assert.equal(store.claimed(thing, workspace, due.token)?.autoRotateBy, second);
		const removed = "a".repeat(64);
		assert.equal(
			store.journalRotation(due, store.claimed(thing, workspace, due.token)!, [removed], second, stamp + minute),
			true,
		);
		store.settleRotation(due, stamp + 2 * minute, "rotated", "automated rotation completed");
		store.finish(due, stamp + 2 * minute, "succeeded");
		assert.deepEqual(store.audit(thing)[0], {
			at: stamp + 2 * minute,
			outcome: "succeeded",
			authorizer: second,
		});
		assert.deepEqual(store.audit(thing)[1], {
			at: stamp + 2 * minute,
			outcome: "rotated",
			authorizer: second,
			detail: `intended ${removed}; automated rotation completed`,
		});

		// Saving again without the opt-in turns rotation back off.
		store.save({ ...settings, person: second }, opted, stamp + 2 * minute);
		assert.equal(store.status(thing)?.autoRotate, false);
		const third = store.tick(stamp + 3 * minute, stamp, false).claim!;
		assert.equal(store.claimed(thing, workspace, third.token)?.autoRotateBy, null);
	} finally {
		store.close();
	}
});
