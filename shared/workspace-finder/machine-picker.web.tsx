import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useMemo, useState } from "react";
import { TargetPicker } from "../target-picker/target-picker.tsx";
import { availableWorkspaceMachine } from "./machine-target.ts";

/** Choose a machine for the search field. The caller keeps its open file bound to the original machine. */
export function useWorkspaceMachinePicker(workspace: WorkspaceId, preferred?: MachineId) {
	const list = useMachines(workspace);
	const rows = list.kind === "ready" ? list.rows : undefined;
	const [selected, select] = useState<MachineId>();
	const items = useMemo(() => {
		const available = rows?.filter(availableWorkspaceMachine) ?? [];
		return available.map(({ machine, name }) => ({
			value: machine,
			label: available.some((row) => row.machine !== machine && row.name === name) ? `${name} (${machine})` : name,
		}));
	}, [rows]);
	// If access to an explicit selection is withdrawn, require another choice. Do not
	// send the same path to a different machine on the person's behalf.
	return { items, machine: selected ?? preferred ?? items[0]?.value, select };
}

export function WorkspaceMachinePicker({
	picker,
	sessionMachine,
	label,
	onChange,
}: {
	readonly picker: ReturnType<typeof useWorkspaceMachinePicker>;
	readonly sessionMachine: MachineId | undefined;
	readonly label: string;
	readonly onChange: () => void;
}) {
	const { items, machine, select } = picker;
	if (items.length < 2 && (machine === undefined || machine === sessionMachine)) return null;
	return (
		<TargetPicker
			label={label}
			placeholder={label}
			disabled={items.length === 0}
			items={items}
			value={items.some((item) => item.value === machine) ? (machine ?? null) : null}
			onChange={(next) => {
				select(next);
				onChange();
			}}
		/>
	);
}
