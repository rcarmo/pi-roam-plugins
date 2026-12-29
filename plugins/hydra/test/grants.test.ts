import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { forgetSlot, locked, makeSlot, slotOf } from "../grants.ts";
import { invite } from "../invite.ts";

it("holds the Rust directory lock throughout async work, releases it on error and rejects unsafe permissions", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-lock-"));
	t.after(() => rm(dir, { force: true, recursive: true }));
	// Another process must see the lock. When the lock is taken, lockf exits with 75 and flock with 1.
	const [tool, args, busy] =
		process.platform === "darwin"
			? (["/usr/bin/lockf", ["-ks", "-t", "0", dir, "true"], 75] as const)
			: (["/usr/bin/flock", ["-xn", dir, "true"], 1] as const);
	const probe = () => spawnSync(tool, args).status;
	await assert.rejects(
		locked(dir, async () => {
			await stat(dir);
			assert.equal(probe(), busy);
			throw new Error("cancel");
		}),
		/cancel/,
	);
	assert.equal(probe(), 0);
	await chmod(dir, 0o755);
	await assert.rejects(makeSlot(dir, "a"), /private/);
});
it("rotation leaves one valid ticket and a stale call cannot resurrect a removed slot", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-grant-"));
	t.after(() => rm(dir, { force: true, recursive: true }));
	await writeFile(join(dir, "public"), "0".repeat(64));
	await writeFile(
		join(dir, "distribution"),
		`127.0.0.1:42860 https://example.invalid ${"a".repeat(64)} ${"b".repeat(64)}`,
	);
	await makeSlot(dir, "m");
	const commands = await Promise.all([invite(dir, "m"), invite(dir, "m")]);
	const active = await readFile(join(dir, slotOf("m"), "invite"), "utf8");
	assert.equal(commands.filter((cmd) => cmd.includes(active)).length, 1);
	await forgetSlot(dir, "m");
	await assert.rejects(invite(dir, "m"), { code: "ENOENT" });
	await assert.rejects(stat(join(dir, slotOf("m"))), { code: "ENOENT" });
});

it("separates direct, managed discovery and private relay routes without accepting shell syntax", async () => {
	const { validRoute } = await import("../invite.ts");
	for (const r of [
		"auto",
		"https://relay.example",
		"https://relay.example:443",
		"http://127.0.0.1:8800",
		"192.0.2.1:42860",
	])
		assert.ok(validRoute(r));
	for (const r of [
		"",
		"auto;false",
		"http://relay.example",
		"https://user@relay.example",
		"https://host/path",
		"https://127.1",
		"https://not..valid",
		"0.0.0.0:1234",
		"https://relay.example:0",
		"https://host?key=1",
		"https://h'",
		"https://relay.example:65536",
		"192.0.2.1:0",
		"0.0.0.0:0",
	])
		assert.ok(!validRoute(r));
});
it("selects relay and rendezvous independently, rejects a stale or unsafe choice before changing the grant", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-options-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await writeFile(join(dir, "public"), "0".repeat(64));
	await makeSlot(dir, "m");
	for (const [parent, mode, without] of [
		["auto", "auto", "public"],
		["auto+https://parent.example", "private-auto", "https://parent.example"],
		["public", "public", "public"],
		["https://parent.example", "private", "https://parent.example"],
	] as const) {
		await writeFile(
			join(dir, "distribution"),
			`${parent} https://example.invalid ${"a".repeat(64)} ${"b".repeat(64)}`,
		);
		for (const relay of ["", "https://client.example:443"])
			for (const rendezvous of [true, false]) {
				const issue = invite(dir, "m", { mode, relay, rendezvous });
				if (rendezvous && parent === without) {
					await assert.rejects(issue, /disabled/);
					continue;
				}
				const command = await issue;
				assert.ok(command.includes(` ${rendezvous ? parent : without}${relay ? `,${relay}` : ""} ${slotOf("m")} `));
			}
		const ticket = join(dir, slotOf("m"), "invite");
		const before = await readFile(ticket, "utf8");
		for (const relay of [
			"https://client.invalid'",
			"https://token@client",
			"https://a,https://b",
			"http://client.example",
		])
			await assert.rejects(invite(dir, "m", { mode, rendezvous: false, relay }));
		await assert.rejects(invite(dir, "m", { mode: "stale", rendezvous: false, relay: "" }));
		assert.ok((await readFile(ticket, "utf8")) === before);
	}
});
