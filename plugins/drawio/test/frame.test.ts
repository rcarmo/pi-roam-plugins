import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFrames } from "../frame.ts";
import { frameToken } from "../protocol.ts";
import { loadWar } from "../war.ts";

it("serves only client assets beneath a live opaque-frame lease", async () => {
	const read: string[] = [];
	const frames = makeFrames(async () => ({
		read: async (name) => {
			read.push(name);
			return new TextEncoder().encode("asset");
		},
	}));
	const url = await frames.issue(false);
	const token = frameToken(url);
	assert.ok(token);
	const fetch = (path: string, key = token) =>
		frames.handle({ origin: "https://example.test", params: { token: key, "*": path }, framer: undefined });
	assert.equal((await fetch("index.html", "other")).kind, "error");
	for (const name of [
		"../escape.js",
		"js/../../../private.txt",
		"js\\escape.js",
		"WEB-INF/private.js",
		"js/page.html",
		"js/%2E%2E/config.js",
	]) {
		assert.equal((await fetch(name)).kind, "error");
	}
	assert.deepEqual(read, []);
	const page = await fetch("index.html");
	assert.equal(page.kind, "html");
	if (page.kind !== "html") assert.fail();
	assert.match(page.body, /data-readonly="true"/);
	assert.match(String(page.headers?.["Content-Security-Policy"]), /sandbox allow-scripts; default-src 'none'/);
	assert.match(
		String(page.headers?.["Content-Security-Policy"]),
		new RegExp(`connect-src https://example.test/x/rcarmo.drawio/frame/${token}/;`),
	);
	assert.equal(page.headers?.["Access-Control-Allow-Origin"], "*");
	assert.equal((await fetch("js/PreConfig.js")).kind, "html");
	assert.deepEqual(read, []);
	assert.equal((await fetch("js/app.min.js")).kind, "html");
	assert.deepEqual(read, ["js/app.min.js"]);
});

it("requires a pinned archive and fails closed before it issues a frame", async () => {
	await assert.rejects(loadWar(undefined), /RCARMO_DRAWIO_WAR/);
	await assert.rejects(loadWar(new URL("fixtures/example.drawio", import.meta.url).pathname), /archive/);
	const frames = makeFrames(async () => {
		throw new Error("offline archive unavailable");
	});
	await assert.rejects(frames.issue(true), /offline archive unavailable/);
});
