import { checkValue, isFullPath, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { CanvasId } from "./contract.ts";
import { isDesignPath, validId } from "./model.ts";
import { parseSpot, type Spot } from "./spot.ts";

export const PuckPane = plugin("rcarmo.puck").sidePart<Spot | undefined>("pane");
export const route: RouteShape<Spot | undefined> = {
	parse(segments) {
		if (segments.length === 0 || (segments.length === 1 && !segments[0])) return { value: undefined, inner: [] };
		const [kind, id, artboard, layer, ...pathParts] = segments;
		if (
			segments.length < 4 ||
			(artboard !== "~" && (!artboard || !validId(artboard))) ||
			(layer !== "~" && (!layer || !validId(layer) || artboard === "~"))
		)
			return undefined;
		const pick = {
			...(artboard && artboard !== "~" ? { board: artboard } : {}),
			...(layer && layer !== "~" ? { node: layer } : {}),
		};
		if (kind === "t" && pathParts.length === 0 && id && !checkValue(CanvasId, id))
			return { value: { kind: "thing", thing: id as CanvasId, ...pick }, inner: [] };
		if (kind !== "f" || !id || checkValue(MachineId, id)) return undefined;
		const path = segmentsPath(pathParts);
		if (!path || !isFullPath(path) || path.length > 4096 || !isDesignPath(path)) return undefined;
		return { value: { kind: "file", machine: id as MachineId, path, ...pick }, inner: [] };
	},
	format(value) {
		const spot = typeof value === "string" ? parseSpot(value) : value;
		if (!spot) return [];
		const selection = [spot.board ?? "~", spot.node ?? "~"];
		return spot.kind === "file"
			? ["f", spot.machine, ...selection, ...pathSegments(spot.path)]
			: ["t", spot.thing, ...selection];
	},
};
