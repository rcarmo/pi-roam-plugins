import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import { ApiError, type Collected, type CommentTarget } from "../api.ts";
import { type BrowsePage, DAY, type Settings } from "../contract.ts";
import { type CommentAccess, due, rowFor, Store, type Vault } from "../store.ts";

const origin = "https://gitea.local";
const config: Settings = { repos: ["team/demo"], enabled: true, start: 0, end: 0 };
const seen = (now: number): Collected => ({
	repo: { name: "team/demo", public: true, description: "Fixture", website: "" },
	stars: 4,
	partial: false,
	code: { commits: { status: "no-branch" }, pushes: { status: "unavailable" } },
	items: [{ number: 7, pr: false, title: "Issue", updated: now - 100, created: now - 100 }],
});
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "gitea-store-"));
	const records = new Map<number, Uint8Array>();
	const vault: Vault = {
		async seal(bytes) {
			const id = records.size + 1;
			records.set(id, bytes.slice());
			return id as unknown as Sealed;
		},
		async unseal(id) {
			return records.get(id as unknown as number)!.slice();
		},
	};
	const now = Date.now();
	const remote = {
		account: async () => "alice",
		discover: async () => [seen(now).repo],
		collect: async (_name: string, at: number) => seen(at),
		write: async () => "team/demo",
		publicItem: async () => true,
		browse: async (_name: string, _query: unknown, _signal?: AbortSignal): Promise<BrowsePage> => ({
			repo: {
				name: "team/demo",
				visibility: "private" as const,
				archived: false,
				description: "Fixture",
				website: "",
			},
			items: [
				{
					number: 3,
					pr: true,
					title: "Older PR",
					created: now - 90 * DAY,
					updated: now - 80 * DAY,
					state: "merged" as const,
				},
			],
			page: 1,
			hasNext: false,
			total: 1,
		}),
		details: async (_name: string, _number: number, _pr: boolean, _signal?: AbortSignal) => ({
			description: "Fixture",
		}),
		diff: async () => "diff --git a/a b/a\n",
		validateCommentText: () => undefined,
		commentTarget: async (): Promise<import("../api.ts").CommentTarget> => {
			throw new Error("Unconfigured comment fixture");
		},
		postComment: async (
			_target: CommentTarget,
			_body: string,
			_allow: () => boolean,
		): Promise<import("../comments-contract.ts").CommentOutcome> => "refused",
	};
	const opens: [string, string][] = [];
	const make = () =>
		new Store(
			dir,
			(host, token) => {
				opens.push([host, token]);
				return remote;
			},
			now,
		);
	return { dir, remote, vault, now, make, opens, clean: () => rmSync(dir, { recursive: true, force: true }) };
}

it("uses local hourly schedule including overnight, and keeps missing daily data as gaps", () => {
	const at = (hours: number, minutes = 0) => new Date(2026, 6, 7, hours, minutes).getTime();
	const overnight = { ...config, start: 22, end: 6 };
	assert.ok(due(overnight, 0, at(23)));
	assert.ok(due(overnight, at(0, 5), at(1)));
	assert.ok(!due(overnight, at(0, 5), at(0, 20)));
	assert.ok(!due(overnight, 0, at(12)));
	const first = rowFor(at(23), seen(at(23)));
	const later = rowFor(at(23) + 2 * DAY, seen(at(23) + 2 * DAY), first);
	assert.equal(later.days.length, 30);
	assert.deepEqual(
		later.days.slice(-3).map((day) => day.stars),
		[4, null, 4],
	);
	assert.deepEqual(
		later.days.slice(-3).map((day) => day.issues),
		[0, 0, 1],
	);
	assert.ok(later.days.every((day) => day.pulls === 0));
	const partial = rowFor(at(23), { ...seen(at(23)), partial: true }, first);
	assert.ok(partial.days.every((day) => day.issues === null && day.pulls === null));
	const many = seen(at(23));
	many.items = Array.from({ length: 301 }, (_, i) => ({
		number: i + 1,
		pr: i % 2 === 0,
		title: "item",
		created: at(23),
		updated: at(23),
	}));
	const clipped = rowFor(at(23), many);
	assert.equal(clipped.clipped, true);
	assert.equal(clipped.items.length, 300);
	assert.equal(clipped.days.at(-1)?.issues, 150);
	assert.equal(clipped.days.at(-1)?.pulls, 151);
});

it("counts default-branch commits per UTC day and leaves an unread or clipped series as gaps", () => {
	const now = Date.parse("2026-07-07T12:00:00Z");
	const row = rowFor(now, { ...seen(now), commitTimes: [now - 60_000, now - 120_000, now - DAY, now - 40 * DAY] });
	assert.deepEqual(
		row.days.slice(-3).map((day) => day.commits),
		[0, 1, 2],
	);
	assert.ok(rowFor(now, { ...seen(now), commitTimes: [] }).days.every((day) => day.commits === 0));
	assert.ok(rowFor(now, seen(now), row).days.every((day) => day.commits === null));
});

it("seals credentials, scopes discovery to the connection, and never restores sharing eligibility from disk", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "fixture-secret", f.vault, "");
		assert.throws(
			() => store.configure(config, store.state.binding, store.state.settingsRevision),
			/Choose repositories/,
		);
		assert.deepEqual(await store.discover(f.vault), ["team/demo"]);
		store.configure(config, store.state.binding, store.state.settingsRevision);
		assert.equal(await store.refresh(true, f.vault, undefined, f.now), true);
		const { binding } = store.state;
		assert.equal(await store.checkPublic(binding, "team/demo", 7, false), true);
		assert.deepEqual(f.opens.at(-1), [origin, ""]);
		assert.doesNotMatch(readFileSync(store.file, "utf8"), /fixture-secret/);
		const restored = f.make();
		assert.equal(restored.state.rows[0]?.public, false);
		assert.equal(await restored.checkPublic(binding, "team/demo", 7, false), false);
		await restored.connect("https://other.local", "second-secret", f.vault, restored.state.binding);
		assert.deepEqual(restored.state.rows, []);
		assert.deepEqual(restored.state.settings.repos, []);
		await assert.rejects(
			() => restored.write(binding, { kind: "create", owner: "alice", name: "demo" }, f.vault),
			/connection changed/,
		);
		restored.disconnect();
		assert.equal(restored.state.origin, "");
		assert.doesNotMatch(readFileSync(store.file, "utf8"), /gitea\.local|other\.local|team\/demo/);
	} finally {
		f.clean();
	}
});

it("retains stale data on a transient failure, drops denied repositories, and surfaces rate limits", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, store.state.binding);
		await store.discover(f.vault);
		store.configure(config, store.state.binding, store.state.settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		f.remote.collect = async () => {
			throw new Error("transient response, not user-facing");
		};
		await store.refresh(true, f.vault, undefined, f.now + 6000);
		assert.deepEqual(store.state.failed, ["team/demo"]);
		assert.equal(store.state.rows[0]?.public, false);
		assert.equal(store.state.rows.length, 1);
		f.remote.collect = async () => {
			throw new ApiError("denied");
		};
		await store.refresh(true, f.vault, undefined, f.now + 12_000);
		assert.equal(store.state.rows.length, 0);
		f.remote.collect = async () => {
			throw new ApiError("rate", f.now + 120_000);
		};
		await store.refresh(true, f.vault, undefined, f.now + 18_000);
		assert.ok(store.state.rateUntil > f.now + 18_000);
		await assert.rejects(() => store.refresh(true, f.vault, undefined, f.now + 24_000), /rate limiting/);
	} finally {
		f.clean();
	}
});

it("rejects duplicate writes, never repeats a conflict, and invalidates an in-flight public check on reconnect", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, store.state.binding);
		await store.discover(f.vault);
		store.configure(config, store.state.binding, store.state.settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		const { binding } = store.state;
		const promise = Promise.withResolvers<string>();
		let writes = 0;
		f.remote.write = async () => {
			writes++;
			return promise.promise;
		};
		const change = { kind: "create", owner: "alice", name: "demo" } as const;
		const first = store.write(binding, change, f.vault);
		await assert.rejects(() => store.write(binding, change, f.vault), /current Gitea change/);
		promise.reject(new ApiError("conflict"));
		await assert.rejects(first, /conflict/);
		assert.equal(writes, 1);
		const check = Promise.withResolvers<boolean>();
		f.remote.publicItem = () => check.promise;
		const send = store.checkPublic(binding, "team/demo", 7, false);
		await store.connect("https://other.local", "token", f.vault, store.state.binding);
		check.resolve(true);
		assert.equal(await send, false);
	} finally {
		f.clean();
	}
});

it("refuses stale settings and stale edit baselines without sending a write", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, store.state.binding);
		await store.discover(f.vault);
		const { binding, settingsRevision } = store.state;
		store.configure(config, binding, settingsRevision);
		assert.throws(
			() => store.configure({ ...config, enabled: false }, binding, settingsRevision),
			/Settings changed/,
		);
		await store.refresh(true, f.vault, undefined, f.now);
		let writes = 0;
		f.remote.write = async () => {
			writes++;
			return "team/demo";
		};
		await assert.rejects(
			store.write(
				binding,
				{ kind: "edit", owner: "team", name: "demo", description: "new", expectedDescription: "stale" },
				f.vault,
			),
			/metadata changed/,
		);
		assert.equal(writes, 0);
		await store.write(
			binding,
			{ kind: "edit", owner: "team", name: "demo", description: "new", expectedDescription: "Fixture" },
			f.vault,
		);
		assert.equal(writes, 1);
		await assert.rejects(
			store.write(
				binding,
				{ kind: "edit", owner: "team", name: "demo", description: "other", expectedDescription: "Fixture" },
				f.vault,
			),
			/metadata changed/,
		);
		assert.equal(writes, 1);
	} finally {
		f.clean();
	}
});

it("normalizes repository identity across discovery, collection, edits and eviction", async () => {
	const f = fixture();
	try {
		const store = f.make();
		f.remote.discover = async () => [{ ...seen(f.now).repo, name: "Team/Demo" }];
		f.remote.collect = async (_name, at) => ({ ...seen(at), repo: { ...seen(at).repo, name: "Team/Demo" } });
		await store.connect(origin, "token", f.vault, store.state.binding);
		await store.discover(f.vault);
		const { binding, settingsRevision } = store.state;
		store.configure(config, binding, settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		await store.refresh(true, f.vault, undefined, f.now + 6000);
		assert.deepEqual(
			store.state.rows.map((row) => row.name),
			["team/demo"],
		);
		await store.write(
			binding,
			{ kind: "edit", owner: "TEAM", name: "DEMO", description: "new", expectedDescription: "Fixture" },
			f.vault,
		);
		assert.equal(store.state.rows[0]?.description, "new");
		f.remote.collect = async () => {
			throw new ApiError("denied");
		};
		await store.refresh(true, f.vault, undefined, f.now + 12000);
		assert.deepEqual(store.state.rows, []);
		assert.deepEqual(store.state.failed, ["team/demo"]);
	} finally {
		f.clean();
	}
});

it("rejects stale connect and prunes expired cache while paused", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		const stale = store.state.binding;
		await store.discover(f.vault);
		store.configure({ ...config, enabled: false }, stale, store.state.settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		store.housekeep(f.now + DAY + 1000);
		assert.deepEqual(JSON.parse(readFileSync(store.file, "utf8")).rows[0].items, []);
		store.housekeep(f.now + 31 * DAY);
		assert.deepEqual(JSON.parse(readFileSync(store.file, "utf8")).rows, []);
		await store.connect("https://other.local", "token", f.vault, stale);
		await assert.rejects(store.connect(origin, "token", f.vault, stale), /connection changed/);
		assert.equal(store.state.origin, "https://other.local");
	} finally {
		f.clean();
	}
});

it("propagates successful authenticated quota exhaustion to the store", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		const until = Date.now() + 60_000;
		Object.defineProperty(f.remote, "rateUntil", { value: until });
		await store.discover(f.vault);
		assert.equal(store.state.rateUntil, until);
		await assert.rejects(store.discover(f.vault, undefined, true), /rate limiting/);
	} finally {
		f.clean();
	}
});

it("ages scoped source activity without changing issue history or serving a stale item", async () => {
	const f = fixture();
	try {
		const store = f.make();
		const sha = "1".repeat(40);
		f.remote.collect = async () => ({
			...seen(f.now),
			items: [],
			code: { commits: { status: "ready", at: f.now }, pushes: { status: "ready", at: f.now } },
			commits: { branch: "main", rows: [{ sha, title: "Change", at: f.now - 200 }] },
			pushes: { rows: [{ id: 8, count: 2, branch: "fix/scroll", at: f.now - 50 }], limited: false },
			releases: [{ id: 1, tag: "v1", title: "Release", at: f.now - 100 }],
		});
		await store.connect(origin, "token", f.vault, "");
		await store.discover(f.vault);
		const { binding } = store.state;
		store.configure(config, binding, store.state.settingsRevision);
		assert.equal(await store.refresh(true, f.vault, undefined, f.now), true);
		assert.equal(store.state.rows[0]?.active, f.now - 50);
		assert.equal(store.state.rows[0]?.days.at(-1)?.issues, 0);
		assert.equal(await store.diff({ binding, repo: "TEAM/demo", commit: sha }, f.vault), "diff --git a/a b/a\n");
		await assert.rejects(store.diff({ binding, repo: "team/demo", commit: "2".repeat(40) }, f.vault), /current item/);
		store.housekeep(f.now + DAY);
		assert.deepEqual(store.state.rows[0]?.commits?.rows, []);
		assert.deepEqual(store.state.rows[0]?.releases, []);
		assert.deepEqual(store.state.rows[0]?.pushes?.rows, []);
		assert.equal(store.state.rows[0]?.days.length, 30);
		await assert.rejects(store.diff({ binding, repo: "team/demo", commit: sha }, f.vault), /current item/);
	} finally {
		f.clean();
	}
});

it("rechecks the tracked selection after late details, including untrack and connection replacement", async () => {
	const f = fixture();
	const result = Promise.withResolvers<{ description: string }>();
	const began = Promise.withResolvers<AbortSignal | undefined>();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		await store.discover(f.vault);
		const { binding } = store.state;
		store.configure(config, binding, store.state.settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		f.remote.details = async (repo, number, pr, signal) => {
			assert.deepEqual([repo, number, pr], ["team/demo", 7, false]);
			began.resolve(signal);
			return result.promise;
		};
		const picked = { binding, repo: "team/demo", number: 7, pr: false };
		await assert.rejects(store.details({ ...picked, pr: true }, f.vault), /current item/);
		const pending = assert.rejects(store.details(picked, f.vault), /selected Gitea item/);
		const signal = await began.promise;
		store.configure({ ...config, repos: [] }, binding, store.state.settingsRevision);
		await store.connect("https://other.local", "second", f.vault, binding);
		assert.equal(signal?.aborted, true);
		result.resolve({ description: "Not returned or cached" });
		await pending;
		assert.doesNotMatch(JSON.stringify(store.state) + readFileSync(store.file, "utf8"), /Not returned or cached/);
	} finally {
		result.resolve({ description: "Not returned or cached" });
		f.clean();
	}
});

it("runs a pre-push cache backfill once in an allowed window, even if a feed is missing", async () => {
	const f = fixture();
	try {
		const before = f.make();
		const at = new Date(f.now).setMinutes(10, 0, 0);
		await before.connect(origin, "synthetic-token", f.vault, "");
		await before.discover(f.vault);
		const { binding } = before.state;
		before.configure({ ...config, enabled: false }, binding, before.state.settingsRevision);
		assert.equal(await before.refresh(true, f.vault, undefined, at), true);
		before.close();
		// Simulate a 0.2.0 tracker file using only this test's throwaway cache.
		const old = JSON.parse(readFileSync(before.file, "utf8"));
		delete old.activityVersion;
		delete old.rows[0].code;
		writeFileSync(before.file, JSON.stringify(old));
		let count = 0;
		f.remote.collect = async (_repo, sample) => {
			count++;
			return { ...seen(sample), code: { commits: { status: "failed" }, pushes: { status: "unavailable" } } };
		};
		const upgraded = f.make();
		assert.equal(await upgraded.refresh(false, f.vault, undefined, at + 60_000), false);
		assert.equal(count, 0);
		assert.equal(Boolean(upgraded.state.rows[0]?.code), false);
		const h = new Date(at).getHours();
		upgraded.configure(
			{ ...config, start: (h + 1) % 24, end: (h + 2) % 24 },
			binding,
			upgraded.state.settingsRevision,
		);
		assert.equal(await upgraded.refresh(false, f.vault, undefined, at + 60_000), false);
		assert.equal(count, 0);
		upgraded.configure(config, binding, upgraded.state.settingsRevision);
		assert.equal(await upgraded.refresh(false, f.vault, undefined, at + 60_000), true);
		assert.equal(upgraded.state.rows[0]?.code?.pushes.status, "unavailable");
		assert.equal(count, 1);
		assert.equal(await upgraded.refresh(false, f.vault, undefined, at + 120_000), false);
		upgraded.close();
		const restarted = f.make();
		assert.equal(await restarted.refresh(false, f.vault, undefined, at + 180_000), false);
		assert.equal(count, 1);
		assert.equal(await restarted.refresh(false, f.vault, undefined, at + 3_600_000), true);
		assert.equal(count, 2);
	} finally {
		f.clean();
	}
});

it("keeps selected feed history on retryable failures and drops it when the feed refuses access", () => {
	const now = Date.now();
	const item = seen(now);
	const code = { commits: { status: "ready", at: now }, pushes: { status: "ready", at: now } } as const;
	const good = rowFor(now, {
		...item,
		code,
		commits: { branch: "main", rows: [{ sha: "1".repeat(40), title: "Old sample", at: now }] },
		pushes: { rows: [{ id: 2, branch: "main", at: now, count: 1 }], limited: false },
	});
	const stale = rowFor(
		now + 60_000,
		{ ...item, code: { commits: { status: "failed" }, pushes: { status: "failed" } } },
		good,
	);
	assert.deepEqual(stale.code, { commits: { status: "failed", at: now }, pushes: { status: "failed", at: now } });
	assert.deepEqual(stale.commits, good.commits);
	assert.deepEqual(stale.pushes, good.pushes);
	const denied = rowFor(
		now + 120_000,
		{ ...item, code: { commits: { status: "unavailable" }, pushes: { status: "unavailable" } } },
		stale,
	);
	assert.equal(denied.commits, undefined);
	assert.equal(denied.pushes, undefined);
	assert.deepEqual(denied.items, good.items);
	assert.equal(denied.days.at(-1)?.issues, good.days.at(-1)?.issues);
});

it("browses older items only in tracked repositories and inspects only items actually browsed", async () => {
	const f = fixture();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		await store.discover(f.vault);
		const { binding } = store.state;
		store.configure(config, binding, store.state.settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		const older = { binding, repo: "team/demo", number: 3, pr: true };
		// Neither details nor a pull diff opens for an arbitrary older number,
		// and browsing an untracked repository is refused before any request.
		await assert.rejects(store.details(older, f.vault), /current item/);
		await assert.rejects(store.diff({ binding, repo: "team/demo", pull: 3 }, f.vault), /current item/);
		await assert.rejects(
			store.browse({ binding, repo: "team/other", kind: "all", state: "all", page: 1 }, f.vault),
			/tracked repository to browse/,
		);
		await assert.rejects(
			store.browse({ binding: "stale", repo: "team/demo", kind: "all", state: "all", page: 1 }, f.vault),
			/connection changed/,
		);
		const page = await store.browse({ binding, repo: "TEAM/demo", kind: "pulls", state: "all", page: 1 }, f.vault);
		assert.equal(page.items[0]?.number, 3);
		// Browsing writes nothing to the tracker cache and grants no sharing:
		// the public check still only covers fresh, recent observations.
		assert.doesNotMatch(readFileSync(store.file, "utf8"), /Older PR/);
		assert.equal(await store.checkPublic(binding, "team/demo", 3, true), false);
		assert.deepEqual(await store.details(older, f.vault), { description: "Fixture" });
		assert.equal(await store.diff({ binding, repo: "team/demo", pull: 3 }, f.vault), "diff --git a/a b/a\n");
		// A wrong kind was never browsed, and untracking revokes inspection.
		await assert.rejects(store.details({ ...older, pr: false }, f.vault), /current item/);
		store.configure({ ...config, repos: [] }, binding, store.state.settingsRevision);
		await assert.rejects(store.details(older, f.vault), /current item/);
		await assert.rejects(
			store.browse({ binding, repo: "team/demo", kind: "all", state: "all", page: 1 }, f.vault),
			/tracked repository to browse/,
		);
	} finally {
		f.clean();
	}
});

it("discards a browse page that lands after the selection changes", async () => {
	const f = fixture();
	const result = Promise.withResolvers<Awaited<ReturnType<typeof f.remote.browse>>>();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		await store.discover(f.vault);
		const { binding } = store.state;
		store.configure(config, binding, store.state.settingsRevision);
		f.remote.browse = async () => result.promise;
		const pending = assert.rejects(
			store.browse({ binding, repo: "team/demo", kind: "all", state: "all", page: 1 }, f.vault),
			/Could not browse/,
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		store.configure({ ...config, repos: [] }, binding, store.state.settingsRevision);
		result.resolve({
			repo: { name: "team/demo", visibility: "private", archived: false, description: "Late", website: "" },
			items: [{ number: 3, pr: true, title: "Late page", created: f.now, updated: f.now, state: "merged" as const }],
			page: 1,
			hasNext: false,
			total: 1,
		});
		await pending;
		assert.doesNotMatch(JSON.stringify(store.state) + readFileSync(store.file, "utf8"), /Late page/);
	} finally {
		f.clean();
	}
});

it("revokes browsed identities and late page, details and diff reads when refresh loses access", async () => {
	const f = fixture();
	const started = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
	const release = Promise.withResolvers<void>();
	try {
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		await store.discover(f.vault);
		const { binding } = store.state;
		store.configure(config, binding, store.state.settingsRevision);
		await store.refresh(true, f.vault, undefined, f.now);
		const pick = { binding, repo: "TEAM/demo" };
		const query = { ...pick, kind: "all", state: "all", page: 1 } as const;
		const older = { ...pick, number: 3, pr: true };
		const diff = { ...pick, pull: 3 };
		const result = await store.browse(query, f.vault);
		const late = { ...result, items: result.items.map((row) => ({ ...row, number: 4, title: "Late history" })) };
		const collect = f.remote.collect;
		const revision = store.state.selectionRevision;
		let calls = 0;
		const delay = async <T>(index: number, value: T) => {
			calls++;
			started[index].resolve();
			await release.promise;
			return value;
		};
		f.remote.browse = async () => delay(0, late);
		f.remote.details = async () => delay(1, { description: "Late details" });
		f.remote.diff = async () => delay(2, "Late diff");
		const pending = Promise.all([
			assert.rejects(store.browse({ ...query, page: 2 }, f.vault), /Could not browse/),
			assert.rejects(store.details(older, f.vault), /Could not read/),
			assert.rejects(store.diff(diff, f.vault), /Could not read/),
		]);
		await Promise.all(started.map(({ promise }) => promise));
		f.remote.collect = async () => {
			throw new ApiError("denied");
		};
		await store.refresh(true, f.vault, undefined, f.now + 6000);
		assert.deepEqual(store.state.failed, ["team/demo"]);
		assert.ok(store.state.selectionRevision > revision);
		await assert.rejects(store.browse(query, f.vault), /tracked repository to browse/);
		await assert.rejects(store.details(older, f.vault), /current item/);
		await assert.rejects(store.diff(diff, f.vault), /current item/);
		assert.equal(calls, 3);

		// Even quick recovery cannot re-admit old identities or late replies.
		f.remote.collect = collect;
		await store.refresh(true, f.vault, undefined, f.now + 12_000);
		assert.deepEqual(store.state.failed, []);
		release.resolve();
		await pending;
		await assert.rejects(store.details(older, f.vault), /current item/);
		await assert.rejects(store.details({ ...older, number: 4 }, f.vault), /current item/);
		await assert.rejects(store.diff(diff, f.vault), /current item/);
		assert.equal(calls, 3);
		assert.doesNotMatch(
			JSON.stringify(store.state) + readFileSync(store.file, "utf8"),
			/Late history|Late details|Late diff/,
		);
		f.remote.browse = async () => result;
		await store.browse(query, f.vault);
		assert.deepEqual(await store.details(older, f.vault), { description: "Late details" });
	} finally {
		release.resolve();
		f.clean();
	}
});

it("expires older details and diff access after 15 minutes, including an in-flight reply", async (test) => {
	const f = fixture();
	try {
		let now = f.now;
		test.mock.method(Date, "now", () => now);
		const store = f.make();
		await store.connect(origin, "token", f.vault, "");
		await store.discover(f.vault);
		const { binding } = store.state;
		store.configure(config, binding, store.state.settingsRevision);
		const pick = { binding, repo: "team/demo" };
		const query = { ...pick, kind: "all", state: "all", page: 1 } as const;
		await store.browse(query, f.vault);
		const older = { ...pick, number: 3, pr: true };
		const diff = { ...pick, pull: 3 };
		now += 15 * 60_000 - 1;
		assert.deepEqual(await store.details(older, f.vault), { description: "Fixture" });
		const started = Promise.withResolvers<void>();
		const reply = Promise.withResolvers<string>();
		f.remote.diff = () => {
			started.resolve();
			return reply.promise;
		};
		const pending = assert.rejects(store.diff(diff, f.vault), /Could not read/);
		await started.promise;
		now++;
		reply.resolve("Late diff");
		await pending;
		await assert.rejects(store.details(older, f.vault), /current item/);
		await assert.rejects(store.diff(diff, f.vault), /current item/);
		await store.browse(query, f.vault);
		assert.deepEqual(await store.details(older, f.vault), { description: "Fixture" });
	} finally {
		f.clean();
	}
});

const session = "review-session" as SessionId;
const reviewer = "reviewer" as PersonId;
const comment = { repo: "team/demo", number: 7, pr: false, body: "  Exact <b>literal</b>\n\n" };
const commentTarget: CommentTarget = {
	origin,
	account: "alice",
	accountId: 1,
	repoId: 2,
	repo: comment.repo,
	repoPrivate: true,
	repoInternal: false,
	itemId: 3,
	number: comment.number,
	pr: false,
	title: "Issue fixture",
	state: "open",
	rawState: "open",
	updatedAt: "2026-12-10T00:00:00Z",
};
function authority(scope: SessionId = session, agent = "fixture-agent") {
	const end = new AbortController();
	let allowed = true;
	const access: CommentAccess = {
		session: scope,
		agent,
		label: "Fixture agent",
		signal: end.signal,
		allowed: () => allowed && !end.signal.aborted,
		fresh: async () => access.allowed(),
		close: () => end.abort(),
	};
	return {
		access,
		stop: () => end.abort(),
		deny: () => {
			allowed = false;
		},
	};
}
async function commentStore() {
	const f = fixture();
	const store = f.make();
	await store.connect(origin, "token", f.vault, "");
	await store.discover(f.vault);
	const { binding } = store.state;
	store.configure(config, binding, store.state.settingsRevision);
	const enqueue = async (access = authority().access) => {
		const scope = store.commentScope(comment);
		assert.ok(scope);
		await store.enqueueComment(comment, scope, access, f.vault);
		return store.pendingComments(session).at(-1)?.id ?? assert.fail("Proposal not queued");
	};
	const preview = (id: string, access = authority().access, person = reviewer) =>
		store.previewComment(id, person, access, f.vault);
	const approve = (ticket: string, person = reviewer) => store.approveComment(session, person, ticket, f.vault);
	f.remote.commentTarget = async () => commentTarget;
	return {
		...f,
		store,
		binding,
		enqueue,
		preview,
		approve,
		clean: () => {
			store.close();
			f.clean();
		},
	};
}

it("scopes reviews to the exact session, agent, person and generation; expires and cancels in memory", async (test) => {
	const f = await commentStore();
	try {
		let clock = Date.now();
		test.mock.method(Date, "now", () => clock);
		let posts = 0;
		f.remote.postComment = async () => {
			posts++;
			return "posted";
		};
		const worker = authority();
		const id = await f.enqueue(worker.access);
		assert.deepEqual(f.store.pendingComments("other-session" as SessionId), []);
		assert.equal(await f.preview(id, authority("other-session" as SessionId).access), null);
		assert.equal(await f.preview(id, authority(session, "new-agent-id").access), null);
		assert.equal(f.store.cancelComment("other-session" as SessionId, id), false);
		const first = await f.preview(id);
		assert.ok(first);
		assert.equal(await f.approve(first.ticket, "different-owner" as PersonId), "refused");
		assert.equal(f.store.cancelComment(session, id), true);
		assert.equal(await f.approve(first.ticket), "refused");
		assert.equal(worker.access.signal.aborted, true);
		const expired = await f.preview(await f.enqueue());
		assert.ok(expired);
		clock = expired.expires;
		assert.equal(await f.approve(expired.ticket), "refused");
		assert.deepEqual(f.store.pendingComments(session), []);
		const request = authority();
		const lost = await f.preview(await f.enqueue(request.access));
		assert.ok(lost);
		request.stop();
		assert.deepEqual(f.store.pendingComments(session), []);
		assert.equal(await f.approve(lost.ticket), "refused");
		const owner = authority();
		const lostOwner = await f.preview(await f.enqueue(), owner.access);
		assert.ok(lostOwner);
		owner.stop();
		assert.deepEqual(f.store.pendingComments(session), []);
		assert.equal(await f.approve(lostOwner.ticket), "refused");
		const selected = await f.preview(await f.enqueue());
		assert.ok(selected);
		const oldScope = f.store.commentScope(comment)!;
		f.store.configure(config, f.binding, f.store.state.settingsRevision);
		assert.deepEqual(f.store.pendingComments(session), []);
		assert.equal(await f.approve(selected.ticket), "refused");
		const staleWorker = authority();
		await f.store.enqueueComment(comment, oldScope, staleWorker.access, f.vault);
		assert.equal(staleWorker.access.signal.aborted, true);
		const reconnected = await f.preview(await f.enqueue());
		assert.ok(reconnected);
		await f.store.connect(origin, "replacement-token", f.vault, f.binding);
		assert.equal(await f.approve(reconnected.ticket), "refused");
		assert.equal(posts, 0);
		assert.doesNotMatch(readFileSync(f.store.file, "utf8"), /literal|fixture-agent/);
	} finally {
		f.clean();
	}
});

it("consumes competing tickets before waits and refuses identity changes, access loss and expiry at dispatch", async (test) => {
	const f = await commentStore();
	try {
		let clock = Date.now();
		test.mock.method(Date, "now", () => clock);
		for (const changed of [
			{ accountId: 22 },
			{ account: "other" },
			{ repoId: 23 },
			{ repo: "team/changed" },
			{ itemId: 24 },
			{ number: 8 },
			{ pr: true },
			{ title: "changed" },
			{ state: "closed" as const },
			{ updatedAt: "2026-12-11T00:00:00Z" },
		]) {
			f.remote.commentTarget = async () => commentTarget;
			const offer = await f.preview(await f.enqueue());
			assert.ok(offer);
			f.remote.commentTarget = async () => ({ ...commentTarget, ...changed });
			f.remote.postComment = async () => assert.fail("POST against changed target");
			assert.equal(await f.approve(offer.ticket), "refused");
		}
		f.remote.commentTarget = async () => commentTarget;
		const owner = authority();
		const id = await f.enqueue();
		const first = await f.preview(id, owner.access);
		const other = "another-reviewer" as PersonId;
		const second = await f.preview(id, authority().access, other);
		assert.ok(first && second);
		const began = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<CommentTarget>();
		f.remote.commentTarget = () => {
			began.resolve();
			return finish.promise;
		};
		const approving = f.approve(first.ticket);
		await began.promise;
		assert.deepEqual(f.store.pendingComments(session), []);
		assert.equal(await f.approve(second.ticket, other), "refused");
		assert.equal(await f.approve(first.ticket), "refused");
		assert.throws(() => f.store.disconnect(f.binding), /current Gitea change/);
		owner.deny();
		finish.resolve(commentTarget);
		assert.equal(await approving, "refused");

		f.remote.commentTarget = async () => commentTarget;
		const fresh = await f.preview(await f.enqueue());
		assert.ok(fresh);
		let attempted = 0;
		f.remote.postComment = async (_target, body, allow) => {
			assert.equal(body, comment.body);
			clock = fresh.expires;
			if (allow()) attempted++;
			return "refused";
		};
		assert.equal(await f.approve(fresh.ticket), "refused");
		assert.equal(attempted, 0);
	} finally {
		f.clean();
	}
});

it("does not retry or reopen a consumed proposal after an uncertain dispatch or a known denial", async () => {
	const f = await commentStore();
	try {
		for (const status of ["refused", "uncertain"] as const) {
			let posts = 0;
			f.remote.postComment = async (_target, body, allow) => {
				assert.equal(allow(), true);
				assert.equal(body, comment.body);
				posts++;
				return status;
			};
			const proposal = await f.preview(await f.enqueue());
			assert.ok(proposal);
			assert.equal(await f.approve(proposal.ticket), status);
			assert.equal(await f.approve(proposal.ticket), "refused");
			assert.equal(posts, 1);
		}
	} finally {
		f.clean();
	}
});

it("binds the exact visibility evidence to each single-use ticket, even when the displayed label is unchanged", async () => {
	const f = await commentStore();
	try {
		const cases = [
			[true, false, "private", false, false],
			[false, true, "internal", false, null],
			[false, null, "unknown", false, false],
			[false, false, "public", false, null],
			[true, null, "private", true, false],
			[true, true, "private-internal", true, false],
		] as const;
		f.remote.postComment = async () => assert.fail("POST against changed repository visibility");
		for (const [repoPrivate, repoInternal, visibility, nextPrivate, nextInternal] of cases) {
			const before = { ...commentTarget, repoPrivate, repoInternal };
			f.remote.commentTarget = async () => before;
			const offer = await f.preview(await f.enqueue());
			assert.ok(offer);
			assert.equal(offer.visibility, visibility);
			f.remote.commentTarget = async () => ({ ...before, repoPrivate: nextPrivate, repoInternal: nextInternal });
			assert.equal(await f.approve(offer.ticket), "refused");
			f.remote.commentTarget = async () => before;
			assert.equal(
				await f.approve(offer.ticket),
				"refused",
				"restoring visibility cannot revive a consumed proposal",
			);
		}
	} finally {
		f.clean();
	}
});

it("keeps the approved body, title and visibility independent of mutable preview data and preflight objects", async () => {
	const f = await commentStore();
	try {
		const source = { ...commentTarget };
		f.remote.commentTarget = async () => source;
		const offer = await f.preview(await f.enqueue());
		assert.ok(offer);
		const ticket = offer.ticket;
		offer.visibility = "public";
		offer.body = "A substituted body";
		offer.title = "A substituted title";
		f.remote.postComment = async (target, body, allowed) => {
			assert.equal(allowed(), true);
			assert.equal(body, comment.body);
			assert.equal(target.title, commentTarget.title);
			assert.equal(target.repoPrivate, true);
			return "posted";
		};
		assert.equal(await f.approve(ticket), "posted");

		const next = await f.preview(await f.enqueue());
		assert.ok(next);
		source.repoPrivate = false;
		assert.equal(next.visibility, "private");
		f.remote.postComment = async () => assert.fail("The ticket must not follow mutation of the preflight object");
		assert.equal(await f.approve(next.ticket), "refused");
	} finally {
		f.clean();
	}
});
