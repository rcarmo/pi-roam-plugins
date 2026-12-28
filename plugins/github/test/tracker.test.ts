import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, person, testServer } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { api, type Cli } from "../api.ts";
import { DAY, recent, Tracker } from "../contract.ts";
import { type CachedRepo, collect, discover, overview } from "../github.ts";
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
const response = (repository: unknown) => JSON.stringify({ data: { r0: repository } });
async function single(at: number, previous: CachedRepo | undefined, cli: Cli) {
	const rows = await collect(new Set(["team/a"]), at, new Map(previous ? [[previous.name, previous]] : []), cli);
	assert.equal(rows.size, 1);
	return rows.get("team/a")!;
}
const withListing =
	(names: string[], graphql: Cli): Cli =>
	(args, signal) =>
		args[0] === "graphql" ? graphql(args, signal) : Promise.resolve(names.join("\n"));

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
	const row = await single(now, undefined, async (args) => {
		if (!calls++) {
			const data = result();
			return response({ ...data, issues: { ...data.issues, pageInfo: next } });
		}
		assert.ok(args.includes("issues0=next"));
		assert.doesNotMatch(args.join(" "), /pullRequests|stargazers/);
		return response({ ...result(), issues: { nodes: [work(3, DAY + 1), work(6, 35 * DAY)], pageInfo: next } });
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
	const later = await single(now + DAY, row, async () => response(result(30)));
	assert.equal(later.days.at(-2)?.stars, 34);
	assert.equal(later.days.at(-2)?.observed, true);
	assert.equal(later.active, now + DAY);
});
it("requires all pages to report public visibility and reconciles work when a private repository becomes public", async () => {
	const call = (visibility?: string) => async () => response({ ...result(), visibility });
	const privateRow = await single(now, undefined, async () =>
		response({ ...result(), visibility: "PRIVATE", issues: { pageInfo: end, nodes: [work(9, 100)] } }),
	);
	assert.equal(overview(privateRow, now).public, false);
	assert.ok(privateRow.work.some((item) => item.number === 9));
	const publicRow = await single(now + 1000, privateRow, call("PUBLIC"));
	assert.equal(overview(publicRow, now).public, true);
	assert.ok(!publicRow.work.some((item) => item.number === 9));
	assert.equal((await single(now, publicRow, call())).public, false);
	assert.equal((await single(now, publicRow, call("INTERNAL"))).public, false);
	let page = 0;
	const changed = await single(now, undefined, async (args) => {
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
	const row = await single(now, undefined, async () =>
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
	const github = withListing(["team/a", "team/b"], async () => {
		const good = { ...result(), visibility: "PUBLIC" };
		return JSON.stringify({ data: { r0: fail ? null : good, r1: good } });
	});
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
	const refresh = loaded.refresh(true, undefined, now + 11000);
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
	const github: Cli = async (args) => {
		if (args[0] !== "graphql") {
			listings++;
			return settings.repos.join("\n");
		}
		calls++;
		if (calls === 1)
			return response({
				...result(),
				issues: { nodes: [work(1, 100), work(8, DAY / 2), work(11, 7 * DAY)], pageInfo: end },
			});
		const closed = { ...work(1, 100, "CLOSED"), updatedAt: iso(1000) };
		return response({ ...result(), issues: { nodes: [closed, work(8, DAY / 2)], pageInfo: next } });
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
	const github = withListing(settings.repos, async () => {
		checks++;
		return response({ ...result(), issues: { nodes: [work(8, 100), work(9, 29 * DAY)], pageInfo: end } });
	});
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

it("shares a catalogue miss and forced reload across owners, even when one leaves", async (test) => {
	test.mock.timers.enable({ apis: ["Date"], now });
	const dir = await mkdtemp(join(tmpdir(), "gh-discover-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	let calls = 0;
	const store = new Store(dir, async () => {
		calls++;
		if (calls === 2) throw new Error("secret");
		return `team/${calls}\n`;
	});
	const abort = new AbortController();
	const first = store.discover(abort.signal);
	const other = store.discover();
	const forced = store.discover(undefined, true);
	abort.abort();
	await assert.rejects(first, /abort/i);
	assert.deepEqual(await other, ["team/1"]);
	assert.deepEqual(await forced, ["team/1"]);
	assert.equal(calls, 1);
	await assert.rejects(store.discover(undefined, true), /Cannot list repositories/);
	assert.deepEqual(await store.discover(), ["team/1"]);
	assert.deepEqual(await store.discover(undefined, true), ["team/3"]);
	assert.deepEqual(await store.discover(undefined, true), ["team/3"]);
	assert.equal(calls, 3);
	test.mock.timers.tick(30_000);
	assert.deepEqual(await store.discover(undefined, true), ["team/4"]);
	test.mock.timers.tick(3_600_000);
	assert.throws(() => store.configure({ ...settings, repos: ["team/4"] }), /available/);
	assert.deepEqual(await store.discover(), ["team/5"]);
});

it("batches cold checks, isolates a denied alias, and checks only additions after a warm restart", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-batch-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	const names = Array.from({ length: 30 }, (_, i) => `team/project${i}`);
	const config = { ...settings, start: 0, end: 0, repos: names.slice(0, -1) };
	const calls: string[][] = [];
	const github = withListing(names, async (args) => {
		const repos = args.filter((a) => /^name\d+=/.test(a)).map((a) => a.split("=")[1]!);
		calls.push(repos);
		const data = Object.fromEntries(repos.map((_, i) => [`r${i}`, { ...result(), visibility: "PUBLIC" }]));
		if (calls.length === 1) {
			// gh exits 1 on GraphQL field errors, even with usable sibling data.
			const stdout =
				"HTTP/2.0 200 OK\r\nX-RateLimit-Remaining: 4999\r\n\r\n" +
				JSON.stringify({ data, errors: [{ path: ["r2", "issues"], type: "FORBIDDEN" }] });
			throw Object.assign(new Error("secret"), { code: 1, stdout, stderr: "gh: secret" });
		}
		return JSON.stringify({ data });
	});
	const first = new Store(dir, github, now);
	await first.discover();
	first.configure(config);
	await first.refresh(false, undefined, now);
	assert.deepEqual(
		calls.map((c) => c.length),
		[5, 5, 5, 5, 5, 4],
	);
	assert.equal(first.state.rows.length, 28);
	assert.ok(first.state.rows.every((r) => r.public));
	assert.deepEqual(first.state.failed, ["team/project2"]);
	const store = new Store(dir, github, now + 1000);
	assert.equal(await store.refresh(false, undefined, now + 1000), false);
	assert.equal(calls.length, 6);
	assert.ok(store.state.rows.every((r) => r.public === undefined));
	await store.discover();
	store.configure({ ...config, repos: names });
	await store.refresh(false, undefined, now + 2000);
	assert.deepEqual(calls.slice(6), [["project29"]]);
	assert.deepEqual(store.state.failed, ["team/project2"]);
	assert.deepEqual(
		store.state.rows.filter((r) => r.public).map((r) => r.name),
		["team/project29"],
	);
	await store.refresh(true, undefined, now + 3000);
	assert.equal(calls.length, 13);
	assert.deepEqual(store.state.failed, []);
	assert.equal(store.state.rows.filter((r) => r.public).length, 30);
	await assert.rejects(store.refresh(true, undefined, now + 4000), /Wait/);
	assert.equal(calls.length, 13);
	await store.refresh(false, undefined, now + 3600000);
	assert.equal(calls.length, 19);
});

it("does not trust stale data after a continuation fails or a repository is removed and re-added", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-stale-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	let calls = 0;
	const good = { ...result(), visibility: "PUBLIC" };
	const github = withListing(settings.repos, async () => {
		calls++;
		if (calls === 2) return response({ ...good, issues: { nodes: [work(10, 100)], pageInfo: next } });
		if (calls === 3) return response({ ...good, issues: null });
		return response(good);
	});
	const store = new Store(dir, github, now);
	await store.discover();
	store.configure({ ...settings, start: 0, end: 0 });
	await store.refresh(true, undefined, now);
	assert.equal(store.state.rows[0]?.public, true);
	await store.refresh(true, undefined, now + 5000);
	assert.equal(calls, 3);
	assert.deepEqual(store.state.failed, settings.repos);
	assert.equal(store.state.rows[0]?.at, now);
	assert.equal(store.state.rows[0]?.public, false);
	const refresh = store.refresh(true, undefined, now + 10000);
	store.configure({ ...settings, repos: [] });
	store.configure({ ...settings, start: 0, end: 0 });
	await refresh;
	assert.equal(store.state.rows.length, 0);
	await store.refresh(false, undefined, now + 15000);
	assert.equal(calls, 5);
	assert.equal(store.state.rows[0]?.public, true);
});

it("honours successful exhaustion, retry headers and GraphQL limits without launching later batches", async (test) => {
	test.mock.timers.enable({ apis: ["Date"], now });
	for (const [headers, body, delay, accepted] of [
		[
			`HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 0\nX-Ratelimit-Reset: ${now / 1000 + 120}`,
			response(result()),
			120000,
			true,
		],
		["HTTP/2.0 429 Too Many Requests\nRetry-After: 90", "{}", 90000, false],
		["HTTP/2.0 200 OK", JSON.stringify({ errors: [{ type: "RATE_LIMITED" }] }), 60000, false],
	] as const) {
		let calls = 0;
		const cli = api(async () => {
			calls++;
			return calls === 1 ? `${headers}\n\n${body}` : response(result());
		});
		const rows = await collect(new Set(Array.from({ length: 12 }, (_, i) => `team/repo${i}`)), now, new Map(), cli);
		assert.equal(rows.size, accepted ? 1 : 0);
		assert.equal(calls, 1);
		test.mock.timers.tick(delay - 1);
		await assert.rejects(cli(["graphql"]), /rate limit/);
		test.mock.timers.tick(1);
		await cli(["graphql"]);
		assert.equal(calls, 2);
	}
});

it("keeps the GraphQL quota independent from repository discovery", async (test) => {
	test.mock.timers.enable({ apis: ["Date"], now });
	const header = `HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 0\nX-Ratelimit-Reset: ${now / 1000 + 120}\n\n`;
	const cli = api(async (args) =>
		args[0] === "graphql"
			? response(result())
			: `HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 1\n\nteam/a\n${header}team/b\n`,
	);
	assert.deepEqual(await discover(cli), ["team/a", "team/b"]);
	await assert.rejects(discover(cli), /rate limit/);
	assert.equal((await single(now, undefined, cli)).name, "team/a");
});

it("rejects unscoped errors, HTTP refusals and incomplete public rows", async () => {
	const good = { ...result(), visibility: "PUBLIC" };
	for (const body of [
		JSON.stringify({ data: { r0: good }, errors: [{ message: "query failed" }] }),
		`HTTP/2.0 403 Forbidden\n\n${response(good)}`,
		response({ ...good, issues: { nodes: [{ ...work(1, 10), title: null }], pageInfo: end } }),
		response({ ...good, pushedAt: undefined }),
	]) {
		const rows = await collect(
			new Set(settings.repos),
			now,
			new Map(),
			api(async () => body),
		);
		assert.equal(rows.size, 0);
	}
});

it("quarantines malformed or inconsistent tracker caches without losing the original bytes", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-corrupt-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, "tracker.json");
	const fixture = { settings, last: now, failed: [], cache: [] };
	const valid = await single(now, undefined, async () => response(result()));
	const cases = [
		"{truncated",
		"null",
		JSON.stringify({ ...fixture, settings: { ...settings, end: 27 } }),
		JSON.stringify({ ...fixture, failed: ["team/untracked"] }),
		JSON.stringify({ ...fixture, cache: [{ ...valid, work: [{ ...valid.work[0], open: "yes" }] }] }),
		JSON.stringify({ ...fixture, cache: [{ ...valid, days: [{ ...valid.days[0], observed: 1 }] }] }),
		JSON.stringify({ ...fixture, cache: [valid, valid] }),
	];
	const quarantined = new Set<string>();
	for (const contents of cases) {
		await writeFile(file, contents, "utf8");
		const store = new Store(dir, undefined, now);
		assert.deepEqual(store.state.settings, { enabled: true, start: 0, end: 0, repos: [] });
		assert.deepEqual(store.state.rows, []);
		const names = await readdir(dir);
		const saved = names.find((name) => name.startsWith("tracker.json.corrupt-") && !quarantined.has(name));
		assert.ok(saved);
		quarantined.add(saved);
		assert.equal(await readFile(join(dir, saved), "utf8"), contents);
		assert.ok(!names.includes("tracker.json"));
	}
	await mkdir(file);
	assert.throws(() => new Store(dir, undefined, now), { code: "EISDIR" }, "a read failure is not corrupt JSON");
});

it("preserves cancellation even when gh settles late and hides non-JSON failure output", async () => {
	const signal = new AbortController();
	const reason = new Error("refresh cancelled");
	const cli = api(async () => {
		signal.abort(reason);
		throw Object.assign(new Error("CLI failure"), { code: 1, stdout: "unstructured error" });
	});
	await assert.rejects(cli(["graphql"], signal.signal), (error) => error === reason);
	const late = new AbortController();
	await assert.rejects(
		collect(
			new Set(["team/a"]),
			now,
			new Map(),
			async () => {
				late.abort(reason);
				return response(result());
			},
			late.signal,
		),
		(error) => error === reason,
	);
	for (const output of ["diagnostic that must stay private", JSON.stringify({ errors: "not an array" })]) {
		await assert.rejects(
			api(async () => {
				throw Object.assign(new Error("CLI failure"), { code: 1, stdout: output });
			})(["graphql"]),
			{ message: "GitHub request failed" },
		);
	}
});

it("throttles a manual refresh that starts and is cancelled without publishing partial results", async (test) => {
	const dir = await mkdtemp(join(tmpdir(), "gh-abort-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	let calls = 0;
	const abort = new AbortController();
	const store = new Store(
		dir,
		withListing(settings.repos, async () => {
			if (++calls === 1) abort.abort(new Error("cancelled"));
			return response(result());
		}),
		now,
	);
	await store.discover();
	store.configure(settings);
	assert.equal(await store.refresh(true, abort.signal, now), false);
	assert.deepEqual([store.state.last, store.state.busy, store.state.rows.length], [0, false, 0]);
	await assert.rejects(store.refresh(true, undefined, now + 4999), /Wait a few seconds/);
	assert.equal(calls, 1);
	assert.equal(await store.refresh(true, undefined, now + 5000), true);
	assert.equal(calls, 2);
});
