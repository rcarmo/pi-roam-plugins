import { checkValue, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { withThingRoute } from "../../shared/thing-editor/route.web.ts";
import { isThingSpot, type ThingEditorSpot, thingSpotKey } from "../../shared/thing-editor/target.ts";
import { decodeMindmapShowSpot, MindmapId, type MindmapKind, type MindmapSpot } from "./contract.ts";

export { decodeMindmapShowSpot, encodeMindmapShowSpot, type MindmapSpot } from "./contract.ts";

const mindmapWeb = plugin("rcarmo.mindmap");

export type MindmapPaneSpot = MindmapSpot | ThingEditorSpot<typeof MindmapKind>;
export const MindmapPane = mindmapWeb.sidePart<MindmapPaneSpot | undefined>("pane");

/**
 * Canonical route shape for `MindmapPane`:
 * - empty (`[]` or `[""]`): empty picker tab
 * - `[machine, ...pathSegments(fullPath)]`: canonical per-(machine, path) tab identity
 * - `[`${machine}:${fullPath}`]`: accepted from `Shows.showPart` and normalized by `format` into `[machine, ...pathSegments(fullPath)]`
 *   so agent opens, UI opens, and URL restores always converge on one identical tab ID.
 */
const fileRoute: RouteShape<MindmapSpot | undefined> = {
	parse(segments) {
		if (segments.length === 0 || (segments.length === 1 && segments[0] === "")) {
			return { value: undefined, inner: [] };
		}
		if (segments.length === 1 && segments[0]!.includes(":")) {
			const decoded = decodeMindmapShowSpot(segments[0]!);
			if (!decoded) return undefined;
			return { value: decoded, inner: [] };
		}
		const [machine, ...names] = segments;
		if (machine === undefined || checkValue(MachineId, machine) !== undefined) {
			return undefined;
		}
		const path = segmentsPath(names);
		if (path === undefined) return undefined;
		return { value: { machine: machine as MachineId, path }, inner: [] };
	},
	format(spot) {
		if (!spot) return [];
		if (typeof spot === "string") {
			const decoded = decodeMindmapShowSpot(spot);
			return decoded ? [decoded.machine, ...pathSegments(decoded.path)] : [];
		}
		return [spot.machine, ...pathSegments(spot.path)];
	},
};

export const mindmapPaneRoute = withThingRoute<typeof MindmapKind, MindmapSpot | undefined>(fileRoute, MindmapId);

export function mindmapPaneKey(spot: MindmapPaneSpot | undefined): string {
	if (isThingSpot(spot)) return thingSpotKey(spot);
	return spot ? `${spot.machine}:${spot.path}` : "";
}
