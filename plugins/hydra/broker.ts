import { randomBytes } from "node:crypto";
import { addAbortListener } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { slotOf } from "./grants.ts";

const GRANT_MS = 10_000;

// Limits count pending allocations and teardown, not just live references. A binding is not an identity.
const limits = {
	hold: { global: 128, principal: 32, machine: 16, target: 12, principalTarget: 4 },
	grant: { global: 256, principal: 64, machine: 32, target: 24, principalTarget: 8 },
} as const;

type Resource = keyof typeof limits;
type Reserve = (resource: Resource) => () => void;

// One budget per server facet. No idle entries and no request queue.
export function brokerBudgets() {
	const holds = new Map<string, number>();
	const grants = new Map<string, number>();
	return (principal: string, workspace: string, machine: string): Reserve => {
		const scopes = [
			["global", "*"],
			["principal", JSON.stringify(["principal", principal])],
			["machine", JSON.stringify(["machine", machine])],
			["target", JSON.stringify(["target", workspace, machine])],
			["principalTarget", JSON.stringify(["principalTarget", principal, workspace, machine])],
		] as const;
		return (resource) => {
			const counts = resource === "hold" ? holds : grants;
			if (scopes.some(([dim, key]) => (counts.get(key) ?? 0) >= limits[resource][dim]))
				throw new Error(resource === "hold" ? "Too many Hydra target holds" : "Too many Hydra channels");
			for (const [, key] of scopes) counts.set(key, (counts.get(key) ?? 0) + 1);
			let released = false;
			return () => {
				if (released) return;
				released = true;
				for (const [, key] of scopes) {
					const left = counts.get(key)! - 1;
					if (left === 0) counts.delete(key);
					else counts.set(key, left);
				}
			};
		};
	};
}

// One local capability per pi-env start. An admitted worker never receives
// the controller socket, a peer key or a reusable ticket.
export async function broker(
	parent: string,
	machine: string,
	allowed: () => boolean,
	reserve: Reserve,
	lifetime?: AbortSignal,
	generation?: () => string | undefined,
) {
	lifetime?.throwIfAborted();
	const slot = slotOf(machine);
	const releaseHold = reserve("hold");
	const dir = await mkdtemp(join(tmpdir(), "hydra-")).catch((error: unknown) => {
		releaseHold();
		throw error;
	});
	const live = new Map<() => void, Promise<void>>();
	let closing: Promise<void> | undefined;
	let end: Disposable | undefined;

	function close() {
		if (closing !== undefined) return closing;
		end?.[Symbol.dispose]();
		const grants = [...live];
		// Latch before closing the listeners and both ends of all streams, then wait for their handles to go.
		closing = Promise.all(grants.map(([, done]) => done))
			.then(() => rm(dir, { recursive: true, force: true, maxRetries: 2 }))
			// If removal failed, the directory still counts against the ceiling.
			.then(releaseHold);
		for (const [stop] of grants) stop();
		return closing;
	}

	if (lifetime?.aborted) {
		await close();
		lifetime.throwIfAborted();
	} else if (lifetime) {
		// A Chord admission is sealed before its native close (which waits for the drain).
		end = addAbortListener(lifetime, () => void close().catch(() => {}));
	}

	return {
		async open(signal?: AbortSignal) {
			if (closing || lifetime?.aborted || !allowed()) throw new Error("Hydra access denied");
			signal?.throwIfAborted();
			const pin = generation?.();
			if (generation && !pin) throw new Error("Hydra machine unpaired");
			const releaseGrant = reserve("grant");
			try {
				return issue(pin, releaseGrant, signal);
			} catch (error) {
				releaseGrant();
				throw error;
			}
		},
		close,
	};

	function issue(pin: string | undefined, releaseGrant: () => void, signal?: AbortSignal) {
		const path = join(dir, randomBytes(16).toString("hex"));
		const issued = Promise.withResolvers<string>();
		const done = Promise.withResolvers<void>();
		let stopping = false;
		let input: Socket | undefined;
		let remote: Socket | undefined;
		let inputClosed: Promise<void> | undefined;
		let remoteClosed: Promise<void> | undefined;
		let unbound: Promise<void> | undefined;
		const mayOpen = () => {
			if (stopping || closing || lifetime?.aborted) return false;
			try {
				return allowed() && generation?.() === pin;
			} catch {
				return false; // The authority source no longer has a readable value.
			}
		};
		const server = createServer({ pauseOnConnect: true }, (socket) => {
			if (input || !mayOpen()) {
				socket.destroy();
				if (!input) stop();
				return;
			}
			input = socket;
			inputClosed = observe(input);
			// Stop accepting new streams now. The stop handler waits for the shared close promise.
			void unbind();
			const peer = connect(parent);
			remote = peer;
			remoteClosed = observe(peer);
			peer.once("connect", () => {
				if (!mayOpen()) return stop();
				clearTimeout(timer);
				peer.write(slot);
				socket.pipe(peer).pipe(socket);
			});
		});
		function observe(socket: Socket) {
			socket.on("error", stop);
			return new Promise<void>((resolve) => {
				socket.once("close", () => {
					socket.off("error", stop);
					resolve();
					stop();
				});
			});
		}
		function unbind() {
			unbound ??= new Promise<void>((resolve) => server.close(() => resolve()));
			return unbound;
		}
		function ready() {
			if (!mayOpen() || signal?.aborted) return stop();
			// The call's signal bounds issuance only; the channel belongs to the admitted attempt after that.
			issueEnd?.[Symbol.dispose]();
			issued.resolve(path);
		}
		function stop() {
			if (stopping) return;
			stopping = true;
			clearTimeout(timer);
			issueEnd?.[Symbol.dispose]();
			server.off("listening", ready);
			input?.destroy();
			remote?.destroy();
			void Promise.all([unbind(), inputClosed, remoteClosed]).then(() => {
				server.off("error", stop);
				live.delete(stop);
				releaseGrant();
				issued.reject(new Error("Hydra grant closed"));
				done.resolve();
			});
		}
		const timer = setTimeout(stop, GRANT_MS);
		timer.unref();
		const issueEnd = signal && addAbortListener(signal, stop);
		live.set(stop, done.promise);
		server.on("error", stop);
		try {
			server.listen({ path, backlog: 1 }, ready);
		} catch {
			stop();
		}
		return issued.promise;
	}
}
