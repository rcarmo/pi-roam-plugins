import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { previewCacheKey, SqlitePreviewCache } from "../preview-cache.ts";

const DAY = 86_400_000;
const MISS_TTL = 300_000;
const TIMER_MAX = 2_147_483_647;
const IMAGE = { title: "Thumbnail", description: "Résumé", image: `data:image/png;base64,${"a".repeat(9000)}` };
const key = (part: string) => previewCacheKey("owner", new URL(`https://example.org/${part}`));

function cacheFile(test: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "powertoys-preview-cache-"));
	test.after(() => rmSync(root, { recursive: true, force: true }));
	return join(root, "private", "v1.sqlite");
}

function counts(db: DatabaseSync) {
	return ["preview_entries", "preview_payloads"].map(
		(table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count,
	);
}

it("stores only hashed lookup keys in a private database, restores previews and removes overdue payloads at open", (test) => {
	const file = cacheFile(test);
	const person = "person-fixture-id";
	const url = new URL("https://example.org/private-fixture?q=distinctive");
	const id = previewCacheKey(person, url);
	const miss = key("miss");
	let time = 0;
	const now = () => time;
	const store = new SqlitePreviewCache(file, now);
	try {
		assert.match(id, /^[0-9a-f]{64}$/);
		assert.notEqual(id, previewCacheKey(`${person}2`, url));
		store.put(id, IMAGE);
		store.put(miss, null);
		assert.equal(store.get(miss), null);
	} finally {
		store.close();
	}
	if (process.platform !== "win32") {
		assert.equal(statSync(dirname(file)).mode & 0o077, 0);
		assert.equal(statSync(file).mode & 0o077, 0);
	}
	const bytes = readFileSync(file);
	assert.ok(bytes.includes(id));
	for (const raw of [person, url.href, url.pathname, url.search]) assert.ok(!bytes.includes(raw));

	time = 29 * DAY;
	const reopened = new SqlitePreviewCache(file, now);
	try {
		using db = new DatabaseSync(file, { readOnly: true });
		assert.deepEqual(counts(db), [1, 1], "expired misses and their payloads are gone before the first read");
		assert.deepEqual(reopened.get(id), IMAGE);
		assert.equal(reopened.get(miss), undefined);
		time = 30 * DAY;
		assert.equal(reopened.get(id), undefined, "touches do not renew the original TTL");
	} finally {
		reopened.close();
	}
	const empty = new SqlitePreviewCache(file, now);
	try {
		using db = new DatabaseSync(file, { readOnly: true });
		assert.deepEqual(counts(db), [0, 0]);
	} finally {
		empty.close();
	}
});

it("starts an empty versioned cache and leaves other database files untouched", (test) => {
	const file = cacheFile(test);
	const olderFile = join(dirname(file), "v0.sqlite");
	const older = new SqlitePreviewCache(olderFile);
	try {
		older.put(key("old"), IMAGE);
	} finally {
		older.close();
	}
	const before = readFileSync(olderFile);
	const current = new SqlitePreviewCache(file);
	try {
		assert.equal(current.get(key("old")), undefined);
	} finally {
		current.close();
	}
	assert.ok(before.equals(readFileSync(olderFile)));
});

it("retires pre-tooltip previews once in the same database and keeps new payloads across restarts", (test) => {
	const file = cacheFile(test);
	const original = new SqlitePreviewCache(file);
	const hit = key("image");
	const miss = key("miss");
	try {
		original.put(hit, IMAGE);
		original.put(miss, null);
	} finally {
		original.close();
	}
	using db = new DatabaseSync(file);
	const payloadVersion = () => db.prepare("PRAGMA user_version").get()?.user_version;
	// 0.7.9 used these same tables without a payload revision and saved no original image metadata.
	db.exec(`PRAGMA user_version = 0;
		CREATE TRIGGER reject_cleanup AFTER DELETE ON preview_entries
		BEGIN SELECT RAISE(FAIL, 'test migration failure'); END`);
	assert.throws(() => new SqlitePreviewCache(file), /test migration failure/);
	assert.deepEqual(counts(db), [2, 2]);
	assert.equal(payloadVersion(), 0, "an interrupted upgrade must be retryable");
	db.exec("DROP TRIGGER reject_cleanup");

	const upgraded = new SqlitePreviewCache(file);
	const fresh = {
		...IMAGE,
		title: "A longer title ".repeat(12),
		imageMetadata: { mime: "image/jpeg" as const, width: 480, height: 252, bytes: 42_093 },
	};
	try {
		assert.equal(payloadVersion(), 1);
		assert.deepEqual(counts(db), [0, 0], "discard stale hits, misses and their JSON payloads together");
		assert.equal(upgraded.get(hit), undefined);
		assert.equal(upgraded.get(miss), undefined);
		upgraded.put(hit, fresh);
	} finally {
		upgraded.close();
	}
	const reopened = new SqlitePreviewCache(file);
	try {
		assert.equal(payloadVersion(), 1);
		assert.deepEqual(reopened.get(hit), fresh);
		assert.deepEqual(counts(db), [1, 1]);
		assert.deepEqual(readdirSync(dirname(file)), ["v1.sqlite"]);
	} finally {
		reopened.close();
	}
});

it("evicts the least recently used entry, including its payload, without rewriting a hit's image", (test) => {
	const file = cacheFile(test);
	const store = new SqlitePreviewCache(file, Date.now, 2);
	try {
		using db = new DatabaseSync(file);
		store.put(key("oldest"), IMAGE);
		store.put(key("middle"), IMAGE);
		db.exec(`CREATE TRIGGER no_payload_update BEFORE UPDATE ON preview_payloads
			BEGIN SELECT RAISE(FAIL, 'do not rewrite images on hit'); END`);
		assert.deepEqual(store.get(key("oldest")), IMAGE);
		store.put(key("latest"), IMAGE);
		assert.equal(store.get(key("middle")), undefined);
		assert.deepEqual(counts(db), [2, 2]);
		assert.deepEqual(store.get(key("oldest")), IMAGE);
	} finally {
		store.close();
	}
});

it("caps the total stored bytes and skips a single oversized entry without evicting smaller ones", (test) => {
	const file = cacheFile(test);
	const cap = Buffer.byteLength(JSON.stringify(IMAGE)) + Buffer.byteLength(key("one"));
	const store = new SqlitePreviewCache(file, Date.now, 128, cap);
	try {
		using db = new DatabaseSync(file, { readOnly: true });
		store.put(key("one"), IMAGE);
		store.put(key("oversized"), { ...IMAGE, image: `${IMAGE.image}a` });
		assert.deepEqual(store.get(key("one")), IMAGE);
		assert.equal(store.get(key("oversized")), undefined);
		store.put(key("two"), IMAGE);
		assert.equal(store.get(key("one")), undefined);
		assert.deepEqual(store.get(key("two")), IMAGE);
		assert.deepEqual(counts(db), [1, 1]);
	} finally {
		store.close();
	}
});

it("prunes payloads while idle, re-arms past the maximum timer delay and clears the timer at close", (test) => {
	test.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
	const schedule = test.mock.method(globalThis, "setTimeout");
	const cancel = test.mock.method(globalThis, "clearTimeout");
	const file = cacheFile(test);
	const store = new SqlitePreviewCache(file);
	try {
		using db = new DatabaseSync(file, { readOnly: true });
		store.put(key("image"), IMAGE);
		store.put(key("miss"), null);
		test.mock.timers.tick(MISS_TTL - 1);
		assert.deepEqual(counts(db), [2, 2]);
		test.mock.timers.tick(1);
		assert.deepEqual(counts(db), [1, 1]);
		test.mock.timers.tick(TIMER_MAX);
		assert.deepEqual(counts(db), [1, 1]);
		test.mock.timers.tick(30 * DAY - MISS_TTL - TIMER_MAX);
		assert.deepEqual(counts(db), [0, 0]);
		store.put(key("queued at close"), null);
	} finally {
		store.close();
	}
	assert.ok(schedule.mock.calls.length > 3, "expiry should schedule additional wake-ups");
	assert.equal(cancel.mock.calls.at(-1)?.arguments[0], schedule.mock.calls.at(-1)?.result);
	const scheduled = schedule.mock.calls.length;
	test.mock.timers.tick(MISS_TTL);
	assert.equal(schedule.mock.calls.length, scheduled, "the closed timer should not wake or retry");
});
