// Web route contract and side-pane token for `rcarmo.viewer`.

import { checkValue, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { encodeShowSlot } from "./contract.ts";

export { encodeShowSlot };

const viewerWeb = plugin("rcarmo.viewer");

export type ViewerRouteSpot =
	| {
			readonly kind: "slot";
			readonly slot: string;
	  }
	| {
			readonly kind: "path";
			readonly machine?: MachineId;
			readonly path: string;
			readonly tree?: boolean;
			readonly filter?: string;
			readonly depth?: number;
			readonly watch?: boolean;
	  };

export function formatViewerSpot(spot: ViewerRouteSpot | string | undefined): string[] {
	if (!spot) return [];
	if (typeof spot === "string") {
		if (spot.startsWith("slot:")) {
			const name = spot.slice(5).trim() || "preview";
			return ["slot", name];
		}
		return [spot];
	}
	if (spot.kind === "slot") {
		return ["slot", spot.slot.trim() || "preview"];
	}
	const prefix = spot.tree ? "tree" : "file";
	if (spot.machine) {
		return [prefix, spot.machine, ...pathSegments(spot.path)];
	}
	return [prefix, "_", ...pathSegments(spot.path)];
}

export function parseViewerSpot(segments: readonly string[]): ViewerRouteSpot | undefined {
	if (segments.length === 0 || (segments.length === 1 && segments[0] === "")) {
		return undefined;
	}
	if (segments.length === 1 && segments[0]!.startsWith("slot:")) {
		const slot = segments[0]!.slice(5).trim() || "preview";
		return { kind: "slot", slot };
	}
	if (segments[0] === "slot" && segments[1]) {
		return { kind: "slot", slot: segments[1].trim() || "preview" };
	}
	if ((segments[0] === "file" || segments[0] === "tree") && segments.length >= 3) {
		const isTree = segments[0] === "tree";
		const machineSeg = segments[1]!;
		const machine =
			machineSeg !== "_" && checkValue(MachineId, machineSeg) === undefined ? (machineSeg as MachineId) : undefined;
		const parsedPath = segmentsPath(segments.slice(2));
		if (!parsedPath) return undefined;
		return {
			kind: "path",
			...(machine ? { machine } : {}),
			path: parsedPath,
			...(isTree ? { tree: true } : {}),
		};
	}
	return undefined;
}

export const viewerPaneRoute: RouteShape<ViewerRouteSpot | undefined> = {
	parse: (segments) => ({ value: parseViewerSpot(segments), inner: [] }),
	format: (spot) => formatViewerSpot(spot as ViewerRouteSpot | string | undefined),
};

export const ViewerPane = viewerWeb.sidePart<ViewerRouteSpot | undefined>("pane");
