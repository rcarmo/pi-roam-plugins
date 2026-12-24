// Web-only side-part token and route shape for `rcarmo.office` (`~side/rcarmo.office.pane[/<machine>/<path…>]`).

import { checkValue, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import type { OfficeSpot } from "./contract.ts";

export { encodeOfficeShowSpot } from "./contract.ts";

const officeWeb = plugin("rcarmo.office");

export const OfficePane = officeWeb.sidePart<OfficeSpot | undefined>("pane");

export const officePaneRoute: RouteShape<OfficeSpot | undefined> = {
	parse: (segments) => {
		if (segments.length === 0 || (segments.length === 1 && segments[0] === "")) {
			return { value: undefined, inner: [] };
		}
		if (segments.length === 1 && segments[0]!.includes("::")) {
			const sep = segments[0]!.indexOf("::");
			const machineRaw = segments[0]!.slice(0, sep);
			const pathRaw = segments[0]!.slice(sep + 2);
			if (checkValue(MachineId, machineRaw) === undefined && pathRaw.length > 0) {
				return {
					value: { machine: machineRaw as MachineId, path: pathRaw },
					inner: [],
				};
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
		return [spot.machine, ...pathSegments(spot.path)];
	},
};
