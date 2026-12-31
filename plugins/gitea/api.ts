// SPDX-License-Identifier: MIT
// The origin and transport safeguards and Gitea API conventions adapt
// kit/network.ts and providers/gitea.ts from oddship/pi-roam-plugins
// (Copyright (c) 2026 pi-roam-plugins contributors, MIT).
import { X509Certificate } from "node:crypto";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { checkServerIdentity, connect as tlsConnect } from "node:tls";
import { COMMENT_LIMIT, type CommentInput, type CommentOutcome, literalCommentText } from "./comments-contract.ts";
import {
	ACTIVITY_LIMIT,
	BROWSE_MAX_PAGE,
	BROWSE_PAGE_SIZE,
	type BrowsePage,
	type BrowseQuery,
	type CodeActivity,
	type Commits,
	DAY,
	DETAIL_LIMIT,
	DIFF_BYTES,
	DIFF_LINES,
	type DiffTarget,
	type Feed,
	type Item,
	type ItemDetails,
	type Pushes,
	type Releases,
} from "./contract.ts";

export type Repository = { name: string; public: boolean; description: string; website: string };
export type Collected = {
	repo: Repository;
	items: Item[];
	commits?: Commits;
	pushes?: Pushes;
	code: CodeActivity;
	releases?: Releases;
	/** Default-branch commit times for the 30-day chart; absent when the read failed or was clipped. */
	commitTimes?: number[];
	stars: number | null;
	partial: boolean;
};
export type Write = {
	kind: "create" | "fork" | "edit";
	owner: string;
	name: string;
	source?: string;
	description?: string;
	website?: string;
	expectedDescription?: string;
	expectedWebsite?: string;
};

type ErrorKind = "rate" | "denied" | "missing" | "conflict" | "failed" | "invalid";
const messages: Record<ErrorKind, string> = {
	rate: "Gitea rate limit",
	denied: "Gitea access denied",
	missing: "Gitea resource not found or no longer accessible",
	conflict: "Gitea repository conflict",
	failed: "Gitea request failed",
	invalid: "Invalid Gitea request or response",
};
export class ApiError extends Error {
	readonly kind: ErrorKind;
	readonly retryAt?: number;

	constructor(kind: ErrorKind, retryAt?: number) {
		super(messages[kind]);
		this.name = "ApiError";
		this.kind = kind;
		this.retryAt = retryAt;
	}
}

const RECENT = 30 * DAY;
const DISCOVERY_PAGES = 100;
const ITEM_PAGES = 20;
const PUSH_PAGES = 3;
const PUSH_PAGE_SIZE = 20;
const COMMIT_PAGES = 10;
const COMMIT_CHART_TIMEOUT = 10_000;
const LIMIT = 50;
const MAX_BODY = 2 * 1024 * 1024;
const PREFIX = "/api/v1";

// The operator chooses the instance; private DNS and .local are intentional.
// This is not a DNS/IP egress policy. Use normal Node TLS trust (including
// enterprise roots installed for Node); never relax certificate verification.
export function normalizeOrigin(origin: string): string {
	if (
		typeof origin !== "string" ||
		origin.trim() !== origin ||
		!/^https:\/\/[a-z\d.-]+(?::\d{1,5})?\/?$/i.test(origin)
	) {
		throw new ApiError("invalid");
	}
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		throw new ApiError("invalid");
	}
	const labels = url.hostname.split(".");
	const suffix = labels.at(-1) ?? "";
	if (
		url.port === "0" ||
		url.hostname.length > 253 ||
		labels.length < 2 ||
		!labels.every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label)) ||
		!/^[a-z]{2,63}$/.test(suffix) ||
		suffix === "localhost" ||
		url.hostname === "metadata.google.internal"
	) {
		throw new ApiError("invalid");
	}
	return url.origin;
}

function object(data: unknown): Record<string, unknown> {
	if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ApiError("invalid");
	return data as Record<string, unknown>;
}

function ownerName(value: unknown): string {
	if (
		typeof value !== "string" ||
		value.trim() !== value ||
		!/^[a-z\d][a-z\d._-]{0,99}$/i.test(value) ||
		value.includes("..")
	) {
		throw new ApiError("invalid");
	}
	return value;
}

function repoName(value: unknown): string {
	if (
		typeof value !== "string" ||
		value.trim() !== value ||
		!/^[-.\w]{1,100}$/.test(value) ||
		value === "." ||
		value === "-" ||
		value.includes("..") ||
		/\.(?:git|wiki|atom|rss)$/i.test(value)
	) {
		throw new ApiError("invalid");
	}
	return value;
}

function fullName(value: unknown): string {
	if (typeof value !== "string") throw new ApiError("invalid");
	const [owner, repo, extra] = value.split("/");
	if (extra !== undefined) throw new ApiError("invalid");
	return `${ownerName(owner)}/${repoName(repo)}`;
}

function sameName(a: string, b: string): boolean {
	// Gitea looks up owner and repository by lowercase name. Keep server casing
	// in the result rather than accepting a renamed/transferred repository.
	return a.toLowerCase() === b.toLowerCase();
}

function text(value: unknown, limit: number): string {
	if (typeof value !== "string" || value.length > limit || value.includes("\0")) throw new ApiError("invalid");
	return value;
}

function safeWebsite(value: string): boolean {
	if (value === "") return true;
	if (!/^https?:\/\//i.test(value) || /[\s\\]/u.test(value)) return false;
	try {
		const url = new URL(value);
		return !url.username && !url.password;
	} catch {
		return false;
	}
}

function repoRecord(data: unknown, expected?: string) {
	const row = object(data);
	const name = fullName(row.full_name);
	if (
		(expected !== undefined && !sameName(name, expected)) ||
		typeof row.private !== "boolean" ||
		(row.internal !== undefined && typeof row.internal !== "boolean")
	) {
		throw new ApiError("invalid");
	}
	return { row, name, private: row.private, internal: row.internal };
}

function repoSummary(row: Record<string, unknown>, name: string): Repository {
	const website = text(row.website ?? "", 2048);
	return {
		name,
		public: false,
		description: text(row.description ?? "", 4096),
		website: safeWebsite(website) ? website : "",
	};
}

function timestamp(value: unknown): number {
	if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
		throw new ApiError("invalid");
	}
	const time = Date.parse(value);
	if (!Number.isFinite(time)) throw new ApiError("invalid");
	return time;
}

function itemNumber(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ApiError("invalid");
	return value;
}

function issueKind(row: Record<string, unknown>): boolean {
	if (row.pull_request == null) return false;
	object(row.pull_request);
	return true;
}

function rowState(row: Record<string, unknown>, pr: boolean): Item["state"] {
	const meta = pr ? object(row.pull_request) : undefined;
	if (meta?.merged === true) return "merged";
	if (row.state === "closed") return "closed";
	if (row.state === "open") return meta?.draft === true ? "draft" : "open";
	return undefined;
}

function clip(value: string, limit: number): string {
	return value.length > limit ? `${value.slice(0, limit - 1).toWellFormed()}…` : value;
}

function login(user: unknown): string | undefined {
	const value = (user as { login?: unknown } | null)?.login;
	return typeof value === "string" && /^[a-z\d][a-z\d._-]{0,99}$/i.test(value) ? value : undefined;
}

function gitSha(value: unknown): string | undefined {
	return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? value : undefined;
}

function gitRef(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\s\p{Cc}]/u.test(value)
		? value
		: undefined;
}

function briefGitRef(value: unknown) {
	if (value == null) return undefined;
	const row = object(value);
	const repo = row.repo == null ? undefined : fullName(object(row.repo).full_name);
	const ref = gitRef(row.ref);
	const sha = gitSha(row.sha);
	return repo || ref || sha ? { repo, ref, sha } : undefined;
}

function positiveTotal(total: number | undefined, shown: number): number | undefined {
	return total !== undefined && total >= shown ? total : undefined;
}

function issueRepository(row: Record<string, unknown>, expected: string): void {
	if (!sameName(fullName(object(row.repository).full_name), expected)) throw new ApiError("invalid");
}

function nonNegative(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function headerNumber(value: string | null): number | undefined {
	return value !== null && /^\d+$/.test(value) ? nonNegative(Number(value)) : undefined;
}

// Gitea may clamp the limit without changing it in the pagination URLs.
// Read only the page numbers from links for this query; never follow a link.
function browsePagination(headers: Headers, request: URL, page: number, rows: number) {
	const rawTotal = headers.get("x-total-count");
	const total = headerNumber(rawTotal);
	if (rawTotal !== null && total === undefined) throw new ApiError("invalid");
	const link = headers.get("link");
	const pages = new Map<string, number>();
	if (link !== null) {
		if (link.length > 4096) throw new ApiError("invalid");
		for (const part of link.split(",")) {
			const match = /^\s*<([^<>]+)>;\s*rel="(next|last|first|prev)"\s*$/.exec(part);
			const target = match && URL.parse(match[1], request);
			// AppURL may use a different host than the configured connection.
			if (
				!match ||
				!target ||
				!/^https?:$/.test(target.protocol) ||
				target.username ||
				target.password ||
				target.pathname !== request.pathname ||
				target.hash ||
				pages.has(match[2])
			)
				throw new ApiError("invalid");
			const params = target.searchParams;
			const dest = headerNumber(params.get("page"));
			if (!dest || params.getAll("page").length !== 1) throw new ApiError("invalid");
			params.set("page", String(page));
			params.sort();
			const expected = new URLSearchParams(request.search);
			expected.sort();
			if (params.toString() !== expected.toString()) throw new ApiError("invalid");
			pages.set(match[2], dest);
		}
	}
	const first = pages.get("first");
	const prev = pages.get("prev");
	const next = pages.get("next");
	const last = pages.get("last");
	const linkedNext = next !== undefined || last !== undefined;
	if (
		(first !== undefined && (first !== 1 || page === 1)) ||
		(prev !== undefined && (prev >= page || (rows > 0 && prev !== page - 1))) ||
		(next !== undefined && next !== page + 1) ||
		(last !== undefined && last <= page) ||
		(linkedNext && rows === 0)
	)
		throw new ApiError("invalid");
	let hasNext = link === null ? rows === BROWSE_PAGE_SIZE : linkedNext;
	if (total !== undefined) {
		// Validate the observed rows against all bounded effective page sizes.
		// Links disambiguate a full clamped page from an equally long last page.
		let possible = false;
		hasNext = false;
		for (let size = 1; size <= BROWSE_PAGE_SIZE; size++) {
			const offset = (page - 1) * size;
			if (rows !== Math.min(size, Math.max(0, total - offset))) continue;
			const end = Math.ceil(total / size);
			const more = page < end;
			const current = Math.max(1, Math.min(page, end));
			if (
				(link !== null && linkedNext !== more) ||
				(last !== undefined && last !== end) ||
				(prev !== undefined && prev !== current - 1) ||
				(first !== undefined && current === 1)
			)
				continue;
			possible = true;
			hasNext ||= more;
		}
		if (!possible) throw new ApiError("invalid");
	}
	return { total, hasNext: page < BROWSE_MAX_PAGE && hasNext };
}

function retryTime(headers: Headers, now: number): number {
	const retry = headers.get("retry-after");
	const seconds = headerNumber(retry);
	const wait = seconds !== undefined ? now + seconds * 1000 : Date.parse(retry ?? "");
	const reset = (headerNumber(headers.get("x-ratelimit-reset")) ?? 0) * 1000;
	const deadline = Math.max(Number.isFinite(wait) ? wait : 0, reset);
	return deadline > now ? Math.min(deadline, now + DAY) : now + 60_000;
}

function httpError(status: number): ApiError {
	if (status === 401 || status === 403) return new ApiError("denied");
	if (status === 404 || status === 410) return new ApiError("missing");
	if (status === 409) return new ApiError("conflict");
	if (status === 400 || status === 422) return new ApiError("invalid");
	return new ApiError("failed");
}

async function readText(response: Response, max: number): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) throw new ApiError("invalid");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > max) throw new ApiError("invalid");
			chunks.push(value);
		}
		try {
			return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
		} catch {
			throw new ApiError("invalid");
		}
	} finally {
		// Do not wait for a custom stream's cancellation algorithm.
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

export type CommentTarget = Readonly<{
	origin: string;
	accountId: number;
	account: string;
	repoId: number;
	repo: string;
	repoPrivate: boolean;
	repoInternal: boolean | null;
	itemId: number;
	number: number;
	pr: boolean;
	title: string;
	state: NonNullable<Item["state"]>;
	rawState: "open" | "closed";
	updatedAt: string;
}>;

type Request = {
	method: "POST" | "PATCH";
	body: Record<string, unknown>;
	status: 200 | 201 | 202;
	singleDispatch?: true;
	beforeDispatch?: () => void;
	responseStatus?: (status: number) => void;
};

export function validateCa(pem: string): string {
	if (typeof pem !== "string" || pem.length > 32_768) throw new ApiError("invalid");
	const cert = pem.trim();
	if (!/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----$/.test(cert)) {
		throw new ApiError("invalid");
	}
	try {
		return new X509Certificate(cert).toString();
	} catch {
		throw new ApiError("invalid");
	}
}

// Opt-in trust on first use: a separate TLS-only connection retrieves the
// untrusted peer certificate. No HTTP, credentials or other application data
// are sent. The authenticated request then uses verified TLS with that pin.
export async function inspectCertificate(
	origin: string,
	signal?: AbortSignal,
): Promise<{ ca: string; fingerprint: string }> {
	const url = new URL(normalizeOrigin(origin));
	if (signal?.aborted) throw new ApiError("failed");
	return new Promise((resolve, reject) => {
		let socket: ReturnType<typeof tlsConnect>;
		try {
			socket = tlsConnect({
				host: url.hostname,
				port: url.port ? Number(url.port) : 443,
				servername: url.hostname,
				rejectUnauthorized: false,
			});
		} catch {
			reject(new ApiError("failed"));
			return;
		}
		const close = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", fail);
			socket.destroy();
		};
		const fail = () => {
			close();
			reject(new ApiError("failed"));
		};
		const timer = setTimeout(fail, 15_000);
		signal?.addEventListener("abort", fail, { once: true });
		socket.on("error", fail);
		socket.once("close", fail);
		socket.once("secureConnect", () => {
			try {
				const peer = socket.getPeerCertificate();
				if (!peer.raw || checkServerIdentity(url.hostname, peer)) throw new ApiError("invalid");
				const cert = new X509Certificate(peer.raw);
				const now = Date.now();
				if (!(Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo))) throw new ApiError("invalid");
				resolve({ ca: validateCa(cert.toString()), fingerprint: cert.fingerprint256 });
			} catch {
				reject(new ApiError("invalid"));
			} finally {
				close();
			}
		});
	});
}

// A saved PEM is always an exact leaf pin, even if it has a CA bit. Only
// the separately validated operator certificate allows a different leaf.
export type Trust = string | X509Certificate;

// One direct HTTPS request, on a fresh socket with no global agent, proxy,
// redirect handling or automatic replay (including fetch's HTTP 421 replay).
// Leave ca unset for Node's default trust store. With explicit trust use only
// that anchor and, for a saved leaf, also check the exact certificate.
function directHttps(trust?: Trust): typeof fetch {
	const ca = trust instanceof X509Certificate ? trust.toString() : trust === undefined ? undefined : validateCa(trust);
	const pin = typeof trust === "string" && ca !== undefined ? new X509Certificate(ca).raw : undefined;
	return (input, init) =>
		new Promise<Response>((resolve, reject) => {
			if (typeof input !== "string") throw new ApiError("invalid");
			const headers = new Headers(init?.headers);
			headers.set("accept-encoding", "identity");
			const request = httpsRequest(
				input,
				{
					agent: new HttpsAgent({ keepAlive: false, maxCachedSessions: 0 }),
					// The explicit anchor can be a private intermediate or a pinned leaf.
					...(ca !== undefined && { ca, allowPartialTrustChain: true }),
					rejectUnauthorized: true,
					checkServerIdentity: (host, peer) =>
						checkServerIdentity(host, peer) ??
						(pin && !pin.equals(peer.raw) ? new ApiError("invalid") : undefined),
					method: init?.method,
					headers: Object.fromEntries(headers),
					signal: init?.signal ?? undefined,
				},
				(incoming) => {
					try {
						const status = incoming.statusCode ?? 0;
						const headers = new Headers();
						for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
							headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
						}
						const body = [204, 205, 304].includes(status)
							? null
							: (Readable.toWeb(incoming, {
									strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
									// Node's stream/web and lib.dom declarations differ for
									// BYOB readers; Response accepts the actual Web stream.
								}) as unknown as BodyInit);
						resolve(new Response(body, { status, headers }));
						if (!body) incoming.destroy();
					} catch {
						incoming.destroy();
						reject(new ApiError("failed"));
					}
				},
			);
			request.on("error", reject);
			request.end(typeof init?.body === "string" ? init.body : undefined);
		});
}

export class GiteaApi {
	readonly #origin: string;
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #singleDispatch: typeof fetch;
	readonly #retry = { authenticated: 0, anonymous: 0 };
	get rateUntil() {
		return this.#retry.authenticated;
	}

	constructor(origin: string, token: string, fetcher?: typeof fetch, ca?: Trust) {
		this.#origin = normalizeOrigin(origin);
		if (
			typeof token !== "string" ||
			token.trim() !== token ||
			!/^[!-~]{0,4096}$/.test(token) ||
			(ca !== undefined && fetcher !== undefined)
		) {
			throw new ApiError("invalid");
		}
		this.#token = token;
		this.#singleDispatch = fetcher ?? directHttps(ca);
		this.#fetch = ca === undefined ? (fetcher ?? fetch) : this.#singleDispatch;
	}

	async #send(
		path: string,
		signal?: AbortSignal,
		auth = true,
		write?: Request,
		diff = false,
	): Promise<{ data: unknown; total?: number; headers: Headers }> {
		const url = new URL(`${PREFIX}${path}`, this.#origin);
		if (url.origin !== this.#origin || url.pathname + url.search !== PREFIX + path) throw new ApiError("invalid");
		const bucket = auth ? "authenticated" : "anonymous";
		if (auth && this.#token === "") throw new ApiError("denied");
		if (signal?.aborted) throw new ApiError("failed");
		if (this.#retry[bucket] > Date.now()) throw new ApiError("rate", this.#retry[bucket]);
		let response: Response | undefined;
		const timeout = AbortSignal.timeout(15_000);
		const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
		write?.beforeDispatch?.();
		try {
			const transport = write?.singleDispatch ? this.#singleDispatch : this.#fetch;
			response = await transport(url.href, {
				method: write?.method ?? "GET",
				redirect: "error",
				credentials: "omit",
				cache: "no-store",
				headers: {
					Accept: diff ? "text/plain" : "application/json",
					...(auth && { Authorization: `token ${this.#token}` }),
					...(write && { "Content-Type": "application/json" }),
				},
				...(write && { body: JSON.stringify(write.body) }),
				signal: requestSignal,
			});
		} catch {
			throw new ApiError("failed");
		}
		try {
			if (response.redirected || (response.url !== "" && response.url !== url.href)) throw new ApiError("failed");
			const { status, headers } = response;
			write?.responseStatus?.(status);
			const depleted = headerNumber(headers.get("x-ratelimit-remaining")) === 0;
			const retry = headers.has("retry-after");
			const limited = status === 429 || (status === 403 && (depleted || retry)) || (status === 503 && retry);
			if (limited || (response.ok && depleted)) {
				this.#retry[bucket] = Math.max(this.#retry[bucket], retryTime(headers, Date.now()));
			}
			if (limited) throw new ApiError("rate", this.#retry[bucket]);
			if (status !== (write?.status ?? 200) && !(write?.status === 202 && status === 201)) throw httpError(status);
			const body = await readText(response, diff ? DIFF_BYTES : MAX_BODY);
			if (write?.singleDispatch && requestSignal.aborted) throw new ApiError("failed");
			if (diff && body && !/^text\/(?:plain|x-diff)(?:;|$)/i.test(headers.get("content-type") ?? ""))
				throw new ApiError("invalid");
			try {
				return { data: diff ? body : JSON.parse(body), total: headerNumber(headers.get("x-total-count")), headers };
			} catch {
				throw new ApiError("invalid");
			}
		} catch (error) {
			if (error instanceof ApiError) throw error;
			throw new ApiError("failed");
		} finally {
			if (!response.body?.locked) void response.body?.cancel().catch(() => undefined);
		}
	}

	// Only projected data leaves this client. Refuse even a successful response
	// that echoes the credential into a field we would otherwise expose.
	#project<T>(result: T): T {
		const inspect = (value: unknown): void => {
			if (typeof value === "string" && value.includes(this.#token)) throw new ApiError("invalid");
			if (value !== null && typeof value === "object") Object.values(value).forEach(inspect);
		};
		inspect(result);
		return result;
	}

	async account(signal?: AbortSignal): Promise<string> {
		const { data } = await this.#send("/user", signal);
		return this.#project(ownerName(object(data).login));
	}

	async #pages(
		path: string,
		query: URLSearchParams,
		max: number,
		add: (data: unknown) => string | number,
		signal?: AbortSignal,
	): Promise<boolean> {
		const seen = new Set<string | number>();
		let partial = false;
		query.set("limit", String(LIMIT));
		for (let page = 1; page <= max; page++) {
			query.set("page", String(page));
			const { data, total } = await this.#send(`${path}?${query}`, signal);
			if (!Array.isArray(data) || data.length > LIMIT) throw new ApiError("invalid");
			const previous = seen.size;
			for (const row of data) {
				const key = add(row);
				if (seen.has(key)) partial = true;
				seen.add(key);
			}
			if (data.length === 0) return partial || (total !== undefined && total !== seen.size);
			if (total === seen.size) return partial;
			if (seen.size === previous || (total !== undefined && total < seen.size)) return true;
			// Gitea may clamp limit below the requested value. Without a total,
			// fetch until an empty page rather than stopping at a short page.
		}
		return true;
	}

	async discover(signal?: AbortSignal): Promise<Repository[]> {
		const repos = new Map<string, Repository>();
		const partial = await this.#pages(
			"/user/repos",
			new URLSearchParams(),
			DISCOVERY_PAGES,
			(data) => {
				const { row, name } = repoRecord(data);
				const key = name.toLowerCase();
				repos.set(key, repoSummary(row, name));
				return key;
			},
			signal,
		);
		// No anonymous verification for the picker; do not imply public access
		// or return a silently truncated list of repositories.
		if (partial) throw new ApiError("failed");
		return this.#project([...repos.values()].sort((a, b) => a.name.localeCompare(b.name)));
	}

	async #isPublic(name: string, signal?: AbortSignal): Promise<boolean> {
		const { data } = await this.#send(`/repos/${name}`, signal, false);
		const { row } = repoRecord(data, name);
		return row.private === false && row.internal === false;
	}

	// Optional sections cannot erase known issue history. The transport still records
	// authenticated rate limits and prevents subsequent requests on this client.
	async #optional<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
		try {
			return await run();
		} catch {
			if (signal?.aborted) throw new ApiError("failed");
			return undefined;
		}
	}

	async #codeFeed<T>(run: () => Promise<T>, now: number, signal?: AbortSignal): Promise<{ feed: Feed; value?: T }> {
		try {
			return { feed: { status: "ready", at: now }, value: await run() };
		} catch (error) {
			if (signal?.aborted) throw new ApiError("failed");
			// An inaccessible or unsupported endpoint must not retain old code data.
			const refused = error instanceof ApiError && (error.kind === "denied" || error.kind === "missing");
			return { feed: { status: refused ? "unavailable" : "failed" } };
		}
	}

	async #commits(path: string, branch: string, now: number, signal?: AbortSignal) {
		const query = new URLSearchParams({
			sha: branch,
			page: "1",
			limit: String(ACTIVITY_LIMIT),
			stat: "false",
			files: "false",
			verification: "false",
		});
		const { data } = await this.#send(`${path}/commits?${query}`, signal);
		if (!Array.isArray(data) || data.length > ACTIVITY_LIMIT) throw new ApiError("invalid");
		const rows = new Map<string, Commits["rows"][number]>();
		let tip: string | undefined;
		for (const raw of data) {
			const row = object(raw);
			const sha = gitSha(row.sha);
			if (!sha) throw new ApiError("invalid");
			tip ??= sha;
			const commit = object(row.commit);
			const at = timestamp(object(commit.committer).date);
			if (at < now - DAY || at > now) continue;
			const title = text(commit.message, MAX_BODY).split(/\r?\n/, 1)[0].trim();
			rows.set(sha, { sha, author: login(row.author), title: clip(this.#project(title), 280), at });
		}
		const sample: Commits = { branch, rows: [...rows.values()].sort((a, b) => b.at - a.at) };
		return this.#project({ sample, tip });
	}

	// Daily chart counts by commit time. Keep only the time: no messages, authors or emails.
	async #commitTimes(path: string, tip: string, now: number, signal?: AbortSignal) {
		const times: number[] = [];
		const since = Math.floor(now / DAY) * DAY - 29 * DAY;
		const partial = await this.#pages(
			`${path}/commits`,
			new URLSearchParams({
				sha: tip,
				// Include commits at midnight even when the server uses an exclusive cutoff.
				since: new Date(since - 1000).toISOString(),
				stat: "false",
				verification: "false",
				files: "false",
			}),
			COMMIT_PAGES,
			(data) => {
				const row = object(data);
				const sha = gitSha(row.sha);
				if (!sha) throw new ApiError("invalid");
				const at = timestamp(object(object(row.commit).committer).date);
				if (at >= since && at <= now) times.push(at);
				return sha;
			},
			signal,
		);
		return partial ? undefined : times;
	}

	// Use the repository's event clock. A commit can reach a branch in a push
	// long after it was authored/committed. Do not infer events from /commits.
	async #pushes(
		path: string,
		name: string,
		repoId: number | undefined,
		now: number,
		signal?: AbortSignal,
	): Promise<Pushes> {
		const deadline = AbortSignal.timeout(8_000);
		const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
		const rows: Pushes["rows"] = [];
		const seen = new Set<number>();
		let ordered = true;
		let repeated = false;
		let last = Infinity;
		const finish = (limited: boolean): Pushes =>
			this.#project({
				rows: rows.sort((a, b) => b.at - a.at || b.id - a.id).slice(0, ACTIVITY_LIMIT),
				limited: limited || repeated || rows.length > ACTIVITY_LIMIT,
			});
		for (let page = 1; page <= PUSH_PAGES; page++) {
			const { data, total } = await this.#send(
				`${path}/activities/feeds?page=${page}&limit=${PUSH_PAGE_SIZE}`,
				active,
			);
			if (!Array.isArray(data) || data.length > PUSH_PAGE_SIZE) throw new ApiError("invalid");
			const before = seen.size;
			for (const raw of data) {
				const row = object(raw);
				const id = itemNumber(row.id);
				const at = timestamp(row.created);
				if (
					!sameName(fullName(object(row.repo).full_name), name) ||
					(repoId !== undefined && row.repo_id !== repoId)
				)
					throw new ApiError("invalid");
				if (at > last) ordered = false;
				last = at;
				if (seen.has(id)) {
					repeated = true;
					continue;
				}
				seen.add(id);
				if (
					at < now - DAY ||
					at > now ||
					row.op_type !== "commit_repo" ||
					typeof row.ref_name !== "string" ||
					!row.ref_name.startsWith("refs/heads/")
				)
					continue;
				// Gitea uses commit_repo for both PushCommits (JSON content) and
				// CreateRef (empty content). The latter alone is not a recorded push.
				if (row.content == null || row.content === "") continue;
				const branch = gitRef(row.ref_name.slice("refs/heads/".length));
				const payload = object(JSON.parse(text(row.content, MAX_BODY)));
				const count = nonNegative(payload.Len);
				if (!branch || count === undefined || !Array.isArray(payload.Commits)) throw new ApiError("invalid");
				// Never forward the embedded commits, emails, compare URLs or content.
				rows.push({ id, at, branch, count, author: login(row.act_user) });
			}
			if (ordered && last < now - DAY) return finish(false);
			if (data.length === 0) return finish(total !== undefined && total !== seen.size);
			if (total === seen.size) return finish(false);
			if (
				before === seen.size ||
				(total !== undefined && total < seen.size) ||
				(ordered && rows.length >= ACTIVITY_LIMIT)
			)
				return finish(true);
		}
		return finish(true);
	}

	async #releases(path: string, now: number, signal?: AbortSignal): Promise<Releases> {
		const { data } = await this.#send(`${path}/releases?draft=false&page=1&limit=${ACTIVITY_LIMIT}`, signal);
		if (!Array.isArray(data) || data.length > ACTIVITY_LIMIT) throw new ApiError("invalid");
		const rows = new Map<number, Releases[number]>();
		for (const raw of data) {
			const row = object(raw);
			if (row.draft !== false || row.published_at == null) continue;
			const at = timestamp(row.published_at);
			if (at < now - DAY || at > now) continue;
			const id = itemNumber(row.id);
			const tag = text(row.tag_name, 1024);
			const title = text(row.name ?? "", 4096);
			rows.set(id, { id, tag: clip(this.#project(tag), 280), title: clip(this.#project(title), 280), at });
		}
		return [...rows.values()].sort((a, b) => b.at - a.at);
	}

	async collect(name: string, now: number, signal?: AbortSignal): Promise<Collected> {
		const path = `/repos/${fullName(name)}`;
		if (!Number.isSafeInteger(now) || now < RECENT || now > 253_402_300_799_999) throw new ApiError("invalid");
		const since = now - RECENT;
		const { data } = await this.#send(path, signal);
		const { row, name: canonical } = repoRecord(data, name);
		const repo = repoSummary(row, canonical);
		const items = new Map<number, Collected["items"][number]>();
		// Both issue and PR units being explicitly disabled is distinct from a
		// 404 during collection, which must not mask lost repository access.
		const noItems = row.has_issues === false && row.has_pull_requests === false;
		const pagesIncomplete =
			noItems ||
			(await this.#pages(
				`${path}/issues`,
				new URLSearchParams({ state: "all", since: new Date(since).toISOString() }),
				ITEM_PAGES,
				(data) => {
					const item = object(data);
					issueRepository(item, canonical);
					const number = itemNumber(item.number);
					const updated = timestamp(item.updated_at);
					const created = timestamp(item.created_at);
					const pr = issueKind(item);
					const title = text(item.title, 4096);
					if (
						updated >= since &&
						updated <= now &&
						(!items.has(number) || updated > (items.get(number)?.updated ?? 0))
					) {
						const state = rowState(item, pr);
						const comments = nonNegative(item.comments);
						items.set(number, {
							number,
							pr,
							title,
							created,
							updated,
							...(state && { state }),
							...(comments !== undefined && { comments }),
						});
					}
					return number;
				},
				signal,
			));
		const partial = pagesIncomplete || row.has_issues !== true || row.has_pull_requests !== true;
		if (row.private === false && row.internal === false) {
			try {
				repo.public = await this.#isPublic(canonical, signal);
			} catch {
				if (signal?.aborted) throw new ApiError("failed");
				// A failed anonymous check does not discard authenticated data.
			}
		}
		const branch = gitRef(row.default_branch);
		const commitFeed: { feed: Feed; value?: { sample: Commits; tip: string | undefined } } =
			row.has_code === false
				? { feed: { status: "no-code" } }
				: row.empty === true
					? { feed: { status: "empty" } }
					: branch
						? await this.#codeFeed(() => this.#commits(path, branch, now, signal), now, signal)
						: { feed: { status: "no-branch" } };
		const releases =
			row.has_releases === true ? await this.#optional(() => this.#releases(path, now, signal), signal) : undefined;
		const pushFeed: { feed: Feed; value?: Pushes } =
			row.has_code === false
				? { feed: { status: "no-code" } }
				: await this.#codeFeed(() => this.#pushes(path, canonical, nonNegative(row.id), now, signal), now, signal);
		// Pin the chart to the sampled default-branch tip across pages. Read it last so it does
		// not spend the request budget needed by the recent activity feeds.
		const tip = commitFeed.value?.tip;
		const commitTimes = tip
			? await this.#optional(() => {
					const timeout = AbortSignal.timeout(COMMIT_CHART_TIMEOUT);
					return this.#commitTimes(path, tip, now, signal ? AbortSignal.any([signal, timeout]) : timeout);
				}, signal)
			: undefined;
		const checked = this.#project({
			repo,
			items: [...items.values()].sort((a, b) => b.updated - a.updated || b.number - a.number),
			stars: nonNegative(row.stars_count) ?? null,
			partial,
		});
		// Check complete fields for credential echoes before shortening the cached display text.
		return {
			...checked,
			items: checked.items.map((item) => ({ ...item, title: clip(item.title, 280) })),
			code: { commits: commitFeed.feed, pushes: pushFeed.feed },
			...(commitFeed.value && { commits: commitFeed.value.sample }),
			...(pushFeed.value && { pushes: pushFeed.value }),
			...(releases && { releases }),
			...(commitTimes && { commitTimes }),
		};
	}

	// One explicit page of older issues/pull requests plus repository metadata.
	// The caller (owner-only store) scopes this to a tracked repository; the
	// token stays in this client and only the projected page leaves it.
	async browse(
		name: string,
		query: Pick<BrowseQuery, "kind" | "state" | "page">,
		signal?: AbortSignal,
	): Promise<BrowsePage> {
		const path = `/repos/${fullName(name)}`;
		if (
			!["all", "issues", "pulls"].includes(query.kind) ||
			!["all", "open", "closed"].includes(query.state) ||
			!Number.isSafeInteger(query.page) ||
			query.page < 1 ||
			query.page > BROWSE_MAX_PAGE
		)
			throw new ApiError("invalid");
		const { data } = await this.#send(path, signal);
		const { row, name: canonical } = repoRecord(data, name);
		const summary = repoSummary(row, canonical);
		const repo: BrowsePage["repo"] = {
			name: canonical,
			visibility:
				row.private === true
					? "private"
					: row.internal === true
						? "internal"
						: row.private === false && row.internal === false
							? "public"
							: "unknown",
			archived: row.archived === true,
			description: clip(this.#project(summary.description), 1000),
			website: summary.website,
			defaultBranch: gitRef(row.default_branch),
			openIssues: nonNegative(row.open_issues_count),
			stars: nonNegative(row.stars_count),
		};
		const unitDisabled =
			(query.kind === "issues" && row.has_issues === false) ||
			(query.kind === "pulls" && row.has_pull_requests === false) ||
			(row.has_issues === false && row.has_pull_requests === false);
		if (unitDisabled) return this.#project({ repo, items: [], page: query.page, hasNext: false, total: 0 });
		const params = new URLSearchParams({
			state: query.state,
			page: String(query.page),
			limit: String(BROWSE_PAGE_SIZE),
			...(query.kind !== "all" && { type: query.kind }),
		});
		const issuePath = `${path}/issues?${params}`;
		const { data: result, headers } = await this.#send(issuePath, signal);
		if (!Array.isArray(result) || result.length > BROWSE_PAGE_SIZE) throw new ApiError("invalid");
		const pagination = browsePagination(
			headers,
			new URL(PREFIX + issuePath, this.#origin),
			query.page,
			result.length,
		);
		const seen = new Set<number>();
		const items: Item[] = [];
		for (const raw of result) {
			const item = object(raw);
			issueRepository(item, canonical);
			const number = itemNumber(item.number);
			const pr = issueKind(item);
			// A server that ignores the type/state filters must not relabel rows.
			if (
				seen.has(number) ||
				(query.kind === "issues" && pr) ||
				(query.kind === "pulls" && !pr) ||
				(query.state !== "all" && item.state !== query.state)
			)
				throw new ApiError("invalid");
			seen.add(number);
			const state = rowState(item, pr);
			const comments = nonNegative(item.comments);
			items.push({
				number,
				pr,
				title: text(item.title, 4096),
				created: timestamp(item.created_at),
				updated: timestamp(item.updated_at),
				...(state && { state }),
				...(comments !== undefined && { comments }),
			});
		}
		const checked = this.#project({ repo, items, page: query.page, ...pagination });
		return { ...checked, items: checked.items.map((item) => ({ ...item, title: clip(item.title, 280) })) };
	}

	async details(name: string, number: number, pr: boolean, signal?: AbortSignal): Promise<ItemDetails> {
		const repo = `/repos/${fullName(name)}`;
		const issue = `${repo}/issues/${itemNumber(number)}`;
		const { data } = await this.#send(issue, signal);
		const row = object(data);
		issueRepository(row, name);
		if (itemNumber(row.number) !== number || issueKind(row) !== pr) throw new ApiError("invalid");
		const description = clip(this.#project(text(row.body ?? "", MAX_BODY)), 4000);
		const comments = await this.#optional(async () => {
			// The conversation endpoint has no page parameter on Gitea 1.22/1.25.
			// Transport still caps the response; only the newest bounded excerpt goes to the pane.
			const { data: result, total } = await this.#send(`${issue}/comments`, signal);
			if (!Array.isArray(result)) throw new ApiError("invalid");
			const entries = result
				.map((raw) => {
					const comment = object(raw);
					return { comment, id: itemNumber(comment.id), at: timestamp(comment.created_at) };
				})
				.sort((a, b) => b.at - a.at || b.id - a.id);
			const rows = entries.slice(0, DETAIL_LIMIT).map(({ comment, id, at }) => ({
				id,
				at,
				author: login(comment.user),
				body: clip(this.#project(text(comment.body ?? "", MAX_BODY)), 1200),
			}));
			return this.#project({ rows, total: positiveTotal(total, entries.length) ?? entries.length });
		}, signal);
		const pullPath = `${repo}/pulls/${number}`;
		const pull = pr
			? await this.#optional(async () => {
					const { data } = await this.#send(pullPath, signal);
					const row = object(data);
					const base = briefGitRef(row.base);
					if (itemNumber(row.number) !== number || (base?.repo && !sameName(base.repo, name)))
						throw new ApiError("invalid");
					return this.#project({
						base,
						head: briefGitRef(row.head),
						mergeBase: gitSha(row.merge_base),
						files: nonNegative(row.changed_files),
						additions: nonNegative(row.additions),
						deletions: nonNegative(row.deletions),
					});
				}, signal)
			: undefined;
		const page = `?page=1&limit=${DETAIL_LIMIT}`;
		const reviews = pr
			? await this.#optional(async () => {
					const { data: result, total } = await this.#send(`${pullPath}/reviews${page}`, signal);
					if (!Array.isArray(result) || result.length > DETAIL_LIMIT) throw new ApiError("invalid");
					const rows = result.map((raw) => {
						const review = object(raw);
						const at =
							typeof review.submitted_at === "string" && !review.submitted_at.startsWith("0001-")
								? timestamp(review.submitted_at)
								: undefined;
						return {
							id: itemNumber(review.id),
							author: login(review.user),
							state: text(review.state, 40),
							at,
							comments: nonNegative(review.comments_count),
							dismissed: review.dismissed === true,
						};
					});
					return this.#project({ rows, total: positiveTotal(total, rows.length) });
				}, signal)
			: undefined;
		const files = pr
			? await this.#optional(async () => {
					const { data: result, total } = await this.#send(`${pullPath}/files${page}`, signal);
					if (!Array.isArray(result) || result.length > DETAIL_LIMIT) throw new ApiError("invalid");
					const rows = result.map((raw) => {
						const file = object(raw);
						return {
							name: clip(this.#project(text(file.filename, MAX_BODY)), 512),
							status: typeof file.status === "string" ? this.#project(text(file.status, 40)) : undefined,
							additions: nonNegative(file.additions),
							deletions: nonNegative(file.deletions),
						};
					});
					return { rows, total: positiveTotal(total, rows.length) };
				}, signal)
			: undefined;
		return { description, comments, pull, reviews, files };
	}

	async diff(target: DiffTarget, signal?: AbortSignal): Promise<string> {
		const repo = `/repos/${fullName(target.repo)}`;
		let path: string;
		if ("pull" in target) {
			const number = itemNumber(target.pull);
			const { data } = await this.#send(`${repo}/issues/${number}`, signal);
			const row = object(data);
			issueRepository(row, target.repo);
			if (itemNumber(row.number) !== number || !issueKind(row)) throw new ApiError("invalid");
			path = `${repo}/pulls/${number}.diff?binary=false`;
		} else {
			const sha = gitSha(target.commit);
			if (!sha) throw new ApiError("invalid");
			path = `${repo}/git/commits/${sha}.diff?binary=false`;
		}
		const { data } = await this.#send(path, signal, true, undefined, true);
		let diff = this.#project(text(data, DIFF_BYTES));
		// The commit route uses `git show` for a root commit. Drop the
		// author/email and commit message preamble before returning its patch.
		if ("commit" in target && diff.startsWith(`commit ${target.commit}\n`)) {
			const start = diff.indexOf("\ndiff --git ");
			diff = start === -1 ? "" : diff.slice(start + 1);
		}
		if (
			diff &&
			(!diff.startsWith("diff --git ") ||
				/^GIT binary patch\r?$/m.test(diff) ||
				diff.split("\n", DIFF_LINES + 2).length > DIFF_LINES + Number(diff.endsWith("\n")))
		)
			throw new ApiError("invalid");
		return diff;
	}

	async publicItem(name: string, number: number, pr: boolean, signal?: AbortSignal): Promise<boolean> {
		try {
			name = fullName(name);
			itemNumber(number);
			if (typeof pr !== "boolean" || !(await this.#isPublic(name, signal))) return false;
			// The single-issue API serves both kinds, checks the corresponding
			// unit's access, and returns a repository and PR marker for validation.
			const { data } = await this.#send(`/repos/${name}/issues/${number}`, signal, false);
			const row = object(data);
			issueRepository(row, name);
			return itemNumber(row.number) === number && issueKind(row) === pr;
		} catch {
			return false;
		}
	}

	validateCommentText(body: string, requester: string) {
		if (body.length > COMMENT_LIMIT || !literalCommentText(body) || !literalCommentText(requester))
			throw new ApiError("invalid");
		this.#project({ body, requester });
	}

	// The single-item GET proves the token can read the relevant unit. A PAT's
	// write:issue scope and Gitea moderation are decided only by the POST.
	async commentTarget(input: CommentInput, requester: string, signal?: AbortSignal): Promise<CommentTarget> {
		const name = fullName(input.repo);
		const number = itemNumber(input.number);
		this.validateCommentText(input.body, requester);
		const user = object((await this.#send("/user", signal)).data);
		const accountId = itemNumber(user.id);
		const account = ownerName(user.login);
		const {
			row: repo,
			name: canonical,
			private: repoPrivate,
			internal: repoInternal,
		} = repoRecord((await this.#send(`/repos/${name}`, signal)).data, name);
		if (repo.archived !== false || (input.pr ? repo.has_pull_requests : repo.has_issues) !== true)
			throw new ApiError("denied");
		const repoId = itemNumber(repo.id);
		const item = object((await this.#send(`/repos/${canonical}/issues/${number}`, signal)).data);
		issueRepository(item, canonical);
		if (
			itemNumber(object(item.repository).id) !== repoId ||
			itemNumber(item.number) !== number ||
			!Object.hasOwn(item, "pull_request") ||
			issueKind(item) !== input.pr ||
			item.is_locked !== false ||
			(item.state !== "open" && item.state !== "closed")
		)
			throw new ApiError("denied");
		const title = text(item.title, 4096);
		if (!literalCommentText(title)) throw new ApiError("invalid");
		const updatedAt = text(item.updated_at, 40);
		timestamp(updatedAt);
		return this.#project({
			origin: this.#origin,
			accountId,
			account,
			repoId,
			repo: canonical,
			repoPrivate,
			repoInternal: repoInternal ?? null,
			itemId: itemNumber(item.id),
			number,
			pr: input.pr,
			title,
			state: rowState(item, input.pr) ?? item.state,
			rawState: item.state,
			updatedAt,
		});
	}

	async postComment(
		target: CommentTarget,
		body: string,
		allowed: () => boolean,
		signal?: AbortSignal,
	): Promise<CommentOutcome> {
		let dispatched = false;
		let status: number | undefined;
		try {
			const repo = fullName(target.repo);
			const item = itemNumber(target.number);
			const result = await this.#send(`/repos/${repo}/issues/${item}/comments`, signal, true, {
				method: "POST",
				status: 201,
				singleDispatch: true,
				body: { body },
				beforeDispatch: () => {
					if (!allowed() || signal?.aborted) throw new ApiError("denied");
					dispatched = true;
				},
				responseStatus: (value) => {
					status = value;
				},
			});
			const row = object(result.data);
			const user = object(row.user);
			itemNumber(row.id);
			const relevant = target.pr ? row.pull_request_url : row.issue_url;
			const other = target.pr ? row.issue_url : row.pull_request_url;
			const url = typeof relevant === "string" && URL.parse(relevant);
			const path = `/${repo}/${target.pr ? "pulls" : "issues"}/${item}`;
			if (
				signal?.aborted ||
				user.id !== target.accountId ||
				user.login !== target.account ||
				row.body !== body ||
				!url ||
				url.origin !== target.origin ||
				url.username ||
				url.password ||
				url.search ||
				url.hash ||
				(url.pathname !== path && url.pathname !== `${PREFIX}/repos${path}`) ||
				(other !== undefined && other !== "")
			)
				return "uncertain";
			return "posted";
		} catch {
			if (!dispatched) return "refused";
			return !signal?.aborted &&
				status !== undefined &&
				[400, 401, 403, 404, 405, 409, 410, 422, 429].includes(status)
				? "refused"
				: "uncertain";
		}
	}

	async write(change: Write, signal?: AbortSignal): Promise<string> {
		const input = object(change);
		if (
			Object.keys(input).some(
				(key) =>
					![
						"kind",
						"owner",
						"name",
						"source",
						"description",
						"website",
						"expectedDescription",
						"expectedWebsite",
					].includes(key),
			)
		) {
			throw new ApiError("invalid");
		}
		const owner = ownerName(change.owner);
		const name = repoName(change.name);
		const target = `${owner}/${name}`;
		const description = change.description === undefined ? undefined : text(change.description, 2048);
		const website = change.website === undefined ? undefined : text(change.website, 2048);
		if (website !== undefined && !safeWebsite(website)) throw new ApiError("invalid");
		let path: string;
		let request: Request;
		switch (change.kind) {
			case "create": {
				if (
					change.source !== undefined ||
					website ||
					change.expectedDescription !== undefined ||
					change.expectedWebsite !== undefined
				)
					throw new ApiError("invalid");
				const login = await this.account(signal);
				path = sameName(owner, login) ? "/user/repos" : `/orgs/${owner}/repos`;
				request = { method: "POST", status: 201, body: { name, private: true, description } };
				break;
			}
			case "fork": {
				const source = fullName(change.source);
				if (
					description ||
					website ||
					change.expectedDescription !== undefined ||
					change.expectedWebsite !== undefined ||
					sameName(source, target)
				)
					throw new ApiError("invalid");
				const login = await this.account(signal);
				path = `/repos/${source}/forks`;
				request = {
					method: "POST",
					status: 202,
					body: { name, organization: sameName(owner, login) ? undefined : owner },
				};
				break;
			}
			case "edit": {
				if (
					change.source !== undefined ||
					(description === undefined && website === undefined) ||
					(description !== undefined && change.expectedDescription === undefined) ||
					(website !== undefined && change.expectedWebsite === undefined)
				)
					throw new ApiError("invalid");
				path = `/repos/${target}`;
				const current = repoSummary(repoRecord((await this.#send(path, signal)).data, target).row, target);
				if (
					(description !== undefined && current.description !== change.expectedDescription) ||
					(website !== undefined && current.website !== change.expectedWebsite)
				)
					throw new ApiError("conflict");
				request = { method: "PATCH", status: 200, body: { description, website } };
				break;
			}
			default:
				throw new ApiError("invalid");
		}
		const { data } = await this.#send(path, signal, true, request);
		const result = repoRecord(data, target);
		if (change.kind === "create" && result.row.private !== true) throw new ApiError("invalid");
		return this.#project(result.name);
	}
}
