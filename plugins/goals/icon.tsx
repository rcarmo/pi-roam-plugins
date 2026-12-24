// Generated theme-adaptive Pi Mosaic & Wire icon component for `goals` (see DESIGN.md).
import type { SVGProps } from "react";

export interface GoalsIconProps extends SVGProps<SVGSVGElement> {
	readonly size?: number | string;
}

export function GoalsIcon({ size = 20, ...props }: GoalsIconProps) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	const rawSize = props.width ?? size;
	const numericSize = typeof rawSize === "number" ? rawSize : Number.parseFloat(String(rawSize));
	const compact = Number.isFinite(numericSize) && numericSize <= 24;
	return (
		<svg
			{...props}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			data-goals-icon=""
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
				<circle cx="32" cy="32" r="17" />
				<path d="M32 11V16M32 48V53M11 32H16M48 32H53" />
			</g>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="5"
				rx="0.8"
				width="5"
				x="29.5"
				y="23.5"
			/>
			<rect
				fill="var(--pmw-cyan, var(--semantic-color-icon-information))"
				height="5"
				rx="0.8"
				width="5"
				x="23.5"
				y="29.5"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="5"
				rx="0.8"
				width="5"
				x="29.5"
				y="29.5"
			/>
			<rect
				fill="var(--pmw-cyan, var(--semantic-color-icon-information))"
				height="5"
				rx="0.8"
				width="5"
				x="35.5"
				y="29.5"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="5"
				rx="0.8"
				width="5"
				x="29.5"
				y="35.5"
			/>
		</svg>
	);
}
