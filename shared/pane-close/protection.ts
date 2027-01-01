import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { useLayoutEffect } from "react";

// The area ref is stable for the life of one device's session area. Count even duplicate
// route identities separately so unmounting one tab cannot unprotect another tab.
const protectedByArea = new WeakMap<object, Map<string, Set<() => boolean>>>();
const registryKey = (part: string, key: string) => JSON.stringify([part, key]);

/** Protect a mounted draft from a plugin's agent-driven close; this does not change host tab actions.
 * A live check can also protect edits queued in the same frame as the close request.
 */
export function usePaneCloseProtection(
	part: string,
	key: string | undefined,
	blocked: boolean | (() => boolean),
): void {
	const area = useSessionTabs()?.area;
	useLayoutEffect(() => {
		if (!area || key === undefined || blocked === false) return;
		const registered = protectedByArea.get(area) ?? new Map<string, Set<() => boolean>>();
		const id = registryKey(part, key);
		const check = () => (typeof blocked === "function" ? blocked() : blocked);
		const checks = registered.get(id) ?? new Set<() => boolean>();
		checks.add(check);
		registered.set(id, checks);
		protectedByArea.set(area, registered);
		return () => {
			checks.delete(check);
			if (checks.size === 0) registered.delete(id);
			if (registered.size === 0) protectedByArea.delete(area);
		};
	}, [area, blocked, key, part]);
}

/** Drop protected candidates previously picked by closableSidePaneIds for this exact part. */
export function unprotectedSidePaneIds(
	area: object,
	ids: readonly PaneId[],
	part: string,
	keyOfPiece: (piece: readonly string[]) => string | undefined,
): readonly PaneId[] {
	const registered = protectedByArea.get(area);
	if (!registered?.size) return ids;
	const prefix = `side:${part}`;
	return ids.filter((id) => {
		if (id !== prefix && !id.startsWith(`${prefix}/`)) return true;
		try {
			const piece =
				id === prefix
					? []
					: id
							.slice(prefix.length + 1)
							.split("/")
							.map(decodeURIComponent);
			const key = keyOfPiece(piece);
			return key === undefined || ![...(registered.get(registryKey(part, key)) ?? [])].some((check) => check());
		} catch {
			return true;
		}
	});
}
