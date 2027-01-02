import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { FileError } from "@earendil-works/pi-roam/v1/server";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { landFile } from "../file-land.server.ts";

for (const testCase of [
	"partially written",
	"flush refused",
	"stale",
	"revoked",
	"cancelled",
	"rename refused",
	"landed",
] as const) {
	it(`stages in the target folder and protects the saved bytes when ${testCase}`, async (t) => {
		const folder = await mkdtemp(join(tmpdir(), "puck-land-"));
		t.after(() => rm(folder, { recursive: true, force: true }));
		const env = new NodeExecutionEnv({ cwd: folder });
		const path = join(folder, "trail.puck.json");
		await writeFile(path, "original");
		const control = new AbortController();
		const context = withAbortSignal(control.signal, BACKGROUND_CONTEXT);
		const fault = { ok: false as const, error: new FileError("permission_denied", "Injected failure") };
		const steps: string[] = [];
		const pending = landFile(
			{
				async writeFile(temp, bytes, ctx) {
					assert.equal(dirname(temp), folder);
					assert.notEqual(temp, path);
					assert.match(temp, /\.pi-roam-puck-[\da-f-]+$/);
					steps.push("write");
					if (testCase !== "partially written") return env.writeFile(temp, bytes, ctx);
					await env.writeFile(temp, "partial", ctx);
					return fault;
				},
				async flushFile(temp, ctx) {
					steps.push("flush");
					return testCase === "flush refused" ? fault : env.flushFile(temp, ctx);
				},
				async renameFile(temp, destination, ctx) {
					steps.push("rename");
					return testCase === "rename refused" ? fault : env.renameFile(temp, destination, ctx);
				},
				async remove(temp, options, ctx) {
					assert.equal(ctx, BACKGROUND_CONTEXT);
					steps.push("remove");
					return env.remove(temp, options, ctx);
				},
				async flushDir(path, ctx) {
					assert.equal(ctx, BACKGROUND_CONTEXT);
					steps.push("flush directory");
					return env.flushDir(path, ctx);
				},
			},
			path,
			new TextEncoder().encode("replacement"),
			async () => {
				steps.push("check");
				assert.equal(await readFile(path, "utf8"), "original");
				if (testCase === "revoked") throw new Error("Access revoked");
				if (testCase === "cancelled") control.abort();
				return testCase !== "stale";
			},
			context,
		);
		if (testCase === "landed") {
			assert.equal(await pending, true);
			assert.deepEqual(steps, ["write", "flush", "check", "rename", "flush directory"]);
		} else {
			if (testCase === "stale") assert.equal(await pending, false);
			else await assert.rejects(pending);
			assert.equal(steps.at(-1), "remove");
			assert.equal(steps.includes("rename"), testCase === "rename refused");
		}
		assert.equal(await readFile(path, "utf8"), testCase === "landed" ? "replacement" : "original");
		assert.deepEqual(await readdir(folder), ["trail.puck.json"]);
	});
}
