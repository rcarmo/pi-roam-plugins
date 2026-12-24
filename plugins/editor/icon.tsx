// Generated theme-adaptive Pi Mosaic & Wire icon component for `editor` (see DESIGN.md).
import type { SVGProps } from "react";

export interface EditorIconProps extends SVGProps<SVGSVGElement> {
	readonly size?: number | string;
}

export function EditorIcon({ size = 20, ...props }: EditorIconProps) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	const rawSize = props.width ?? size;
	const numericSize = typeof rawSize === "number" ? rawSize : Number.parseFloat(String(rawSize));
	const compact = Number.isFinite(numericSize) && numericSize <= 24;
	return (
		<svg
			{...props}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			data-editor-icon=""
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
				<rect height="34" rx="4" width="42" x="11" y="15" />
				<line x1="11" x2="53" y1="22" y2="22" />
			</g>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="23.6"
				y="26"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="19.8"
				y="29.8"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="16"
				y="33.6"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="19.8"
				y="37.4"
			/>
			<rect
				fill="var(--pmw-coral, var(--semantic-color-text-negative))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="23.6"
				y="41.2"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="35"
				y="26"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="35"
				y="29.8"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="31.2"
				y="33.6"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="27.4"
				y="37.4"
			/>
			<rect
				fill="var(--pmw-yellow, var(--semantic-color-text-warning))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="27.4"
				y="41.2"
			/>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="38.8"
				y="26"
			/>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="42.6"
				y="29.8"
			/>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="46.4"
				y="33.6"
			/>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="42.6"
				y="37.4"
			/>
			<rect
				fill="var(--pmw-blue, var(--semantic-color-icon-information))"
				height="2.8"
				rx="0.8"
				width="2.8"
				x="38.8"
				y="41.2"
			/>
		</svg>
	);
}
