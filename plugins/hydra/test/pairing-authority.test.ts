import assert from "node:assert/strict";
import childProcess, { type SpawnOptions } from "node:child_process";
import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, kindServer, pluginFacet, within } from "@earendil-works/pi-roam/v1/testing";
import { Hydra, type HydraId } from "../contract.ts";
import { locked, slotOf } from "../grants.ts";
import { hydraPlugin } from "../plugin.ts";
import server from "../server.ts";

it("rechecks pairing authority and confirmation after waiting for the real state lock", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-pairing-permissions-"));
	const prev = process.env.PI_HYDRA_DIR;
	process.env.PI_HYDRA_DIR = dir;
	t.after(async () => {
		if (prev === undefined) delete process.env.PI_HYDRA_DIR;
		else process.env.PI_HYDRA_DIR = prev;
		await rm(dir, { recursive: true, force: true });
	});
	await writeFile(join(dir, "public"), "0".repeat(64));
	await writeFile(
		join(dir, "distribution"),
		`public https://fixture.invalid/release ${"a".repeat(64)} ${"b".repeat(64)}`,
	);
	const k = await kindServer(
		{ root: fileURLToPath(new URL("../", import.meta.url)), name: hydraPlugin.name, server },
		Hydra,
		ctx,
		[await pluginFacet(builtInPlugin("environments"), "server", ctx)],
	);

	// Observe our own flock child's start, not a guessed sleep or a process scan.
	const spawn = childProcess.spawn;
	let queued: (() => void) | undefined;
	const hook = t.mock.method(childProcess, "spawn", (cmd: string, args: readonly string[], options: SpawnOptions) => {
		const child = spawn(cmd, args, options);
		if (cmd === "/usr/bin/flock") queued?.();
		return child;
	});
	syncBuiltinESMExports();
	async function whileQueued(run: () => Promise<unknown>, change: () => Promise<unknown>) {
		let result: Promise<unknown> | undefined;
		await locked(dir, async () => {
			const waiting = Promise.withResolvers<string>();
			queued = () => waiting.resolve("queued");
			try {
				result = run();
				const settled = () => "settled";
				const stage = await Promise.race([waiting.promise, result.then(settled, settled)]);
				assert.equal(stage, "queued");
				await change();
			} finally {
				queued = undefined;
			}
		});
		assert.ok(result);
		await assert.rejects(result);
	}

	try {
		const admin = await k.person("Pairing owner");
		const party = { kind: "person", person: admin.person } as const;
		const setOwner = (owner: boolean) => k.things.setOwner({ person: admin.person, owner }, ctx);
		const workspace = await k.workspace("pairing fixture" as SessionId);
		await k.role(workspace, workspace, party, "editor");
		const make = () => k.things.make({ kind: Hydra.name, name: "Fixture", workspace, input: {}, by: party }, ctx);
		await setOwner(true);
		await whileQueued(make, () => setOwner(false));
		assert.equal(
			(await readdir(dir)).some((name) => /^[a-f0-9]{32}$/.test(name)),
			false,
		);
		await setOwner(true);
		const thing = (await make()) as HydraId;
		const folder = join(dir, slotOf(thing));
		const offered = join(folder, "invite");
		const openSettings = (action: Parameters<typeof k.holding>[3]) => k.holding(admin, workspace, thing, action);
		await openSettings(async (ref, c) => {
			assert.ok(ref.inviteRecord && ref.inviteWith);
			await ref.inviteRecord({ mode: "public", relay: "", rendezvous: false }, c);
			const before = await readFile(offered, "utf8");
			const invite = ref.inviteWith;
			await whileQueued(
				() => invite({ mode: "public", relay: "", rendezvous: false }, c),
				() => setOwner(false),
			);
			assert.equal((await readFile(offered, "utf8")) === before, true);
		});
		assert.ok((await k.granted(admin, workspace, thing)).includes("pair"));
		await setOwner(true);
		const child = await k.workspace("narrower pairing scope" as SessionId);
		// Use a nested holding and take away that workspace's access while the
		// owner flag and the machine's home-workspace permissions stay intact.
		await k.things.move({ thing, from: workspace, workspace: k.pi }, ctx);
		const show = (shown: boolean) =>
			k.things.setSwitch({ workspace: child, item: { kind: "thing", thing }, shown }, ctx);
		await show(true);
		await k.holding(admin, child, thing, async (ref, c) => {
			assert.ok(ref.invite);
			const invite = ref.invite;
			const before = await readFile(offered, "utf8");
			await whileQueued(
				() => invite(c),
				() => show(false),
			);
			assert.equal((await readFile(offered, "utf8")) === before, true);
		});
		await k.things.move({ thing, from: k.pi, workspace }, ctx);
		const peer = join(folder, "peer");
		const history = join(folder, "history.v1");
		await writeFile(peer, "malformed pin");
		await writeFile(history, "malformed history");
		await openSettings(async (ref, c) => {
			assert.ok(ref.revoke && ref.pairingRevision && ref.linkPath && ref.paired);
			const staleRevision = await until(ref.pairingRevision, Boolean, within("recovery confirmation", c));
			await until(ref.linkPath, (value) => value === "unavailable", within("unusable pin", c));
			assert.equal(ref.paired.value, true);
			const revoke = ref.revoke;
			await whileQueued(
				() => revoke(staleRevision, c),
				async () => {
					const replacement = join(folder, ".new");
					await writeFile(replacement, "malformed pin");
					await rename(replacement, peer);
				},
			);
			await stat(offered);
			await stat(history);
			assert.equal(await readFile(peer, "utf8"), "malformed pin");
			const revision = await until(
				ref.pairingRevision,
				(n) => n > 0 && n !== staleRevision,
				within("fresh confirmation", c),
			);
			await whileQueued(
				() => revoke(revision, c),
				() => setOwner(false),
			);
			await stat(peer);
			await stat(offered);
			await stat(history);
			await setOwner(true);
			await revoke(revision, c);
			assert.deepEqual((await readdir(folder)).sort(), ["label", "orphaned-label"]);
			assert.equal(
				await readFile(join(folder, "orphaned-label"), "utf8"),
				await readFile(join(folder, "label"), "utf8"),
			);
			await until(ref.linkPath, (value) => value === "unpaired", within("revoked pin", c));
		});
	} finally {
		hook.mock.restore();
		syncBuiltinESMExports();
		await k.close();
	}
});
