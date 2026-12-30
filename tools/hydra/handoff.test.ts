import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { promisify } from "node:util";
import { installationBlock } from "../../plugins/hydra/invite.ts";
import { adbArgs, androidBlock } from "./handoff-adb.ts";
import { baseUrl, run } from "./handoff-portainer.ts";
import { sshArgs, transfer, withAskpass } from "./handoff-ssh.ts";

it("uses the current Node runtime for SSH askpass under a clean PATH", async () => {
	const d = await mkdtemp(join(tmpdir(), "test-hydra-askpass-"));
	try {
		const credential = join(d, "credential");
		await writeFile(credential, "fixture SSH password\n", { mode: 0o600 });
		await withAskpass(credential, async (env) => {
			assert.equal(env.PATH, "/usr/bin:/bin");
			const response = await promisify(execFile)(env.SSH_ASKPASS!, [], { env });
			assert.equal(response.stdout, "fixture SSH password\n");
		});
	} finally {
		await rm(join(d, "credential"), { force: true });
		await rm(d, { recursive: true });
	}
});

it("sends sudo authentication before the separate root installer input", async () => {
	const script = `
const assert = require('node:assert/strict');
process.stderr.write('hydra-sudo-pass'); process.stderr.write('word-v1:');
const chunks = [];
process.stdin.on('data', b => {
 chunks.push(b);
 if (chunks.length === 1) {
  assert.equal(String(b), 'fixture sudo\\n');
  process.stdout.write('hydra-ssh-root-'); process.stdout.write('ready-v1\\n');
 }
});
process.stdin.on('end', () => {
 assert.equal(String(Buffer.concat(chunks)), 'fixture sudo\\nfixture installer\\n');
 process.stdout.write('ignored output');
});`;
	const p = spawn(process.execPath, ["-e", script], { stdio: "pipe" });
	assert.equal(await transfer(p, Buffer.from("fixture installer\n"), Buffer.from("fixture sudo"), 5000), true);
});

it("refuses a transport that exits without root readiness", async () => {
	const p = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "pipe" });
	assert.equal(await transfer(p, Buffer.from("fixture installer\n"), undefined, 5000), false);
});

it("refuses unpinned SSH target inputs", () => {
	const o = { host: "host.test", user: "user", port: 22, sudo: false, password: false, knownHosts: "/etc/pin" };
	assert.ok(sshArgs(o).includes("StrictHostKeyChecking=yes"));
	assert.throws(() => sshArgs({ ...o, knownHosts: "~/.ssh/known_hosts" }));
	assert.throws(() => sshArgs({ ...o, host: "-oProxyCommand" }));
});

it("starts Portainer once, waits for a running exec, and refuses oversize or ambiguous targets", async () => {
	const target = "a".repeat(64);
	const id = "b".repeat(64);
	const calls: { path: string; data?: object; readJson?: boolean }[] = [];
	let polls = 0;
	const request = async (path: string, data?: object, readJson?: boolean) => {
		calls.push({ path, data, readJson });
		if (path.startsWith("/containers")) return { Id: id };
		if (path.endsWith("/json")) return ++polls === 1 ? { Running: true } : { Running: false, ExitCode: 0 };
		return {};
	};
	const signal = AbortSignal.timeout(2000);
	assert.equal(await run(request, target, Buffer.from("fixture setup\n"), signal, 1), true);
	assert.deepEqual(
		calls.map((x) => x.path),
		[`/containers/${target}/exec`, `/exec/${id}/start`, `/exec/${id}/json`, `/exec/${id}/json`],
	);
	assert.deepEqual(calls[1]?.data, { Detach: true, Tty: false });
	assert.equal(await run(request, "prefix", Buffer.from("fixture setup\n"), signal), false);
	assert.equal(await run(request, target, Buffer.alloc(2049, 97), signal), false);
	assert.equal(calls.length, 4);
	assert.throws(() => baseUrl("http://portainer.test"));
	assert.throws(() => baseUrl("https://user:token@portainer.test"));
});

it("selects only the Android installer and keeps stdin out of ADB arguments", () => {
	const dist = { base: "https://fixture.invalid", x64: "a".repeat(64), arm64: "b".repeat(64) };
	for (const user of ["", "app_user"]) {
		const input = installationBlock(dist, user, "fixture input");
		const changed = androidBlock(Buffer.from(input));
		assert.equal(changed, `${input.replace("sh ./install.sh", "sh ./install-android.sh")}\n`);
		assert.throws(() => androidBlock(Buffer.from(changed)));
		assert.throws(() => androidBlock(Buffer.from(`${input}\n${input}`)));
	}
	const args = adbArgs("SERIAL");
	assert.deepEqual(args.slice(0, 4), ["-s", "SERIAL", "shell", "-T"]);
	assert.match(args[4]!, /TMPDIR=\/data\/adb; exec \/system\/bin\/sh -s'/);
	assert.throws(() => adbArgs("-d"));
	assert.throws(() => adbArgs(""));
});
