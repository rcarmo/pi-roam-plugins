// Server-side SHA-256 hashing, UTF-8 text validation, and optimistic concurrency checks for `rcarmo.editor`.

import { createHash } from "node:crypto";
import { EDITOR_MAX_BYTES } from "./contract.ts";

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
