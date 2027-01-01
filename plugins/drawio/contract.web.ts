import type { Static } from "@earendil-works/pi-roam/v1";
import { checkValue, isFullPath, type SessionId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { withThingRoute } from "../../shared/thing-editor/route.web.ts";
import { isThingSpot, type ThingEditorSpot, thingSpotKey } from "../../shared/thing-editor/target.ts";
import { DrawioDiagramId, type DrawioDiagramKind, type DrawioPaneCloseEvent } from "./contract.ts";

export type DrawioSpot = { machine: MachineId; path: string };
export type DrawioPaneSpot = DrawioSpot | ThingEditorSpot<typeof DrawioDiagramKind>;
export const DrawioPane = plugin("rcarmo.drawio").sidePart<DrawioPaneSpot | undefined>("pane");
const fileRoute: RouteShape<DrawioSpot | undefined> = {
	parse(segments) {
		if (!segments.length) return { value: undefined, inner: [] };
		const [value] = segments;
		if (!value || segments.length !== 1) return;
		const [machine, ...rest] = value.split(":");
		const path = rest.join(":");
		if (checkValue(MachineId, machine) || !isFullPath(path)) return;
		return { value: { machine: machine as MachineId, path }, inner: [] };
	},
	format: (spot) => {
		if (!spot) return [];
		return [typeof spot === "string" ? spot : `${spot.machine}:${spot.path}`];
	},
};
export const drawioRoute = withThingRoute<typeof DrawioDiagramKind, DrawioSpot | undefined>(fileRoute, DrawioDiagramId);

export function paneTarget(session: SessionId, spot: DrawioSpot) {
	return { workspace: session, ...spot };
}
export function drawioPaneKey(spot: DrawioPaneSpot | undefined): string {
	if (isThingSpot(spot)) return thingSpotKey(spot);
	return spot ? `${spot.machine}:${spot.path}` : "";
}
export function matchesDrawioClose(
	piece: readonly string[],
	target: Omit<Static<typeof DrawioPaneCloseEvent>, "id">,
): boolean {
	const spot = drawioRoute.parse(piece)?.value;
	if (target.diagram !== undefined)
		return (
			target.target === undefined &&
			target.machine === undefined &&
			isThingSpot(spot) &&
			spot.thing === target.diagram
		);
	return (
		!!spot &&
		!isThingSpot(spot) &&
		spot.path === target.target &&
		(target.machine === undefined || spot.machine === target.machine)
	);
}
