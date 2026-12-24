// Server facet for `rcarmo.editor`: serves `EditorService` across local and remote `pi-env` machines,
// enforcing `placeReachNow` RBAC (`Use` required to save; `Read` receives `writable: false`) and
// SHA-256 / `mtimeMs` optimistic concurrency so concurrent agent edits are never silently overwritten.

import {
	allow,
	type Caller,
	type Context,
	type Ctx,
	constant,
	defineFacet,
	deny,
	forbidden,
	idOf,
	invalid,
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
import { placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	EditorFontSizePreference,
	EditorLineWrapPreference,
	EditorPanePreference,
	EditorService,
	EditorTabSizePreference,
	EditorVimPreference,
	EditorWhitespacePreference,
} from "./contract.ts";
import { computeContentSha256, decodeEditableUtf8, hasOptimisticConflict } from "./file-ops.ts";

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

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		EditorPanePreference,
		EditorVimPreference,
		EditorFontSizePreference,
		EditorTabSizePreference,
		EditorWhitespacePreference,
		EditorLineWrapPreference,
	]);

	host.serve(
		EditorService,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);

			const resolveTarget = async (
				workspace: WorkspaceId,
				explicitMachine: MachineId | undefined,
				path: string,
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
				const resolvedPath = await reachablePath(machineHost, reach, workspace, path, callCtx);
				return { machine, reach, machineHost, resolvedPath };
			};

			return {
				readFile: async ({ workspace, machine: explicitMachine, path }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { machine, reach, machineHost, resolvedPath } = await resolveTarget(
						workspace,
						explicitMachine,
						path,
						caller,
						callCtx,
					);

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

				saveFile: async ({ workspace, machine, path, content, expectedSha256, force }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.editor: authentication required");
					const caller = callerOfPrincipal(callCtx.principal);
					const { reach, machineHost, resolvedPath } = await resolveTarget(
						workspace,
						machine,
						path,
						caller,
						callCtx,
					);

					if (reach.kind !== "use") {
						throw forbidden("rcarmo.editor: machine Use access is required to save files.");
					}

					// Check live disk state for optimistic concurrency before writing!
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
