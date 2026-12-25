// Server-side Portainer HTTP client, sequential batch runner, overview builder, and 42-workflow executor.
// Executes exclusively on the Pi Roam server via `node:http` / `node:https` so API keys never enter
// worker memory, browser bundles, transcripts, or subprocess command-line arguments.

import http from "node:http";
import https from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { invalid, type JsonValue } from "@earendil-works/pi-roam/v1";
import {
	formatCanonicalPortainerApiPath,
	messages,
	normalizePortainerApiPath,
	normalizePortainerBaseUrl,
	PORTAINER_WORKFLOW_CAPABILITIES,
	type PortainerApiMethod,
	type PortainerBatchItemOutcome,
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

export const DEFAULT_PORTAINER_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_PORTAINER_RESPONSE_BYTES = 16 * 1024 * 1024;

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
}

export interface PortainerLowLevelRequest {
	readonly method: PortainerApiMethod;
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: string;
	readonly allowInsecureTls: boolean;
	readonly timeoutMs: number;
	readonly signal?: AbortSignal;
}

export interface PortainerLowLevelResponse {
	readonly status: number;
	readonly bodyText: string;
	readonly bodyBytes?: Uint8Array;
}

export type PortainerHttpTransport = (req: PortainerLowLevelRequest) => Promise<PortainerLowLevelResponse>;

async function nodeHttpTransport(req: PortainerLowLevelRequest): Promise<PortainerLowLevelResponse> {
	req.signal?.throwIfAborted();
	const parsed = new URL(req.url);
	const isHttps = parsed.protocol === "https:";
	const requestFn = isHttps ? https.request : http.request;

	return new Promise<PortainerLowLevelResponse>((resolve, reject) => {
		let settled = false;
		const finishErr = (err: Error) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		};
		const finishOk = (res: PortainerLowLevelResponse) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(res);
		};

		const clientReq = requestFn(
			parsed,
			{
				method: req.method,
				headers: {
					...req.headers,
					...(req.body !== undefined ? { "Content-Length": String(Buffer.byteLength(req.body, "utf8")) } : {}),
				},
				...(isHttps ? { rejectUnauthorized: !req.allowInsecureTls } : {}),
			},
			(res) => {
				const chunks: Buffer[] = [];
				let total = 0;
				res.on("data", (chunk: Buffer | string) => {
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					total += buf.byteLength;
					if (total > MAX_PORTAINER_RESPONSE_BYTES) {
						clientReq.destroy();
						finishErr(
							new PortainerRequestError(
								`Portainer response exceeded ${MAX_PORTAINER_RESPONSE_BYTES} bytes.`,
								false,
							),
						);
						return;
					}
					chunks.push(buf);
				});
				res.on("end", () => {
					const merged = Buffer.concat(chunks);
					finishOk({
						status: res.statusCode ?? 0,
						bodyText: merged.toString("utf8"),
						bodyBytes: new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength),
					});
				});
				res.on("error", (err) => finishErr(err));
			},
		);

		const timer = setTimeout(() => {
			clientReq.destroy();
			finishErr(new PortainerRequestError(`Portainer request timed out after ${req.timeoutMs}ms.`, true));
		}, req.timeoutMs);
		timer.unref();

		const onAbort = () => {
			clientReq.destroy();
			finishErr(
				req.signal?.reason instanceof Error ? req.signal.reason : new Error("Portainer request was aborted."),
			);
		};
		req.signal?.addEventListener("abort", onAbort, { once: true });

		function cleanup() {
			clearTimeout(timer);
			req.signal?.removeEventListener("abort", onAbort);
		}

		clientReq.on("error", (err) => finishErr(err));
		if (req.body !== undefined) {
			clientReq.write(req.body);
		}
		clientReq.end();
	});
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

function redactJson(value: JsonValue, redact: (text: string) => string): JsonValue {
	if (typeof value === "string") return redact(value);
	if (value === null || typeof value !== "object") return value;
	const stack: object[] = [value];
	while (stack.length > 0) {
		const record = stack.pop()! as Record<string, JsonValue>;
		for (const [key, child] of Object.entries(record)) {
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

async function requestPortainerApiInternal(
	config: PortainerAuthConfig,
	request: PortainerApiRequestInput,
	options?: { readonly signal?: AbortSignal; readonly transport?: PortainerHttpTransport },
): Promise<InternalPortainerResponse> {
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
	url.search = toSearchParams(request.query).toString();
	const timeoutMs = Math.max(250, Math.trunc(request.timeoutMs ?? DEFAULT_PORTAINER_REQUEST_TIMEOUT_MS));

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

	const transport = options?.transport ?? customTransport ?? nodeHttpTransport;
	let rawRes: PortainerLowLevelResponse;
	try {
		rawRes = await transport({
			method: request.method,
			url: url.href,
			headers,
			...(encodedBody !== undefined ? { body: encodedBody } : {}),
			allowInsecureTls: config.allowInsecureTls,
			timeoutMs,
			...(options?.signal ? { signal: options.signal } : {}),
		});
	} catch (err) {
		options?.signal?.throwIfAborted();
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
		throw new PortainerRequestError("Portainer HTTP request failed before a response was received.", true);
	}

	// Allow 2xx and Docker Engine's 304 Not Modified (`/containers/{id}/start` & `/stop`);
	// never follow redirects or forward non-2xx/304 error payloads.
	const isSuccess = (rawRes.status >= 200 && rawRes.status < 300) || rawRes.status === 304;
	if (!isSuccess) {
		throw new PortainerRequestError(
			`Portainer API ${request.method} failed with HTTP ${rawRes.status}.`,
			RETRIABLE_HTTP_STATUSES.has(rawRes.status),
			rawRes.status,
		);
	}

	const redact = makeSecretRedactor(config);
	const rawBytes = rawRes.bodyBytes ?? new TextEncoder().encode(rawRes.bodyText);
	return {
		status: rawRes.status,
		method: request.method,
		path: redact(canonicalPath),
		body: redactJson(parseBodyText(rawRes.bodyText), redact),
		rawBytes,
	};
}

export async function requestPortainerApi(
	config: PortainerAuthConfig,
	request: PortainerApiRequestInput,
	options?: { readonly signal?: AbortSignal; readonly transport?: PortainerHttpTransport },
): Promise<PortainerSingleResponse> {
	const { rawBytes: _rawBytes, ...publicResponse } = await requestPortainerApiInternal(config, request, options);
	return publicResponse;
}

export async function executePortainerRequestCall(
	config: PortainerAuthConfig,
	call: PortainerRequestCall,
	options?: { readonly signal?: AbortSignal; readonly transport?: PortainerHttpTransport },
): Promise<PortainerRequestOutcome> {
	const batchItems = call.requests ?? [];
	if (batchItems.length > 0) {
		// Preflight the entire batch before dispatching any HTTP call, even when fail_fast is false.
		const normalizedSubPaths = batchItems.map((item) => {
			assertRawRequestAllowed(config, item.method ?? "GET");
			return normalizePortainerApiPath(item.path);
		});
		const redact = makeSecretRedactor(config);

		const timeoutMs = call.timeout_ms ?? DEFAULT_PORTAINER_REQUEST_TIMEOUT_MS;
		const pauseMs = Math.max(0, Math.trunc(call.pause_ms ?? 0));
		const throttleMs = Math.max(0, Math.trunc(call.throttle_ms ?? 250));
		const retries = Math.max(0, Math.min(5, Math.trunc(call.retries ?? 2)));
		const retryDelayMs = Math.max(0, Math.trunc(call.retry_delay_ms ?? 1_000));
		const backoffFactor = Math.max(1, call.retry_backoff_factor ?? 2);
		const failFast = call.fail_fast !== false;

		const results: PortainerBatchItemOutcome[] = [];
		let stoppedEarly = false;
		let lastAttemptAt = 0;

		for (let i = 0; i < batchItems.length; i++) {
			options?.signal?.throwIfAborted();
			const item = batchItems[i]!;
			const method: PortainerApiMethod = item.method ?? "GET";
			const subPath = normalizedSubPaths[i]!;
			const canonicalPath = formatCanonicalPortainerApiPath(subPath);
			const label = item.label?.trim() ? redact(item.label.trim()) : null;

			if (i > 0 && pauseMs > 0) {
				await delay(pauseMs, undefined, { signal: options?.signal });
			}

			let attempt = 0;
			while (true) {
				if (throttleMs > 0 && lastAttemptAt > 0) {
					const elapsed = Date.now() - lastAttemptAt;
					if (elapsed < throttleMs) {
						await delay(throttleMs - elapsed, undefined, { signal: options?.signal });
					}
				}
				const startedAt = Date.now();
				lastAttemptAt = startedAt;
				try {
					const response = await requestPortainerApi(
						config,
						{
							method,
							path: canonicalPath,
							query: item.query,
							body: item.body,
							bodyMode: item.body_mode,
							timeoutMs,
						},
						options,
					);
					results.push({
						index: i,
						label,
						ok: true,
						method,
						path: response.path,
						attemptCount: attempt + 1,
						durationMs: Math.max(0, Date.now() - startedAt),
						response,
					});
					break;
				} catch (err) {
					options?.signal?.throwIfAborted();
					const info = err instanceof PortainerRequestError ? err : undefined;
					const retriable = method === "GET" && info?.retriable === true;
					if (retriable && attempt < retries) {
						const waitMs = Math.trunc(retryDelayMs * backoffFactor ** attempt);
						if (waitMs > 0) {
							await delay(waitMs, undefined, { signal: options?.signal });
						}
						attempt += 1;
						continue;
					}
					results.push({
						index: i,
						label,
						ok: false,
						method,
						path: redact(canonicalPath),
						attemptCount: attempt + 1,
						durationMs: Math.max(0, Date.now() - startedAt),
						error: {
							message: redact(err instanceof Error ? err.message : String(err)),
							...(info?.status !== undefined ? { status: info.status } : {}),
							retriable,
						},
					});
					if (failFast) {
						stoppedEarly = true;
					}
					break;
				}
			}
			if (stoppedEarly) break;
		}

		const successCount = results.filter((r) => r.ok).length;
		const failureCount = results.length - successCount;
		return {
			mode: "batch",
			ok: failureCount === 0,
			requestCount: batchItems.length,
			attemptedCount: results.length,
			skippedCount: Math.max(0, batchItems.length - results.length),
			successCount,
			failureCount,
			stoppedEarly,
			results,
		};
	}

	if (!call.path?.trim()) {
		throw invalid("args", "Provide `path` for a single Portainer API request or `requests` for a batch.");
	}
	const method: PortainerApiMethod = call.method ?? "GET";
	assertRawRequestAllowed(config, method);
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
	return {
		mode: "single",
		ok: true,
		response,
	};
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
	if (!Array.isArray(body)) throw new Error("Portainer did not return an environment list.");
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
	options?: { readonly signal?: AbortSignal; readonly transport?: PortainerHttpTransport },
): Promise<{ readonly result: PortainerConnectionTestResult; readonly health: PortainerHealthStatus }> {
	const startedAt = Date.now();
	try {
		const readAuth: PortainerAuthConfig = { ...config, readOnly: true, allowDestructive: false };
		const [statusRes, endpointsRes, stacksRes] = await Promise.all([
			requestPortainerApi(readAuth, { method: "GET", path: "/api/status", timeoutMs: 10_000 }, options).catch(
				() => null,
			),
			requestPortainerApi(readAuth, { method: "GET", path: "/api/endpoints", timeoutMs: 10_000 }, options),
			requestPortainerApi(readAuth, { method: "GET", path: "/api/stacks", timeoutMs: 10_000 }, options).catch(
				() => null,
			),
		]);

		const checkedAt = Date.now();
		const latencyMs = Math.max(1, checkedAt - startedAt);
		const statusData = asObjectRecord(statusRes?.body);
		const portainerVersion =
			typeof statusData.Version === "string" && statusData.Version.trim() ? statusData.Version.trim() : null;
		const environments = parseEnvironmentSummaries(requireEnvironmentList(endpointsRes.body));
		const stacks = parseStackSummaries(stacksRes?.body);
		const health = summarizeHealthFromParts(checkedAt, portainerVersion, environments, stacks);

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

function yamlQuote(value: string): string {
	return JSON.stringify(value);
}

function yamlScalar(value: unknown): string {
	if (typeof value === "string") return yamlQuote(value);
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (value == null) return '""';
	return yamlQuote(String(value));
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
	const lines: string[] = ["services:"];
	const rawName = typeof container.Name === "string" ? normalizeContainerName(container.Name) : "container";
	const serviceName = rawName.replace(/[^A-Za-z0-9_.-]+/g, "-") || "container";
	const cfg = asObjectRecord(container.Config);
	const hostCfg = asObjectRecord(container.HostConfig);
	const restartPolicy = asObjectRecord(hostCfg.RestartPolicy);

	const image = typeof cfg.Image === "string" ? cfg.Image : "";
	const hostname = typeof cfg.Hostname === "string" ? cfg.Hostname : "";
	const restart = typeof restartPolicy.Name === "string" ? restartPolicy.Name : "";
	const env = asStringArray(cfg.Env);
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
	pushYamlList(
		lines,
		"environment",
		env.map((entry) => yamlScalar(entry)),
	);

	return `${lines.join("\n")}\n`;
}

function buildUpgradeMountConfig(container: JsonRecord): JsonRecord {
	const hostConfig = asObjectRecord(container.HostConfig);
	const mounts = Array.isArray(container.Mounts) ? container.Mounts : [];
	if (mounts.length === 0) return hostConfig;

	const binds: string[] = [];
	const mountSpecs: JsonRecord[] = [];

	for (const rawMount of mounts) {
		const mount = asObjectRecord(rawMount);
		const type = typeof mount.Type === "string" ? mount.Type : "";
		const destination = typeof mount.Destination === "string" ? mount.Destination : "";
		if (!type || !destination) continue;

		if (type === "bind") {
			const source = typeof mount.Source === "string" ? mount.Source : "";
			if (!source) continue;
			binds.push(`${source}:${destination}${mount.RW === false ? ":ro" : ""}`);
			continue;
		}

		const sourceName =
			typeof mount.Name === "string" && mount.Name.trim()
				? mount.Name.trim()
				: typeof mount.Source === "string"
					? mount.Source.trim()
					: "";
		if (!sourceName) continue;

		const spec: JsonRecord = {
			Type: type,
			Source: sourceName,
			Target: destination,
		};
		if (mount.RW === false) spec.ReadOnly = true;
		mountSpecs.push(spec);
	}

	if (binds.length > 0) hostConfig.Binds = binds;
	if (mountSpecs.length > 0) hostConfig.Mounts = mountSpecs;
	return hostConfig;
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

function buildContainerCreateSpec(container: JsonRecord, targetImage: string): { name: string; body: JsonRecord } {
	const config = asObjectRecord(container.Config);
	const rawName = typeof container.Name === "string" ? normalizeContainerName(container.Name) : "";
	const name =
		rawName || normalizeContainerName(typeof config.Hostname === "string" ? config.Hostname : "") || "container";
	const hostConfig = buildUpgradeMountConfig(container);
	const body: JsonRecord = {
		...config,
		Image: targetImage,
	};
	if (Object.keys(hostConfig).length > 0) body.HostConfig = hostConfig;
	const networkingConfig = buildUpgradeNetworkingConfig(container);
	if (networkingConfig) body.NetworkingConfig = networkingConfig;
	return { name, body };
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
		| { readonly signal?: AbortSignal; readonly transport?: PortainerHttpTransport; readonly timeoutMs?: number }
		| undefined;

	constructor(
		config: PortainerAuthConfig,
		options?: {
			readonly signal?: AbortSignal;
			readonly transport?: PortainerHttpTransport;
			readonly timeoutMs?: number;
		},
	) {
		this.#config = config;
		this.#options = options;
	}

	async #request(req: PortainerApiRequestInput): Promise<InternalPortainerResponse> {
		return requestPortainerApiInternal(
			this.#config,
			{
				...req,
				timeoutMs: req.timeoutMs ?? this.#options?.timeoutMs,
			},
			this.#options,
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
		const res = await this.#request({ method: "GET", path: "/api/stacks" });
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
		const res = await this.#request({ method: "GET", path: `/api/stacks/${stackId}/file` });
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

	async inspectContainer(endpointId: number, containerId: string): Promise<JsonRecord> {
		const res = await this.#request({
			method: "GET",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/json`,
		});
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
	): Promise<void> {
		await this.#request({
			method: "DELETE",
			path: `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}`,
			query: { force, v: removeVolumes },
		});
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
	): Promise<{ id: string; compose: string }> {
		const container = await this.resolveContainer(endpointId, input);
		const id = typeof container.Id === "string" ? container.Id : "";
		if (!id) throw new Error(`Container on environment ${endpointId} has no ID.`);
		const inspected = await this.inspectContainer(endpointId, id);
		return { id, compose: buildContainerComposeService(inspected) };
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
		if (!oldId) throw new Error(`Container on environment ${endpointId} has no ID.`);

		const composeProject = extractComposeLabelStack(container);
		if (composeProject) {
			throw invalid("args", `Container belongs to Compose stack ${composeProject}; use stack.pull_and_update.`);
		}

		const inspected = await this.inspectContainer(endpointId, oldId);
		const currentName = normalizeContainerName(
			typeof inspected.Name === "string" ? inspected.Name : (asStringArray(container.Names)[0] ?? oldId),
		);
		const labels = asObjectRecord(asObjectRecord(inspected.Config).Labels);
		const stackName =
			labels["com.docker.swarm.service.name"] ||
			(await this.resolveContainerStack(endpointId, container, inspected));
		if (stackName) {
			throw invalid(
				"args",
				`Container ${currentName} belongs to Compose stack ${stackName}; use stack.pull_and_update or stack.update instead.`,
			);
		}

		if (asObjectRecord(inspected.HostConfig).AutoRemove === true) {
			throw invalid("args", "Cannot upgrade an auto-remove container without destroying the rollback target.");
		}
		const wasRunning =
			typeof asObjectRecord(inspected.State).Running === "boolean"
				? asObjectRecord(inspected.State).Running === true
				: container.State === "running";
		const currentImage =
			typeof asObjectRecord(inspected.Config).Image === "string"
				? String(asObjectRecord(inspected.Config).Image)
				: String(container.Image ?? "");
		const targetImage = requireText(input.image ?? currentImage, "image", "container.upgrade");
		const pullOutput = await this.pullImage(endpointId, targetImage);

		const backupName = `${currentName}-backup-${Date.now().toString(36)}`;
		let stoppedOld = false;
		let renamedOld = false;
		const rollbackFailures: string[] = [];

		try {
			if (wasRunning) {
				await this.stopContainer(endpointId, oldId, input.timeout_sec);
				stoppedOld = true;
			}
			await this.renameContainer(endpointId, oldId, backupName);
			renamedOld = true;

			const createSpec = buildContainerCreateSpec(inspected, targetImage);
			const created = await this.createContainer(endpointId, currentName, createSpec.body);
			const newId = typeof created.Id === "string" ? created.Id : "";
			if (!newId) {
				throw new Error(`Portainer did not return a new container ID for ${currentName}.`);
			}

			try {
				if (wasRunning) {
					await this.startContainer(endpointId, newId);
					const replacement = await this.inspectContainer(endpointId, newId);
					if (asObjectRecord(replacement.State).Running !== true) {
						throw new Error("The replacement was not running after start.");
					}
				}
			} catch (startErr) {
				try {
					await this.deleteContainer(endpointId, newId, true, false);
				} catch {
					rollbackFailures.push("could not remove the replacement");
				}
				throw startErr;
			}

			let previousContainerDeleted = true;
			let previousContainerDeleteError: string | null = null;
			try {
				await this.deleteContainer(endpointId, oldId, input.force === true);
			} catch (delErr) {
				previousContainerDeleted = false;
				previousContainerDeleteError = delErr instanceof Error ? delErr.message : String(delErr);
			}

			return {
				ok: true,
				endpoint_id: endpointId,
				name: currentName,
				old_id: oldId,
				new_id: newId,
				current_image: currentImage,
				target_image: targetImage,
				pull_output: pullOutput,
				backup_name: backupName,
				previous_container_deleted: previousContainerDeleted,
				...(previousContainerDeleteError ? { previous_container_delete_error: previousContainerDeleteError } : {}),
			};
		} catch (err) {
			if (renamedOld) {
				try {
					await this.renameContainer(endpointId, oldId, currentName);
				} catch {
					rollbackFailures.push("could not restore the original name");
				}
			}
			if (stoppedOld) {
				try {
					await this.startContainer(endpointId, oldId);
				} catch {
					rollbackFailures.push("could not restart the original container");
				}
			}
			const reason = err instanceof Error ? err.message : "request failed";
			const rollback =
				rollbackFailures.length > 0
					? ` Rollback incomplete (${rollbackFailures.join("; ")}). Inspect original container ${oldId} (backup name ${backupName}).`
					: renamedOld || stoppedOld
						? " Original container restored."
						: " Check container state before retrying.";
			throw new Error(
				`Failed to upgrade container ${currentName} on environment ${endpointId}: ${reason}${rollback}`,
			);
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

		for (const rawName of input.names) {
			const name = normalizeContainerName(rawName);
			if (!name) continue;
			try {
				const result = await this.upgradeContainer(endpointId, {
					name,
					...(input.image !== undefined ? { image: input.image } : {}),
					...(input.timeout_sec !== undefined ? { timeout_sec: input.timeout_sec } : {}),
					...(input.force !== undefined ? { force: input.force } : {}),
				});
				upgraded += 1;
				results.push({ ...result, name, ok: true });
			} catch (err) {
				failed += 1;
				results.push({ name, ok: false, error: err instanceof Error ? err.message : String(err) });
			}
		}

		return {
			endpoint_id: endpointId,
			total: results.length,
			upgraded,
			failed,
			ok: failed === 0,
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
	options?: { readonly signal?: AbortSignal; readonly transport?: PortainerHttpTransport },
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
	const finish = (result: unknown, endpointId?: number): PortainerWorkflowResult => ({
		workflow,
		...(endpointId !== undefined ? { endpointId } : {}),
		summary: formatWorkflowSummary(workflow, endpointId),
		result: redactJson((result ?? null) as JsonValue, redact),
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
				{ stack_id: stackId, content: await client.getStackFile(stackId) },
				envId > 0 ? envId : call.endpoint_id,
			);
		}

		case "stack.create_standalone": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const name = requireText(call.stack_name, "stack_name", workflow);
			const content = requireText(call.stack_file_content, "stack_file_content", workflow);
			return finish(await client.createStandaloneStack(endpointId, name, content), endpointId);
		}

		case "stack.update": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const stackId = requirePositiveInt(call.stack_id, "stack_id", workflow);
			const content = requireText(call.stack_file_content, "stack_file_content", workflow);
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
			return finish(
				await client.upgradeContainer(endpointId, {
					...(call.container_id !== undefined ? { container_id: call.container_id } : {}),
					...(call.name !== undefined ? { name: call.name } : {}),
					...(call.image !== undefined ? { image: call.image } : {}),
					...(call.timeout_sec !== undefined ? { timeout_sec: call.timeout_sec } : {}),
					...(call.force !== undefined ? { force: call.force } : {}),
				}),
				endpointId,
			);
		}

		case "container.upgrade_many": {
			const endpointId = requirePositiveInt(call.endpoint_id, "endpoint_id", workflow);
			const names = (call.names ?? []).map((n) => normalizeContainerName(n)).filter(Boolean);
			if (names.length === 0) {
				throw invalid("args", `Workflow ${workflow} requires non-empty \`names\`.`);
			}
			return finish(
				await client.upgradeManyContainers(endpointId, {
					names,
					...(call.image !== undefined ? { image: call.image } : {}),
					...(call.timeout_sec !== undefined ? { timeout_sec: call.timeout_sec } : {}),
					...(call.force !== undefined ? { force: call.force } : {}),
				}),
				endpointId,
			);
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
