// Web route contract and side-pane token for `rcarmo.viewer`.

import { checkValue, isFullPath, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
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
	const machine = spot.machine ?? "_";
	if (!isFullPath(spot.path)) {
		// Chord route segments cannot contain slashes. Keep relative and ~/ paths
		// as one escaped segment so the server can resolve them on the target machine.
		return [`${prefix}-relative`, machine, `:${encodeURIComponent(spot.path)}`];
	}
	return [prefix, machine, ...pathSegments(spot.path)];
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
	const prefix = segments[0];
	const relative = prefix === "file-relative" || prefix === "tree-relative";
	if ((prefix === "file" || prefix === "tree" || relative) && segments.length >= 2) {
		const machineSeg = segments[1]!;
		const machine =
			machineSeg !== "_" && checkValue(MachineId, machineSeg) === undefined ? (machineSeg as MachineId) : undefined;
		let path: string | undefined;
		if (relative) {
			const encoded = segments[2];
			if (segments.length !== 3 || !encoded?.startsWith(":")) return undefined;
			try {
				path = decodeURIComponent(encoded.slice(1));
			} catch {
				return undefined;
			}
		} else {
			path = segmentsPath(segments.slice(2));
		}
		if (!path) return undefined;
		return {
			kind: "path",
			...(machine ? { machine } : {}),
			path,
			...(prefix === "tree" || prefix === "tree-relative" ? { tree: true } : {}),
		};
	}
	return undefined;
}

export const viewerPaneRoute: RouteShape<ViewerRouteSpot | undefined> = {
	parse: (segments) => ({ value: parseViewerSpot(segments), inner: [] }),
	format: (spot) => formatViewerSpot(spot as ViewerRouteSpot | string | undefined),
};

export const ViewerPane = viewerWeb.sidePart<ViewerRouteSpot | undefined>("pane");
