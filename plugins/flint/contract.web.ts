import { DocumentId, type DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import type { SessionTab } from "@earendil-works/pi-roam/v1/web/coding";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { withThingRoute } from "../../shared/thing-editor/route.web.ts";
import { isThingSpot, type ThingEditorSpot, thingSpotKey } from "../../shared/thing-editor/target.ts";
// Web-only side-part token and route shape for `rcarmo.flint` (`~side/rcarmo.flint.pane[/<machine>/<path…>]`).

import { checkValue, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { encodeFlintSpot, type FlintSpot } from "./contract.ts";

export { encodeFlintSpot } from "./contract.ts";

const flintWeb = plugin("rcarmo.flint");

export type FlintPaneSpot = FlintSpot | ThingEditorSpot<typeof DocumentKind>;

export const FlintPane = flintWeb.sidePart<FlintPaneSpot | undefined>("pane");

/**
 * Route shape for `FlintPane`:
 * - empty (`[]` or `[""]`): opens empty path bar ready to open any file on the session machine
 * - `[machine, ...segments]` (with optional trailing `:line` in a `"spot"` string from `Shows.showPart`): opens that file!
 */
const flintFileRoute: RouteShape<FlintSpot | undefined> = {
	parse: (segments) => {
		if (segments.length === 0 || (segments.length === 1 && segments[0] === "")) {
			return { value: undefined, inner: [] };
		}
		// Support single encoded string emitted by `Shows.showPart({ value })` (`"<machine>:<line>:<path>"`)
		if (segments.length === 1 && segments[0]!.includes(":")) {
			const firstColon = segments[0]!.indexOf(":");
			const secondColon = segments[0]!.indexOf(":", firstColon + 1);
			if (firstColon > 0 && secondColon > firstColon) {
				const machineRaw = segments[0]!.slice(0, firstColon);
				const lineRaw = segments[0]!.slice(firstColon + 1, secondColon);
				const pathRaw = segments[0]!.slice(secondColon + 1);
				if (checkValue(MachineId, machineRaw) === undefined && pathRaw.length > 0) {
					const parsedLine = lineRaw ? Number(lineRaw) : undefined;
					return {
						value: {
							machine: machineRaw as MachineId,
							path: pathRaw,
							...(parsedLine && Number.isInteger(parsedLine) && parsedLine > 0 ? { line: parsedLine } : {}),
						},
						inner: [],
					};
				}
			}
		}

		const [machine, ...names] = segments;
		if (machine === undefined || checkValue(MachineId, machine) !== undefined) return undefined;
		const path = segmentsPath(names);
		if (path === undefined) return undefined;
		return { value: { machine: machine as MachineId, path }, inner: [] };
	},
	format: (spot) => {
		if (!spot) return [];
		if (typeof spot === "string") return spot ? [spot] : [];
		if (spot.line !== undefined) return [encodeFlintSpot(spot)];
		return [spot.machine, ...pathSegments(spot.path)];
	},
};

export const flintPaneRoute = withThingRoute<typeof DocumentKind, FlintSpot | undefined>(flintFileRoute, DocumentId);

export function flintPaneKey(spot: FlintPaneSpot | undefined): string {
	if (isThingSpot(spot)) return thingSpotKey(spot);
	return spot ? JSON.stringify(["file", encodeFlintSpot(spot)]) : "";
}

/** The shared route carries no machine, folder, note, query or selection. */
export const FlintGraphPane = flintWeb.sidePart<undefined>("graph");
export const flintGraphRoute: RouteShape<undefined> = {
	parse: (segments) =>
		segments.length === 0 || (segments.length === 1 && segments[0] === "")
			? { value: undefined, inner: [] }
			: undefined,
	format: () => [],
};
export type LocalGraphStart = {
	readonly machine: import("@earendil-works/pi-roam/v1/environments").MachineId;
	readonly folder: string;
	readonly path: string;
};
export const LocalGraphStartSlot = flintWeb.pageSlot<LocalGraphStart | undefined>("local-graph-start", {
	initial: undefined,
});

/** `tabs: "one"` uses the bare identity, never an encoded note route. */
export function flintGraphCloseTabs(views: readonly Pick<SessionTab, "pane" | "closable">[]) {
	return closableSidePaneIds(views, FlintGraphPane.part).filter((id) => id === `side:${FlintGraphPane.part}`);
}
