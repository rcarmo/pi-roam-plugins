import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	type PersonId,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Gives, SessionAccess, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { RetainedByteRing } from "../contract.ts";
import { MAX_INPUT_BYTES, MAX_SOCKET_OUTPUT_BYTES, TerminalInputBudget } from "../flow.ts";
import { type AttachedSocketPeer, type AttachTicket, attachTerminalSocket } from "../socket.server.ts";

// Move the live value independently of listener delivery, as with a queued watch callback.
function source<T>(value: T) {
	const ended = Promise.withResolvers<{ readonly kind: "ended" }>();
	const end = () => ended.resolve({ kind: "ended" });
	let notify: (change: { kind: "value"; value: T } | { kind: "failed" }) => Promise<void>;
	return {
		value,
		end,
		async publish(next: T) {
			this.value = next;
			await notify({ kind: "value", value: next });
		},
		fail: () => notify({ kind: "failed" }),
		async watch(ctx: Context) {
			ctx.abortSignal?.addEventListener("abort", end, { once: true });
			return {
				value: this.value,
				closed: ended.promise,
				stop: async () => {
					end();
					return ended.promise;
				},
				start(fn: typeof notify) {
					notify = fn;
				},
			};
		},
	};
}

const session = ids.session("socket");
const machine = ids.thing("machine", Machine);
const grants = (...ticks: string[]) => ({ [machine]: { implements: Machine.name, ticks } });
function fixture(access: "read" | "use", wait?: Promise<void>) {
	const answer = source<{ ticks: string[] } | null>({ ticks: ["read"] });
	const answers = source(grants(access));
	const sessionState = source({ kind: "live" });
	const machineState = source({ kind: "live" });
	const checking = Promise.withResolvers<void>();
	const root = {
		...BACKGROUND_CONTEXT,
		async get(contract: unknown, params: unknown) {
			if (contract === SessionAccess) {
				assert.deepEqual(params, { session, callerKey: "person:viewer" });
				return { state: sessionState, answer };
			}
			assert.equal(contract, Gives);
			assert.deepEqual(params, { workspace: session, callerKey: "person:viewer" });
			checking.resolve();
			await wait;
			return { state: machineState, answers };
		},
	} as unknown as Ctx<PiRoamPrincipal>;
	const ready = Promise.withResolvers<void>();
	const sent: string[] = [];
	const closed: number[] = [];
	const socket = Object.assign(new EventEmitter(), {
		OPEN: 1,
		CLOSING: 2,
		bufferedAmount: 0,
		readyState: 1,
		close(code: number) {
			closed.push(code);
			this.readyState = 3;
		},
		send(frame: string | Uint8Array) {
			const kind = typeof frame === "string" ? JSON.parse(frame)[0] : "bytes";
			sent.push(kind);
			if (kind === "ready") ready.resolve();
		},
	});
	const actions: string[] = [];
	const terminal = {
		machine,
		peers: new Set<AttachedSocketPeer>(),
		driver: null as AttachedSocketPeer | null,
		ring: new RetainedByteRing(),
		cols: 80,
		rows: 24,
		running: true,
		exitCode: null,
		write() {
			actions.push("write");
		},
		resize() {
			actions.push("resize");
		},
	};
	terminal.ring.append(Uint8Array.of(65));
	const ticket: AttachTicket = {
		session,
		ticket: "fixture",
		terminalId: "wt_demo",
		caller: { kind: "person", person: "viewer" as PersonId },
		access,
		takeover: true,
		expiresAt: Date.now() + 60_000,
	};
	const start = (overrides: Partial<AttachTicket> = {}) =>
		attachTerminalSocket(
			socket as unknown as WebSocketHandle,
			{ ...ticket, ...overrides },
			terminal,
			() => true,
			root,
		);
	const input = () => {
		socket.emit("message", Buffer.from(JSON.stringify(["stdin", "hello"])), false);
		socket.emit("message", Buffer.from("hello"), true);
		socket.emit("message", Buffer.from(JSON.stringify(["resize", { width: 90, height: 30 }])), false);
	};
	return {
		start,
		checking: checking.promise,
		ready: ready.promise,
		answer,
		answers,
		sessionState,
		machineState,
		terminal,
		input,
		actions,
		closed,
		sent,
		socket,
	};
}

for (const access of ["read", "use"] as const) {
	it(`holds ${access} admission until both answers arrive and rechecks the first before replay`, async () => {
		const gate = Promise.withResolvers<void>();
		const f = fixture(access, gate.promise);
		const done = f.start();
		await f.checking;
		assert.equal(f.terminal.peers.size, 0);
		assert.equal(f.terminal.driver, null);
		f.answer.value = null;
		gate.resolve();
		await done;
		assert.deepEqual(f.closed, [4003]);
		assert.deepEqual(f.sent, []);
	});
	it(`stops ${access} replay between frames if the session becomes unavailable`, async () => {
		const f = fixture(access);
		const send = f.socket.send;
		f.socket.send = (frame) => {
			send(frame);
			f.answer.value = null;
		};
		await f.start();
		assert.deepEqual(f.sent, ["stream"]);
		assert.deepEqual(f.closed, [4003]);
		assert.equal(f.terminal.driver, null);
	});
	it(`checks live ${access} on output even before change delivery`, async () => {
		const f = fixture(access);
		const done = f.start();
		await f.ready;
		const [peer] = f.terminal.peers;
		assert.ok(peer);
		peer.send(Uint8Array.of(66));
		f.answers.value = grants();
		peer.send(Uint8Array.of(67));
		peer.send('["exit",{}]');
		await done;
		assert.deepEqual(f.sent, ["stream", "bytes", "ready", "bytes"]);
		assert.deepEqual(f.closed, [4003]);
		assert.equal(f.terminal.peers.size, 0);
		assert.equal(f.terminal.driver, null);
	});
	it(`ends idle ${access} on session loss, machine loss, failed or ended watches`, async () => {
		for (const reason of ["session", "machine", "failure", "end"]) {
			const f = fixture(access);
			const done = f.start();
			await f.ready;
			if (reason === "session") await f.answer.publish(null);
			if (reason === "machine") await f.answers.publish(grants());
			if (reason === "failure") await f.answers.fail();
			if (reason === "end") f.answer.end();
			await done;
			assert.deepEqual(f.closed, [4003]);
			assert.equal(f.socket.listenerCount("message"), 0);
			assert.equal(f.terminal.peers.size, 0);
		}
	});
}

it("keeps a read ticket read-only across an upgrade and leaves the driver alone", async () => {
	const f = fixture("read");
	const incumbent = {
		send() {},
		close() {
			assert.fail("observer displaced the driver");
		},
	};
	f.terminal.driver = incumbent;
	f.answers.value = grants("use");
	const done = f.start();
	await f.ready;
	f.input();
	assert.deepEqual(f.actions, []);
	assert.deepEqual(f.sent, ["stream", "bytes", "ready"]);
	assert.equal(f.terminal.driver, incumbent);
	await f.answer.publish(null);
	await done;
	assert.equal(f.terminal.driver, incumbent);
});

it("allows a driver to type and resize only while it retains Use", async () => {
	const f = fixture("use");
	const done = f.start();
	await f.ready;
	f.input();
	f.answers.value = grants("read");
	f.input();
	await done;
	assert.deepEqual(f.actions, ["write", "write", "resize"]);
	assert.deepEqual(f.closed, [4003]);
	assert.equal(f.terminal.driver, null);
});

it("expires a pending check without admitting a late result", async (test) => {
	test.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const gate = Promise.withResolvers<void>();
	const f = fixture("use", gate.promise);
	const done = f.start({ expiresAt: 1100 });
	await f.checking;
	test.mock.timers.tick(100);
	await done;
	gate.resolve();
	assert.deepEqual(f.closed, [4003]);
	assert.deepEqual(f.sent, []);
	assert.equal(f.terminal.driver, null);
});

it("rechecks before completing a same-site handoff", async (test) => {
	test.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const f = fixture("use");
	const claiming = Promise.withResolvers<void>();
	f.terminal.driver = {
		send() {},
		close() {
			assert.fail("unexpected takeover");
		},
	};
	f.socket.send = (frame) => {
		assert.equal(typeof frame, "string");
		assert.equal(JSON.parse(String(frame))[0], "claim");
		claiming.resolve();
	};
	const done = f.start({ takeover: false });
	await claiming.promise;
	f.terminal.driver = null;
	f.answers.value = grants("read");
	test.mock.timers.tick(200);
	await done;
	assert.deepEqual(f.closed, [4003]);
	assert.equal(f.terminal.driver, null);
});

it("closes an idle peer if either live reference returns to loading", async () => {
	for (const state of ["sessionState", "machineState"] as const) {
		const f = fixture("use");
		const done = f.start();
		await f.ready;
		await f[state].publish({ kind: "loading" });
		await done;
		assert.deepEqual(f.closed, [4003]);
		assert.equal(f.terminal.driver, null);
		assert.equal(f.terminal.peers.size, 0);
	}
});

it("disconnects only a lagging peer before sending beyond the output budget", async () => {
	const f = fixture("use");
	const done = f.start();
	await f.ready;
	const [peer] = f.terminal.peers;
	assert.ok(peer);
	f.socket.bufferedAmount = MAX_SOCKET_OUTPUT_BYTES - 1;
	peer.send(Uint8Array.of(65));
	f.socket.bufferedAmount = MAX_SOCKET_OUTPUT_BYTES;
	peer.send(Uint8Array.of(66));
	await done;
	assert.deepEqual(f.closed, [1013]);
	assert.deepEqual(f.sent, ["stream", "bytes", "ready", "bytes"]);
	assert.equal(f.terminal.driver, null);
	assert.equal(f.terminal.running, true);
	assert.equal(f.socket.listenerCount("message"), 0);
});

it("arms the slow peer watchdog when close transitions the socket to CLOSING", async () => {
	const f = fixture("use");
	const close = f.socket.close;
	f.socket.close = function (code) {
		close.call(this, code);
		this.readyState = this.CLOSING;
	};
	const done = f.start();
	await f.ready;
	const [peer] = f.terminal.peers;
	assert.ok(peer);
	f.socket.bufferedAmount = MAX_SOCKET_OUTPUT_BYTES;
	peer.send(Uint8Array.of(66));
	await done;
	try {
		assert.deepEqual(f.closed, [1013]);
		assert.equal(f.socket.listenerCount("close"), 1);
	} finally {
		f.socket.emit("close");
	}
	assert.equal(f.socket.listenerCount("close"), 0);
});

it("drops a slow replay before announcing readiness", async () => {
	const f = fixture("read");
	const send = f.socket.send;
	f.socket.send = (frame) => {
		send(frame);
		f.socket.bufferedAmount = MAX_SOCKET_OUTPUT_BYTES;
	};
	await f.start();
	assert.deepEqual(f.closed, [1013]);
	assert.deepEqual(f.sent, ["stream"]);
	assert.equal(f.terminal.peers.size, 0);
});

it("bounds aggregate fragmented input and UTF-8 bytes before passing it to the PTY", async () => {
	for (const binary of [true, false]) {
		const f = fixture("use");
		const done = f.start();
		await f.ready;
		const input = binary
			? [Buffer.alloc(MAX_INPUT_BYTES), Buffer.alloc(1)]
			: Buffer.from(JSON.stringify(["stdin", "é".repeat(MAX_INPUT_BYTES / 2 + 1)]));
		f.socket.emit("message", input, binary);
		await done;
		assert.deepEqual(f.actions, []);
		assert.deepEqual(f.closed, [1009]);
		assert.equal(f.terminal.driver, null);
	}
});

it("releases a stalled WebSocket after a bounded close grace period", async (test) => {
	test.mock.timers.enable({ apis: ["setTimeout"] });
	const f = fixture("read");
	const done = f.start();
	await f.ready;
	const sock = Object.assign(f.socket, { terminate: test.mock.fn() });
	sock.close = () => {
		sock.readyState = sock.CLOSING;
	};
	sock.bufferedAmount = MAX_SOCKET_OUTPUT_BYTES;
	for (const peer of f.terminal.peers) peer.send(Uint8Array.of(65));
	await done;
	test.mock.timers.tick(999);
	assert.equal(sock.terminate.mock.callCount(), 0);
	test.mock.timers.tick(1);
	assert.equal(sock.terminate.mock.callCount(), 1);
});

it("charges small writes and resizes, and replenishes a bounded burst", () => {
	const budget = new TerminalInputBudget();
	assert.equal(budget.take(MAX_INPUT_BYTES, 0), true);
	assert.equal(budget.take(0, 0), false);
	assert.equal(budget.take(65536, 500), true);
	assert.equal(budget.take(1, 500), false);
	assert.equal(budget.take(0, 510), true);
	assert.equal(budget.take(MAX_INPUT_BYTES, 10_000), true);
	assert.equal(budget.take(1, 10_000), false);
});
