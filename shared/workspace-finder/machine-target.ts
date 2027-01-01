import {
	type Ctx,
	invalid,
	isFullPath,
	type PiRoamPrincipal,
	resolvedPath,
	type Static,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, type MachineRow, Machines } from "@earendil-works/pi-roam/v1/environments";

export type WorkspaceMachineRow = Static<typeof MachineRow>;

export function availableWorkspaceMachine(row: WorkspaceMachineRow): boolean {
	return row.status !== "unavailable" && row.access !== "none";
}

/** Resolve only names and IDs the native Machines list offers at this workspace. */
export function selectWorkspaceMachine(
	rows: readonly WorkspaceMachineRow[],
	wanted?: string,
	allowUnlistedId = false,
): MachineId {
	if (wanted === undefined) {
		const first = rows.find(availableWorkspaceMachine);
		if (first) return first.machine;
		throw invalid("args", "No available machine in this workspace.");
	}
	const direct = rows.find((row) => row.machine === wanted);
	if (direct) return direct.machine;
	const exact = rows.filter((row) => row.name === wanted);
	const named = exact.length ? exact : rows.filter((row) => row.name.toLowerCase() === wanted.toLowerCase());
	if (named.length === 1) return named[0]!.machine;
	// A close only compares route identities; allow stale IDs without probing a machine.
	if (!named.length && allowUnlistedId) return wanted as MachineId;
	throw invalid(
		"args",
		named.length === 0
			? `No machine in this workspace is named or has the ID ${JSON.stringify(wanted)}.`
			: `More than one machine in this workspace is named ${JSON.stringify(wanted)}. Specify the machine ID.`,
	);
}

export async function resolveWorkspaceMachine(
	workspace: WorkspaceId,
	wanted: string | undefined,
	ctx: Ctx<PiRoamPrincipal>,
	allowUnlistedId = false,
): Promise<MachineId> {
	const ref = await ctx.get(Machines, { workspace });
	try {
		const watch = await ref.machines.watch(ctx);
		try {
			return selectWorkspaceMachine(watch.value.rows, wanted, allowUnlistedId);
		} finally {
			await watch.stop();
		}
	} finally {
		ref.release();
	}
}

/** An explicit home path is expanded by the selected machine, never by the worker's own machine. */
export function workspaceMachinePath(
	path: string,
	machine: MachineId,
	location: { readonly machine: MachineId; readonly folder: string } | null | undefined,
): string {
	if (isFullPath(path)) return resolvedPath(path, "") ?? path;
	if (path === "~" || path.startsWith("~/")) return path;
	if (location?.machine === machine) return resolvedPath(location.folder, path) ?? path;
	throw invalid("args", "Use a full path or ~/path on the target machine when it is not the working machine.");
}
