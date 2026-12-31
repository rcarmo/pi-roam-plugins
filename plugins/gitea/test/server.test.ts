import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type KindName, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { owner, person, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
	DAY,
	GiteaCommitsPreference,
	GiteaIssuesPreference,
	GiteaPullsPreference,
	GiteaStarsPreference,
	Tracker,
	TrackerV2,
} from "../contract.ts";

it("keeps released v1 owner RPCs live beside v2 browsing, with token redaction and anonymous sharing checks", async (test) => {
	// Pin the actual origin/main wire declaration; a synthetic v1 would miss a compatibility regression.
	assert.equal(Tracker.version, 1);
	assert.equal(Tracker.fingerprint, "03ad3efc5717fdeb");
	assert.equal(TrackerV2.name, Tracker.name);
	assert.equal(TrackerV2.version, 2);
	const dir = await mkdtemp(join(tmpdir(), "gitea-server-"));
	test.after(() => rm(dir, { recursive: true, force: true }));
	await stagePlugin(dir, "gitea");
	const server = await testServer({ plugins: [dir] }, context);
	test.after(() => server.close(context));
	const preferences = (await server.host.registry(Preferences, context)).value;
	for (const { name } of [GiteaStarsPreference, GiteaIssuesPreference, GiteaPullsPreference, GiteaCommitsPreference]) {
		assert.equal(preferences.get(name)?.value.default, true);
	}
	const origin = "https://gitea.local";
	const token = "fixture-not-a-real-token";
	const stamp = new Date().toISOString();
	const repo = {
		full_name: "team/demo",
		private: false,
		internal: false,
		description: "Fixture",
		website: "",
		stars_count: 7,
	};
	const issue = {
		number: 7,
		title: "Issue fixture",
		state: "open",
		comments: 1,
		body: "Fixture private body",
		pull_request: { draft: true },
		updated_at: stamp,
		created_at: stamp,
		repository: { full_name: "team/demo" },
	};
	const olderStamp = new Date(Date.parse(stamp) - 40 * DAY).toISOString();
	const older = { ...issue, number: 8, title: "Older PR fixture", updated_at: olderStamp, created_at: olderStamp };
	const requests: { path: string; auth: string | null; method: string }[] = [];
	const original = globalThis.fetch;
	test.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
		if (!url.startsWith(`${origin}/`)) return original(url, init);
		const { pathname: path, searchParams } = new URL(url);
		const auth = new Headers(init?.headers).get("authorization");
		const method = init?.method ?? "GET";
		requests.push({ path, auth, method });
		if (path === "/api/v1/user") return Promise.resolve(Response.json({ login: "alice" }));
		if (path === "/api/v1/user/repos")
			return Promise.resolve(Response.json([repo], { headers: { "x-total-count": "1" } }));
		if (path === "/api/v1/repos/team/demo") return Promise.resolve(Response.json(repo));
		if (path === "/api/v1/repos/team/demo/issues") {
			const rows = searchParams.has("since") ? [issue] : [older];
			return Promise.resolve(Response.json(rows, { headers: { "x-total-count": "1" } }));
		}
		if (path === "/api/v1/repos/team/demo/activities/feeds") {
			const row = {
				id: 15,
				created: stamp,
				op_type: "commit_repo",
				ref_name: "refs/heads/feature/fixture",
				repo,
				act_user: { login: "fixture-bot", email: "private@example.test" },
				content: JSON.stringify({ Len: 2, Commits: [{ Message: "never expose fixture content" }] }),
			};
			return Promise.resolve(Response.json([row], { headers: { "x-total-count": "1" } }));
		}
		if (path === "/api/v1/repos/team/demo/issues/7") return Promise.resolve(Response.json(issue));
		if (path === "/api/v1/repos/team/demo/issues/7/comments") {
			return Promise.resolve(Response.json([{ id: 1, body: "Fixture private comment", created_at: stamp }]));
		}
		if (path === "/api/v1/repos/team/demo/pulls/7.diff") {
			return Promise.resolve(
				new Response("diff --git a/a b/a\n--- a/a\n+++ b/a\n", { headers: { "content-type": "text/plain" } }),
			);
		}
		return Promise.resolve(new Response(null, { status: 404 }));
	});
	await server.host.root(async (call) => {
		const vault = await call.get(OneThing, { kind: "pi.secrets.file" as KindName });
		await until(vault.thing, Boolean, within("test vault", call));
	}, context);
	const client = await server.client(await owner(server, context), context);
	await client.root(async (call) => {
		const tracker = await call.get(TrackerV2, {});
		const legacy = await call.get(Tracker, {});
		assert.equal(legacy.snapshot.value.origin, "");
		assert.equal(await tracker.connect({ origin, token, binding: "", allowInsecureTls: false }, call), true);
		const { binding } = await until(tracker.snapshot, (value) => value.origin === origin, call);
		assert.deepEqual(await legacy.discover({ force: true }, call), ["team/demo"]);
		assert.equal(
			await legacy.configure({ repos: ["team/demo"], enabled: false, start: 0, end: 0, binding, revision: 0 }, call),
			true,
		);
		assert.equal(await tracker.refresh({}, call), true);
		const state = await until(tracker.snapshot, (value) => value.rows.length === 1 && !value.busy, call);
		const { selectionRevision, ...expectedLegacy } = state;
		assert.ok(selectionRevision > 0);
		const legacyState = await until(
			legacy.snapshot,
			(value) => value.rows.length === 1 && !value.busy,
			within("live v1 tracker snapshot", call),
		);
		assert.deepEqual(legacyState, expectedLegacy);
		assert.equal(state.rows[0]?.items[0]?.title, "Issue fixture");
		assert.equal(state.rows[0]?.items[0]?.state, "draft");
		assert.equal(state.rows[0]?.items[0]?.comments, 1);
		assert.deepEqual(state.rows[0]?.pushes, {
			rows: [{ id: 15, branch: "feature/fixture", at: Date.parse(stamp), author: "fixture-bot", count: 2 }],
			limited: false,
		});
		assert.deepEqual(
			requests.filter(({ path }) => path.endsWith("/activities/feeds")),
			[{ path: "/api/v1/repos/team/demo/activities/feeds", auth: `token ${token}`, method: "GET" }],
		);
		assert.doesNotMatch(
			JSON.stringify(state),
			/fixture-not-a-real-token|Fixture private body|private@example.test|never expose fixture content/,
		);
		assert.doesNotMatch(
			await readFile(join(server.dataDir, "gitea", "tracker.json"), "utf8"),
			/fixture-not-a-real-token|private@example.test|never expose fixture content/,
		);
		assert.equal(
			await legacy.checkPublic({ binding: state.binding, repo: "team/demo", number: 7, pr: true }, call),
			true,
		);
		assert.equal(requests.find(({ path }) => path.endsWith("/issues/7"))?.auth, null);
		assert.ok(requests.filter(({ path }) => path === "/api/v1/user").every(({ auth }) => auth?.includes(token)));
		const requestCount = requests.length;
		await assert.rejects(tracker.details({ binding, repo: "other/demo", number: 7, pr: true }, call));
		await assert.rejects(tracker.diff({ binding, repo: "team/demo", pull: 8 }, call));
		assert.equal(requests.length, requestCount);
		const details = await legacy.details({ binding, repo: "team/demo", number: 7, pr: true }, call);
		assert.equal(details.description, "Fixture private body");
		assert.equal(details.comments?.rows[0]?.body, "Fixture private comment");
		assert.equal(
			requests.some(({ path }) => path.endsWith(".diff")),
			false,
		);
		assert.match(await legacy.diff({ binding, repo: "team/demo", pull: 7 }, call), /^diff --git/);
		assert.ok(
			requests.slice(requestCount).every(({ auth, method }) => auth === `token ${token}` && method === "GET"),
		);
		assert.doesNotMatch(
			await readFile(join(server.dataDir, "gitea", "tracker.json"), "utf8"),
			/Fixture private|diff --git/,
		);
		const page = await tracker.browse({ binding, repo: "team/demo", kind: "pulls", state: "open", page: 1 }, call);
		assert.deepEqual(
			page.items.map(({ title }) => title),
			["Older PR fixture"],
		);
		assert.equal(page.hasNext, false);
		assert.equal(await legacy.disconnect({ binding }, call), true);
		const disconnected = await until(tracker.snapshot, (value) => value.origin === "", call);
		assert.deepEqual(disconnected.rows, []);
		assert.deepEqual((await until(legacy.snapshot, (value) => value.origin === "", call)).rows, []);
	}, context);
	const nonowner = await server.client(await person(server, { name: "Fixture viewer", in: [] }, context), context);
	for (const contract of [Tracker, TrackerV2] as const) {
		await assert.rejects(
			nonowner.root((call) => call.get(contract, {}), context),
			/owner/i,
		);
	}
});
