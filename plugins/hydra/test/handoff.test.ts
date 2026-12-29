import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	chmod,
	chown,
	link,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { listHandoffs, readHandoff, runHandoff } from "../handoff.server.ts";

const descriptor = {
	label: "Synthetic transport",
	destination: "Test target",
	workspace: "test-session",
	delivery: "private-stdin",
	script: "cat >/dev/null\n",
};
const unavailable = { name: "Error", message: "Hydra handoff is not available." };
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

async function scratch(t: TestContext) {
	// A handoff path must not contain a symlink. On macOS, TMPDIR is under /var, which is a symlink.
	const dir = await mkdtemp(join(await realpath(tmpdir()), "hydra-handoff-"));
	const folder = join(dir, "handoffs");
	t.after(() => rm(dir, { force: true, recursive: true }));
	await mkdir(folder, { mode: 0o700 });
	const path = (id: string) => join(folder, `${id}.json`);
	const put = (id: string, fields: Record<string, unknown> = {}) =>
		writeFile(path(id), JSON.stringify({ ...descriptor, ...fields }), { mode: 0o600 });
	return { dir, folder, path, put };
}

it("lists just sorted descriptions and invalidates a reviewed file even on same-content replacement", async (t) => {
	const { dir, path, put } = await scratch(t);
	await put("zulu", { delivery: "retained-payload" });
	await put("alpha");
	const { script, ...visible } = descriptor;
	assert.deepEqual(await listHandoffs(dir), [
		{ id: "alpha", ...visible },
		{ id: "zulu", ...visible, delivery: "retained-payload" },
	]);
	const first = await readHandoff(dir, "alpha");
	assert.equal(first.script, script);
	assert.equal(first.revision, (await readHandoff(dir, "alpha")).revision);
	assert.deepEqual({ ...first }, { id: "alpha", ...visible });
	await put("replacement");
	await rename(path("replacement"), path("alpha"));
	const twice = await readHandoff(dir, "alpha");
	assert.notEqual(first.revision, twice.revision);
	await put("alpha", { workspace: "another-session", script: "exit 97" });
	const edited = await readHandoff(dir, "alpha");
	assert.notEqual(twice.revision, edited.revision);
	assert.equal(edited.workspace, "another-session");
	assert.equal(first.workspace, visible.workspace);
	assert.equal(first.script, script);
});

it("refuses unsafe directory modes, ownership and symlinks, including symlinked root prefixes", async (t) => {
	const { dir, folder, put } = await scratch(t);
	await put("valid");
	async function refuses(root: string) {
		assert.deepEqual(await listHandoffs(root), []);
		await assert.rejects(readHandoff(root, "valid"), unavailable);
	}
	await chmod(dir, 0o750);
	await refuses(dir);
	await chmod(dir, 0o700);
	await chmod(folder, 0o500);
	await refuses(dir);
	await chmod(folder, 0o700);
	if (process.geteuid?.() === 0) {
		for (const path of [dir, folder]) {
			await chown(path, 65534, 65534);
			await refuses(dir);
			await chown(path, 0, 0);
		}
	}
	const alternate = join(dir, "owned-root");
	const alias = join(dir, "alias");
	await mkdir(alternate, { mode: 0o700 });
	await mkdir(join(alternate, "nested"), { mode: 0o700 });
	await symlink(alternate, alias);
	await rename(folder, join(alternate, "nested", "handoffs"));
	await refuses(`${alias}/nested`);
	await rename(join(alternate, "nested", "handoffs"), join(alternate, "handoffs"));
	assert.equal((await readHandoff(alternate, "valid")).id, "valid");
	await refuses(`${alias}/`);
	await symlink(join(alternate, "handoffs"), folder);
	await refuses(dir);
});

it("omits bad profiles without surfacing their names or parse and file diagnostics", { timeout: 5000 }, async (t) => {
	const { dir, path, put } = await scratch(t);
	await put("valid");
	await put("wide-mode");
	await chmod(path("wide-mode"), 0o640);
	await put("read-only");
	await chmod(path("read-only"), 0o400);
	await put("link-source");
	await link(path("link-source"), path("hard-link"));
	await symlink(path("valid"), path("link"));
	await mkdir(path("folder"), { mode: 0o700 });
	execFileSync("mkfifo", ["-m", "600", path("pipe")]);
	await writeFile(path("bad-json"), '{"sensitive diagnostic canary"', { mode: 0o600 });
	await writeFile(path("bad-utf8"), Buffer.from([0xff]), { mode: 0o600 });
	await writeFile(path("large-file"), " ".repeat(32 * 1024 + 1), { mode: 0o600 });
	await put("large-script", { script: "é".repeat(8193) });
	await put("large-label", { label: "é".repeat(65) });
	await put("large-destination", { destination: "x".repeat(257) });
	await put("large-workspace", { workspace: "x".repeat(129) });
	await put("line-break", { label: "signed\nby" });
	await put("bidi", { destination: "host\u202e" });
	await put("nul-script", { script: "cat\u0000" });
	await put("bad-surrogate", { script: "cat # \ud800" });
	await put("empty-workspace", { workspace: "" });
	await put("no-workspace", { workspace: undefined });
	await put("bad-delivery", { delivery: "public" });
	await put("extra-fields", { other: "diagnostic canary" });
	await put("bad_id");
	await put("7profile");
	await put("x".repeat(49));
	if (process.geteuid?.() === 0) {
		await put("foreign-owner");
		await chown(path("foreign-owner"), 65534, 65534);
		await assert.rejects(readHandoff(dir, "foreign-owner"), unavailable);
	}
	assert.deepEqual(
		(await listHandoffs(dir)).map(({ id }) => id),
		["valid"],
	);
	for (const id of [
		"wide-mode",
		"read-only",
		"link-source",
		"hard-link",
		"link",
		"folder",
		"pipe",
		"bad-json",
		"bad-utf8",
		"large-file",
		"large-script",
		"large-label",
		"large-destination",
		"large-workspace",
		"line-break",
		"bidi",
		"nul-script",
		"bad-surrogate",
		"empty-workspace",
		"no-workspace",
		"bad-delivery",
		"extra-fields",
		"bad_id",
		"7profile",
		"x".repeat(49),
		"valid\n",
		"../valid",
		"no-such-id",
	])
		await assert.rejects(readHandoff(dir, id), unavailable);
});

it("limits candidate profiles and unrelated directory entries before either listing or opening a runner", async (t) => {
	const { dir, folder, path, put } = await scratch(t);
	for (let i = 0; i < 32; i++) await put(`route-${i}`);
	assert.equal((await listHandoffs(dir)).length, 32);
	await put("one-too-many");
	assert.deepEqual(await listHandoffs(dir), []);
	await assert.rejects(readHandoff(dir, "route-0"), unavailable);
	await rm(path("one-too-many"));
	for (let i = 0; i < 33; i++) await writeFile(join(folder, `unrelated-${i}`), "");
	assert.deepEqual(await listHandoffs(dir), []);
	await assert.rejects(readHandoff(dir, "route-0"), unavailable);
});

it("runs only the captured script, with exact stdin, no custom argv or environment, and discarded outputs", async (t) => {
	const { dir, put } = await scratch(t);
	const payload = "  test-only bootstrap\n# 字\nsecond\0part\nno final newline";
	const received = join(dir, "received");
	const argv = join(dir, "argv");
	const marker = "synthetic runner text not in argv";
	const key = "HYDRA_HANDOFF_TEST_INHERITED";
	const previous = process.env[key];
	process.env[key] = "synthetic environment only";
	t.after(() => {
		if (previous === undefined) delete process.env[key];
		else process.env[key] = previous;
	});
	await put("runner", {
		script: [
			`# ${marker}`,
			`[ "$#" = 0 ] && [ "$PWD" = / ] && [ "$(umask)" = 0077 ] || exit 5`,
			`[ "\${${key}+present}" != present ] && [ "\${HOME+present}" != present ] || exit 6`,
			`[ "$PATH" = /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin ] || exit 7`,
			...(process.platform === "darwin"
				? [
						`[ ! -e /dev/fd/3 ] || exit 8`,
						`[ "$(/usr/sbin/lsof -a -p $$ -d 1,2 -Fn | grep -c '^n/dev/null$')" = 2 ] || exit 8`,
						`ps -ww -o args= -p $$ >${shellQuote(argv)} || exit 9`,
					]
				: [
						`[ ! -e /proc/$$/fd/3 ] && [ /proc/$$/fd/1 -ef /dev/null ] && [ /proc/$$/fd/2 -ef /dev/null ] || exit 8`,
						`cat /proc/$$/cmdline >${shellQuote(argv)} || exit 9`,
					]),
			`cat >${shellQuote(received)} || exit 10`,
			`printf 'synthetic stdout'; printf 'synthetic stderr' >&2`,
		].join("\n"),
	});
	const approved = await readHandoff(dir, "runner");
	await put("runner", { script: "exit 97" });
	assert.equal(await runHandoff(approved, payload, BACKGROUND_CONTEXT), true);
	assert.deepEqual(await readFile(received), Buffer.from(payload));
	const line = await readFile(argv, "utf8");
	// ps joins the arguments with spaces, so on macOS the test checks only the start and the end.
	const ran = process.platform === "darwin" ? [line] : line.split("\0");
	if (process.platform === "darwin") assert.match(line, /^\/bin\/sh -c .* hydra-handoff\n$/s);
	else {
		assert.equal(ran[0], "/bin/sh");
		assert.equal(ran[1], "-c");
		assert.equal(ran[3], "hydra-handoff");
		assert.equal(ran.length, 5);
	}
	assert.ok(!ran.some((arg) => arg.includes(marker) || arg.includes(payload)));
});

it("refuses oversized inputs and pre-cancelled runs; does not replay a failed delivery", async (t) => {
	const { dir, put } = await scratch(t);
	const count = join(dir, "count");
	await put("runner", { script: `cat >/dev/null; printf 'attempt\\n' >>${shellQuote(count)}; exit 97` });
	const approved = await readHandoff(dir, "runner");
	assert.equal(await runHandoff(approved, "é".repeat(32 * 1024 + 1), BACKGROUND_CONTEXT), false);
	assert.equal(await runHandoff(approved, "test", withAbortSignal(AbortSignal.abort(), BACKGROUND_CONTEXT)), false);
	await assert.rejects(readFile(count), { code: "ENOENT" });
	assert.equal(await runHandoff(approved, "a".repeat(64 * 1024), BACKGROUND_CONTEXT), false);
	assert.equal(await readFile(count, "utf8"), "attempt\n");
});

it(
	"cancels the shell and a running helper in its process group after private stdin is sent",
	{ timeout: 10_000 },
	async (t) => {
		const { dir, put } = await scratch(t);
		const ready = join(dir, "ready");
		const controller = new AbortController();
		const helper = `printf '%s' "$$" >${shellQuote(ready)}; exec sleep 60`;
		await put("runner", { script: `cat >/dev/null; /bin/sh -c ${shellQuote(helper)} & wait` });
		const approved = await readHandoff(dir, "runner");
		const running = runHandoff(approved, "synthetic block", withAbortSignal(controller.signal, BACKGROUND_CONTEXT));
		t.after(async () => {
			controller.abort();
			await running;
		});
		const pid = await poll(async () => {
			const value = await readFile(ready, "utf8").catch(() => "");
			return /^\d+$/.test(value) ? Number(value) : undefined;
		});
		assert.ok(pid, "helper did not start");
		controller.abort("synthetic abort reason");
		assert.equal(await running, false);
		const dead = await poll(async () => {
			const stat =
				process.platform === "darwin"
					? spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout
					: await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
			// An unreaped zombie no longer runs; not all test-host PID 1s reap it promptly.
			return !stat || /(^|\) )Z/.test(stat) ? true : undefined;
		});
		assert.ok(dead, "helper survived cancellation");
	},
);

async function poll<T>(read: () => Promise<T | undefined>): Promise<T | undefined> {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (value !== undefined) return value;
		await delay(20);
	}
}
