import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";
import type { WebhookTestRequest } from "../contract.ts";
import { scriptRequest } from "../policy.ts";
import { runWebhookScript, webhookSandbox } from "../script.ts";
import { STARTERS, type Starter } from "../starters.ts";

const sandbox = webhookSandbox(undefined);
after(() => sandbox.close());

const request = scriptRequest({
	method: "POST",
	path: "/x/rcarmo.webhooks/abc",
	query: new URLSearchParams({ token: "secret", ref: "main" }),
	headers: [
		["authorization", "Bearer secret"],
		["x-signature", createHmac("sha256", "k").update('{"type":"push"}').digest("hex")],
	],
	body: '{"type":"push"}',
	webhook: { id: "abc", name: "Deploys" },
	receivedAtMs: 0,
});

const run = (script: string) => runWebhookScript(() => sandbox, script, request, "fallback", undefined);

test("no script sends the fallback prompt", async () => {
	assert.deepEqual(await run(""), { ok: true, prompt: "fallback", value: null, output: [], error: null });
});

test("a script verifies an HMAC with crypto.* and returns a prompt with data", async () => {
	const outcome = await run(`
		const expected = await crypto.hmac({ key: "k", data: request.body });
		const ok = await crypto.timingSafeEqual({ a: expected, b: request.headers["x-signature"] });
		console.log("verified", ok);
		if (!ok) return null;
		return { prompt: "Deploy " + request.query.ref, type: request.json.type, sha: await crypto.hash({ data: "x" }) };
	`);
	assert.equal(outcome.ok, true);
	assert.match(outcome.prompt ?? "", /^Deploy main\n\nWebhook data:/);
	assert.match(outcome.prompt ?? "", /"type": "push"/);
	assert.deepEqual(outcome.output, ["verified true"]);
	assert.equal(
		JSON.parse(outcome.value ?? "null").sha,
		"2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881",
	);
});

test("the script never sees the token and has no network or modules", async () => {
	const outcome = await run(
		`return { prompt: JSON.stringify([request.query.token ?? null, request.headers.authorization ?? null, typeof fetch, typeof require, typeof process]) };`,
	);
	assert.equal(outcome.prompt, '[null,null,"undefined","undefined","undefined"]');
});

test("null ignores the request; a thrown error or a bad value fails", async () => {
	assert.deepEqual(await run("return null;"), { ok: true, prompt: null, value: null, output: [], error: null });
	const thrown = await run('throw new TypeError("bad signature");');
	assert.equal(thrown.ok, false);
	assert.match(thrown.error ?? "", /TypeError: bad signature/);
	const wrong = await run("return 42;");
	assert.equal(wrong.ok, false);
	assert.match(wrong.error ?? "", /must return an object/);
});

const runSample = (script: string, sample: WebhookTestRequest, bodyIsUtf8 = true) =>
	runWebhookScript(
		() => sandbox,
		script,
		scriptRequest({
			method: sample.method,
			path: "/",
			query: new URLSearchParams(sample.query),
			headers: (sample.headers ?? []).map(({ name, value }) => [name, value]),
			body: sample.body ?? "",
			bodyIsUtf8,
			webhook: { id: "test", name: "Example" },
			receivedAtMs: 0,
		}),
		"fallback",
		undefined,
	);

test("all six starters produce their selected decisions in QuickJS in picker order", async () => {
	assert.deepEqual(
		STARTERS.map(({ id }) => id),
		["quick", "shortcut", "bookmark", "form", "ci", "critical"],
	);
	const [quick, shortcut, bookmark, form, ci, alert] = STARTERS as [
		Starter,
		Starter,
		Starter,
		Starter,
		Starter,
		Starter,
	];
	assert.match((await runSample(quick.script, quick.request)).prompt ?? "", /test ping/);
	const redirect = await runSample(shortcut.script, shortcut.request);
	assert.deepEqual([redirect.ok, redirect.prompt, redirect.redirectTo], [true, null, "default"]);
	const oldBookmark = {
		method: "POST",
		headers: [{ name: "content-type", value: "text/plain" }],
		body: '{"url":"https://example.org/notes","title":"Reading notes","selection":"Example excerpt."}',
	} as const;
	for (const request of [
		bookmark.request,
		bookmark.alternative!.request,
		{ ...oldBookmark, headers: [...oldBookmark.headers] },
	]) {
		const result = await runSample(bookmark.script, request);
		assert.equal(result.redirectTo, "bookmarks");
		assert.match(result.prompt ?? "", /untrusted/);
		assert.match(result.prompt ?? "", /https:\/\/example\.org\/notes/);
		assert.equal(JSON.parse(result.value ?? "null").selection, request.method === "POST" ? "Example excerpt." : "");
	}
	const formRedirect = await runSample(form.script, form.request);
	assert.equal(formRedirect.redirectTo, "thanks");
	assert.match(formRedirect.prompt ?? "", /untrusted/);
	assert.match(formRedirect.prompt ?? "", /Sample feature request/);
	assert.match((await runSample(ci.script, ci.request)).prompt ?? "", /failed CI run/);
	assert.match((await runSample(alert.script, alert.request)).prompt ?? "", /critical service alert/);
	assert.equal(
		(await runSample(alert.script, { ...alert.request, body: alert.request.body?.replace('"firing"', '"resolved"') }))
			.prompt,
		null,
	);
});

test("CI HMAC verifies exact signed UTF-8 bytes and only admits completed failures", async () => {
	const ci = STARTERS.find(({ id }) => id === "ci")!;
	const body = ci.request.body!;
	const good = ci.request;
	const sign = (raw: string) =>
		`sha256=${createHmac("sha256", "pi-webhooks-public-demo-key").update(raw).digest("hex")}`;
	const withSignature = (raw: string, signature: string) => ({
		...good,
		body: raw,
		headers: good.headers?.map((row) => (row.name === "x-hub-signature-256" ? { ...row, value: signature } : row)),
	});
	assert.equal(good.headers?.find(({ name }) => name === "x-hub-signature-256")?.value, sign(body));
	const unicode = `${body.replace("Build", "βuild")}\n`;
	assert.match((await runSample(ci.script, withSignature(unicode, sign(unicode)))).prompt ?? "", /βuild/);
	for (const sample of [
		ci.alternative!.request,
		{ ...good, body: ` ${body}` },
		{ ...good, body: `${body}\r\n` },
		withSignature(body, sign(body).slice(0, -1)),
		withSignature(body, sign(body).replace(/.$/, "z")),
		withSignature(body, `${sign(body)}\n`),
		withSignature(body, `${sign(body)}, ${sign(body)}`),
		withSignature(body, sign(body).slice(7)),
		withSignature(body.replace("failure", "success"), sign(body.replace("failure", "success"))),
	]) {
		const result = await runSample(ci.script, sample);
		assert.equal(result.ok, true);
		assert.equal(result.prompt, null);
		assert.equal(result.redirectTo, undefined);
	}
	assert.equal((await runSample(ci.script, good, false)).prompt, null);
});
