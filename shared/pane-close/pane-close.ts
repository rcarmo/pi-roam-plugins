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
