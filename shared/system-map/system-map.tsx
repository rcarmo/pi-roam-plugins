import { Button, IconButton, SegmentedControl } from "@earendil-works/elanor-react";
import {
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { PresenceCursor } from "../presence-cursor/presence-cursor.tsx";
import {
	buildChevronArrowPath,
	layoutSystemMap,
	type SystemMapEdgeLayout,
	type SystemMapNodeLayout,
	type SystemMapRect,
} from "./layout.ts";
import type { SystemMapChartSpec, SystemMapEdgeStyle, SystemMapFocus, SystemMapSpec } from "./schema.ts";
import type { SystemMapThemeMode } from "./svg.ts";
import styles from "./system-map.module.css";

export interface MapCursor {
	key: string;
	identity?: string;
	name: string;
	x: number;
	y: number;
}
export interface MapHandle {
	fit(): void;
	zoom(factor: number): void;
	reveal(id: string): void;
	view(): ViewportTransform;
}
export interface SystemMapProps {
	readonly ref?: Ref<MapHandle>;
	readonly heading?: ReactNode;
	readonly actions?: ReactNode;
	readonly highlights?: readonly string[];
	readonly pointAt?: string | null;
	readonly cursors?: readonly MapCursor[];
	readonly agentIdentity?: string;
	readonly onPointer?: (point: { x: number; y: number; node: string | null } | null) => void;
	readonly onViewChange?: (view: ViewportTransform) => void;
	/** The visible rectangle in map coordinates, independent of pane dimensions. */
	readonly onViewportChange?: (viewport: SystemMapRect | null) => void;
	readonly follow?: SystemMapRect | null;
	/** Local camera gestures let a viewer leave follow mode. */
	readonly onNavigate?: () => void;
	readonly labels?: Partial<Record<"fit" | "zoomIn" | "zoomOut" | "all" | "agent" | "zoom" | "map", string>>;
	readonly spec: SystemMapSpec;
	readonly focus?: SystemMapFocus | null;
	readonly onFocusChange?: (next: SystemMapFocus | null) => void;
	readonly theme?: SystemMapThemeMode;
	readonly className?: string;
}

export interface ViewportTransform {
	readonly x: number;
	readonly y: number;
	readonly scale: number;
}

const MIN_SCALE = 0.04;
const MAX_SCALE = 4;

/** Interactive operational system map canvas with loop slicing, pan/zoom, and theme support. */
export function SystemMap({
	spec,
	focus: controlledFocus,
	onFocusChange,
	theme = "auto",
	className,
	ref,
	heading,
	actions,
	highlights = [],
	pointAt,
	cursors = [],
	agentIdentity = "agent",
	onPointer,
	onViewChange,
	onViewportChange,
	follow,
	onNavigate,
	labels = {},
}: SystemMapProps) {
	const [uncontrolledFocus, setUncontrolledFocus] = useState<SystemMapFocus | null>(() => spec.defaultFocus ?? null);
	const [hoverNodeId, setHoverNodeId] = useState<string | null>(null);
	const [transform, setTransform] = useState<ViewportTransform>({ x: 0, y: 0, scale: 1 });
	const [dragging, setDragging] = useState(false);

	const [bounds, setBounds] = useState({ width: 0, height: 0 });
	const worldRef = useRef<SVGGElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const dragOriginRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		origX: number;
		origY: number;
		moved: boolean;
	} | null>(null);

	// Reset uncontrolled focus when switching to a different spec id/reference.
	const prevSpecRef = useRef(spec);
	useEffect(() => {
		if (prevSpecRef.current !== spec) {
			prevSpecRef.current = spec;
			setUncontrolledFocus(spec.defaultFocus ?? null);
			setHoverNodeId(null);
		}
	}, [spec]);

	const lockedFocus = controlledFocus !== undefined ? controlledFocus : uncontrolledFocus;
	const effectiveFocus: SystemMapFocus | null = useMemo(() => {
		if (hoverNodeId && !lockedFocus && !pointAt && !highlights.length) {
			return { node: hoverNodeId };
		}
		return lockedFocus;
	}, [hoverNodeId, lockedFocus, pointAt, highlights.length]);

	const setFocus = useCallback(
		(next: SystemMapFocus | null) => {
			if (controlledFocus === undefined) {
				setUncontrolledFocus(next);
			}
			onFocusChange?.(next);
		},
		[controlledFocus, onFocusChange],
	);

	const layout = useMemo(() => layoutSystemMap(spec, { focus: effectiveFocus }), [spec, effectiveFocus]);

	const fitToViewport = useCallback(() => {
		const el = viewportRef.current;
		if (!el || !worldRef.current?.getBBox) return;
		const { width: w, height: h } = el.getBoundingClientRect();
		setBounds({ width: w, height: h });
		const box = worldRef.current.getBBox();
		if (w < 20 || h < 20 || !box.width || !box.height) return;
		const scale = Math.max(MIN_SCALE, Math.min(1.45, (w - 28) / box.width, (h - 28) / box.height));
		setTransform({ x: w / 2 - (box.x + box.width / 2) * scale, y: h / 2 - (box.y + box.height / 2) * scale, scale });
	}, []);
	useLayoutEffect(() => {
		const el = viewportRef.current;
		if (!el || !spec.zones.length) return;
		fitToViewport();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(fitToViewport);
		ro.observe(el);
		return () => ro.disconnect();
	}, [spec, fitToViewport]);
	// Keep the entire remote viewport visible, including when the panes have different aspect ratios.
	const { x, y, w, h } = follow ?? {};
	useLayoutEffect(() => {
		if (x === undefined || y === undefined || !w || !h || !bounds.width || !bounds.height) return;
		const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, bounds.width / w, bounds.height / h));
		setTransform({ x: bounds.width / 2 - (x + w / 2) * scale, y: bounds.height / 2 - (y + h / 2) * scale, scale });
	}, [x, y, w, h, bounds]);
	useEffect(() => {
		onViewChange?.(transform);
	}, [transform, onViewChange]);
	useEffect(() => {
		const { x, y, scale } = transform;
		onViewportChange?.(
			bounds.width && bounds.height
				? { x: -x / scale, y: -y / scale, w: bounds.width / scale, h: bounds.height / scale }
				: null,
		);
	}, [bounds, transform, onViewportChange]);
	const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
		const el = viewportRef.current;
		setTransform((prev) => {
			const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
			if (!el) return { ...prev, scale: nextScale };
			const rect = el.getBoundingClientRect();
			const anchorX = clientX !== undefined ? clientX - rect.left : rect.width / 2;
			const anchorY = clientY !== undefined ? clientY - rect.top : rect.height / 2;
			const worldX = (anchorX - prev.x) / prev.scale;
			const worldY = (anchorY - prev.y) / prev.scale;
			return {
				scale: nextScale,
				x: anchorX - worldX * nextScale,
				y: anchorY - worldY * nextScale,
			};
		});
	}, []);

	useEffect(() => {
		const el = viewportRef.current;
		function wheel(e: WheelEvent) {
			e.preventDefault();
			onNavigate?.();
			zoomBy(Math.exp(-Math.max(-200, Math.min(200, e.deltaY)) * 0.002), e.clientX, e.clientY);
		}
		el?.addEventListener("wheel", wheel, { passive: false });
		return () => el?.removeEventListener("wheel", wheel);
	}, [zoomBy, onNavigate]);
	useImperativeHandle(
		ref,
		() => ({
			fit: fitToViewport,
			zoom: zoomBy,
			view: () => transform,
			reveal(id) {
				const node = layout.nodeById.get(id),
					el = viewportRef.current;
				if (!node || !el) return;
				const { clientWidth: w, clientHeight: h } = el;
				const scale = Math.min(Math.max(1, transform.scale), (w - 36) / node.w, (h - 36) / node.h);
				if (scale > 0)
					setTransform({
						scale,
						x: w / 2 - (node.x + node.w / 2) * scale,
						y: h / 2 - (node.y + node.h / 2) * scale,
					});
			},
		}),
		[fitToViewport, zoomBy, transform, layout],
	);
	const handlePointerDown = useCallback(
		(event: PointerEvent<HTMLDivElement>) => {
			if (event.button !== 0 || !event.isPrimary) return;
			const target = event.target as Element | null;
			if (target?.closest("[data-node-interactive='true']")) return;
			onNavigate?.();
			event.currentTarget.setPointerCapture(event.pointerId);
			dragOriginRef.current = {
				pointerId: event.pointerId,
				startX: event.clientX,
				startY: event.clientY,
				origX: transform.x,
				origY: transform.y,
				moved: false,
			};
			setDragging(true);
		},
		[transform.x, transform.y, onNavigate],
	);

	const handlePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
		const drag = dragOriginRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		const dx = event.clientX - drag.startX;
		const dy = event.clientY - drag.startY;
		if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
			drag.moved = true;
		}
		setTransform((prev) => ({
			...prev,
			x: drag.origX + dx,
			y: drag.origY + dy,
		}));
	}, []);

	const handlePointerUp = useCallback(
		(event: PointerEvent<HTMLDivElement>) => {
			const drag = dragOriginRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			dragOriginRef.current = null;
			setDragging(false);
			if (!drag.moved && lockedFocus && event.type === "pointerup") {
				setFocus(null);
			}
		},
		[lockedFocus, setFocus],
	);

	const toggleNodeFocus = useCallback(
		(nodeId: string) => {
			if (lockedFocus?.node === nodeId) {
				setFocus(null);
			} else {
				setFocus({ node: nodeId });
			}
		},
		[lockedFocus, setFocus],
	);

	const toggleLoopFocus = useCallback(
		(loopId: string) => {
			if (lockedFocus?.loop === loopId) {
				setFocus(null);
			} else {
				setFocus({ loop: loopId });
			}
		},
		[lockedFocus, setFocus],
	);

	const handleAlertClick = useCallback(() => {
		if (!layout.alert) return;
		if (layout.alert.focusLoop) {
			toggleLoopFocus(layout.alert.focusLoop);
		} else if (layout.alert.focusNode) {
			toggleNodeFocus(layout.alert.focusNode);
		}
	}, [layout.alert, toggleLoopFocus, toggleNodeFocus]);

	const target = pointAt ? layout.nodeById.get(pointAt) : undefined;
	const pointers = target
		? [
				...cursors,
				{
					identity: agentIdentity,
					key: agentIdentity,
					name: labels.agent ?? "Pi",
					x: target.x + target.w - 8,
					y: target.y + 3,
				},
			]
		: cursors;
	const rootClass = [styles.root, className].filter(Boolean).join(" ");
	const dimmedEdges = useMemo(() => layout.edges.filter((e) => e.dimmed), [layout.edges]);
	const activeEdges = useMemo(() => layout.edges.filter((e) => !e.dimmed), [layout.edges]);

	return (
		<div className={rootClass} data-color-scheme={theme === "auto" ? undefined : theme}>
			{(heading || actions || layout.headline || layout.alert || layout.loops.length > 0) && (
				<header className={styles.header}>
					<div className={styles.headlineRow}>
						{heading ?? (layout.headline && <h2 className={styles.headline}>{layout.headline}</h2>)}
						{layout.alert && (
							<Button
								density="compact"
								hierarchy="tertiary"
								className={styles.alert}
								disabled={!layout.alert.focusLoop && !layout.alert.focusNode}
								onClick={handleAlertClick}
								iconStart={<span className={styles.alertDot} data-status={layout.alert.status} />}
							>
								{layout.alert.text}
							</Button>
						)}
						{actions}
					</div>
					{layout.loops.length > 0 && (
						<div className={styles.loopList}>
							<SegmentedControl.Root
								density="compact"
								aria-label={layout.loopPrompt}
								value={lockedFocus?.loop ? [`loop:${lockedFocus.loop}`] : lockedFocus ? [] : ["all"]}
								onValueChange={([v]) => setFocus(v?.startsWith("loop:") ? { loop: v.slice(5) } : null)}
							>
								<SegmentedControl.Item value="all">{labels.all ?? "All"}</SegmentedControl.Item>
								{layout.loops.map((loop) => (
									<SegmentedControl.Item key={loop.id} value={`loop:${loop.id}`} title={loop.summary}>
										{loop.label}
									</SegmentedControl.Item>
								))}
							</SegmentedControl.Root>
						</div>
					)}
				</header>
			)}
			<div
				ref={viewportRef}
				className={[styles.viewport, dragging ? styles.viewportDragging : ""].filter(Boolean).join(" ")}
				onPointerCancel={handlePointerUp}
				onLostPointerCapture={handlePointerUp}
				onPointerLeave={() => onPointer?.(null)}
				onPointerDown={handlePointerDown}
				onPointerMove={(e) => {
					handlePointerMove(e);
					if (onPointer) {
						const r = e.currentTarget.getBoundingClientRect();
						onPointer({
							x: (e.clientX - r.left - transform.x) / transform.scale,
							y: (e.clientY - r.top - transform.y) / transform.scale,
							node: (e.target as Element).closest("[data-node-id]")?.getAttribute("data-node-id") ?? null,
						});
					}
				}}
				onPointerUp={handlePointerUp}
			>
				<svg className={styles.canvasSvg} aria-label={layout.headline ?? spec.title ?? labels.map ?? "System Map"}>
					<title>{layout.headline ?? spec.title ?? labels.map ?? "System Map"}</title>
					<g ref={worldRef} transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}>
						{layout.zones.map((zone) => (
							<g key={zone.id} data-zone-id={zone.id}>
								<rect
									x={zone.x}
									y={zone.y}
									width={zone.w}
									height={zone.h}
									rx={12}
									className={[
										styles.zoneRect,
										zone.status === "offline" ? styles.zoneOffline : "",
										zone.dimmed ? styles.zoneDim : "",
									]
										.filter(Boolean)
										.join(" ")}
								/>
								<text
									x={zone.x + 15}
									y={zone.y + 25}
									className={[styles.zoneTitle, zone.dimmed ? styles.dim : ""].filter(Boolean).join(" ")}
								>
									{zone.title}
								</text>
								{zone.meta && (
									<text x={zone.x + zone.w - 15} y={zone.y + 25} textAnchor="end" className={styles.zoneMeta}>
										{zone.meta}
									</text>
								)}
								{zone.sections.map(
									(sec) =>
										sec.label && (
											<text
												key={sec.id}
												x={sec.labelX}
												y={sec.labelY}
												className={[styles.secLabel, zone.dimmed ? styles.dim : ""]
													.filter(Boolean)
													.join(" ")}
											>
												{sec.label}
											</text>
										),
								)}
							</g>
						))}

						<g data-layer="edges-dim">
							{dimmedEdges.map((edge) => (
								<EdgeGraphic key={edge.id} edge={edge} />
							))}
						</g>

						<g data-layer="nodes">
							{layout.nodes.map((node) => (
								<NodeGraphic key={node.id} node={node} onSelect={toggleNodeFocus} onHover={setHoverNodeId} />
							))}
						</g>

						<g data-layer="edges-active">
							{activeEdges.map((edge) => (
								<EdgeGraphic key={edge.id} edge={edge} />
							))}
						</g>
						{layout.nodes
							.filter((n) => highlights.includes(n.id) || n.id === pointAt)
							.map((n) => (
								<rect
									data-highlight={n.id}
									key={n.id}
									className={styles.highlight}
									x={n.x - 3}
									y={n.y - 3}
									width={n.w + 6}
									height={n.h + 6}
									rx={10}
								/>
							))}
					</g>
				</svg>
				{pointers.map((p) => (
					<PresenceCursor
						key={p.key}
						identity={p.identity ?? p.key}
						name={p.name}
						x={transform.x + p.x * transform.scale}
						y={transform.y + p.y * transform.scale}
						bounds={bounds}
					/>
				))}
			</div>
			<div className={styles.hud}>
				<div className={styles.legendPill}>
					{layout.edgeKinds.map((kind) => (
						<span key={kind.id} className={styles.legendEntry}>
							<svg width="16" height="8" aria-hidden="true">
								<line
									x1="0.5"
									y1="4"
									x2="15.5"
									y2="4"
									className={`${styles.edge} ${edgeStyleClass(kind.style)}`}
								/>
							</svg>
							<span>{kind.label}</span>
						</span>
					))}
				</div>
				<div className={styles.zoomPill} role="toolbar" aria-label={labels.zoom ?? "Canvas zoom controls"}>
					<IconButton
						aria-label={labels.zoomOut ?? "Zoom out"}
						onClick={() => {
							onNavigate?.();
							zoomBy(1 / 1.25);
						}}
					>
						<span aria-hidden="true">−</span>
					</IconButton>
					<IconButton
						aria-label={labels.zoomIn ?? "Zoom in"}
						onClick={() => {
							onNavigate?.();
							zoomBy(1.25);
						}}
					>
						<span aria-hidden="true">+</span>
					</IconButton>
					<Button
						hierarchy="tertiary"
						density="compact"
						onClick={() => {
							onNavigate?.();
							fitToViewport();
						}}
					>
						{labels.fit ?? "Fit"}
					</Button>
				</div>
			</div>
		</div>
	);
}

interface NodeGraphicProps {
	readonly node: SystemMapNodeLayout;
	readonly onSelect: (id: string) => void;
	readonly onHover: (id: string | null) => void;
}

function NodeGraphic({ node, onSelect, onHover }: NodeGraphicProps) {
	const handleClick = (event: MouseEvent<SVGGElement>) => {
		event.stopPropagation();
		onSelect(node.id);
	};

	const handleKeyDown = (event: KeyboardEvent<SVGGElement>) => {
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			onSelect(node.id);
		}
	};

	const rectClass = [
		styles.cardRect,
		node.selected ? styles.cardSelected : node.active ? styles.cardActive : "",
		node.status === "warning" && !node.selected ? styles.cardWarn : "",
	]
		.filter(Boolean)
		.join(" ");

	let textY = node.y + 22.5;
	const titleRows: { key: string; y: number; text: string }[] = [];
	for (let i = 0; i < node.titleLines.length; i++) {
		const line = node.titleLines[i]!;
		titleRows.push({ key: `${node.id}-t-${textY}-${line}`, y: textY, text: line });
		if (i < node.titleLines.length - 1) textY += 16;
	}

	const subtitleRows: { key: string; y: number; text: string }[] = [];
	if (node.subtitleLines.length > 0) {
		textY += 16.5;
		for (let i = 0; i < node.subtitleLines.length; i++) {
			const line = node.subtitleLines[i]!;
			subtitleRows.push({ key: `${node.id}-s-${textY}-${line}`, y: textY, text: line });
			if (i < node.subtitleLines.length - 1) textY += 14.5;
		}
	}

	const noteRows: { key: string; y: number; text: string }[] = [];
	if (node.noteLines.length > 0) {
		textY += 17;
		for (let i = 0; i < node.noteLines.length; i++) {
			const line = node.noteLines[i]!;
			noteRows.push({ key: `${node.id}-n-${textY}-${line}`, y: textY, text: line });
			if (i < node.noteLines.length - 1) textY += 14;
		}
	}

	return (
		// biome-ignore lint/a11y/useSemanticElements: SVG node groups cannot use HTML <button>.
		<g
			role="button"
			tabIndex={0}
			aria-pressed={node.selected}
			aria-label={`${node.title}${node.activeSubtitle ? `: ${node.activeSubtitle}` : ""}`}
			data-node-id={node.id}
			data-node-interactive="true"
			className={[styles.nodeInteractive, node.dimmed ? styles.dim : ""].filter(Boolean).join(" ")}
			onClick={handleClick}
			onKeyDown={handleKeyDown}
			onPointerEnter={(e) => {
				if (e.pointerType === "mouse" && e.buttons === 0) onHover(node.id);
			}}
			onPointerLeave={() => onHover(null)}
		>
			<rect x={node.x} y={node.y} width={node.w} height={node.h} rx={8} className={rectClass} />
			<NodeGlyph node={node} cx={node.x + 16} cy={node.y + 18.5} />
			{titleRows.map((row) => (
				<text key={row.key} x={node.x + 26} y={row.y} className={styles.cardTitle}>
					{row.text}
				</text>
			))}
			{subtitleRows.map((row) => (
				<text key={row.key} x={node.x + 12} y={row.y} className={styles.cardSub}>
					{row.text}
				</text>
			))}
			{noteRows.map((row) => (
				<text key={row.key} x={node.x + 12} y={row.y} className={styles.cardNote}>
					{row.text}
				</text>
			))}
			{node.chart && node.chartRect && (
				<NodeChart
					chart={node.chart}
					rect={node.chartRect}
					active={node.active && !node.dimmed}
					status={node.status}
				/>
			)}
		</g>
	);
}

function NodeGlyph({ node, cx, cy }: { readonly node: SystemMapNodeLayout; readonly cx: number; readonly cy: number }) {
	const color =
		node.status === "warning"
			? "var(--sm-warn)"
			: node.status === "offline" || node.kind === "stopped"
				? "var(--sm-offline)"
				: node.selected || (node.active && !node.dimmed)
					? "var(--sm-text-strong)"
					: "var(--sm-text-muted)";

	switch (node.kind) {
		case "endpoint":
			return <circle cx={cx} cy={cy} r={3.1} fill="none" stroke={color} strokeWidth={1.3} />;
		case "store":
			return (
				<rect
					x={cx - 3.6}
					y={cy - 3.6}
					width={7.2}
					height={7.2}
					rx={1.5}
					fill="none"
					stroke={color}
					strokeWidth={1.25}
				/>
			);
		case "stopped":
			return <rect x={cx - 3.2} y={cy - 3.2} width={6.4} height={6.4} rx={1.1} fill={color} />;
		default:
			return <circle cx={cx} cy={cy} r={3.2} fill={color} />;
	}
}

function NodeChart({
	chart,
	rect,
	active,
	status,
}: {
	readonly chart: SystemMapChartSpec;
	readonly rect: SystemMapRect;
	readonly active: boolean;
	readonly status: string;
}) {
	const stroke =
		status === "warning" ? "var(--sm-warn)" : active ? "var(--sm-chart-line-active)" : "var(--sm-chart-line)";
	const baseY = rect.y + rect.h - 1;

	if (chart.type === "threshold") {
		const ratio = Math.max(0.15, Math.min(0.85, chart.level ?? 0.45));
		const lineY = rect.y + rect.h * (1 - ratio);
		return (
			<g>
				<line
					x1={rect.x}
					y1={lineY}
					x2={rect.x + rect.w}
					y2={lineY}
					stroke={stroke}
					strokeWidth={1}
					strokeDasharray="2.5 3"
					opacity={0.7}
				/>
				<line
					x1={rect.x}
					y1={baseY}
					x2={rect.x + rect.w}
					y2={baseY}
					stroke="var(--sm-chart-base)"
					strokeWidth={1}
				/>
			</g>
		);
	}

	const vals = chart.values;
	if (!vals || vals.length < 2) return null;
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const v of vals) {
		if (v < min) min = v;
		if (v > max) max = v;
	}
	const span = max - min > 1e-6 ? max - min : 1;

	if (chart.type === "bars") {
		const n = vals.length;
		const gap = Math.min(2.5, (rect.w / n) * 0.25);
		const bw = (rect.w - gap * (n - 1)) / n;
		const barItems: { key: string; x: number; y: number; h: number }[] = [];
		for (let i = 0; i < n; i++) {
			const norm = Math.max(0.08, (vals[i]! - min) / span);
			const bh = Math.max(2, norm * (rect.h - 4));
			const bx = rect.x + i * (bw + gap);
			const by = rect.y + rect.h - 2 - bh;
			barItems.push({ key: `${bx.toFixed(2)}-${bh.toFixed(2)}`, x: bx, y: by, h: bh });
		}
		return (
			<g>
				{barItems.map((bar) => (
					<rect key={bar.key} x={bar.x} y={bar.y} width={bw} height={bar.h} rx={1} fill={stroke} opacity={0.78} />
				))}
				<line
					x1={rect.x}
					y1={baseY}
					x2={rect.x + rect.w}
					y2={baseY}
					stroke="var(--sm-chart-base)"
					strokeWidth={1}
				/>
			</g>
		);
	}

	const plotTop = rect.y + 2;
	const plotH = Math.max(8, rect.h - 5);
	const points = vals
		.map((val, i) => {
			const px = rect.x + (i / (vals.length - 1)) * rect.w;
			const norm = (val - min) / span;
			const py = plotTop + (1 - norm) * plotH;
			return `${px.toFixed(1)},${py.toFixed(1)}`;
		})
		.join(" ");

	const thresholdY =
		chart.level !== undefined ? plotTop + (1 - Math.max(0, Math.min(1, (chart.level - min) / span))) * plotH : null;

	return (
		<g>
			{thresholdY !== null && (
				<line
					x1={rect.x}
					y1={thresholdY}
					x2={rect.x + rect.w}
					y2={thresholdY}
					stroke="var(--sm-chart-base)"
					strokeWidth={1}
					strokeDasharray="2.5 3"
				/>
			)}
			<line x1={rect.x} y1={baseY} x2={rect.x + rect.w} y2={baseY} stroke="var(--sm-chart-base)" strokeWidth={1} />
			<polyline
				points={points}
				fill="none"
				stroke={stroke}
				strokeWidth={1.25}
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</g>
	);
}

function EdgeGraphic({ edge }: { readonly edge: SystemMapEdgeLayout }) {
	const cls = [styles.edge, edgeStyleClass(edge.style), edge.dimmed ? styles.edgeDim : ""].filter(Boolean).join(" ");
	const arrowCls = [
		styles.edge,
		edge.style === "solid-strong"
			? styles.edgeSolidStrong
			: edge.style === "solid-thin"
				? styles.edgeSolidThin
				: styles.edgeDashed,
		edge.dimmed ? styles.edgeDim : "",
	]
		.filter(Boolean)
		.join(" ");

	let endArrow = "";
	let startArrow = "";
	if (edge.points.length >= 2) {
		endArrow = buildChevronArrowPath(edge.points[edge.points.length - 1]!, edge.points[edge.points.length - 2]!, 4.6);
		if (edge.bidirectional) {
			startArrow = buildChevronArrowPath(edge.points[0]!, edge.points[1]!, 4.6);
		}
	}

	return (
		<g data-edge-id={edge.id}>
			{edge.pathD && <path d={edge.pathD} className={cls} />}
			{endArrow && <path d={endArrow} className={arrowCls} style={{ strokeDasharray: "none" }} />}
			{startArrow && <path d={startArrow} className={arrowCls} style={{ strokeDasharray: "none" }} />}
		</g>
	);
}

function edgeStyleClass(style: SystemMapEdgeStyle): string {
	switch (style) {
		case "solid-strong":
			return styles.edgeSolidStrong;
		case "solid-thin":
			return styles.edgeSolidThin;
		case "dashed":
			return styles.edgeDashed;
		case "dotted":
			return styles.edgeDotted;
	}
}
