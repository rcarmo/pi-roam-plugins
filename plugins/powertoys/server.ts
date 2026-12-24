// Server facet for `rcarmo.powertoys`:
// - Registers personal PowerToys preferences.
// - Serves demand-driven host/process/storage/I/O/runtime/worker/GPU telemetry (`PowertoysSystemMetrics`).
// - Serves `PowertoysTerminalUpload` for atomic `<uploads>/<session>/` file drop & clipboard image paste,
//   strictly enforcing Pi Roam's `Use` machine rule (`checkMachine`).

import { randomBytes } from "node:crypto";
import {
	allow,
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
	ThingsList,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, callerOfPrincipal, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	machineAnswer,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	HideInvitePreference,
	MAX_TERMINAL_UPLOAD_BYTES,
	MAX_TERMINAL_UPLOAD_FILES,
	PaneControlsPreference,
	PowertoysSystemMetrics,
	PowertoysTerminalUpload,
	quoteTerminalUploadPaths,
	SystemMetersPreference,
	sanitizeUploadFilename,
	TerminalDropPastePreference,
	TimingPanePreference,
} from "./contract.ts";
import { SystemMetricsSampler } from "./system-metrics.ts";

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

function joinMachinePath(base: string, child: string, platform: "posix" | "windows"): string {
	const sep = platform === "windows" ? "\\" : "/";
	const trimmed = base.replace(/[/\\]+$/, "");
	return `${trimmed}${sep}${child}`;
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		TimingPanePreference,
		SystemMetersPreference,
		ComposerResizePreference,
		HideInvitePreference,
		FocusTitlePreference,
		PaneControlsPreference,
		TerminalDropPastePreference,
	]);

	let sampler: SystemMetricsSampler | undefined;

	host.serve(
		PowertoysSystemMetrics,
		(_params, _principal, _admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);

			return {
				read: async (_args, ctx) => {
					sampler ??= new SystemMetricsSampler({
						storagePath: () => runtime.value.dataDir,
					});
					const runner = await runtime.value.runner(ctx).catch(() => undefined);
					return sampler.read(
						runtime.value.machine.hostname,
						runner ? { states: runner.state(), pids: runner.pids() } : undefined,
					);
				},
			};
		},
		{
			admit: (params, principal, admitSelf) =>
				principal?.kind === "worker" || principal?.kind === "server"
					? constant(allow({}))
					: admitOwner(params, principal, admitSelf),
		},
	);

	host.serve(
		PowertoysTerminalUpload,
		(_params, _principal, _admitted, svcSelf) => {
			const things = svcSelf.get(Things, {});
			const keep = svcSelf.registry(MachineConnections);

			return {
				uploadFiles: async ({ session, machine: explicitMachine, files }, callCtx) => {
					if (!callCtx.principal) throw forbidden("rcarmo.powertoys: authentication required");
					if (files.length === 0 || files.length > MAX_TERMINAL_UPLOAD_FILES) {
						throw invalid("args", `At most ${MAX_TERMINAL_UPLOAD_FILES} files may be uploaded at once.`);
					}
					const caller = callerOfPrincipal(callCtx.principal);
					const machine = explicitMachine ?? (await resolveDefaultMachineInWorkspace(session, callCtx));
					if (!machine) {
						throw invalid("args", "rcarmo.powertoys: no reachable machine found for this session.");
					}

					// Require `Use` tick on the machine (`Read`-only "Watching only" viewers cannot upload or type).
					const answer = await machineAnswer(things, session, machine, caller, callCtx);
					checkMachine(machine, caller, answer);

					const machineHost = await reachMachine(things, keep.value, session, machine, callCtx);
					if (!machineHost) {
						throw invalid("args", `rcarmo.powertoys: machine ${machine} cannot be reached.`);
					}

					const sessionUploadDir = joinMachinePath(machineHost.uploads, session, machineHost.platform);
					const mkRes = await machineHost.env.createDir(sessionUploadDir, { recursive: true }, callCtx);
					if (!mkRes.ok) {
						throw invalid("args", `Failed creating uploads directory: ${mkRes.error.message}`);
					}

					const savedPaths: string[] = [];
					for (const item of files) {
						const rawBytes = new Uint8Array(Buffer.from(item.base64, "base64"));
						if (rawBytes.byteLength > MAX_TERMINAL_UPLOAD_BYTES) {
							throw invalid("args", `File "${item.name}" exceeds 16 MiB terminal upload limit.`);
						}
						const safeBase = sanitizeUploadFilename(item.name, item.mime.split("/")[1] ?? "bin");
						let targetPath = "";
						for (let attempt = 0; attempt < 16; attempt += 1) {
							const prefix = randomBytes(4).toString("hex");
							const candidate = joinMachinePath(sessionUploadDir, `${prefix}-${safeBase}`, machineHost.platform);
							const info = await machineHost.env.fileInfo(candidate, callCtx);
							if (!info.ok && info.error.code === "not_found") {
								targetPath = candidate;
								break;
							}
						}
						if (!targetPath) {
							throw invalid("args", "Could not allocate a unique upload path.");
						}
						const writeRes = await machineHost.env.writeFile(targetPath, rawBytes, callCtx);
						if (!writeRes.ok) {
							throw invalid("args", `Failed saving "${safeBase}": ${writeRes.error.message}`);
						}
						savedPaths.push(targetPath);
					}

					return {
						machine,
						paths: savedPaths,
						quotedText: quoteTerminalUploadPaths(savedPaths, machineHost.platform),
					};
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal !== undefined ? constant(allow({})) : constant(deny("rcarmo.powertoys: authentication required")),
		},
	);
});
