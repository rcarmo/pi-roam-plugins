import assert from "node:assert/strict";
import { getEventListeners, once } from "node:events";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { broker, brokerBudgets } from "../broker.ts";
import { slotOf } from "../grants.ts";
import { stream } from "../transport.ts";

const budget = () => brokerBudgets()("worker", "workspace", "machine");

it("a worker grant is scoped, single use and cut off on loss of Work", async () => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-test-"));
	const path = join(dir, "parent");
	const parent = createServer((s) => s.pipe(s));
	parent.listen(path);
	await once(parent, "listening");
	let allowed = true;
	const grants = await broker(path, "example", () => allowed, budget());
	try {
		const issued = await grants.open();
		const client = connect(issued);
		const received = once(client, "data");
		const closed = once(client, "close");
		assert.equal((await received)[0].toString(), slotOf("example"));
		await assert.rejects(once(connect(issued), "connect"));
		const unused = await grants.open();
		allowed = false;
		await assert.rejects(grants.open());
		const late = connect(unused);
		await once(late, "close");
		await grants.close();
		await closed;
	} finally {
		await grants.close();
		parent.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("rejects an unpaired worker and never spends an old grant on a replacement machine", async () => {
	let pin: string | undefined;
	const grants = await broker(
		"/not-a-hydra-parent",
		"target",
		() => true,
		budget(),
		undefined,
		() => pin,
	);
	try {
		await assert.rejects(grants.open(), /unpaired/);
		pin = "original";
		const grant = await grants.open();
		pin = "replacement";
		const socket = connect(grant);
		const closed = once(socket, "close");
		await closed;
		assert.equal(socket.bytesRead, 0);
	} finally {
		await grants.close();
	}
});

it("latches attempt teardown, bounds pending grants and removes their paths and listeners", async () => {
	const life = new AbortController();
	const canceled = new AbortController();
	const grants = await broker("/absent-hydra-test-parent", "example", () => true, budget(), life.signal);
	try {
		const issuing = grants.open(canceled.signal);
		canceled.abort();
		await assert.rejects(issuing, /Hydra grant closed/);
		assert.equal(getEventListeners(canceled.signal, "abort").length, 0);
		const pending = await Promise.all(Array.from({ length: 8 }, () => grants.open()));
		assert.equal(new Set(pending).size, pending.length);
		assert.equal((await stat(dirname(pending[0]!))).mode & 0o777, 0o700);
		await assert.rejects(grants.open(), /Too many Hydra channels/);
		life.abort();
		await assert.rejects(grants.open(), /Hydra access denied/);
		await grants.close();
		await assert.rejects(stat(dirname(pending[0]!)), { code: "ENOENT" });
		assert.equal(getEventListeners(life.signal, "abort").length, 0);
	} finally {
		await grants.close();
	}
});

it("transport abort sends no late token and releases its listener", async () => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-test-"));
	const path = join(dir, "parent");
	const parent = createServer((socket) => socket.resume());
	parent.listen(path);
	await once(parent, "listening");
	try {
		const life = new AbortController();
		const events = { log: assert.fail, end: assert.fail, data: () => assert.fail("late data") };
		const canceled = stream(path, "", "test-token", events, life.signal);
		life.abort();
		await assert.rejects(canceled, /Hydra parent unavailable/);
		assert.equal(getEventListeners(life.signal, "abort").length, 0);
		const accepted = once(parent, "connection");
		const open = new AbortController();
		const transport = await stream(path, "slot", "token", events, open.signal);
		const [peer] = await accepted;
		const ended = once(peer, "close");
		open.abort();
		await transport.close();
		await ended;
		assert.equal(getEventListeners(open.signal, "abort").length, 0);
	} finally {
		await new Promise<void>((resolve) => parent.close(() => resolve()));
		await rm(dir, { recursive: true, force: true });
	}
});

it("keeps hold and grant budgets independent and bounded at each scope", () => {
	for (const [resource, scoped, target, machine, principal, global] of [
		["hold", 4, 12, 16, 32, 128],
		["grant", 8, 24, 32, 64, 256],
	] as const) {
		const budgets = brokerBudgets();
		function inspect(scope: (index: number) => ReturnType<typeof budgets>, cap: number) {
			const slots = Array.from({ length: cap }, (_, i) => scope(i)(resource));
			try {
				assert.throws(() => scope(cap)(resource), /Too many Hydra/);
				slots.at(-1)!();
				slots.at(-1)!(); // repeated teardown must not release another hold
				const replacement = scope(cap)(resource);
				assert.throws(() => scope(cap)(resource), /Too many Hydra/);
				replacement();
			} finally {
				for (const release of slots) release();
			}
		}
		inspect(() => budgets("worker", "workspace", "machine"), scoped);
		inspect((i) => budgets(`worker-${i}`, "workspace", "machine"), target);
		inspect((i) => budgets(`worker-${i}`, `workspace-${i}`, "machine"), machine);
		inspect((i) => budgets("worker", "workspace", `machine-${i}`), principal);
		inspect((i) => budgets(`worker-${i}`, "workspace", `machine-${i}`), global);
	}
});

it("releases a failed native allocation but keeps a closing broker charged until cleanup", async () => {
	// TMPDIR on macOS is so long that the broker's socket paths would exceed the 103-byte limit.
	const dir = await mkdtemp("/tmp/hydra-budget-");
	const previous = process.env.TMPDIR;
	const reserve = budget();
	const make = (lifetime?: AbortSignal) =>
		broker("/absent-hydra-test-parent", "example", () => true, reserve, lifetime);
	try {
		process.env.TMPDIR = join(dir, "absent");
		await assert.rejects(() => make(), { code: "ENOENT" });
		process.env.TMPDIR = dir;
		const lifetime = new AbortController();
		const opening = [make(), make(), make(), make(lifetime.signal)];
		const overLimit = assert.rejects(() => make(), /Too many Hydra target holds/);
		lifetime.abort();
		const attempts = await Promise.allSettled(opening);
		const brokers = attempts.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
		try {
			await overLimit;
			assert.equal(attempts.at(-1)?.status, "rejected");
			assert.equal((await readdir(dir)).length, 3);
			brokers.push(await make());
			await assert.rejects(() => make(), /Too many Hydra target holds/);
			assert.equal(brokers.length, 4);
			assert.equal((await readdir(dir)).length, 4);
			const last = brokers.at(-1)!;
			const grant = await last.open();
			const closing = last.close();
			await assert.rejects(() => make(), /Too many Hydra target holds/);
			await closing;
			await assert.rejects(stat(dirname(grant)), { code: "ENOENT" });
			brokers.push(await make());
		} finally {
			await Promise.all(brokers.map((item) => item.close()));
		}
	} finally {
		if (previous === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = previous;
		await rm(dir, { recursive: true, force: true });
	}
});
