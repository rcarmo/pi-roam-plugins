// Destination policy shared by configuration, live delivery, replay and Test.
import { createHash } from "node:crypto";
import {
	REDIRECT_NAME_MAX,
	REDIRECT_NAMED_MAX,
	REDIRECT_URL_MAX,
	type WebhookRedirects,
	webhookPath,
} from "./contract.ts";

export const DEFAULT_REDIRECT = "default";
const WEBHOOK_PATH = webhookPath("").replace(/\/$/, "").toLowerCase();
const NAME_START = /^[a-z]/;
const INVALID_NAME_CHAR = /[^a-z0-9-]/;
const CONTROL = /[\p{Cc}\p{Cf}]/u;

export function isRedirectName(name: unknown): name is string {
	return (
		typeof name === "string" &&
		name.length <= REDIRECT_NAME_MAX &&
		NAME_START.test(name) &&
		!INVALID_NAME_CHAR.test(name)
	);
}

/** Exact HTTPS URL, without credentials, query, fragment or an ambiguous/looping path. */
export function canonicalRedirectUrl(text: string): string {
	const unsafe = () =>
		new Error("Use an absolute HTTPS destination without credentials, query, fragment or a webhook path.");
	// The URL parser otherwise strips whitespace and accepts shorthand/backslashes in special URLs.
	if (text.length > REDIRECT_URL_MAX || /[\s\\?#]/u.test(text) || CONTROL.test(text)) throw unsafe();
	const authority = /^https:\/\/([^/]+)/i.exec(text)?.[1];
	if (!authority || /[@%]/.test(authority)) throw unsafe();
	try {
		const url = new URL(text);
		const path = decodeURIComponent(url.pathname);
		const folded = path.toLowerCase();
		// No double encoding, encoded path separators, nested URLs, or alternate webhook-route spellings.
		if (
			url.protocol !== "https:" ||
			!url.hostname ||
			url.username ||
			url.password ||
			url.search ||
			url.hash ||
			url.href.length > REDIRECT_URL_MAX ||
			/[%\\?#;]/.test(path) ||
			CONTROL.test(path) ||
			/%2f/i.test(url.pathname) ||
			path.includes("//") ||
			folded === WEBHOOK_PATH ||
			folded.startsWith(`${WEBHOOK_PATH}/`)
		)
			throw unsafe();
		return url.href;
	} catch {
		throw unsafe();
	}
}

export function normalizeRedirects(input: WebhookRedirects): WebhookRedirects {
	if (input.named.length > REDIRECT_NAMED_MAX) throw new Error("Too many named redirects.");
	const used = new Set([DEFAULT_REDIRECT]);
	return {
		defaultUrl: input.defaultUrl === null ? null : canonicalRedirectUrl(input.defaultUrl),
		named: input.named.map(({ name, url }) => {
			if (!isRedirectName(name) || used.has(name))
				throw new Error(
					"Use unique lowercase redirect names starting with a letter. The name ‘default’ is reserved.",
				);
			used.add(name);
			return { name, url: canonicalRedirectUrl(url) };
		}),
	};
}

/** A script can only select a name. Never use a request field as the URL, even as a fallback. */
export function redirectUrl(redirects: WebhookRedirects, to: string, token?: string): string | null {
	const raw = to === DEFAULT_REDIRECT ? redirects.defaultUrl : redirects.named.find((entry) => entry.name === to)?.url;
	if (!raw) return null;
	try {
		const url = canonicalRedirectUrl(raw);
		return token && decodeURIComponent(url).includes(token) ? null : url;
	} catch {
		return null;
	}
}

/** Store an exact destination identity for replay, without adding the URL to the history database. */
export function redirectFingerprint(to: string, url: string): string {
	return createHash("sha256")
		.update(JSON.stringify([to, url]))
		.digest("hex");
}

export function replayRedirect(redirects: WebhookRedirects, fingerprint: string, token: string): string | null {
	for (const to of [DEFAULT_REDIRECT, ...redirects.named.map(({ name }) => name)]) {
		const url = redirectUrl(redirects, to, token);
		if (url !== null && redirectFingerprint(to, url) === fingerprint) return url;
	}
	return null;
}
