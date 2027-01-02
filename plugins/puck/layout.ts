// Geometry only: the live Elanor renderer and static export use the same box and slot rules.
import type { VisualProps } from "./model.ts";

export const layoutOf = (props: Pick<VisualProps, "layout"> | undefined) => props?.layout ?? "free";

export function layerBox(props: Pick<VisualProps, "x" | "y" | "width" | "height">, flow: boolean) {
	return {
		boxSizing: "border-box" as const,
		flex: "0 0 auto",
		position: flow ? ("relative" as const) : ("absolute" as const),
		...(flow ? {} : { left: props.x, top: props.y }),
		width: props.width,
		height: props.height,
	};
}

/** In a free slot the child origin is the slot's padding edge; flow uses its content box. */
export function childSlot(props: Pick<VisualProps, "layout" | "padding" | "gap" | "align" | "columns" | "wrap">) {
	const layout = layoutOf(props);
	const base = {
		position: "relative" as const,
		boxSizing: "border-box" as const,
		width: "100%",
		height: "100%",
		padding: props.padding,
	};
	if (layout === "free") return base;
	const flow = { ...base, gap: props.gap, alignItems: props.align };
	return layout === "grid"
		? { ...flow, display: "grid", gridTemplateColumns: `repeat(${props.columns ?? 2}, minmax(0, 1fr))` }
		: {
				...flow,
				display: "flex",
				flexDirection: layout,
				flexWrap: props.wrap ? ("wrap" as const) : ("nowrap" as const),
			};
}

/** Card paint, including border, lives inside the layer, around the same slot as all other containers. */
export const cardShell = {
	boxSizing: "border-box",
	width: "100%",
	height: "100%",
	display: "flex",
	flexDirection: "column",
	minWidth: 0,
} as const;

const pixelValues = new Set(["width", "height", "left", "top", "padding", "gap", "minWidth"]);
/** Values come from the bounded Design schema or the constants above. HTML attribute escaping is still the caller's job. */
export function layoutCss(style: Record<string, string | number | undefined>) {
	return Object.entries(style)
		.flatMap(([name, value]) => {
			if (value === undefined) return [];
			const property = name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
			return `${property}:${value}${typeof value === "number" && pixelValues.has(name) ? "px" : ""};`;
		})
		.join("");
}
