// Server-side SHA-256 hashing, UTF-8 text validation, and optimistic concurrency checks for `rcarmo.editor`.

import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context, invalid } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { EDITOR_MAX_BYTES } from "./contract.ts";

/** Bound reads on the opened file, including the conflict check before a save. */
export async function readEditorSnapshot(
	env: Pick<MachineHost["env"], "openBinaryReader">,
	path: string,
	ctx: Context,
) {
	const opened = await env.openBinaryReader(path, { noFollow: true }, ctx);
	if (!opened.ok) {
		if (opened.error.code === "not_found") return undefined;
		throw invalid("args", `Cannot open "${path}": ${opened.error.message}`);
	}
	const reader = opened.value;
	try {
		const info = await reader.info(ctx);
		if (!info.ok) throw invalid("args", `Cannot stat "${path}": ${info.error.message}`);
		if (info.value.size > EDITOR_MAX_BYTES) throw invalid("args", "File exceeds the 2 MiB editor size limit.");
		const result = await reader.read(0, info.value.size + 1, ctx);
		if (!result.ok) throw invalid("args", `Cannot read "${path}": ${result.error.message}`);
		if (result.value.byteLength !== info.value.size)
			throw invalid("args", "File size changed during the read. Try again.");
		return { bytes: result.value, mtimeMs: info.value.mtimeMs };
	} finally {
		await reader.close(BACKGROUND_CONTEXT);
	}
}

export function computeContentSha256(bytes: Uint8Array | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** Decodes UTF-8 strictly (`fatal: true`), rejecting binary buffers or files above `EDITOR_MAX_BYTES`. */
export function decodeEditableUtf8(bytes: Uint8Array): string {
	if (bytes.byteLength > EDITOR_MAX_BYTES) {
		throw new Error(`File exceeds the 2 MiB editor size limit (${bytes.byteLength} bytes).`);
	}
	// Reject NUL bytes early (binary files).
	for (let i = 0; i < Math.min(bytes.length, 8192); i += 1) {
		if (bytes[i] === 0) {
			throw new Error("Binary file cannot be opened as UTF-8 text.");
		}
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new Error("File is not valid UTF-8 text.");
	}
}

export interface DiskFileObservation {
	readonly exists: boolean;
	readonly content: string;
	readonly sha256: string;
	readonly mtimeMs: number;
	readonly size: number;
}

export function hasOptimisticConflict(disk: DiskFileObservation, expectedSha256: string, force = false): boolean {
	if (force) return false;
	if (!disk.exists) {
		return expectedSha256 !== "";
	}
	return disk.sha256 !== expectedSha256;
}
