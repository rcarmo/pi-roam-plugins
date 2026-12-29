import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { supervise } from "../supervisor.ts";

it(
	"only runs a pinned local parent, restarts after failure and waits for shutdown",
	{ skip: !["linux", "darwin"].includes(process.platform), timeout: 15000 },
	async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "hydra-supervise-"));
		t.after(() => rm(dir, { recursive: true, force: true }));
		const executable = join(dir, "pi-roam-hydra");
		const marker = join(dir, "supervise.sha256");
		const pid = join(dir, "pid");
		const script =
			'#!/bin/sh\nset -eu\ncd -P "$2"\ntest "$1" = parent && test "$3" = 0.0.0.0:0 && test "$PPID" = "$PI_HYDRA_SUPERVISOR_PID" || exit 1\ntrap "" TERM\necho $$ > pid\nexec /bin/sleep 90\n';
		await writeFile(executable, script, { mode: 0o700 });
		const config = join(dir, "distribution");
		await writeFile(config, "public\n");
		const digest = createHash("sha256").update(script).digest("hex");
		await supervise(dir, new AbortController().signal, () => assert.fail("external parent"));
		for (const tamper of ["checksum", "symlink"]) {
			const stop = new AbortController();
			let failed = false;
			if (tamper === "checksum") await writeFile(marker, "1".repeat(64));
			else {
				await rm(marker);
				await writeFile(join(dir, "other"), digest);
				await symlink("other", marker);
			}
			await supervise(dir, stop.signal, () => {
				failed = true;
				stop.abort();
			});
			assert.ok(failed);
			await assert.rejects(readFile(pid), { code: "ENOENT" });
		}
		await rm(marker);
		await writeFile(marker, `${digest}\n`);
		await writeFile(config, "192.0.2.2:40000\n");
		const refused = new AbortController();
		let message = "";
		await supervise(dir, refused.signal, (reason) => {
			message = reason;
			refused.abort();
		});
		assert.match(message, /relay route/);
		await assert.rejects(readFile(pid), { code: "ENOENT" });
		await writeFile(config, "public\n");
		await rm(executable);
		const wait = async (old?: number) => {
			for (let i = 0; i < 200; i++) {
				const n = Number(await readFile(pid, "utf8").catch(() => 0));
				if (n > 1 && n !== old) return n;
				await delay(30);
			}
			throw new Error("test parent failed to start");
		};
		const stop = new AbortController();
		let failures = 0;
		const missing = Promise.withResolvers<string>();
		const running = supervise(dir, stop.signal, (reason) => {
			failures++;
			missing.resolve(reason);
		});
		let second: number;
		try {
			assert.match(await missing.promise, /missing/);
			await writeFile(executable, script, { mode: 0o700 });
			const first = await wait();
			process.kill(first, "SIGKILL");
			second = await wait(first);
			assert.equal(failures, 1);
		} finally {
			stop.abort();
			await running;
		}
		assert.throws(() => process.kill(second, 0), { code: "ESRCH" });
	},
);
