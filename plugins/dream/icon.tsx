// Generated theme-adaptive Pi Mosaic & Wire icon component for `dream` (see DESIGN.md).
import type { SVGProps } from "react";

export interface DreamIconProps extends SVGProps<SVGSVGElement> {
	readonly size?: number | string;
}

export function DreamIcon({ size = 20, ...props }: DreamIconProps) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	const rawSize = props.width ?? size;
	const numericSize = typeof rawSize === "number" ? rawSize : Number.parseFloat(String(rawSize));
	const compact = Number.isFinite(numericSize) && numericSize <= 24;
	return (
		<svg
			{...props}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			data-dream-icon=""
			fill="none"
			focusable={props.focusable ?? "false"}
			height={props.height ?? size}
			role={props.role ?? (named ? "img" : undefined)}
			viewBox={compact ? "8 8 48 48" : "0 0 64 64"}
			width={rawSize}
			xmlns="http://www.w3.org/2000/svg"
		>
			{compact ? null : (
				<>
					<rect
						fill="var(--pmw-bg, var(--semantic-color-background-surface))"
						height="60"
						rx="14"
						stroke="var(--pmw-frame, var(--semantic-color-border-secondary))"
						strokeWidth="1.5"
						width="60"
						x="2"
						y="2"
					/>
					<path
						d="M10 13V10H13M54 13V10H51M10 51V54H13M54 51V54H51"
						stroke="var(--pmw-frame, var(--semantic-color-border-secondary))"
						strokeLinecap="round"
						strokeWidth="1.2"
					/>
				</>
			)}
			<g
				fill="none"
				stroke={compact ? "var(--pmw-wire, currentColor)" : "var(--pmw-wire, var(--semantic-color-text-primary))"}
				strokeLinecap="round"
				strokeLinejoin="round"
				strokeWidth={compact ? "2.2" : "1.8"}
			>
				<path d="M39 42.5C30.5 42.5 23.5 35.5 23.5 27C23.5 22.8 25.2 19 28 16.2C20.8 17.8 15.5 24.2 15.5 31.8C15.5 40.7 22.8 48 31.7 48C37.6 48 42.8 44.8 45.6 40.1C43.6 41.6 41.4 42.5 39 42.5Z" />
			</g>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="37.5"
				y="16"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="32"
				y="21.5"
			/>
			<rect
				fill="var(--pmw-cyan, var(--semantic-color-icon-information))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="43"
				y="21.5"
			/>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="37.5"
				y="27"
			/>
		</svg>
	);
}
