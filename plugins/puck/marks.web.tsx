const glyphs = {
	select: "M4 2 L16 11 H10 L8 17 Z",
	pan: "M6 11V5a1 1 0 0 1 2 0v4-6a1 1 0 0 1 2 0v6-5a1 1 0 0 1 2 0v5-2a1 1 0 0 1 2 0v5a4 4 0 0 1-4 4H9l-5-5a1 1 0 0 1 1.4-1.4L6 11Z",
	undo: "M8 4 L3 9 L8 14 M3 9 H13 A4 4 0 0 1 13 17 H10",
	redo: "M12 4 L17 9 L12 14 M17 9 H7 A4 4 0 0 0 7 17 H10",
	paste: "M8 3H4v14h12V3h-4 M7 2h6v4H7z M7 11h6",
	import: "M3 12v5h14v-5 M10 3v9 M6 7l4-4 4 4",
	outline: "M3 3h14v14H3z",
	add: "M10 3v14 M3 10h14",
	phone: "M6 2h8v16H6z M9 16h2",
	tablet: "M4 2h12v16H4z M9 16h2",
	desktop: "M2 3h16v11H2z M10 14v3 M6 17h8",
	heading: "M5 4v12 M15 4v12 M5 10h10",
	text: "M3 4h14 M3 8h14 M3 12h14 M3 16h8",
	ellipse: "M10 3a7 7 0 1 1 0 14 7 7 0 1 1 0-14z",
	divider: "M3 10h14",
	art: "M3 3h14v14H3z M3 14l4-4 2 2 4-5 4 5",
	button: "M3 6h14v8H3z M7 10h6",
	input: "M3 6h14v8H3z M6 8v4",
	switch: "M5 7h10a3 3 0 0 1 0 6H5a3 3 0 0 1 0-6z M12 7v6",
	checkbox: "M4 4h12v12H4z m3 6 2 2 4-4",
	trend: "M3 15l4-5 3 2 6-7",
	target: "M3 6h14v8H3z m8 3 2 2 2-2",
	zoom: "M3 10h4 M9 10h2 M13 10h4 M15 8v4",
	group: "M2 5h11v11H2z M7 2h11v11 M7 5V2 M13 13h5",
	ungroup: "M2 2h7v7H2z M11 11h7v7h-7z M12 4h4v4 M4 12v4h4",
	frame: "M3 3h14v14H3z M3 7h14",
	flow: "M4 3h12v3H4z M4 9h12v3H4z M4 15h12v2H4z",
	grid: "M3 3h14v14H3z M10 3v14 M3 10h14",
	layer: "m10 3 7 7-7 7-7-7z",
	board: "M2 4h16v12H2z M2 7h16",
	hidden: "M2 2l16 16 M7 5a10 10 0 0 1 11 5 11 11 0 0 1-4 3 M3 7a8 8 0 0 0-1 3 10 10 0 0 0 9 5",
	locked: "M5 9h10v8H5z M7 9V6a3 3 0 0 1 6 0v3 M10 12v2",
	collapsed: "m7 4 6 6-6 6",
	expanded: "m4 7 6 6 6-6",
} as const;

export function PuckMark({ name, size = 16 }: { name: keyof typeof glyphs; size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 20 20"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d={glyphs[name]} />
		</svg>
	);
}

export const blockMark = {
	Frame: "frame",
	Stack: "flow",
	Grid: "grid",
	Card: "board",
	Heading: "heading",
	Text: "text",
	Rectangle: "outline",
	Ellipse: "ellipse",
	Divider: "divider",
	Svg: "art",
	Button: "button",
	Input: "input",
	Switch: "switch",
	Checkbox: "checkbox",
	Sparkline: "trend",
	MetricGrid: "grid",
	TargetPicker: "target",
	ZoomStrip: "zoom",
} as const;
