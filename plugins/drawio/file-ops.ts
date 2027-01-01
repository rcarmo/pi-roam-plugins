import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context, invalid, isFullPath, resolvedPath } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { diagramKind, MAX_DIAGRAM_BYTES } from "./contract.ts";
import { decodeBytes, parseDiagram } from "./mxgraph-xml.ts";

export function reason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function diagramFilePath(path: string, home: string): string {
	const resolved = path.startsWith("~/") ? resolvedPath(home, path.slice(2)) : resolvedPath(path, "");
	if (!resolved || !isFullPath(resolved))
		throw invalid("args", "Draw.io needs a full file path or ~/path on the target machine.");
	requireDiagramPath(resolved);
	return resolved;
}

export function requireDiagramPath(path: string) {
	const kind = diagramKind(path);
	if (!kind) throw invalid("args", "Expected a .drawio, .dio, .drawio.svg or .dio.svg file.");
	return kind;
}

export function parseForPath(path: string, text: string) {
	const kind = requireDiagramPath(path);
	try {
		const parsed = parseDiagram(text);
		if ((parsed.inspection.format === "svg") !== (kind === "svg")) {
			throw new Error(
				kind === "svg" ? "Expected an SVG with diagram content." : "Expected Draw.io XML, not an SVG wrapper.",
			);
		}
		return parsed;
	} catch (error) {
		// XML errors may include document text. Bound the text that reaches the caller.
		throw invalid("args", reason(error).slice(0, 512));
	}
}

/** A bounded read of an opened regular file, using the same pi-env API on local and SSH machines. */
export async function readBytes(env: ExecutionEnv, path: string, ctx: Context): Promise<Uint8Array | undefined> {
	const opened = await env.openBinaryReader(path, { noFollow: true }, ctx);
	if (!opened.ok) {
		if (opened.error.code === "not_found") return undefined;
		throw invalid("args", `Cannot open diagram: ${opened.error.message}`);
	}
	const reader = opened.value;
	try {
		const read = await reader.read(0, MAX_DIAGRAM_BYTES + 1, ctx);
		if (!read.ok) throw invalid("args", `Cannot read diagram: ${read.error.message}`);
		if (read.value.length > MAX_DIAGRAM_BYTES) throw invalid("args", "Diagram exceeds the 2 MiB file limit.");
		return read.value;
	} finally {
		await reader.close(BACKGROUND_CONTEXT);
	}
}

export function fileText(bytes: Uint8Array): string {
	try {
		return decodeBytes(bytes);
	} catch {
		throw invalid("args", "Diagram is not valid UTF-8.");
	}
}

/** Tie the revision to both the bytes and their resolved target. */
export function fileRevision(path: string, data: Uint8Array): string {
	return createHash("sha256").update(path).update("\0").update(data).digest("hex");
}
