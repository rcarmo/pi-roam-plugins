import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, person, testServer } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { DAY, recent, Tracker } from "../contract.ts";
import { collect, discover, overview } from "../github.ts";
import { due, Store } from "../store.ts";

const now = Date.parse("2026-12-26T12:00Z");
const settings = { enabled: true, start: 9, end: 17, repos: ["team/a"] };
const iso = (delta: number) => new Date(now + delta).toISOString();
const end = { hasNextPage: false, endCursor: null };
const next = { hasNextPage: true, endCursor: "next" };
const work = (number: number, age: number, state = "OPEN") => ({
	number,
	title: `Item ${number}`,
	state,
	createdAt: iso(-age),
	updatedAt: iso(-age),
});
const result = (stars = 34) => ({
	pushedAt: null,
	stargazerCount: stars,
	issues: { nodes: [work(1, 2), work(2, 20, "CLOSED"), work(3, DAY + 1)], pageInfo: end },
	pulls: { nodes: [work(4, DAY), work(5, 150, "MERGED")], pageInfo: end },
	stars: { edges: [{ starredAt: iso(-50) }, { starredAt: iso(-DAY) }], pageInfo: end },
});
const response = (repository: unknown) => JSON.stringify({ data: { repository } });

it("runs once per local clock hour, including overnight, and honours pause", () => {
	const at = (hour: number, minute = 0) => new Date(2026, 1, 1, hour, minute).getTime();
	assert.ok(due(settings, 0, at(9)));
	assert.ok(!due(settings, at(9), at(9, 59)));
	assert.ok(due(settings, at(9, 59), at(10)));
	assert.ok(!due(settings, 0, at(17)));
	for (const hour of [22, 23, 0, 5]) assert.ok(due({ ...settings, start: 22, end: 6 }, 0, at(hour)));
	assert.ok(!due({ ...settings, start: 22, end: 6 }, 0, at(6)));
	assert.ok(due({ ...settings, end: 9 }, 0, at(6)));
	assert.ok(!due({ ...settings, enabled: false }, 0, at(10)));
	assert.ok(!due({ ...settings, repos: [] }, 0, at(10)));
});
it("discovers accessible repos, validates names and pages independent connections", async () => {
	assert.deepEqual(
		await discover(async (args) => {
			assert.ok(args.includes("--paginate"));
			return "team/b\nteam/a\nteam/b\n--help\n";
		}),
		["team/a", "team/b"],
	);
	let calls = 0;
	const row = await collect("team/a", now, undefined, undefined, async (args) => {
		if (!calls++) {
			const data = result();
			return response({ ...data, issues: { ...data.issues, pageInfo: next } });
		}
		assert.ok(args.includes("getPulls=false") && args.includes("getStars=false") && args.includes("issues=next"));
		return response({ issues: { nodes: [work(3, DAY + 1), work(6, 35 * DAY)], pageInfo: next } });
	});
	assert.equal(calls, 2);
	assert.equal(row.partial, false);
	assert.equal(row.days.length, 30);
	assert.equal(row.days[0]?.stars, 32);
	assert.equal(row.days.at(-2)?.stars, 33);
	assert.equal(row.days.at(-1)?.stars, 34);
	assert.equal(row.days.at(-1)?.issues, 2);
	assert.equal(row.days.at(-1)?.pulls, 1);
	assert.equal(row.days.at(-2)?.issues, 1);
	const quiet = { ...row, name: "team/quiet", active: now - DAY - 1 };
	const active = recent([overview(quiet, now), overview(row, now)], now);
	assert.equal(active.length, 1);
	assert.deepEqual(
		active[0]?.items.map((item) => item.number),
		[1, 4],
	);
	assert.deepEqual(
		recent([overview(row, now)], now + 1)[0]?.items.map((item) => item.number),
		[1],
	);
	assert.equal(recent([overview(row, now)], now + DAY).length, 0);
	const later = await collect(row.name, now + DAY, row, undefined, async () => response(result(30)));
	assert.equal(later.days.at(-2)?.stars, 34);
	assert.equal(later.days.at(-2)?.observed, true);
	assert.equal(later.active, now + DAY);
});
it("requires all pages to report public visibility and reconciles work when a private repository becomes public", async () => {
	const call = (visibility?: string) => async () => response({ ...result(), visibility });
	const privateRow = await collect("team/a", now, undefined, undefined, async () =>
		response({ ...result(), visibility: "PRIVATE", issues: { pageInfo: end, nodes: [work(9, 100)] } }),
	);
	assert.equal(overview(privateRow, now).public, false);
	assert.ok(privateRow.work.some((item) => item.number === 9));
	const publicRow = await collect("team/a", now + 1000, privateRow, undefined, call("PUBLIC"));
	assert.equal(overview(publicRow, now).public, true);
	assert.ok(!publicRow.work.some((item) => item.number === 9));
	assert.equal((await collect("team/a", now, publicRow, undefined, call())).public, false);
	assert.equal((await collect("team/a", now, publicRow, undefined, call("INTERNAL"))).public, false);
	let page = 0;
	const changed = await collect("team/a", now, undefined, undefined, async (args) => {
		assert.ok(args.some((arg) => arg.includes("stargazerCount visibility")));
		const data = result();
		return response({
			...data,
			visibility: ++page === 1 ? "PUBLIC" : "PRIVATE",
			issues: { ...data.issues, pageInfo: page === 1 ? next : end },
		});
	});
	assert.equal(page, 2);
	assert.equal(changed.public, false);
});
it("keeps missing values distinct from zero after a pagination limit", async () => {
	const row = await collect("team/a", now, undefined, undefined, async () =>
		response({
			...result(),
			stars: { pageInfo: next, edges: [{ starredAt: iso(-DAY) }] },
			issues: { pageInfo: next, nodes: [work(1, DAY)] },
		}),
	);
	assert.equal(row.partial, true);
	assert.equal(row.days[0]?.stars, null);
	assert.equal(row.days[0]?.issues, null);
	assert.equal(row.days[0]?.pulls, 0);
	assert.equal(row.days.at(-1)?.stars, 34);
});
it("persists only allowlisted rows, skips concurrent checks, retains failed samples and removes deselected data", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-store-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	let fail = false;
	const github = {
		discover: async () => ["team/a", "team/b"],
		collect: async (name: string, time: number) => {
			if (fail && name === "team/a") throw new Error("secret");
			return collect(name, time, undefined, undefined, async () => response({ ...result(), visibility: "PUBLIC" }));
		},
	};
	const store = new Store(dir, github, now);
	const repos = await store.discover();
	assert.throws(() => store.configure({ ...settings, repos: ["team/private"] }));
	store.configure({ ...settings, repos, enabled: false });
	assert.equal(await store.refresh(false), false);
	const pending = store.refresh(true, undefined, now);
	assert.equal(await store.refresh(true), false);
	await pending;
	assert.ok(store.state.rows.every((row) => row.public === true));
	const loaded = new Store(dir, github, now);
	assert.equal(loaded.state.rows.length, 2);
	assert.ok(
		loaded.state.rows.every((row) => row.public === undefined),
		"disk cache never authorises sharing",
	);
	fail = true;
	await loaded.refresh(true, undefined, now + 5000);
	assert.deepEqual(loaded.state.failed, ["team/a"]);
	assert.equal(loaded.state.rows[0]?.at, now);
	assert.equal(loaded.state.rows[1]?.at, now + 5000);
	const refresh = loaded.refresh(true, undefined, now + 6000);
	loaded.configure({ ...settings, repos: ["team/b"] });
	await refresh;
	assert.deepEqual(
		new Store(dir, github, now).state.rows.map((row) => row.name),
		["team/b"],
	);
	assert.deepEqual(loaded.state.failed, []);
});
it("resumes from disk, stops at the last successful poll and reconciles closed work", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-incremental-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	let listings = 0,
		calls = 0;
	const github = {
		discover: async () => {
			listings++;
			return settings.repos;
		},
		collect: ((name, at, old, signal) =>
			collect(name, at, old, signal, async () => {
				calls++;
				if (calls === 1)
					return response({
						...result(),
						issues: { nodes: [work(1, 100), work(8, DAY / 2), work(11, 7 * DAY)], pageInfo: end },
					});
				const closed = { ...work(1, 100, "CLOSED"), updatedAt: iso(1000) };
				return response({ ...result(), issues: { nodes: [closed, work(8, DAY / 2)], pageInfo: next } });
			})) as typeof collect,
	};
	const first = new Store(dir, github, now);
	await first.discover();
	await first.discover();
	assert.equal(listings, 1);
	await first.discover(undefined, true);
	assert.equal(listings, 2);
	first.configure(settings);
	await first.refresh(true, undefined, now);
	const store = new Store(dir, github, now + 1000);
	assert.equal(
		store.state.rows[0]?.items.some((i) => i.number === 1),
		true,
	);
	assert.ok(!JSON.stringify(store.state).includes("Item 11"));
	await store.refresh(true, undefined, now + 3600000);
	assert.equal(calls, 2);
	assert.equal(store.state.rows[0]?.days.at(-8)?.issues, 1);
	assert.equal(store.state.rows[0]?.days.at(-1)?.issues, 2);
	assert.deepEqual(
		store.state.rows[0]?.items.map((item) => item.number),
		[8],
	);
	assert.ok((await readFile(store.file, "utf8")).includes("Item 11"));
});
it("prunes cached activity on paused ticks and on restart without running gh", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-ttl-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	let checks = 0;
	const github = {
		discover: async () => settings.repos,
		collect: async (name: string, at: number) => {
			checks++;
			return collect(name, at, undefined, undefined, async () =>
				response({ ...result(), issues: { nodes: [work(8, 100), work(9, 29 * DAY)], pageInfo: end } }),
			);
		},
	};
	const store = new Store(dir, github, now);
	await store.discover();
	store.configure({ ...settings, enabled: false });
	await store.refresh(true, undefined, now);
	const cache = async () => JSON.parse(await readFile(store.file, "utf8")).cache;
	assert.equal((await cache())[0].days.length, 30);
	assert.ok((await readFile(store.file, "utf8")).includes("Item 9"));
	await store.refresh(false, undefined, now + DAY);
	assert.equal((await cache())[0].days.length, 29);
	assert.ok(!(await readFile(store.file, "utf8")).includes("Item 9"));
	assert.equal(new Store(dir, github, now + 30 * DAY).state.rows.length, 0);
	assert.deepEqual(await cache(), []);
	assert.equal(checks, 1);
});
it("serves an empty tracker to owners only without contacting gh", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-test-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	await stagePlugin(dir, "github");
	const server = await testServer({ plugins: [dir] }, context);
	try {
		const admin = await server.client(await owner(server, context), context);
		await admin.root(async (call) => {
			const ref = await call.get(Tracker, {});
			assert.equal(await ref.refresh({}, call), false);
			await assert.rejects(ref.configure(settings, call), /available/);
		}, context);
		const guest = await server.client(await person(server, { name: "Guest", in: [] }, context), context);
		await assert.rejects(
			guest.root((call) => call.get(Tracker, {}), context),
			/owner/i,
		);
	} finally {
		await server.close(context);
	}
});
