// Adapted from Kurowire v0.16.1 controls/minimap.tsx. See ../kurowire-MIT.txt.
import { type PointerEvent, useCallback, useMemo, useRef } from "react";
import { type Box, boundsOf, centreOf, type Placed, type Point } from "../viewport/geometry.ts";
import styles from "./navigation-controls.module.css";
import { OVERVIEW_SIZE, type OverviewProjection, projectOverview, validBox } from "./overview-projection.ts";

export type OverviewMark = Placed & { readonly selected?: boolean };
export type PeerOutline = Placed & { readonly label: string; readonly following?: boolean };
const MAX_PEERS = 8;

/** A local view of the visible map. Callers may pass already admitted, view-scoped peer rectangles. */
export function OverviewMap({
	grid,
	marks,
	visible,
	peers = [],
	label,
	instructions,
	onCentre,
}: {
	readonly grid?: boolean;
	readonly marks: readonly OverviewMark[];
	readonly visible: Box;
	readonly peers?: readonly PeerOutline[];
	readonly label: string;
	readonly instructions: string;
	readonly onCentre: (point: Point) => void;
}) {
	const pointer = useRef<{ id: number; projection: OverviewProjection } | undefined>(undefined);
	// If the diagram becomes unsized, the capture element goes away with it.
	const clearDetachedCapture = useCallback((button: HTMLButtonElement | null) => {
		if (!button) pointer.current = undefined;
	}, []);
	const content = useMemo(() => marks.filter(validBox), [marks]);
	const home = useMemo(() => boundsOf(content), [content]);
	// Draw against the live camera while the pointer retains its capture-time inverse.
	const projection = home && projectOverview([home], visible);
	if (!home || !projection) return null;
	const go = (event: PointerEvent<HTMLButtonElement>, mapping: OverviewProjection) => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (!(rect.width > 0 && rect.height > 0)) return;
		onCentre(
			mapping.worldAt({
				x: Math.min(1, Math.max(0, (event.clientX - rect.x) / rect.width)) * OVERVIEW_SIZE.width,
				y: Math.min(1, Math.max(0, (event.clientY - rect.y) / rect.height)) * OVERVIEW_SIZE.height,
			}),
		);
	};
	const finish = (target: HTMLButtonElement, id: number) => {
		if (pointer.current?.id !== id) return;
		pointer.current = undefined;
		if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
	};
	const end = (event: PointerEvent<HTMLButtonElement>) => finish(event.currentTarget, event.pointerId);
	const rect = (box: Box) => {
		const { x, y, w, h } = projection.project(box);
		return { x, y, width: w, height: h };
	};
	const shownPeers = peers.filter(validBox).slice(0, MAX_PEERS);
	return (
		<button
			aria-description={instructions}
			aria-label={label}
			className={styles.overview}
			data-grid={grid || undefined}
			data-canvas-navigation=""
			onBlur={(event) => {
				if (pointer.current) finish(event.currentTarget, pointer.current.id);
			}}
			onClick={(event) => {
				if (event.detail === 0) onCentre(centreOf(home));
			}}
			onKeyDown={(event) => {
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				if (event.key === "Escape" && pointer.current) {
					event.preventDefault();
					event.stopPropagation();
					finish(event.currentTarget, pointer.current.id);
					return;
				}
				const { x, y } = centreOf(visible);
				const dx = event.key === "ArrowLeft" ? -visible.w / 4 : event.key === "ArrowRight" ? visible.w / 4 : 0;
				const dy = event.key === "ArrowUp" ? -visible.h / 4 : event.key === "ArrowDown" ? visible.h / 4 : 0;
				if (dx !== 0 || dy !== 0) {
					event.preventDefault();
					event.stopPropagation();
					onCentre({ x: x + dx, y: y + dy });
				}
			}}
			onLostPointerCapture={end}
			onPointerCancel={end}
			onPointerDown={(event) => {
				if (!event.isPrimary || event.button !== 0 || pointer.current) return;
				event.stopPropagation();
				try {
					event.currentTarget.setPointerCapture(event.pointerId);
				} catch {
					return;
				}
				pointer.current = { id: event.pointerId, projection };
				go(event, projection);
			}}
			onPointerMove={(event) => {
				if (pointer.current?.id !== event.pointerId) return;
				event.stopPropagation();
				go(event, pointer.current.projection);
			}}
			onPointerUp={end}
			ref={clearDetachedCapture}
			type="button"
		>
			<svg
				aria-hidden="true"
				focusable="false"
				viewBox={`0 0 ${OVERVIEW_SIZE.width} ${OVERVIEW_SIZE.height}`}
				preserveAspectRatio="none"
			>
				{content.map((mark) => (
					<rect
						{...rect(mark)}
						className={styles.mark}
						data-selected={mark.selected || undefined}
						key={mark.id}
						rx={grid ? 1.5 : 1}
					/>
				))}
				{shownPeers.map((peer) => (
					<rect {...rect(peer)} className={styles.peer} data-following={peer.following || undefined} key={peer.id}>
						<title>{peer.label}</title>
					</rect>
				))}
				<rect {...rect(visible)} rx={grid ? 2 : undefined} className={styles.visible} />
			</svg>
		</button>
	);
}
