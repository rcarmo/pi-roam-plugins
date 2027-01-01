import { DocumentId, type DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { withThingRoute } from "../../shared/thing-editor/route.web.ts";
import { isThingSpot, type ThingEditorSpot, thingSpotKey } from "../../shared/thing-editor/target.ts";
// Web-only side-part token and route shape for `rcarmo.editor` (`~side/rcarmo.editor.pane[/<machine>/<path…>]`).

import { checkValue, pathSegments, segmentsPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

export { filePaneTarget } from "../../shared/workspace-finder/file-pane-target.web.ts";

import { type EditorSpot, encodeShowPartSpot } from "./contract.ts";

export { encodeShowPartSpot } from "./contract.ts";

const editorWeb = plugin("rcarmo.editor");

export type EditorPaneSpot = EditorSpot | ThingEditorSpot<typeof DocumentKind>;

export const EditorPane = editorWeb.sidePart<EditorPaneSpot | undefined>("pane");

/**
 * Route shape for `EditorPane`:
 * - empty (`[]` or `[""]`): opens empty path bar ready to open any file on the session machine
 * - `[machine, ...segments]` (with optional trailing `:line` in a `"spot"` string from `Shows.showPart`): opens that file!
 */
const editorFileRoute: RouteShape<EditorSpot | undefined> = {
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
		if (spot.line !== undefined) return [encodeShowPartSpot(spot)];
		return [spot.machine, ...pathSegments(spot.path)];
	},
};

export const editorPaneRoute = withThingRoute<typeof DocumentKind, EditorSpot | undefined>(editorFileRoute, DocumentId);

export function editorPaneKey(spot: EditorPaneSpot | undefined): string {
	if (isThingSpot(spot)) return thingSpotKey(spot);
	return spot ? JSON.stringify(["file", encodeShowPartSpot(spot)]) : "";
}
