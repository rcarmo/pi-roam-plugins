import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { makeSlot, slotOf } from "../grants.ts";
import { invite } from "../invite.ts";

it("runs the automatic paste block with the pinned architecture and passes the pairing record only on stdin", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-invite-"));
	t.after(() => rm(dir, { force: true, recursive: true }));
	const bin = join(dir, "bin");
	const tmp = join(dir, "tmp");
	await mkdir(bin);
	await mkdir(tmp);
	// No network, real install, account changes, or systemd. The download stubs
	// stand in for just the pinned remote asset, not tar or checksum validation.
	await writeFile(join(bin, "uname"), '#!/bin/sh\nprintf "%s\\n" "$FIXTURE_ARCH"\n', { mode: 0o700 });
	await writeFile(
		join(bin, "curl"),
		`#!/bin/sh
[ "$1" = --disable ] || exit 1
for url do :; done
case "$url" in
https://fixture.invalid/release/pi-roam-hydra-linux-x64.tar.gz) asset=x64;;
https://fixture.invalid/release/pi-roam-hydra-linux-arm64.tar.gz) asset=arm64;;
*) exit 1;;
esac
if IFS= read -r line; then exit 1; fi
cp "$FIXTURE_DIR/$asset" bundle && printf 200
`,
		{ mode: 0o700 },
	);
	const fixture = join(dir, "install.sh");
	const checksum = async (arch: string) => {
		await writeFile(
			fixture,
			`[ "$(stat -c %a .)" = 700 ] || exit 1
printf '%s\\n' '${arch}' "$#" "$@" > "$FIXTURE_DIR/args"
cat > "$FIXTURE_DIR/stdin"
`,
		);
		const bundle = join(dir, arch);
		assert.equal(spawnSync("tar", ["-czf", bundle, "-C", dir, "install.sh"]).status, 0);
		return createHash("sha256")
			.update(await readFile(bundle))
			.digest("hex");
	};
	const x64 = await checksum("x64");
	const arm64 = await checksum("arm64");
	const parent = "0".repeat(64);
	await writeFile(join(dir, "public"), parent);
	await writeFile(join(dir, "distribution"), `public https://fixture.invalid/release ${x64} ${arm64}`);
	await makeSlot(dir, "test");
	const slot = slotOf("test");
	const run = (input: string, arch: string) =>
		spawnSync("sh", ["-x"], {
			cwd: dir,
			encoding: "utf8",
			input,
			env: { ...process.env, FIXTURE_DIR: dir, FIXTURE_ARCH: arch, PATH: `${bin}:/usr/bin:/bin`, TMPDIR: tmp },
		});
	const opts = { mode: "public", relay: "", rendezvous: false };
	// The parent endpoint ID is all zeros, so the derived label is 00000000.
	for (const [options, arch, args, label] of [
		[undefined, "x86_64", "x64\n2\n--name\n00000000\n", "00000000"],
		[{ ...opts, executionUser: "pi-hydra" }, "aarch64", "arm64\n2\n--name\n00000000\n", "00000000"],
		[
			{ ...opts, executionUser: "lab_user-2" },
			"arm64",
			"arm64\n4\n--user\nlab_user-2\n--name\n00000000\n",
			"00000000",
		],
		[{ ...opts, label: "lab-pi" }, "x86_64", "x64\n2\n--name\nlab-pi\n", "lab-pi"],
	] as const) {
		const paste = await invite(dir, "test", options);
		const ticket = await readFile(join(dir, slot, "invite"), "utf8");
		const expected = `${parent} public ${slot} ${ticket}\n`;
		const result = run(paste, arch);
		assert.equal(result.status, 0);
		assert.equal((await readFile(join(dir, "stdin"), "utf8")) === expected, true);
		assert.equal(await readFile(join(dir, "args"), "utf8"), args);
		// The suggested label is recorded in the slot at invite time; the
		// pairing record itself stays four fields.
		assert.equal(await readFile(join(dir, slot, "label"), "utf8"), label);
		assert.equal(`${result.stdout}${result.stderr}`.includes(ticket), false);
		assert.deepEqual(await readdir(tmp), []);
	}
	for (const label of ["-lab", "lab-", "Lab", "current", "previous", "lab pi", "x".repeat(33)])
		await assert.rejects(invite(dir, "test", { ...opts, label }), /Invalid Hydra namespace label/);
	assert.equal(await readFile(join(dir, slot, "label"), "utf8"), "lab-pi");
	await rm(join(dir, "args"));
	const paste = await invite(dir, "test", opts);
	assert.equal(run(paste, "i686").status, 1);
	await writeFile(join(dir, "x64"), await readFile(join(dir, "arm64")));
	assert.equal(run(paste, "x86_64").status, 1);
	await assert.rejects(readFile(join(dir, "args")), { code: "ENOENT" });
	assert.deepEqual(await readdir(tmp), []);

	const ticketPath = join(dir, slot, "invite");
	const before = await readFile(ticketPath, "utf8");
	await writeFile(join(dir, "distribution"), `public http://127.0.0.1:8431/release ${x64} ${arm64}`);
	await assert.rejects(invite(dir, "test", opts), /Invalid Hydra distribution settings/);
	assert.equal((await readFile(ticketPath, "utf8")) === before, true);
});
