// Web-only side-part token and route shape for `rcarmo.kanban` (`~side/rcarmo.kanban.pane[/<machine>/<path…>]`).

import { checkValue, isFullPath, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { withThingRoute } from "../../shared/thing-editor/route.web.ts";
import { isThingSpot, type ThingEditorSpot, thingSpotKey } from "../../shared/thing-editor/target.ts";
import {
	decodeKanbanShowSpot,
	encodeKanbanShowSpot,
	isKanbanBoardPath,
	KanbanBoardId,
	type KanbanBoardKind,
	type KanbanSpot,
} from "./contract.ts";

export { decodeKanbanShowSpot, encodeKanbanShowSpot } from "./contract.ts";

const kanbanWeb = plugin("rcarmo.kanban");

export type KanbanPaneSpot = KanbanSpot | ThingEditorSpot<typeof KanbanBoardKind>;
export const KanbanPane = kanbanWeb.sidePart<KanbanPaneSpot | undefined>("pane");

const fileRoute: RouteShape<KanbanSpot | undefined> = {
	parse: (segments) => {
		if (segments.length === 0 || (segments.length === 1 && segments[0] === "")) {
			return { value: undefined, inner: [] };
		}
		// Support legacy or direct single-segment `<machine>::<fullPath>` values.
		if (segments.length === 1 && segments[0]!.includes("::")) {
			const decoded = decodeKanbanShowSpot(segments[0]!);
			return decoded ? { value: decoded, inner: [] } : undefined;
		}

		const [machine, ...names] = segments;
		if (machine === undefined || checkValue(MachineId, machine) !== undefined) {
			return undefined;
		}
		const path = segmentsPath(names);
		if (path === undefined || !isFullPath(path) || !isKanbanBoardPath(path)) {
			return undefined;
		}
		return { value: { machine: machine as MachineId, path }, inner: [] };
	},
	format: (spot) => {
		if (!spot) return [];
		// Canonicalise `Shows.showPart` string values to the exact same segmented route as `side.open(KanbanPane, spot)`.
		if (typeof spot === "string") {
			const decoded = decodeKanbanShowSpot(spot);
			return decoded ? [decoded.machine, ...pathSegments(decoded.path)] : [];
		}
		return [spot.machine, ...pathSegments(spot.path)];
	},
};

export const kanbanPaneRoute = withThingRoute<typeof KanbanBoardKind, KanbanSpot | undefined>(fileRoute, KanbanBoardId);

export function kanbanPaneKey(spot: KanbanPaneSpot | undefined): string {
	if (isThingSpot(spot)) return thingSpotKey(spot);
	return spot ? encodeKanbanShowSpot(spot) : "";
}
