import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { CLIENT_ARCHIVE, loadClientArchive } from "../client-archive.ts";
import { makeFrames } from "../frame.ts";
import { frameToken } from "../protocol.ts";

it("serves only client assets beneath a live opaque-frame lease", async () => {
	const read: string[] = [];
	let loads = 0;
	const frames = makeFrames(async () => {
		loads++;
		return {
			async read(name) {
				read.push(name);
				return name === "js/app.min.js" ? new TextEncoder().encode("asset") : undefined;
			},
		};
	});
	assert.equal(loads, 0);
	const [url, editorUrl] = await Promise.all([frames.issue(false), frames.issue(true)]);
	assert.equal(loads, 1);
	for (const frame of [url, editorUrl]) {
		assert.equal(new URL(frame, "https://example.test").searchParams.get("dark"), "auto");
	}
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
		"https://app.diagrams.net/js/app.min.js",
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
	assert.deepEqual(await fetch("js/absent.js"), { kind: "error", status: 404 });
	assert.deepEqual(read, ["js/app.min.js", "js/absent.js"]);
});

it("coalesces repeated assets, limits distinct in-flight reads and releases slots", async () => {
	const gate = Promise.withResolvers<void>();
	let reads = 0;
	const frames = makeFrames(async () => ({
		async read() {
			reads++;
			await gate.promise;
			return new TextEncoder().encode("asset");
		},
	}));
	const token = frameToken(await frames.issue(false));
	assert.ok(token);
	const request = (n: number) =>
		frames.handle({ origin: "https://example.test", params: { token, "*": `js/part${n}.js` }, framer: undefined });
	const initial = Array.from({ length: 16 }, (_, i) => request(i));
	const repeated = request(0);
	assert.deepEqual(await request(16), { kind: "error", status: 503 });
	gate.resolve();
	for (const response of await Promise.all([...initial, repeated])) assert.equal(response.kind, "html");
	assert.equal(reads, 16);
	assert.equal((await request(16)).kind, "html");
	assert.equal(reads, 17);
});

it("fails closed without downloads if the bundled editor is missing or corrupt", async (test) => {
	const fetch = test.mock.method(globalThis, "fetch", () => assert.fail("unexpected fallback request"));
	const dir = await mkdtemp(join(tmpdir(), "drawio-invalid-archive-"));
	test.after(() => rm(dir, { force: true, recursive: true }));
	const path = join(dir, "client.zip");
	const frames = makeFrames(() => loadClientArchive(path));
	await assert.rejects(frames.issue(true), /editor is missing.*Reinstall or update/);
	await writeFile(path, "partial archive");
	await assert.rejects(frames.issue(true), /expected size.*Reinstall or update/);
	const corrupt = await readFile(new URL(`../${CLIENT_ARCHIVE}`, import.meta.url));
	corrupt.writeUInt8(0, 0);
	await writeFile(path, corrupt);
	await assert.rejects(frames.issue(true), /failed its SHA-256 check.*Reinstall or update/);
	assert.equal(fetch.mock.callCount(), 0);
});
