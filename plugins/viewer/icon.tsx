// Generated theme-adaptive Pi Mosaic & Wire icon component for `viewer` (see DESIGN.md).
import type { SVGProps } from "react";

export interface ViewerIconProps extends SVGProps<SVGSVGElement> {
	readonly size?: number | string;
}

export function ViewerIcon({ size = 20, ...props }: ViewerIconProps) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	const rawSize = props.width ?? size;
	const numericSize = typeof rawSize === "number" ? rawSize : Number.parseFloat(String(rawSize));
	const compact = Number.isFinite(numericSize) && numericSize <= 24;
	return (
		<svg
			{...props}
			xmlns="http://www.w3.org/2000/svg"
			viewBox={compact ? "8 8 48 48" : "0 0 64 64"}
			width={rawSize}
			height={props.height ?? size}
			fill="none"
			role={props.role ?? (named ? "img" : undefined)}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			focusable={props.focusable ?? "false"}
			data-viewer-icon=""
		>
			{compact ? null : (
				<>
					<rect
						x="2"
						y="2"
						width="60"
						height="60"
						rx="14"
						fill="var(--pmw-bg, var(--semantic-color-background-surface, #F7F7F5))"
						stroke="var(--pmw-frame, var(--semantic-color-border-secondary, #D4D7DF))"
						strokeWidth="1.5"
					/>
					<path
						d="M10 13V10H13M54 13V10H51M10 51V54H13M54 51V54H51"
						stroke="var(--pmw-frame, var(--semantic-color-border-secondary, #D4D7DF))"
						strokeWidth="1.2"
						strokeLinecap="round"
					/>
				</>
			)}
			<g
				stroke={
					compact
						? "var(--pmw-wire, currentColor)"
						: "var(--pmw-wire, var(--semantic-color-text-primary, #1D2330))"
				}
				strokeWidth={compact ? "2.2" : "1.8"}
				strokeLinecap="round"
				strokeLinejoin="round"
				fill="none"
			>
				<path d="M14 22V15H21M43 15H50V22M14 42V49H21M43 49H50V42" />
				<polygon points="32,17 45,24.5 45,39.5 32,47 19,39.5 19,24.5" />
				<path d="M19 24.5L32 32L45 24.5M32 32V47" />
			</g>
			<polygon points="32,19.7 35.64,21.8 32,23.9 28.36,21.8" fill="var(--pmw-cyan, #45A3AE)" />
			<polygon points="36.68,22.4 40.32,24.5 36.68,26.6 33.04,24.5" fill="var(--pmw-blue, #3683AA)" />
			<polygon points="32,25.1 35.64,27.2 32,29.3 28.36,27.2" fill="var(--pmw-cyan, #45A3AE)" />
			<polygon points="21.34,28.55 24.98,30.65 24.98,34.85 21.34,32.75" fill="var(--pmw-blue, #3683AA)" />
			<polygon points="26.02,31.25 29.66,33.35 29.66,37.55 26.02,35.45" fill="var(--pmw-cyan, #45A3AE)" />
			<polygon points="21.34,33.95 24.98,36.05 24.98,40.25 21.34,38.15" fill="var(--pmw-blue, #3683AA)" />
			<polygon points="26.02,36.65 29.66,38.75 29.66,42.95 26.02,40.85" fill="var(--pmw-coral, #E26B63)" />
			<polygon points="34.34,33.35 37.98,31.25 37.98,35.45 34.34,37.55" fill="var(--pmw-coral, #E26B63)" />
			<polygon points="39.02,30.65 42.66,28.55 42.66,32.75 39.02,34.85" fill="var(--pmw-yellow, #DC9D26)" />
			<polygon points="34.34,38.75 37.98,36.65 37.98,40.85 34.34,42.95" fill="var(--pmw-yellow, #DC9D26)" />
		</svg>
	);
}
