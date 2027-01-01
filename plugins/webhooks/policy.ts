// Pure helpers for `rcarmo.webhooks`: tokens, the request a script sees, prompts, previews and rate limits.

import { randomBytes, timingSafeEqual } from "node:crypto";
import {
	TOKEN_QUERY,
	WEBHOOK_PAYLOAD_PROMPT_MAX_CHARS,
	WEBHOOK_PREVIEW_MAX_CHARS,
	WEBHOOK_PROMPT_MAX_CHARS,
	type WebhookMethod,
} from "./contract.ts";
import { isRedirectName } from "./redirect.ts";

/** A fresh webhook token: 32 random bytes, base64url. */
export function createWebhookToken(): string {
	return randomBytes(32).toString("base64url");
}

/** Constant-time token comparison (unequal lengths fail without comparing). */
export function tokensMatch(expected: Uint8Array, provided: string): boolean {
	const given = Buffer.from(provided, "utf8");
	if (expected.byteLength === 0 || given.byteLength !== expected.byteLength) return false;
	return timingSafeEqual(Buffer.from(expected), given);
}

/**
 * The token a request carries: `Authorization: Bearer <token>`, else the `token` query parameter (a bookmarklet's
 * form). `undefined` when it carries none.
 */
export function requestToken(headers: Headers, query: URLSearchParams): string | undefined {
	const bearer = /^Bearer\s+(.+)$/i.exec(headers.get("authorization")?.trim() ?? "")?.[1]?.trim();
	if (bearer) return bearer;
	const fromQuery = query.get(TOKEN_QUERY)?.trim();
	return fromQuery ? fromQuery : undefined;
}

/** The request as a script sees it: the token and credentials left out. */
export type ScriptRequest = {
	readonly method: WebhookMethod;
	readonly path: string;
	readonly query: Record<string, string>;
	readonly headers: Record<string, string>;
	readonly body: string;
	readonly json: unknown;
	/** True only when the body is unchanged UTF-8 (suitable for signing as UTF-8). */
	readonly bodyIsUtf8: boolean;
	readonly form: Record<string, string> | null;
	readonly webhook: { readonly id: string; readonly name: string };
	readonly receivedAt: string;
};

/** Headers a script never sees: they carry credentials. */
const HIDDEN_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

/** Bounded, strict decoding. Duplicate fields or a malformed escape leave no parsed form. */
export function parseForm(body: string): Record<string, string> | null {
	if (body.length > 8_192) return null;
	const pairs = body === "" ? [] : body.split("&");
	if (pairs.length > 32) return null;
	const result: Record<string, string> = Object.create(null);
	const decode = (part: string) => decodeURIComponent(part.replaceAll("+", " "));
	try {
		for (const pair of pairs) {
			const eq = pair.indexOf("=");
			const name = decode(eq < 0 ? pair : pair.slice(0, eq));
			const value = eq < 0 ? "" : decode(pair.slice(eq + 1));
			if (!name || name.length > 64 || value.length > 2_048 || Object.hasOwn(result, name)) return null;
			result[name] = value;
		}
		return result;
	} catch {
		return null;
	}
}

/** Builds what a script sees of a request. */
export function scriptRequest(input: {
	readonly method: WebhookMethod;
	readonly path: string;
	readonly query: URLSearchParams;
	readonly headers: Iterable<readonly [string, string]>;
	readonly body: string;
	readonly webhook: { readonly id: string; readonly name: string };
	readonly receivedAtMs: number;
	readonly bodyIsUtf8?: boolean;
	readonly token?: string;
}): ScriptRequest {
	const clean = (text: string) => (input.token ? text.replaceAll(input.token, "[redacted]") : text);
	const query: Record<string, string> = Object.create(null);
	for (const [name, value] of input.query) {
		if (name.toLowerCase() !== TOKEN_QUERY && !Object.hasOwn(query, clean(name))) query[clean(name)] = clean(value);
	}
	const headers: Record<string, string> = Object.create(null);
	for (const [name, value] of input.headers) {
		const key = name.toLowerCase();
		if (!HIDDEN_HEADERS.has(key) && !(input.token && name.includes(input.token))) headers[key] = clean(value);
	}
	const body = clean(input.body);
	const bodyIsUtf8 = input.bodyIsUtf8 !== false && body === input.body;
	let json: unknown = null;
	if (body.trim() !== "") {
		try {
			json = JSON.parse(body);
		} catch {
			json = null;
		}
	}
	return {
		method: input.method,
		path: input.path,
		query,
		headers,
		body,
		json,
		bodyIsUtf8,
		form:
			input.method === "POST" &&
			bodyIsUtf8 &&
			headers["content-type"]?.split(";")[0]?.trim().toLowerCase() === "application/x-www-form-urlencoded"
				? parseForm(body)
				: null,
		webhook: { id: input.webhook.id, name: clean(input.webhook.name) },
		receivedAt: new Date(input.receivedAtMs).toISOString(),
	};
}

function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	return max <= 1 ? "" : `${text.slice(0, max - 1)}…`;
}

/** The prompt of a webhook without a script: what arrived, framed. */
export function defaultPrompt(request: ScriptRequest): string {
	const lines = [`Webhook "${request.webhook.name}" received a ${request.method} request.`];
	const query = Object.entries(request.query);
	if (query.length > 0) lines.push("", "Query parameters:", ...query.map(([name, value]) => `- ${name}: ${value}`));
	const body = request.body.trim();
	if (body !== "") lines.push("", "Payload:", truncate(body, WEBHOOK_PAYLOAD_PROMPT_MAX_CHARS));
	return truncate(lines.join("\n"), WEBHOOK_PROMPT_MAX_CHARS);
}

/** What a script's value means: a prompt to send, nothing to send, or a mistake. */
export type ScriptDecision =
	| { readonly kind: "prompt"; readonly prompt: string; readonly redirectTo?: string }
	| { readonly kind: "redirect"; readonly to: string }
	| { readonly kind: "ignore" }
	| { readonly kind: "invalid"; readonly error: string };

/** Reads the outcome once. A redirect is a configured destination name, never a URL. */
export function decideScriptValue(value: unknown): ScriptDecision {
	if (value === null || value === undefined) return { kind: "ignore" };
	if (typeof value !== "object" || Array.isArray(value))
		return {
			kind: "invalid",
			error: "The script must return an object with a `prompt` string, a `redirect`, or null.",
		};
	const { prompt, redirect, ...rest } = value as Record<string, unknown>;
	let redirectTo: string | undefined;
	if (redirect !== undefined && redirect !== null) {
		if (
			typeof redirect !== "object" ||
			Array.isArray(redirect) ||
			Object.keys(redirect).length !== 1 ||
			!Object.hasOwn(redirect, "to") ||
			!isRedirectName((redirect as { to?: unknown }).to)
		) {
			return {
				kind: "invalid",
				error: "Use `redirect: { to: 'default' }` or a configured destination name, not a URL.",
			};
		}
		redirectTo = (redirect as { to: string }).to;
	}
	if (prompt === undefined || prompt === null || prompt === "")
		return redirectTo === undefined ? { kind: "ignore" } : { kind: "redirect", to: redirectTo };
	if (typeof prompt !== "string") return { kind: "invalid", error: "The script's `prompt` must be a string." };
	const data = Object.keys(rest).length === 0 ? "" : JSON.stringify(rest, null, 2);
	const whole = data === "" ? prompt : `${prompt}\n\nWebhook data:\n\`\`\`json\n${data}\n\`\`\``;
	// Never cut JSON short: a prompt with its data past the limit is refused whole.
	if (whole.length > WEBHOOK_PROMPT_MAX_CHARS) {
		return {
			kind: "invalid",
			error: `The script's prompt and data are ${whole.length} characters; at most ${WEBHOOK_PROMPT_MAX_CHARS}.`,
		};
	}
	return { kind: "prompt", prompt: whole, ...(redirectTo !== undefined ? { redirectTo } : {}) };
}

/** A single-line preview of a request for the history. */
export function payloadPreview(
	method: WebhookMethod,
	body: string,
	query: Record<string, string>,
	clean = (text: string) => text,
): string {
	const collapsed = clean(body).replace(/\s+/g, " ").trim();
	if (collapsed !== "") return truncate(collapsed, WEBHOOK_PREVIEW_MAX_CHARS);
	if (method === "GET") {
		const search = new URLSearchParams(query).toString();
		return truncate(clean(search), WEBHOOK_PREVIEW_MAX_CHARS);
	}
	return "";
}

/** A delivery's idempotency key from its headers, trimmed and bounded. Never reuse the credential as its ID. */
export function deliveryId(headers: Headers, token: string): string | undefined {
	const value = (headers.get("x-pi-delivery-id") ?? headers.get("idempotency-key"))?.trim();
	return value && !value.includes(token) ? value.slice(0, 200) : undefined;
}

/** A sliding one-minute window per key: `take` answers whether one more request fits under `perMinute`. */
export class MinuteWindow {
	readonly #hits = new Map<string, number[]>();
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	take(key: string, perMinute: number): boolean {
		if (perMinute <= 0) return true;
		if (this.full(key, perMinute)) return false;
		this.note(key);
		return true;
	}

	/** Whether `key` already used `perMinute` requests in the last minute (nothing is taken). */
	full(key: string, perMinute: number): boolean {
		const now = this.#now();
		return (this.#hits.get(key) ?? []).filter((at) => now - at < 60_000).length >= perMinute;
	}

	/** Seconds until `key` is under `perMinute` again (at least 1): a 429's `Retry-After`. */
	retryAfter(key: string, perMinute: number): number {
		const now = this.#now();
		const kept = (this.#hits.get(key) ?? []).filter((at) => now - at < 60_000);
		const freeing = kept[Math.max(0, kept.length - Math.max(1, perMinute))];
		return freeing === undefined ? 1 : Math.max(1, Math.ceil((freeing + 60_000 - now) / 1_000));
	}

	/** Counts one request for `key`, unconditionally. */
	note(key: string): void {
		const now = this.#now();
		const kept = (this.#hits.get(key) ?? []).filter((at) => now - at < 60_000);
		kept.push(now);
		this.#hits.delete(key);
		this.#hits.set(key, kept);
		this.#sweep();
	}

	forget(key: string): void {
		this.#hits.delete(key);
	}

	/** Evict the oldest buckets when the number of clients exceeds the in-memory budget. */
	#sweep(): void {
		while (this.#hits.size > MAX_KEYS) {
			const oldest = this.#hits.keys().next();
			if (oldest.done) break;
			this.#hits.delete(oldest.value);
		}
	}
}

const MAX_KEYS = 10_000;

/** Runs work one at a time per key, in arrival order; a failure doesn't stop the next. */
export class KeyedQueue {
	readonly #tails = new Map<string, Promise<void>>();

	run<T>(key: string, work: () => Promise<T>): Promise<T> {
		const before = this.#tails.get(key) ?? Promise.resolve();
		const result = before.then(work);
		const tail = result.then(
			() => undefined,
			() => undefined,
		);
		this.#tails.set(key, tail);
		void tail.then(() => {
			if (this.#tails.get(key) === tail) this.#tails.delete(key);
		});
		return result;
	}

	/** How many keys have work queued or running. */
	get size(): number {
		return this.#tails.size;
	}
}
