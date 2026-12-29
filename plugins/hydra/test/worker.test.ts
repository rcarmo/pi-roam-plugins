import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	awaitWithContext,
	BACKGROUND_CONTEXT as ctx,
	type PiRoamPrincipal,
	type SessionId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { Hydra, type HydraId } from "../contract.ts";
import { slotOf } from "../invite.ts";
import { Targets } from "../own.ts";

// The folder under HOME where pi-env keeps its data.
const dataPath = process.platform === "darwin" ? ["Library", "Application Support", "Pi"] : [".local", "share", "pi"];

it("the real MachineEnvs entry checks the worker's live scope and uses pi-env for every machine operation", async (t) => {
	const daemon = piEnvDaemons().local;
	if (!["linux", "darwin"].includes(process.platform) || !daemon) return t.skip("needs a pi-env daemon");
	const dir = await mkdtemp(join(tmpdir(), "hydra-worker-"));
	const prev = process.env.PI_HYDRA_DIR;
	process.env.PI_HYDRA_DIR = dir;
	const sockets = new Set<Socket>();
	const children = new Set<Promise<unknown>>();
	let machine: HydraId;
	let streams = 0;
	const parent = createServer((socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => socket.destroy());
		let prefix: Buffer | undefined;
		function hello() {
			prefix ??= socket.read(33) as Buffer | undefined;
			if (!prefix) return;
			if (prefix[0] === 63) {
				socket.off("readable", hello);
				assert.equal(prefix.toString(), `?${slotOf(machine)}`);
				socket.end("direct\n");
				return;
			}
			const rest = socket.read(32) as Buffer | null;
			if (!rest) return;
			const head = Buffer.concat([prefix, rest]);
			socket.off("readable", hello);
			assert.equal(head.subarray(0, 32).toString(), slotOf(machine));
			const token = head.subarray(32).toString();
			assert.match(token, /^[a-f0-9]{32}\n$/);
			streams++;
			const child = spawn(daemon!, ["serve", "--token", token.trim()], {
				cwd: dir,
				env: { HOME: dir, PATH: "/usr/bin:/bin" },
				stdio: ["pipe", "pipe", "ignore"],
			});
			const exited = once(child, "close");
			children.add(exited);
			void exited.then(
				() => children.delete(exited),
				() => children.delete(exited),
			);
			child.stdin.on("error", () => socket.destroy());
			child.stdout.pipe(socket);
			socket.pipe(child.stdin);
			socket.once("close", () => child.kill());
		}
		socket.on("readable", hello);
	});
	const http = httpServer((_request, reply) => reply.end("from the fixture"));
	try {
		parent.listen(join(dir, "connect"));
		await once(parent, "listening");
		http.listen(0, "127.0.0.1");
		await once(http, "listening");
		const address = http.address();
		assert.ok(address && typeof address !== "string");
		const root = join(dir, "source");
		const plugin = await stagePlugin(root, "hydra");
		const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
		try {
			const h = await testHarness(server, { plugins: [plugin, builtInPlugin("environments")] }, ctx);
			try {
				const by = await owner(server, ctx);
				const things = await thingsStore(server.host, ctx);
				machine = (await things.make(
					{
						kind: Hydra.name,
						name: "Fixture",
						workspace: h.workspace,
						input: {},
						by: { kind: "person", person: by.person },
					},
					ctx,
				)) as HydraId;
				await writeFile(join(dir, slotOf(machine), "peer"), "paired", { mode: 0o600 });
				const entry = (
					await h.host.registry(MachineEnvs, withAbortSignal(AbortSignal.timeout(6000), ctx))
				).value.get(Hydra.name);
				assert.ok(entry);
				const location = { machine, folder: dir };
				const wrong: PiRoamPrincipal[] = [
					by,
					{ kind: "server" },
					{ kind: "worker", session: "other" as SessionId },
				];
				for (const principal of wrong) {
					await assert.rejects(
						server.host.root(
							async (c) =>
								(await c.get(Targets, { workspace: h.workspace, machine, binding: "denied" })).open(c),
							ctx,
							{ principal },
						),
					);
				}
				await assert.rejects(entry.env(machine, things.pi, location, ctx));
				assert.equal(streams, 0);
				const first = new AbortController();
				const env = await entry.env(machine, h.workspace, location, withAbortSignal(first.signal, ctx));
				first.abort(); // Successful tool contexts end, independently of the connection's life.
				let output = "";
				const command = await env.exec(
					["sh", "-c", "printf fixture"],
					{
						onOutput: (s) => {
							output += s;
						},
					},
					ctx,
				);
				assert.ok(command.ok);
				assert.equal(output, "fixture");
				const file = join(dir, "fixture.txt");
				assert.ok((await env.writeFile(file, "remote file", ctx)).ok);
				assert.deepEqual(await env.readTextFile(file, ctx), { ok: true, value: "remote file" });
				assert.equal(await entry.uploads(machine, h.workspace, ctx), join(dir, ...dataPath, "uploads"));
				assert.equal(
					await (
						await entry.fetch(machine, h.workspace, `http://127.0.0.1:${address.port}`, undefined, ctx)
					).text(),
					"from the fixture",
				);
				let text = "";
				const process = await entry.process(
					machine,
					h.workspace,
					location,
					{
						argv: ["cat"],
						onStdout: (b) => {
							text += Buffer.from(b).toString();
						},
					},
					ctx,
				);
				process.write("pi-env pipes");
				process.closeStdin();
				assert.equal(await process.exited, 0);
				assert.equal(text, "pi-env pipes");
				assert.equal(streams, 1);
				const active = await entry.process(
					machine,
					h.workspace,
					location,
					{ argv: ["cat"], onStdout: () => {} },
					ctx,
				);
				const lost = assert.rejects(active.exited);
				const role = {
					workspace: h.workspace,
					thing: machine,
					party: { kind: "agent", session: h.session },
					source: { kind: "manual" },
					by: { kind: "person", person: by.person },
				} as const;
				await things.setRole({ ...role, role: "none" }, ctx);
				await lost;
				await assert.rejects(entry.uploads(machine, h.workspace, ctx));
				assert.equal((await env.readTextFile(file, ctx)).ok, false);
				assert.equal(streams, 1);

				await things.setRole({ ...role, role: "editor" }, ctx);
				const fresh = await entry.env(machine, h.workspace, location, ctx);
				assert.ok((await fresh.readTextFile(file, ctx)).ok);
				assert.equal((await env.readTextFile(file, ctx)).ok, false, "the old environment cannot reconnect");
				assert.equal(streams, 2);
				await writeFile(join(dir, slotOf(machine), "peer"), "replacement");
				await assert.rejects(entry.env(machine, h.workspace, location, ctx));
				assert.equal((await fresh.readTextFile(file, ctx)).ok, false);
				const replacement = await entry.env(machine, h.workspace, location, ctx);
				assert.ok((await replacement.readTextFile(file, ctx)).ok);
				assert.equal(streams, 3);
				const running = await entry.process(
					machine,
					h.workspace,
					location,
					{ argv: ["cat"], onStdout: () => {} },
					ctx,
				);
				const revoked = assert.rejects(running.exited);
				await server.host.root(
					async (c) => {
						const ref = await c.get(Hydra.contract, { workspace: h.workspace, thing: machine });
						assert.ok(ref.revoke && ref.pairingRevision);
						// macOS reports the replaced pin late. Until the report arrives, pairingRevision
						// is old and revoke() refuses it, so wait for the next revision and try again.
						const bounded = within("owner revision", c);
						for (let done = false; !done; ) {
							const revision = await until(ref.pairingRevision, Boolean, bounded);
							done = await ref.revoke(revision, c).then(
								() => true,
								(error) => {
									if (error.details?.message?.key !== "pairingChanged") throw error;
									return false;
								},
							);
							if (!done) await until(ref.pairingRevision, (next) => !!next && next !== revision, bounded);
						}
					},
					ctx,
					{ principal: by },
				);
				// The mock parent does not sweep pins. Pi must close the stream while Work is still granted.
				await awaitWithContext(revoked, within("owner revocation closes pi-env", ctx));
				await assert.rejects(entry.env(machine, h.workspace, location, ctx));
				await writeFile(join(dir, slotOf(machine), "peer"), "fresh pairing");
				assert.equal((await replacement.readTextFile(file, ctx)).ok, false);
				const pairedAgain = await entry.env(machine, h.workspace, location, ctx);
				assert.ok((await pairedAgain.readTextFile(file, ctx)).ok);
				assert.equal(streams, 4);
				await things.remove({ thing: machine, workspace: h.workspace }, ctx);
				await assert.rejects(entry.env(machine, h.workspace, location, ctx));
				assert.equal(streams, 4);
				assert.deepEqual(h.errors, []);
			} finally {
				await h.close(ctx);
			}
		} finally {
			await server.close(ctx);
		}
	} finally {
		for (const socket of sockets) socket.destroy();
		await Promise.all([
			new Promise<void>((resolve) => parent.close(() => resolve())),
			new Promise<void>((resolve) => http.close(() => resolve())),
		]);
		await Promise.allSettled(children);
		if (prev === undefined) delete process.env.PI_HYDRA_DIR;
		else process.env.PI_HYDRA_DIR = prev;
		await rm(dir, { recursive: true, force: true });
	}
});
