import assert from "node:assert/strict";
import { win32 } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { MAX_UPLOAD_BATCH_BYTES, MAX_UPLOAD_FILE_BYTES } from "../limits.ts";
import { readUploadBatch } from "../upload-import.worker.ts";

type Reader = Extract<Awaited<ReturnType<ExecutionEnv["openBinaryReader"]>>, { ok: true }>["value"];
const ok = <T>(value: T) => ({ ok: true as const, value });
const root = "C:\\Fixture\\uploads";
const alias = "C:\\Fixture\\alias";
const files = ["cf911b05-example.eml", "d0ab4ff1-extérieur.eml"];
const base = win32.join(root, "session");
const paths = files.map((name) => win32.join(base, name));
const context = BACKGROUND_CONTEXT;

type File = { size: number; readSize?: number; touch?: boolean; read?: () => void };
function fixture(specs: File[]) {
	const reads: [string, number, number][] = [];
	const closes: string[] = [];
	const opens: string[] = [];
	const links = new Map<string, string>([[alias, root]]);
	const env = new NodeExecutionEnv({ cwd: process.cwd() });
	env.joinPath = async (parts) => ok(win32.join(...parts));
	env.canonicalPath = async (path) => ok(links.get(path) ?? path);
	env.readBinaryFile = async () => assert.fail("never read an unbounded file");
	env.listDir = async () => assert.fail("never enumerate uploads");
	env.openBinaryReader = async (path, options) => {
		assert.deepEqual(options, { noFollow: true });
		opens.push(path);
		const file = specs[paths.indexOf(path)];
		assert.ok(file, "never open a file outside the selection");
		let stats = 0;
		const reader: Reader = {
			async info() {
				stats++;
				return ok({
					name: win32.basename(path),
					path,
					kind: "file",
					size: file.size,
					mtimeMs: file.touch ? stats : 1,
				});
			},
			async read(offset, length) {
				reads.push([path, offset, length]);
				file.read?.();
				return ok(new Uint8Array(file.readSize ?? file.size).fill(42));
			},
			async close(ctx) {
				assert.equal(ctx, BACKGROUND_CONTEXT);
				closes.push(path);
			},
			async scanLines() {
				assert.fail("mail is transferred as bytes");
			},
		};
		return ok(reader);
	};
	return { env, reads, closes, opens, links };
}

it("uses remote path rules and opens only admitted exact children with one sentinel byte per file", async () => {
	const { env, reads, closes, opens } = fixture([{ size: 2 }, { size: 3 }]);
	const batch = await readUploadBatch(env, alias, "session", files, context, async (selection) => {
		assert.deepEqual(selection, paths);
		assert.deepEqual(opens, []);
	});
	assert.deepEqual(reads, [
		[paths[0], 0, 3],
		[paths[1], 0, 4],
	]);
	assert.deepEqual(closes, paths);
	assert.deepEqual(batch, {
		files: [
			{ name: files[0], size: 2 },
			{ name: files[1], size: 3 },
		],
		data: new Uint8Array(5).fill(42),
	});
});

it("never reads a file beyond the per-file or remaining batch budgets", async () => {
	const large = fixture([{ size: MAX_UPLOAD_FILE_BYTES + 1 }]);
	await assert.rejects(
		readUploadBatch(large.env, root, "session", files.slice(0, 1), context, async () => {}),
		/16 MiB/,
	);
	assert.deepEqual(large.reads, []);
	assert.deepEqual(large.closes, paths.slice(0, 1));
	const remaining = fixture([
		{ size: MAX_UPLOAD_FILE_BYTES },
		{ size: MAX_UPLOAD_BATCH_BYTES - MAX_UPLOAD_FILE_BYTES + 1 },
	]);
	await assert.rejects(
		readUploadBatch(remaining.env, root, "session", files, context, async () => {}),
		/24 MiB/,
	);
	assert.deepEqual(remaining.reads, [[paths[0], 0, MAX_UPLOAD_FILE_BYTES + 1]]);
	assert.deepEqual(remaining.closes, paths);
});

it("rejects growth, short reads and changed handle metadata and closes every reader", async () => {
	for (const spec of [
		{ size: 2, readSize: 3 },
		{ size: 2, readSize: 1 },
		{ size: 2, touch: true },
	]) {
		const { env, reads, closes } = fixture([spec]);
		await assert.rejects(
			readUploadBatch(env, root, "session", files.slice(0, 1), context, async () => {}),
			/changed while it was read/,
		);
		assert.deepEqual(reads, [[paths[0], 0, 3]]);
		assert.deepEqual(closes, paths.slice(0, 1));
	}
});

it("rechecks the uploads root, session and file after reading", async () => {
	for (const target of [alias, base, paths[0]!]) {
		const { env, links, closes } = fixture([
			{ size: 2, read: () => links.set(target, win32.join(root, "replaced")) },
		]);
		await assert.rejects(
			readUploadBatch(env, alias, "session", files.slice(0, 1), context, async () => {}),
			/without symbolic links/,
		);
		assert.deepEqual(closes, paths.slice(0, 1));
	}
});

it("honours cancellation and closes an open reader with a background context", async () => {
	const cancel = new AbortController();
	const { env, closes, reads } = fixture([{ size: 2, read: () => cancel.abort() }, { size: 3 }]);
	await assert.rejects(
		readUploadBatch(env, root, "session", files, withAbortSignal(cancel.signal, context), async () => {}),
		{ name: "AbortError" },
	);
	assert.deepEqual(reads, [[paths[0], 0, 3]]);
	assert.deepEqual(closes, paths.slice(0, 1));
});
