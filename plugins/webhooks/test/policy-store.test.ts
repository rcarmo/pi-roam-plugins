import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { bookmarklet } from "../bookmarklet.ts";
import { WEBHOOK_RETENTION_MS } from "../contract.ts";
import {
	createWebhookToken,
	decideScriptValue,
	defaultPrompt,
	deliveryId,
	KeyedQueue,
	MinuteWindow,
	parseForm,
	payloadPreview,
	requestToken,
	scriptRequest,
	tokensMatch,
} from "../policy.ts";
import {
	canonicalRedirectUrl,
	normalizeRedirects,
	redirectFingerprint,
	redirectUrl,
	replayRedirect,
} from "../redirect.ts";
import { InvocationLog } from "../store.ts";

test("tokens come from a Bearer header or the token query parameter, and compare in constant time", () => {
	const token = createWebhookToken();
	assert.match(token, /^[A-Za-z0-9_-]{43}$/);
	const bytes = new TextEncoder().encode(token);
	assert.equal(tokensMatch(bytes, token), true);
	assert.equal(tokensMatch(bytes, `${token}x`), false);
	assert.equal(tokensMatch(bytes, ""), false);
	assert.equal(requestToken(new Headers({ authorization: `Bearer ${token}` }), new URLSearchParams()), token);
	assert.equal(requestToken(new Headers(), new URLSearchParams({ token })), token);
	assert.equal(requestToken(new Headers({ authorization: "Basic abc" }), new URLSearchParams()), undefined);
	assert.equal(requestToken(new Headers(), new URLSearchParams()), undefined);
	assert.equal(deliveryId(new Headers({ "idempotency-key": "  abc " }), token), "abc");
	assert.equal(deliveryId(new Headers({ "idempotency-key": `${"x".repeat(195)}${token}` }), token), undefined);
});

test("the request a script sees leaves the token and credentials out", () => {
	const request = scriptRequest({
		method: "POST",
		path: "/x/rcarmo.webhooks/abc",
		query: new URLSearchParams({ token: "secret", page: "2" }),
		headers: new Headers({ authorization: "Bearer secret", cookie: "a=b", "X-Event": "push" }).entries(),
		body: '{"ok":true}',
		webhook: { id: "abc", name: "Deploys" },
		receivedAtMs: 0,
	});
	assert.deepEqual({ ...request.query }, { page: "2" });
	assert.deepEqual({ ...request.headers }, { "x-event": "push" });
	assert.deepEqual(request.json, { ok: true });
	assert.equal(request.receivedAt, "1970-01-01T00:00:00.000Z");
	const prompt = defaultPrompt(request);
	assert.match(prompt, /Webhook "Deploys" received a POST request\./);
	assert.match(prompt, /- page: 2/);
	assert.match(prompt, /\{"ok":true\}/);
	assert.doesNotMatch(prompt, /secret/);
	assert.equal(payloadPreview("GET", "", { a: "1" }), "a=1");
	assert.equal(
		payloadPreview("POST", `body ${"x".repeat(263)}token-here`, {}, (text) =>
			text.replaceAll("token-here", "[redacted]"),
		),
		`body ${"x".repeat(263)}[redacted]`,
	);
});

test("a script's value decides the prompt", () => {
	assert.deepEqual(decideScriptValue(null), { kind: "ignore" });
	assert.deepEqual(decideScriptValue({ other: 1 }), { kind: "ignore" });
	assert.deepEqual(decideScriptValue({ prompt: "Go" }), { kind: "prompt", prompt: "Go" });
	const withData = decideScriptValue({ prompt: "Go", repo: "pi" });
	assert.equal(withData.kind, "prompt");
	assert.match(
		withData.kind === "prompt" ? withData.prompt : "",
		/Webhook data:\n```json\n\{\n {2}"repo": "pi"\n\}\n```$/,
	);
	const huge = decideScriptValue({ prompt: "Go", blob: "x".repeat(30_000) });
	assert.equal(huge.kind, "invalid", "data past the limit is refused whole, never cut");
	assert.equal(decideScriptValue("text").kind, "invalid");
	assert.equal(decideScriptValue({ prompt: 3 }).kind, "invalid");
});

test("a minute window admits at most its limit per key", () => {
	let now = 0;
	const window = new MinuteWindow(() => now);
	assert.equal(window.take("a", 2), true);
	assert.equal(window.take("a", 2), true);
	assert.equal(window.take("a", 2), false);
	assert.equal(window.take("b", 2), true);
	assert.equal(window.take("c", 0), true);
	assert.equal(window.full("a", 2), true);
	now = 20_000;
	assert.equal(window.retryAfter("a", 2), 40);
	now = 60_000;
	assert.equal(window.take("a", 2), true);
	window.note("d");
	assert.equal(window.full("d", 1), true);
	assert.equal(window.full("d", 2), false);
});

test("a minute window bounds its client buckets by evicting the oldest", () => {
	const window = new MinuteWindow(() => 0);
	window.note("old");
	for (let index = 0; index < 10_000; index++) window.note(`peer-${index}`);
	assert.equal(window.full("old", 1), false);
	assert.equal(window.full("peer-0", 1), true);
	assert.equal(window.full("peer-9999", 1), true);
});

test("bookmarklets post the page or fall back to a GET beacon", () => {
	assert.match(bookmarklet("https://pi.example/x/rcarmo.webhooks/a?token=t", ["POST"]), /^javascript:.*method:"POST"/);
	assert.match(bookmarklet("https://pi.example/x/rcarmo.webhooks/a?token=t", ["GET"]), /new Image\(\)\.src/);
});

test("the invocation log keeps 30 days per webhook, spots retries and forgets deleted webhooks", () => {
	let now = 1_000_000_000_000;
	const log = new InvocationLog(":memory:", () => now);
	try {
		log.record({
			webhook: "a",
			method: "POST",
			requestId: "r1",
			status: "delivered",
			error: null,
			payloadPreview: "{}",
		});
		log.record({ webhook: "a", method: "POST", requestId: "r2", status: "failed", error: "x", payloadPreview: "" });
		log.record({ webhook: "b", method: "GET", requestId: "r3", status: "ignored", error: null, payloadPreview: "" });
		assert.equal(log.completed("a", "r1") !== undefined, true);
		assert.equal(log.completed("a", "r2") !== undefined, false);
		assert.equal(log.completed("b", "r3") !== undefined, true);
		assert.deepEqual(
			log.history("a").rows.map((row) => row.requestId),
			["r2", "r1"],
		);
		assert.equal(log.history("a").total, 2);
		log.forget("b");
		assert.equal(log.history("b").total, 0);
		now += WEBHOOK_RETENTION_MS + 1;
		assert.equal(log.history("a").total, 0);
	} finally {
		log.close();
	}
});

test("a keyed queue runs one delivery at a time per conversation, in order, past failures", async () => {
	const queue = new KeyedQueue();
	const order: string[] = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const first = queue.run("1", async () => {
		order.push("a:start");
		await gate;
		order.push("a:end");
		throw new Error("move failed");
	});
	const second = queue.run("1", async () => {
		order.push("b");
		return "sent";
	});
	const other = queue.run("2", async () => {
		order.push("c");
	});
	await other;
	assert.deepEqual(order, ["a:start", "c"]);
	release();
	await assert.rejects(first, /move failed/);
	assert.equal(await second, "sent");
	assert.deepEqual(order, ["a:start", "c", "a:end", "b"]);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(queue.size, 0);
});

test("redirect decisions accept a name only, keep prompt data and never inherit a configured redirect", () => {
	assert.deepEqual(decideScriptValue({ redirect: { to: "default" } }), { kind: "redirect", to: "default" });
	assert.deepEqual(decideScriptValue({ redirect: null }), { kind: "ignore" });
	assert.deepEqual(decideScriptValue({ prompt: "Queue", redirect: null }), { kind: "prompt", prompt: "Queue" });
	assert.deepEqual(decideScriptValue({ prompt: "Queue", redirect: { to: "thanks" } }), {
		kind: "prompt",
		prompt: "Queue",
		redirectTo: "thanks",
	});
	for (const redirect of [
		"default",
		[],
		{},
		{ to: "https://example.org/" },
		{ to: "DEFAULT" },
		{ to: "x", url: "x" },
	]) {
		assert.equal(decideScriptValue({ prompt: "Never submit", redirect }).kind, "invalid");
	}
});

test("redirect configuration only accepts exact canonical HTTPS destinations and replay checks the original name and URL", () => {
	const named = [{ name: "thanks", url: "https://EXAMPLE.org:443/in/../thanks" }];
	const set = normalizeRedirects({ defaultUrl: "HTTPS://EXAMPLE.org", named });
	assert.deepEqual(set, {
		defaultUrl: "https://example.org/",
		named: [{ name: "thanks", url: "https://example.org/thanks" }],
	});
	assert.equal(redirectUrl(set, "default"), "https://example.org/");
	const key = redirectFingerprint("thanks", "https://example.org/thanks");
	assert.equal(replayRedirect(set, key, "token"), "https://example.org/thanks");
	assert.equal(replayRedirect({ ...set, named: [] }, key, "token"), null);
	assert.equal(
		replayRedirect({ ...set, named: [{ name: "other", url: "https://example.org/thanks" }] }, key, "token"),
		null,
	);
	assert.equal(redirectUrl({ ...set, defaultUrl: "https://example.org/my%74oken" }, "default", "mytoken"), null);
	for (const url of [
		"http://example.org",
		"//example.org",
		"https:example.org",
		"https:///example.org",
		"https://example.org\\@other.org",
		"https://@example.org",
		"https://user:pass@example.org",
		"https://example.org/#",
		"https://example.org/?",
		"https://example.org/path?token=x",
		"https://example.org/?next=https://other.org",
		"https://example.org/with\nnewline",
		" https://example.org/",
		"https://example.org/%0a",
		"https://example.org/%C2%85",
		"https://example.org/%zz",
		"https://example.org/x/rcarmo.webhooks",
		"https://example.org/extra/../x/rcarmo.webhooks/id",
		"https://example.org/%78/rcarmo%2Ewebhooks/id",
		"https://example.org/x%2Frcarmo.webhooks/id",
		"https://example.org/%2578/rcarmo.webhooks/id",
		"https://example.org//x/rcarmo.webhooks/id",
	])
		assert.throws(() => canonicalRedirectUrl(url), /absolute HTTPS destination/, url);
	assert.throws(() => normalizeRedirects({ defaultUrl: null, named: [...named, ...named] }), /unique lowercase/);
	assert.throws(
		() => normalizeRedirects({ defaultUrl: null, named: [{ name: "default", url: named[0]!.url }] }),
		/reserved/,
	);
	assert.throws(() => normalizeRedirects({ defaultUrl: null, named: Array(9).fill(named[0]!) }), /Too many/);
});

test("form decoding is bounded and keeps data fields separate from the raw body", () => {
	const raw = "topic=One+two%2B+three&bool=true";
	assert.deepEqual({ ...parseForm(raw) }, { topic: "One two+ three", bool: "true" });
	assert.equal(parseForm("topic=a&%74opic=b"), null);
	assert.equal(parseForm("topic=%E0%09"), null);
	assert.equal(parseForm(`topic=${"x".repeat(2_049)}`), null);
	assert.equal(parseForm(`topic=${"x".repeat(8_193)}`), null);
	assert.equal(parseForm(Array.from({ length: 33 }, (_, i) => `f${i}=1`).join("&")), null);
	const shaped = scriptRequest({
		method: "POST",
		path: "/",
		query: new URLSearchParams("TOKEN=hidden&echo=real-key"),
		headers: [
			["content-type", "application/x-www-form-urlencoded; charset=UTF-8"],
			["x-copy", "real-key"],
			["cookie", "real-key"],
		],
		body: raw,
		webhook: { id: "h", name: "Example" },
		receivedAtMs: 0,
		token: "real-key",
	});
	assert.equal(shaped.body, raw);
	assert.deepEqual({ ...shaped.form }, { topic: "One two+ three", bool: "true" });
	assert.equal(shaped.bodyIsUtf8, true);
	assert.doesNotMatch(JSON.stringify(shaped), /real-key|hidden/);
});

test("pre-redirect SQLite history opens intact and expires, while redirected retries remember the first completion", async () => {
	const scratch = await mkdtemp(join(tmpdir(), "webhook-history-upgrade-"));
	const path = join(scratch, "history.sqlite");
	let log: InvocationLog | undefined;
	try {
		const db = new DatabaseSync(path);
		try {
			db.exec(`CREATE TABLE invocations (
				id TEXT PRIMARY KEY, webhook TEXT NOT NULL, method TEXT NOT NULL, request_id TEXT NOT NULL,
				status TEXT NOT NULL, error TEXT, payload_preview TEXT NOT NULL, timestamp_ms INTEGER NOT NULL
			);
			INSERT INTO invocations VALUES ('row', 'hook', 'POST', 'old', 'delivered', NULL, 'preview', 10)`);
		} finally {
			db.close();
		}
		let time = 11;
		log = new InvocationLog(path, () => time);
		assert.equal(log.completed("hook", "old")?.redirectKey, null);
		assert.deepEqual(log.history("hook").rows[0], {
			id: "row",
			method: "POST",
			requestId: "old",
			status: "delivered",
			error: null,
			payloadPreview: "preview",
			timestampMs: 10,
		});
		const row = { webhook: "hook", requestId: "redirect", method: "GET", error: null, payloadPreview: "" } as const;
		const key = redirectFingerprint("default", "https://example.org/");
		const redirected = log.record({ ...row, status: "redirected", redirectKey: key });
		assert.ok(!("redirectKey" in redirected));
		log.record({ ...row, status: "duplicate" });
		assert.equal(log.completed("hook", "redirect")?.redirectKey, key);
		log.close();
		log = new InvocationLog(path, () => time);
		assert.equal(log.completed("hook", "redirect")?.redirectKey, key);
		time += WEBHOOK_RETENTION_MS + 1;
		assert.equal(log.completed("hook", "redirect"), undefined, "lookup alone enforces expiry");
		assert.equal(log.history("hook").total, 0);
	} finally {
		log?.close();
		await rm(scratch, { recursive: true, force: true });
	}
});
