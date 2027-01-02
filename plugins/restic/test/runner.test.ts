import assert from "node:assert/strict";
import { it } from "node:test";
import { type Context, BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	parseProgress,
	parseSnapshots,
	pruneResticPreview,
	type ResticEnv,
	resticArgs,
	runRestic,
	SNAPSHOT_JSON_CAP,
	verifySnapshotEvidence,
} from "../runner.ts";
import { effectiveBackupPaths } from "../validate.ts";

const credential = { password: "correct horse battery", env: { AWS_SECRET_ACCESS_KEY: "shhh-secret" } };
const input = { repository: "s3:server/bucket", credential, platform: "posix" as const };
const fullA = "a".repeat(64);
const fullB = "b".repeat(64);
const target = "/srv/restore";
const temp = "/tmp/rcarmo-restic-test";
const retention = { keepLast: 1, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 };
const ok = <T>(value: T) => ({ ok: true as const, value });
const fail = (code: string) => ({ ok: false as const, error: { code, message: credential.password } });
const fragment = (text: string, size = 32_749) =>
	Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size));

function fakeEnv(options?: {
	readonly exitCode?: number;
	readonly stdout?: string;
	readonly chunks?: readonly string[];
	readonly lookupFailure?: string;
	readonly targetKind?: string;
	readonly aliases?: Readonly<Record<string, string>>;
	readonly unresolved?: readonly string[];
	readonly mkdirExitCode?: number;
	readonly mkdirError?: string;
	readonly createdTargetAlias?: string;
	readonly cleanupFailure?: string;
	readonly chmodFailure?: boolean;
	readonly abort?: AbortController;
	readonly abortThenSuccess?: AbortController;
}) {
	const calls: { argv: readonly string[]; env?: Record<string, string>; timeout?: number; context: Context }[] = [];
	const stdoutChunks: string[] = [];
	const writes: string[] = [];
	const created: string[] = [];
	const removed: { path: string; recursive: boolean; aborted: boolean | undefined }[] = [];
	const events: string[] = [];
	const env: ResticEnv = {
		exec: async (argv, execOptions, execContext) => {
			calls.push({ argv, env: execOptions.env, timeout: execOptions.timeout, context: execContext });
			events.push(argv.join(" "));
			if (argv[0] === "mkdir") {
				if (options?.mkdirError) return fail(options.mkdirError);
				const exitCode = options?.mkdirExitCode ?? 0;
				if (exitCode === 0) created.push(argv.at(-1)!);
				return ok({ exitCode });
			}
			if (argv[0] === "restic") {
				for (const chunk of options?.chunks ?? [options?.stdout ?? ""]) {
					if (execContext.abortSignal?.aborted) break;
					stdoutChunks.push(chunk);
					execOptions.onOutput?.(chunk, execContext, { stream: "stdout" });
				}
				if (!execContext.abortSignal?.aborted)
					execOptions.onOutput?.("password is correct horse battery\n", execContext, { stream: "stderr" });
				if (execContext.abortSignal?.aborted) return fail("aborted");
				if (options?.abort) {
					options.abort.abort();
					return fail("aborted");
				}
				if (options?.abortThenSuccess) {
					options.abortThenSuccess.abort();
					return ok({ exitCode: 0 });
				}
			}
			return ok({ exitCode: argv[0] === "chmod" ? (options?.chmodFailure ? 1 : 0) : (options?.exitCode ?? 0) });
		},
		createTempDir: async () => {
			events.push("temp");
			return ok(temp);
		},
		writeFile: async (_path, content) => {
			events.push(content ? "secret write" : "empty file");
			writes.push(content);
			return ok(undefined);
		},
		remove: async (path, args, ctx) => {
			removed.push({ path, recursive: args.recursive, aborted: ctx.abortSignal?.aborted });
			return options?.cleanupFailure ? fail(options.cleanupFailure) : ok(undefined);
		},
		canonicalPath: async (path) => {
			if (options?.unresolved?.includes(path)) return fail("permission_denied");
			if (path === target && created.includes(path) && options?.createdTargetAlias)
				return ok(options.createdTargetAlias);
			return ok(options?.aliases?.[path] ?? path);
		},
		fileInfo: async (path) => {
			if (path !== target || created.includes(path)) return ok({ kind: "directory" });
			return options?.targetKind ? ok({ kind: options.targetKind }) : fail(options?.lookupFailure ?? "not_found");
		},
	};
	return { env, calls, writes, removed, created, events, stdoutChunks };
}

it("runs backup with a protected password file and the SDK seconds timeout", async () => {
	const fake = fakeEnv({
		stdout: '{"message_type":"summary","snapshot_id":"abcdef123456","total_files_processed":42}\n',
	});
	const outcome = await runRestic(fake.env, "backup", { ...input, paths: ["/home/user"] }, context);
	assert.equal(outcome.snapshotId, "abcdef123456");
	assert.match(outcome.summary, /snapshot abcdef12, 42 file/);
	assert.doesNotMatch(JSON.stringify(outcome), /correct horse|shhh-secret|password is/);
	assert.deepEqual(fake.events.slice(0, 5), [
		"temp",
		`chmod 700 ${temp}`,
		"empty file",
		`chmod 600 ${temp}/password`,
		"secret write",
	]);
	const call = fake.calls.find((call) => call.argv[0] === "restic")!;
	assert.deepEqual(call.argv, [
		"restic",
		"--repo",
		input.repository,
		"--no-cache",
		"backup",
		"--json",
		"--",
		"/home/user",
	]);
	assert.equal(call.timeout, 21_600);
	assert.equal(call.env?.RESTIC_PASSWORD_COMMAND, "");
	assert.equal(call.env?.RESTIC_PASSWORD, "");
	assert.equal(call.env?.RESTIC_REPOSITORY_FILE, "");
	assert.equal(call.env?.RESTIC_PASSWORD_FILE, `${temp}/password`);
	assert.equal(call.env?.AWS_SECRET_ACCESS_KEY, "shhh-secret");
	assert.deepEqual(fake.removed, [{ path: temp, recursive: true, aborted: false }]);
});

it("refuses local repository overlap without allocating a password directory", async () => {
	const repository = "/vault/repo";
	const options = { aliases: { "/sources/alias": "/vault", "/sources/root": "/" } };
	for (const path of ["/vault/", repository, `${repository}/data`, "/sources/alias", "/sources/root"]) {
		const fixture = fakeEnv(options);
		await assert.rejects(
			runRestic(fixture.env, "backup", { ...input, repository, paths: [path] }, context),
			/overlaps the local repository/,
		);
		assert.deepEqual(fixture.events, []);
	}
	const separate = fakeEnv();
	assert.equal(
		(await runRestic(separate.env, "backup", { ...input, repository, paths: ["/vault/repo-copy"] }, context)).ok,
		true,
	);
});

it("refuses unresolved sources before allocating a password directory", async () => {
	const fixture = fakeEnv({ unresolved: ["/sources/data"] });
	await assert.rejects(
		runRestic(fixture.env, "backup", { ...input, paths: ["/sources/data"] }, context),
		/verify a backup path/,
	);
	assert.deepEqual(fixture.events, []);
});

it("refuses before writing a password if a source contains the lexical or canonical temp directory", async () => {
	const placedTemp = `/private${temp}`;
	for (const path of ["/tmp", "/private/tmp", "/sources/alias"]) {
		const fixture = fakeEnv({ aliases: { [temp]: placedTemp, "/sources/alias": "/private/tmp" } });
		await assert.rejects(
			runRestic(fixture.env, "backup", { ...input, paths: ["/safe", path] }, context),
			/overlaps the private password directory/,
		);
		assert.deepEqual(fixture.events, ["temp"]);
		assert.deepEqual(fixture.removed, [{ path: placedTemp, recursive: true, aborted: false }]);
	}
});

it("rejects unsafe runtime credentials, paths and unsupported targets before writing", async () => {
	const fake = fakeEnv();
	await assert.rejects(runRestic(fake.env, "snapshots", { ...input, platform: "windows" }, context), /POSIX/);
	await assert.rejects(runRestic(fake.env, "snapshots", { ...input, repository: "C:\\repo" }, context), /POSIX/);
	await assert.rejects(runRestic(fake.env, "backup", { ...input, paths: ["C:\\source"] }, context), /POSIX/);
	const forged = { password: "test", env: { RESTIC_PASSWORD_COMMAND: "do not use" } } as unknown as typeof credential;
	await assert.rejects(runRestic(fake.env, "snapshots", { ...input, credential: forged }, context), /not allowed/);
	assert.deepEqual(fake.events, []);
	const badChmod = fakeEnv({ chmodFailure: true });
	await assert.rejects(runRestic(badChmod.env, "snapshots", input, context), /secure the password/);
	assert.deepEqual(badChmod.writes, []);
	assert.equal(badChmod.removed.length, 1);
});

it("checks cleanup Results in an independent context after cancellation, without leaking diagnostics", async () => {
	const abort = new AbortController();
	const fake = fakeEnv({ abort });
	await assert.rejects(
		runRestic(fake.env, "snapshots", input, withAbortSignal(abort.signal, context)),
		/could not run/,
	);
	assert.deepEqual(fake.removed, [{ path: temp, recursive: true, aborted: false }]);
	const failed = fakeEnv({ cleanupFailure: "permission_denied", stdout: "[]" });
	await assert.rejects(runRestic(failed.env, "snapshots", input, context), {
		message: /cleanup could not be verified/,
	});
});

it("creates a new private directory before running Restic with no-overwrite", async () => {
	const args = { ...input, snapshotId: fullA, target };
	for (const targetKind of ["directory", "file", "symlink"]) {
		const fixture = fakeEnv({ targetKind });
		await assert.rejects(runRestic(fixture.env, "restore", args, context), /already exists/);
		assert.deepEqual(fixture.calls, []);
		assert.deepEqual(fixture.created, []);
	}
	const fixture = fakeEnv({ stdout: '{"total_files":3}\n' });
	const refused = { ...args, overwrite: true };
	await assert.rejects(runRestic(fixture.env, "restore", refused, context), /overwrite is not supported/);
	const outcome = await runRestic(fixture.env, "restore", args, context);
	assert.match(outcome.summary, /restored 3/);
	assert.deepEqual(fixture.created, [target]);
	assert.deepEqual(fixture.calls.at(-2)?.argv, ["mkdir", "-m", "700", "--", target]);
	assert.equal(fixture.calls.at(-2)?.timeout, 10);
	assert.deepEqual(fixture.calls.at(-1)?.argv.slice(-6), ["--target", target, "--overwrite", "never", "--", fullA]);
});

it("refuses restore aliases, protected paths, roots, lookup errors and a mkdir collision", async () => {
	const args = { ...input, snapshotId: fullA, target };
	const alias = fakeEnv({ aliases: { "/srv": "/private" } });
	await assert.rejects(runRestic(alias.env, "restore", args, context), /without symlinks or aliases/);
	const protectedAlias = fakeEnv({ aliases: { "/run/pi": "/srv/restore" } });
	await assert.rejects(
		runRestic(protectedAlias.env, "restore", { ...args, protectedPaths: ["/run/pi"] }, context),
		/protected/,
	);
	const denied = fakeEnv({ lookupFailure: "permission_denied" });
	await assert.rejects(runRestic(denied.env, "restore", args, context), /verify the restore target/);
	const fixture = fakeEnv();
	await assert.rejects(runRestic(fixture.env, "restore", { ...args, target: "/" }, context), /filesystem root/);
	await assert.rejects(
		runRestic(fixture.env, "restore", { ...args, machineRootPaths: [target] }, context),
		/machine root/,
	);
	await assert.rejects(
		runRestic(fixture.env, "restore", { ...args, protectedPaths: ["/srv/restore/pi"] }, context),
		/protected/,
	);
	await assert.rejects(
		runRestic(fixture.env, "restore", { ...args, repository: "/srv/restore/repo" }, context),
		/repository/,
	);
	for (const options of [{ mkdirExitCode: 1 }, { mkdirError: "timeout" }]) {
		const failed = fakeEnv(options);
		await assert.rejects(runRestic(failed.env, "restore", args, context), /create the new restore directory/);
		assert.equal(
			failed.calls.some((call) => call.argv[0] === "restic"),
			false,
		);
		assert.equal(failed.removed.length, 1);
	}
	const replaced = fakeEnv({ createdTargetAlias: "/private/other" });
	await assert.rejects(runRestic(replaced.env, "restore", args, context), /without symlinks or aliases/);
	assert.deepEqual(replaced.created, [target]);
	assert.equal(
		replaced.calls.some((call) => call.argv[0] === "restic"),
		false,
	);
});

it("previews the whole repository and applies only explicit reviewed full IDs", async () => {
	const fixture = fakeEnv({
		stdout: JSON.stringify([{ remove: [{ id: fullB }] }, { remove: null }, { remove: [{ id: fullA }] }]),
	});
	const ids = await pruneResticPreview(fixture.env, { ...input, retention }, context);
	assert.deepEqual(ids, [fullA, fullB]);
	assert.deepEqual(fixture.calls.at(-1)?.argv.slice(4), ["forget", "--dry-run", "--json", "--keep-last", "1"]);
	await runRestic(
		fixture.env,
		"forget",
		{ ...input, retention, forgetMode: { kind: "apply", snapshotIds: ids } },
		context,
	);
	assert.deepEqual(fixture.calls.at(-1)?.argv.slice(4), ["forget", "--prune", "--json", "--", fullA, fullB]);
	for (const snapshotIds of [[], ["abcdef12"], ["--keep-last"], [fullA, "latest"]]) {
		assert.throws(
			() => resticArgs("forget", { ...input, forgetMode: { kind: "apply", snapshotIds } }),
			/explicit reviewed full/,
		);
	}
	assert.throws(() => resticArgs("forget", { ...input, retention }), /explicit reviewed full/);
	assert.deepEqual(
		await pruneResticPreview(fakeEnv({ stdout: '[{"remove":null}]' }).env, { ...input, retention }, context),
		[],
	);
});

it("reads fragmented large snapshot lists and prune previews without publishing discarded metadata", async () => {
	// Match Restic's realistic whole-document shape while keeping the fixture synthetic.
	const snapshots = Array.from({ length: 2000 }, (_, n) => {
		const id = n.toString(16).padStart(64, "0");
		return {
			time: new Date(1_750_000_000_000 + n * 86_400_000).toISOString(),
			parent: "f".repeat(64),
			tree: id,
			paths: ["/srv/data", `/srv/${n % 10}/shhh-secret`],
			hostname: n === 1999 ? "host shhh-secret" : "host",
			username: "root",
			tags: ["archive", n % 2 ? "odd" : "even"],
			program_version: "restic 0.18.0",
			summary: { files_new: n, files_unmodified: 10, data_blobs: 5, padding: "x".repeat(300) },
			id,
			short_id: id.slice(0, 8),
		};
	});
	const listJson = JSON.stringify(snapshots);
	assert.ok(Buffer.byteLength(listJson) > 256 * 1024);
	const listed = fakeEnv({ chunks: fragment(listJson) });
	const list = await runRestic(listed.env, "snapshots", { ...input, snapshotLimit: 200 }, context);
	assert.equal(list.snapshots?.length, 200);
	assert.equal(list.snapshots?.[0]?.id, snapshots.at(-1)?.id, "the newest snapshots are kept");
	assert.deepEqual(list.snapshots?.[0], {
		id: snapshots.at(-1)?.id,
		shortId: snapshots.at(-1)?.id.slice(0, 8),
		time: snapshots.at(-1)?.time,
		hostname: "host [redacted]",
		paths: ["/srv/data", "/srv/9/[redacted]"],
		tags: ["archive", "odd"],
	});
	assert.equal(listed.stdoutChunks.length > 1, true, "the SDK chunks remain fragmented");
	assert.doesNotMatch(JSON.stringify(list.snapshots), /shhh-secret|correct horse/);

	const due = snapshots.slice(0, 200).map((item) => ({ ...item, padding: "é".repeat(1800) }));
	const preview = JSON.stringify([{ keep: snapshots.slice(200), remove: due }]);
	assert.ok(Buffer.byteLength(preview) > 256 * 1024);
	const previewFixture = fakeEnv({ chunks: fragment(preview) });
	assert.deepEqual(
		await pruneResticPreview(previewFixture.env, { ...input, retention }, context),
		due.map(({ id }) => id).sort(),
	);
	assert.equal(previewFixture.stdoutChunks.length > 1, true, "the preview is complete across chunks");
});

function wholeJsonAtBytes(bytes: number, preview: boolean, nonAscii = false): string {
	const prefix = preview ? '[{"remove":null,"padding":"' : '[{"padding":"';
	const suffix = '"}]';
	const remaining = bytes - Buffer.byteLength(prefix + suffix);
	assert.ok(remaining >= 0);
	const fill = nonAscii ? "é" : "x";
	const width = Buffer.byteLength(fill);
	return `${prefix}${fill.repeat(Math.floor(remaining / width))}${"x".repeat(remaining % width)}${suffix}`;
}

it("accepts whole JSON exactly at the byte cap and aborts a valid prefix with excess output", async () => {
	for (const preview of [false, true]) {
		const exact = wholeJsonAtBytes(SNAPSHOT_JSON_CAP, preview, preview);
		assert.equal(Buffer.byteLength(exact), SNAPSHOT_JSON_CAP);
		const atCap = fakeEnv({ chunks: fragment(exact) });
		if (preview) assert.deepEqual(await pruneResticPreview(atCap.env, { ...input, retention }, context), []);
		else assert.deepEqual((await runRestic(atCap.env, "snapshots", input, context)).snapshots, []);
		assert.equal(atCap.calls.at(-1)?.context.abortSignal?.aborted, false);
	}

	const callerAbort = new AbortController();
	const runContext = withAbortSignal(callerAbort.signal, context);
	for (const preview of [false, true]) {
		const prefix = wholeJsonAtBytes(SNAPSHOT_JSON_CAP, preview, preview);
		const stopped = fakeEnv({ chunks: [prefix, " ", "must-not-be-read"] });
		const operation = preview
			? pruneResticPreview(stopped.env, { ...input, retention }, runContext)
			: runRestic(stopped.env, "snapshots", input, runContext);
		await assert.rejects(operation, preview ? /prune preview is too large/ : /snapshot response is too large/);
		assert.deepEqual(stopped.stdoutChunks, [prefix, " "], "the overflow aborts later SDK output");
		assert.equal(callerAbort.signal.aborted, false, "the caller signal is preserved and not aborted by the cap");
		const restic = stopped.calls.find(({ argv }) => argv[0] === "restic");
		assert.equal(restic?.context.abortSignal?.aborted, true, "only the exec context is aborted on overflow");
		assert.deepEqual(stopped.removed, [{ path: temp, recursive: true, aborted: false }]);
	}
});

it("does not publish whole-document JSON after cancellation, nonzero exit or truncation", async () => {
	let abort = new AbortController();
	for (const preview of [false, true]) {
		const cancelled = fakeEnv({ stdout: "[]", abort });
		const cancelledContext = withAbortSignal(abort.signal, context);
		await assert.rejects(
			preview
				? pruneResticPreview(cancelled.env, { ...input, retention }, cancelledContext)
				: runRestic(cancelled.env, "snapshots", input, cancelledContext),
			/could not run/,
		);
		assert.deepEqual(cancelled.removed, [{ path: temp, recursive: true, aborted: false }]);

		const abortWithSuccess = new AbortController();
		const successfulExec = fakeEnv({ stdout: "[]", abortThenSuccess: abortWithSuccess });
		const successfulExecContext = withAbortSignal(abortWithSuccess.signal, context);
		await assert.rejects(
			preview
				? pruneResticPreview(successfulExec.env, { ...input, retention }, successfulExecContext)
				: runRestic(successfulExec.env, "snapshots", input, successfulExecContext),
			(error) => error instanceof DOMException && error.name === "AbortError",
		);
		assert.deepEqual(successfulExec.removed, [{ path: temp, recursive: true, aborted: false }]);

		abort = new AbortController();
		const failed = fakeEnv({ stdout: "[]", exitCode: 12 });
		if (preview) {
			await assert.rejects(
				pruneResticPreview(failed.env, { ...input, retention }, context),
				/could not produce a prune preview/,
			);
			await assert.rejects(
				pruneResticPreview(fakeEnv({ stdout: "[" }).env, { ...input, retention }, context),
				/full prune preview/,
			);
		} else {
			const outcome = await runRestic(failed.env, "snapshots", input, context);
			assert.equal(outcome.ok, false);
			assert.equal(outcome.snapshots, undefined);
			await assert.rejects(
				runRestic(fakeEnv({ stdout: "[" }).env, "snapshots", input, context),
				/could not read the snapshot response/,
			);
		}
	}
});

it("reads large lossless rotation evidence without projecting display rows", async () => {
	const scope = { host: "fixture-host", paths: ["/srv/a"], tags: ["daily"] };
	const rows = Array.from({ length: 2000 }, (_, index) => ({
		id: index.toString(16).padStart(64, "0"),
		hostname: scope.host,
		paths: [...scope.paths],
		tags: [...scope.tags],
		time: new Date(1_700_000_000_000 + index * 1000).toISOString(),
		privateDisplay: "correct horse battery",
	}));
	const freshId = rows.at(-1)!.id;
	const outcome = await runRestic(
		fakeEnv({ chunks: fragment(JSON.stringify(rows)) }).env,
		"snapshots",
		{ ...input, snapshotLimit: 5000, snapshotVerification: { backupId: freshId, scope } },
		context,
	);
	assert.equal(outcome.snapshots, undefined);
	assert.deepEqual(outcome.rotationEvidence, {
		freshId,
		inScopeIds: rows.map(({ id }) => id).sort(),
	});
	assert.doesNotMatch(JSON.stringify(outcome), /correct horse battery/);
	for (const invalidRows of [
		[rows[0], rows[0]],
		rows.map((row, index) => (index === rows.length - 1 ? { ...row, hostname: "other-host" } : row)),
	]) {
		await assert.rejects(
			runRestic(
				fakeEnv({ stdout: JSON.stringify(invalidRows) }).env,
				"snapshots",
				{ ...input, snapshotLimit: 5000, snapshotVerification: { backupId: freshId, scope } },
				context,
			),
			/could not read the snapshot response/,
		);
	}
});

it("rejects incomplete or malformed prune previews and local repository aliases", async () => {
	for (const stdout of [
		'[{"remove":[{"id":"abcdef12"}]}]',
		"[{}]",
		'[{"remove":{}}]',
		"[",
		`[${" ".repeat(SNAPSHOT_JSON_CAP)}]`,
	]) {
		await assert.rejects(
			pruneResticPreview(fakeEnv({ stdout }).env, { ...input, retention }, context),
			/full prune preview|too large/,
		);
	}
	const fixture = fakeEnv({ aliases: { "/srv/repository": "/private/repo" } });
	await assert.rejects(
		pruneResticPreview(fixture.env, { ...input, repository: "/srv/repository", retention }, context),
		/without symlinks or aliases/,
	);
	assert.deepEqual(fixture.calls, []);
});

it("streams only normalised numeric progress and keeps the final summary", async () => {
	const progress: unknown[] = [];
	const { env } = fakeEnv({
		chunks: [
			'{"message_type":"status","percent_',
			'done":0.7,"files_done":7,"total_files":10,"current_files":["private"]}\n',
			'{"message_type":"summary","total_files_processed":10}\n',
		],
	});
	const outcome = await runRestic(
		env,
		"backup",
		{ ...input, paths: ["/srv/projects"], onProgress: (value) => progress.push(value) },
		context,
	);
	assert.deepEqual(progress, [{ percent: 70, filesDone: 7, totalFiles: 10 }]);
	assert.match(outcome.summary, /10 file/);
	assert.equal(parseProgress('{"message_type":"status","percent_done":2,"files_done":-1}')?.filesDone, null);
});

it("bounds snapshot rows and strips short secrets from published metadata", () => {
	const rows = Array.from({ length: 220 }, (_, i) => ({
		id: i.toString(16).padStart(64, "0"),
		time: new Date(1000 + i * 1000).toISOString(),
		hostname: "host xy",
		paths: ["/srv/xy"],
		tags: ["xy"],
	}));
	const result = parseSnapshots(JSON.stringify(rows), ["xy"]);
	assert.equal(result.length, 200);
	assert.equal(result[0]?.id, rows.at(-1)?.id);
	assert.doesNotMatch(JSON.stringify(result), /xy/);

	const duplicateId = "d".repeat(64);
	const duplicate = parseSnapshots(
		JSON.stringify([
			{ id: duplicateId, time: "2026-01-01T00:00:00Z", hostname: "old", paths: ["/old"] },
			{ id: duplicateId, time: "2026-01-02T00:00:00Z", hostname: "new", paths: ["/new"] },
			{ id: fullA, time: "Thu, 01 Jan 1970 00:00:00 UTC", hostname: "dated" },
		]),
		["UTC"],
	);
	assert.equal(duplicate.find(({ id }) => id === duplicateId)?.hostname, "new");
	assert.equal(duplicate.find(({ id }) => id === duplicateId)?.paths[0], "/new");
	assert.equal(duplicate.find(({ id }) => id === fullA)?.time, "", "secret-bearing accepted dates are blank");
	const ranked = parseSnapshots(
		JSON.stringify([
			{ id: fullA, time: "2024-01-01T00:00:00Z", hostname: "older" },
			{ id: fullB, time: "2025-01-01T00:00:00Z", hostname: "newer" },
		]),
		["2025"],
		1,
	);
	assert.deepEqual(
		ranked.map(({ id, time }) => [id, time]),
		[[fullB, ""]],
	);
});

it("verifies complete lossless rotation evidence and rejects ambiguous or incomplete rows", () => {
	const scope = { host: "fixture-host", paths: ["/srv/a", "/srv/b"], tags: ["daily", "offsite"] };
	const row = (id: string, extra: object = {}) => ({
		id,
		hostname: scope.host,
		paths: [...scope.paths],
		tags: [...scope.tags],
		...extra,
	});
	const first = row("1".repeat(64));
	const fresh = row("a".repeat(64));
	const evidence = verifySnapshotEvidence(JSON.stringify([first, fresh]), "a".repeat(16), scope);
	assert.deepEqual(evidence, { freshId: fresh.id, inScopeIds: [first.id, fresh.id] });
	assert.deepEqual(
		verifySnapshotEvidence(JSON.stringify([row(fresh.id, { tags: undefined })]), fresh.id, { ...scope, tags: [] })
			.freshId,
		fresh.id,
	);
	for (const rows of [
		[first, fresh, row("b".repeat(64), { tags: [...scope.tags, "extra"] }), row(first.id)],
		[first, row(fresh.id, { paths: [scope.paths[0]] })],
		[first, row(fresh.id, { tags: "daily" })],
		[first, row(fresh.id, { hostname: "other" })],
		[first, row(fresh.id, { id: fresh.id.slice(1) })],
	])
		assert.throws(() => verifySnapshotEvidence(JSON.stringify(rows), fresh.id, scope), /complete snapshot evidence/);
	assert.throws(
		() => verifySnapshotEvidence(JSON.stringify([first, fresh]), "abc", scope),
		/complete snapshot evidence/,
	);
	assert.throws(
		() => verifySnapshotEvidence(JSON.stringify([row("a".repeat(64)), row(`${"a".repeat(63)}b`)]), "a", scope),
		/complete snapshot evidence/,
	);
	const tooMany = Array.from({ length: 5001 }, (_, index) => row(index.toString(16).padStart(64, "0")));
	assert.throws(() => verifySnapshotEvidence(JSON.stringify(tooMany), first.id, scope), /complete snapshot evidence/);
	const display = parseSnapshots(JSON.stringify([row(fresh.id, { tags: [...scope.tags, "extra"] })]));
	assert.equal(display[0]?.tags.length, 3, "the public display parser remains intentionally bounded and lossy");
});

it("normalizes and deduplicates only effective POSIX backup paths", () => {
	assert.deepEqual(effectiveBackupPaths(["/srv/data/", "/srv//data", "/srv/other"]), ["/srv/data", "/srv/other"]);
	assert.deepEqual(effectiveBackupPaths(["/srv/data", "/srv/data"]), ["/srv/data"]);
	assert.throws(() => effectiveBackupPaths(["C:\\data"]), /POSIX/);
});

it("uses anchored, literal restore includes and passes exclude patterns and tags as values", async () => {
	assert.deepEqual(
		resticArgs("backup", {
			...input,
			paths: ["/fixtures"],
			excludes: ["**/*.skip", "--some flag"],
			tags: ["archive daily", "--tag=example"],
		}),
		[
			"restic",
			"--repo",
			input.repository,
			"--no-cache",
			"backup",
			"--json",
			"--exclude=**/*.skip",
			"--exclude=--some flag",
			"--tag=archive daily",
			"--tag=--tag=example",
			"--",
			"/fixtures",
		],
	);
	assert.deepEqual(resticArgs("browse", { ...input, snapshotId: fullA, directory: "/fixtures/x y" }).slice(4), [
		"ls",
		"--json",
		"--",
		fullA,
		"/fixtures/x y",
	]);
	assert.deepEqual(resticArgs("diff", { ...input, snapshotId: fullA, otherSnapshotId: fullB }).slice(4), [
		"diff",
		"--json",
		"--metadata",
		"--",
		fullA,
		fullB,
	]);
	assert.deepEqual(
		resticArgs("restore", {
			...input,
			target,
			snapshotId: fullA,
			selectionPaths: ["/fixtures/x y", "/other/a"],
		}).slice(4),
		[
			"restore",
			"--json",
			"--target",
			target,
			"--overwrite",
			"never",
			"--include=/fixtures/x y",
			"--include=/other/a",
			"--",
			fullA,
		],
	);
	for (const selectionPaths of [
		[],
		["/"],
		["/fixtures/a", "/fixtures/a/b"],
		["/a*"],
		["/a[0]"],
		["/a?"],
		["/x\\a"],
		["/x\na"],
		["/x/../a"],
		["//x/a"],
		["/x/a "],
		["/x\u202ea"],
		["x/a"],
	]) {
		const fixture = fakeEnv();
		await assert.rejects(
			runRestic(fixture.env, "restore", { ...input, target, snapshotId: fullA, selectionPaths }, context),
			/restic:/,
		);
		assert.deepEqual(fixture.calls, []);
		assert.deepEqual(fixture.writes, []);
		assert.deepEqual(fixture.created, []);
	}
});

const ndjson = (...entries: object[]) => entries.map((item) => `${JSON.stringify(item)}\n`).join("");
const header = { message_type: "snapshot", id: fullA, username: credential.password };
const node = (path: string, type = "file") => ({
	message_type: "node",
	path,
	type,
	size: 12,
	uid: 1000,
	secret: credential.password,
});
const footer = { message_type: "statistics", source_snapshot: fullA, target_snapshot: fullB };
const change = (path: string, modifier = "M") => ({
	message_type: "change",
	path,
	modifier,
	secret: credential.password,
});

it("lists just the requested folder and bounds, projects and redacts rows", async () => {
	const args = { ...input, snapshotId: fullA, directory: "/fixtures" };
	const stdout = ndjson(
		header,
		node("/fixtures", "dir"),
		node("/fixtures/shhh-secret"),
		node("/fixtures/label\nline"),
		node("/fixtures/ordinary.txt"),
		node("/fixtures/file[1].txt"),
	);
	const fixture = fakeEnv({ chunks: [stdout.slice(0, 10), stdout.slice(10)] });
	const { listing } = await runRestic(fixture.env, "browse", args, context);
	assert.deepEqual(listing, {
		partial: true,
		entries: [
			{ path: "/fixtures/ordinary.txt", kind: "file", size: 12 },
			{ path: "/fixtures/file[1].txt", kind: "file", size: 12 },
		],
	});
	assert.equal(fixture.calls.at(-1)?.timeout, 120);
	const rows = Array.from({ length: 205 }, (_, i) => node(`/fixtures/${i}`));
	const wide = await runRestic(
		fakeEnv({ stdout: ndjson(header, node("/fixtures", "dir"), ...rows) }).env,
		"browse",
		args,
		context,
	);
	assert.equal(wide.listing?.entries.length, 200);
	assert.equal(wide.listing?.partial, true);
	for (const refused of [
		ndjson(header),
		ndjson(header, node("/fixtures", "symlink")),
		ndjson(header, node("/fixtures", "dir"), node("/outside")),
		ndjson({ ...header, id: fullB }),
		`${ndjson(header)}not-json`,
	]) {
		await assert.rejects(runRestic(fakeEnv({ stdout: refused }).env, "browse", args, context), {
			message: /could not verify the snapshot output/,
		});
	}
});

it("returns a partial diff at byte and row caps, and refuses broken output or a wrong pair", async () => {
	const args = { ...input, snapshotId: fullA, otherSnapshotId: fullB };
	const stdout = ndjson(
		change("/fixtures/shhh-secret"),
		change("/fixtures/new", "+"),
		change("/fixtures/old", "-"),
		footer,
	);
	assert.deepEqual((await runRestic(fakeEnv({ stdout }).env, "diff", args, context)).diff, {
		partial: true,
		changes: [
			{ path: "/fixtures/new", modifier: "+" },
			{ path: "/fixtures/old", modifier: "-" },
		],
	});
	const rows = Array.from({ length: 203 }, (_, i) => change(`/fixtures/${i}`));
	const rowCap = await runRestic(fakeEnv({ stdout: ndjson(...rows, footer) }).env, "diff", args, context);
	assert.equal(rowCap.diff?.changes.length, 200);
	assert.equal(rowCap.diff?.partial, true);
	const cap = await runRestic(
		fakeEnv({ stdout: ndjson(change("/first"), { ...change("/oversized"), ignored: "x".repeat(300_000) }, footer) })
			.env,
		"diff",
		args,
		context,
	);
	assert.deepEqual(cap.diff, { partial: true, changes: [{ path: "/first", modifier: "M" }] });
	for (const refused of [
		ndjson(change("/no-footer")),
		ndjson({ ...footer, target_snapshot: fullA }),
		ndjson(change("/bad-modifier", "oops"), footer),
	]) {
		await assert.rejects(runRestic(fakeEnv({ stdout: refused }).env, "diff", args, context), {
			message: /could not verify the snapshot output/,
		});
	}
	const cliFailure = await runRestic(fakeEnv({ stdout, exitCode: 12 }).env, "diff", args, context);
	assert.equal(cliFailure.ok, false);
	assert.equal(cliFailure.diff, undefined);
	assert.doesNotMatch(JSON.stringify(cliFailure), /shhh-secret|correct horse|\/fixtures/);
});

it("scopes the rotation dry run and snapshot listing to host, paths and tags", async () => {
	const scope = { host: "build-box", paths: ["/srv/projects", "/srv/docs"], tags: ["daily", "offsite"] };
	assert.deepEqual(resticArgs("forget", { ...input, retention, forgetMode: { kind: "preview", scope } }).slice(4), [
		"forget",
		"--dry-run",
		"--json",
		"--group-by",
		"host,paths,tags",
		"--host=build-box",
		"--path=/srv/projects",
		"--path=/srv/docs",
		"--tag=daily,offsite",
		"--keep-last",
		"1",
	]);
	assert.deepEqual(resticArgs("snapshots", { ...input, snapshotScope: scope }).slice(4), [
		"snapshots",
		"--json",
		"--host=build-box",
		"--path=/srv/projects",
		"--path=/srv/docs",
		"--tag=daily,offsite",
	]);
	const fixture = fakeEnv({ stdout: JSON.stringify([{ remove: [{ id: fullA }] }]) });
	assert.deepEqual(await pruneResticPreview(fixture.env, { ...input, retention, scope }, context), [fullA]);
	assert.ok(fixture.calls.at(-1)?.argv.includes("--host=build-box"));
	// No tags configured: no tag filter, so untagged snapshots of the group still rotate.
	assert.deepEqual(resticArgs("snapshots", { ...input, snapshotScope: { ...scope, tags: [] } }).slice(4), [
		"snapshots",
		"--json",
		"--host=build-box",
		"--path=/srv/projects",
		"--path=/srv/docs",
	]);
	assert.throws(
		() => resticArgs("snapshots", { ...input, snapshotScope: { ...scope, host: "bad\nhost" } }),
		/verify the snapshot host/,
	);
});
