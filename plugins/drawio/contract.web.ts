import { checkValue, isFullPath, type SessionId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

export type DrawioSpot = { machine: MachineId; path: string };
export const DrawioPane = plugin("rcarmo.drawio").sidePart<DrawioSpot | undefined>("pane");
export const drawioRoute: RouteShape<DrawioSpot | undefined> = {
	parse(segments) {
		if (!segments.length) return { value: undefined, inner: [] };
		const [value] = segments;
		if (!value || segments.length !== 1) return;
		const [machine, ...rest] = value.split(":");
		const path = rest.join(":");
		if (checkValue(MachineId, machine) || !isFullPath(path)) return;
		return { value: { machine: machine as MachineId, path }, inner: [] };
	},
	format: (spot) => (spot ? [`${spot.machine}:${spot.path}`] : []),
};

export function paneTarget(session: SessionId, spot: DrawioSpot) {
	return { workspace: session, ...spot };
}

export function drawioPaneKey(spot: DrawioSpot | undefined): string {
	return spot ? `${spot.machine}:${spot.path}` : "";
}
