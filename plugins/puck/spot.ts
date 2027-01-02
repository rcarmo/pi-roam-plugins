import { checkValue, isFullPath } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Canvas, CanvasId, type FileTarget } from "./contract.ts";
import { isDesignPath, validId } from "./model.ts";

export type Spot = ((FileTarget & { kind: "file" }) | { kind: "thing"; thing: CanvasId }) & {
	board?: string;
	node?: string;
};
export const identity = (spot: Spot | undefined) =>
	!spot
		? "picker"
		: spot.kind === "file"
			? JSON.stringify([spot.machine, spot.path])
			: JSON.stringify([Canvas.name, spot.thing]);
export const formatSpot = (spot: Spot | undefined) =>
	!spot
		? ""
		: spot.kind === "file"
			? JSON.stringify(["file", spot.machine, spot.path, spot.board ?? "", spot.node ?? ""])
			: JSON.stringify(["thing", spot.thing, spot.board ?? "", spot.node ?? ""]);
export function parseSpot(value?: string): Spot | undefined {
	if (!value || value.length > 5600) return undefined;
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) return undefined;
		const [kind, id, third, fourth, fifth] = parsed as string[];
		function selection(board?: string, node?: string) {
			if ((board && !validId(board)) || (node && (!board || !validId(node)))) throw new Error("Invalid selection");
			return { ...(board ? { board } : {}), ...(node ? { node } : {}) };
		}
		if (kind === "thing" && parsed.length === 4 && id !== undefined && !checkValue(CanvasId, id))
			return { kind, thing: id as CanvasId, ...selection(third, fourth) };
		if (
			kind === "file" &&
			parsed.length === 5 &&
			id !== undefined &&
			!checkValue(MachineId, id) &&
			third &&
			third.length <= 4096 &&
			isFullPath(third) &&
			isDesignPath(third)
		)
			return { kind, machine: id as MachineId, path: third, ...selection(fourth, fifth) };
	} catch {
		/* malformed routes do not open a design */
	}
	return undefined;
}
