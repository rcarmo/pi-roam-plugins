import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import dns from "node:dns";
import { once } from "node:events";
import { createServer } from "node:https";
import { test } from "node:test";
import { ApiError, GiteaApi, inspectCertificate, normalizeOrigin, validateCa } from "../api.ts";
import { loopbackHttps, testCertificate, testKey, trustLoopback } from "./loopback-tls.ts";

const origin = "https://forge.local:8443";
const token = "fixture_secret_token";
const now = Date.parse("2026-12-27T00:00:00Z");
const repo = (name = "Team/Project", rest: object = {}) => ({
	full_name: name,
	private: false,
	internal: false,
	description: "Tracked repository",
	website: "https://project.example",
	stars_count: 7,
	has_issues: true,
	has_pull_requests: true,
	...rest,
});
const issue = (number: number, days: number, pr = false) => ({
	number,
	title: `Item ${number}`,
	created_at: "2026-11-27T11:00:00Z",
	updated_at: new Date(now - days * 86_400_000).toISOString(),
	pull_request: pr ? { merged: false } : null,
	repository: { full_name: "Team/Project" },
});
const error = (kind: ApiError["kind"]) => (failure: unknown) => failure instanceof ApiError && failure.kind === kind;
const result = (data: unknown, status = 200, total?: number) =>
	Response.json(data, {
		status,
		...(total !== undefined && { headers: { "x-total-count": String(total) } }),
	});

type Step = (url: URL, init: RequestInit) => Response | Promise<Response>;
function fixture(...steps: Step[]) {
	const requests: { url: URL; init: RequestInit }[] = [];
	const api = new GiteaApi(origin, token, (async (input, init) => {
		const url = new URL(String(input));
		requests.push({ url, init: init ?? {} });
		return steps[requests.length - 1](url, init ?? {});
	}) as typeof fetch);
	return { api, requests };
}

function checkTransport(init: RequestInit, auth: boolean) {
	assert.equal(init.redirect, "error");
	assert.equal(init.credentials, "omit");
	assert.equal(init.cache, "no-store");
	const headers = new Headers(init.headers);
	assert.equal(headers.get("authorization"), auth ? `token ${token}` : null);
	assert.equal(headers.get("accept"), "application/json");
	assert.ok(init.signal instanceof AbortSignal);
}

test("normalizes operator-configured DNS HTTPS origins including .local", () => {
	assert.equal(normalizeOrigin("HTTPS://Forge.LOCAL:443/"), "https://forge.local");
	assert.equal(normalizeOrigin(origin), origin);
	for (const value of [
		"http://forge.local",
		"https://localhost",
		"https://forge.localhost",
		"https://forge.local:0",
		"https://forge.local/path",
		"https://forge.local\n",
		"https://forge.local/?",
		"https://forge.local/#",
		"https://a@forge.local",
		"https://metadata.google.internal",
		"https://127.0.0.1",
		"https://0x7f000001",
		"https://[::1]",
		"https://forge%2elocal",
		"https://forge..local",
		"https://forge.local.",
	]) {
		assert.throws(() => normalizeOrigin(value), error("invalid"), value);
	}
	assert.throws(() => new GiteaApi(origin, `${token}\n`), error("invalid"));
});

test("uses /user and pages accessible repositories without following Link or trusting a short page", async () => {
	const { api, requests } = fixture(
		() => result({ login: "Some.User" }),
		() => Response.json([repo("Org/B")], { headers: { link: '<https://elsewhere.example>; rel="next"' } }),
		() => result([repo("Org/a", { private: true, website: "javascript:alert(1)" })]),
		() => result([]),
	);
	assert.equal(await api.account(), "Some.User");
	assert.deepEqual(await api.discover(), [
		{ name: "Org/a", public: false, description: "Tracked repository", website: "" },
		{ name: "Org/B", public: false, description: "Tracked repository", website: "https://project.example" },
	]);
	assert.deepEqual(
		requests.map(({ url }) => url.pathname + url.search),
		[
			"/api/v1/user",
			"/api/v1/user/repos?limit=50&page=1",
			"/api/v1/user/repos?limit=50&page=2",
			"/api/v1/user/repos?limit=50&page=3",
		],
	);
	for (const { url, init } of requests) {
		assert.equal(url.origin, origin);
		checkTransport(init, true);
	}
});

test("collects both item kinds, bounds results to the recent window, and checks public access anonymously", async () => {
	const { api, requests } = fixture(
		() => result(repo()),
		() => result([issue(1, 2), issue(4, 31)], 200, 3),
		() => result([issue(2, 1, true)], 200, 3),
		() => result(repo()),
		() => result([], 200, 0),
	);
	const summary = await api.collect("team/project", now);
	assert.deepEqual(summary, {
		repo: {
			name: "Team/Project",
			public: true,
			description: "Tracked repository",
			website: "https://project.example",
		},
		items: [2, 1].map((number) => ({
			number,
			pr: number === 2,
			title: `Item ${number}`,
			created: Date.parse("2026-11-27T11:00:00Z"),
			updated: now - (number === 2 ? 1 : 2) * 86_400_000,
		})),
		stars: 7,
		partial: false,
		code: { commits: { status: "no-branch" }, pushes: { status: "ready", at: now } },
		pushes: { rows: [], limited: false },
	});
	assert.equal(requests[1].url.searchParams.get("state"), "all");
	assert.equal(requests[1].url.searchParams.get("since"), "2026-11-27T00:00:00.000Z");
	assert.equal(requests[3].url.pathname, "/api/v1/repos/Team/Project");
	checkTransport(requests[3].init, false);
	checkTransport(requests[4].init, true);
});

test("marks capped or repeated pagination partial and does not limit discovery silently", async () => {
	const privateRepo = () => result(repo(undefined, { private: true, has_code: false, stars_count: undefined }));
	const next = (url: URL) => result([issue(Number(url.searchParams.get("page")), 1)]);
	const capped = fixture(privateRepo, ...Array.from({ length: 20 }, () => next));
	const summary = await capped.api.collect("Team/Project", now);
	assert.equal(summary.items.length, 20);
	assert.equal(summary.partial, true);
	assert.equal(summary.stars, null);
	const repeat = fixture(
		privateRepo,
		() => result([issue(1, 2)]),
		() => result([issue(1, 1)]),
	);
	const repeated = await repeat.api.collect("Team/Project", now);
	assert.equal(repeated.partial, true);
	assert.equal(repeated.items.length, 1);
	assert.equal(repeated.items[0].updated, now - 86_400_000);
	const discovery = fixture(...Array.from({ length: 2 }, () => () => result([repo()])));
	await assert.rejects(discovery.api.discover(), error("failed"));
});

test("missing or disabled issue units make collection incomplete", async () => {
	for (const flags of [
		{ has_issues: false },
		{ has_pull_requests: false },
		{ has_issues: undefined },
		{ has_pull_requests: undefined },
	]) {
		const f = fixture(
			() => result(repo("Team/Project", { ...flags, has_code: false })),
			() => result([], 200, 0),
			() => result(repo()),
		);
		assert.equal((await f.api.collect("Team/Project", now)).partial, true);
	}
});

test("fails closed for missing visibility flags, private or internal repos, and unavailable anonymous access", async () => {
	for (const flags of [{ private: true }, { internal: true }, { internal: undefined }]) {
		const { api, requests } = fixture(
			() => result(repo(undefined, { ...flags, has_code: false })),
			() => result([]),
		);
		assert.equal((await api.collect("Team/Project", now)).repo.public, false);
		assert.equal(requests.length, 2);
	}
	for (const status of [401, 403, 404, 429]) {
		const { api } = fixture(
			() => result(repo()),
			() => result([]),
			() => result({ error: token }, status),
		);
		assert.equal((await api.collect("Team/Project", now)).repo.public, false);
	}
	const broken = fixture(
		() => result(repo(undefined, { private: true })),
		() => result({ error: token }, 404),
	);
	await assert.rejects(broken.api.collect("Team/Project", now), error("missing"));
	const disabled = fixture(() =>
		result(repo(undefined, { private: true, has_code: false, has_issues: false, has_pull_requests: false })),
	);
	assert.equal((await disabled.api.collect("Team/Project", now)).partial, true);
	assert.equal(disabled.requests.length, 1);
});

test("rechecks the repo and matching issue or PR anonymously at Send time", async () => {
	const make = (item: Step) => fixture(() => result(repo()), item);
	const accepted = make(() => result(issue(1, 1, true)));
	assert.equal(await accepted.api.publicItem("Team/Project", 1, true), true);
	assert.deepEqual(
		accepted.requests.map(({ url }) => url.pathname),
		["/api/v1/repos/Team/Project", "/api/v1/repos/Team/Project/issues/1"],
	);
	for (const { init } of accepted.requests) checkTransport(init, false);
	for (const item of [
		result(issue(2, 1, true)),
		result(issue(1, 1)),
		result({ ...issue(1, 1, true), repository: { full_name: "Team/Other" } }),
		result({}, 403),
		result({}, 404),
		result({}, 302),
	]) {
		assert.equal(await make(() => item).api.publicItem("Team/Project", 1, true), false);
	}
	const privateRepo = fixture(() => result(repo(undefined, { internal: true })));
	assert.equal(await privateRepo.api.publicItem("Team/Project", 1, true), false);
	assert.equal(privateRepo.requests.length, 1);
});

test("personal, organization, fork and metadata operations send only allowlisted fields", async () => {
	const { api, requests } = fixture(
		() => result({ login: "Me" }),
		() => result(repo("Me/created", { private: true }), 201),
		() => result({ login: "Me" }),
		() => result(repo("Team/created", { private: true }), 201),
		() => result({ login: "Me" }),
		() => result(repo("Team/forked"), 202),
		() => result(repo()),
		() => result(repo()),
		() => result({ login: "Me" }),
		() => result(repo("Me/copy"), 202),
	);
	assert.equal(
		await api.write({ kind: "create", owner: "me", name: "created", description: "Description" }),
		"Me/created",
	);
	assert.equal(await api.write({ kind: "create", owner: "Team", name: "created" }), "Team/created");
	assert.equal(
		await api.write({ kind: "fork", owner: "Team", name: "forked", source: "Upstream/source" }),
		"Team/forked",
	);
	assert.equal(
		await api.write({
			kind: "edit",
			owner: "Team",
			name: "Project",
			description: "",
			website: "https://example.net/site",
			expectedDescription: "Tracked repository",
			expectedWebsite: "https://project.example",
		}),
		"Team/Project",
	);
	assert.equal(await api.write({ kind: "fork", owner: "Me", name: "copy", source: "Upstream/source" }), "Me/copy");
	assert.deepEqual(
		requests
			.filter(({ init }) => init.method !== "GET")
			.map(({ url, init }) => [init.method, url.pathname, JSON.parse(String(init.body))]),
		[
			["POST", "/api/v1/user/repos", { name: "created", private: true, description: "Description" }],
			["POST", "/api/v1/orgs/Team/repos", { name: "created", private: true }],
			["POST", "/api/v1/repos/Upstream/source/forks", { name: "forked", organization: "Team" }],
			["PATCH", "/api/v1/repos/Team/Project", { description: "", website: "https://example.net/site" }],
			["POST", "/api/v1/repos/Upstream/source/forks", { name: "copy" }],
		],
	);
});

test("validates canonical names, response identity and privacy; never retries a write", async () => {
	const { api, requests } = fixture();
	const edit = {
		kind: "edit",
		owner: "Team",
		name: "Project",
		description: "a",
		expectedDescription: "Tracked repository",
	} as const;
	for (const name of [
		"Team/a%2Fb",
		"Team/..",
		"Team/a/b",
		"Team/repo.git",
		"Team/repo\n",
		"https://forge.local/Team/Project",
		"Team/a?b",
	]) {
		await assert.rejects(api.collect(name, now), error("invalid"));
	}
	await assert.rejects(api.write({ ...edit, website: "https://secret@somewhere.example" }), error("invalid"));
	const visibility = { ...edit, private: false };
	await assert.rejects(api.write(visibility), error("invalid"));
	await assert.rejects(api.write({ ...edit, kind: "fork", source: "Team/Project" }), error("invalid"));
	assert.equal(requests.length, 0);
	const mismatched = fixture(() => result(repo("Team/Other")));
	await assert.rejects(mismatched.api.write(edit), error("invalid"));
	assert.equal(mismatched.requests.length, 1);
	const madePublic = fixture(
		() => result({ login: "Team" }),
		() => result(repo(), 201),
	);
	await assert.rejects(
		madePublic.api.write({ kind: "create", owner: "Team", name: "Project", description: "a" }),
		error("invalid"),
	);
	assert.equal(madePublic.requests.length, 2);
	for (const [status, kind] of [
		[401, "denied"],
		[403, "denied"],
		[404, "missing"],
		[409, "conflict"],
		[500, "failed"],
	] as const) {
		const refused = fixture(() => result({ message: token }, status));
		await assert.rejects(refused.api.write(edit), error(kind));
		assert.equal(refused.requests.length, 1);
	}
});

test("metadata baseline is verified immediately before PATCH and a conflict is not retried", async () => {
	const stale = fixture(() => result(repo("Team/Project", { description: "Changed elsewhere" })));
	await assert.rejects(
		stale.api.write({
			kind: "edit",
			owner: "Team",
			name: "Project",
			description: "New",
			expectedDescription: "Tracked repository",
		}),
		error("conflict"),
	);
	assert.equal(stale.requests.length, 1);
	assert.equal(stale.requests[0].init.method, "GET");
	const fresh = fixture(
		() => result(repo()),
		() => result(repo()),
	);
	await fresh.api.write({
		kind: "edit",
		owner: "Team",
		name: "Project",
		description: "New",
		expectedDescription: "Tracked repository",
	});
	assert.deepEqual(
		fresh.requests.map(({ init }) => init.method),
		["GET", "PATCH"],
	);
});

test("rate headers prevent new attempts only in the affected client and auth bucket", async () => {
	const { api, requests } = fixture(() => new Response(token, { status: 429, headers: { "retry-after": "60" } }));
	const rate = (e: unknown) =>
		e instanceof ApiError && e.kind === "rate" && typeof e.retryAt === "number" && e.retryAt > Date.now();
	await assert.rejects(api.account(), rate);
	await assert.rejects(api.discover(), rate);
	assert.equal(requests.length, 1);
	const spared = fixture(() => result({ login: "Other" }));
	assert.equal(await spared.api.account(), "Other");
	const exhausted = fixture(() =>
		Response.json(
			{ login: "Alice" },
			{ headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 60) } },
		),
	);
	assert.equal(await exhausted.api.account(), "Alice");
	await assert.rejects(exhausted.api.account(), rate);
	assert.equal(exhausted.requests.length, 1);
});

test("refuses redirects, caps response reads and redacts transport and response secrets", async () => {
	for (const step of [
		() => {
			throw new Error(`Sensitive fetch failure ${token}`);
		},
		() => new Response(token, { status: 302, headers: { location: "https://unrelated.example" } }),
		() => {
			const response = result({ login: "Alice" });
			Object.defineProperty(response, "redirected", { value: true });
			return response;
		},
	]) {
		const { api, requests } = fixture(step);
		await assert.rejects(api.account(), { name: "ApiError", message: "Gitea request failed" });
		assert.equal(requests.length, 1);
	}
	for (const step of [
		() => new Response(token),
		() => result({ login: token }),
		() => new Response("1".repeat(2 * 1024 * 1024 + 1)),
	]) {
		await assert.rejects(fixture(step).api.account(), {
			name: "ApiError",
			message: "Invalid Gitea request or response",
		});
	}
	const cancelled = fixture();
	await assert.rejects(cancelled.api.account(AbortSignal.abort(token)), error("failed"));
	assert.equal(cancelled.requests.length, 0);
});

const rotatedCertificate = `-----BEGIN CERTIFICATE-----
MIIBcTCCARagAwIBAgIBQjAKBggqhkjOPQQDAjAuMSwwKgYDVQQDDCNGaXh0dXJl
IGxvY2FsIGNlcnRpZmljYXRlIGF1dGhvcml0eTAeFw0yMDAxMDEwMDAwMDBaFw00
OTAxMDEwMDAwMDBaMBYxFDASBgNVBAMMC2ZvcmdlLmxvY2FsMFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAE3UmpdXaLASrDju5UTtfxqL4ZK5MYVoOMvwshxupmOmv1
mvkSdvdRSV4ovuwOwnAOttxIhCuxKWuXVVpJZUN4DqM9MDswFgYDVR0RBA8wDYIL
Zm9yZ2UubG9jYWwwDAYDVR0TAQH/BAIwADATBgNVHSUEDDAKBggrBgEFBQcDATAK
BggqhkjOPQQDAgNJADBGAiEA/Dk/kcqxkt5wViVjR2Qi2riTohKFjVU4KJZGTKgh
bHoCIQCJGYqvkIb9g35LG/vDz7csUnQLaC0D/xiy5g5Q1vnZXQ==
-----END CERTIFICATE-----
`;

test("captures a self-signed hostname certificate without HTTP and pins it on verified TLS", async (t) => {
	// The fixture is independent of machine DNS and external networking.
	t.mock.method(dns, "lookup", (_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
		if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
		else callback(null, "127.0.0.1", 4);
	});
	let count = 0;
	let auth: string | undefined;
	let redirect = false;
	const server = createServer({ cert: testCertificate, key: testKey }, (request, response) => {
		count++;
		auth = request.headers.authorization;
		if (redirect) {
			response.writeHead(307, { location: "/api/v1/user" }).end();
			return;
		}
		const data = request.url?.endsWith("/issues/1")
			? issue(1, 1, true)
			: request.url?.endsWith("/user")
				? { login: "Tester" }
				: repo();
		response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(async () => {
		await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const instance = `https://forge.local:${address.port}`;
	const wrong = `https://other.local:${address.port}`;
	assert.throws(() => validateCa(`${testCertificate}${testKey}`), error("invalid"));
	assert.throws(() => validateCa(testKey), error("invalid"));
	await assert.rejects(inspectCertificate(wrong), error("invalid"));
	await assert.rejects(inspectCertificate(instance, AbortSignal.abort(token)), error("failed"));
	const pin = await inspectCertificate(instance);
	assert.match(pin.fingerprint, /^(?:[\dA-F]{2}:){31}[\dA-F]{2}$/);
	assert.equal(pin.ca, validateCa(testCertificate));
	assert.equal(count, 0);
	await assert.rejects(new GiteaApi(wrong, token, undefined, pin.ca).account(), error("failed"));
	assert.equal(count, 0);
	const pinned = new GiteaApi(instance, token, undefined, pin.ca);
	assert.equal(await pinned.account(), "Tester");
	assert.equal(auth, `token ${token}`);
	const anonymous = new GiteaApi(instance, "", undefined, pin.ca);
	assert.equal(await anonymous.publicItem("Team/Project", 1, true), true);
	assert.equal(auth, undefined);
	await assert.rejects(anonymous.account(), error("denied"));
	assert.equal(count, 3);
	redirect = true;
	await assert.rejects(pinned.account(), error("failed"));
	assert.equal(count, 4);
	server.setSecureContext({ cert: rotatedCertificate, key: testKey });
	await assert.rejects(pinned.account(), error("failed"));
	assert.equal(count, 4);
	// This replacement is signed by a private CA; the server sends just the
	// leaf and the test does not install its issuer in the system trust store.
	const replacement = await inspectCertificate(instance);
	assert.notEqual(replacement.fingerprint, pin.fingerprint);
	assert.equal(count, 4);
	redirect = false;
	assert.equal(await new GiteaApi(instance, token, undefined, replacement.ca).account(), "Tester");
	assert.equal(count, 5);
});

test("shortens cached issue titles only after checking the full title for credentials", async () => {
	const meta = () => result(repo(undefined, { private: true }));
	const title = `${"a".repeat(278)}🪴${"b".repeat(512)}`;
	const safe = fixture(meta, () => result([{ ...issue(1, 1), title }], 200, 1));
	const row = await safe.api.collect("Team/Project", now);
	assert.equal(row.items[0]?.title.length, 280);
	assert.ok(row.items[0]?.title.isWellFormed());
	assert.ok(row.items[0]?.title.endsWith("…"));
	const echoed = fixture(meta, () => result([{ ...issue(1, 1), title: `${title} ${token}` }], 200, 1));
	await assert.rejects(
		echoed.api.collect("Team/Project", now),
		(e: unknown) => error("invalid")(e) && !String(e).includes(token),
	);
});

const sha = "1".repeat(40);
const otherSha = "2".repeat(40);
const recentStamp = new Date(now - 60_000).toISOString();
const asDiff = (value: string) => new Response(value, { headers: { "content-type": "text/plain; charset=utf-8" } });

test("projects issue and PR row state plus bounded default-branch commits and published releases", async () => {
	const { api, requests } = fixture(
		() => result(repo(undefined, { private: true, default_branch: "feature/2026+fix", has_releases: true })),
		() =>
			result(
				[
					{ ...issue(1, 0), state: "open", comments: 0 },
					{ ...issue(2, 0, true), state: "closed", comments: 9, pull_request: { merged: true } },
					{ ...issue(3, 0, true), state: "open", comments: 4, pull_request: { draft: true } },
					{ ...issue(4, 0), state: "closed" },
					{ ...issue(5, 0), state: "unknown", comments: -1 },
				],
				200,
				5,
			),
		() =>
			result([
				{
					sha,
					commit: { committer: { date: recentStamp }, message: "Keep refresh stable\nfixture commit body" },
					author: { login: "alex", email: "hidden@example.test" },
					html_url: "https://elsewhere.test",
				},
				{ sha: otherSha, commit: { committer: { date: "2026-12-24T11:00:00Z" }, message: "Old" } },
			]),
		() =>
			result([
				{ id: 1, tag_name: "v1.0", name: "Stable", published_at: recentStamp, draft: false, body: "private notes" },
				{ id: 2, tag_name: "draft", published_at: recentStamp, draft: true },
				{ id: 3, tag_name: "v0.9", published_at: "2026-12-24T11:00:00Z", draft: false },
			]),
		() => result([], 200, 0),
		() =>
			result(
				[
					{ sha, commit: { committer: { date: recentStamp }, message: "Keep refresh stable" } },
					{ sha: otherSha, commit: { committer: { date: "2026-12-24T11:00:00Z" }, message: "Old" } },
				],
				200,
				2,
			),
	);
	const found = await api.collect("Team/Project", now);
	assert.deepEqual(
		found.items.map(({ number, state, comments }) => [number, state, comments]),
		[
			[5, undefined, undefined],
			[4, "closed", undefined],
			[3, "draft", 4],
			[2, "merged", 9],
			[1, "open", 0],
		],
	);
	assert.deepEqual(found.commits, {
		branch: "feature/2026+fix",
		rows: [{ sha, author: "alex", title: "Keep refresh stable", at: Date.parse(recentStamp) }],
	});
	assert.deepEqual(found.releases, [{ id: 1, tag: "v1.0", title: "Stable", at: Date.parse(recentStamp) }]);
	assert.equal(found.partial, false);
	assert.deepEqual(Object.fromEntries(requests[2].url.searchParams), {
		sha: "feature/2026+fix",
		page: "1",
		limit: "5",
		stat: "false",
		files: "false",
		verification: "false",
	});
	assert.deepEqual(found.commitTimes, [Date.parse(recentStamp), Date.parse("2026-12-24T11:00:00Z")]);
	assert.deepEqual(Object.fromEntries(requests[5].url.searchParams), {
		sha,
		since: "2026-11-27T23:59:59.000Z",
		stat: "false",
		verification: "false",
		files: "false",
		limit: "50",
		page: "1",
	});
	assert.deepEqual(Object.fromEntries(requests[3].url.searchParams), { draft: "false", page: "1", limit: "5" });
	assert.ok(requests.every(({ init }) => init.method === "GET"));
});

test("keeps issue history when optional activity is refused and honours the authenticated rate bucket", async () => {
	const { api, requests } = fixture(
		() => result(repo(undefined, { private: true, default_branch: "main", has_releases: true })),
		() => result([issue(1, 0)], 200, 1),
		() => new Response("synthetic rate limit", { status: 429, headers: { "retry-after": "60" } }),
	);
	const found = await api.collect("Team/Project", now);
	assert.equal(found.items.length, 1);
	assert.equal(found.partial, false);
	assert.equal(found.commits, undefined);
	assert.equal(found.releases, undefined);
	assert.ok(api.rateUntil > Date.now());
	assert.deepEqual(found.code, { commits: { status: "failed" }, pushes: { status: "failed" } });
	assert.equal(requests.length, 3);
});

test("separates selected details, live metadata and bounded file/review projections from diff traffic", async () => {
	const { api, requests } = fixture(
		() => result({ ...issue(7, 0, true), body: "d".repeat(4500) }),
		() =>
			result(
				Array.from({ length: 14 }, (_, i) => ({
					id: i + 1,
					created_at: recentStamp,
					body: "c".repeat(1400),
					user: { login: "alex" },
				})),
			),
		() =>
			result({
				number: 7,
				base: { ref: "main", sha, repo: repo() },
				head: { ref: "fix", sha: otherSha },
				merge_base: sha,
				changed_files: 18,
				additions: 20,
				deletions: 1,
			}),
		() =>
			result(
				[
					{
						id: 1,
						state: "APPROVED",
						comments_count: 2,
						submitted_at: recentStamp,
						body: "not projected",
						user: { login: "sam" },
					},
				],
				200,
				2,
			),
		() =>
			result(
				[{ filename: "src/pane.ts", status: "modified", additions: 20, deletions: 1, patch: "never returned" }],
				200,
				18,
			),
	);
	const details = await api.details("team/project", 7, true);
	assert.equal(details.description.length, 4000);
	assert.equal(details.comments?.rows.length, 12);
	assert.equal(details.comments?.rows[0]?.body.length, 1200);
	assert.equal(details.comments?.rows[0]?.id, 14);
	assert.equal(details.comments?.total, 14);
	assert.equal(details.pull?.base?.repo, "Team/Project");
	assert.equal(details.pull?.head?.sha, otherSha);
	assert.equal(details.pull?.mergeBase, sha);
	assert.deepEqual(details.files, {
		rows: [{ name: "src/pane.ts", status: "modified", additions: 20, deletions: 1 }],
		total: 18,
	});
	assert.equal(details.reviews?.rows[0]?.comments, 2);
	assert.doesNotMatch(JSON.stringify(details), /never returned|not projected|https:/);
	assert.deepEqual(
		requests.map(({ url }) => url.pathname + url.search),
		[
			"/api/v1/repos/team/project/issues/7",
			"/api/v1/repos/team/project/issues/7/comments",
			"/api/v1/repos/team/project/pulls/7",
			"/api/v1/repos/team/project/pulls/7/reviews?page=1&limit=12",
			"/api/v1/repos/team/project/pulls/7/files?page=1&limit=12",
		],
	);
	for (const { init } of requests) checkTransport(init, true);
});

test("reads only the requested issue or observed diff and refuses mismatches, echoed credentials and oversized payloads", async () => {
	const patch = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+hello\n";
	const target = { binding: "fixture", repo: "Team/Project" };
	const { api, requests } = fixture(
		() => result({ ...issue(7, 0), body: "Issue body" }),
		() => result([{ id: 1, created_at: recentStamp, body: token }]),
		() => result(issue(7, 0)),
		() => result({ ...issue(7, 0, true), repository: { full_name: "Other/Project" } }),
		() => result(issue(7, 0, true)),
		() => asDiff(patch),
		() => asDiff(`${patch}+${token}`),
		() => asDiff(`${patch}${"#".repeat(128 * 1024)}`),
		() => asDiff(`${patch}${"+x\n".repeat(2100)}`),
		() => new Response("<h1>not a diff</h1>", { headers: { "content-type": "text/html" } }),
	);
	const detail = await api.details("Team/Project", 7, false);
	assert.equal(detail.description, "Issue body");
	assert.equal(detail.comments, undefined);
	assert.equal(detail.files, undefined);
	await assert.rejects(() => api.diff({ ...target, pull: 7 }), error("invalid"));
	await assert.rejects(() => api.details(target.repo, 7, true), error("invalid"));
	assert.equal(await api.diff({ ...target, pull: 7 }), patch);
	await assert.rejects(() => api.diff({ ...target, commit: sha }), error("invalid"));
	await assert.rejects(() => api.diff({ ...target, commit: sha }), error("invalid"));
	await assert.rejects(() => api.diff({ ...target, commit: sha }), error("invalid"));
	await assert.rejects(() => api.diff({ ...target, commit: sha }), error("invalid"));
	await assert.rejects(() => api.diff({ ...target, commit: "../../elsewhere" }), error("invalid"));
	assert.deepEqual(
		requests.slice(5).map(({ url }) => url.pathname + url.search),
		[
			"/api/v1/repos/Team/Project/pulls/7.diff?binary=false",
			...Array.from({ length: 4 }, () => `/api/v1/repos/Team/Project/git/commits/${sha}.diff?binary=false`),
		],
	);
	assert.equal(new Headers(requests[5]?.init.headers).get("accept"), "text/plain");
});

test("shows a root commit diff without the Git show identity or message preamble", async () => {
	const patch = "diff --git a/a b/a\nnew file mode 100644\n";
	const { api } = fixture(() =>
		asDiff(`commit ${sha}\nAuthor: Fixture <hidden@example.test>\n\n    Root commit\n\n${patch}`),
	);
	assert.equal(await api.diff({ binding: "fixture", repo: "Team/Project", commit: sha }), patch);
});

const pushPayload = JSON.stringify({
	Len: 4,
	Commits: [{ Sha1: sha, AuthorEmail: "redacted@example.test", Message: "not a push title" }],
	HeadCommit: { Sha1: sha },
	CompareURL: "https://outside.test/dont-follow",
});
function event(id: number, minutes: number, rest: object = {}) {
	return {
		id,
		created: new Date(now - minutes * 60_000).toISOString(),
		op_type: "commit_repo",
		ref_name: "refs/heads/main",
		repo: { full_name: "Team/Project" },
		repo_id: 11,
		act_user: { login: "robot", email: "unprojected@example.test" },
		content: pushPayload,
		...rest,
	};
}
const codeRepo = (flags: object = {}) =>
	result(repo(undefined, { id: 11, private: true, has_issues: false, has_pull_requests: false, ...flags }));

test("pages actual branch pushes by activity time without counting tags, mirrors, or Gitea's branch-creation twin", async () => {
	const { api, requests } = fixture(
		() => codeRepo({ default_branch: "main" }),
		() => result([{ sha, commit: { committer: { date: "2026-12-24T11:00:00Z" }, message: "Old commit" } }]),
		() =>
			result([event(7, 1, { op_type: "push_tag", ref_name: "refs/tags/v1" }), event(6, 3, { content: "" })], 200, 9),
		() =>
			result(
				[event(5, 4, { op_type: "mirror_sync_push" }), event(4, 5, { ref_name: "refs/heads/topic/retry" })],
				200,
				9,
			),
		() => result([event(3, 10), event(2, 1_441)], 200, 9),
		() => result([], 200, 0),
	);
	const found = await api.collect("Team/Project", now);
	assert.deepEqual(found.code, { commits: { status: "ready", at: now }, pushes: { status: "ready", at: now } });
	assert.deepEqual(found.commits, { branch: "main", rows: [] });
	assert.deepEqual(found.pushes, {
		rows: [
			{ id: 4, branch: "topic/retry", author: "robot", count: 4, at: now - 5 * 60_000 },
			{ id: 3, branch: "main", author: "robot", count: 4, at: now - 10 * 60_000 },
		],
		limited: false,
	});
	assert.doesNotMatch(JSON.stringify(found), /AuthorEmail|@example|outside|Old commit|not a push title/);
	assert.deepEqual(
		requests.slice(2, 5).map(({ url }) => url.pathname + url.search),
		[1, 2, 3].map((page) => `/api/v1/repos/Team/Project/activities/feeds?page=${page}&limit=20`),
	);
	for (const { init } of requests) checkTransport(init, true);
});

test("separates incomplete sampling from empty activity and refuses cross-repository or credential-bearing rows", async () => {
	const capped = fixture(
		() => codeRepo(),
		...[1, 2, 3].map((id) => () => result([event(id, id, { op_type: "create_issue" })])),
	);
	assert.deepEqual((await capped.api.collect("Team/Project", now)).pushes, { rows: [], limited: true });
	assert.equal(capped.requests.length, 4);
	const repeated = fixture(
		() => codeRepo(),
		() => result([event(1, 1)]),
		() => result([event(1, 1)]),
	);
	assert.equal((await repeated.api.collect("Team/Project", now)).pushes?.limited, true);
	const full = fixture(
		() => codeRepo(),
		() =>
			result(
				Array.from({ length: 10 }, (_, n) => event(n + 1, n)),
				200,
				53,
			),
	);
	const limited = await full.api.collect("Team/Project", now);
	assert.equal(limited.pushes?.rows.length, 5);
	assert.equal(limited.pushes?.limited, true);
	assert.equal(full.requests.length, 2);
	for (const fields of [
		{ repo: { full_name: "Other/Project" } },
		{ repo_id: 19 },
		{ ref_name: `refs/heads/${token}` },
		{ content: "invalid JSON" },
	]) {
		const malformed = fixture(
			() => codeRepo(),
			() => result([event(1, 1, fields)], 200, 1),
		);
		const found = await malformed.api.collect("Team/Project", now);
		assert.equal(found.pushes, undefined);
		assert.equal(found.code.pushes.status, "failed");
		assert.doesNotMatch(JSON.stringify(found), /fixture_secret_token|Other\/Project/);
	}
	const noCode = fixture(() => codeRepo({ has_code: false }));
	assert.deepEqual((await noCode.api.collect("Team/Project", now)).code, {
		commits: { status: "no-code" },
		pushes: { status: "no-code" },
	});
	assert.equal(noCode.requests.length, 1);
	const denied = fixture(
		() => codeRepo({ default_branch: "main" }),
		() => result({ message: token }, 403),
		() => result({ message: token }, 404),
	);
	const found = await denied.api.collect("Team/Project", now);
	assert.deepEqual(found.code, { commits: { status: "unavailable" }, pushes: { status: "unavailable" } });
	assert.doesNotMatch(JSON.stringify(found), /fixture_secret_token/);
});

test("reads at most ten pages of default-branch commit times for the chart and drops a clipped read", async () => {
	const page = (start: number) =>
		Array.from({ length: 50 }, (_, n) => ({
			sha: (start + n).toString(16).padStart(40, "0"),
			commit: { committer: { date: recentStamp }, message: "Private commit message" },
			author: { login: "alex", email: "hidden@example.test" },
		}));
	const prefix = [
		() => codeRepo({ default_branch: "main" }),
		() => result([{ sha, commit: { committer: { date: recentStamp }, message: "Recent commit" } }]),
		() => result([], 200, 0),
	];
	const clipped = fixture(...prefix, ...Array.from({ length: 10 }, (_, n) => () => result(page(n * 50), 200, 600)));
	const found = await clipped.api.collect("Team/Project", now);
	assert.equal(found.commitTimes, undefined);
	assert.equal(found.commits?.rows.length, 1);
	const chartRequests = clipped.requests.slice(3);
	assert.deepEqual(
		chartRequests.map(({ url }) => url.searchParams.get("page")),
		["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"],
	);
	for (const { url, init } of chartRequests) {
		assert.ok(url.pathname.endsWith("/commits"));
		assert.equal(url.searchParams.get("sha"), sha);
		checkTransport(init, true);
	}
	const repeated = fixture(
		...prefix,
		() => result(page(0).slice(0, 2)),
		() => result(page(0).slice(1, 3)),
		() => result([]),
	);
	assert.equal((await repeated.api.collect("Team/Project", now)).commitTimes, undefined);
	const boundary = "2026-11-28T00:00:00Z";
	const complete = fixture(
		...prefix,
		() => result(page(0).slice(0, 2)),
		() =>
			result(
				[boundary, "2026-11-27T23:59:59Z", "2026-12-27T00:00:01Z"].map((date, index) => ({
					...page(2)[index],
					commit: { committer: { date } },
				})),
			),
		() => result([]),
	);
	const times = await complete.api.collect("Team/Project", now);
	assert.deepEqual(times.commitTimes, [Date.parse(recentStamp), Date.parse(recentStamp), Date.parse(boundary)]);
	assert.doesNotMatch(JSON.stringify(times), /Private commit message|hidden@example/);

	const refused = fixture(
		...prefix,
		() => result(page(0)),
		() => result({ message: token }, 403),
	);
	const unread = await refused.api.collect("Team/Project", now);
	assert.equal(unread.commitTimes, undefined);
	assert.equal(unread.commits?.rows.length, 1);
	assert.doesNotMatch(JSON.stringify(unread), /fixture_secret_token/);
});

test("browses one bounded older page with repository metadata and no recent-window filter", async () => {
	const older = { ...issue(3, 90), state: "closed", comments: 2 };
	const { api, requests } = fixture(
		() =>
			result(
				repo("Team/Project", {
					private: true,
					archived: true,
					default_branch: "main",
					open_issues_count: 4,
					description: "x".repeat(1500),
				}),
			),
		(url) => {
			const headers = new Headers({ "x-total-count": "26" });
			const first = new URL(url);
			first.searchParams.set("page", "1");
			headers.set("link", `<${first}>; rel="first",<${first}>; rel="prev"`);
			return Response.json([older], { headers });
		},
	);
	const page = await api.browse("team/project", { kind: "issues", state: "closed", page: 2 });
	assert.equal(page.page, 2);
	assert.equal(page.total, 26);
	assert.equal(page.hasNext, false);
	assert.deepEqual(page.repo, {
		name: "Team/Project",
		visibility: "private",
		archived: true,
		description: `${"x".repeat(999)}…`,
		website: "https://project.example",
		defaultBranch: "main",
		openIssues: 4,
		stars: 7,
	});
	assert.deepEqual(page.items, [
		{
			number: 3,
			pr: false,
			title: "Item 3",
			created: Date.parse("2026-11-27T11:00:00Z"),
			updated: now - 90 * 86_400_000,
			state: "closed",
			comments: 2,
		},
	]);
	assert.deepEqual(
		requests.map(({ url }) => url.pathname + url.search),
		["/api/v1/repos/team/project", "/api/v1/repos/team/project/issues?state=closed&page=2&limit=25&type=issues"],
	);
	for (const { init } of requests) checkTransport(init, true);
	assert.doesNotMatch(JSON.stringify(page), /fixture_secret_token/);
});

test("browse bounds the page, reports a next page without a total, and refuses relabelled rows", async () => {
	const full = Array.from({ length: 25 }, (_, index) => ({ ...issue(index + 1, 60, true), state: "open" }));
	const { api } = fixture(
		() => result(repo()),
		() => result(full),
		() => result(repo()),
		() => result(full),
	);
	assert.equal((await api.browse("Team/Project", { kind: "pulls", state: "open", page: 1 })).hasNext, true);
	const page = await api.browse("Team/Project", { kind: "pulls", state: "open", page: 100 });
	assert.equal(page.items.length, 25);
	// The explicit page cap ends browsing even when Gitea has more rows.
	assert.equal(page.hasNext, false);
	assert.equal(page.total, undefined);

	for (const query of [
		{ kind: "all", state: "all", page: 0 },
		{ kind: "all", state: "all", page: 101 },
		{ kind: "all", state: "all", page: 1.5 },
	] as const) {
		const refused = fixture(() => result(repo()));
		await assert.rejects(refused.api.browse("Team/Project", query), error("invalid"));
		assert.equal(refused.requests.length, 0);
	}

	// A server ignoring type/state filters, repeating a row, echoing the token
	// or reporting an impossible total fails closed instead of relabelling.
	const badPages: unknown[][] = [
		[{ ...issue(1, 60, true), state: "closed" }],
		[{ ...issue(1, 60), state: "open" }],
		[
			{ ...issue(1, 60), state: "closed" },
			{ ...issue(1, 61), state: "closed" },
		],
		[{ ...issue(1, 60), state: "closed", title: token }],
		[{ ...issue(1, 60), state: "closed", repository: { full_name: "Team/Other" } }],
	];
	for (const rows of badPages) {
		const bad = fixture(
			() => result(repo()),
			() => result(rows, 200, 1),
		);
		await assert.rejects(
			bad.api.browse("Team/Project", { kind: "issues", state: "closed", page: 1 }),
			error("invalid"),
		);
	}
	const impossible = fixture(
		() => result(repo()),
		() => result([{ ...issue(1, 60), state: "closed" }], 200, 0),
	);
	await assert.rejects(
		impossible.api.browse("Team/Project", { kind: "issues", state: "closed", page: 1 }),
		error("invalid"),
	);

	const disabled = fixture(() => result(repo("Team/Project", { has_issues: false, has_pull_requests: true })));
	assert.deepEqual(await disabled.api.browse("Team/Project", { kind: "issues", state: "all", page: 1 }), {
		repo: {
			name: "Team/Project",
			visibility: "public",
			archived: false,
			description: "Tracked repository",
			website: "https://project.example",
			defaultBranch: undefined,
			openIssues: undefined,
			stars: 7,
		},
		items: [],
		page: 1,
		hasNext: false,
		total: 0,
	});
	assert.equal(disabled.requests.length, 1);
});

test("keeps visibility unverified if Gitea omits its internal flag", async () => {
	for (const [internal, visibility] of [
		[undefined, "unknown"],
		[true, "internal"],
		[false, "public"],
	] as const) {
		const { api, requests } = fixture(
			() => result(repo("Team/Project", { internal })),
			() => result([], 200, 0),
		);
		assert.equal(
			(await api.browse("Team/Project", { kind: "all", state: "all", page: 1 })).repo.visibility,
			visibility,
		);
		assert.equal(requests.length, 2);
	}
});

test("browses Gitea's effective 10-row pages with a requested limit of 25", async () => {
	const query = { kind: "pulls", state: "open" } as const;
	for (const page of [1, 2, 3]) {
		const { api, requests } = fixture(
			() => result(repo()),
			(request) => {
				const link = (number: number, rel: string) => {
					const url = new URL(request);
					url.searchParams.set("page", String(number));
					url.searchParams.sort();
					return `<${url}>; rel="${rel}"`;
				};
				const links = [
					...(page < 3 ? [link(page + 1, "next"), link(3, "last")] : []),
					...(page > 1 ? [link(1, "first"), link(page - 1, "prev")] : []),
				];
				const rows = Array.from({ length: 10 }, (_, n) => ({
					...issue((page - 1) * 10 + n + 1, 80, true),
					state: "open",
				}));
				return Response.json(rows, { headers: { "x-total-count": "30", link: links.join(",") } });
			},
		);
		const found = await api.browse("Team/Project", { ...query, page });
		assert.equal(found.items.length, 10);
		assert.equal(found.total, 30);
		assert.equal(found.hasNext, page < 3);
		assert.equal(requests.length, 2);
		assert.equal(requests[1].url.searchParams.get("limit"), "25");
	}

	// When the proxy omits Link, there is still enough evidence to allow page 3.
	const noLink = fixture(
		() => result(repo()),
		() =>
			result(
				Array.from({ length: 10 }, (_, n) => issue(n + 11, 80)),
				200,
				30,
			),
	);
	assert.equal((await noLink.api.browse("Team/Project", { kind: "all", state: "all", page: 2 })).hasNext, true);
});

test("rejects contradictions in historical page counts and validated links", async () => {
	const query = { kind: "all", state: "all", page: 2 } as const;
	const rows = Array.from({ length: 10 }, (_, n) => issue(n + 11, 80));
	const link = (page: number, rel: string, state = "all") =>
		`</api/v1/repos/Team/Project/issues?state=${state}&page=${page}&limit=25>; rel="${rel}"`;
	for (const headers of [
		{ "x-total-count": "19" }, // Even a clamped second page needs at least 20 matches.
		{ "x-total-count": "invalid" },
		{ "x-total-count": "30", link: link(4, "next") },
		{ "x-total-count": "30", link: link(3, "next", "open") },
		{ "x-total-count": "30", link: [link(3, "next"), link(4, "last")].join(",") },
		{ "x-total-count": "20", link: link(3, "next") },
		{ "x-total-count": "30", link: [link(3, "next"), link(3, "next")].join(",") },
	]) {
		const { api, requests } = fixture(
			() => result(repo()),
			() =>
				Response.json(rows, {
					headers: new Headers(
						Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined),
					),
				}),
		);
		await assert.rejects(api.browse("Team/Project", query), error("invalid"));
		assert.equal(requests.length, 2);
	}
	const empty = fixture(
		() => result(repo()),
		() => result([], 200, 26),
	);
	await assert.rejects(empty.api.browse("Team/Project", query), error("invalid"));
});

const commentText = "\n  **markup** <b>literal</b>\n\n\t末尾  \n";
const commentArgs = { repo: "Team/Project", number: 7, pr: true, body: commentText };
const commentUser = { id: 21, login: "alice" };
const commentRepo = repo("Team/Project", { id: 34, archived: false, permissions: { push: false } });
const commentItem = {
	...issue(7, 1, true),
	id: 98,
	state: "open",
	is_locked: false,
	repository: { id: 34, full_name: commentArgs.repo },
};
const commentReply = {
	id: 52,
	user: commentUser,
	issue_url: "",
	pull_request_url: `${origin}/Team/Project/pulls/7`,
	body: commentText,
};
const commentFixture = (post: Step, record: object = {}, item: object = {}) =>
	fixture(
		() => result(commentUser),
		() => result({ ...commentRepo, ...record }),
		() => result({ ...commentItem, ...item }),
		post,
	);

test("preflights the issue unit without code-push permission and posts the full reviewed body exactly once", async () => {
	for (const pr of [true, false]) {
		const { api, requests } = commentFixture(
			() =>
				result(
					pr
						? commentReply
						: {
								...commentReply,
								pull_request_url: "",
								issue_url: `${origin}/Team/Project/issues/7`,
							},
					201,
				),
			{},
			{ pull_request: pr ? commentItem.pull_request : null },
		);
		const target = await api.commentTarget({ ...commentArgs, pr }, "Fixture agent");
		assert.deepEqual(target, {
			origin,
			accountId: 21,
			account: "alice",
			repoId: 34,
			repo: "Team/Project",
			repoPrivate: false,
			repoInternal: false,
			itemId: 98,
			number: 7,
			pr,
			title: "Item 7",
			state: "open",
			rawState: "open",
			updatedAt: commentItem.updated_at,
		});
		assert.equal(await api.postComment(target, commentText, () => false), "refused");
		assert.equal(requests.length, 3);
		assert.equal(await api.postComment(target, commentText, () => true), "posted");
		assert.deepEqual(
			requests.map(({ url, init }) => [url.pathname, init.method]),
			[
				["/api/v1/user", "GET"],
				["/api/v1/repos/Team/Project", "GET"],
				["/api/v1/repos/Team/Project/issues/7", "GET"],
				["/api/v1/repos/Team/Project/issues/7/comments", "POST"],
			],
		);
		for (const { init } of requests) checkTransport(init, true);
		assert.equal(requests[3].init.body, JSON.stringify({ body: commentText }));
	}
});

test("refuses unverified comment targets and literal bodies containing controls, bad UTF-16 or token echoes", async () => {
	for (const body of [
		" \t\n",
		"bad\u202econtrol",
		"bad\u0001control",
		"bad\r\nline",
		"\ud800",
		token,
		"x".repeat(8193),
	]) {
		const { api, requests } = fixture();
		await assert.rejects(api.commentTarget({ ...commentArgs, body }, "Fixture agent"), ApiError);
		assert.equal(requests.length, 0);
	}
	const requester = fixture();
	await assert.rejects(requester.api.commentTarget(commentArgs, token), ApiError);
	assert.equal(requester.requests.length, 0);
	const never = () => assert.fail("POST must not be sent");
	for (const [record, item] of [
		[{ archived: true }, {}],
		[{ archived: undefined }, {}],
		[{ has_pull_requests: false }, {}],
		[{}, { is_locked: true }],
		[{}, { is_locked: undefined }],
		[{}, { state: "unknown" }],
		[{}, { pull_request: null }],
		[{}, { repository: { full_name: "Team/Project", id: 35 } }],
		[{}, { title: token }],
		[{}, { number: 8 }],
	] as const) {
		const { api, requests } = commentFixture(never, record, item);
		await assert.rejects(api.commentTarget(commentArgs, "Fixture agent"), ApiError);
		assert.ok(requests.every(({ init }) => init.method === "GET"));
	}
	const denied = fixture(
		() => result(commentUser),
		() => result(commentRepo),
		() => result({}, 403),
	);
	await assert.rejects(denied.api.commentTarget(commentArgs, "Fixture agent"), error("denied"));
});

test("classifies PAT and permission denials as terminal and treats ambiguous dispatch results as uncertain", async () => {
	const cases: [Step, "refused" | "uncertain"][] = [
		[() => result({}, 401), "refused"],
		[() => result({}, 403), "refused"],
		[() => result({}, 404), "refused"],
		[() => result({}, 500), "uncertain"],
		[() => result(commentReply, 200), "uncertain"],
		[() => result({ ...commentReply, id: 0 }, 201), "uncertain"],
		[() => result({ ...commentReply, user: { ...commentUser, id: 22 } }, 201), "uncertain"],
		[() => result({ ...commentReply, user: { ...commentUser, login: "other" } }, 201), "uncertain"],
		[() => result({ ...commentReply, body: commentText.trim() }, 201), "uncertain"],
		[() => result({ ...commentReply, pull_request_url: `${origin}/Team/Project/pulls/8` }, 201), "uncertain"],
		[
			() => result({ ...commentReply, pull_request_url: "https://elsewhere.test/Team/Project/pulls/7" }, 201),
			"uncertain",
		],
		[() => new Response("broken JSON", { status: 201 }), "uncertain"],
		[
			() => {
				throw new Error("connection reset");
			},
			"uncertain",
		],
	];
	for (const [respond, expected] of cases) {
		const { api, requests } = commentFixture(respond);
		const target = await api.commentTarget(commentArgs, "Fixture agent");
		assert.equal(await api.postComment(target, commentText, () => true), expected);
		assert.equal(requests.filter(({ init }) => init.method === "POST").length, 1);
	}
	const controller = new AbortController();
	const { api, requests } = commentFixture(() => {
		controller.abort();
		return result(commentReply, 201);
	});
	assert.equal(
		await api.postComment(
			await api.commentTarget(commentArgs, "Fixture agent"),
			commentText,
			() => true,
			controller.signal,
		),
		"uncertain",
	);
	assert.equal(requests.length, 4);
});

test("captures exact authenticated visibility evidence without treating an omitted internal flag as false", async () => {
	for (const [repoPrivate, repoInternal] of [
		[true, false],
		[false, true],
		[false, false],
		[false, undefined],
		[true, undefined],
	] as const) {
		const { api } = commentFixture(() => assert.fail("No POST in preflight"), {
			private: repoPrivate,
			internal: repoInternal,
		});
		const target = await api.commentTarget(commentArgs, "Fixture agent");
		assert.equal(target.repoPrivate, repoPrivate);
		assert.equal(target.repoInternal, repoInternal ?? null);
	}
	const { api } = commentFixture(() => assert.fail("No POST in preflight"), { private: false, internal: "no" });
	await assert.rejects(api.commentTarget(commentArgs, "Fixture agent"), error("invalid"));
});

test("a reviewed comment uses one direct TLS dispatch on HTTP 421 or a redirect, with default or pinned trust", async (test) => {
	const posts: { path: string; body: string; auth: string | undefined }[] = [];
	let firstStatus = 421;
	const instance = await loopbackHttps(test, (request, response) => {
		const path = request.url ?? "";
		const send = (payload: object, status = 200) =>
			response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload));
		if (request.method === "POST") {
			let body = "";
			request.setEncoding("utf8");
			request.on("data", (chunk) => {
				body += chunk;
			});
			request.on("end", () => {
				posts.push({ path, body, auth: request.headers.authorization });
				if (posts.length === 1)
					response.writeHead(firstStatus, firstStatus === 307 ? { location: "/redirect" } : {}).end();
				else send({ ...commentReply, pull_request_url: `${instance}/Team/Project/pulls/7` }, 201);
			});
			return;
		}
		if (path === "/api/v1/user") return send(commentUser);
		if (path === "/api/v1/repos/Team/Project") return send(commentRepo);
		if (path === "/api/v1/repos/Team/Project/issues/7") return send(commentItem);
		response.writeHead(404).end();
	});
	const path = "/api/v1/repos/Team/Project/issues/7/comments";
	const body = JSON.stringify({ body: commentText });
	const expected = { path, body, auth: `token ${token}` };
	// Count Undici's actual request attempts, including one that fails while
	// sending a partially consumed replay body before the server sees it.
	const dispatch = channel("undici:request:create");
	let fetchAttempts = 0;
	const observed = (message: unknown) => {
		const request = (message as { request?: { method: string; path: string; origin: string } }).request;
		if (request?.method === "POST" && request.path === path && request.origin === instance) fetchAttempts++;
	};
	dispatch.subscribe(observed);
	test.after(() => {
		dispatch.unsubscribe(observed);
	});
	const check = async (api: GiteaApi) => {
		const target = await api.commentTarget(commentArgs, "Fixture agent");
		for (const status of [421, 307]) {
			posts.length = 0;
			firstStatus = status;
			let checks = 0;
			assert.equal(
				await api.postComment(target, commentText, () => {
					checks++;
					return true;
				}),
				"uncertain",
			);
			assert.equal(checks, 1);
			assert.equal(fetchAttempts, 0, "an approved POST must bypass Undici's request dispatcher");
			assert.deepEqual(posts, [expected]);
		}
		return target;
	};
	const target = await check(new GiteaApi(instance, token, undefined, testCertificate));
	posts.length = 0;
	assert.equal(await new GiteaApi(instance, token).postComment(target, commentText, () => true), "uncertain");
	assert.deepEqual(posts, [], "system trust must not accept the unconfigured fixture certificate");
	trustLoopback(test);
	await check(new GiteaApi(instance, token));

	// Control on the repository's pinned Node version: the same real server
	// triggers the native fetch replay even with redirect:error. Production
	// must not use that path for the approved comment.
	if (process.versions.node === "26.15.1") {
		posts.length = 0;
		firstStatus = 421;
		try {
			const response = await fetch(instance + path, {
				method: "POST",
				redirect: "error",
				headers: { authorization: expected.auth },
				body,
			});
			assert.equal(response.status, 201);
			await response.body?.cancel();
			assert.deepEqual(posts, [expected, expected]);
		} catch (error) {
			assert.ok(error instanceof TypeError);
			assert.equal((error.cause as { code?: string })?.code, "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH");
			assert.deepEqual(posts, [expected]);
		}
		assert.equal(fetchAttempts, 2, "native fetch attempts a retransmission after HTTP 421");
	}
});
