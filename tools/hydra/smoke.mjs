// Run on a native Linux or macOS runner. Substitute a private Unix listener for
// systemd socket activation; both Iroh endpoints and the bundled pi-env are real.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { invite, slotOf } from "../../plugins/hydra/invite.ts";
import { readReport } from "../../plugins/hydra/metrics.server.ts";

const dir = await mkdtemp(join(await realpath(tmpdir()), "hydra-"));
const socket = join(dir, "env");
const home = join(dir, "execution home");
const shell = "/bin/bash";
const bundle = resolve(process.argv[2]);
const binary = join(dir, "pi-roam-hydra");
const children = new Set();
const guestLog = new WeakMap();
const maxGuestLog = 8192;
// Allow a slow first dial to use its 10-second budget and retry.
const guestLogAttempts = 500;
const relayFixture = process.argv[3];
let relay;
async function testRoute() {
	if (!relayFixture) return "127.0.0.1:49197";
	relay = spawn(resolve(relayFixture), [], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = createInterface({ input: relay.stdout });
	const [url] = await once(lines, "line", { signal: AbortSignal.timeout(5000) });
	assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
	return url;
}
function start(...args) {
	const guest = args[0] === "agent";
	const p = spawn(binary, args, { stdio: ["ignore", "ignore", guest ? "pipe" : "ignore"] });
	if (guest) {
		guestLog.set(p, "");
		p.stderr.setEncoding("utf8").on("data", (text) => {
			guestLog.set(p, (guestLog.get(p) + text).slice(-maxGuestLog));
		});
	}
	children.add(p);
	p.on("exit", () => children.delete(p));
	return p;
}
async function stop(p) {
	if (p.exitCode !== null || p.signalCode) return;
	const done = once(p, "exit");
	p.kill();
	await done;
}
async function exists(path) {
	return stat(path).then(
		() => true,
		(e) => {
			if (e.code === "ENOENT") return false;
			throw e;
		},
	);
}
async function wait(check, attempts = 100) {
	for (let i = 0; i < attempts; i++) {
		if (await check()) return;
		await delay(50);
	}
	throw new Error("Hydra fixture timed out");
}
async function localQuery(parent, request) {
	const client = createConnection(join(parent, "connect"));
	client.setTimeout(1500, () => client.destroy(new Error("path query timed out")));
	try {
		client.write(request);
		let result = "";
		for await (const data of client) {
			result += data;
			assert.ok(result.length <= 512, "oversize diagnostic reply");
		}
		return result;
	} finally {
		client.destroy();
	}
}
async function pathStatus(parent, slot) {
	const result = await localQuery(parent, `?${slot}`);
	assert.match(result, /^(offline|connecting|relay|direct)\n$/);
	return result.trim();
}
async function enrolment(parent) {
	const result = await localQuery(parent, "!");
	const names = [
		"retry_sent",
		"retry_failed",
		"handshake_full",
		"handshake_failed",
		"handshake_complete",
		"hello_full",
		"hello_failed",
		"claim_failed",
		"ack_failed",
		"ack_sent",
	];
	// Verify the entire output schema, without printing a nonconforming response.
	const rows = result.split("\n");
	assert.ok(/^relay=(disabled|pending|ready)$/.test(rows[0]));
	assert.equal(rows.length, names.length + 2);
	assert.equal(rows.at(-1), "");
	const counters = names.map((key, index) => {
		const line = rows[index + 1];
		assert.ok(new RegExp(`^${key}=[0-9]{1,20}$`).test(line));
		return [key, Number(line.slice(key.length + 1))];
	});
	return { relay: rows[0].slice(6), ...Object.fromEntries(counters) };
}
function guestEvent(child, stage, outcome) {
	const log = guestLog.get(child);
	const lines = log.split("\n").slice(0, -1);
	assert.ok(
		lines.every((line) =>
			/^Hydra: relay=(disabled|pending|ready) stage=(offer|connect|hello|acknowledgement|persist|link) outcome=(failed|timeout|paired|closed)(; retrying)?$/.test(
				line,
			),
		),
		"guest diagnostics must use only fixed labels",
	);
	const event = ` stage=${stage} outcome=${outcome}`;
	return lines.some((line) => line.endsWith(event) || line.endsWith(`${event}; retrying`));
}
const server = createServer((s) => {
	s.on("error", () => s.destroy());
	function hello() {
		const buf = s.read(33);
		if (!buf) return;
		const line = buf.toString();
		s.off("readable", hello);
		assert.match(line, /^[a-f0-9]{32}\n$/);
		// Reproduce systemd's home, login shell and credentials for a selected account.
		const child = spawn(join(dir, "run-env"), [String(process.getuid()), String(process.getgid())], {
			cwd: home,
			env: { PATH: process.env.PATH, HOME: home, SHELL: shell },
			stdio: ["pipe", "pipe", "inherit"],
		});
		child.stdin.on("error", () => s.destroy());
		child.stdin.write(buf);
		s.pipe(child.stdin);
		child.stdout.pipe(s);
		s.on("close", () => child.stdin.end());
	}
	s.on("readable", hello);
});
try {
	execFileSync("tar", ["xzf", bundle, "-C", dir]);
	await mkdir(home, { mode: 0o700 });
	const addr = await testRoute();
	const parent = join(dir, "p");
	await mkdir(parent, { mode: 0o700 });
	const link = join(dir, "a");
	await mkdir(link, { mode: 0o700 });
	server.listen(socket);
	await once(server, "listening");
	await writeFile(join(parent, "distribution"), `${addr} https://example.invalid ${"a".repeat(64)} ${"b".repeat(64)}`);
	// Removing both IP transports proves these sessions cannot bypass the relay.
	const runParent = () => start("parent", parent, relayFixture ? "relay-only" : addr);
	const daemon = runParent();
	await wait(() => exists(join(parent, "public")));
	assert.equal((await stat(join(parent, "connect"))).mode & 0o777, 0o700);
	const slot = slotOf("fixture");
	assert.equal(await pathStatus(parent, slot), "offline");
	const ticket = join(parent, slot, "invite");
	const pin = join(parent, slot, "peer");
	await mkdir(join(parent, slot), { mode: 0o700 });
	await invite(parent, "fixture");
	const conf = `${await readFile(join(parent, "public"), "utf8")} ${addr} ${slot}`;
	const grant = await readFile(ticket);
	async function agent(name, secret) {
		const path = join(dir, name);
		await mkdir(path, { mode: 0o700, recursive: true });
		await writeFile(join(path, "parent"), conf);
		if (secret) await writeFile(join(path, "invite"), secret);
		return start("agent", path, relayFixture ? "relay-only" : "127.0.0.1:0", socket);
	}
	const relayState = relayFixture ? "ready" : "disabled";
	await wait(async () => (await enrolment(parent)).relay === relayState);
	const invalidOffer = await agent("invalid-offer", "not an invitation");
	await wait(() => guestEvent(invalidOffer, "offer", "failed"));
	await stop(invalidOffer);
	assert.equal((await enrolment(parent)).handshake_complete, 0);
	await utimes(ticket, 0, 0);
	const expired = await agent("expired", grant);
	await wait(() => guestEvent(expired, "acknowledgement", "failed"), guestLogAttempts);
	await stop(expired);
	assert.ok(!(await exists(pin)));
	await utimes(ticket, new Date(), new Date());
	const wrong = await agent("wrong", "a".repeat(64));
	await wait(() => guestEvent(wrong, "acknowledgement", "failed"), guestLogAttempts);
	await stop(wrong);
	assert.ok(!(await exists(pin)));
	const refused = await enrolment(parent);
	assert.equal(refused.relay, relayState);
	assert.ok(refused.claim_failed >= 2);
	assert.equal(refused.ack_sent, 0);
	const first = await agent("a", grant);
	await wait(() => guestEvent(first, "persist", "paired"), guestLogAttempts);
	assert.ok(!(await exists(join(link, "invite"))));
	await wait(async () => (await enrolment(parent)).ack_sent === 1);
	const admitted = await enrolment(parent);
	assert.ok(admitted.handshake_complete > refused.handshake_complete);
	assert.equal(admitted.ack_sent, 1);
	const peer = await readFile(pin, "utf8");
	assert.ok(!(await exists(ticket)));
	await stop(first);
	const replay = await agent("replay", grant);
	await delay(500);
	assert.ok(await exists(join(dir, "replay", "invite")));
	await stop(replay);
	assert.equal(await readFile(pin, "utf8"), peer);
	const connected = await agent("a");
	const expected = relayFixture ? "relay" : "direct";
	await wait(async () => (await pathStatus(parent, slot)) === expected);
	console.log(`Hydra package: selected Iroh path: ${expected}`);
	const tests = spawn(process.execPath, ["--test", "tools/hydra/contract.ts"], {
		env: { ...process.env, PI_HYDRA_DIR: parent, HYDRA_FIXTURE_HOME: home, HYDRA_FIXTURE_SHELL: shell },
		stdio: "inherit",
		timeout: 30000,
	});
	assert.equal((await once(tests, "exit"))[0], 0);
	const history = join(parent, slot, "history.v1");
	await wait(async () => (await stat(history).catch(() => null))?.size === 36288, 400);
	assert.equal((await stat(history)).size, 36288);
	const report = (scale) => readReport(parent, "fixture", scale, AbortSignal.timeout(2500));
	for (const scale of ["hour", "day", "week"]) {
		const live = await report(scale);
		assert.equal(live.path, expected);
		assert.equal(live.samples.at(-1)?.path, expected);
	}
	const before = await report("week");
	await stop(connected);
	await stop(daemon);
	runParent();
	// The old socket file may still exist until the new daemon has bound.
	await wait(async () => (await pathStatus(parent, slot).catch(() => null)) === "offline");
	assert.deepEqual(await report("week"), { ...before, path: "offline" });
	await agent("a");
	await wait(async () => (await pathStatus(parent, slot)) === expected);
	await rm(pin);
	assert.equal((await report("day")).path, "unpaired");
	await wait(async () => (await pathStatus(parent, slot)) === "offline");
	// If Pi is killed, the parent that it started must exit too.
	const orphaned = join(dir, "o");
	await mkdir(orphaned, { mode: 0o700 });
	await writeFile(join(orphaned, "distribution"), await readFile(join(parent, "distribution")));
	const supervisor = spawn(
		process.execPath,
		[
			"-e",
			`require("node:child_process").spawn(process.argv[1], ["parent", process.argv[2], "127.0.0.1:0"], {
				env: { PI_HYDRA_SUPERVISOR_PID: String(process.pid) }, stdio: "ignore" });
			setInterval(() => {}, 1000);`,
			binary,
			orphaned,
		],
		{ stdio: ["ignore", "ignore", "inherit"] },
	);
	children.add(supervisor);
	supervisor.on("exit", () => children.delete(supervisor));
	await wait(() => exists(join(orphaned, "public")));
	await enrolment(orphaned);
	supervisor.kill("SIGKILL");
	// Check the socket, not the PID. An exited process keeps its PID until PID 1 reaps it.
	await wait(() =>
		localQuery(orphaned, "!").then(
			() => false,
			(e) => e.code === "ECONNREFUSED",
		),
	);
} finally {
	for (const p of children) await stop(p);
	if (relay) {
		relay.stdin.end();
		await stop(relay);
	}
	server.close();
	await rm(dir, { recursive: true, force: true });
}
