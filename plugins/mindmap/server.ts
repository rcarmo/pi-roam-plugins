import {
	allow,
	appendedPath,
	type Caller,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	isChordError,
	isFullPath,
	lastName,
	type PiRoamPrincipal,
	parentPath,
	type Reference,
	resolvedPath,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { fileTypes } from "@earendil-works/pi-roam/v1/files";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, Things } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import {
	foldersNow,
	inFolders,
	outsideFolders,
	PlaceFoldersOf,
	placeReachNow,
	reachablePath,
} from "@earendil-works/pi-roam/v1/server/files";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import {
	createFileRevisionGuard,
	decodeStrictUtf8,
	fileRevision,
	readRevisionText,
} from "../../shared/file-revision/server.ts";
import { WorkspaceSearchPool } from "../../shared/workspace-finder/file-search.ts";
import { resolveWorkspaceMachine } from "../../shared/workspace-finder/machine-target.ts";
import {
	applyMindmapOperations,
	isMindmapPath,
	MINDMAP_FILE_TYPES,
	MINDMAP_MAX_BYTES,
	MINDMAP_TOOL_SWITCHES,
	type MindmapActor,
	MindmapService,
	MindmapStarter,
	type MindmapToolSwitch,
	MindmapToolsKind,
	parseMindmapYaml,
	serializeMindmapYaml,
} from "./contract.ts";
import { MindmapLiveCoordinator, serveMindmapRooms } from "./live.server.ts";
import { mindmapPlugin } from "./plugin.ts";
import { assertWorkerToolPolicy } from "./policy.server.ts";

const MindmapSwitches = mindmapPlugin.thingValue(MindmapToolsKind, "switches", switchesValue(MINDMAP_TOOL_SWITCHES));

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

/**
 * True only when `reachablePath` converted an in-folder `not_found` file error (`pi.files.notFound`).
 * Never inspect unverified paths directly after `reachablePath` denies access (`forbidden`), so
 * missing and existing paths outside authorized folders produce identical denials.
 */
function isReachablePathNotFound(err: unknown): boolean {
	if (!isChordError(err) || err.code !== "invalid") return false;
	const details = err.details as
		| { readonly message?: { readonly namespace?: string; readonly key?: string } }
		| undefined;
	return details?.message?.namespace === "pi.files" && details?.message?.key === "notFound";
}

async function resolveWorkspaceRootFolder(
	workspace: WorkspaceId,
	machine: MachineId,
	explicitFolder: string | undefined,
	machineHost: MachineHost,
	callCtx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	if (explicitFolder?.trim()) {
		return explicitFolder.trim();
	}
	try {
		const placeRef = await callCtx.get(PlaceFoldersOf, { workspace, machine });
		try {
			const folders = await valueOnce(placeRef.folders, callCtx);
			if (folders[0]) return folders[0];
		} finally {
			placeRef.release();
		}
	} catch {
		// Fall back to machine home when place folders are unconfigured.
	}
	return machineHost.home;
}

function expandPathAgainstRoot(rawPath: string, rootFolder: string, homeFolder: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "~") return homeFolder;
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		return appendedPath(homeFolder, trimmed.slice(2)) ?? `${homeFolder}/${trimmed.slice(2)}`;
	}
	if (isFullPath(trimmed)) return trimmed;
	if (trimmed === "." || trimmed === "./") return rootFolder;
	const cleanRel = trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
	return appendedPath(rootFolder, cleanRel) ?? `${rootFolder}/${cleanRel}`;
}

async function sessionFolders(workspace: WorkspaceId, machine: MachineId, ctx: Ctx<PiRoamPrincipal>) {
	const ref = await ctx.get(PlaceFoldersOf, { workspace, machine });
	return foldersNow(ref, ctx).finally(() => ref.release());
}

/** Work gives an agent a machine; this tool only names files in the session folders. */
async function resolveBoardPath(
	host: MachineHost,
	reach: Exclude<Awaited<ReturnType<typeof placeReachNow>>, { kind: "none" }>,
	workspace: WorkspaceId,
	machine: MachineId,
	path: string,
	ctx: Ctx<PiRoamPrincipal>,
) {
	if (ctx.principal?.kind !== "worker") return reachablePath(host, reach, workspace, path, ctx);
	const folders = await sessionFolders(workspace, machine, ctx);
	if (!inFolders(folders, path)) throw outsideFolders(path);
	const canonical = await reachablePath(host, { kind: "read", folders }, workspace, path, ctx);
	if (!inFolders(folders, canonical)) throw outsideFolders(path);
	return canonical;
}

async function authorizeCallerMachine(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	ctx: Ctx<PiRoamPrincipal>,
	options: {
		readonly requireWrite: boolean;
		readonly workerSwitch?: MindmapToolSwitch | undefined;
	},
): Promise<{
	readonly reach: Exclude<Awaited<ReturnType<typeof placeReachNow>>, { readonly kind: "none" }>;
	readonly host: MachineHost;
	readonly writable: boolean;
	readonly caller: Caller;
	readonly actor: MindmapActor;
}> {
	const principal = ctx.principal;
	if (!principal || (principal.kind !== "person" && principal.kind !== "worker")) {
		throw forbidden("Mindmap requires a signed-in person or session worker.");
	}

	if (principal.kind === "worker") {
		await assertWorkerToolPolicy(
			things,
			workspace,
			options.workerSwitch ?? (options.requireWrite ? "change" : "read"),
			options.requireWrite,
			ctx,
		);
	}

	const caller = callerOfPrincipal(principal);
	const reach = await placeReachNow(things, { workspace, machine }, caller, ctx);
	if (reach.kind === "none") {
		throw forbidden(reach.denial.text, { message: reach.denial.message });
	}
	if ((options.requireWrite || principal.kind === "worker") && reach.kind !== "use") {
		throw forbidden(
			principal.kind === "worker"
				? "Mind map agent tools require Work access on the machine."
				: "Saving a mind map requires Use access on the machine.",
		);
	}
	const host = await reachMachine(things, keep, workspace, machine, ctx);
	if (!host) {
		throw forbidden("Mindmap could not reach the requested machine.");
	}

	const actor: MindmapActor =
		principal.kind === "person"
			? {
					kind: "person",
					identity: callerKeyOf(caller),
					name: principal.name.slice(0, 120) || "Person",
				}
			: {
					kind: "agent",
					identity: callerKeyOf(caller),
					name: "Agent",
				};

	let writable = reach.kind === "use";
	if (writable && principal.kind === "worker" && !options.requireWrite) {
		try {
			await assertWorkerToolPolicy(things, workspace, "change", true, ctx);
		} catch {
			ctx.abortSignal?.throwIfAborted();
			writable = false;
		}
	}
	return {
		reach,
		host,
		writable,
		caller,
		actor,
	};
}

/** Recheck source authorization after the slower filesystem read/search, before disclosing it. */
async function recheckRead(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	env: MachineHost["env"],
	paths: readonly string[],
	ctx: Ctx<PiRoamPrincipal>,
): Promise<boolean> {
	const auth = await authorizeCallerMachine(things, keep, workspace, machine, ctx, {
		requireWrite: false,
		workerSwitch: "read",
	});
	if (auth.host.env !== env) throw forbidden("The requested machine connection changed while reading the mind map.");
	const caller = auth.caller;
	if (ctx.principal?.kind === "worker") {
		const folders = await sessionFolders(workspace, machine, ctx);
		if (paths.some((path) => !inFolders(folders, path)))
			throw forbidden("Mind map read is outside this place's folders.");
		await assertWorkerToolPolicy(things, workspace, "read", false, ctx);
	}
	const fresh = await placeReachNow(things, { workspace, machine }, caller, ctx);
	if (fresh.kind === "none" || (ctx.principal?.kind === "worker" && fresh.kind !== "use"))
		throw forbidden("Mind map read access was revoked.");
	if (fresh.kind === "read" && paths.some((path) => !inFolders(fresh.folders, path)))
		throw forbidden("Mind map read is outside this place's folders.");
	ctx.abortSignal?.throwIfAborted();
	return fresh.kind === "use" && auth.writable;
}

/** Final revocation check after slow path canonicalization and YAML validation. Never resolve a new host here. */
async function recheckWrite(
	things: Reference<typeof Things>,
	workspace: WorkspaceId,
	machine: MachineId,
	caller: Caller,
	path: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	if (ctx.principal?.kind === "worker") {
		if (!inFolders(await sessionFolders(workspace, machine, ctx), path)) throw outsideFolders(path);
		await assertWorkerToolPolicy(things, workspace, "change", true, ctx);
	}
	const reach = await placeReachNow(things, { workspace, machine }, caller, ctx);
	if (reach.kind !== "use") throw forbidden("Writing this mind map requires live machine Use or Work access.");
	ctx.abortSignal?.throwIfAborted();
}

import { serveMindmapThings } from "./thing.server.ts";

export default defineFacet((host, self) => {
	serveMindmapThings(host);
	fileTypes(self, MINDMAP_FILE_TYPES);
	// Single shared revision guard across ALL human `saveFile` and agent `changeMap` calls in this server process.
	const saves = createFileRevisionGuard();
	const creating = new Set<string>();
	const searchPool = new WorkspaceSearchPool();
	const coordinator = new MindmapLiveCoordinator();

	serveToolSwitches(host, MindmapToolsKind, MINDMAP_TOOL_SWITCHES, MindmapSwitches);
	serveMindmapRooms(host, coordinator);

	contribute(host, mindmapPlugin.id("coordinator-lifecycle"), (self) => {
		self.onLive(async (ctx) => {
			await new Promise<void>((resolve) => {
				if (ctx.abortSignal?.aborted) {
					resolve();
					return;
				}
				ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
			});
			coordinator.closeAll();
		});
	});

	host.serve(
		MindmapStarter,
		(_params, _principal, _admitted, svc) => {
			const things = svc.get(Things, {});
			const keep = svc.registry(MachineConnections);
			return {
				create: async ({ workspace, machine, path: requested, title }, ctx) => {
					if (ctx.principal?.kind !== "worker")
						throw forbidden("Starter map creation uses the session agent tool.");
					if ((!isFullPath(requested) && !requested.startsWith("~/")) || !isMindmapPath(requested))
						throw invalid("args", "Expected a full Mindmap file path.");
					const auth = await authorizeCallerMachine(things, keep.value, workspace, machine, ctx, {
						requireWrite: true,
					});
					const path = expandPathAgainstRoot(requested, auth.host.home, auth.host.home);
					if (path.includes("\0") || resolvedPath(path, "") !== path)
						throw invalid("args", "Use a normalized Mindmap path.");
					const parent = parentPath(path);
					if (!parent || !title.trim()) throw invalid("args", "Give a title and an existing parent folder.");
					const yaml = `id: root\ntitle: ${JSON.stringify(title.trim())}\n`;
					if (!parseMindmapYaml(yaml).ok) throw invalid("args", "Invalid starter map title.");

					const { env } = auth.host;
					const resolvedParent = await resolveBoardPath(auth.host, auth.reach, workspace, machine, parent, ctx);
					if (resolvedParent !== parent)
						throw invalid("args", "Use a canonical parent folder, not a symbolic link.");
					const parentInfo = await env.fileInfo(resolvedParent, ctx);
					const target = appendedPath(resolvedParent, lastName(path));
					if (!target || !parentInfo.ok || parentInfo.value.kind !== "directory")
						throw invalid("args", "The map needs an existing parent folder.");
					const key = `${env.id}\0${target}`;
					if (creating.has(key)) throw invalid("args", "This map is already being created.");
					creating.add(key);
					try {
						await recheckWrite(things, workspace, machine, auth.caller, target, ctx);
						const found = await env.fileInfo(target, ctx);
						if (found.ok || found.error.code !== "not_found")
							throw invalid("args", "The map already exists or cannot be inspected.");
						const bytes = new TextEncoder().encode(yaml);
						const wrote = await env.writeFile(target, bytes, ctx);
						if (!wrote.ok) throw invalid("args", wrote.error.message);
						return { machine, path: target, revision: fileRevision(target, bytes) };
					} finally {
						creating.delete(key);
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal?.kind === "worker" ? allow({}) : deny("Starter map creation uses the session agent tool."),
				),
		},
	);

	host.serve(
		MindmapService,
		(_params, _principal, _admitted, svc) => {
			const things = svc.get(Things, {});
			const keep = svc.registry(MachineConnections);

			return {
				openTarget: async ({ workspace, machine, path: requested }, ctx) => {
					if (
						ctx.principal?.kind !== "worker" ||
						(!isFullPath(requested) && !requested.startsWith("~/")) ||
						!isMindmapPath(requested)
					)
						throw invalid("args", "Agent open requires a full mind map path.");
					const first = await authorizeCallerMachine(things, keep.value, workspace, machine, ctx, {
						requireWrite: false,
						workerSwitch: "open",
					});
					const path = expandPathAgainstRoot(requested, first.host.home, first.host.home);
					const canonical = await resolveBoardPath(first.host, first.reach, workspace, machine, path, ctx);
					if (!isMindmapPath(canonical))
						throw invalid("args", "Mind map path resolves through a symbolic link to a non-mindmap file.");
					const info = await first.host.env.fileInfo(canonical, ctx).finally(async () => {
						const live = await authorizeCallerMachine(things, keep.value, workspace, machine, ctx, {
							requireWrite: false,
							workerSwitch: "open",
						});
						if (
							live.host.env !== first.host.env ||
							(await resolveBoardPath(live.host, live.reach, workspace, machine, path, ctx)) !== canonical
						)
							throw invalid("args", "Mind map canonical target changed during lookup.");
						await assertWorkerToolPolicy(things, workspace, "open", false, ctx);
						if ((await placeReachNow(things, { workspace, machine }, live.caller, ctx)).kind !== "use")
							throw forbidden("Opening a mind map requires machine Work access.");
					});
					if (!info.ok || info.value.kind !== "file") throw invalid("args", "Expected an existing mind map file.");
					return { machine, path: canonical };
				},
				findFiles: async ({ workspace, machine, folder, query, limit }, callCtx) => {
					if (callCtx.principal?.kind !== "person")
						throw forbidden("Mind map picker search requires a signed-in person.");
					if (!machine) {
						throw invalid("args", "Mindmap file search requires an explicit target machine.");
					}
					const { reach, host: machineHost } = await authorizeCallerMachine(
						things,
						keep.value,
						workspace,
						machine,
						callCtx,
						{ requireWrite: false, workerSwitch: "read" },
					);

					const trimmed = query.trim();
					const step = trimmed.startsWith("/") || trimmed === "~" || trimmed.startsWith("~/");
					let folderInput: string;
					let scopedQuery = trimmed;
					let stepRoot: string | undefined;
					if (step) {
						let expanded =
							trimmed === "~"
								? `${machineHost.home.replace(/\/+$/, "")}/`
								: expandPathAgainstRoot(trimmed, machineHost.home, machineHost.home);
						// `appendedPath` normalises `~/folder/` to a path with no trailing separator.
						if (trimmed.endsWith("/") && !expanded.endsWith("/")) expanded += "/";
						const slash = expanded.lastIndexOf("/");
						folderInput = slash <= 0 ? "/" : expanded.slice(0, slash);
						stepRoot = await reachablePath(machineHost, reach, workspace, folderInput, callCtx);
						scopedQuery = `${stepRoot.replace(/\/+$/, "")}/${expanded.slice(slash + 1)}`;
					} else folderInput = await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const found = await searchPool.searchWorkspace({
						host: machineHost,
						reach,
						workspace,
						rootFolder: stepRoot ?? folderInput,
						query: scopedQuery,
						...(limit !== undefined ? { limit } : {}),
						context: callCtx,
					});
					const verifyRoot = async () => {
						if ((await reachablePath(machineHost, reach, workspace, folderInput, callCtx)) !== found.rootFolder)
							throw invalid("args", "Mind map search directory changed. Try again.");
					};
					await verifyRoot();
					const candidates = found.items.filter((item) => item.kind === "directory" || isMindmapPath(item.path));
					const items = (
						await Promise.all(
							candidates.map(async (item) => {
								if (!inFolders([found.rootFolder], item.path)) return undefined;
								try {
									return (await reachablePath(machineHost, reach, workspace, item.path, callCtx)) === item.path
										? item
										: undefined;
								} catch {
									callCtx.abortSignal?.throwIfAborted();
									return undefined;
								}
							}),
						)
					).filter((item) => item !== undefined);
					await verifyRoot();
					await recheckRead(
						things,
						keep.value,
						workspace,
						machine,
						machineHost.env,
						[found.rootFolder, ...items.map(({ path }) => path)],
						callCtx,
					);
					return { machine, rootFolder: found.rootFolder, items, truncated: found.truncated };
				},

				resolveTarget: async (
					{ workspace, machine: requestedMachine, folder, path, expectedCanonicalPath },
					callCtx,
				) => {
					const machine = await resolveWorkspaceMachine(workspace, requestedMachine, callCtx);
					const { reach, host: machineHost } = await authorizeCallerMachine(
						things,
						keep.value,
						workspace,
						machine,
						callCtx,
						{ requireWrite: false, workerSwitch: "read" },
					);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					let resolvedPath: string;
					try {
						resolvedPath = await resolveBoardPath(machineHost, reach, workspace, machine, candidatePath, callCtx);
					} catch (err) {
						if (isReachablePathNotFound(err)) {
							await recheckRead(
								things,
								keep.value,
								workspace,
								machine,
								machineHost.env,
								[candidatePath],
								callCtx,
							);
							return { machine, resolvedPath: candidatePath, kind: "missing" as const };
						}
						throw err;
					}
					if (expectedCanonicalPath !== undefined && resolvedPath !== expectedCanonicalPath) {
						throw invalid(
							"args",
							"Mind map target changed on disk (symbolic link or path replacement); refusing to retarget open tab.",
						);
					}
					const infoRes = await machineHost.env.fileInfo(resolvedPath, callCtx);
					if (
						(await resolveBoardPath(machineHost, reach, workspace, machine, candidatePath, callCtx)) !==
						resolvedPath
					)
						throw invalid("args", "Mind map canonical target changed during lookup.");
					await recheckRead(things, keep.value, workspace, machine, machineHost.env, [resolvedPath], callCtx);
					if (!infoRes.ok) {
						if (infoRes.error.code === "not_found") {
							return { machine, resolvedPath, kind: "missing" as const };
						}
						throw invalid("args", `Cannot inspect "${resolvedPath}": ${infoRes.error.message}`);
					}
					if (infoRes.value.kind === "directory") {
						return { machine, resolvedPath, kind: "directory" as const };
					}
					const bothMindmap = isMindmapPath(candidatePath) && isMindmapPath(resolvedPath);
					return {
						machine,
						resolvedPath,
						kind: bothMindmap ? ("mindmap" as const) : ("other-file" as const),
					};
				},

				readFile: async ({ workspace, machine, folder, path, expectedCanonicalPath }, callCtx) => {
					const { reach, host: machineHost } = await authorizeCallerMachine(
						things,
						keep.value,
						workspace,
						machine,
						callCtx,
						{
							requireWrite: false,
							workerSwitch: "read",
						},
					);
					const rootFolder =
						isFullPath(path.trim()) && !path.trim().startsWith("~")
							? machineHost.home
							: await resolveWorkspaceRootFolder(workspace, machine, folder, machineHost, callCtx);
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					if (!isMindmapPath(candidatePath)) {
						throw invalid("args", "Mindmap opens only .mindmap.yaml, .mindmap.yml and .myaml files.");
					}
					const resolvedPath = await resolveBoardPath(
						machineHost,
						reach,
						workspace,
						machine,
						candidatePath,
						callCtx,
					);
					if (!isMindmapPath(resolvedPath)) {
						throw invalid("args", "Mind map path resolves through a symbolic link to a non-mindmap file.");
					}
					if (expectedCanonicalPath !== undefined && resolvedPath !== expectedCanonicalPath) {
						throw invalid(
							"args",
							"Mind map target changed on disk (symbolic link or path replacement); refusing to retarget open tab.",
						);
					}

					const snapshot = await readRevisionText(machineHost.env, resolvedPath, MINDMAP_MAX_BYTES, callCtx);
					if (
						snapshot &&
						(await resolveBoardPath(machineHost, reach, workspace, machine, candidatePath, callCtx)) !==
							resolvedPath
					)
						throw invalid("args", "Mind map canonical target changed while reading.");
					const writable = await recheckRead(
						things,
						keep.value,
						workspace,
						machine,
						machineHost.env,
						[resolvedPath],
						callCtx,
					);
					if (!snapshot) {
						throw invalid("args", `Mind map was not found: "${resolvedPath}".`);
					}

					const parsed = parseMindmapYaml(snapshot.content);
					return {
						machine,
						path: resolvedPath,
						content: snapshot.content,
						size: snapshot.size,
						mtimeMs: snapshot.mtimeMs,
						revision: snapshot.revision,
						writable: writable && parsed.ok,
						valid: parsed.ok,
						diagnostics: parsed.ok ? [] : [...parsed.diagnostics],
					};
				},

				saveFile: async (
					{ workspace, machine, path, content, expectedRevision, expectedCanonicalPath, summary },
					callCtx,
				) => {
					if (callCtx.principal?.kind !== "person") {
						throw forbidden("Direct saveFile is reserved for signed-in people; agents must use changeMap.");
					}
					if (!isFullPath(path)) {
						throw invalid("args", "Mindmap save requires a canonical full file path.");
					}
					if (!isMindmapPath(path)) {
						throw invalid("args", "Mindmap saves only .mindmap.yaml, .mindmap.yml and .myaml files.");
					}

					const { reach, host: machineHost } = await authorizeCallerMachine(
						things,
						keep.value,
						workspace,
						machine,
						callCtx,
						{ requireWrite: true },
					);

					let resolvedPath: string;
					try {
						resolvedPath = await resolveBoardPath(machineHost, reach, workspace, machine, path, callCtx);
					} catch (err) {
						if (isReachablePathNotFound(err)) {
							return {
								ok: false as const,
								conflict: true as const,
								reason: "missing" as const,
								error: "Mind map file was removed before saving.",
							};
						}
						throw err;
					}

					if (!isMindmapPath(resolvedPath)) {
						throw invalid("args", "Mind map path resolves through a symbolic link to a non-mindmap file.");
					}
					const pinnedPath = expectedCanonicalPath ?? path;
					if (resolvedPath !== pinnedPath) {
						throw invalid(
							"args",
							"Mind map target changed on disk (symbolic link or path replacement); refusing to write to a different file.",
						);
					}

					const encoded = new TextEncoder().encode(content);
					if (encoded.byteLength > MINDMAP_MAX_BYTES) {
						throw invalid("args", `Mind map exceeds the ${MINDMAP_MAX_BYTES}-byte size limit.`);
					}
					const verifiedText = decodeStrictUtf8(encoded, MINDMAP_MAX_BYTES);
					if (verifiedText !== content) throw invalid("args", "Invalid Unicode in mind map source.");
					const parsed = parseMindmapYaml(verifiedText);
					if (!parsed.ok) {
						const diagMsg = parsed.diagnostics[0]?.message ?? "Invalid mind map YAML.";
						throw invalid("args", `Refusing to save invalid mind map YAML: ${diagMsg}`);
					}

					const guarded = await saves.checkAndWrite({
						env: machineHost.env,
						path: resolvedPath,
						expectedRevision,
						maxBytes: MINDMAP_MAX_BYTES,
						ctx: callCtx,
						write: async (current) => {
							callCtx.abortSignal?.throwIfAborted();
							// Re-verify live machine write access and canonical path immediately before writing.
							const liveAuth = await authorizeCallerMachine(things, keep.value, workspace, machine, callCtx, {
								requireWrite: true,
							});
							const liveResolved = await resolveBoardPath(
								liveAuth.host,
								liveAuth.reach,
								workspace,
								machine,
								path,
								callCtx,
							);
							if (liveResolved !== pinnedPath || liveAuth.host.env !== machineHost.env) {
								throw invalid(
									"args",
									"Mind map target changed on disk (symbolic link or path replacement); refusing to write to a different file.",
								);
							}

							const currentText = decodeStrictUtf8(current.bytes, MINDMAP_MAX_BYTES);
							const currentParsed = parseMindmapYaml(currentText);
							if (!currentParsed.ok) {
								const why = currentParsed.diagnostics[0]?.message ?? "Unsupported mind map YAML.";
								throw invalid(
									"args",
									`Refusing to overwrite malformed or unsupported mind map YAML on disk: ${why}`,
								);
							}

							await recheckWrite(things, workspace, machine, liveAuth.caller, resolvedPath, callCtx);
							const endWrite = coordinator.beginWrite(machine, resolvedPath);
							try {
								const written = await liveAuth.host.env.writeFile(resolvedPath, encoded, callCtx);
								if (!written.ok) {
									throw invalid("args", `Could not save mind map: ${written.error.message}`);
								}
								const info = await liveAuth.host.env.fileInfo(resolvedPath, callCtx);
								const mtimeMs = info.ok ? info.value.mtimeMs : Date.now();
								const nextRevision = fileRevision(resolvedPath, encoded);

								coordinator.recordCommittedWrite({
									machine,
									path: resolvedPath,
									size: encoded.byteLength,
									mtimeMs,
									revision: nextRevision,
									parsedDoc: parsed.document,
									originWorkspace: workspace,
									actor: liveAuth.actor,
									previousDoc: currentParsed.document,
									previousRevision: current.revision,
									...(summary ? { summary } : {}),
								});

								return {
									revision: nextRevision,
									mtimeMs,
								};
							} finally {
								endWrite();
							}
						},
					});

					if (guarded.ok) {
						return {
							ok: true as const,
							path: resolvedPath,
							size: encoded.byteLength,
							mtimeMs: guarded.value.mtimeMs,
							revision: guarded.value.revision,
						};
					}

					if (guarded.reason === "busy") {
						return {
							ok: false as const,
							conflict: true as const,
							reason: "busy" as const,
							error: "Another save is already in progress for this mind map.",
						};
					}

					if (guarded.reason === "missing") {
						return {
							ok: false as const,
							conflict: true as const,
							reason: "missing" as const,
							error: "Mind map file was removed on disk.",
						};
					}

					const currentTarget = await authorizeCallerMachine(things, keep.value, workspace, machine, callCtx, {
						requireWrite: true,
					});
					if (
						currentTarget.host.env !== machineHost.env ||
						(await resolveBoardPath(
							currentTarget.host,
							currentTarget.reach,
							workspace,
							machine,
							path,
							callCtx,
						)) !== resolvedPath
					)
						throw invalid("args", "Mind map canonical target changed during conflict check.");
					await recheckWrite(things, workspace, machine, currentTarget.caller, resolvedPath, callCtx);
					let remoteContent: string | undefined;
					let remoteValid = false;
					try {
						remoteContent = decodeStrictUtf8(guarded.current.bytes, MINDMAP_MAX_BYTES);
						remoteValid = parseMindmapYaml(remoteContent).ok;
					} catch {
						remoteContent = undefined;
						remoteValid = false;
					}
					return {
						ok: false as const,
						conflict: true as const,
						reason: "stale" as const,
						error: "Mind map changed on disk since it was opened.",
						...(remoteContent !== undefined ? { remoteContent } : {}),
						remoteMtimeMs: guarded.current.mtimeMs,
						remoteRevision: guarded.current.revision,
						remoteValid,
					};
				},

				changeMap: async (
					{ workspace, machine, path: requested, expectedRevision, operations, summary },
					callCtx,
				) => {
					if (!isFullPath(requested) && !requested.startsWith("~/")) {
						throw invalid("args", "Mindmap change requires a canonical full file path.");
					}
					if (!isMindmapPath(requested)) {
						throw invalid("args", "Mindmap changes only .mindmap.yaml, .mindmap.yml and .myaml files.");
					}

					const { reach, host: machineHost } = await authorizeCallerMachine(
						things,
						keep.value,
						workspace,
						machine,
						callCtx,
						{ requireWrite: true, workerSwitch: "change" },
					);

					const path = expandPathAgainstRoot(requested, machineHost.home, machineHost.home);
					let resolvedPath: string;
					try {
						resolvedPath = await resolveBoardPath(machineHost, reach, workspace, machine, path, callCtx);
					} catch (err) {
						if (isReachablePathNotFound(err)) {
							return {
								ok: false as const,
								conflict: true as const,
								reason: "missing" as const,
								error: "Mind map file was not found.",
							};
						}
						throw err;
					}

					if (!isMindmapPath(resolvedPath)) {
						throw invalid("args", "Mind map path resolves through a symbolic link to a non-mindmap file.");
					}
					if (resolvedPath !== path) {
						throw invalid(
							"args",
							"Mind map target changed on disk (symbolic link or path replacement); pass the canonical path from read.",
						);
					}

					const guarded = await saves.checkAndWrite({
						env: machineHost.env,
						path: resolvedPath,
						expectedRevision,
						maxBytes: MINDMAP_MAX_BYTES,
						ctx: callCtx,
						write: async (current) => {
							callCtx.abortSignal?.throwIfAborted();
							// Re-verify session-local override + `changeFiles` + `"change"` switch + live machine Work + canonical path
							// right at the actual guarded write point!
							const liveAuth = await authorizeCallerMachine(things, keep.value, workspace, machine, callCtx, {
								requireWrite: true,
								workerSwitch: "change",
							});
							const liveResolved = await resolveBoardPath(
								liveAuth.host,
								liveAuth.reach,
								workspace,
								machine,
								path,
								callCtx,
							);
							if (liveResolved !== resolvedPath || liveAuth.host.env !== machineHost.env) {
								throw invalid(
									"args",
									"Mind map target changed on disk (symbolic link or path replacement); refusing to write.",
								);
							}

							const currentText = decodeStrictUtf8(current.bytes, MINDMAP_MAX_BYTES);
							const currentParsed = parseMindmapYaml(currentText);
							if (!currentParsed.ok) {
								const why = currentParsed.diagnostics[0]?.message ?? "Unsupported mind map YAML.";
								throw invalid(
									"args",
									`Refusing to modify malformed or unsupported mind map YAML on disk: ${why}`,
								);
							}

							let appliedResult: ReturnType<typeof applyMindmapOperations>;
							try {
								appliedResult = applyMindmapOperations(currentParsed.document, operations);
							} catch (opErr) {
								throw invalid("args", opErr instanceof Error ? opErr.message : String(opErr));
							}

							const encoded = new TextEncoder().encode(appliedResult.yaml);
							if (encoded.byteLength > MINDMAP_MAX_BYTES) {
								throw invalid("args", `Mind map exceeds the ${MINDMAP_MAX_BYTES}-byte size limit.`);
							}

							await recheckWrite(things, workspace, machine, liveAuth.caller, resolvedPath, callCtx);
							// A semantic no-op must not rewrite a differently formatted source.
							if (appliedResult.yaml === serializeMindmapYaml(currentParsed.document))
								return {
									revision: current.revision,
									createdIds: [],
									idRemaps: [],
									touchedNodeIds: [],
									removedNodeIds: [],
									touchedLinks: [],
								};
							const endWrite = coordinator.beginWrite(machine, resolvedPath);
							try {
								const written = await liveAuth.host.env.writeFile(resolvedPath, encoded, callCtx);
								if (!written.ok) {
									throw invalid("args", `Could not write mind map: ${written.error.message}`);
								}
								const info = await liveAuth.host.env.fileInfo(resolvedPath, callCtx);
								const mtimeMs = info.ok ? info.value.mtimeMs : Date.now();
								const nextRevision = fileRevision(resolvedPath, encoded);

								coordinator.recordCommittedWrite({
									machine,
									path: resolvedPath,
									size: encoded.byteLength,
									mtimeMs,
									revision: nextRevision,
									parsedDoc: appliedResult.persistedDocument,
									diff: appliedResult.diff,
									idRemaps: appliedResult.idRemaps,
									originWorkspace: workspace,
									actor: liveAuth.actor,
									previousDoc: currentParsed.document,
									previousRevision: current.revision,
									...(summary ? { summary } : {}),
								});

								return {
									revision: nextRevision,
									createdIds: appliedResult.createdIds,
									idRemaps: appliedResult.idRemaps,
									touchedNodeIds: appliedResult.touchedNodeIds,
									removedNodeIds: appliedResult.removedNodeIds,
									touchedLinks: appliedResult.touchedLinks,
								};
							} finally {
								endWrite();
							}
						},
					});

					if (guarded.ok) {
						return {
							ok: true as const,
							path: resolvedPath,
							revision: guarded.value.revision,
							applied: operations.length,
							createdIds: [...guarded.value.createdIds],
							idRemaps: guarded.value.idRemaps.map((id) => ({ ...id })),
							touchedNodeIds: [...guarded.value.touchedNodeIds],
							removedNodeIds: [...guarded.value.removedNodeIds],
							touchedLinks: guarded.value.touchedLinks.map((l) => ({ ...l })),
						};
					}

					if (guarded.reason === "busy") {
						return {
							ok: false as const,
							conflict: true as const,
							reason: "busy" as const,
							error: "Another mind map write is currently in progress; retry after reading the latest revision.",
						};
					}

					if (guarded.reason === "missing") {
						return {
							ok: false as const,
							conflict: true as const,
							reason: "missing" as const,
							error: "Mind map file was removed on disk.",
						};
					}

					const currentTarget = await authorizeCallerMachine(things, keep.value, workspace, machine, callCtx, {
						requireWrite: true,
					});
					if (
						currentTarget.host.env !== machineHost.env ||
						(await resolveBoardPath(
							currentTarget.host,
							currentTarget.reach,
							workspace,
							machine,
							path,
							callCtx,
						)) !== resolvedPath
					)
						throw invalid("args", "Mind map canonical target changed during conflict check.");
					await recheckWrite(things, workspace, machine, currentTarget.caller, resolvedPath, callCtx);
					let currentValid = false;
					try {
						const curText = decodeStrictUtf8(guarded.current.bytes, MINDMAP_MAX_BYTES);
						currentValid = parseMindmapYaml(curText).ok;
					} catch {
						currentValid = false;
					}
					return {
						ok: false as const,
						conflict: true as const,
						reason: "stale" as const,
						error: "Mind map revision is stale; call read again before retrying.",
						currentRevision: guarded.current.revision,
						currentValid,
					};
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal?.kind === "person" || principal?.kind === "worker"
						? allow({})
						: deny("Mindmap requires a signed-in person or session worker."),
				),
		},
	);
});
