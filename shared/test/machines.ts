import { allow, constant, type Static } from "@earendil-works/pi-roam/v1";
import { type MachineRow, Machines } from "@earendil-works/pi-roam/v1/environments";
import type { StandIn } from "./component.ts";

/** A synthetic machine directory for isolated panes that do not create real machine Things. */
export function machineDirectoryStandIn(rows: readonly Static<typeof MachineRow>[] = []): StandIn {
	return {
		serve: (host) =>
			host.serve(Machines, () => ({ machines: constant({ rows: [...rows], moreAfter: false }) }), {
				admit: () => constant(allow({})),
			}),
	};
}
