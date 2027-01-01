import type { AnyKind, IdOf, Schema } from "@earendil-works/pi-roam/v1";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { decodeThingSpot, encodeThingSpot, hasThingSegment, isThingSpot, type ThingEditorSpot } from "./target.ts";

export function withThingRoute<K extends AnyKind, F>(
	fileRoute: RouteShape<F>,
	idSchema: Schema<IdOf<K>>,
): RouteShape<F | ThingEditorSpot<K>> {
	return {
		parse(segments) {
			if (!hasThingSegment(segments)) return fileRoute.parse(segments);
			const value = decodeThingSpot(segments, idSchema);
			return value && { value, inner: [] };
		},
		format: (value) => (isThingSpot<K>(value) ? [encodeThingSpot(value)] : fileRoute.format(value)),
	};
}
