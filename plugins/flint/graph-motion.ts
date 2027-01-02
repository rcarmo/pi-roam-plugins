import type { Camera, Point } from "../../shared/viewport/geometry.ts";

/** Put a retained paint at the current camera without redrawing it. Both use CSS pixels. */
export function retainedTransform(painted: Camera, current: Camera) {
	return {
		x: (painted.x - current.x) * current.zoom,
		y: (painted.y - current.y) * current.zoom,
		scale: current.zoom / painted.zoom,
	};
}
export type RetainedTransform = ReturnType<typeof retainedTransform>;
export function retainedPick(point: Point, transform: RetainedTransform): Point {
	return { x: (point.x - transform.x) / transform.scale, y: (point.y - transform.y) / transform.scale };
}
export function retainedCss({ x, y, scale }: RetainedTransform) {
	return `translate(${x}px, ${y}px) scale(${scale})`;
}
