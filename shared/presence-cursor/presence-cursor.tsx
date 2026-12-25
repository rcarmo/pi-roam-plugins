import styles from "./presence-cursor.module.css";

export interface PresenceCursorProps {
	/** Stable participant identity, ideally callerKeyOf(caller). Not the display name. */
	readonly identity: string;
	/** The consumer supplies the translated agent name when no display name is available. */
	readonly name: string;
	/** Dot centre in CSS pixels relative to the overlay's positioned parent. */
	readonly x: number;
	readonly y: number;
	/** Optional clipping region in the same coordinates. The label flips near the far edge. */
	readonly bounds?: { readonly width: number; readonly height: number };
	/** Use a natural eased glide when jumping between discrete targets instead of 30fps streamed points. */
	readonly glide?: boolean;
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
export function PresenceCursor({ identity, name, x, y, bounds, glide, pulseKey, className }: PresenceCursorProps) {
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	if (bounds && (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height)) return null;
	return (
		<span
			aria-hidden="true"
			data-presence-cursor={identity}
			data-glide={glide || undefined}
			className={[styles.cursor, className].filter(Boolean).join(" ")}
			style={{ left: x, top: y, color: cursorColor(identity) }}
		>
			{pulseKey !== undefined && <span key={pulseKey} data-presence-pulse="" className={styles.pulse} />}
			{name && (
				<span
					className={styles.label}
					data-left={bounds && bounds.width - x < Math.min(150, x)}
					style={
						bounds
							? {
									top: Math.max(11 - y, Math.min(0, bounds.height - y - 11)),
									maxWidth: Math.max(0, Math.max(x, bounds.width - x) - 10),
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
