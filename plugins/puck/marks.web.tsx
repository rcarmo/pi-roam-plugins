const glyphs = {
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
