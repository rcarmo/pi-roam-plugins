import {
	awaitWithContext,
	type Caller,
	type Ctx,
	callerKeyOf,
	type NativeWatchable,
	type PiRoamPrincipal,
	type SessionId,
	sleep,
	untilAborted,
	type Watchable,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Gives, SessionAccess, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { machineAccess } from "@earendil-works/pi-roam/v1/server/environments";
import type { RetainedByteRing } from "./contract.ts";

import { MAX_INPUT_BYTES, MAX_INPUT_FRAME_BYTES, MAX_SOCKET_OUTPUT_BYTES } from "./flow.ts";

export interface AttachTicket {
	readonly ticket: string;
	readonly session: SessionId;
	readonly terminalId: string;
	readonly caller: Caller;
	readonly access: "use" | "read";
	readonly takeover: boolean;
	readonly expiresAt: number;
}

export interface AttachedSocketPeer {
	send(data: string | Uint8Array): void;
	close(code: number, reason: string): void;
}

interface SocketTerminal {
	readonly machine: MachineId;
	readonly peers: Set<AttachedSocketPeer>;
	driver: AttachedSocketPeer | null;
	readonly ring: RetainedByteRing;
	readonly cols: number;
	readonly rows: number;
	readonly running: boolean;
	readonly exitCode: number | null;
	write(bytes: Uint8Array): void;
	resize(cols: number, rows: number): void;
}

/** No membership, handoff or replay until both live answers are held. No cached grant across an await. */
export async function attachTerminalSocket(
	socket: WebSocketHandle,
	ticket: AttachTicket,
	terminal: SocketTerminal,
	current: () => boolean,
	root: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const { session, caller, access } = ticket;
	const callerKey = callerKeyOf(caller);
	const lost = new AbortController();
	const ctx = withAbortSignal(lost.signal, root);
	const revoke = () => lost.abort();
	let closed = false;
	const close = (code: number, reason: string) => {
		if (closed) return;
		closed = true;
		terminal.peers.delete(peer);
		if (terminal.driver === peer) terminal.driver = null;
		revoke();
		if (socket.readyState === socket.OPEN) {
			socket.close(code, reason);
			if (code !== 1013) return;
			// close() can change readyState synchronously; do not reuse the OPEN-side narrowing.
			const stateAfterClose: number = socket.readyState;
			if (stateAfterClose === socket.CLOSING) {
				// A slow peer may never read the close frame behind its pending output.
				const terminate = setTimeout(() => socket.terminate(), 1000);
				terminate.unref?.();
				socket.once("close", () => clearTimeout(terminate));
			}
		}
	};
	const forbidden = () => close(4003, "forbidden");
	const peer: AttachedSocketPeer = { send, close };
	// Admission expires even if the first watch never gets a value. A live watch ends with ctx.
	const admitUntil = Math.min(ticket.expiresAt, Date.now() + 10_000);
	const deadline = setTimeout(revoke, admitUntil - Date.now());
	deadline.unref?.();
	ctx.abortSignal?.addEventListener("abort", forbidden, { once: true });
	socket.once("close", revoke);

	const follow = async <T>(source: Watchable<T>, permits: (value: T) => boolean) => {
		const watch = await source.watch(ctx);
		void watch.closed.then(revoke, revoke);
		watch.start(async (change) => {
			if (change.kind === "failed" || change.retired || !permits(change.value)) revoke();
		});
		if (!permits(watch.value)) revoke();
		ctx.abortSignal?.throwIfAborted();
		// Read the source, not the last delivered watch callback: delivery is asynchronous.
		return () => permits(source.value);
	};
	const followLive = async <T extends { readonly kind: string }>(source: NativeWatchable<T>) => {
		const watch = await source.watch(ctx);
		void watch.closed.then(revoke, revoke);
		watch.start(async (change) => {
			if (change.kind === "failed" || change.value.kind !== "live") revoke();
		});
		if (watch.value.kind !== "live") revoke();
		ctx.abortSignal?.throwIfAborted();
	};
	let permitted: () => boolean = () => false;
	function allowed() {
		try {
			if (!ctx.abortSignal?.aborted && socket.readyState === socket.OPEN && current() && permitted()) return true;
		} catch {
			// A failed reference cannot authorise the last good value.
		}
		revoke();
		return false;
	}
	function send(data: string | Uint8Array) {
		if (!allowed()) return;
		const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
		if (socket.bufferedAmount + bytes > MAX_SOCKET_OUTPUT_BYTES) {
			close(1013, "terminal output backlog");
			return;
		}
		try {
			socket.send(data);
		} catch {
			revoke();
		}
	}
	const write = (bytes: Uint8Array) => {
		if (bytes.byteLength > MAX_INPUT_BYTES) return close(1009, "terminal input too large");
		try {
			terminal.write(bytes);
		} catch {
			close(1013, "terminal input unavailable");
		}
	};
	const onMessage = (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
		if (!allowed()) return;
		const driving = access === "use" && terminal.driver === peer && terminal.running;
		const limit = binary ? MAX_INPUT_BYTES : MAX_INPUT_FRAME_BYTES;
		const bytes = Array.isArray(data) ? data.reduce((sum, part) => sum + part.byteLength, 0) : data.byteLength;
		if (bytes > limit) return close(1009, "terminal input too large");
		if (binary) {
			if (driving) write(Array.isArray(data) ? Buffer.concat(data) : new Uint8Array(data));
			return;
		}
		let parsed: unknown;
		try {
			const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
			parsed = JSON.parse(raw.toString("utf8"));
		} catch {
			return;
		}
		if (!Array.isArray(parsed)) return;
		const [kind, payload] = parsed;
		// Only echo a small scalar; ping is not a second output stream.
		if (kind === "ping" && (typeof payload === "number" || (typeof payload === "string" && payload.length <= 64))) {
			send(JSON.stringify(["pong", payload]));
		}
		if (!driving) return;
		if (kind === "stdin" && typeof payload === "string") {
			if (Buffer.byteLength(payload) > MAX_INPUT_BYTES) return close(1009, "terminal input too large");
			write(new TextEncoder().encode(payload));
		} else if (kind === "resize" && payload) {
			const w = payload.width;
			const h = payload.height;
			if (Number.isInteger(w) && Number.isInteger(h) && w >= 2 && w <= 500 && h >= 1 && h <= 300) {
				try {
					terminal.resize(w, h);
				} catch {
					close(1013, "terminal resize unavailable");
				}
			}
		}
	};
	try {
		const sessionRef =
			caller.kind === "person"
				? await awaitWithContext(root.get(SessionAccess, { session, callerKey }), ctx)
				: undefined;
		const readSession = sessionRef
			? await follow(sessionRef.answer, (answer) => answer?.ticks.includes("read") === true)
			: () => caller.kind === "server" || (caller.kind === "agent" && caller.session === session);
		if (sessionRef) await followLive(sessionRef.state);
		const machines = await awaitWithContext(root.get(Gives, { workspace: session, callerKey }), ctx);
		const readMachine = await follow(machines.answers, (answers) => {
			const answer = answers[terminal.machine];
			const live = machineAccess(caller, answer?.implements === Machine.name ? answer : undefined);
			// Never promote a read ticket. A lost Use grant requires a fresh, read-only attach.
			return live === "use" || (access === "read" && live === "read");
		});
		// A reference can leave live without changing the last delivered member value.
		await followLive(machines.state);
		permitted = () =>
			(!sessionRef || sessionRef.state.value.kind === "live") &&
			machines.state.value.kind === "live" &&
			readSession() &&
			readMachine();
		if (!allowed() || Date.now() >= admitUntil) return;
		if (access === "use") {
			if (terminal.driver && !ticket.takeover) {
				// Only an admitted driver can ask a same-origin incumbent to yield. Other devices
				// keep control unless the person explicitly requested Take over.
				send(JSON.stringify(["claim", {}]));
				await sleep(200, ctx);
				if (!allowed() || Date.now() >= admitUntil) return;
				if (terminal.driver) return close(4001, "active in another tab");
			}
			terminal.driver?.close(4001, "taken over by another tab");
			terminal.driver = peer;
		}
		clearTimeout(deadline);
		terminal.peers.add(peer);
		const replay = terminal.ring.snapshotFrom(0);
		send(JSON.stringify(["stream", { offset: replay.offset, cols: terminal.cols, rows: terminal.rows, access }]));
		if (replay.bytes.byteLength > 0) send(replay.bytes);
		send(JSON.stringify(["ready", { offset: terminal.ring.endOffset }]));
		if (!terminal.running) send(JSON.stringify(["exit", { code: terminal.exitCode }]));
		if (!allowed()) return;
		socket.on("message", onMessage);
		await untilAborted(ctx);
	} catch (error) {
		if (!ctx.abortSignal?.aborted) throw error;
	} finally {
		clearTimeout(deadline);
		socket.off("message", onMessage);
		socket.off("close", revoke);
		ctx.abortSignal?.removeEventListener("abort", forbidden);
		forbidden();
	}
}
