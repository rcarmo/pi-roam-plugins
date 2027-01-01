// A webhook's script in the code mode sandbox (worker side): the session's QuickJS sandbox with the request as
// `request` and `crypto.*` helpers, and nothing else (no `tools`, network, files or timers). The script's value decides
// the prompt (`decideScriptValue`).

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { CodemodeSandbox, type CodemodeSandboxBase } from "@earendil-works/pi-roam/v1/worker";
import { WEBHOOK_SCRIPT_HEAP_BYTES, WEBHOOK_SCRIPT_TIMEOUT_MS } from "./contract.ts";
import type { ScriptEvaluation } from "./own.ts";
import { decideScriptValue } from "./policy.ts";

const ALGORITHMS = new Set(["md5", "sha1", "sha256", "sha384", "sha512"]);
const ENCODINGS = new Set(["hex", "base64", "base64url"]);
const OUTPUT_LINES_MAX = 50;
const OUTPUT_LINE_MAX_CHARS = 2_000;

type Encoding = "hex" | "base64" | "base64url";

function record(args: unknown): Record<string, unknown> {
	if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Error("Pass one options object.");
	return args as Record<string, unknown>;
}

function algorithm(value: unknown): string {
	const name = typeof value === "string" ? value.toLowerCase() : "sha256";
	if (!ALGORITHMS.has(name)) throw new Error(`Unsupported algorithm "${String(value)}".`);
	return name;
}

function encoding(value: unknown): Encoding {
	const name = value === undefined ? "hex" : String(value);
	if (!ENCODINGS.has(name)) throw new Error(`Unsupported encoding "${name}".`);
	return name as Encoding;
}

/** Bytes from a string: `utf8` (default), `hex`, `base64` or `base64url`. */
function bytes(value: unknown, from: unknown): Buffer {
	if (typeof value !== "string") throw new Error("Expected a string.");
	const enc = from === undefined ? "utf8" : String(from);
	if (enc !== "utf8" && !ENCODINGS.has(enc)) throw new Error(`Unsupported input encoding "${enc}".`);
	return Buffer.from(value, enc as BufferEncoding);
}

/** The `crypto.*` globals a script may call (each answers a promise). */
export const CRYPTO_GLOBALS = [
	{
		name: "crypto.hash",
		description:
			"Digest of `data`: { data, algorithm?: 'sha256'|'sha1'|'sha384'|'sha512'|'md5', encoding?: 'hex'|'base64'|'base64url', inputEncoding?: 'utf8'|'hex'|'base64'|'base64url' }.",
		execute: (args: unknown) => {
			const a = record(args);
			return createHash(algorithm(a.algorithm)).update(bytes(a.data, a.inputEncoding)).digest(encoding(a.encoding));
		},
	},
	{
		name: "crypto.hmac",
		description:
			"HMAC of `data` with `key`: { key, data, algorithm?, encoding?, keyEncoding?, inputEncoding? } (defaults sha256, hex, utf8).",
		execute: (args: unknown) => {
			const a = record(args);
			return createHmac(algorithm(a.algorithm), bytes(a.key, a.keyEncoding))
				.update(bytes(a.data, a.inputEncoding))
				.digest(encoding(a.encoding));
		},
	},
	{
		name: "crypto.timingSafeEqual",
		description: "Constant-time comparison of two strings: { a, b, encoding?: 'utf8'|'hex'|'base64'|'base64url' }.",
		execute: (args: unknown) => {
			const a = record(args);
			const left = bytes(a.a, a.encoding);
			const right = bytes(a.b, a.encoding);
			return left.byteLength === right.byteLength && timingSafeEqual(left, right);
		},
	},
	{
		name: "crypto.randomUUID",
		description: "A random UUID.",
		execute: () => randomUUID(),
	},
	{
		name: "crypto.randomBytes",
		description: "Random bytes: { size: 1..1024, encoding?: 'hex'|'base64'|'base64url' }.",
		execute: (args: unknown) => {
			const a = record(args ?? {});
			const size = Number(a.size ?? 32);
			if (!Number.isInteger(size) || size < 1 || size > 1024) throw new Error("`size` must be 1 to 1024.");
			return randomBytes(size).toString(encoding(a.encoding));
		},
	},
	{
		name: "crypto.encode",
		description:
			"Re-encodes a string: { data, from?: 'utf8'|'hex'|'base64'|'base64url', to?: 'utf8'|'hex'|'base64'|'base64url' }.",
		execute: (args: unknown) => {
			const a = record(args);
			const to = a.to === undefined ? "utf8" : String(a.to);
			if (to !== "utf8" && !ENCODINGS.has(to)) throw new Error(`Unsupported encoding "${to}".`);
			return bytes(a.data, a.from).toString(to as BufferEncoding);
		},
	},
];

/** Makes the sandbox webhook scripts run in: one VM per script, `worker` the session's code mode worker entry. */
export function webhookSandbox(worker: URL | undefined): CodemodeSandboxBase {
	return new CodemodeSandbox({
		timeoutMs: WEBHOOK_SCRIPT_TIMEOUT_MS,
		memoryLimitBytes: WEBHOOK_SCRIPT_HEAP_BYTES,
		globals: CRYPTO_GLOBALS,
		...(worker === undefined ? {} : { workerUrl: worker }),
	});
}

/** The script's source with `request` bound on its first line (line numbers in errors stay the script's). */
export function boundScript(script: string, request: unknown): string {
	return `const request = Object.freeze(JSON.parse(${JSON.stringify(JSON.stringify(request))})); ${script}`;
}

function textLines(output: readonly { type: string; text?: string }[]): string[] {
	return output
		.flatMap((item) => (item.type === "text" && item.text !== undefined ? [item.text] : []))
		.slice(0, OUTPUT_LINES_MAX)
		.map((line) => (line.length > OUTPUT_LINE_MAX_CHARS ? `${line.slice(0, OUTPUT_LINE_MAX_CHARS - 1)}…` : line));
}

function jsonText(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	try {
		return JSON.stringify(value) ?? null;
	} catch {
		return null;
	}
}

/** Runs `script` on `request`; `fallback` is the prompt when there is no script. */
export async function runWebhookScript(
	sandbox: () => CodemodeSandboxBase,
	script: string,
	request: unknown,
	fallback: string,
	signal: AbortSignal | undefined,
): Promise<ScriptEvaluation> {
	if (script.trim() === "") return { ok: true, prompt: fallback, value: null, output: [], error: null };
	const result = await sandbox().execute(boundScript(script, request), signal === undefined ? {} : { signal });
	const output = textLines(result.output);
	if (!result.ok) {
		const error = `${result.error.kind === "script" ? (result.error.name ?? "Error") : result.error.kind}: ${result.error.message}`;
		return { ok: false, prompt: null, value: null, output, error };
	}
	const decision = decideScriptValue(result.value);
	const value = jsonText(result.value);
	switch (decision.kind) {
		case "prompt":
			return {
				ok: true,
				prompt: decision.prompt,
				value,
				output,
				error: null,
				...(decision.redirectTo === undefined ? {} : { redirectTo: decision.redirectTo }),
			};
		case "redirect":
			return { ok: true, prompt: null, value, output, error: null, redirectTo: decision.to };
		case "ignore":
			return { ok: true, prompt: null, value, output, error: null };
		case "invalid":
			return { ok: false, prompt: null, value, output, error: decision.error };
	}
}
