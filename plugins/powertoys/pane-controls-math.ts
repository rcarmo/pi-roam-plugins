// Pure layout-command constants & keyboard predicate for `rcarmo.powertoys` pane controls.

export type PaneMoveDirection = "left" | "right" | "up" | "down";

export const LAYOUT_COMMANDS = {
	zoom: "pi.layout.zoom",
	splitRight: "pi.layout.split-right",
	splitDown: "pi.layout.split-down",
	move: {
		left: "pi.layout.move-left",
		right: "pi.layout.move-right",
		up: "pi.layout.move-up",
		down: "pi.layout.move-down",
	} satisfies Readonly<Record<PaneMoveDirection, string>>,
} as const;

export function isShiftModEnter(event: {
	readonly key: string;
	readonly shiftKey: boolean;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly altKey: boolean;
	readonly isComposing?: boolean;
}): boolean {
	if (event.isComposing) return false;
	if (event.key !== "Enter" || !event.shiftKey || event.altKey) return false;
	return event.metaKey || event.ctrlKey;
}
