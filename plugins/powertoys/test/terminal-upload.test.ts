import assert from "node:assert/strict";
import { posix, win32 } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { FileError } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { saveTerminalUploads } from "../terminal-upload.server.ts";
import {
	MAX_TERMINAL_UPLOAD_BASE64_LENGTH,
	quoteShellPath,
	sanitizeUploadFilename,
	soleTerminalUploadMachine,
	uploadExtensionForMime,
} from "../terminal-upload.ts";

const session = "fixture-session";
const file = { name: "review notes.txt", mime: "text/plain", base64: "bm90ZXM=" };

function machineFixture(platform: "windows" | "posix", uploads: string, sessionAlias?: string, refuseSecond = false) {
	const path = platform === "windows" ? win32 : posix;
	const dir = path.join(uploads, session);
	const calls: string[] = [];
	const writes: { path: string; text: string }[] = [];
	let candidates = 0;
	return {
		calls,
		writes,
		machine: {
			platform,
			uploads,
			env: {
				createDir: async (folder: string) => {
					calls.push(`mkdir ${folder}`);
					return { ok: true as const, value: undefined };
				},
				canonicalPath: async (entry: string) => {
					calls.push(`canonical ${entry}`);
					return { ok: true as const, value: entry === dir ? (sessionAlias ?? entry) : entry };
				},
				fileInfo: async (entry: string) => {
					calls.push(`info ${entry}`);
					if (entry === dir) {
						return {
							ok: true as const,
							value: { kind: "directory" as const, name: session, path: dir, size: 0, mtimeMs: 0 },
						};
					}
					const code = ++candidates === 2 && refuseSecond ? "permission_denied" : "not_found";
					return { ok: false as const, error: new FileError(code, "fixture status") };
				},
				writeFile: async (entry: string, contents: string | Uint8Array) => {
					calls.push(`write ${entry}`);
					writes.push({
						path: entry,
						text: typeof contents === "string" ? contents : new TextDecoder().decode(contents),
					});
					return { ok: true as const, value: undefined };
				},
			},
		},
	};
}

it("accepts only a single usable row from the terminal session's whole Machines projection", () => {
	const use = { machine: ids.thing("first", Machine), access: "use" } as const;
	const watching = { machine: ids.thing("second", Machine), access: "read" } as const;
	assert.equal(soleTerminalUploadMachine([use]), use.machine);
	assert.equal(soleTerminalUploadMachine([]), undefined);
	assert.equal(soleTerminalUploadMachine([watching]), undefined);
	assert.equal(soleTerminalUploadMachine([use, watching]), undefined);
	assert.equal(soleTerminalUploadMachine([{ ...watching, access: "use" }, use]), undefined);
});

it("uses literal PowerShell arguments for ordinary dollars, spaces, and straight and typographic apostrophes", () => {
	assert.equal(
		quoteShellPath("C:\\Review notes\\Pat's $budget.txt", "windows"),
		"'C:\\Review notes\\Pat''s $budget.txt'",
	);
	assert.equal(quoteShellPath("C:\\Review notes\\Pat’s notes.txt", "windows"), "'C:\\Review notes\\Pat’’s notes.txt'");
	assert.equal(quoteShellPath("/tmp/Pat's notes.txt", "posix"), "'/tmp/Pat'\\''s notes.txt'");
});

it("uses a bounded extension for nameless uploads and removes Windows-only filename punctuation", () => {
	assert.equal(uploadExtensionForMime("image/svg+xml"), "svg");
	assert.equal(uploadExtensionForMime("text/plain; charset=utf-8"), "bin");
	assert.equal(sanitizeUploadFilename("", "notes draft", "windows"), "clipboard.bin");
	assert.equal(sanitizeUploadFilename('review: notes "draft".txt. ', "txt", "windows"), "review_ notes _draft_.txt");
	assert.equal(sanitizeUploadFilename('review "draft".txt', "txt", "posix"), 'review "draft".txt');
});

it("saves Windows and POSIX batches as direct children and returns the actual written paths", async () => {
	for (const [platform, path, root] of [
		["windows", win32, "C:\\Review notes\\Uploads"],
		["posix", posix, "/tmp/Review notes/Uploads"],
	] as const) {
		const f = machineFixture(platform, root);
		const paths = await saveTerminalUploads(
			f.machine,
			session,
			[file, { ...file, name: " ", mime: "image/svg+xml", base64: "" }],
			context,
		);
		assert.deepEqual(
			paths,
			f.writes.map((w) => w.path),
		);
		assert.deepEqual(
			f.writes.map((w) => w.text),
			["notes", ""],
		);
		assert.ok(paths.every((p) => path.dirname(p) === path.join(root, session)));
		assert.match(path.basename(paths[0]!), /^[a-f0-9]+-review notes\.txt$/);
		assert.match(path.basename(paths[1]!), /^[a-f0-9]+-clipboard\.svg$/);
	}
});

it("refuses a session directory resolving elsewhere, and checks every destination before writing", async () => {
	const linked = machineFixture("windows", "C:\\Uploads", "C:\\Other fixtures\\fixture-session");
	await assert.rejects(saveTerminalUploads(linked.machine, session, [file], context), /outside its expected location/);
	assert.deepEqual(linked.writes, []);

	const refused = machineFixture("posix", "/tmp/fixture-uploads", undefined, true);
	await assert.rejects(
		saveTerminalUploads(refused.machine, session, [file, file], context),
		/Could not check upload path/,
	);
	assert.deepEqual(refused.writes, []);
});

it("rejects malformed, oversized and over-count batches without touching the filesystem", async () => {
	const f = machineFixture("windows", "C:\\Uploads");
	const atLimit = `${"A".repeat(MAX_TERMINAL_UPLOAD_BASE64_LENGTH - 2)}==`;
	const overLimit = `${"A".repeat(MAX_TERMINAL_UPLOAD_BASE64_LENGTH - 1)}=`;
	const fullFile = { ...file, base64: atLimit };
	await assert.rejects(
		saveTerminalUploads(f.machine, session, [file, { ...file, base64: "not base64" }], context),
		/Invalid base64/,
	);
	await assert.rejects(
		saveTerminalUploads(f.machine, session, [file, { ...file, base64: overLimit }], context),
		/16 MiB per file/,
	);
	await assert.rejects(
		saveTerminalUploads(f.machine, session, [fullFile, fullFile, file], context),
		/32 MiB per batch/,
	);
	await assert.rejects(saveTerminalUploads(f.machine, session, Array(9).fill(file), context), /between 1 and 8/);
	await assert.rejects(saveTerminalUploads(f.machine, "review notes", [file], context), /Invalid session/);
	assert.deepEqual(f.calls, []);
});
