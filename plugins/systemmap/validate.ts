import { invalid } from "@earendil-works/pi-roam/v1";
import { cards, checkFocus, parseMap } from "../../shared/system-map/interaction.ts";
import type { SystemMapSpec } from "../../shared/system-map/schema.ts";
import type { Look, Snapshot } from "./contract.ts";

export function validateSpec(spec: SystemMapSpec): void {
	try {
		parseMap(JSON.stringify(spec));
	} catch (error) {
		throw invalid("args", (error instanceof Error ? error.message : "Invalid map").slice(0, 512));
	}
}

export function checkRevision(current: number, expected: number) {
	if (current !== expected)
		throw invalid(
			"args",
			`Map changed: expected revision ${expected}, found ${current}. Read the map again before editing.`,
		);
}

export function validateSelection(
	snapshot: Snapshot,
	selection: Pick<Look, "revision" | "highlights" | "point" | "focus" | "callouts">,
) {
	checkRevision(snapshot.revision, selection.revision);
	const ids = new Set(cards(snapshot.spec).map((n) => n.id));
	if (
		(selection.point !== null && !ids.has(selection.point)) ||
		selection.highlights.some((id) => !ids.has(id)) ||
		(selection.callouts ?? []).some((callout) => !ids.has(callout.node))
	)
		throw invalid("args", "Selection refers to a card that is not on this map.");
	try {
		checkFocus(snapshot.spec, selection.focus);
	} catch {
		throw invalid("args", "Select one existing card or path.");
	}
}
