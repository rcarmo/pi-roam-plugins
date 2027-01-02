// Server-side Portainer HTTP client, sequential batch runner, overview builder, and 42-workflow executor.
// Executes exclusively on the Pi Roam server via `node:http` / `node:https` so API keys never enter
// worker memory, browser bundles, transcripts, or subprocess command-line arguments.

import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { invalid, type JsonValue } from "@earendil-works/pi-roam/v1";
import { runOutboundBatch } from "../../shared/outbound-http/batch.server.ts";
import {
	assertPublicDraftHost,
	type DraftAddressPin,
	type DraftDnsLookup,
	DraftProbePolicyError,
	prepareDraftPin,
} from "../../shared/outbound-http/draft.server.ts";
import { outboundLifetime, untilAborted } from "../../shared/outbound-http/lifetime.server.ts";
import {
	isTransientNetworkError,
	type OutboundHttpRequest,
	sendNodeHttp,
} from "../../shared/outbound-http/transport.server.ts";
import type { SavedConnectionDispatch } from "../../shared/saved-connection/guard.server.ts";
import {
	formatCanonicalPortainerApiPath,
	messages,
	normalizePortainerApiPath,
	normalizePortainerBaseUrl,
	PORTAINER_WORKFLOW_CAPABILITIES,
	type PortainerApiMethod,
	type PortainerBodyMode,
	type PortainerConnectionTestResult,
	type PortainerContainerOverviewRow,
	type PortainerDiskUsageSummary,
	type PortainerEndpointSummary,
	type PortainerEnvironmentSummary,
	type PortainerHealthStatus,
	type PortainerOverview,
	type PortainerRequestCall,
	type PortainerRequestOutcome,
	type PortainerShellFamily,
	type PortainerSingleResponse,
	type PortainerStackSummary,
	type PortainerWorkflowCall,
	type PortainerWorkflowName,
	type PortainerWorkflowResult,
} from "./contract.ts";

import {
	containsEnvironmentPreview,
	DIAGNOSTIC_COMPOSE_HEADER,
	environmentNames,
	publicEnvironmentView,
	publicRawBody,
	STACK_FILE_OMITTED,
} from "./env-response.server.ts";

export const DEFAULT_PORTAINER_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_PORTAINER_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Aggregate cap on serialized response bodies retained by one raw-request batch. */
export const MAX_PORTAINER_BATCH_AGGREGATE_BYTES = 32 * 1024 * 1024;
/** Overall wall-clock deadline for one raw-request batch, including pauses and retries. */
export const MAX_PORTAINER_BATCH_DEADLINE_MS = 300_000;
/** Cap on any single retry wait, however large retry_delay_ms/backoff would make it. */
export const MAX_PORTAINER_RETRY_WAIT_MS = 30_000;
export const MAX_PORTAINER_QUERY_BYTES = 16 * 1024;
export const MAX_PORTAINER_BODY_BYTES = 1024 * 1024;

const RETRIABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

class PortainerRequestError extends Error {
	readonly retriable: boolean;
	readonly status: number | undefined;

	constructor(message: string, retriable: boolean, status?: number) {
		super(message);
		this.retriable = retriable;
		this.status = status;
	}
}

export interface PortainerAuthConfig {
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly allowInsecureTls: boolean;
	readonly readOnly?: boolean;
	readonly allowDestructive?: boolean;
	/** Approve and start transport in the same saved connection queue turn. */
	readonly dispatch?: SavedConnectionDispatch;
}

export interface PortainerLowLevelRequest extends OutboundHttpRequest {
	readonly method: PortainerApiMethod;
	readonly acceptNotModified?: boolean;
}

export interface PortainerLowLevelResponse {
	readonly status: number;
	readonly bodyText: string;
	readonly bodyBytes?: Uint8Array;
}

export type PortainerHttpTransport = (req: PortainerLowLevelRequest) => Promise<PortainerLowLevelResponse>;

export {
	DraftProbePolicyError,
	isPublicDraftAddress as isPublicPortainerAddress,
} from "../../shared/outbound-http/draft.server.ts";

const DRAFT_POLICY_MESSAGE =
	"portainer: testDraft only probes public hosts; save the endpoint first and use Test connection for private, local, or single-label hosts";

/** Refuse a draft-probe target outside the public host policy. */
export function assertPublicPortainerHost(baseUrl: string): void {
	assertPublicDraftHost(new URL(normalizePortainerBaseUrl(baseUrl)), DRAFT_POLICY_MESSAGE);
}

interface RequestOptions {
	readonly signal?: AbortSignal;
	readonly transport?: PortainerHttpTransport;
	readonly requirePublicAddress?: boolean;
	readonly draftPin?: DraftAddressPin;
	readonly resolveDraftDns?: DraftDnsLookup;
	readonly check?: () => void;
	readonly onDispatch?: () => void;
}

/** Bound a caller-supplied query/body object by serialized size (and reject unserializable nesting). */
export function assertPortainerJsonBounds(value: unknown, label: string, maxBytes: number): void {
	if (value === undefined) return;
	let serialized: string | undefined;
	try {
		serialized = typeof value === "string" ? value : JSON.stringify(value);
	} catch {
		throw invalid("args", `portainer: ${label} is not serializable JSON within bounded nesting`);
	}
	if (serialized !== undefined && Buffer.byteLength(serialized, "utf8") > maxBytes) {
		throw invalid("args", `portainer: ${label} exceeds ${maxBytes} bytes serialized`);
	}
}

function portainerSuccessStatus(status: number, acceptNotModified = false): boolean {
	return (status >= 200 && status < 300) || (status === 304 && acceptNotModified);
}

async function nodeHttpTransport(req: PortainerLowLevelRequest): Promise<PortainerLowLevelResponse> {
	const { status, bytes } = await sendNodeHttp(req, {
		accepts: (status) => portainerSuccessStatus(status, req.acceptNotModified),
		maxBytes: MAX_PORTAINER_RESPONSE_BYTES,
		tooLarge: () =>
			new PortainerRequestError(`Portainer response exceeded ${MAX_PORTAINER_RESPONSE_BYTES} bytes.`, false),
		timedOut: () => new PortainerRequestError(`Portainer request timed out after ${req.timeoutMs}ms.`, true),
	});
	return { status, bodyText: bytes.toString("utf8"), bodyBytes: bytes };
}

let customTransport: PortainerHttpTransport | null = null;

export function setPortainerTransportForTests(transport: PortainerHttpTransport | null): void {
	customTransport = transport;
}

function isScalar(value: unknown): value is string | number | boolean {
	return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function appendSearchParam(search: URLSearchParams, key: string, value: unknown): void {
	if (value === undefined || value === null) return;
	if (Array.isArray(value)) {
		for (const item of value) appendSearchParam(search, key, item);
		return;
	}
	if (isScalar(value)) {
		search.append(key, String(value));
		return;
	}
	search.append(key, JSON.stringify(value));
}

function toSearchParams(record: unknown): URLSearchParams {
	const search = new URLSearchParams();
	if (!record || typeof record !== "object" || Array.isArray(record)) return search;
	for (const [key, value] of Object.entries(record as Record<string, unknown>)) {
		appendSearchParam(search, key, value);
	}
	return search;
}

function parseBodyText(text: string): JsonValue {
	const trimmed = text.trim();
	if (!trimmed) return null;
	try {
		return JSON.parse(trimmed) as JsonValue;
	} catch {
		return trimmed;
	}
}

export function decodeDockerMultiplexedBytes(bytes: Uint8Array): string {
	if (bytes.byteLength === 0) return "";
	const fallbackText = new TextDecoder().decode(bytes);
	if (bytes.byteLength < 8) return fallbackText;
	const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	let offset = 0;
	const chunks: Buffer[] = [];
	let parsedAnyFrame = false;

	while (offset + 8 <= buffer.length) {
		const streamType = buffer[offset]!;
		const frameLength = buffer.readUInt32BE(offset + 4);
		const frameStart = offset + 8;
		const frameEnd = frameStart + frameLength;
		if (![0, 1, 2, 3].includes(streamType) || frameEnd > buffer.length) {
			return fallbackText;
		}
		chunks.push(buffer.subarray(frameStart, frameEnd));
		parsedAnyFrame = true;
		offset = frameEnd;
	}

	if (!parsedAnyFrame || offset !== buffer.length) return fallbackText;
	return Buffer.concat(chunks).toString("utf8");
}

function makeSecretRedactor(config: PortainerAuthConfig): (text: string) => string {
	const apiKey = config.apiKey.trim();
	if (!apiKey) return (text) => text;
	const variants = new Set<string>();
	for (const value of [`X-API-Key: ${apiKey}`, `X-API-Key=${apiKey}`, apiKey]) {
		variants.add(value);
		variants.add(encodeURIComponent(value));
		variants.add(new URLSearchParams([["", value]]).toString().slice(1));
		variants.add(JSON.stringify(value).slice(1, -1));
	}
	const ordered = [...variants].sort((a, b) => b.length - a.length);
	return (text) => ordered.reduce((out, variant) => out.replaceAll(variant, "[REDACTED]"), text);
}

/** Diagnostic for an expected overview read failure, never a guard refusal or raw response body. */
export function overviewFailureMessage(config: PortainerAuthConfig, error: unknown): string | undefined {
	return error instanceof PortainerRequestError ? makeSecretRedactor(config)(error.message) : undefined;
}

type ResponsePurpose = "public-response" | "stack-list" | "stack-file" | "container-inspect";

/** Retain only the exact server-to-server deployment fields that the client reads later. */
function deploymentFields(value: JsonValue, purpose: ResponsePurpose | undefined): WeakMap<object, string> | undefined {
	if (!purpose || purpose === "public-response" || value === null || typeof value !== "object") return undefined;
	const fields = new WeakMap<object, string>();
	if (purpose === "stack-list" && Array.isArray(value)) {
		for (const stack of value) {
			if (stack !== null && typeof stack === "object" && !Array.isArray(stack)) fields.set(stack, "Env");
		}
	} else if (purpose === "stack-file") {
		fields.set(value, "StackFileContent");
	} else if (purpose === "container-inspect" && !Array.isArray(value)) {
		const config = value.Config;
		if (config !== null && typeof config === "object" && !Array.isArray(config)) fields.set(config, "Env");
	}
	return fields;
}

function redactJson(
	value: JsonValue,
	redact: (text: string) => string,
	preserved?: WeakMap<object, string>,
): JsonValue {
	if (typeof value === "string") return redact(value);
	if (value === null || typeof value !== "object") return value;
	const stack: object[] = [value];
	while (stack.length > 0) {
		const record = stack.pop()! as Record<string, JsonValue>;
		for (const [key, child] of Object.entries(record)) {
			if (preserved?.get(record) === key) continue;
			const nextKey = Array.isArray(record) ? key : redact(key);
			if (child !== null && typeof child === "object") stack.push(child);
			const nextChild = typeof child === "string" ? redact(child) : child;
			if (nextKey === key && nextChild === child) continue;
			if (nextKey !== key) delete record[key];
			Object.defineProperty(record, nextKey, {
				value: nextChild,
				writable: true,
				enumerable: true,
				configurable: true,
			});
		}
	}
	return value;
}

function assertRawRequestAllowed(config: PortainerAuthConfig, method: PortainerApiMethod): void {
	if (method === "GET") return;
	if (config.readOnly !== false) {
		throw invalid("args", "portainer: endpoint is in read-only mode", {
			message: messages.message("readOnlyBlocked"),
		});
	}
	if (config.allowDestructive !== true) {
		throw invalid("args", "portainer: raw non-GET requests require allowDestructive", {
			message: messages.message("rawMutationBlocked"),
		});
	}
}

export interface PortainerApiRequestInput {
	readonly method: PortainerApiMethod;
	readonly path: string;
	readonly query?: unknown;
	readonly body?: unknown;
	readonly bodyMode?: PortainerBodyMode;
	readonly accept?: string;
	readonly timeoutMs?: number;
}

interface InternalPortainerResponse extends PortainerSingleResponse {
	readonly rawBytes: Uint8Array;
}

interface PreparedRequest {
	readonly path: string;
	readonly subPath: string;
	readonly request: PortainerLowLevelRequest;
}

function prepareRequest(config: PortainerAuthConfig, request: PortainerApiRequestInput): PreparedRequest {
	assertPortainerJsonBounds(request.query, "query", MAX_PORTAINER_QUERY_BYTES);
	assertPortainerJsonBounds(request.body, "body", MAX_PORTAINER_BODY_BYTES);
	if (config.readOnly !== false && request.method !== "GET") {
		throw invalid("args", "portainer: endpoint is in read-only mode", {
			message: messages.message("readOnlyBlocked"),
		});
	}

	const baseUrl = new URL(normalizePortainerBaseUrl(config.baseUrl));
	const subPath = normalizePortainerApiPath(request.path);
	const canonicalPath = formatCanonicalPortainerApiPath(subPath);
	const url = new URL(subPath === "/" ? baseUrl.href : `${baseUrl.href}${subPath}`);
	if (
		url.origin !== baseUrl.origin ||
		(url.pathname !== baseUrl.pathname && !url.pathname.startsWith(`${baseUrl.pathname}/`))
	) {
		throw invalid("args", "Portainer API path must stay under the configured /api endpoint.");
	}
	const encodedQuery = toSearchParams(request.query).toString();
	if (Buffer.byteLength(encodedQuery) > MAX_PORTAINER_QUERY_BYTES) {
		throw invalid("args", `portainer: encoded query exceeds ${MAX_PORTAINER_QUERY_BYTES} bytes`);
	}
	url.search = encodedQuery;
	const timeoutMs = Math.min(
		120_000,
		Math.max(250, Math.trunc(request.timeoutMs ?? DEFAULT_PORTAINER_REQUEST_TIMEOUT_MS)),
	);

	const headers: Record<string, string> = {
		"X-API-Key": config.apiKey.trim(),
		Accept: request.accept ?? "application/json",
	};

	let encodedBody: string | undefined;
	if (request.body !== undefined) {
		if (request.bodyMode === "text") {
			headers["Content-Type"] = "text/plain; charset=utf-8";
			encodedBody = typeof request.body === "string" ? request.body : String(request.body);
		} else {
			headers["Content-Type"] = "application/json";
			encodedBody = JSON.stringify(request.body);
		}
	}

	if (encodedBody !== undefined && Buffer.byteLength(encodedBody) > MAX_PORTAINER_BODY_BYTES) {
		throw invalid("args", `portainer: encoded body exceeds ${MAX_PORTAINER_BODY_BYTES} bytes`);
	}
	return {
		path: canonicalPath,
		subPath,
		request: {
			method: request.method,
			url: url.href,
			headers,
			...(encodedBody !== undefined ? { body: encodedBody } : {}),
			allowInsecureTls: config.allowInsecureTls,
			timeoutMs,
			// Docker Engine start and stop return 304 when the requested state already holds.
			acceptNotModified:
				request.method === "POST" &&
				/^\/api\/endpoints\/\d+\/docker\/containers\/[^/]+\/(start|stop)$/.test(canonicalPath),
		},
	};
}

async function dispatchRequest(
	config: PortainerAuthConfig,
	prepared: PreparedRequest,
	options?: RequestOptions,
	purpose?: ResponsePurpose,
): Promise<InternalPortainerResponse> {
	options?.check?.();
	options?.signal?.throwIfAborted();
	const { request } = prepared;
	const transport = options?.transport ?? customTransport ?? nodeHttpTransport;
	// Probes supply one pin shared by all reads. A standalone guarded call owns its own pin.
	const scope =
		options?.requirePublicAddress && !options.draftPin
			? outboundLifetime(options.signal, { ms: request.timeoutMs, message: "Draft probe deadline exceeded." })
			: undefined;
	const signal = scope?.signal ?? options?.signal;
	try {
		const draftPin =
			options?.draftPin ??
			(scope
				? await prepareDraftPin(new URL(request.url), DRAFT_POLICY_MESSAGE, signal, options?.resolveDraftDns)
				: undefined);
		const start = () => {
			// Check again inside the gate: the approval may have waited for an edit or a record read.
			options?.check?.();
			scope?.check();
			signal?.throwIfAborted();
			options?.onDispatch?.();
			return sendPreparedRequest(config, prepared, transport, signal, draftPin, purpose);
		};
		const response = await untilAborted(signal, () => (config.dispatch ? config.dispatch(start) : start()));
		scope?.check();
		options?.check?.();
		signal?.throwIfAborted();
		return response;
	} finally {
		scope?.close();
	}
}

async function sendPreparedRequest(
	config: PortainerAuthConfig,
	{ request, path, subPath }: PreparedRequest,
	transport: PortainerHttpTransport,
	signal: AbortSignal | undefined,
	draftPin: DraftAddressPin | undefined,
	purpose?: ResponsePurpose,
): Promise<InternalPortainerResponse> {
	let rawRes: PortainerLowLevelResponse;
	try {
		rawRes = await untilAborted(signal, () => transport({ ...request, signal, draftPin }));
	} catch (err) {
		signal?.throwIfAborted();
		if (err instanceof PortainerRequestError) throw err;
		const code = (err as NodeJS.ErrnoException | null)?.code;
		if (
			typeof code === "string" &&
			/^(?:CERT_|ERR_TLS_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|UNABLE_TO_GET_ISSUER_CERT_LOCALLY$)/.test(
				code,
			)
		) {
			throw new PortainerRequestError("Portainer TLS certificate verification failed.", false);
		}
		// Never expose raw transport messages, which may embed request URLs or proxy headers.
		throw new PortainerRequestError(
			"Portainer HTTP request failed before a response was received.",
			isTransientNetworkError(err),
		);
	}

	signal?.throwIfAborted();
	// Never forward redirects or error bodies, which may echo upstream credentials.
	if (!portainerSuccessStatus(rawRes.status, request.acceptNotModified)) {
		throw new PortainerRequestError(
			`Portainer API ${request.method} failed with HTTP ${rawRes.status}.`,
			RETRIABLE_HTTP_STATUSES.has(rawRes.status),
			rawRes.status,
		);
	}

	const redact = makeSecretRedactor(config);
	const rawBytes = rawRes.bodyBytes ?? new TextEncoder().encode(rawRes.bodyText);
	const decoded = parseBodyText(rawRes.bodyText);
	const body = purpose === "public-response" ? publicRawBody(subPath, decoded) : decoded;
	return {
		status: rawRes.status,
		method: request.method,
		path: redact(path),
		body: redactJson(body, redact, deploymentFields(body, purpose)),
		rawBytes,
	};
}

async function requestPortainerApiInternal(
	config: PortainerAuthConfig,
	request: PortainerApiRequestInput,
	options?: RequestOptions,
	purpose?: ResponsePurpose,
): Promise<InternalPortainerResponse> {
	options?.signal?.throwIfAborted();
	return dispatchRequest(config, prepareRequest(config, request), options, purpose);
}

function withoutWireBytes({ rawBytes: _rawBytes, ...response }: InternalPortainerResponse): PortainerSingleResponse {
	return response;
}

export async function requestPortainerApi(
	config: PortainerAuthConfig,
	request: PortainerApiRequestInput,
	options?: RequestOptions,
): Promise<PortainerSingleResponse> {
	return withoutWireBytes(await requestPortainerApiInternal(config, request, options, "public-response"));
}

function assertNotDiagnosticConfig(value: JsonValue | undefined): void {
	if (containsEnvironmentPreview(value)) {
		throw invalid("args", "A Portainer diagnostic export is not deployable. Supply the original configuration.");
	}
}

export async function executePortainerRequestCall(
	config: PortainerAuthConfig,
	call: PortainerRequestCall,
	options?: RequestOptions,
): Promise<PortainerRequestOutcome> {
	options?.signal?.throwIfAborted();
	const batchItems = call.requests ?? [];
	if (batchItems.length > 0) {
		if (batchItems.length > 25) throw invalid("args", "Portainer batches are limited to 25 requests.");
		const redact = makeSecretRedactor(config);
		// Prepare and check the whole batch before the first dispatch, regardless of fail_fast.
		const items = batchItems.map((item) => {
			const method = item.method ?? "GET";
			assertRawRequestAllowed(config, method);
			if (method !== "GET") assertNotDiagnosticConfig(item.body);
			const prepared = prepareRequest(config, {
				method,
				path: item.path,
				query: item.query,
				body: item.body,
				bodyMode: item.body_mode,
				timeoutMs: call.timeout_ms,
			});
			return {
				prepared,
				method,
				path: redact(prepared.path),
				label: item.label?.trim() ? redact(item.label.trim()) : null,
			};
		});
		return runOutboundBatch(items, {
			service: "Portainer",
			signal: options?.signal,
			limits: {
				deadlineMs: MAX_PORTAINER_BATCH_DEADLINE_MS,
				aggregateBytes: MAX_PORTAINER_BATCH_AGGREGATE_BYTES,
				maxWaitMs: MAX_PORTAINER_RETRY_WAIT_MS,
			},
			pauseMs: Math.min(MAX_PORTAINER_RETRY_WAIT_MS, Math.max(0, Math.trunc(call.pause_ms ?? 0))),
			throttleMs: Math.min(MAX_PORTAINER_RETRY_WAIT_MS, Math.max(0, Math.trunc(call.throttle_ms ?? 250))),
			retries: Math.max(0, Math.min(5, Math.trunc(call.retries ?? 2))),
			retryDelayMs: Math.min(MAX_PORTAINER_RETRY_WAIT_MS, Math.max(0, Math.trunc(call.retry_delay_ms ?? 1_000))),
			backoffFactor: Math.min(10, Math.max(1, call.retry_backoff_factor ?? 2)),
			failFast: call.fail_fast !== false,
			dispatch: async (item, attempt) =>
				withoutWireBytes(
					await dispatchRequest(config, item.prepared, { ...options, ...attempt }, "public-response"),
				),
			describeError: (error) => (error instanceof PortainerRequestError ? error : undefined),
		});
	}

	if (!call.path?.trim()) {
		throw invalid("args", "Provide `path` for a single Portainer API request or `requests` for a batch.");
	}
	const method = call.method ?? "GET";
	assertRawRequestAllowed(config, method);
	if (method !== "GET") assertNotDiagnosticConfig(call.body);
	const response = await requestPortainerApi(
		config,
		{
			method,
			path: call.path,
			query: call.query,
			body: call.body,
			bodyMode: call.body_mode,
			timeoutMs: call.timeout_ms,
		},
		options,
	);
	return { mode: "single", ok: true, response };
}

// ── Live Overview & Connection Probe ─────────────────────────────────────────

type JsonRecord = Record<string, unknown>;

function asObjectRecord(value: unknown): JsonRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonRecord) } : {};
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function toNonNegInt(value: unknown): number {
	const num = typeof value === "number" ? value : Number(value);
	return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

function toNullableNonNegInt(value: unknown): number | null {
	if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
	const num = typeof value === "number" ? value : Number(value);
	return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : null;
}

function requireEnvironmentList(body: JsonValue): JsonValue[] {
	if (!Array.isArray(body)) throw new PortainerRequestError("Portainer did not return an environment list.", false);
	return body;
}

function parseEnvironmentSummaries(rawEndpoints: unknown): PortainerEnvironmentSummary[] {
	if (!Array.isArray(rawEndpoints)) return [];
	const rows: PortainerEnvironmentSummary[] = [];
	for (const item of rawEndpoints) {
		const rec = asObjectRecord(item);
		const id = toNonNegInt(rec.Id);
		if (id <= 0) continue;
		const name = typeof rec.Name === "string" && rec.Name.trim() ? rec.Name.trim() : `env-${id}`;
		const rawStatus = Number(rec.Status);
		const status: "online" | "offline" | "unknown" =
			rawStatus === 1 ? "online" : rawStatus === 2 ? "offline" : "unknown";
		const url = typeof rec.URL === "string" && rec.URL.trim() ? rec.URL.trim() : null;
		const snapshots = Array.isArray(rec.Snapshots) ? rec.Snapshots : [];
		const snap = snapshots.length > 0 ? asObjectRecord(snapshots[0]) : {};
		const dockerSnapshotRaw = asObjectRecord(snap.DockerSnapshotRaw);
		const rawInfo = asObjectRecord(dockerSnapshotRaw.Info);

		const dockerVersion =
			typeof snap.DockerVersion === "string" && snap.DockerVersion.trim()
				? snap.DockerVersion.trim()
				: typeof rawInfo.ServerVersion === "string" && rawInfo.ServerVersion.trim()
					? rawInfo.ServerVersion.trim()
					: null;
		const totalCpu = toNullableNonNegInt(snap.TotalCPU ?? rawInfo.NCPU);
		const totalMemBytes = toNullableNonNegInt(snap.TotalMemory ?? rawInfo.MemTotal);
		// Portainer snapshot Time (when supplied) is Unix seconds, unlike overview.checkedAt.
		const time = toNullableNonNegInt(snap.Time);
		const snapshotAt = time && time < 8.64e12 ? time * 1000 : undefined;
		const running = toNullableNonNegInt(snap.RunningContainerCount);
		const stopped = toNullableNonNegInt(snap.StoppedContainerCount);

		rows.push({
			id,
			name,
			status,
			url,
			dockerVersion,
			...(snapshotAt ? { snapshotAt } : {}),
			totalCpu,
			totalMemBytes,
			containerCountsKnown: running !== null && stopped !== null,
			runningContainerCount: running ?? 0,
			stoppedContainerCount: stopped ?? 0,
			healthyContainerCount: toNonNegInt(snap.HealthyContainerCount),
			unhealthyContainerCount: toNonNegInt(snap.UnhealthyContainerCount),
			stackCount: toNonNegInt(snap.StackCount),
			imageCount: toNonNegInt(snap.ImageCount),
			volumeCount: toNonNegInt(snap.VolumeCount),
		});
	}
	return rows.sort((a, b) => a.id - b.id);
}

function parseStackSummaries(rawStacks: unknown): PortainerStackSummary[] {
	if (!Array.isArray(rawStacks)) return [];
	const rows: PortainerStackSummary[] = [];
	for (const item of rawStacks) {
		const rec = asObjectRecord(item);
		const id = toNonNegInt(rec.Id);
		if (id <= 0) continue;
		const name = typeof rec.Name === "string" && rec.Name.trim() ? rec.Name.trim() : `stack-${id}`;
		const endpointId = toNonNegInt(rec.EndpointId);
		const rawStatus = Number(rec.Status);
		const status: "active" | "inactive" | "unknown" =
			rawStatus === 1 ? "active" : rawStatus === 2 ? "inactive" : "unknown";
		const rawType = Number(rec.Type);
		const kind: "compose" | "swarm" | "kubernetes" | "unknown" =
			rawType === 2 ? "compose" : rawType === 1 ? "swarm" : rawType === 3 ? "kubernetes" : "unknown";
		rows.push({ id, name, endpointId, status, kind });
	}
	return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

function normalizeContainerName(name: string): string {
	return name.replace(/^\/+/, "").trim();
}

function normalizeLookupName(name: string): string {
	return normalizeContainerName(name).toLowerCase();
}

function formatPorts(ports: unknown): string {
	if (!Array.isArray(ports) || ports.length === 0) return "";
	const values = new Set<string>();
	for (const entry of ports) {
		const port = asObjectRecord(entry);
		const publicPort = port.PublicPort != null ? String(port.PublicPort) : "";
		const privatePort = port.PrivatePort != null ? String(port.PrivatePort) : "";
		const kind = port.Type != null ? String(port.Type) : "tcp";
		if (!privatePort) continue;
		if (publicPort) values.add(`${publicPort}->${privatePort}/${kind}`);
		else values.add(`${privatePort}/${kind}`);
	}
	return [...values].join(", ");
}

function extractComposeLabelStack(container: JsonRecord): string | null {
	const labels = asObjectRecord(container.Labels ?? asObjectRecord(container.Config).Labels);
	const project = labels["com.docker.compose.project"];
	return typeof project === "string" && project.trim() ? project.trim() : null;
}

function parseContainerOverviewRows(rawContainers: unknown): PortainerContainerOverviewRow[] {
	if (!Array.isArray(rawContainers)) return [];
	const rows: PortainerContainerOverviewRow[] = [];
	for (const entry of rawContainers) {
		const rec = asObjectRecord(entry);
		const id = typeof rec.Id === "string" ? rec.Id.trim() : "";
		if (!id) continue;
		const names = asStringArray(rec.Names);
		const name = normalizeContainerName(names[0] ?? id.slice(0, 12));
		rows.push({
			id,
			shortId: id.slice(0, 12),
			name,
			image: typeof rec.Image === "string" ? rec.Image : "",
			state: typeof rec.State === "string" ? rec.State.toLowerCase() : "unknown",
			status: typeof rec.Status === "string" ? rec.Status : "",
			ports: formatPorts(rec.Ports),
			stack: extractComposeLabelStack(rec),
		});
	}
	return rows.sort((a, b) => a.name.localeCompare(b.name));
}

function parseDiskUsageSummary(rawDf: unknown): PortainerDiskUsageSummary | null {
	const rec = asObjectRecord(rawDf);
	const sections = {
		images: { rows: rec.Images, size: (row: Record<string, unknown>) => row.Size },
		layers: { rows: rec.Containers, size: (row: Record<string, unknown>) => row.SizeRw },
		volumes: { rows: rec.Volumes, size: (row: Record<string, unknown>) => asObjectRecord(row.UsageData).Size },
		cache: { rows: rec.BuildCache, size: (row: Record<string, unknown>) => row.Size },
	};
	const unavailableCategories: (keyof typeof sections)[] = [];
	if (!Object.values(sections).some(({ rows }) => rows === null || Array.isArray(rows))) return null;
	const read = (key: keyof typeof sections) => {
		const { rows, size } = sections[key];
		const counts = Array.isArray(rows) ? rows.map((row) => toNullableNonNegInt(size(asObjectRecord(row)))) : [];
		if ((!Array.isArray(rows) && rows !== null) || counts.some((n) => n === null)) unavailableCategories.push(key);
		return { count: counts.length, bytes: counts.reduce<number>((total, current) => total + (current ?? 0), 0) };
	};
	const images = read("images");
	const layers = read("layers");
	const volumes = read("volumes");
	const cache = read("cache");
	return {
		imagesCount: images.count,
		imagesSizeBytes: images.bytes,
		containersSizeBytes: layers.bytes,
		volumesCount: volumes.count,
		volumesSizeBytes: volumes.bytes,
		buildCacheSizeBytes: cache.bytes,
		...(unavailableCategories.length ? { unavailableCategories } : {}),
	};
}

function summarizeHealthFromParts(
	checkedAt: number,
	portainerVersion: string | null,
	environments: readonly PortainerEnvironmentSummary[],
	stacks: readonly PortainerStackSummary[],
	liveContainers?: readonly PortainerContainerOverviewRow[],
	diskUsage?: PortainerDiskUsageSummary | null,
): PortainerHealthStatus {
	let snapContainers = 0;
	let snapRunning = 0;
	let snapImages = 0;
	let snapVolumes = 0;
	let snapStacks = 0;

	for (const env of environments) {
		snapContainers += env.runningContainerCount + env.stoppedContainerCount;
		snapRunning += env.runningContainerCount;
		snapImages += env.imageCount;
		snapVolumes += env.volumeCount;
		snapStacks += env.stackCount;
	}

	const containerCount =
		liveContainers && environments.length <= 1
			? liveContainers.length
			: Math.max(snapContainers, liveContainers?.length ?? 0);
	const runningContainerCount =
		liveContainers && environments.length <= 1
			? liveContainers.filter((c) => c.state === "running").length
			: Math.max(snapRunning, liveContainers ? liveContainers.filter((c) => c.state === "running").length : 0);

	return {
		state: "connected",
		checkedAt,
		portainerVersion,
		environmentCount: environments.length,
		onlineEnvironmentCount: environments.filter((e) => e.status === "online").length,
		stackCount: stacks.length > 0 ? stacks.length : snapStacks,
		activeStackCount: stacks.length > 0 ? stacks.filter((s) => s.status === "active").length : snapStacks,
		containerCount,
		runningContainerCount,
		imageCount: diskUsage ? Math.max(snapImages, diskUsage.imagesCount) : snapImages,
		volumeCount: diskUsage ? Math.max(snapVolumes, diskUsage.volumesCount) : snapVolumes,
		lastError: null,
	};
}

export async function probePortainerConnection(
	config: PortainerAuthConfig,
	options?: RequestOptions,
): Promise<{ readonly result: PortainerConnectionTestResult; readonly health: PortainerHealthStatus }> {
	const startedAt = Date.now();
	const scope = outboundLifetime(
		options?.signal,
		options?.requirePublicAddress ? { ms: 30_000, message: "Draft probe deadline exceeded." } : undefined,
	);
	try {
		const draftPin = options?.requirePublicAddress
			? await prepareDraftPin(
					new URL(normalizePortainerBaseUrl(config.baseUrl)),
					DRAFT_POLICY_MESSAGE,
					scope.signal,
					options.resolveDraftDns,
				)
			: undefined;
		const requestOptions = { ...options, signal: scope.signal, draftPin, check: scope.check };
		const optionalRead = () => {
			scope.check();
			return null;
		};
		const readAuth: PortainerAuthConfig = { ...config, readOnly: true, allowDestructive: false };
		const [statusRes, endpointsRes, stacksRes] = await Promise.all([
			requestPortainerApi(readAuth, { method: "GET", path: "/api/status", timeoutMs: 10_000 }, requestOptions).catch(
				optionalRead,
			),
			requestPortainerApi(readAuth, { method: "GET", path: "/api/endpoints", timeoutMs: 10_000 }, requestOptions),
			requestPortainerApi(readAuth, { method: "GET", path: "/api/stacks", timeoutMs: 10_000 }, requestOptions).catch(
				optionalRead,
			),
		]);

		scope.check();
		const checkedAt = Date.now();
		const latencyMs = Math.max(1, checkedAt - startedAt);
		const statusData = asObjectRecord(statusRes?.body);
		const portainerVersion =
			typeof statusData.Version === "string" && statusData.Version.trim() ? statusData.Version.trim() : null;
		const environments = parseEnvironmentSummaries(requireEnvironmentList(endpointsRes.body));
		const stacks = parseStackSummaries(stacksRes?.body);
		const health = summarizeHealthFromParts(checkedAt, portainerVersion, environments, stacks);
		scope.check();

		return {
			result: {
				ok: true,
				checkedAt,
				latencyMs,
				portainerVersion,
				environmentCount: health.environmentCount,
				onlineEnvironmentCount: health.onlineEnvironmentCount,
				stackCount: health.stackCount,
				containerCount: health.containerCount,
				error: null,
			},
			health,
		};
	} catch (err) {
		options?.signal?.throwIfAborted();
		if (err instanceof DraftProbePolicyError) throw err;
		const checkedAt = Date.now();
		const latencyMs = Math.max(1, checkedAt - startedAt);
		const redact = makeSecretRedactor(config);
		const error = redact(err instanceof Error ? err.message : String(err));
		return {
			result: {
				ok: false,
				checkedAt,
				latencyMs,
				portainerVersion: null,
				environmentCount: 0,
				onlineEnvironmentCount: 0,
				stackCount: 0,
				containerCount: 0,
				error,
			},
			health: {
				state: "error",
				checkedAt,
				portainerVersion: null,
				environmentCount: 0,
				onlineEnvironmentCount: 0,
				stackCount: 0,
				activeStackCount: 0,
				containerCount: 0,
				runningContainerCount: 0,
				imageCount: 0,
				volumeCount: 0,
				lastError: error,
			},
		};
	} finally {
		scope.close();
	}
}

export async function fetchPortainerOverview(
	config: PortainerAuthConfig,
	baseSummary: Omit<PortainerEndpointSummary, "status">,
	options?: {
		readonly environmentId?: number;
		readonly signal?: AbortSignal;
		readonly transport?: PortainerHttpTransport;
	},
): Promise<{ readonly overview: PortainerOverview; readonly health: PortainerHealthStatus }> {
	const readAuth: PortainerAuthConfig = { ...config, readOnly: true, allowDestructive: false };
	const [statusRes, endpointsRes, stacksRes] = await Promise.all([
		requestPortainerApi(readAuth, { method: "GET", path: "/api/status" }, options).catch(() => null),
		requestPortainerApi(readAuth, { method: "GET", path: "/api/endpoints" }, options),
		requestPortainerApi(readAuth, { method: "GET", path: "/api/stacks" }, options).catch(() => null),
	]);

	const statusData = asObjectRecord(statusRes?.body);
	const portainerVersion =
		typeof statusData.Version === "string" && statusData.Version.trim() ? statusData.Version.trim() : null;
	const environments = parseEnvironmentSummaries(requireEnvironmentList(endpointsRes.body));
	const allStacks = parseStackSummaries(stacksRes?.body);

	const selectedEnv =
		(options?.environmentId !== undefined ? environments.find((e) => e.id === options.environmentId) : undefined) ??
		environments.find((e) => e.status === "online") ??
		environments[0];

	const selectedEnvironmentId = selectedEnv?.id ?? null;
	const warnings: string[] = [];
	const stacksAvailable = Array.isArray(stacksRes?.body);
	if (!stacksAvailable) warnings.push("Stack inventory is unavailable.");
	let containers: PortainerContainerOverviewRow[] | undefined;
	let diskUsage: PortainerDiskUsageSummary | null = null;

	if (selectedEnv && selectedEnv.status !== "offline") {
		const [containersRes, dfRes] = await Promise.all([
			requestPortainerApi(
				readAuth,
				{
					method: "GET",
					path: `/api/endpoints/${selectedEnv.id}/docker/containers/json`,
					query: { all: 1 },
				},
				options,
			).catch(() => null),
			requestPortainerApi(
				readAuth,
				{
					method: "GET",
					path: `/api/endpoints/${selectedEnv.id}/docker/system/df`,
				},
				options,
			).catch(() => null),
		]);
		if (containersRes && Array.isArray(containersRes.body)) {
			containers = parseContainerOverviewRows(containersRes.body);
		} else {
			warnings.push("Container inventory is unavailable for this environment.");
		}
		diskUsage = parseDiskUsageSummary(dfRes?.body);
		if (diskUsage === null) warnings.push("Disk usage is unavailable for this environment.");
	} else if (selectedEnv) {
		warnings.push("This environment is offline. Live container inventory and disk usage are unavailable.");
	}
	options?.signal?.throwIfAborted();

	const health = summarizeHealthFromParts(
		Date.now(),
		portainerVersion,
		environments,
		allStacks,
		containers,
		diskUsage,
	);
	const visibleStacks =
		selectedEnvironmentId !== null
			? allStacks.filter((s) => s.endpointId === 0 || s.endpointId === selectedEnvironmentId)
			: allStacks;

	return {
		overview: {
			summary: {
				...baseSummary,
				status: health,
			},
			selectedEnvironmentId,
			environments,
			stacks: visibleStacks,
			containers: containers ?? [],
			diskUsage,
			availability: { stacks: stacksAvailable, containers: containers !== undefined },
			warnings,
		},
		health,
	};
}

// ── Curated Workflow Helpers & `PortainerClient` ─────────────────────────────

export type StackServiceMap = {
	readonly stackId: number;
	readonly stackName: string;
	readonly serviceNames: string[];
	readonly containerNames: string[];
};

export type PortainerContainerRow = {
	readonly id: string;
	readonly name: string;
	readonly image: string;
	readonly state: string;
	readonly status: string;
	readonly ports: string;
	readonly stack: string | null;
};

function requirePositiveInt(value: number | undefined, field: string, workflow: PortainerWorkflowName): number {
	if (value === undefined || !Number.isFinite(value) || value <= 0) {
		throw invalid("args", `Workflow ${workflow} requires positive integer \`${field}\`.`);
	}
	return Math.trunc(value);
}

function requireText(value: string | undefined, field: string, workflow: PortainerWorkflowName): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		throw invalid("args", `Workflow ${workflow} requires non-empty \`${field}\`.`);
	}
	return trimmed;
}

function requireStackFileContent(value: string | undefined, workflow: PortainerWorkflowName): string {
	if (value === undefined || !value.trim()) return requireText(value, "stack_file_content", workflow);
	assertNotDiagnosticConfig(value);
	return value;
}

function yamlQuote(value: string): string {
	return JSON.stringify(value);
}

function pushYamlList(lines: string[], title: string, values: readonly string[]): void {
	if (values.length === 0) return;
	lines.push(`    ${title}:`);
	for (const value of values) lines.push(`      - ${value}`);
}

function parseComposeMappings(content: string, stackId: number, stackName: string): StackServiceMap {
	const serviceNames: string[] = [];
	const containerNames: string[] = [];
	let inServices = false;
	let currentService: string | null = null;

	for (const line of content.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!inServices) {
			if (trimmed === "services:") inServices = true;
			continue;
		}
		if (!trimmed || trimmed.startsWith("#")) continue;
		if (/^[A-Za-z0-9_.-]+:\s*$/.test(line)) break;

		const serviceMatch = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line);
		if (serviceMatch) {
			currentService = serviceMatch[1]!;
			serviceNames.push(currentService);
			containerNames.push(currentService);
			continue;
		}
		if (!currentService) continue;

		const containerMatch = /^\s{4}container_name:\s*(.+?)\s*$/.exec(line);
		if (containerMatch) {
			const unquoted = containerMatch[1]!.replace(/^['"]|['"]$/g, "");
			const containerName = normalizeContainerName(unquoted);
			if (containerName && !containerNames.includes(containerName)) {
				containerNames.push(containerName);
			}
		}
	}

	return { stackId, stackName, serviceNames, containerNames };
}

function buildContainerComposeService(container: JsonRecord): string {
	const lines: string[] = [DIAGNOSTIC_COMPOSE_HEADER, "services:"];
	const rawName = typeof container.Name === "string" ? normalizeContainerName(container.Name) : "container";
	const serviceName = rawName.replace(/[^A-Za-z0-9_.-]+/g, "-") || "container";
	const cfg = asObjectRecord(container.Config);
	const hostCfg = asObjectRecord(container.HostConfig);
	const restartPolicy = asObjectRecord(hostCfg.RestartPolicy);

	const image = typeof cfg.Image === "string" ? cfg.Image : "";
	const hostname = typeof cfg.Hostname === "string" ? cfg.Hostname : "";
	const restart = typeof restartPolicy.Name === "string" ? restartPolicy.Name : "";
	const binds = asStringArray(hostCfg.Binds);
	const portBindings = asObjectRecord(hostCfg.PortBindings);

	lines.push(`  ${serviceName}:`);
	if (rawName) lines.push(`    container_name: ${rawName}`);
	if (hostname && hostname !== rawName && !/^[0-9a-f]{12,}$/i.test(hostname)) {
		lines.push(`    hostname: ${hostname}`);
	}
	if (image) lines.push(`    image: ${image}`);
	if (restart && restart !== "no") lines.push(`    restart: ${restart}`);

	const portLines: string[] = [];
	for (const [privatePort, rawBindings] of Object.entries(portBindings)) {
		const [containerPort = "", protocol = "tcp"] = privatePort.split("/");
		const suffix = protocol === "tcp" ? containerPort : `${containerPort}/${protocol}`;
		if (!Array.isArray(rawBindings) || rawBindings.length === 0) {
			portLines.push(yamlQuote(suffix));
			continue;
		}
		for (const rawBinding of rawBindings) {
			const binding = asObjectRecord(rawBinding);
			const hostPort = typeof binding.HostPort === "string" ? binding.HostPort : "";
			const hostIp = typeof binding.HostIp === "string" ? binding.HostIp : "";
			if (hostPort && hostIp && hostIp !== "0.0.0.0" && hostIp !== "::") {
				portLines.push(yamlQuote(`${hostIp}:${hostPort}:${suffix}`));
			} else if (hostPort) {
				portLines.push(yamlQuote(`${hostPort}:${suffix}`));
			} else {
				portLines.push(yamlQuote(suffix));
			}
		}
	}

	pushYamlList(lines, "ports", portLines);
	pushYamlList(
		lines,
		"volumes",
		binds.map((entry) => yamlQuote(entry)),
	);

	return `${lines.join("\n")}\n`;
}

/** Docker cleans POSIX mount targets before listing the resolved mounts. */
function upgradeMountTarget(value: unknown): string {
	if (typeof value !== "string" || !value.startsWith("/") || value.includes(":")) throw unresolvedUpgradeMounts();
	return posix.normalize(value).replace(/\/+$/, "") || "/";
}

function unresolvedUpgradeMounts(): Error {
	return invalid(
		"args",
		"Cannot verify the container's original mounts; no container was stopped. Review the mounts in Portainer.",
	);
}

/** Keep requested options and pin anonymous mount sources to the volumes Docker actually attached. */
function buildUpgradeMountConfig(container: JsonRecord): JsonRecord {
	const hostConfig = { ...asObjectRecord(container.HostConfig) };
	for (const key of ["Binds", "Mounts", "VolumesFrom"]) {
		if (hostConfig[key] != null && !Array.isArray(hostConfig[key])) throw unresolvedUpgradeMounts();
	}
	const inherits = asStringArray(hostConfig.VolumesFrom).length > 0;
	const mounted = new Map<string, JsonRecord>();
	for (const raw of Array.isArray(container.Mounts) ? container.Mounts : []) {
		const mount = asObjectRecord(raw);
		const target = upgradeMountTarget(mount.Destination);
		if (mounted.has(target)) throw unresolvedUpgradeMounts();
		mounted.set(target, mount);
	}
	const requested = new Set<string>();
	const claim = (value: unknown): JsonRecord | undefined => {
		const target = upgradeMountTarget(value);
		if (requested.has(target)) throw unresolvedUpgradeMounts();
		requested.add(target);
		return mounted.get(target);
	};
	const volumeName = (mount: JsonRecord | undefined) => {
		const name = mount?.Name;
		if (mount?.Type !== "volume" || typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) {
			throw unresolvedUpgradeMounts();
		}
		return name;
	};
	if (Array.isArray(hostConfig.Binds)) {
		hostConfig.Binds = hostConfig.Binds.map((value: unknown) => {
			if (typeof value !== "string") throw unresolvedUpgradeMounts();
			const [first, second, mode, ...rest] = value.split(":");
			if (!first || rest.length > 0) throw unresolvedUpgradeMounts();
			if (second?.startsWith("/")) {
				const mount = claim(second);
				if (mount?.Type === "volume" && volumeName(mount) !== first) throw unresolvedUpgradeMounts();
				return value;
			}
			if (mode !== undefined || (second !== undefined && !/^[a-zA-Z,]+$/.test(second))) {
				throw unresolvedUpgradeMounts();
			}
			return `${volumeName(claim(first))}:${value}`;
		});
	}
	for (const path of Object.keys(asObjectRecord(hostConfig.Tmpfs))) claim(path);
	const mounts = (Array.isArray(hostConfig.Mounts) ? hostConfig.Mounts : []).map((raw: unknown) => {
		const mount = asObjectRecord(raw);
		const attached = claim(mount.Target);
		if (mount.Type !== "volume") return mount;
		const name = volumeName(attached);
		if (mount.Source === undefined || mount.Source === "") return { ...mount, Source: name };
		if (mount.Source !== name) throw unresolvedUpgradeMounts();
		return mount;
	});
	for (const [target, mount] of [...mounted].sort(([a], [b]) => a.localeCompare(b))) {
		if (requested.has(target)) continue;
		// This can be inherited or anonymous. Do not create a competing mount. Verify the replacement before start.
		if (inherits) continue;
		// A non-volume without a corresponding request cannot be recreated with its original options.
		mounts.push({
			Type: "volume",
			Source: volumeName(mount),
			Target: target,
			...(mount.RW === false ? { ReadOnly: true } : {}),
		});
	}
	// A declared volume with no observed source could otherwise become a new empty volume.
	for (const path of Object.keys(asObjectRecord(asObjectRecord(container.Config).Volumes))) {
		if (!mounted.has(upgradeMountTarget(path))) throw unresolvedUpgradeMounts();
	}
	if (mounts.length > 0) hostConfig.Mounts = mounts;
	return hostConfig;
}

const UPGRADE_POLL_MS = 1_000;
/** How long a replacement without a health check has to stay up. */
const UPGRADE_SETTLE_SEC = 5;
const MAX_HEALTH_WAIT_SEC = 10 * 60;

/** How long Docker itself may take to call a container unhealthy. Docker counts in nanoseconds. */
function healthWaitSec(rawCheck: unknown): number {
	const check = asObjectRecord(rawCheck);
	const seconds = (value: unknown, fallback: number) =>
		typeof value === "number" && value > 0 ? value / 1_000_000_000 : fallback;
	const retries = typeof check.Retries === "number" && check.Retries > 0 ? check.Retries : 3;
	const longest = seconds(check.StartPeriod, 0) + retries * (seconds(check.Interval, 30) + seconds(check.Timeout, 30));
	return Math.min(MAX_HEALTH_WAIT_SEC, Math.ceil(longest) + 5);
}

function buildUpgradeNetworkingConfig(container: JsonRecord): JsonRecord | undefined {
	const networkSettings = asObjectRecord(container.NetworkSettings);
	const networks = asObjectRecord(networkSettings.Networks);
	const endpointsConfig: Record<string, unknown> = {};

	for (const [networkName, rawValue] of Object.entries(networks)) {
		const value = asObjectRecord(rawValue);
		const endpoint: JsonRecord = {};
		const aliases = asStringArray(value.Aliases);
		const links = asStringArray(value.Links);
		const ipam = asObjectRecord(value.IPAMConfig);
		const driverOpts = asObjectRecord(value.DriverOpts);

		if (Object.keys(ipam).length > 0) endpoint.IPAMConfig = ipam;
		if (aliases.length > 0) endpoint.Aliases = aliases;
		if (links.length > 0) endpoint.Links = links;
		if (typeof value.MacAddress === "string" && value.MacAddress.trim()) {
			endpoint.MacAddress = value.MacAddress.trim();
		}
		if (Object.keys(driverOpts).length > 0) endpoint.DriverOpts = driverOpts;
		if (typeof value.GwPriority === "number" && Number.isFinite(value.GwPriority)) {
			endpoint.GwPriority = value.GwPriority;
		}
		endpointsConfig[networkName] = endpoint;
	}

	return Object.keys(endpointsConfig).length > 0 ? { EndpointsConfig: endpointsConfig } : undefined;
}

function buildContainerCreateSpec(container: JsonRecord, targetImage: string): JsonRecord {
	const hostConfig = buildUpgradeMountConfig(container);
	const body: JsonRecord = { ...asObjectRecord(container.Config), Image: targetImage };
	if (Object.keys(hostConfig).length > 0) body.HostConfig = hostConfig;
	const networkingConfig = buildUpgradeNetworkingConfig(container);
	if (networkingConfig) body.NetworkingConfig = networkingConfig;
	return body;
}

/** Lock both identities: a second call may resolve the replacement under the original name mid-upgrade. */
const upgrading = new Set<string>();

function upgradeName(inspected: JsonRecord): string | undefined {
	const name = typeof inspected.Name === "string" ? normalizeContainerName(inspected.Name) : "";
	return /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) ? name : undefined;
}

function upgradeState(inspected: JsonRecord): "running" | "stopped" | "restarting" | "unknown" {
	const state = asObjectRecord(inspected.State);
	if (state.Paused !== false) return "unknown";
	if (state.Restarting === true || state.Status === "restarting") return "restarting";
	if (state.Restarting !== false) return "unknown";
	if (state.Running === true && state.Status === "running") return "running";
	if (state.Running === false && ["created", "exited", "dead"].includes(String(state.Status))) return "stopped";
	return "unknown";
}

function replacementFailure(inspected: JsonRecord): string | undefined {
	const runtime = upgradeState(inspected);
	const health = asObjectRecord(asObjectRecord(inspected.State).Health).Status;
	const restarts = inspected.RestartCount;
	if (runtime === "restarting" || (runtime === "running" && typeof restarts === "number" && restarts > 0)) {
		return "The replacement keeps restarting.";
	}
	if (runtime === "stopped") return "The replacement was not running after start.";
	if (runtime === "running" && health === "unhealthy") return "The replacement failed its health check.";
}

function upgradeRuntime(inspected: JsonRecord): unknown {
	const { StartedAt, FinishedAt, Status } = asObjectRecord(inspected.State);
	return [upgradeState(inspected), StartedAt, FinishedAt, Status, inspected.RestartCount];
}

function neverStarted(inspected: JsonRecord): boolean {
	const state = asObjectRecord(inspected.State);
	return (
		upgradeState(inspected) === "stopped" &&
		state.Status === "created" &&
		state.StartedAt === "0001-01-01T00:00:00Z" &&
		inspected.RestartCount === 0
	);
}

function definiteUpgradeRefusal(error: unknown): boolean {
	return error instanceof PortainerRequestError && (error.status === 400 || error.status === 409);
}

type UpgradeBudget = ReturnType<typeof outboundLifetime>;

function noHealthCheck(check: unknown): boolean {
	const test = asStringArray(asObjectRecord(check).Test);
	return check == null || test[0] === "NONE";
}

/** Compare the mounted sources and access mode, not the path Docker uses for its volume storage. */
function sameUpgradeMounts(previous: JsonRecord, replacement: JsonRecord): boolean {
	const list = (inspect: JsonRecord) => {
		if (!Array.isArray(inspect.Mounts)) return undefined;
		const mounts = new Map<string, readonly unknown[]>();
		for (const raw of inspect.Mounts) {
			const mount = asObjectRecord(raw);
			const target = upgradeMountTarget(mount.Destination);
			const source = mount.Type === "volume" ? mount.Name : mount.Source;
			if (
				mounts.has(target) ||
				typeof mount.Type !== "string" ||
				typeof mount.RW !== "boolean" ||
				((mount.Type === "volume" || mount.Type === "bind") && (typeof source !== "string" || !source))
			)
				return undefined;
			mounts.set(target, [mount.Type, source, mount.RW, mount.Propagation]);
		}
		return mounts;
	};
	const before = list(previous);
	const after = list(replacement);
	return (
		!!before &&
		!!after &&
		before.size === after.size &&
		[...before].every(([target, mount]) => isDeepStrictEqual(after.get(target), mount))
	);
}

function splitDockerImageReference(image: string): { readonly fromImage: string; readonly tag?: string } {
	const trimmed = image.trim();
	if (trimmed.includes("@")) {
		return { fromImage: trimmed };
	}
	const lastSlash = trimmed.lastIndexOf("/");
	const lastColon = trimmed.lastIndexOf(":");
	if (lastColon > lastSlash) {
		return {
			fromImage: trimmed.slice(0, lastColon),
			tag: trimmed.slice(lastColon + 1) || "latest",
		};
	}
	return { fromImage: trimmed, tag: "latest" };
}

function buildContainerExecCmd(shellFamily: PortainerShellFamily, command: string, args: readonly string[]): string[] {
	if (shellFamily === "direct") {
		return [command, ...args];
	}
	if (shellFamily === "powershell") {
		const psQuote = (v: string) => `'${v.replaceAll("'", "''")}'`;
		return ["powershell", "-NoProfile", "-Command", `& ${[command, ...args].map(psQuote).join(" ")}`];
	}
	const shQuote = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`;
	return ["sh", "-lc", `exec ${[command, ...args].map(shQuote).join(" ")}`];
}

export class PortainerClient {
	readonly #config: PortainerAuthConfig;
	readonly #options:
		| {
				readonly signal?: AbortSignal;
				readonly transport?: PortainerHttpTransport;
				readonly timeoutMs?: number;
				readonly upgradePollMs?: number;
				readonly upgradeNow?: () => number;
		  }
		| undefined;

	constructor(
		config: PortainerAuthConfig,
		options?: {
			readonly signal?: AbortSignal;
			readonly transport?: PortainerHttpTransport;
			readonly timeoutMs?: number;
			/** The pause between looks at an upgraded container; only tests shorten it. */
			readonly upgradePollMs?: number;
			readonly upgradeNow?: () => number;
		},
	) {
		this.#config = config;
		this.#options = options;
	}

	async #request(
		req: PortainerApiRequestInput,
		purpose?: Exclude<ResponsePurpose, "public-response">,
		signal = this.#options?.signal,
	): Promise<InternalPortainerResponse> {
		return requestPortainerApiInternal(
			this.#config,
			{ ...req, timeoutMs: req.timeoutMs ?? this.#options?.timeoutMs },
			{ ...this.#options, signal },
			purpose,
		);
	}

	async listEndpoints(): Promise<JsonRecord[]> {
		const res = await this.#request({ method: "GET", path: "/api/endpoints" });
		return requireEnvironmentList(res.body).map(asObjectRecord);
	}

	async getEndpoint(endpointId: number): Promise<JsonRecord> {
		const endpoints = await this.listEndpoints();
		const found = endpoints.find((entry) => Number(entry.Id) === endpointId);
		if (!found) throw invalid("args", `Portainer environment ${endpointId} was not found.`);
		return found;
	}

	async resolveEndpoint(input: { endpoint_id?: number; name?: string }): Promise<JsonRecord> {
		const endpoints = await this.listEndpoints();
		if (typeof input.endpoint_id === "number" && input.endpoint_id > 0) {
			const byId = endpoints.find((entry) => Number(entry.Id) === Math.trunc(input.endpoint_id!));
			if (byId) return byId;
		}
		const name = input.name ? normalizeLookupName(input.name) : "";
		if (name) {
			const byName = endpoints.find(
				(entry) =>
					normalizeLookupName(String(entry.Name ?? "")) === name ||
					normalizeLookupName(String(entry.URL ?? "")) === name,
			);
			if (byName) return byName;
		}
		throw invalid("args", "Portainer environment was not found.");
	}

	async pingEndpoint(endpointId: number): Promise<{ endpoint_id: number; ok: boolean; response: string }> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/_ping`,
			accept: "text/plain",
		});
		const text = typeof res.body === "string" ? res.body.trim() : JSON.stringify(res.body ?? "");
		return {
			endpoint_id: endpointId,
			ok: text.toUpperCase() === "OK",
			response: text,
		};
	}

	async getDockerInfo(endpointId: number): Promise<JsonRecord> {
		const res = await this.#request({ method: "GET", path: `/api/endpoints/${endpointId}/docker/info` });
		return asObjectRecord(res.body);
	}

	async getDockerVersion(endpointId: number): Promise<JsonRecord> {
		const res = await this.#request({ method: "GET", path: `/api/endpoints/${endpointId}/docker/version` });
		return asObjectRecord(res.body);
	}

	async getDockerSystemDf(endpointId: number): Promise<JsonRecord> {
		const res = await this.#request({ method: "GET", path: `/api/endpoints/${endpointId}/docker/system/df` });
		return asObjectRecord(res.body);
	}

	async listStacks(endpointId?: number): Promise<JsonRecord[]> {
		const res = await this.#request({ method: "GET", path: "/api/stacks" }, "stack-list");
		const stacks = Array.isArray(res.body) ? (res.body as JsonRecord[]) : [];
		if (!endpointId) return stacks;
		return stacks.filter((entry) => Number(entry.EndpointId) === endpointId);
	}

	async resolveStack(input: {
		endpoint_id?: number;
		stack_id?: number;
		stack_name?: string;
		name?: string;
	}): Promise<JsonRecord> {
		const stacks = await this.listStacks(input.endpoint_id);
		if (typeof input.stack_id === "number" && input.stack_id > 0) {
			const byId = stacks.find((entry) => Number(entry.Id) === Math.trunc(input.stack_id!));
			if (byId) return byId;
			throw invalid("args", "Compose stack ID was not found on the requested environment.");
		}
		const targetName = input.stack_name?.trim()
			? normalizeLookupName(input.stack_name)
			: input.name?.trim()
				? normalizeLookupName(input.name)
				: "";
		if (targetName) {
			const matches = stacks.filter((entry) => normalizeLookupName(String(entry.Name ?? "")) === targetName);
			if (matches.length > 1) throw invalid("args", "Stack name is ambiguous; pass an environment or stack ID.");
			if (matches[0]) return matches[0];
		}
		throw invalid("args", "Compose stack was not found.");
	}

	async getStackFile(stackId: number): Promise<string> {
		const res = await this.#request({ method: "GET", path: `/api/stacks/${stackId}/file` }, "stack-file");
		const body = asObjectRecord(res.body);
		const content = typeof body.StackFileContent === "string" ? body.StackFileContent : "";
		if (!content) {
			throw new Error(`Portainer stack ${stackId} returned no Compose file content.`);
		}
		return content;
	}

	async createStandaloneStack(endpointId: number, name: string, stackFileContent: string): Promise<JsonRecord> {
		const res = await this.#request({
			method: "POST",
			path: "/api/stacks/create/standalone/string",
			query: { endpointId },
			body: { Name: name, StackFileContent: stackFileContent, Env: [] },
			bodyMode: "json",
		});
		return asObjectRecord(res.body);
	}

	async updateStack(
		endpointId: number,
		stackId: number,
		stackFileContent: string,
		options?: { readonly pullImage?: boolean; readonly stack?: JsonRecord },
	): Promise<JsonRecord> {
		const stack = options?.stack ?? (await this.resolveStack({ endpoint_id: endpointId, stack_id: stackId }));
		// Portainer replaces the stack's environment on update. Preserve it when changing the file or pulling images.
		const env = stack.Env;
		if (env !== null && !Array.isArray(env)) {
			throw new Error("Portainer did not return the stack environment; update refused.");
		}
		const res = await this.#request({
			method: "PUT",
			path: `/api/stacks/${stackId}`,
			query: { endpointId },
			body: {
				stackFileContent,
				env: env ?? [],
				...(options?.pullImage ? { pullImage: true } : {}),
			},
			bodyMode: "json",
		});
		return asObjectRecord(res.body);
	}

	async deleteStack(endpointId: number, stackId: number): Promise<void> {
		await this.#request({
			method: "DELETE",
			path: `/api/stacks/${stackId}`,
			query: { endpointId },
		});
	}

	async listContainers(endpointId: number): Promise<JsonRecord[]> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/containers/json`,
			query: { all: 1 },
		});
		return Array.isArray(res.body) ? (res.body as JsonRecord[]) : [];
	}

	async inspectContainer(
		endpointId: number,
		containerId: string,
		budget?: { readonly signal: AbortSignal; readonly remainingMs: () => number },
	): Promise<JsonRecord> {
		const res = await this.#request(
			{
				method: "GET",
				path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/json`,
				...(budget
					? {
							timeoutMs: Math.min(
								budget.remainingMs(),
								this.#options?.timeoutMs ?? DEFAULT_PORTAINER_REQUEST_TIMEOUT_MS,
							),
						}
					: {}),
			},
			"container-inspect",
			budget?.signal,
		);
		return asObjectRecord(res.body);
	}

	async startContainer(endpointId: number, containerId: string): Promise<void> {
		await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/start`,
		});
	}

	async stopContainer(endpointId: number, containerId: string, timeoutSec?: number): Promise<void> {
		await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/stop`,
			...(typeof timeoutSec === "number" && timeoutSec > 0 ? { query: { t: Math.trunc(timeoutSec) } } : {}),
		});
	}

	async restartContainer(endpointId: number, containerId: string, timeoutSec?: number): Promise<void> {
		await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/restart`,
			...(typeof timeoutSec === "number" && timeoutSec > 0 ? { query: { t: Math.trunc(timeoutSec) } } : {}),
		});
	}

	async renameContainer(endpointId: number, containerId: string, name: string): Promise<void> {
		await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/rename`,
			query: { name },
		});
	}

	async createContainer(endpointId: number, name: string, body: JsonRecord): Promise<JsonRecord> {
		const res = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/containers/create`,
			query: { name },
			body,
			bodyMode: "json",
		});
		return asObjectRecord(res.body);
	}

	async getContainerLogs(
		endpointId: number,
		containerId: string,
		options?: { readonly tail?: number; readonly timestamps?: boolean },
	): Promise<string> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/logs`,
			query: {
				stdout: true,
				stderr: true,
				tail: typeof options?.tail === "number" && options.tail > 0 ? Math.trunc(options.tail) : 200,
				timestamps: options?.timestamps === true,
			},
			accept: "text/plain",
		});
		return decodeDockerMultiplexedBytes(res.rawBytes);
	}

	async getContainerMounts(endpointId: number, containerId: string): Promise<JsonRecord[]> {
		const payload = await this.inspectContainer(endpointId, containerId);
		return Array.isArray(payload.Mounts) ? (payload.Mounts as JsonRecord[]) : [];
	}

	async deleteContainer(
		endpointId: number,
		containerId: string,
		force: boolean,
		removeVolumes = force,
		signal?: AbortSignal,
	): Promise<void> {
		await this.#request(
			{
				method: "DELETE",
				path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}`,
				query: { force, v: removeVolumes },
			},
			undefined,
			signal,
		);
	}

	async execContainer(
		endpointId: number,
		containerId: string,
		input: {
			readonly command: string;
			readonly command_args?: readonly string[];
			readonly shell_family?: PortainerShellFamily;
		},
	): Promise<JsonRecord> {
		const cmd = buildContainerExecCmd(input.shell_family ?? "posix", input.command, input.command_args ?? []);
		const createRes = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/exec`,
			body: {
				AttachStdout: true,
				AttachStderr: true,
				Tty: false,
				Cmd: cmd,
			},
			bodyMode: "json",
		});
		const execId =
			typeof asObjectRecord(createRes.body).Id === "string" ? String(asObjectRecord(createRes.body).Id) : "";
		if (!execId) {
			throw new Error(`Portainer did not return an exec ID for container ${containerId}.`);
		}

		const startRes = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/exec/${encodeURIComponent(execId)}/start`,
			body: { Detach: false, Tty: false },
			bodyMode: "json",
			accept: "text/plain",
		});

		const inspectRes = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/exec/${encodeURIComponent(execId)}/json`,
		});

		return {
			exec_id: execId,
			output: decodeDockerMultiplexedBytes(startRes.rawBytes),
			inspect: inspectRes.body,
		};
	}

	async getStackServiceMaps(endpointId: number): Promise<StackServiceMap[]> {
		const stacks = await this.listStacks(endpointId);
		const mappings: StackServiceMap[] = [];
		for (const stack of stacks) {
			const stackId = Number(stack.Id);
			if (!Number.isFinite(stackId) || stackId <= 0) continue;
			const stackName = typeof stack.Name === "string" ? stack.Name : String(stackId);
			try {
				const content = await this.getStackFile(stackId);
				mappings.push(parseComposeMappings(content, stackId, stackName));
			} catch {
				// Skip stacks whose Compose file is unreadable under the caller's Portainer RBAC.
			}
		}
		return mappings;
	}

	async resolveContainer(
		endpointId: number,
		input: { readonly container_id?: string; readonly name?: string },
	): Promise<JsonRecord> {
		const id = input.container_id?.trim();
		const name = input.name?.trim();
		if (!id && !name) {
			throw invalid("args", "Container workflow requires `container_id` or `name`.");
		}

		const containers = await this.listContainers(endpointId);
		if (id) {
			const exact = containers.find((entry) => typeof entry.Id === "string" && entry.Id === id);
			if (exact) return exact;
			if (id.length < 12) {
				throw invalid("args", "Container ID prefixes must be at least 12 characters.");
			}
			const matches = containers.filter((entry) => typeof entry.Id === "string" && entry.Id.startsWith(id));
			if (matches.length === 1) return matches[0]!;
			if (matches.length > 1) {
				throw invalid("args", `Container ID prefix "${id}" is ambiguous on environment ${endpointId}.`);
			}
		}

		if (name) {
			const normalized = normalizeContainerName(name);
			const byName = containers.find((entry) =>
				asStringArray(entry.Names).some((candidate) => normalizeContainerName(candidate) === normalized),
			);
			if (byName) return byName;
		}

		throw invalid("args", `Container not found on environment ${endpointId}.`);
	}

	async listContainerRows(endpointId: number, unmanagedOnly: boolean): Promise<PortainerContainerRow[]> {
		const containers = await this.listContainers(endpointId);
		const mappings = await this.getStackServiceMaps(endpointId);
		const ownership = new Map<string, string>();
		for (const mapping of mappings) {
			for (const name of mapping.containerNames) {
				ownership.set(normalizeContainerName(name), mapping.stackName);
			}
		}

		const rows = containers.map((container) => {
			const names = asStringArray(container.Names);
			const name = normalizeContainerName(names[0] ?? String(container.Id ?? ""));
			const stack = extractComposeLabelStack(container) ?? ownership.get(name) ?? null;
			return {
				id: String(container.Id ?? ""),
				name,
				image: String(container.Image ?? ""),
				state: String(container.State ?? ""),
				status: String(container.Status ?? ""),
				ports: formatPorts(container.Ports),
				stack,
			};
		});

		return unmanagedOnly ? rows.filter((entry) => !entry.stack) : rows;
	}

	async buildContainerCompose(
		endpointId: number,
		input: { readonly container_id?: string; readonly name?: string },
	): Promise<{ id: string; compose: string; environmentNames: string[] }> {
		const container = await this.resolveContainer(endpointId, input);
		const id = typeof container.Id === "string" ? container.Id : "";
		if (!id) throw new Error(`Container on environment ${endpointId} has no ID.`);
		const inspected = await this.inspectContainer(endpointId, id);
		return {
			id,
			compose: buildContainerComposeService(inspected),
			environmentNames: environmentNames(asObjectRecord(inspected.Config).Env),
		};
	}

	async resolveContainerStack(
		endpointId: number,
		container: JsonRecord,
		inspected?: JsonRecord,
	): Promise<string | null> {
		const fromLabel = extractComposeLabelStack(container) ?? (inspected ? extractComposeLabelStack(inspected) : null);
		if (fromLabel) return fromLabel;

		const rawName =
			typeof inspected?.Name === "string"
				? normalizeContainerName(inspected.Name)
				: normalizeContainerName(asStringArray(container.Names)[0] ?? "");
		if (!rawName) return null;

		const mappings = await this.getStackServiceMaps(endpointId);
		for (const mapping of mappings) {
			if (mapping.containerNames.includes(rawName)) return mapping.stackName;
		}
		return null;
	}

	async #inspectUpgradeContainer(
		endpointId: number,
		containerId: string,
		name: string,
		budget?: { readonly signal: AbortSignal; readonly remainingMs: () => number },
	): Promise<JsonRecord> {
		const inspected = await this.inspectContainer(endpointId, containerId, budget);
		if (inspected.Id !== containerId || upgradeName(inspected) !== name) {
			throw new Error("Could not verify the expected container ID and name.");
		}
		return inspected;
	}

	async #replacementHealth(
		endpointId: number,
		id: string,
		name: string,
		check: unknown,
		budget: UpgradeBudget,
	): Promise<
		| { readonly status: "healthy" | "running"; readonly startedAt: string }
		| { readonly status: "starting" | "unknown" }
		| { readonly status: "failed"; readonly reason: string }
	> {
		let runningSince: { at: number; startedAt: string } | undefined;
		let pending: "starting" | "unknown" = "unknown";
		try {
			for (;;) {
				budget.check();
				let replacement: JsonRecord | undefined;
				try {
					replacement = await this.#inspectUpgradeContainer(endpointId, id, name, budget);
					budget.check();
				} catch (error) {
					budget.check();
					if (!(error instanceof PortainerRequestError && error.retriable)) throw error;
					pending = "unknown";
				}
				if (replacement) {
					const runtime = upgradeState(replacement);
					const state = asObjectRecord(replacement.State);
					const health = asObjectRecord(state.Health).Status;
					const restarts = replacement.RestartCount;
					const failure = replacementFailure(replacement);
					if (failure) return { status: "failed", reason: failure };
					if (
						runtime === "running" &&
						restarts === 0 &&
						typeof state.StartedAt === "string" &&
						Number.isFinite(Date.parse(state.StartedAt))
					) {
						if (health === "healthy") return { status: "healthy", startedAt: state.StartedAt };
						if (
							state.Health == null &&
							noHealthCheck(check) &&
							noHealthCheck(asObjectRecord(replacement.Config).Healthcheck)
						) {
							if (runningSince?.startedAt !== state.StartedAt)
								runningSince = { at: budget.now(), startedAt: state.StartedAt };
							if (budget.now() - runningSince.at >= UPGRADE_SETTLE_SEC * 1000)
								return { status: "running", startedAt: state.StartedAt };
						} else runningSince = undefined;
						pending = health === "starting" ? "starting" : "unknown";
					} else {
						runningSince = undefined;
						pending = "unknown";
					}
				} else runningSince = undefined;
				await delay(Math.min(this.#options?.upgradePollMs ?? UPGRADE_POLL_MS, budget.remainingMs()), undefined, {
					signal: budget.signal,
				});
			}
		} catch (error) {
			if (budget.deadlineExceeded() && !this.#options?.signal?.aborted) return { status: pending };
			throw error;
		}
	}

	async #upgradeNameVacant(endpointId: number, name: string, oldId: string, backupName: string): Promise<boolean> {
		const { body } = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/containers/json`,
			query: { all: 1 },
		});
		if (!Array.isArray(body)) return false;
		let backupFound = false;
		for (const raw of body) {
			const row = asObjectRecord(raw);
			const names = asStringArray(row.Names);
			if (!Array.isArray(row.Names) || names.length !== row.Names.length || names.length === 0) return false;
			if (names.some((candidate) => normalizeContainerName(candidate) === name)) return false;
			if (row.Id === oldId && names.some((candidate) => normalizeContainerName(candidate) === backupName)) {
				backupFound = true;
			}
		}
		return backupFound;
	}

	async upgradeContainer(
		endpointId: number,
		input: {
			readonly container_id?: string;
			readonly name?: string;
			readonly image?: string;
			readonly timeout_sec?: number;
			readonly force?: boolean;
		},
	): Promise<JsonRecord> {
		const container = await this.resolveContainer(endpointId, input);
		const oldId = typeof container.Id === "string" ? container.Id : "";
		if (!oldId || (input.container_id && !oldId.startsWith(input.container_id.trim()))) {
			throw invalid("args", "The original container has no verified ID for this request.");
		}
		if (extractComposeLabelStack(container)) {
			throw invalid("args", "This container belongs to a Compose stack; use stack.pull_and_update instead.");
		}
		const inspected = await this.inspectContainer(endpointId, oldId);
		const currentName = upgradeName(inspected);
		if (
			!currentName ||
			inspected.Id !== oldId ||
			(input.name && normalizeContainerName(input.name) !== currentName)
		) {
			throw invalid("args", "Could not verify the original container ID and name. Refresh before retrying.");
		}
		const address = [normalizePortainerBaseUrl(this.#config.baseUrl), endpointId];
		const locks = [JSON.stringify([...address, "id", oldId]), JSON.stringify([...address, "name", currentName])];
		if (locks.some((key) => upgrading.has(key)))
			throw invalid("args", "An upgrade of this container is already in progress.");
		for (const key of locks) upgrading.add(key);
		try {
			const labels = asObjectRecord(asObjectRecord(inspected.Config).Labels);
			if (
				Object.hasOwn(labels, "com.docker.swarm.service.name") ||
				(await this.resolveContainerStack(endpointId, container, inspected))
			) {
				throw invalid("args", "This container belongs to a stack; use stack.pull_and_update instead.");
			}
			if (asObjectRecord(inspected.HostConfig).AutoRemove !== false) {
				throw invalid("args", "Cannot upgrade without verifying AutoRemove is off. The original was not stopped.");
			}
			const originalState = upgradeState(inspected);
			if (originalState !== "running" && originalState !== "stopped") {
				throw invalid("args", "Cannot upgrade a paused, restarting or unverified original container.");
			}
			const wasRunning = originalState === "running";
			const image = asObjectRecord(inspected.Config).Image;
			const currentImage = requireText(
				typeof image === "string" ? image : undefined,
				"current image",
				"container.upgrade",
			);
			const targetImage = requireText(input.image ?? currentImage, "image", "container.upgrade");
			const body = buildContainerCreateSpec(inspected, targetImage);
			if (!sameUpgradeMounts(inspected, inspected)) throw unresolvedUpgradeMounts();
			if (Buffer.byteLength(JSON.stringify(body)) > MAX_PORTAINER_BODY_BYTES) {
				throw invalid(
					"args",
					"The replacement configuration exceeds the request size limit. No container was stopped.",
				);
			}
			await this.pullImage(endpointId, targetImage);
			const targetImageId = (await this.inspectImage(endpointId, targetImage)).Id;
			if (typeof targetImageId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(targetImageId)) {
				throw invalid("args", "Could not verify the pulled image ID. No container was stopped.");
			}
			const matchesImage = (candidate: JsonRecord) =>
				candidate.Image === targetImageId && asObjectRecord(candidate.Config).Image === targetImage;

			const now = await this.#inspectUpgradeContainer(endpointId, oldId, currentName);
			if (
				!isDeepStrictEqual(upgradeRuntime(inspected), upgradeRuntime(now)) ||
				now.Image !== inspected.Image ||
				!isDeepStrictEqual(now.Config, inspected.Config) ||
				!isDeepStrictEqual(now.HostConfig, inspected.HostConfig) ||
				!sameUpgradeMounts(inspected, now) ||
				!isDeepStrictEqual(body, buildContainerCreateSpec(now, targetImage))
			) {
				throw invalid("args", "The original container changed during the image pull. No container was stopped.");
			}

			const backupName = `${currentName}-backup-${randomUUID()}`;
			let stage = "stop_original";
			let newId: string | undefined;
			let health: "healthy" | "running" | "starting" | "unknown" | undefined;
			const outcome = (status: "upgraded" | "stopped" | "rolled_back" | "needs_review", detail?: string) => ({
				ok: status === "upgraded" || status === "stopped",
				outcome: status,
				stage,
				endpoint_id: endpointId,
				name: currentName,
				old_id: oldId,
				...(newId ? { new_id: newId } : {}),
				current_image: currentImage,
				target_image: targetImage,
				backup_name: backupName,
				...(health ? { health } : {}),
				previous_container_deleted: status === "upgraded",
				...(detail ? { detail } : {}),
			});
			const stoppedBackup = async (budget?: UpgradeBudget) => {
				const backup = await this.#inspectUpgradeContainer(endpointId, oldId, backupName, budget);
				if (upgradeState(backup) !== "stopped") throw new Error("The original backup is not verified stopped.");
			};
			const restoreOriginal = async (reason: string) => {
				stage = "restore_original_name";
				await stoppedBackup();
				await this.renameContainer(endpointId, oldId, currentName);
				const renamed = await this.#inspectUpgradeContainer(endpointId, oldId, currentName);
				if (upgradeState(renamed) !== "stopped") throw new Error("The original is not verified stopped.");
				if (wasRunning) {
					stage = "restart_original";
					await this.startContainer(endpointId, oldId);
					if (upgradeState(await this.#inspectUpgradeContainer(endpointId, oldId, currentName)) !== "running") {
						throw new Error("Could not verify that the original restarted.");
					}
				}
				return outcome("rolled_back", reason);
			};
			const rollback = async (
				replacementId: string,
				reason: string,
				stillFailed: (current: JsonRecord) => boolean,
			) => {
				stage = "verify_rollback_targets";
				await stoppedBackup();
				let replacement = await this.#inspectUpgradeContainer(endpointId, replacementId, currentName);
				if (!stillFailed(replacement))
					throw new Error("Could not confirm the replacement is still in the expected failed state.");
				const state = upgradeState(replacement);
				if (state === "running" || state === "restarting") {
					stage = "stop_replacement";
					await this.stopContainer(endpointId, replacementId, input.timeout_sec);
					replacement = await this.#inspectUpgradeContainer(endpointId, replacementId, currentName);
				}
				if (upgradeState(replacement) !== "stopped") throw new Error("The replacement is not verified stopped.");
				stage = "remove_replacement";
				await this.deleteContainer(endpointId, replacementId, false, false);
				try {
					await this.inspectContainer(endpointId, replacementId);
					throw new Error("The replacement still exists.");
				} catch (error) {
					if (!(error instanceof PortainerRequestError && error.status === 404)) throw error;
				}
				return await restoreOriginal(reason);
			};
			try {
				if (wasRunning) await this.stopContainer(endpointId, oldId, input.timeout_sec);
				const stopped = await this.#inspectUpgradeContainer(endpointId, oldId, currentName);
				if (upgradeState(stopped) !== "stopped") throw new Error("The original is not verified stopped.");
				stage = "name_backup";
				await this.renameContainer(endpointId, oldId, backupName);
				await stoppedBackup();

				stage = "create_replacement";
				let created: JsonRecord;
				try {
					created = await this.createContainer(endpointId, currentName, body);
				} catch (error) {
					if (!definiteUpgradeRefusal(error)) throw error;
					stage = "verify_name_after_create_refusal";
					if (!(await this.#upgradeNameVacant(endpointId, currentName, oldId, backupName))) throw error;
					return await restoreOriginal("Docker refused to create the replacement.");
				}
				if (
					typeof created.Id !== "string" ||
					!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(created.Id) ||
					created.Id === oldId
				) {
					throw new Error("Docker did not acknowledge a distinct replacement ID.");
				}
				const replacementId = created.Id;
				stage = "verify_replacement";
				const replacement = await this.#inspectUpgradeContainer(endpointId, replacementId, currentName);
				newId = replacementId;
				if (!neverStarted(replacement) || !matchesImage(replacement)) {
					throw new Error("Could not verify the stopped replacement and its image.");
				}
				if (!sameUpgradeMounts(inspected, replacement)) {
					return await rollback(
						newId,
						"The replacement did not mount the original sources; it was not started.",
						(fresh) => matchesImage(fresh) && neverStarted(fresh) && !sameUpgradeMounts(inspected, fresh),
					);
				}
				if (!wasRunning) return outcome("stopped", "The replacement and original backup were left stopped.");

				stage = "start_replacement";
				try {
					await this.startContainer(endpointId, newId);
				} catch (error) {
					if (!definiteUpgradeRefusal(error)) throw error;
					return await rollback(
						newId,
						"Docker refused to start the stopped replacement.",
						(fresh) => matchesImage(fresh) && neverStarted(fresh),
					);
				}
				stage = "check_replacement_health";
				const check = asObjectRecord(replacement.Config).Healthcheck;
				const budget = outboundLifetime(this.#options?.signal, {
					ms: (noHealthCheck(check) ? 15 : healthWaitSec(check)) * 1000,
					message: "Replacement health verification timed out.",
					...(this.#options?.upgradeNow ? { now: this.#options.upgradeNow } : {}),
				});
				try {
					const verified = await this.#replacementHealth(endpointId, newId, currentName, check, budget);
					if (verified.status === "failed") {
						return await rollback(
							newId,
							verified.reason,
							(fresh) => matchesImage(fresh) && replacementFailure(fresh) === verified.reason,
						);
					}
					if (!("startedAt" in verified)) {
						health = verified.status;
						return outcome("needs_review", "Replacement health was not verified. No container was removed.");
					}
					stage = "verify_before_removing_backup";
					budget.check();
					await stoppedBackup(budget);
					budget.check();
					const fresh = await this.#inspectUpgradeContainer(endpointId, newId, currentName, budget);
					budget.check();
					const state = asObjectRecord(fresh.State);
					const readinessMatches =
						verified.status === "healthy"
							? asObjectRecord(state.Health).Status === "healthy"
							: state.Health == null && noHealthCheck(asObjectRecord(fresh.Config).Healthcheck);
					if (
						!matchesImage(fresh) ||
						!sameUpgradeMounts(inspected, fresh) ||
						!readinessMatches ||
						upgradeState(fresh) !== "running" ||
						fresh.RestartCount !== 0 ||
						state.StartedAt !== verified.startedAt
					) {
						throw new Error("Replacement changed before backup removal.");
					}
					health = verified.status;
					stage = "remove_backup";
					await this.deleteContainer(endpointId, oldId, false, false, budget.signal);
					return outcome("upgraded");
				} finally {
					budget.close();
				}
			} catch {
				// Do not infer whether a failed or cancelled write took effect, and do not continue under another authority.
				this.#options?.signal?.throwIfAborted();
				return outcome(
					"needs_review",
					"Could not verify this stage. Automatic actions stopped; inspect the exact containers before retrying.",
				);
			}
		} finally {
			for (const key of locks) upgrading.delete(key);
		}
	}

	async upgradeManyContainers(
		endpointId: number,
		input: {
			readonly names: readonly string[];
			readonly image?: string;
			readonly timeout_sec?: number;
			readonly force?: boolean;
		},
	): Promise<JsonRecord> {
		const results: JsonRecord[] = [];
		let upgraded = 0;
		let failed = 0;
		let pending = 0;
		let stopped = 0;

		for (const rawName of new Set(input.names.map(normalizeContainerName))) {
			const name = normalizeContainerName(rawName);
			if (!name) continue;
			try {
				const result = await this.upgradeContainer(endpointId, {
					name,
					...(input.image !== undefined ? { image: input.image } : {}),
					...(input.timeout_sec !== undefined ? { timeout_sec: input.timeout_sec } : {}),
					...(input.force !== undefined ? { force: input.force } : {}),
				});
				results.push({ ...result, name });
				if (result.outcome === "upgraded") upgraded += 1;
				else if (result.outcome === "stopped") stopped += 1;
				else if (result.outcome === "needs_review") {
					pending += 1;
					break;
				} else failed += 1;
			} catch (err) {
				this.#options?.signal?.throwIfAborted();
				failed += 1;
				results.push({ name, ok: false, error: err instanceof Error ? err.message : "Upgrade refused." });
			}
		}

		return {
			endpoint_id: endpointId,
			total: results.length,
			upgraded,
			failed,
			pending,
			stopped,
			ok: failed === 0 && pending === 0,
			results,
		};
	}

	async listImages(endpointId: number): Promise<JsonRecord[]> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/images/json`,
			query: { all: 1 },
		});
		return Array.isArray(res.body) ? (res.body as JsonRecord[]) : [];
	}

	async inspectImage(endpointId: number, image: string): Promise<JsonRecord> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/images/${encodeURIComponent(image)}/json`,
		});
		return asObjectRecord(res.body);
	}

	async pullImage(endpointId: number, image: string): Promise<string> {
		const { fromImage, tag } = splitDockerImageReference(image);
		const res = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/images/create`,
			query: tag ? { fromImage, tag } : { fromImage },
			accept: "text/plain",
		});
		// Docker can return an HTTP 200 progress stream whose final event reports a pull failure.
		const output = typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? "");
		for (const line of output.split(/\r?\n/)) {
			const event = asObjectRecord(parseBodyText(line));
			if (event.error || event.errorDetail) throw new Error("Docker reported an image pull failure.");
		}
		return output;
	}

	async deleteImage(endpointId: number, image: string, force: boolean): Promise<JsonValue> {
		const res = await this.#request({
			method: "DELETE",
			path: `/api/endpoints/${endpointId}/docker/images/${encodeURIComponent(image)}`,
			...(force ? { query: { force: true } } : {}),
		});
		return res.body;
	}

	async checkImageUpdate(endpointId: number, image: string): Promise<JsonRecord> {
		const local = await this.inspectImage(endpointId, image);
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/distribution/${encodeURIComponent(image)}/json`,
		});
		const remote = asObjectRecord(res.body);
		const localDigests = asStringArray(local.RepoDigests);
		const descriptor = asObjectRecord(remote.Descriptor);
		const remoteDigest = typeof descriptor.digest === "string" ? descriptor.digest : null;
		const upToDate =
			Boolean(remoteDigest) &&
			localDigests.some((entry) => entry.endsWith(`@${remoteDigest}`) || entry.endsWith(remoteDigest!));
		return {
			image,
			local_id: typeof local.Id === "string" ? local.Id : null,
			local_repo_digests: localDigests,
			remote_digest: remoteDigest,
			up_to_date: upToDate,
			remote,
		};
	}

	async pruneImages(endpointId: number, allUnused: boolean): Promise<JsonValue> {
		const res = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/images/prune`,
			...(allUnused ? { query: { filters: { dangling: ["false"] } } } : {}),
		});
		return res.body;
	}

	async listNetworks(endpointId: number): Promise<JsonRecord[]> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/networks`,
		});
		return Array.isArray(res.body) ? (res.body as JsonRecord[]) : [];
	}

	async resolveNetwork(
		endpointId: number,
		input: { readonly network_id?: string; readonly name?: string },
	): Promise<JsonRecord> {
		const networkId = input.network_id?.trim() ?? "";
		const name = input.name?.trim() ? normalizeLookupName(input.name) : "";
		if (!networkId && !name) {
			throw invalid("args", "Network workflow requires `network_id` or `name`.");
		}
		const networks = await this.listNetworks(endpointId);
		if (networkId) {
			const exact = networks.find((entry) => entry.Id === networkId);
			if (exact) return exact;
			const matches = networks.filter((entry) => String(entry.Id ?? "").startsWith(networkId));
			if (matches.length > 1) throw invalid("args", "Docker network ID prefix is ambiguous; pass the full ID.");
			if (matches[0]) return matches[0];
			throw invalid("args", "Docker network ID was not found.");
		}
		if (name) {
			const names = networks.filter((entry) => normalizeLookupName(String(entry.Name ?? "")) === name);
			if (names.length > 1) throw invalid("args", "Docker network name is ambiguous; pass the full ID.");
			if (names[0]) return names[0];
		}
		throw invalid("args", `Docker network not found on environment ${endpointId}.`);
	}

	async inspectNetwork(endpointId: number, networkId: string): Promise<JsonRecord> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/networks/${encodeURIComponent(networkId)}`,
		});
		return asObjectRecord(res.body);
	}

	async createNetwork(endpointId: number, body: JsonRecord): Promise<JsonRecord> {
		const res = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/networks/create`,
			body,
			bodyMode: "json",
		});
		return asObjectRecord(res.body);
	}

	async deleteNetwork(endpointId: number, networkId: string): Promise<void> {
		await this.#request({
			method: "DELETE",
			path: `/api/endpoints/${endpointId}/docker/networks/${encodeURIComponent(networkId)}`,
		});
	}

	async listVolumes(endpointId: number): Promise<JsonRecord[]> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/volumes`,
		});
		const body = asObjectRecord(res.body);
		return Array.isArray(body.Volumes) ? (body.Volumes as JsonRecord[]) : [];
	}

	async inspectVolume(endpointId: number, volumeName: string): Promise<JsonRecord> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/volumes/${encodeURIComponent(volumeName)}`,
		});
		return asObjectRecord(res.body);
	}

	async createVolume(endpointId: number, body: JsonRecord): Promise<JsonRecord> {
		const res = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/volumes/create`,
			body,
			bodyMode: "json",
		});
		return asObjectRecord(res.body);
	}

	async deleteVolume(endpointId: number, volumeName: string, force: boolean): Promise<void> {
		await this.#request({
			method: "DELETE",
			path: `/api/endpoints/${endpointId}/docker/volumes/${encodeURIComponent(volumeName)}`,
			...(force ? { query: { force: true } } : {}),
		});
	}

	async pruneVolumes(endpointId: number): Promise<JsonValue> {
		const res = await this.#request({
			method: "POST",
			path: `/api/endpoints/${endpointId}/docker/volumes/prune`,
		});
		return res.body;
	}
}

function formatWorkflowSummary(workflow: PortainerWorkflowName, endpointId?: number): string {
	return endpointId !== undefined ? `Completed ${workflow} on environment ${endpointId}.` : `Completed ${workflow}.`;
}

export async function runPortainerWorkflow(
	config: PortainerAuthConfig,
	call: PortainerWorkflowCall,
	options?: {
		readonly signal?: AbortSignal;
		readonly transport?: PortainerHttpTransport;
		readonly requirePublicAddress?: boolean;
	},
): Promise<PortainerWorkflowResult> {
	const workflow = call.workflow;
	const spec = PORTAINER_WORKFLOW_CAPABILITIES[workflow];

	if (config.readOnly !== false && spec.mutating) {
		throw invalid("args", "portainer: endpoint is in read-only mode", {
			message: messages.message("readOnlyBlocked"),
		});
	}
	if (config.allowDestructive !== true && spec.destructive) {
		throw invalid("args", "portainer: destructive workflows disabled", {
			message: messages.message("destructiveBlocked"),
		});
	}
	if (
		(workflow === "container.upgrade" || workflow === "container.upgrade_many") &&
		call.force === true &&
		config.allowDestructive !== true
	) {
		throw invalid("args", "portainer: force container upgrade requires allowDestructive", {
			message: messages.message("destructiveBlocked"),
		});
	}

	const client = new PortainerClient(config, {
		...(options?.signal ? { signal: options.signal } : {}),
		...(options?.transport ? { transport: options.transport } : {}),
		...(call.timeout_ms !== undefined ? { timeoutMs: call.timeout_ms } : {}),
	});

	const redact = makeSecretRedactor(config);
	const finish = (result: unknown, endpointId?: number, summary?: string): PortainerWorkflowResult => ({
		workflow,
		...(endpointId !== undefined ? { endpointId } : {}),
		summary: summary ?? formatWorkflowSummary(workflow, endpointId),
		result: redactJson(publicEnvironmentView((result ?? null) as JsonValue), redact),
	});

	switch (workflow) {
		case "endpoint.list":
			return finish(await client.listEndpoints());

		case "endpoint.resolve": {
			const found = await client.resolveEndpoint({ endpoint_id: call.endpoint_id, name: call.name });
			const id = toNonNegInt(found.Id);
			return finish(found, id > 0 ? id : undefined);
		}

		case "endpoint.inspect": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.getEndpoint(endpointId), endpointId);
		}

		case "endpoint.ping": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.pingEndpoint(endpointId), endpointId);
		}

		case "endpoint.docker_info": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.getDockerInfo(endpointId), endpointId);
		}

		case "endpoint.docker_version": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.getDockerVersion(endpointId), endpointId);
		}

		case "endpoint.system_df": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.getDockerSystemDf(endpointId), endpointId);
		}

		case "stack.list":
			return finish(await client.listStacks(call.endpoint_id), call.endpoint_id);

		case "stack.resolve": {
			const stack = await client.resolveStack({
				endpoint_id: call.endpoint_id,
				stack_id: call.stack_id,
				stack_name: call.stack_name,
				name: call.name,
			});
			const envId = toNonNegInt(stack.EndpointId);
			return finish(stack, envId > 0 ? envId : call.endpoint_id);
		}

		case "stack.file": {
			const stack = await client.resolveStack({
				endpoint_id: call.endpoint_id,
				stack_id: call.stack_id,
				stack_name: call.stack_name,
				name: call.name,
			});
			const stackId = requirePositiveInt(toNonNegInt(stack.Id), "stack_id", workflow);
			const envId = toNonNegInt(stack.EndpointId);
			return finish(
				{ stack_id: stackId, content: null, reason: STACK_FILE_OMITTED },
				envId > 0 ? envId : call.endpoint_id,
			);
		}

		case "stack.create_standalone": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const name = requireText(call.stack_name, "stack_name", workflow);
			const content = requireStackFileContent(call.stack_file_content, workflow);
			return finish(await client.createStandaloneStack(endpointId, name, content), endpointId);
		}

		case "stack.update": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const stackId = requirePositiveInt(call.stack_id, "stack_id", workflow);
			const content = requireStackFileContent(call.stack_file_content, workflow);
			return finish(await client.updateStack(endpointId, stackId, content), endpointId);
		}

		case "stack.pull_and_update": {
			const stack = await client.resolveStack({
				endpoint_id: call.endpoint_id,
				stack_id: call.stack_id,
				stack_name: call.stack_name,
				name: call.name,
			});
			const endpointId = requirePositiveInt(toNonNegInt(stack.EndpointId), "endpoint_id", workflow);
			const stackId = requirePositiveInt(toNonNegInt(stack.Id), "stack_id", workflow);
			const content = await client.getStackFile(stackId);
			return finish(await client.updateStack(endpointId, stackId, content, { pullImage: true, stack }), endpointId);
		}

		case "stack.delete": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const stackId = requirePositiveInt(call.stack_id, "stack_id", workflow);
			await client.deleteStack(endpointId, stackId);
			return finish({ ok: true, endpoint_id: endpointId, stack_id: stackId }, endpointId);
		}

		case "container.list": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.listContainerRows(endpointId, call.unmanaged === true), endpointId);
		}

		case "container.resolve": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = typeof container.Id === "string" ? container.Id : "";
			const name = normalizeContainerName(asStringArray(container.Names)[0] ?? id);
			const stack = await client.resolveContainerStack(endpointId, container);
			return finish(
				{
					id,
					name,
					image: String(container.Image ?? ""),
					state: String(container.State ?? ""),
					status: String(container.Status ?? ""),
					stack,
				},
				endpointId,
			);
		}

		case "container.inspect": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			return finish(await client.inspectContainer(endpointId, id), endpointId);
		}

		case "container.compose": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.buildContainerCompose(endpointId, call), endpointId);
		}

		case "container.start": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			await client.startContainer(endpointId, id);
			const name = normalizeContainerName(asStringArray(container.Names)[0] ?? id);
			return finish({ ok: true, endpoint_id: endpointId, id, name }, endpointId);
		}

		case "container.stop": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			await client.stopContainer(endpointId, id, call.timeout_sec);
			const name = normalizeContainerName(asStringArray(container.Names)[0] ?? id);
			return finish({ ok: true, endpoint_id: endpointId, id, name }, endpointId);
		}

		case "container.restart": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			await client.restartContainer(endpointId, id, call.timeout_sec);
			const name = normalizeContainerName(asStringArray(container.Names)[0] ?? id);
			return finish({ ok: true, endpoint_id: endpointId, id, name }, endpointId);
		}

		case "container.logs": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			const logs = await client.getContainerLogs(endpointId, id, {
				...(call.tail !== undefined ? { tail: call.tail } : {}),
				...(call.timestamps !== undefined ? { timestamps: call.timestamps } : {}),
			});
			return finish({ id, logs }, endpointId);
		}

		case "container.mounts": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			return finish({ id, mounts: await client.getContainerMounts(endpointId, id) }, endpointId);
		}

		case "container.exec": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const command = requireText(call.command, "command", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			return finish(
				await client.execContainer(endpointId, id, {
					command,
					...(call.command_args !== undefined ? { command_args: call.command_args } : {}),
					...(call.shell_family !== undefined ? { shell_family: call.shell_family } : {}),
				}),
				endpointId,
			);
		}

		case "container.upgrade": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const result = await client.upgradeContainer(endpointId, {
				...(call.container_id !== undefined ? { container_id: call.container_id } : {}),
				...(call.name !== undefined ? { name: call.name } : {}),
				...(call.image !== undefined ? { image: call.image } : {}),
				...(call.timeout_sec !== undefined ? { timeout_sec: call.timeout_sec } : {}),
				...(call.force !== undefined ? { force: call.force } : {}),
			});
			const summary =
				result.outcome === "needs_review"
					? "Upgrade needs review. Inspect the exact containers before retrying."
					: result.outcome === "rolled_back"
						? "Upgrade failed; the original container was restored."
						: result.outcome === "stopped"
							? "Replacement left stopped; original backup retained."
							: undefined;
			return finish(result, endpointId, summary);
		}

		case "container.upgrade_many": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const names = (call.names ?? []).map(normalizeContainerName).filter(Boolean);
			if (names.length === 0) throw invalid("args", `Workflow ${workflow} requires non-empty \`names\`.`);
			const result = await client.upgradeManyContainers(endpointId, {
				names,
				...(call.image !== undefined ? { image: call.image } : {}),
				...(call.timeout_sec !== undefined ? { timeout_sec: call.timeout_sec } : {}),
				...(call.force !== undefined ? { force: call.force } : {}),
			});
			const summary = result.pending
				? "Batch paused for upgrade review. Remaining containers were not attempted."
				: result.failed || result.stopped
					? "Review individual upgrade outcomes."
					: undefined;
			return finish(result, endpointId, summary);
		}

		case "container.delete": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const container = await client.resolveContainer(endpointId, call);
			const id = requireText(typeof container.Id === "string" ? container.Id : undefined, "container_id", workflow);
			await client.deleteContainer(endpointId, id, call.force === true);
			const name = normalizeContainerName(asStringArray(container.Names)[0] ?? id);
			return finish({ ok: true, endpoint_id: endpointId, id, name }, endpointId);
		}

		case "image.list": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.listImages(endpointId), endpointId);
		}

		case "image.inspect": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const image = requireText(call.image ?? call.name, "image", workflow);
			return finish(await client.inspectImage(endpointId, image), endpointId);
		}

		case "image.pull": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const image = requireText(call.image ?? call.name, "image", workflow);
			return finish({ image, output: await client.pullImage(endpointId, image) }, endpointId);
		}

		case "image.delete": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const image = requireText(call.image ?? call.name, "image", workflow);
			return finish(await client.deleteImage(endpointId, image, call.force === true), endpointId);
		}

		case "image.prune": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.pruneImages(endpointId, call.all_unused === true), endpointId);
		}

		case "image.update_check": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const image = requireText(call.image ?? call.name, "image", workflow);
			return finish(await client.checkImageUpdate(endpointId, image), endpointId);
		}

		case "network.list": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.listNetworks(endpointId), endpointId);
		}

		case "network.inspect": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const net = await client.resolveNetwork(endpointId, { network_id: call.network_id, name: call.name });
			const networkId = requireText(
				typeof net.Id === "string" ? net.Id : String(net.Id ?? ""),
				"network_id",
				workflow,
			);
			return finish(await client.inspectNetwork(endpointId, networkId), endpointId);
		}

		case "network.create": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const name = requireText(call.name, "name", workflow);
			return finish(
				await client.createNetwork(endpointId, {
					Name: name,
					...(call.driver?.trim() ? { Driver: call.driver.trim() } : {}),
					...(call.internal !== undefined ? { Internal: call.internal } : {}),
					...(call.attachable !== undefined ? { Attachable: call.attachable } : {}),
					...(call.enable_ipv6 !== undefined ? { EnableIPv6: call.enable_ipv6 } : {}),
					...(call.labels ? { Labels: call.labels } : {}),
					...(call.options ? { Options: call.options } : {}),
				}),
				endpointId,
			);
		}

		case "network.delete": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const net = await client.resolveNetwork(endpointId, { network_id: call.network_id, name: call.name });
			const networkId = requireText(
				typeof net.Id === "string" ? net.Id : String(net.Id ?? ""),
				"network_id",
				workflow,
			);
			await client.deleteNetwork(endpointId, networkId);
			return finish(
				{ ok: true, endpoint_id: endpointId, id: networkId, name: String(net.Name ?? call.name ?? networkId) },
				endpointId,
			);
		}

		case "volume.list": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.listVolumes(endpointId), endpointId);
		}

		case "volume.inspect": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const volumeName = requireText(call.volume_name ?? call.name, "volume_name", workflow);
			return finish(await client.inspectVolume(endpointId, volumeName), endpointId);
		}

		case "volume.create": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const name = requireText(call.volume_name ?? call.name, "volume_name", workflow);
			return finish(
				await client.createVolume(endpointId, {
					Name: name,
					...(call.driver?.trim() ? { Driver: call.driver.trim() } : {}),
					...(call.labels ? { Labels: call.labels } : {}),
					...(call.options ? { DriverOpts: call.options } : {}),
				}),
				endpointId,
			);
		}

		case "volume.delete": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const volumeName = requireText(call.volume_name ?? call.name, "volume_name", workflow);
			await client.deleteVolume(endpointId, volumeName, call.force === true);
			return finish({ ok: true, endpoint_id: endpointId, volume_name: volumeName }, endpointId);
		}

		case "volume.prune": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			return finish(await client.pruneVolumes(endpointId), endpointId);
		}
	}
}
