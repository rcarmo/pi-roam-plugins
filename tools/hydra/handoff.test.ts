import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { promisify } from "node:util";
import { installationBlock } from "../../plugins/hydra/invite.ts";
import { androidBlock, transferAdb } from "./handoff-adb.ts";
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

it("accepts only the generated Android delivery inputs", () => {
	const dist = { base: "https://fixture.invalid", x64: "a".repeat(64), arm64: "b".repeat(64) };
	for (const [user, label] of [
		["", ""],
		["app_user", "lab-pi"],
	] as const) {
		const input = installationBlock(dist, user, label, "fixture input");
		assert.deepEqual(androidBlock(Buffer.from(`${input}\n`)), { ...dist, user, label, record: "fixture input" });
		assert.throws(() => androidBlock(Buffer.from(input.replace("curl", "something-else"))));
		assert.throws(() => androidBlock(Buffer.from(`${input}\n${input}`)));
		assert.throws(() => transferAdb("-d", Buffer.from(input)));
	}
});

it("runs the actual ADB stdin framing, verifies before extraction and propagates remote failures", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "test-hydra-adb-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const adb = join(dir, "adb");
	const exec = promisify(execFile);
	await writeFile(
		join(dir, "su"),
		`#!/bin/sh
[ "$1" = -c ] || exit 1
exec /bin/sh -c "$2"
`,
		{ mode: 0o700 },
	);
	await writeFile(
		adb,
		`#!${process.execPath}
const {spawnSync} = require('node:child_process');
const args = process.argv.slice(2);
if (args.slice(0,4).join(' ') !== '-s SERIAL shell -T') process.exit(1);
if (args[4] === '/system/bin/uname -m') { console.log('aarch64'); process.exit(0) }
if (args[4].includes('private fixture') || args[4].includes('com.termux')) process.exit(1);
const command = args[4].replaceAll('/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk','${dir}:/usr/bin:/bin')
 .replaceAll('/system/bin/', '/usr/bin/').replaceAll('/data/adb','${dir}')
 .replace('$(id -u)', '0');
const fs = require('node:fs');
const input = fs.readFileSync(0);
if (fs.existsSync('${dir}/corrupt')) input[input.length - 1] ^= 1;
process.exit(spawnSync('/bin/sh',['-c',command],{input}).status ?? 1);
`,
		{ mode: 0o700 },
	);
	await writeFile(
		join(dir, "install-android.sh"),
		`set -eu
[ "$1 $2 $3 $4" = '--user app_user --name lab-pi' ]
[ -z "\${record+x}" ]
IFS= read -r line
[ "$line" = 'private fixture' ]
echo called >> '${dir}/calls'
[ ! -f '${dir}/fail' ] || exit 37
`,
	);
	await exec("tar", ["-czf", join(dir, "archive"), "-C", dir, "install-android.sh"]);
	const archive = await readFile(join(dir, "archive"));
	const arm64 = createHash("sha256").update(archive).digest("hex");
	const dist = { base: "https://fixture.invalid", x64: "a".repeat(64), arm64 };
	const input = Buffer.from(installationBlock(dist, "app_user", "lab-pi", "private fixture"));
	const fetchArchive = (url: string) => {
		assert.equal(url, `${dist.base}/pi-roam-hydra-linux-arm64.tar.gz`);
		return archive;
	};
	assert.equal(
		transferAdb("SERIAL", input, adb, () => Buffer.from("corrupt")),
		false,
	);
	await writeFile(join(dir, "corrupt"), "");
	assert.equal(transferAdb("SERIAL", input, adb, fetchArchive), false);
	await rm(join(dir, "corrupt"));
	assert.equal(transferAdb("SERIAL", input, adb, fetchArchive), true);
	await writeFile(join(dir, "fail"), "");
	assert.equal(transferAdb("SERIAL", input, adb, fetchArchive), false);
	assert.equal(await readFile(join(dir, "calls"), "utf8"), "called\ncalled\n");
});
