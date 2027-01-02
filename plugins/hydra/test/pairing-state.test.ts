import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { forgetSlot, makeSlot, pairingPin, revokePairing, slotOf } from "../grants.ts";
import { bonjourAdvertise, inviteRecord, setBonjourAdvertise, setupMode } from "../invite.ts";

const options = { mode: "public", relay: "", rendezvous: false };
const distribution = `public https://fixture.invalid/release ${"a".repeat(64)} ${"b".repeat(64)}`;
const stub = "0".repeat(64);
const machine = "synthetic machine";

async function state(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "hydra-pairing-state-"));
	t.after(() => rm(root, { force: true, recursive: true }));
	const publicPath = join(root, "public");
	const distPath = join(root, "distribution");
	await writeFile(publicPath, stub);
	await writeFile(distPath, distribution);
	const folder = join(root, slotOf(machine));
	return { root, folder, publicPath, distPath, offered: join(folder, "invite"), peer: join(folder, "peer") };
}

it("uses bounded, non-following setup reads and preserves the previous invitation on invalid settings", async (t) => {
	const { root, folder, publicPath, distPath, offered } = await state(t);
	await makeSlot(root, machine);
	const prepare = () => inviteRecord(root, machine, options);
	await prepare();
	const before = await readFile(offered, "utf8");
	const fixture = join(root, "test-distribution");
	await writeFile(fixture, distribution);
	await rm(distPath);
	await symlink(fixture, distPath);
	assert.equal(await setupMode(root), "unavailable");
	await assert.rejects(prepare());
	await rm(distPath);
	const fifo = spawnSync("/usr/bin/mkfifo", [distPath]);
	assert.equal(fifo.status, 0);
	assert.equal(await setupMode(root), "unavailable");
	await assert.rejects(prepare());
	await rm(distPath);
	await writeFile(distPath, distribution.padEnd(4097));
	assert.equal(await setupMode(root), "unavailable");
	await assert.rejects(prepare());
	await writeFile(distPath, distribution.padEnd(4096));
	assert.equal(await setupMode(root), "public");
	await writeFile(publicPath, stub.padEnd(65));
	await assert.rejects(prepare());
	await writeFile(fixture, stub);
	await rm(publicPath);
	await symlink(fixture, publicPath);
	await assert.rejects(prepare());
	assert.equal((await readFile(offered, "utf8")) === before, true);
	assert.deepEqual((await readdir(folder)).sort(), ["invite", "label"]);
});

it("syncs the state directory for slot create/remove and the ticket before publishing its name", async (t) => {
	const { root, folder, offered } = await state(t);
	const sample = await open(root);
	const rootInode = (await sample.stat()).ino;
	await sample.close();
	const proto = Object.getPrototypeOf(sample) as Pick<typeof sample, "sync">;
	const sync = proto.sync;
	const steps: string[] = [];
	let interrupt: "file" | "directory" | undefined;
	let interruptSkip = 0;
	t.mock.method(proto, "sync", async function (this: typeof sample) {
		const entry = await this.stat();
		if (entry.ino === rootInode) steps.push("root");
		else {
			const target = entry.isDirectory() ? "directory" : "file";
			const publishedInode = await stat(offered).then(
				(value) => value.ino,
				() => undefined,
			);
			steps.push(
				`${target}:${publishedInode === undefined ? "missing" : publishedInode === entry.ino ? "same" : "present"}`,
			);
			if (interrupt === target && interruptSkip-- <= 0) {
				interrupt = undefined;
				throw new Error("fixture sync interrupted");
			}
		}
		await sync.call(this);
	});
	await makeSlot(root, machine);
	assert.deepEqual(steps.splice(0), ["root"]);
	await inviteRecord(root, machine, options);
	assert.deepEqual(steps.splice(0), ["file:missing", "directory:missing", "file:missing", "directory:present"]);
	const before = await readFile(offered, "utf8");
	interrupt = "file";
	interruptSkip = 1; // The label publish syncs first; interrupt the ticket file.
	await assert.rejects(inviteRecord(root, machine, options), /fixture sync interrupted/);
	assert.equal((await readFile(offered, "utf8")) === before, true);
	assert.deepEqual(steps.splice(0), ["file:present", "directory:present", "file:present", "directory:present"]);
	interrupt = "directory";
	interruptSkip = 1; // Interrupt the ticket directory sync, after the label's.
	await assert.rejects(inviteRecord(root, machine, options), /fixture sync interrupted/);
	assert.deepEqual(await readdir(folder), ["label"]);
	assert.deepEqual(steps.splice(0), [
		"file:present",
		"directory:present",
		"file:present",
		"directory:present",
		"directory:missing",
	]);
	await forgetSlot(root, machine);
	assert.deepEqual(steps, ["root"]);
});

it("burns an invitation on denial after publication, without burning a concurrent replacement", async (t) => {
	const { root, folder, offered } = await state(t);
	await makeSlot(root, machine);
	await inviteRecord(root, machine, options);
	const before = await readFile(offered, "utf8");
	const refused = new Error("fixture authority lost");
	let checks = 0;
	const authorize = (stop: number, change?: () => Promise<void>) => async () => {
		if (++checks === stop) {
			await change?.();
			throw refused;
		}
	};
	await assert.rejects(inviteRecord(root, machine, options, authorize(2)), refused);
	assert.equal((await readFile(offered, "utf8")) === before, true);
	assert.deepEqual((await readdir(folder)).sort(), ["invite", "label"]);
	checks = 0;
	await assert.rejects(inviteRecord(root, machine, options, authorize(4)), refused);
	assert.deepEqual(await readdir(folder), ["label"]);
	checks = 0;
	await assert.rejects(inviteRecord(root, machine, options, authorize(5)), refused);
	assert.deepEqual(await readdir(folder), ["label"]);
	checks = 0;
	let replacement = "";
	await assert.rejects(
		inviteRecord(
			root,
			machine,
			options,
			authorize(5, async () => {
				replacement = await inviteRecord(root, machine, options);
			}),
		),
		refused,
	);
	assert.equal(replacement.endsWith(` ${await readFile(offered, "utf8")}`), true);
});

it("revokes malformed and nonregular pins by exact generation, only removing slot entries", async (t) => {
	const { root, folder, offered, peer } = await state(t);
	await makeSlot(root, machine);
	await writeFile(peer, "malformed".repeat(8));
	const first = await pairingPin(root, machine);
	assert.ok(first);
	assert.equal(first.usable, false);
	const fixture = join(root, "untouched");
	await writeFile(fixture, stub);
	const replacement = join(folder, ".new");
	await symlink(fixture, replacement);
	await rename(replacement, peer);
	await writeFile(offered, "malformed");
	await symlink(fixture, join(folder, "history.v1"));
	await writeFile(join(folder, ".invite.claiming"), "interrupted");
	let disconnected = 0;
	const revoke = (generation: string) =>
		revokePairing(
			root,
			machine,
			generation,
			async () => {
				assert.deepEqual(await readdir(folder), []);
				disconnected++;
			},
			async () => {},
		);
	assert.equal(await revoke(first.generation), false);
	assert.equal(disconnected, 0);
	assert.equal((await lstat(peer)).isSymbolicLink(), true);
	assert.equal(await readFile(offered, "utf8"), "malformed");
	const second = await pairingPin(root, machine);
	assert.ok(second);
	assert.equal(second.usable, false);
	assert.equal(await revoke(second.generation), true);
	assert.equal(disconnected, 1);
	assert.equal((await readFile(fixture, "utf8")) === stub, true);
	await inviteRecord(root, machine, options);
});

it("does not remove the pin before the invitation burn is durable and still disconnects on a later sync failure", async (t) => {
	const { root, folder, offered, peer } = await state(t);
	await makeSlot(root, machine);
	await inviteRecord(root, machine, options);
	await writeFile(peer, "malformed pin");
	const snapshot = await pairingPin(root, machine);
	assert.ok(snapshot);
	const sample = await open(folder);
	const inode = (await sample.stat()).ino;
	await sample.close();
	const proto = Object.getPrototypeOf(sample) as Pick<typeof sample, "sync">;
	const sync = proto.sync;
	const checkpoint = new Error("fixture interrupted revocation");
	let checks = 0;
	let failAt = 1;
	t.mock.method(proto, "sync", async function (this: typeof sample) {
		if ((await this.stat()).ino === inode && ++checks === failAt) throw checkpoint;
		await sync.call(this);
	});
	let disconnected = 0;
	const revoke = (authorize = async () => {}) =>
		revokePairing(
			root,
			machine,
			snapshot.generation,
			async () => {
				disconnected++;
			},
			authorize,
		);
	await assert.rejects(revoke(), checkpoint);
	assert.equal(disconnected, 0);
	assert.equal(await readFile(peer, "utf8"), "malformed pin");
	assert.equal((await readFile(offered, "utf8")).length, 64);
	let authorityChecks = 0;
	await assert.rejects(
		revoke(async () => {
			if (++authorityChecks === 2) throw new Error("fixture authority lost before pin removal");
		}),
		/fixture authority lost/,
	);
	assert.equal(await readFile(peer, "utf8"), "malformed pin");
	failAt = checks + 3; // Label publish, invitation burn, then the final sync.
	await assert.rejects(revoke(), checkpoint);
	assert.equal(disconnected, 1);
	assert.deepEqual((await readdir(folder)).sort(), ["label", "orphaned-label"]);
});

it("moves a directory-shaped pin out of use without walking its contents", async (t) => {
	const { root, folder, peer } = await state(t);
	await makeSlot(root, machine);
	await mkdir(peer);
	await writeFile(join(peer, "fixture"), "untouched");
	const snapshot = await pairingPin(root, machine);
	assert.ok(snapshot);
	assert.equal(snapshot.usable, false);
	assert.equal(
		await revokePairing(
			root,
			machine,
			snapshot.generation,
			async () => {},
			async () => {},
		),
		true,
	);
	const entries = await readdir(folder);
	assert.equal(entries.length, 1);
	assert.ok(entries[0].startsWith(".unusable-peer-"));
	assert.equal(await readFile(join(folder, entries[0], "fixture"), "utf8"), "untouched");
	await inviteRecord(root, machine, options);
});

it("rolls back only its own new empty slot if the owner loses access during creation", async (t) => {
	const { root, folder } = await state(t);
	let checks = 0;
	await assert.rejects(
		makeSlot(root, machine, async () => {
			if (++checks === 2) throw new Error("fixture authority lost");
		}),
		/fixture authority lost/,
	);
	await assert.rejects(stat(folder), { code: "ENOENT" });
	await makeSlot(root, machine);
	await assert.rejects(
		makeSlot(root, machine, async () => {}),
		{ code: "EEXIST" },
	);
	assert.equal((await stat(folder)).isDirectory(), true);
});

it("keeps Bonjour advertise as a parent-only distribution opt-in", async (t) => {
	const { root, distPath } = await state(t);
	await makeSlot(root, machine);
	assert.equal(await bonjourAdvertise(root), false);
	const record = await inviteRecord(root, machine, options);
	assert.equal(record.split(" ")[1], "public");
	await setBonjourAdvertise(root, true);
	assert.equal(await readFile(distPath, "utf8"), `${distribution} bonjour\n`);
	assert.equal(await bonjourAdvertise(root), true);
	assert.equal(await setupMode(root), "public");
	// The pairing record never carries the parent opt-in.
	assert.equal((await inviteRecord(root, machine, options)).split(" ")[1], "public");
	await setBonjourAdvertise(root, true);
	assert.equal(await readFile(distPath, "utf8"), `${distribution} bonjour\n`);
	await assert.rejects(
		setBonjourAdvertise(root, false, async () => {
			throw new Error("fixture authority lost");
		}),
		/fixture authority lost/,
	);
	assert.equal(await readFile(distPath, "utf8"), `${distribution} bonjour\n`);
	await setBonjourAdvertise(root, false);
	assert.equal(await readFile(distPath, "utf8"), `${distribution}\n`);
	assert.equal(await bonjourAdvertise(root), false);
	// A mistyped flag is invalid settings, never a silent enable.
	await writeFile(distPath, `${distribution} bonjor`);
	assert.equal(await bonjourAdvertise(root), false);
	await assert.rejects(inviteRecord(root, machine, options), /Invalid Hydra distribution settings/);
	await assert.rejects(setBonjourAdvertise(root, true), /Invalid Hydra distribution settings/);
	assert.equal(await readFile(distPath, "utf8"), `${distribution} bonjor`);
});
