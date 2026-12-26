import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { SessionTab } from "@earendil-works/pi-roam/v1/web/coding";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";

/** Select closable side tabs in one area, optionally matching their decoded route pieces. */
export function closableSidePaneIds(
	views: readonly Pick<SessionTab, "pane" | "closable">[],
	part: string,
	matchesRoute?: (piece: readonly string[]) => boolean,
): PaneId[] {
	const prefix = `side:${part}`;
	const descendantPrefix = `${prefix}/`;
	return views
		.filter(({ pane, closable }) => {
			if (!closable) return false;
			if (pane === prefix) return matchesRoute === undefined;
			if (!pane.startsWith(descendantPrefix)) return false;
			if (matchesRoute === undefined) return true;
			try {
				// An encoded slash belongs to its segment, not to the route structure.
				return matchesRoute(pane.slice(descendantPrefix.length).split("/").map(decodeURIComponent));
			} catch {
				return false;
			}
		})
		.map(({ pane }) => pane);
}

/** Select one exact closable Thing tab, never a side entry, another Thing, or the transcript. */
export function closableThingPaneId(
	views: readonly Pick<SessionTab, "pane" | "kind" | "closable">[],
	thing: ThingId,
): PaneId | undefined {
	// Pi Roam 1.10 and 1.11 coding/area-grid.ts use this exact ID for a Thing (not a route prefix).
	return views.find((view) => view.kind === "thing" && view.closable && view.pane === `thing:${thing}`)?.pane;
}
