// Generated theme-adaptive Pi Mosaic & Wire icon component for `notify` (see DESIGN.md).
import type { SVGProps } from "react";

export interface NotifyIconProps extends SVGProps<SVGSVGElement> {
	readonly size?: number | string;
}

export function NotifyIcon({ size = 20, ...props }: NotifyIconProps) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	const rawSize = props.width ?? size;
	const numericSize = typeof rawSize === "number" ? rawSize : Number.parseFloat(String(rawSize));
	const compact = Number.isFinite(numericSize) && numericSize <= 24;
	return (
		<svg
			{...props}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			data-notify-icon=""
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
				<path d="M29 16C22.5 16 18 21 18 27.5V38H40V27.5C40 21 35.5 16 29 16Z" />
				<path d="M14 38H44M25 42A4 4 0 0 0 33 42" />
			</g>
			<rect
				fill="var(--pmw-claw, var(--semantic-color-text-negative))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="42.5"
				y="14"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="48"
				y="14"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="37"
				y="19.5"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="4.5"
				rx="0.8"
				width="4.5"
				x="42.5"
				y="19.5"
			/>
		</svg>
	);
}
