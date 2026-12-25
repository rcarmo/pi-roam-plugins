import { randomBytes } from "node:crypto";
import { posix, win32 } from "node:path";
import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import type { MachineHost, MachinePlatform } from "@earendil-works/pi-roam/v1/server/environments";
import {
	MAX_TERMINAL_UPLOAD_BASE64_LENGTH,
	MAX_TERMINAL_UPLOAD_BATCH_BYTES,
	MAX_TERMINAL_UPLOAD_BYTES,
	MAX_TERMINAL_UPLOAD_FILES,
	sanitizeUploadFilename,
	type TerminalUploadPayloadFile,
	uploadExtensionForMime,
} from "./terminal-upload.ts";

// The host's SessionId schema is a branded string, not a path component check.
export function checkUploadSession(session: string): void {
	if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(session) || session.endsWith(".")) {
		throw invalid("args", "Invalid session for terminal upload.");
	}
}

function checkUploadBatch(files: readonly TerminalUploadPayloadFile[]): void {
	if (files.length === 0 || files.length > MAX_TERMINAL_UPLOAD_FILES) {
		throw invalid("args", `Upload between 1 and ${MAX_TERMINAL_UPLOAD_FILES} files at once.`);
	}
	let total = 0;
	for (const { base64 } of files) {
		if (base64.length > MAX_TERMINAL_UPLOAD_BASE64_LENGTH) {
			throw invalid("args", "Terminal uploads are limited to 16 MiB per file.");
		}
		if (base64.length % 4 !== 0 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(base64)) {
			throw invalid("args", "Invalid base64 in terminal upload.");
		}
		const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
		const bytes = (base64.length / 4) * 3 - padding;
		if (bytes > MAX_TERMINAL_UPLOAD_BYTES) {
			throw invalid("args", "Terminal uploads are limited to 16 MiB per file.");
		}
		total += bytes;
		if (total > MAX_TERMINAL_UPLOAD_BATCH_BYTES) {
			throw invalid("args", "Terminal uploads are limited to 32 MiB per batch.");
		}
	}
}

function checkUploadRoot(path: string, platform: MachinePlatform): void {
	const absolute =
		platform === "windows"
			? win32.isAbsolute(path) && win32.parse(path).root.length > 1 && !/^[/\\]{2}\.[/\\]/.test(path)
			: posix.isAbsolute(path);
	if (
		!absolute ||
		[...path].some((ch) => {
			const code = ch.charCodeAt(0);
			return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
		})
	) {
		throw invalid("args", "Invalid machine uploads folder.");
	}
}

type UploadMachine = Pick<MachineHost, "platform" | "uploads"> & {
	readonly env: Pick<MachineHost["env"], "createDir" | "canonicalPath" | "fileInfo" | "writeFile">;
};

// Called only after checking machine access. Validate the entire batch before touching the filesystem.
export async function saveTerminalUploads(
	machine: UploadMachine,
	session: string,
	files: readonly TerminalUploadPayloadFile[],
	ctx: Context,
): Promise<string[]> {
	checkUploadSession(session);
	checkUploadBatch(files);
	const { env, platform, uploads } = machine;
	const path = platform === "windows" ? win32 : posix;
	if (platform === "windows" && /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(session)) {
		throw invalid("args", "Invalid session for terminal upload.");
	}
	checkUploadRoot(uploads, platform);
	const rootMade = await env.createDir(uploads, { recursive: true }, ctx);
	if (!rootMade.ok) throw invalid("args", `Failed creating uploads directory: ${rootMade.error.message}`);
	const root = await env.canonicalPath(uploads, ctx);
	if (!root.ok) throw invalid("args", `Failed resolving uploads directory: ${root.error.message}`);
	checkUploadRoot(root.value, platform);

	const sessionDir = path.join(root.value, session);
	const made = await env.createDir(sessionDir, { recursive: true }, ctx);
	if (!made.ok) throw invalid("args", `Failed creating session uploads directory: ${made.error.message}`);
	const info = await env.fileInfo(sessionDir, ctx);
	if (!info.ok || info.value.kind !== "directory") throw invalid("args", "Not a session uploads directory.");
	const resolved = await env.canonicalPath(sessionDir, ctx);
	if (!resolved.ok) throw invalid("args", `Failed resolving session uploads directory: ${resolved.error.message}`);
	checkUploadRoot(resolved.value, platform);
	if (path.relative(sessionDir, resolved.value) !== "") {
		throw invalid("args", "Session uploads directory is outside its expected location.");
	}

	// Check every destination before the first write. The machine API does not reserve names.
	const paths = new Set<string>();
	for (const { name, mime } of files) {
		const safeBase = sanitizeUploadFilename(name, uploadExtensionForMime(mime), platform);
		let target: string | undefined;
		for (let attempt = 0; attempt < 16; attempt += 1) {
			const basename = `${randomBytes(16).toString("hex")}-${safeBase}`;
			const candidate = path.join(sessionDir, basename);
			if (path.basename(candidate) !== basename || path.relative(sessionDir, path.dirname(candidate)) !== "") {
				throw invalid("args", "Invalid terminal upload filename.");
			}
			if (paths.has(candidate)) continue;
			const existing = await env.fileInfo(candidate, ctx);
			if (!existing.ok) {
				if (existing.error.code !== "not_found") {
					throw invalid("args", `Could not check upload path: ${existing.error.message}`);
				}
				target = candidate;
				break;
			}
		}
		if (!target) throw invalid("args", "Could not allocate a unique upload path.");
		paths.add(target);
	}

	const destinations = [...paths];
	for (const [i, file] of files.entries()) {
		ctx.abortSignal?.throwIfAborted();
		const target = destinations[i]!;
		const saved = await env.writeFile(target, Buffer.from(file.base64, "base64"), ctx);
		if (!saved.ok) throw invalid("args", `Failed saving terminal upload: ${saved.error.message}`);
	}
	return destinations;
}
