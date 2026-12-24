// Server facet for `rcarmo.editor`: serves `EditorService` across local and remote `pi-env` machines,
// maintaining a 90s-lingering `WorkspaceSearchPool` (`openFileSearch` in-RAM fuzzy index), enforcing
// `placeReachNow` RBAC (`Use` required to save; `Read` receives `writable: false`), and guarding saves
// with SHA-256 optimistic concurrency.

import {
	allow,
	appendedPath,
	type Caller,
	type Context,
	type Ctx,
	constant,
	defineFacet,
	deny,
	forbidden,
	idOf,
	invalid,
	isFullPath,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Reference,
	ThingsList,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, Things } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { PlaceFoldersOf, placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	EDITOR_MAX_IMAGE_BYTES,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorPanePreference,
	EditorService,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	inferMarkdownImageMime,
} from "./contract.ts";
import { computeContentSha256, decodeEditableUtf8, hasOptimisticConflict } from "./file-ops.ts";
import { WorkspaceSearchPool } from "./file-search.ts";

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

async function connectMachineInWorkspace(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	ctx: Context,
): Promise<MachineHost> {
	const host = await reachMachine(things, keep, workspace, machine, ctx);
	if (!host) {
		throw invalid("args", `rcarmo.editor: machine ${machine} cannot be reached in workspace ${workspace}`);
	}
	return host;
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
		const folders = await valueOnce(placeRef.folders, callCtx);
		if (folders.length > 0 && folders[0]) {
			return folders[0];
		}
	} catch {
		// Fall back to machine home.
	}
	return machineHost.home;
}

function expandPathAgainstRoot(rawPath: string, rootFolder: string, homeFolder: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "~") return homeFolder;
	if (trimmed.startsWith("~/")) return `${homeFolder.replace(/\/+$/, "")}/${trimmed.slice(2)}`;
	if (isFullPath(trimmed)) return trimmed;
	return appendedPath(rootFolder, trimmed) ?? `${rootFolder.replace(/\/+$/, "")}/${trimmed}`;
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		EditorPanePreference,
		EditorVimPreference,
		EditorFontSizePreference,
		EditorTabSizePreference,
		EditorWhitespacePreference,
		EditorLineWrapPreference,
	]);

	const searchPool = new WorkspaceSearchPool();

	host.serve(
		EditorService,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);

			svcSelf.onLive(async (ctx) => {
				await new Promise<void>((resolve) => {
					if (ctx.abortSignal?.aborted) {
						resolve();
						return;
					}
					ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
				});
			});

			const resolveMachineAndReach = async (
				workspace: WorkspaceId,
				explicitMachine: MachineId | undefined,
				caller: Caller,
				callCtx: Ctx<PiRoamPrincipal>,
			) => {
				const machine = explicitMachine ?? (await resolveDefaultMachineInWorkspace(workspace, callCtx));
				if (!machine) {
					throw invalid("args", "rcarmo.editor: no reachable machine found for this workspace.");
				}
				const reach = await placeReachNow(things, { workspace, machine }, caller, callCtx);
				if (reach.kind === "none") {
					throw forbidden(reach.denial.text, { message: reach.denial.message });
				}
				const machineHost = await connectMachineInWorkspace(things, keep.value, workspace, machine, callCtx);
				return { machine, reach, machineHost };
			};

			return {
				findFiles: async ({ workspace, machine: explicitMachine, folder, query, limit }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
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

					return {
						machine,
						rootFolder: found.rootFolder,
						items: found.items.map((item) => ({
							path: item.path,
							displayPath: item.displayPath,
							kind: item.kind,
							...(item.marks ? { marks: [...item.marks] } : {}),
						})),
						truncated: found.truncated,
					};
				},

				readFile: async ({ workspace, machine: explicitMachine, folder, path }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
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
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);

					const infoRes = await machineHost.env.fileInfo(resolvedPath, callCtx);
					if (!infoRes.ok) {
						throw invalid("args", `Cannot stat "${resolvedPath}": ${infoRes.error.message}`);
					}
					if (infoRes.value.kind === "directory") {
						throw invalid("args", `"${resolvedPath}" is a directory.`);
					}

					const bytesRes = await machineHost.env.readBinaryFile(resolvedPath, callCtx);
					if (!bytesRes.ok) {
						throw invalid("args", `Cannot read "${resolvedPath}": ${bytesRes.error.message}`);
					}

					let content: string;
					try {
						content = decodeEditableUtf8(bytesRes.value);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}

					return {
						machine,
						path: resolvedPath,
						content,
						size: bytesRes.value.byteLength,
						mtimeMs: infoRes.value.mtimeMs,
						sha256: computeContentSha256(bytesRes.value),
						writable: reach.kind === "use",
					};
				},

				resolveMarkdownTarget: async ({ workspace, machine: explicitMachine, folder, path }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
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
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);

					const infoRes = await machineHost.env.fileInfo(resolvedPath, callCtx);
					if (!infoRes.ok) {
						if (infoRes.error.code === "not_found") {
							return { machine, resolvedPath, kind: "missing" as const };
						}
						throw invalid("args", `Cannot inspect "${resolvedPath}": ${infoRes.error.message}`);
					}
					return {
						machine,
						resolvedPath,
						kind: infoRes.value.kind === "directory" ? ("directory" as const) : ("file" as const),
					};
				},

				readMarkdownAsset: async ({ workspace, machine: explicitMachine, folder, path }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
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
					const candidatePath = expandPathAgainstRoot(path, rootFolder, machineHost.home);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, candidatePath, callCtx);

					const mime = inferMarkdownImageMime(resolvedPath);
					if (!mime) {
						throw invalid("args", `Unsupported Markdown image extension for "${resolvedPath}".`);
					}

					const readerRes = await machineHost.env.openBinaryReader(resolvedPath, { noFollow: true }, callCtx);
					if (!readerRes.ok) {
						throw invalid("args", `Cannot open image "${resolvedPath}": ${readerRes.error.message}`);
					}
					const reader = readerRes.value;
					try {
						const infoRes = await reader.info(callCtx);
						if (!infoRes.ok) {
							throw invalid("args", `Cannot stat image "${resolvedPath}": ${infoRes.error.message}`);
						}
						const size = infoRes.value.size;
						if (size > EDITOR_MAX_IMAGE_BYTES) {
							throw invalid(
								"args",
								`Image "${resolvedPath}" (${size} bytes) exceeds 16 MiB Markdown preview limit.`,
							);
						}
						const chunks: Uint8Array[] = [];
						let offset = 0;
						while (offset < size) {
							const want = Math.min(256 * 1024, size - offset);
							const chunkRes = await reader.read(offset, want, callCtx);
							if (!chunkRes.ok) {
								throw invalid("args", `Failed reading image "${resolvedPath}": ${chunkRes.error.message}`);
							}
							if (chunkRes.value.byteLength === 0) break;
							chunks.push(chunkRes.value);
							offset += chunkRes.value.byteLength;
						}
						const merged = new Uint8Array(offset);
						let ptr = 0;
						for (const chunk of chunks) {
							merged.set(chunk, ptr);
							ptr += chunk.byteLength;
						}
						return {
							machine,
							path: resolvedPath,
							mime,
							size,
							base64: Buffer.from(merged).toString("base64"),
						};
					} finally {
						await reader.close(callCtx).catch(() => {});
					}
				},

				saveFile: async ({ workspace, machine, path, content, expectedSha256, force }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { reach, machineHost } = await resolveMachineAndReach(workspace, machine, caller, callCtx);
					const resolvedPath = await reachablePath(machineHost, reach, workspace, path, callCtx);

					if (reach.kind !== "use") {
						throw forbidden("rcarmo.editor: machine Use access is required to save files.");
					}

					const currentInfo = await machineHost.env.fileInfo(resolvedPath, callCtx);
					if (currentInfo.ok) {
						if (currentInfo.value.kind === "directory") {
							throw invalid("args", `"${resolvedPath}" is a directory.`);
						}
						const currentBytesRes = await machineHost.env.readBinaryFile(resolvedPath, callCtx);
						if (!currentBytesRes.ok) {
							throw invalid("args", `Cannot read "${resolvedPath}": ${currentBytesRes.error.message}`);
						}
						const currentSha256 = computeContentSha256(currentBytesRes.value);
						const diskObs = {
							exists: true,
							content: "",
							sha256: currentSha256,
							mtimeMs: currentInfo.value.mtimeMs,
							size: currentBytesRes.value.byteLength,
						};
						if (hasOptimisticConflict(diskObs, expectedSha256, force === true)) {
							let remoteContent = "";
							try {
								remoteContent = decodeEditableUtf8(currentBytesRes.value);
							} catch {
								remoteContent = "";
							}
							return {
								ok: false as const,
								conflict: true as const,
								error: "File changed on disk since it was opened.",
								remoteContent,
								remoteMtimeMs: currentInfo.value.mtimeMs,
								remoteSha256: currentSha256,
							};
						}
					} else if (currentInfo.error.code !== "not_found") {
						throw invalid("args", `Cannot stat "${resolvedPath}": ${currentInfo.error.message}`);
					}

					const encoded = new TextEncoder().encode(content);
					const writeRes = await machineHost.env.writeFile(resolvedPath, encoded, callCtx);
					if (!writeRes.ok) {
						throw invalid("args", `Failed to save "${resolvedPath}": ${writeRes.error.message}`);
					}

					const afterInfo = await machineHost.env.fileInfo(resolvedPath, callCtx);
					const mtimeMs = afterInfo.ok ? afterInfo.value.mtimeMs : Date.now();
					const sha256 = computeContentSha256(encoded);

					return {
						ok: true as const,
						path: resolvedPath,
						size: encoded.byteLength,
						mtimeMs,
						sha256,
					};
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal !== undefined ? constant(allow({})) : constant(deny("rcarmo.editor: authentication required")),
		},
	);
});
