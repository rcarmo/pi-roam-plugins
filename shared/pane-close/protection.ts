import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import type { PaneId } from "@earendil-works/pi-roam/v1/web/layout";
import { useLayoutEffect } from "react";

// The area ref is stable for the life of one device's session area. Count even duplicate
// route identities separately so unmounting one tab cannot unprotect another tab.
const protectedByArea = new WeakMap<object, Map<string, number>>();
const registryKey = (part: string, key: string) => JSON.stringify([part, key]);

/** Protect a mounted draft from a plugin's agent-driven close; this does not change host tab actions. */
export function usePaneCloseProtection(part: string, key: string | undefined, blocked: boolean): void {
	const area = useSessionTabs()?.area;
	useLayoutEffect(() => {
		if (!area || key === undefined || !blocked) return;
		const registered = protectedByArea.get(area) ?? new Map<string, number>();
		const id = registryKey(part, key);
		protectedByArea.set(area, registered);
		registered.set(id, (registered.get(id) ?? 0) + 1);
		return () => {
			const count = registered.get(id) ?? 0;
			if (count > 1) registered.set(id, count - 1);
			else registered.delete(id);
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
			return key === undefined || !registered.has(registryKey(part, key));
		} catch {
			return true;
		}
	});
}
