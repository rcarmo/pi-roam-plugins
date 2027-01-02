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
	invalid,
	isFullPath,
	type PiRoamPrincipal,
	type Reference,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, Things } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineHost,
	type MachineKeep,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { PlaceFoldersOf, placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { WorkspaceSearchPool } from "../../shared/workspace-finder/file-search.ts";
import { resolveWorkspaceMachine } from "../../shared/workspace-finder/machine-target.ts";
import {
	EDITOR_MAX_BYTES,
	EDITOR_MAX_IMAGE_BYTES,
	EditorCopilotPreference,
	EditorDocumentViewPreference,
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorLivePreviewPreference,
	EditorPanePreference,
	EditorProseFontPreference,
	type EditorSaveTarget,
	EditorService,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
	inferMarkdownImageMime,
} from "./contract.ts";
import { serveCopilot } from "./copilot.server.ts";
import { canWriteEditorFile, computeContentSha256, decodeEditableUtf8, readEditorSnapshot } from "./file-ops.ts";
import { SaveParts } from "./save-parts.ts";

async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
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
		const folders = await valueOnce(placeRef.folders, callCtx).finally(() => placeRef.release());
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
		EditorDocumentViewPreference,
		EditorPanePreference,
		EditorLivePreviewPreference,
		EditorVimPreference,
		EditorCopilotPreference,
		EditorFontSizePreference,
		EditorProseFontPreference,
		EditorTabSizePreference,
		EditorWhitespacePreference,
		EditorLineWrapPreference,
	]);

	serveCopilot(host);
	const searchPool = new WorkspaceSearchPool();
	const saveParts = new SaveParts();
	// One guard across clients of this service, keyed by canonical machine and path.
	const saving = new Set<string>();

	host.serve(
		EditorService,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);

			const resolveMachineAndReach = async (
				workspace: WorkspaceId,
				explicitMachine: MachineId | undefined,
				caller: Caller,
				callCtx: Ctx<PiRoamPrincipal>,
			) => {
				const machine = await resolveWorkspaceMachine(workspace, explicitMachine, callCtx);
				const reach = await placeReachNow(things, { workspace, machine }, caller, callCtx);
				if (reach.kind === "none") {
					throw forbidden(reach.denial.text, { message: reach.denial.message });
				}
				const machineHost = await connectMachineInWorkspace(things, keep.value, workspace, machine, callCtx);
				return { machine, reach, machineHost };
			};

			const writableTarget = async (
				{ workspace, machine, path }: EditorSaveTarget,
				caller: Caller,
				callCtx: Ctx<PiRoamPrincipal>,
			) => {
				const { reach, machineHost } = await resolveMachineAndReach(workspace, machine, caller, callCtx);
				if (reach.kind !== "use") throw forbidden("rcarmo.editor: machine Use access is required to save files.");
				return { machineHost, resolvedPath: await reachablePath(machineHost, reach, workspace, path, callCtx) };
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

					return { machine, ...found };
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

					const snapshot = await readEditorSnapshot(machineHost.env, resolvedPath, callCtx);
					if (!snapshot) throw invalid("args", `File not found: "${resolvedPath}".`);
					let content: string;
					try {
						content = decodeEditableUtf8(snapshot.bytes);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}

					const filesystemWritable =
						reach.kind === "use" && (await canWriteEditorFile(machineHost.env, resolvedPath, callCtx));
					return {
						machine,
						path: resolvedPath,
						content,
						size: snapshot.bytes.byteLength,
						mtimeMs: snapshot.mtimeMs,
						sha256: computeContentSha256(snapshot.bytes),
						writable: filesystemWritable,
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

				savePart: async ({ upload, index, text, ...target }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					if (index === 0) await writableTarget(target, caller, callCtx);
					saveParts.add(JSON.stringify(caller), target, upload, index, text);
					return { received: true as const };
				},

				saveFile: async ({ workspace, machine, path, content: sent, upload, expectedSha256 }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const target = { workspace, machine, path, expectedSha256 };
					const content = upload ? saveParts.take(JSON.stringify(caller), target, upload, sent) : sent;
					const encoded = new TextEncoder().encode(content);
					if (encoded.byteLength > EDITOR_MAX_BYTES)
						throw invalid("args", "File exceeds the 2 MiB editor size limit.");
					const { machineHost, resolvedPath } = await writableTarget(target, caller, callCtx);
					const key = `${machineHost.env.id}\0${resolvedPath}`;
					if (saving.has(key)) throw invalid("args", "A save is already in progress for this file. Try again.");
					saving.add(key);
					try {
						const current = await readEditorSnapshot(machineHost.env, resolvedPath, callCtx);
						if (!current) throw invalid("args", "The file was removed. The draft was not saved.");
						const currentSha256 = computeContentSha256(current.bytes);
						if (currentSha256 !== expectedSha256) {
							let remoteContent: string;
							try {
								remoteContent = decodeEditableUtf8(current.bytes);
							} catch {
								throw invalid(
									"args",
									"The file changed and is no longer editable UTF-8. The draft was not saved.",
								);
							}
							return {
								ok: false as const,
								conflict: true as const,
								error: "File changed on disk since it was opened.",
								remoteContent,
								remoteMtimeMs: current.mtimeMs,
								remoteSha256: currentSha256,
							};
						}

						// Environment writes have no compare-and-swap against processes outside this service.
						const writeRes = await machineHost.env.writeFile(resolvedPath, encoded, callCtx);
						if (!writeRes.ok) {
							throw invalid("args", `Failed to save "${resolvedPath}": ${writeRes.error.message}`);
						}

						const afterInfo = await machineHost.env.fileInfo(resolvedPath, callCtx);
						return {
							ok: true as const,
							path: resolvedPath,
							size: encoded.byteLength,
							mtimeMs: afterInfo.ok ? afterInfo.value.mtimeMs : Date.now(),
							sha256: computeContentSha256(encoded),
						};
					} finally {
						saving.delete(key);
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal !== undefined ? constant(allow({})) : constant(deny("rcarmo.editor: authentication required")),
		},
	);
});
