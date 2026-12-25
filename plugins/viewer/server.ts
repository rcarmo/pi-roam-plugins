// Server facet for `rcarmo.viewer`:
// - Serves `ViewerService` across local (`This device`) and remote SSH `pi-env` machines.
// - Enforces Pi Roam's live machine rule (`placeReachNow`, `reachablePath`) on every
//   RPC and HTTP capability request, confining `Read`-only callers to session folders.
// - Serves `GET /x/rcarmo.viewer/frame/:token/*` (`crossSite: true` for opaque-origin sandboxed
//   `<iframe sandbox="allow-scripts allow-downloads">` frames) with relative CSS/JS/JSON/mesh support
//   and offline vendored `three` ES modules at `./_vendor/three/*`.

import { randomBytes } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
	allow,
	appendedPath,
	BACKGROUND_CONTEXT,
	type Caller,
	type Context,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	idOf,
	invalid,
	isChordError,
	isFullPath,
	lastName,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	parentPath,
	pathBelow,
	ThingsList,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	callerOfPrincipal,
	Http,
	type HttpRequest,
	type HttpResponse,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineHost, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { PlaceFoldersOf, type PlaceReach, placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { WorkspaceSearchPool } from "../../shared/workspace-finder/file-search.ts";
import {
	classifyViewerPath,
	matchVendoredThreeAsset,
	VIEWER_FRAME_PATH,
	VIEWER_MAX_ASSET_BYTES,
	VIEWER_STEPWRIGHT_WASM_PATH,
	ViewerBackdropPreference,
	type ViewerContentKind,
	type ViewerDirectoryEntry,
	ViewerPanePreference,
	type ViewerReloadEntry,
	ViewerService,
	type ViewerSlotEntry,
	type ViewerSlotTarget,
	ViewerWatchIntervalPreference,
	ViewerWatchPreference,
} from "./contract.ts";
import { viewerPlugin } from "./plugin.ts";

const CAPABILITY_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_CAPABILITY_TOKENS = 256;
const MAX_DIR_ENTRIES = 1000;
const MAX_STATE_ENTRIES = 256;

const THREE_ADDONS_SOURCE = [
	'export { OrbitControls } from "./jsm/controls/OrbitControls.js";',
	'export { STLLoader } from "./jsm/loaders/STLLoader.js";',
	'export { STLExporter } from "./jsm/exporters/STLExporter.js";',
	'export { OBJLoader } from "./jsm/loaders/OBJLoader.js";',
	'export { GLTFLoader } from "./jsm/loaders/GLTFLoader.js";',
	'export { PLYLoader } from "./jsm/loaders/PLYLoader.js";',
	'export { RoomEnvironment } from "./jsm/environments/RoomEnvironment.js";',
	"",
].join("\n");

/**
 * Injected right after `<!doctype html>` so opaque-origin sandboxed scenes can load binary sibling
 * assets (`./model.glb`, `./part.stl`, `./texture.png`, `./kernel.wasm`) via `?encoding=base64`
 * without granting `allow-same-origin` or exposing Pi cookies.
 */
const BINARY_SUBRESOURCE_SHIM = `<script>(() => {
	const origFetch = globalThis.fetch;
	if (typeof origFetch !== "function") return;
	const BIN_RE = /\\.(?:glb|stl|ply|wasm|png|jpe?g|webp|gif|avif|bmp|ico|mp4|webm|ogg|mp3|wav)(?:[?#]|$)/i;
	const b64ToBytes = (b64) => {
		const bin = atob(b64);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	};
	globalThis.fetch = async function(input, init) {
		try {
			const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url;
			if (typeof rawUrl === "string" && BIN_RE.test(rawUrl) && !/^(?:data:|blob:)/i.test(rawUrl)) {
				const resolved = new URL(rawUrl, document.baseURI);
				if (resolved.pathname.startsWith(${JSON.stringify(`${VIEWER_FRAME_PATH}/`)}) && !resolved.searchParams.has("encoding")) {
					resolved.searchParams.set("encoding", "base64");
					const res = await origFetch.call(this, resolved.href, init);
					if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) {
						const payload = await res.json();
						if (payload && typeof payload.base64 === "string") {
							return new Response(b64ToBytes(payload.base64), {
								status: 200,
								headers: { "Content-Type": payload.mime || "application/octet-stream" },
							});
						}
					}
				}
			}
		} catch {}
		return origFetch.call(this, input, init);
	};
})();</script>`;

interface CapabilityRecord {
	readonly token: string;
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly caller: Caller;
	readonly rootPath: string;
	readonly entryRelPath: string;
	readonly expiresAt: number;
	readonly allowRelativeAssets: boolean;
}

function injectHtmlShim(html: string): string {
	const doctype = /^(?:\s|<!--[\s\S]*?-->)*<!doctype\s+html\b[^>]*>/i.exec(html);
	if (doctype) {
		const end = doctype[0].length;
		return `${html.slice(0, end)}${BINARY_SUBRESOURCE_SHIM}${html.slice(end)}`;
	}
	return `${BINARY_SUBRESOURCE_SHIM}${html}`;
}

const SCENE_CSP_BASE = [
	"default-src 'self' data: blob:",
	"script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: data:",
	"style-src 'self' 'unsafe-inline' data: blob:",
	"img-src 'self' data: blob:",
	"font-src 'self' data: blob:",
	"media-src 'self' data: blob:",
	"connect-src 'self' data: blob:",
	"worker-src blob:",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'none'",
].join("; ");

function sceneHeaders(request: HttpRequest, contentType: string): Readonly<Record<string, string>> {
	const ancestors = request.framer ? `'self' ${request.framer}` : "'self'";
	// The response sandbox also applies when the URL is opened outside the iframe.
	const sandbox = contentType.startsWith("image/svg+xml") ? "sandbox" : "sandbox allow-scripts allow-downloads";
	return {
		...(request.headers.get("origin") === "null" ? { "Access-Control-Allow-Origin": "null" } : {}),
		Vary: "Origin",
		"Cache-Control": "no-store",
		"Content-Type": contentType,
		"Content-Security-Policy": `${sandbox}; ${SCENE_CSP_BASE}; frame-ancestors ${ancestors}`,
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		...(request.framer ? {} : { "X-Frame-Options": "SAMEORIGIN" }),
	};
}

function isTextualKind(kind: ViewerContentKind, mime: string): boolean {
	if (kind === "html" || kind === "svg" || kind === "markdown" || kind === "text") return true;
	return mime.startsWith("text/") || mime.includes("json") || mime.includes("javascript") || mime.includes("xml");
}

function encodeRelSegments(relPath: string): string {
	if (!relPath || relPath === ".") return "";
	return relPath
		.split("/")
		.filter(Boolean)
		.map((s) => encodeURIComponent(s))
		.join("/");
}

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function resolveDefaultMachineInWorkspace(
	workspace: WorkspaceId,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<MachineId | undefined> {
	for (const ws of [workspace, PI_WORKSPACE]) {
		try {
			const listRef = await callCtx.get(ThingsList, { workspace: ws, kind: Machine.name, from: "" });
			const listed = await valueOnce(listRef.list, callCtx);
			for (const row of listed.rows) {
				const machineId = idOf(Machine, row);
				if (machineId) return machineId;
			}
		} catch {
			// Try fallback workspace.
		}
	}
	return undefined;
}

async function resolveWorkspaceRootFolder(
	workspace: WorkspaceId,
	machine: MachineId,
	explicitFolder: string | undefined,
	machineHost: MachineHost,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	if (explicitFolder?.trim()) return explicitFolder.trim();
	try {
		const placeRef = await callCtx.get(PlaceFoldersOf, { workspace, machine });
		try {
			const folders = await valueOnce(placeRef.folders, callCtx);
			if (folders[0]) return folders[0];
		} finally {
			placeRef.release();
		}
	} catch {
		// Fall back to machine home.
	}
	return machineHost.home;
}

function expandPathAgainstRoot(rawPath: string, rootFolder: string, homeFolder: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "." || trimmed === "./") return rootFolder;
	if (trimmed === "~") return homeFolder;
	if (trimmed.startsWith("~/")) return `${homeFolder.replace(/\/+$/, "")}/${trimmed.slice(2)}`;
	if (isFullPath(trimmed)) return trimmed;
	const cleanRel = trimmed.replace(/^\.\//, "");
	return appendedPath(rootFolder, cleanRel) ?? `${rootFolder.replace(/\/+$/, "")}/${cleanRel}`;
}

// A generated file can be watched before it exists. Only a host-confirmed missing path
// below an authorised real parent may enter this state; a refusal or a symlink is final.
async function reachableViewerTarget(
	host: MachineHost,
	reach: Exclude<PlaceReach, { readonly kind: "none" }>,
	workspace: WorkspaceId,
	path: string,
	context: Context,
): Promise<string> {
	try {
		return await reachablePath(host, reach, workspace, path, context);
	} catch (error) {
		if (isChordError(error) && error.code === "forbidden") throw error;
		context.abortSignal?.throwIfAborted();
		let step = path;
		const missing: string[] = [];
		for (;;) {
			const info = await host.env.fileInfo(step, context);
			if (info.ok) {
				if (!missing.length || info.value.kind !== "directory") throw error;
				const placed = await reachablePath(host, reach, workspace, step, context);
				const pending = appendedPath(placed, missing.reverse().join("/"));
				if (!pending || pathBelow(placed, pending) === undefined) throw error;
				return pending;
			}
			const parent = parentPath(step);
			if (info.error.code !== "not_found" || !parent || parent === step) throw error;
			missing.push(lastName(step));
			step = parent;
		}
	}
}

function isConfinedWithinRoot(candidateResolved: string, rootResolved: string): boolean {
	if (candidateResolved === rootResolved) return true;
	const prefix = rootResolved.endsWith("/") ? rootResolved : `${rootResolved}/`;
	return candidateResolved.startsWith(prefix);
}

let cachedThreePkgDir: Promise<string> | undefined;
let cachedThreeCoreJs: Promise<string> | undefined;
let cachedStepwrightWasm: Promise<Uint8Array> | undefined;

function loadStepwrightWasmBytes(): Promise<Uint8Array> {
	if (!cachedStepwrightWasm) {
		cachedStepwrightWasm = readFile(pluginFile("vendor/stepwright/stepwright_wasm_bg.wasm"))
			.then((buf) => new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
			.catch((err) => {
				cachedStepwrightWasm = undefined;
				throw err;
			});
	}
	return cachedStepwrightWasm;
}

function resolveThreePackageDir(): Promise<string> {
	if (!cachedThreePkgDir) {
		cachedThreePkgDir = (async () => {
			const req = createRequire(pluginFile("package.json"));
			const pkgPath = req.resolve("three/package.json");
			return await realpath(dirname(pkgPath));
		})().catch((err) => {
			cachedThreePkgDir = undefined;
			throw err;
		});
	}
	return cachedThreePkgDir;
}

function loadThreeCoreModule(): Promise<string> {
	if (!cachedThreeCoreJs) {
		cachedThreeCoreJs = (async () => {
			const dir = await resolveThreePackageDir();
			return await readFile(join(dir, "build", "three.module.js"), "utf8");
		})().catch((err) => {
			cachedThreeCoreJs = undefined;
			throw err;
		});
	}
	return cachedThreeCoreJs;
}

async function loadThreeJsmModule(subPath: string): Promise<string | null> {
	const dir = await resolveThreePackageDir();
	const jsmRoot = await realpath(join(dir, "examples", "jsm"));
	let resolvedTarget: string;
	try {
		resolvedTarget = await realpath(join(jsmRoot, subPath));
	} catch {
		return null;
	}
	if (resolvedTarget !== jsmRoot && !resolvedTarget.startsWith(`${jsmRoot}${sep}`)) {
		return null;
	}
	return await readFile(resolvedTarget, "utf8");
}

async function readEnvBytesBounded(
	machineHost: MachineHost,
	resolvedPath: string,
	maxBytes: number,
	ctx: Context,
): Promise<{ readonly bytes: Uint8Array; readonly size: number }> {
	const readerRes = await machineHost.env.openBinaryReader(resolvedPath, { noFollow: true }, ctx);
	if (!readerRes.ok) {
		throw invalid("args", `Cannot open "${resolvedPath}": ${readerRes.error.message}`);
	}
	const reader = readerRes.value;
	try {
		const infoRes = await reader.info(ctx);
		if (!infoRes.ok) {
			throw invalid("args", `Cannot stat "${resolvedPath}": ${infoRes.error.message}`);
		}
		const size = infoRes.value.size;
		if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
			throw invalid("args", `File "${resolvedPath}" (${size} bytes) exceeds ${maxBytes}-byte viewer limit.`);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		while (offset < size) {
			const want = Math.min(256 * 1024, size - offset);
			const chunkRes = await reader.read(offset, want, ctx);
			if (!chunkRes.ok || chunkRes.value.byteLength === 0 || chunkRes.value.byteLength > want) {
				throw invalid("args", `Could not read the expected bytes from "${resolvedPath}".`);
			}
			bytes.set(chunkRes.value, offset);
			offset += chunkRes.value.byteLength;
		}
		return { bytes, size };
	} finally {
		await reader.close(BACKGROUND_CONTEXT).catch(() => {});
	}
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		ViewerPanePreference,
		ViewerWatchPreference,
		ViewerWatchIntervalPreference,
		ViewerBackdropPreference,
	]);

	const searchPool = new WorkspaceSearchPool();

	const capabilities = new Map<string, CapabilityRecord>();

	const pruneCapabilities = () => {
		const now = Date.now();
		for (const [k, v] of capabilities) {
			if (now >= v.expiresAt) capabilities.delete(k);
		}
		while (capabilities.size >= MAX_CAPABILITY_TOKENS) {
			const oldest = capabilities.keys().next().value;
			if (!oldest) break;
			capabilities.delete(oldest);
		}
	};

	const mintCapability = (rec: Omit<CapabilityRecord, "token" | "expiresAt">): CapabilityRecord => {
		pruneCapabilities();
		const token = randomBytes(18).toString("base64url");
		const created: CapabilityRecord = {
			...rec,
			token,
			expiresAt: Date.now() + CAPABILITY_TTL_MS,
		};
		capabilities.set(token, created);
		return created;
	};

	host.serve(
		ViewerService,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);
			const reloadsCell = svcSelf.writable<ViewerReloadEntry[]>([]);
			const slotsCell = svcSelf.writable<ViewerSlotEntry[]>([]);

			const resolveMachineAndReach = async (
				workspace: WorkspaceId,
				explicitMachine: MachineId | undefined,
				caller: Caller,
				callCtx: Ctx<PiRoamPrincipal>,
			) => {
				const machine = explicitMachine ?? (await resolveDefaultMachineInWorkspace(workspace, callCtx));
				if (!machine) {
					throw invalid("args", "rcarmo.viewer: no reachable machine found for this workspace.");
				}
				const reach = await placeReachNow(things, { workspace, machine }, caller, callCtx);
				if (reach.kind === "none") {
					throw forbidden(reach.denial.text, { message: reach.denial.message });
				}
				const machineHost = await reachMachine(things, keep.value, workspace, machine, callCtx);
				if (!machineHost) {
					throw invalid("args", `rcarmo.viewer: machine ${machine} cannot be reached in workspace ${workspace}`);
				}
				return { machine, reach, machineHost };
			};

			const inspectResolvedTarget = async (
				machineHost: MachineHost,
				resolvedPath: string,
				tree: boolean,
				ctx: Context,
			): Promise<{
				readonly status: "ready" | "missing";
				readonly rootPath: string;
				readonly entryRelPath: string;
				readonly kind: ViewerContentKind;
				readonly mime: string;
				readonly size: number;
				readonly mtimeMs: number;
			}> => {
				const infoRes = await machineHost.env.fileInfo(resolvedPath, ctx);
				if (!infoRes.ok) {
					if (infoRes.error.code === "not_found") {
						const parent = parentPath(resolvedPath) ?? resolvedPath;
						const base = resolvedPath.slice(resolvedPath.lastIndexOf("/") + 1);
						const classified = classifyViewerPath(resolvedPath);
						return {
							status: "missing",
							rootPath: parent,
							entryRelPath: base,
							kind: tree ? "directory" : classified.kind,
							mime: tree ? "text/html; charset=utf-8" : classified.mime,
							size: 0,
							mtimeMs: 0,
						};
					}
					throw invalid("args", `Cannot inspect "${resolvedPath}": ${infoRes.error.message}`);
				}

				const info = infoRes.value;
				if (info.kind === "directory") {
					if (!tree) {
						const indexCandidate = appendedPath(resolvedPath, "index.html") ?? `${resolvedPath}/index.html`;
						const idxInfo = await machineHost.env.fileInfo(indexCandidate, ctx);
						if (idxInfo.ok && idxInfo.value.kind === "file") {
							return {
								status: "ready",
								rootPath: resolvedPath,
								entryRelPath: "index.html",
								kind: "html",
								mime: "text/html; charset=utf-8",
								size: idxInfo.value.size,
								mtimeMs: idxInfo.value.mtimeMs,
							};
						}
					}
					return {
						status: "ready",
						rootPath: resolvedPath,
						entryRelPath: "",
						kind: "directory",
						mime: "text/html; charset=utf-8",
						size: 0,
						mtimeMs: info.mtimeMs,
					};
				}

				const parent = parentPath(resolvedPath) ?? "/";
				const base = resolvedPath.slice(resolvedPath.lastIndexOf("/") + 1);
				const classified = classifyViewerPath(resolvedPath);
				return {
					status: "ready",
					rootPath: parent,
					entryRelPath: base,
					kind: classified.kind,
					mime: classified.mime,
					size: info.size,
					mtimeMs: info.mtimeMs,
				};
			};

			return {
				reloads: svcSelf.derive([reloadsCell], ([v]) => v),
				slots: svcSelf.derive([slotsCell], ([v]) => v),

				findFiles: async ({ workspace, machine: explicitMachine, folder, query, limit }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.viewer: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);
					const rootFolder = await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const found = await searchPool.searchWorkspace({
						host: machineHost,
						reach,
						workspace,
						rootFolder,
						query,
						...(limit !== undefined ? { limit } : {}),
						context: callCtx,
					});
					return { machine, ...found };
				},

				setSlot: async ({ workspace, slot, machine, path, tree, filter, depth, watch }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.viewer: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { reach, machineHost } = await resolveMachineAndReach(workspace, machine, caller, callCtx);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, undefined, machineHost, callCtx);
					const candidate = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const resolved = await reachablePath(machineHost, reach, workspace, candidate, callCtx);
					const cleanSlot = slot.trim() || "preview";
					const key = `${workspace}:${cleanSlot}`;
					const prev = slotsCell.value.find((e) => e.key === key)?.target;
					const next: ViewerSlotTarget = {
						machine,
						path: resolved,
						slot: cleanSlot,
						...(tree !== undefined ? { tree } : {}),
						...(filter !== undefined ? { filter } : {}),
						...(depth !== undefined ? { depth } : {}),
						...(watch !== undefined ? { watch } : {}),
						revision: (prev?.revision ?? 0) + 1,
					};
					slotsCell.set(
						[...slotsCell.value.filter((e) => e.key !== key), { key, target: next }].slice(-MAX_STATE_ENTRIES),
					);
					return next;
				},

				openCapability: async ({ workspace, machine: explicitMachine, folder, path, tree }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.viewer: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);
					const candidate = isFullPath(path)
						? path
						: expandPathAgainstRoot(
								path,
								await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx),
								machineHost.home,
							);
					const resolvedPath = await reachableViewerTarget(machineHost, reach, workspace, candidate, callCtx);
					const inspected = await inspectResolvedTarget(machineHost, resolvedPath, tree === true, callCtx);
					const cap = mintCapability({
						workspace,
						machine,
						caller,
						rootPath: inspected.rootPath,
						entryRelPath: inspected.entryRelPath,
						allowRelativeAssets: inspected.status === "ready" && inspected.kind === "html",
					});
					const encodedEntry = encodeRelSegments(inspected.entryRelPath);
					const frameUrl = encodedEntry
						? `${VIEWER_FRAME_PATH}/${cap.token}/${encodedEntry}`
						: `${VIEWER_FRAME_PATH}/${cap.token}/`;

					return {
						token: cap.token,
						frameUrl,
						machine,
						resolvedPath,
						rootPath: inspected.rootPath,
						entryRelPath: inspected.entryRelPath,
						status: inspected.status,
						kind: inspected.kind,
						mime: inspected.mime,
						size: inspected.size,
						mtimeMs: inspected.mtimeMs,
					};
				},

				statTarget: async ({ workspace, machine, path, tree }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.viewer: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { reach, machineHost } = await resolveMachineAndReach(workspace, machine, caller, callCtx);
					const resolvedPath = await reachableViewerTarget(machineHost, reach, workspace, path, callCtx);
					const inspected = await inspectResolvedTarget(machineHost, resolvedPath, tree === true, callCtx);
					return {
						status: inspected.status,
						kind: inspected.kind,
						mime: inspected.mime,
						size: inspected.size,
						mtimeMs: inspected.mtimeMs,
						entryRelPath: inspected.entryRelPath,
					};
				},

				readBytesBase64: async ({ workspace, machine, path }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.viewer: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { reach, machineHost } = await resolveMachineAndReach(workspace, machine, caller, callCtx);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, path, callCtx);
					const infoRes = await machineHost.env.fileInfo(resolvedPath, callCtx);
					if (!infoRes.ok) {
						throw invalid("args", `Cannot stat "${resolvedPath}": ${infoRes.error.message}`);
					}
					const { bytes, size } = await readEnvBytesBounded(
						machineHost,
						resolvedPath,
						VIEWER_MAX_ASSET_BYTES,
						callCtx,
					);
					const { mime } = classifyViewerPath(resolvedPath);
					return {
						base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
						mime,
						size,
						mtimeMs: infoRes.value.mtimeMs,
					};
				},

				listDirectory: async ({ workspace, machine: explicitMachine, folder, path, sub }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.viewer: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost } = await resolveMachineAndReach(
						workspace,
						explicitMachine,
						caller,
						callCtx,
					);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const baseCandidate = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const placedBase = await reachablePath(machineHost, reach, workspace, baseCandidate, callCtx);

					let targetDir = placedBase;
					if (sub?.trim()) {
						const cleanSub = sub.trim().replace(/^\/+/, "").replace(/\/+$/, "");
						if (cleanSub.split("/").some((seg) => seg === ".." || seg.includes("\0"))) {
							throw forbidden("rcarmo.viewer: directory traversal refused");
						}
						const joined = appendedPath(placedBase, cleanSub) ?? `${placedBase.replace(/\/+$/, "")}/${cleanSub}`;
						targetDir = await reachablePath(machineHost, reach, workspace, joined, callCtx);
						if (!isConfinedWithinRoot(targetDir, placedBase)) {
							throw forbidden("rcarmo.viewer: subdirectory lies outside base directory");
						}
					}

					const readerRes = await machineHost.env.openDirReader(targetDir, callCtx);
					if (!readerRes.ok) {
						throw invalid("args", `Cannot list "${targetDir}": ${readerRes.error.message}`);
					}
					const reader = readerRes.value;
					const entries: ViewerDirectoryEntry[] = [];
					let truncated = false;
					const relPrefix =
						targetDir === placedBase ? "" : `${targetDir.slice(placedBase.replace(/\/+$/, "").length + 1)}/`;

					try {
						while (entries.length < MAX_DIR_ENTRIES) {
							const page = await reader.next(256, callCtx);
							if (!page.ok) {
								truncated = true;
								break;
							}
							for (const item of page.value.entries) {
								if (item.name === ".git" || item.name === "node_modules") continue;
								if (item.kind !== "file" && item.kind !== "directory") continue;
								entries.push({
									name: item.name,
									relPath: `${relPrefix}${item.name}`,
									kind: item.kind,
								});
								if (entries.length >= MAX_DIR_ENTRIES) {
									if (!page.value.done) truncated = true;
									break;
								}
							}
							if (page.value.done) break;
						}
					} finally {
						await reader.close(BACKGROUND_CONTEXT).catch(() => {});
					}

					entries.sort((a, b) => {
						if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
						return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
					});

					return {
						machine,
						resolvedPath: placedBase,
						entries,
						truncated,
					};
				},

				revokeCapability: async ({ token }) => {
					capabilities.delete(token);
					return { revoked: true as const };
				},

				bumpReload: async ({ workspace, slot }) => {
					const key = `${workspace}:${slot?.trim() || "*"}`;
					const allKey = `${workspace}:*`;
					const current = reloadsCell.value;
					const curSlot = current.find((e) => e.key === key)?.revision ?? 0;
					const curAll = current.find((e) => e.key === allKey)?.revision ?? 0;
					const nextRev = Math.max(curSlot, curAll) + 1;
					const filtered = current.filter((e) => e.key !== key && e.key !== allKey);
					reloadsCell.set(
						(key === allKey
							? [...filtered, { key, revision: nextRev }]
							: [...filtered, { key, revision: nextRev }, { key: allKey, revision: nextRev }]
						).slice(-MAX_STATE_ENTRIES),
					);
					return { revision: nextRev };
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal !== undefined ? constant(allow({})) : constant(deny("rcarmo.viewer: authentication required")),
		},
	);

	contribute(host, viewerPlugin.id("http-frames"), (httpSelf) => {
		const things = httpSelf.get(Things, {});
		const keep = httpSelf.registry(MachineConnections);

		const handleFrameRequest = async (request: HttpRequest, ctx: Ctx): Promise<HttpResponse> => {
			const token = request.params.token ?? "";
			const rawRest = request.params["*"] ?? "";
			const cap = capabilities.get(token);
			if (!cap || Date.now() >= cap.expiresAt) {
				if (cap) capabilities.delete(token);
				return { kind: "error", status: 404, message: "Viewer capability expired or not found" };
			}

			// Re-verify live RBAC reach on every frame/asset request.
			const reach = await placeReachNow(things, { workspace: cap.workspace, machine: cap.machine }, cap.caller, ctx);
			if (reach.kind === "none") {
				capabilities.delete(token);
				return { kind: "error", status: 403, message: "Machine access revoked" };
			}

			// Serve offline vendored Three.js ES modules at `./_vendor/three/*` from any directory depth.
			const vendorMatch = cap.allowRelativeAssets ? matchVendoredThreeAsset(rawRest) : null;
			if (vendorMatch) {
				try {
					if (vendorMatch.kind === "core") {
						const body = await loadThreeCoreModule();
						return {
							kind: "html",
							body,
							headers: sceneHeaders(request, "text/javascript; charset=utf-8"),
						};
					}
					if (vendorMatch.kind === "addons") {
						return {
							kind: "html",
							body: THREE_ADDONS_SOURCE,
							headers: sceneHeaders(request, "text/javascript; charset=utf-8"),
						};
					}
					const jsmBody = await loadThreeJsmModule(vendorMatch.subPath);
					if (jsmBody === null) return { kind: "error", status: 404 };
					return {
						kind: "html",
						body: jsmBody,
						headers: sceneHeaders(request, "text/javascript; charset=utf-8"),
					};
				} catch {
					return { kind: "error", status: 404 };
				}
			}

			const relTarget = rawRest || cap.entryRelPath;
			if (
				!relTarget ||
				(!cap.allowRelativeAssets && relTarget !== cap.entryRelPath) ||
				relTarget.split("/").some((seg) => seg === ".." || seg.includes("\0") || seg.includes("\\"))
			) {
				return { kind: "error", status: 403 };
			}

			try {
				const machineHost = await reachMachine(things, keep.value, cap.workspace, cap.machine, ctx);
				if (!machineHost) return { kind: "error", status: 503 };
				const candidate =
					appendedPath(cap.rootPath, relTarget) ?? `${cap.rootPath.replace(/\/+$/, "")}/${relTarget}`;
				const resolved = await reachablePath(machineHost, reach, cap.workspace, candidate, ctx);
				if (cap.allowRelativeAssets ? !isConfinedWithinRoot(resolved, cap.rootPath) : resolved !== candidate) {
					return { kind: "error", status: 403, message: "Asset lies outside capability root" };
				}

				const { kind, mime } = classifyViewerPath(resolved);
				const wantsBase64 = request.query.get("encoding") === "base64";
				const { bytes, size } = await readEnvBytesBounded(machineHost, resolved, VIEWER_MAX_ASSET_BYTES, ctx);

				if (wantsBase64) {
					return {
						kind: "json",
						value: {
							base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
							mime,
							size,
						},
						headers: sceneHeaders(request, "application/json; charset=utf-8"),
					};
				}

				if (isTextualKind(kind, mime)) {
					const rawText = new TextDecoder().decode(bytes);
					const body = kind === "html" ? injectHtmlShim(rawText) : rawText;
					return {
						kind: "html",
						body,
						headers: sceneHeaders(request, mime),
					};
				}

				// Same-origin top-level/media requests receive raw bytes with Range support.
				const site = request.headers.get("sec-fetch-site");
				const isCrossSite = site !== null && site !== "same-origin" && site !== "none";
				if (!isCrossSite) {
					return {
						kind: "bytes",
						mime,
						size,
						ranges: true,
						read: async (offset, length) => bytes.subarray(offset, offset + length),
						headers: {
							"Cache-Control": "no-store",
						},
					};
				}

				// Fallback for direct cross-site binary subresource requests not intercepted by fetch shim.
				return {
					kind: "json",
					value: {
						base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
						mime,
						size,
					},
					headers: sceneHeaders(request, "application/json; charset=utf-8"),
				};
			} catch (err) {
				if (isChordError(err) && err.code === "forbidden") {
					return { kind: "error", status: 403 };
				}
				return { kind: "error", status: 404 };
			}
		};

		httpSelf.contribute(Http, {
			csp: { "frame-src": ["'self'", "blob:"] },
			routes: {
				[`GET ${VIEWER_STEPWRIGHT_WASM_PATH}`]: {
					public: true,
					handler: async () => {
						const wasmBytes = await loadStepwrightWasmBytes();
						return {
							kind: "bytes",
							mime: "application/wasm",
							size: wasmBytes.byteLength,
							read: async (offset, length) => wasmBytes.subarray(offset, offset + length),
							headers: {
								"Cache-Control": "public, max-age=86400",
							},
						};
					},
				},
				[`GET ${VIEWER_FRAME_PATH}/:token/*`]: {
					crossSite: true,
					handler: handleFrameRequest,
				},
				[`GET ${VIEWER_FRAME_PATH}/:token`]: {
					crossSite: true,
					handler: handleFrameRequest,
				},
			},
		});
	});
});
