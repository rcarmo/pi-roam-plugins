import styles from "./presence-cursor.module.css";

export interface PresenceCursorProps {
	/** Stable participant identity, ideally callerKeyOf(caller). Not the display name. */
	readonly identity: string;
	/** The consumer supplies the translated agent name when no display name is available. */
	readonly name: string;
	/** Arrow tip or dot centre in CSS pixels relative to the overlay's positioned parent. */
	readonly x: number;
	readonly y: number;
	/** Optional clipping region in the same coordinates. The label flips near the far edge. */
	readonly bounds?: { readonly width: number; readonly height: number };
	/** Use a natural eased glide when jumping between discrete targets instead of 30fps streamed points. */
	readonly glide?: boolean;
	/** The arrow keeps its tip on the supplied coordinates even when its badge changes sides. */
	readonly shape?: "dot" | "arrow";
	/** Changing this key emits a brief touch ring around the cursor dot as an edit or gesture lands. */
	readonly pulseKey?: string | number;
	readonly className?: string;
}

/** Match the six theme-dependent sender colours used by Pi Roam Canvas. */
export function cursorColor(identity: string): string {
	let hash = 0;
	for (const c of identity) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
	return `var(--semantic-color-text-message-sender-${1 + (hash % 6)})`;
}

/** A display-only overlay. The caller owns transport, expiry and world-to-screen conversion. */
export function PresenceCursor({
	identity,
	name,
	x,
	y,
	bounds,
	shape = "dot",
	glide,
	pulseKey,
	className,
}: PresenceCursorProps) {
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	if (bounds && (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height)) return null;
	const arrow = shape === "arrow";
	const left = bounds && bounds.width - x < Math.min(arrow ? 82 : 150, x);
	const above = arrow && y >= 28;
	return (
		<span
			aria-hidden="true"
			draggable={false}
			data-presence-cursor={identity}
			data-glide={glide || undefined}
			data-shape={shape}
			className={[styles.cursor, className].filter(Boolean).join(" ")}
			style={{ transform: `translate3d(${x - 4}px, ${y - 4}px, 0)`, color: cursorColor(identity) }}
		>
			{arrow && (
				<svg aria-hidden="true" className={styles.arrow} width="25" height="27" viewBox="0 0 25 27">
					<path
						d="M3 3 L22 14 L13.5 15 L17.5 23 L13 25 L9 17 L3.5 23 Z"
						fill="currentColor"
						strokeLinejoin="round"
						strokeWidth="1.8"
					/>
				</svg>
			)}
			{pulseKey !== undefined && <span key={pulseKey} data-presence-pulse="" className={styles.pulse} />}
			{name && (
				<span
					className={styles.label}
					data-left={left}
					data-above={above}
					style={
						bounds
							? {
									top: arrow ? undefined : Math.max(11 - y, Math.min(0, bounds.height - y - 11)),
									maxWidth: Math.max(0, (left ? x : bounds.width - x) - (arrow ? 22 : 10)),
								}
							: undefined
					}
				>
					<span>{name}</span>
				</span>
			)}
		</span>
	);
}
