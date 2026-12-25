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
import { placeNote } from "./callouts.ts";
import {
	applySystemMapFocus,
	buildChevronArrowPath,
	layoutSystemMap,
	type SystemMapEdgeLayout,
	type SystemMapLayout,
	type SystemMapNodeLayout,
	type SystemMapRect,
} from "./layout.ts";
import type { SystemMapChartSpec, SystemMapEdgeStyle, SystemMapFocus, SystemMapSpec } from "./schema.ts";
import type { SystemMapThemeMode } from "./svg.ts";
import styles from "./system-map.module.css";

export type MapCalloutTone = "info" | "warning" | "critical" | "positive";

export interface MapCallout {
	readonly node: string;
	readonly text: string;
	readonly tone?: MapCalloutTone;
}

export interface MapCursor {
	key: string;
	identity?: string;
	name: string;
	x: number;
	y: number;
	glide?: boolean;
	shape?: "arrow" | "dot";
	pulseKey?: string | number;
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
	readonly callouts?: readonly MapCallout[];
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
const FIT_MAX_SCALE = 1.8;
const DRAG_THRESHOLD_PX = 4;

interface AnimBurst {
	readonly seq: number;
	readonly addedNodes: ReadonlySet<string>;
	readonly updatedNodes: ReadonlySet<string>;
	readonly addedEdges: ReadonlySet<string>;
	readonly addedZones: ReadonlySet<string>;
	readonly exitingNodes: readonly SystemMapNodeLayout[];
	readonly exitingEdges: readonly SystemMapEdgeLayout[];
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_BURST: AnimBurst = {
	seq: 0,
	addedNodes: EMPTY_SET,
	updatedNodes: EMPTY_SET,
	addedEdges: EMPTY_SET,
	addedZones: EMPTY_SET,
	exitingNodes: [],
	exitingEdges: [],
};

function nodeSignature(node: SystemMapNodeLayout): string {
	return `${node.title}\0${node.restingSubtitle}\0${node.noteLines.join("\n")}\0${node.status}\0${node.kind}\0${node.chart ? JSON.stringify(node.chart) : ""}`;
}

function reducedMotionPreferred(): boolean {
	return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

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
	callouts = [],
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
	const boundsRef = useRef({ width: 0, height: 0 });
	const autoFitRef = useRef(true);
	const followRef = useRef(follow);
	followRef.current = follow;
	const suppressClickRef = useRef(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const worldRef = useRef<SVGGElement>(null);
	const diagramRef = useRef<SVGGElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const prevLayoutRef = useRef<{ specId: string | undefined; layout: SystemMapLayout } | null>(null);
	const burstSeqRef = useRef(0);
	const [animBurst, setAnimBurst] = useState<AnimBurst>(EMPTY_BURST);
	const dragOriginRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		origX: number;
		origY: number;
		moved: boolean;
		captured: boolean;
		onNode: boolean;
	} | null>(null);

	// Reset uncontrolled focus when switching to a different spec, and re-enable auto-fit for a new map id.
	const prevSpecRef = useRef(spec);
	const prevSpecIdRef = useRef(spec.id);
	useEffect(() => {
		if (prevSpecRef.current !== spec) {
			prevSpecRef.current = spec;
			setUncontrolledFocus(spec.defaultFocus ?? null);
			setHoverNodeId(null);
		}
		if (prevSpecIdRef.current !== spec.id) {
			prevSpecIdRef.current = spec.id;
			autoFitRef.current = true;
		}
	}, [spec]);

	const lockedFocus = controlledFocus !== undefined ? controlledFocus : uncontrolledFocus;
	const effectiveFocus: SystemMapFocus | null = useMemo(() => {
		if (hoverNodeId && !lockedFocus && !pointAt && !highlights.length && !callouts.length) {
			return { node: hoverNodeId };
		}
		return lockedFocus;
	}, [hoverNodeId, lockedFocus, pointAt, highlights.length, callouts.length]);

	const setFocus = useCallback(
		(next: SystemMapFocus | null) => {
			if (controlledFocus === undefined) {
				setUncontrolledFocus(next);
			}
			onFocusChange?.(next);
		},
		[controlledFocus, onFocusChange],
	);

	const baseLayout = useMemo(() => layoutSystemMap(spec, { focus: null }), [spec]);
	const layout = useMemo(
		() => applySystemMapFocus(baseLayout, spec, effectiveFocus),
		[baseLayout, spec, effectiveFocus],
	);
	const layoutSizeRef = useRef({ width: baseLayout.width, height: baseLayout.height });
	layoutSizeRef.current = { width: baseLayout.width, height: baseLayout.height };

	const notesRef = useRef<HTMLDivElement>(null);
	const [noteSizes, setNoteSizes] = useState<{ width: number; height: number }[]>([]);
	// Use actual wrapped Niphra text bounds, including after a font load or pane resize.
	useLayoutEffect(() => {
		const layer = notesRef.current;
		if (!layer || !callouts.length) return;
		const labels = [...layer.querySelectorAll<HTMLElement>("[data-callout]")];
		function measure() {
			const next = labels.map((el) => ({ width: el.offsetWidth, height: el.offsetHeight }));
			setNoteSizes((old) =>
				next.length === old.length && next.every((n, i) => n.width === old[i]?.width && n.height === old[i]?.height)
					? old
					: next,
			);
		}
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		for (const el of labels) observer.observe(el);
		return () => observer.disconnect();
	}, [callouts]);
	const lastRow = Math.max(...baseLayout.nodes.map((n) => n.y + n.h));
	const bottomNotes = callouts.reduce((reserve, c, i) => {
		const n = baseLayout.nodeById.get(c.node);
		return n && n.y + n.h >= lastRow - 1 ? Math.max(reserve, noteSizes[i]?.height ?? 0) : reserve;
	}, 0);
	const computeFit = useCallback(
		(w: number, h: number): ViewportTransform | null => {
			if (w < 20 || h < 20) return null;
			const measured = (diagramRef.current ?? worldRef.current)?.getBBox?.();
			const box =
				measured && measured.width > 0 && measured.height > 0
					? { x: measured.x, y: measured.y, width: measured.width, height: measured.height }
					: { x: 0, y: 0, width: layoutSizeRef.current.width, height: layoutSizeRef.current.height };
			if (!box.width || !box.height) return null;
			const pad = Math.min(24, Math.max(10, Math.min(w, h) * 0.04));
			// Make space for a pinned note without shrinking a map that already has room below it.
			const footer = bottomNotes ? Math.min(h * 0.32, bottomNotes + 22) : pad;
			const scale = Math.max(
				MIN_SCALE,
				Math.min(FIT_MAX_SCALE, (w - pad * 2) / box.width, (h - pad - footer) / box.height),
			);
			return {
				x: w / 2 - (box.x + box.width / 2) * scale,
				y: Math.min(h / 2 - (box.y + box.height / 2) * scale, h - footer - (box.y + box.height) * scale),
				scale,
			};
		},
		[bottomNotes],
	);

	const fitToViewport = useCallback(() => {
		autoFitRef.current = true;
		const el = viewportRef.current;
		if (!el) return;
		const { width: w, height: h } = el.getBoundingClientRect();
		boundsRef.current = { width: w, height: h };
		setBounds((prev) =>
			Math.abs(prev.width - w) < 0.5 && Math.abs(prev.height - h) < 0.5 ? prev : { width: w, height: h },
		);
		const next = computeFit(w, h);
		if (next) setTransform(next);
	}, [computeFit]);

	useLayoutEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const syncSize = () => {
			const { width: w, height: h } = el.getBoundingClientRect();
			const prev = boundsRef.current;
			boundsRef.current = { width: w, height: h };
			setBounds((cur) =>
				Math.abs(cur.width - w) < 0.5 && Math.abs(cur.height - h) < 0.5 ? cur : { width: w, height: h },
			);
			if (w < 20 || h < 20) return;
			if (followRef.current) return;
			if (autoFitRef.current) {
				const next = computeFit(w, h);
				if (next) setTransform(next);
				return;
			}
			// Keep the centred map point steady when a manually zoomed/panned pane changes size.
			if (prev.width >= 20 && prev.height >= 20) {
				setTransform((cur) => {
					const worldCx = (prev.width / 2 - cur.x) / cur.scale;
					const worldCy = (prev.height / 2 - cur.y) / cur.scale;
					return { scale: cur.scale, x: w / 2 - worldCx * cur.scale, y: h / 2 - worldCy * cur.scale };
				});
			}
		};
		syncSize();
		let cancelled = false;
		void document.fonts?.ready?.then(() => {
			if (!cancelled && autoFitRef.current && !followRef.current) syncSize();
		});
		if (typeof ResizeObserver === "undefined") {
			return () => {
				cancelled = true;
			};
		}
		const ro = new ResizeObserver(syncSize);
		ro.observe(el);
		return () => {
			cancelled = true;
			ro.disconnect();
		};
	}, [computeFit]);

	// Detect in-place live edits before browser paint so added/updated/removed items animate smoothly.
	useLayoutEffect(() => {
		const prev = prevLayoutRef.current;
		prevLayoutRef.current = { specId: spec.id, layout: baseLayout };
		if (!prev) return;
		if (prev.layout === baseLayout) return;

		const switchedId = Boolean(prev.specId && spec.id && prev.specId !== spec.id);
		const prevZoneIds = new Set(prev.layout.zones.map((z) => z.id));
		const hasOverlap =
			baseLayout.zones.some((z) => prevZoneIds.has(z.id)) ||
			baseLayout.nodes.some((n) => prev.layout.nodeById.has(n.id));
		if (switchedId || (!hasOverlap && prev.specId !== spec.id)) {
			setAnimBurst(EMPTY_BURST);
			return;
		}

		const addedNodes = new Set<string>();
		const updatedNodes = new Set<string>();
		const movedNodes = new Map<string, { dx: number; dy: number }>();
		for (const node of baseLayout.nodes) {
			const old = prev.layout.nodeById.get(node.id);
			if (!old) {
				addedNodes.add(node.id);
				continue;
			}
			if (nodeSignature(old) !== nodeSignature(node)) {
				updatedNodes.add(node.id);
			}
			const dx = old.x - node.x;
			const dy = old.y - node.y;
			if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
				movedNodes.set(node.id, { dx, dy });
			}
		}
		const exitingNodes = prev.layout.nodes.filter((old) => !baseLayout.nodeById.has(old.id));

		const prevEdges = new Map(prev.layout.edges.map((e) => [e.id, e]));
		const nextEdgeIds = new Set(baseLayout.edges.map((e) => e.id));
		const addedEdges = new Set<string>();
		for (const edge of baseLayout.edges) {
			if (!prevEdges.has(edge.id)) addedEdges.add(edge.id);
		}
		const exitingEdges = prev.layout.edges.filter((old) => !nextEdgeIds.has(old.id));

		const prevZones = new Map(prev.layout.zones.map((z) => [z.id, z]));
		const addedZones = new Set<string>();
		const movedZones = new Map<string, { dx: number; dy: number }>();
		for (const zone of baseLayout.zones) {
			const old = prevZones.get(zone.id);
			if (!old) {
				addedZones.add(zone.id);
			} else if (Math.abs(old.x - zone.x) > 0.5 || Math.abs(old.y - zone.y) > 0.5) {
				movedZones.set(zone.id, { dx: old.x - zone.x, dy: old.y - zone.y });
			}
		}

		if (!reducedMotionPreferred() && diagramRef.current) {
			for (const [id, { dx, dy }] of movedNodes) {
				const el = diagramRef.current.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
				el?.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], {
					duration: 220,
					easing: "cubic-bezier(0.22, 1, 0.36, 1)",
				});
			}
			for (const [id, { dx, dy }] of movedZones) {
				const el = diagramRef.current.querySelector(`[data-zone-id="${CSS.escape(id)}"]`);
				el?.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], {
					duration: 220,
					easing: "cubic-bezier(0.22, 1, 0.36, 1)",
				});
			}
		}

		const hasChanges =
			addedNodes.size > 0 ||
			updatedNodes.size > 0 ||
			addedEdges.size > 0 ||
			addedZones.size > 0 ||
			exitingNodes.length > 0 ||
			exitingEdges.length > 0;
		if (!hasChanges) return;

		const seq = ++burstSeqRef.current;
		setAnimBurst({
			seq,
			addedNodes,
			updatedNodes,
			addedEdges,
			addedZones,
			exitingNodes: reducedMotionPreferred() ? [] : exitingNodes,
			exitingEdges: reducedMotionPreferred() ? [] : exitingEdges,
		});
	}, [baseLayout, spec.id]);
	useEffect(() => {
		const seq = animBurst.seq;
		if (!seq) return;
		const exitTimer = setTimeout(() => {
			setAnimBurst((cur) => (cur.seq === seq ? { ...cur, exitingNodes: [], exitingEdges: [] } : cur));
		}, 200);
		const doneTimer = setTimeout(() => {
			setAnimBurst((cur) => (cur.seq === seq ? EMPTY_BURST : cur));
		}, 520);
		return () => {
			clearTimeout(exitTimer);
			clearTimeout(doneTimer);
		};
	}, [animBurst.seq]);

	// Re-fit when the diagram's dimensions or map identity change while in auto-fit mode.
	useLayoutEffect(() => {
		if (!spec.zones.length || !autoFitRef.current || followRef.current) return;
		if (!baseLayout.width || !baseLayout.height) return;
		const el = viewportRef.current;
		if (!el) return;
		const { width: w, height: h } = el.getBoundingClientRect();
		const next = computeFit(w, h);
		if (next) setTransform(next);
	}, [spec.zones.length, baseLayout.width, baseLayout.height, computeFit]);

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
			bounds.width >= 20 && bounds.height >= 20
				? { x: -x / scale, y: -y / scale, w: bounds.width / scale, h: bounds.height / scale }
				: null,
		);
	}, [bounds, transform, onViewportChange]);
	const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
		autoFitRef.current = false;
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
		function dblclick(e: globalThis.MouseEvent) {
			if ((e.target as Element | null)?.closest("[data-node-interactive='true']")) return;
			onNavigate?.();
			fitToViewport();
		}
		el?.addEventListener("wheel", wheel, { passive: false });
		el?.addEventListener("dblclick", dblclick);
		return () => {
			el?.removeEventListener("wheel", wheel);
			el?.removeEventListener("dblclick", dblclick);
		};
	}, [zoomBy, onNavigate, fitToViewport]);

	useEffect(() => {
		const el = rootRef.current;
		function keydown(event: globalThis.KeyboardEvent) {
			if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable))
				return;
			if (event.key === "+" || event.key === "=") {
				event.preventDefault();
				onNavigate?.();
				zoomBy(1.25);
			} else if (event.key === "-" || event.key === "_") {
				event.preventDefault();
				onNavigate?.();
				zoomBy(1 / 1.25);
			} else if (event.key === "0") {
				event.preventDefault();
				onNavigate?.();
				fitToViewport();
			} else if (event.key === "Escape" && lockedFocus) {
				event.preventDefault();
				setFocus(null);
			}
		}
		el?.addEventListener("keydown", keydown);
		return () => el?.removeEventListener("keydown", keydown);
	}, [onNavigate, zoomBy, fitToViewport, lockedFocus, setFocus]);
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
				autoFitRef.current = false;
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
			const onNode = Boolean(target?.closest("[data-node-interactive='true']"));
			dragOriginRef.current = {
				pointerId: event.pointerId,
				startX: event.clientX,
				startY: event.clientY,
				origX: transform.x,
				origY: transform.y,
				moved: false,
				captured: false,
				onNode,
			};
		},
		[transform.x, transform.y],
	);

	const handlePointerMove = useCallback(
		(event: PointerEvent<HTMLDivElement>) => {
			const drag = dragOriginRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			const dx = event.clientX - drag.startX;
			const dy = event.clientY - drag.startY;
			if (!drag.moved) {
				if (Math.abs(dx) <= DRAG_THRESHOLD_PX && Math.abs(dy) <= DRAG_THRESHOLD_PX) return;
				drag.moved = true;
				autoFitRef.current = false;
				onNavigate?.();
				if (!drag.captured) {
					drag.captured = true;
					try {
						event.currentTarget.setPointerCapture(event.pointerId);
					} catch {
						// Ignore capture failures on synthetic pointers.
					}
				}
				setDragging(true);
			}
			setTransform((prev) => ({
				...prev,
				x: drag.origX + dx,
				y: drag.origY + dy,
			}));
		},
		[onNavigate],
	);

	const handlePointerUp = useCallback(
		(event: PointerEvent<HTMLDivElement>) => {
			const drag = dragOriginRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			dragOriginRef.current = null;
			if (drag.moved) {
				setDragging(false);
				suppressClickRef.current = true;
				setTimeout(() => {
					suppressClickRef.current = false;
				}, 0);
				return;
			}
			if (!drag.onNode && lockedFocus && event.type === "pointerup") {
				setFocus(null);
			}
		},
		[lockedFocus, setFocus],
	);

	const toggleNodeFocus = useCallback(
		(nodeId: string) => {
			if (suppressClickRef.current) return;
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
	const hasStreamedAgent = cursors.some((c) => (c.identity ?? c.key) === agentIdentity);
	const basePointers =
		animBurst.seq > 0
			? cursors.map((c) => ((c.identity ?? c.key) === agentIdentity ? { ...c, pulseKey: animBurst.seq } : c))
			: cursors;
	const pointers: readonly MapCursor[] =
		target && !hasStreamedAgent
			? [
					...basePointers,
					{
						identity: agentIdentity,
						key: agentIdentity,
						name: labels.agent ?? "Agent",
						x: target.x + target.w - 8,
						y: target.y + 3,
						glide: true,
						shape: "arrow",
						pulseKey: animBurst.seq || pointAt || undefined,
					},
				]
			: basePointers;
	const rootClass = [styles.root, className].filter(Boolean).join(" ");
	const dimmedEdges = useMemo(() => layout.edges.filter((e) => e.dimmed), [layout.edges]);
	const activeEdges = useMemo(() => layout.edges.filter((e) => !e.dimmed), [layout.edges]);
	const placedCallouts = useMemo(() => {
		if (!callouts.length) return [];
		const screen = (r: SystemMapRect) => ({
			x: transform.x + r.x * transform.scale,
			y: transform.y + r.y * transform.scale,
			w: r.w * transform.scale,
			h: r.h * transform.scale,
		});
		const obstacles = [...layout.nodes.map(screen), ...layout.zones.map((z) => screen({ ...z, y: z.y + 10, h: 20 }))];
		const notes: SystemMapRect[] = [];
		return callouts.map((c, i) => {
			const node = layout.nodeById.get(c.node);
			const size = noteSizes[i];
			if (!node || !size?.height) return null;
			const card = screen(node);
			if (card.x + card.w < 0 || card.x > bounds.width || card.y + card.h < 0 || card.y > bounds.height) return null;
			const result = placeNote(card, size, bounds, obstacles, notes, callouts.length === 2);
			notes.push(result.box);
			return result;
		});
	}, [callouts, layout, transform, bounds, noteSizes]);

	return (
		<div ref={rootRef} className={rootClass} data-color-scheme={theme === "auto" ? undefined : theme}>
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
						<g ref={diagramRef}>
							{layout.zones.map((zone) => (
								<g
									key={zone.id}
									data-zone-id={zone.id}
									data-change={animBurst.addedZones.has(zone.id) ? "added" : undefined}
									className={animBurst.addedZones.has(zone.id) ? styles.zoneEnter : undefined}
								>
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
										<text
											x={zone.x + zone.w - 15}
											y={zone.y + 25}
											textAnchor="end"
											className={styles.zoneMeta}
										>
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
									<EdgeGraphic
										key={edge.id}
										edge={edge}
										change={animBurst.addedEdges.has(edge.id) ? "added" : undefined}
									/>
								))}
							</g>

							<g data-layer="nodes">
								{layout.nodes.map((node) => (
									<NodeGraphic
										key={node.id}
										node={node}
										change={
											animBurst.addedNodes.has(node.id)
												? "added"
												: animBurst.updatedNodes.has(node.id)
													? "updated"
													: undefined
										}
										changeSeq={animBurst.seq}
										onSelect={toggleNodeFocus}
										onHover={setHoverNodeId}
									/>
								))}
							</g>

							<g data-layer="edges-active">
								{activeEdges.map((edge) => (
									<EdgeGraphic
										key={edge.id}
										edge={edge}
										change={animBurst.addedEdges.has(edge.id) ? "added" : undefined}
									/>
								))}
							</g>
						</g>
						{(animBurst.exitingEdges.length > 0 || animBurst.exitingNodes.length > 0) && (
							<g data-layer="exiting" className={styles.exitingLayer}>
								{animBurst.exitingEdges.map((edge) => (
									<EdgeGraphic key={`exit-${edge.id}`} edge={edge} change="exiting" />
								))}
								{animBurst.exitingNodes.map((node) => (
									<NodeGraphic
										key={`exit-${node.id}`}
										node={node}
										ghost
										onSelect={toggleNodeFocus}
										onHover={setHoverNodeId}
									/>
								))}
							</g>
						)}
						{layout.nodes
							.filter((n) => highlights.includes(n.id) || n.id === pointAt)
							.map((n) => (
								<rect
									data-highlight={n.id}
									key={n.id}
									className={`${styles.highlight} ${styles.annotation}`}
									data-tone={callouts.find((c) => c.node === n.id)?.tone}
									x={n.x}
									y={n.y}
									width={n.w}
									height={n.h}
									rx={8}
								/>
							))}
					</g>
				</svg>
				{callouts.length > 0 && (
					<div ref={notesRef} className={styles.calloutLayer}>
						<svg className={styles.calloutLeader} width={bounds.width} height={bounds.height} aria-hidden="true">
							{placedCallouts.map((p, i) => {
								const c = callouts[i]!;
								return (
									p && (
										<g
											key={`${c.node}:${i}`}
											className={styles.annotation}
											data-tone={c.tone ?? "info"}
											data-leader={c.node}
										>
											<path d={p.path} stroke="var(--sm-bg)" strokeWidth={5} />
											<path d={p.path} stroke="currentColor" strokeWidth={2} />
											<circle
												cx={p.pin.x}
												cy={p.pin.y}
												r={4.5}
												fill="currentColor"
												stroke="var(--sm-bg)"
												strokeWidth={1.75}
											/>
										</g>
									)
								);
							})}
						</svg>
						{callouts.map((c, i) => {
							const box = placedCallouts[i]?.box;
							return (
								<div
									key={`${c.node}:${i}`}
									data-callout={c.node}
									data-tone={c.tone ?? "info"}
									className={`${styles.annotation} ${styles.callout}`}
									style={{ left: box?.x, top: box?.y, visibility: box ? "visible" : "hidden" }}
								>
									<strong>{layout.nodeById.get(c.node)?.title}</strong>
									<span>{c.text}</span>
								</div>
							);
						})}
					</div>
				)}
				{pointers.map((p) => (
					<PresenceCursor
						key={p.key}
						identity={p.identity ?? p.key}
						name={p.name}
						x={transform.x + p.x * transform.scale}
						y={transform.y + p.y * transform.scale}
						bounds={bounds}
						glide={p.glide}
						shape={p.shape}
						pulseKey={p.pulseKey}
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
						title={labels.zoomOut ?? "Zoom out"}
						onClick={() => {
							onNavigate?.();
							zoomBy(1 / 1.25);
						}}
					>
						<span aria-hidden="true">−</span>
					</IconButton>
					<IconButton
						aria-label={labels.zoomIn ?? "Zoom in"}
						title={labels.zoomIn ?? "Zoom in"}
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
						title={`${labels.fit ?? "Fit"} (${Math.round(transform.scale * 100)}%)`}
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
	readonly change?: "added" | "updated";
	readonly changeSeq?: number;
	readonly ghost?: boolean;
	readonly onSelect: (id: string) => void;
	readonly onHover: (id: string | null) => void;
}

function NodeGraphic({ node, change, changeSeq, ghost, onSelect, onHover }: NodeGraphicProps) {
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

	const body = (
		<>
			<rect x={node.x} y={node.y} width={node.w} height={node.h} rx={8} className={rectClass} />
			{change && (
				<rect
					key={`${node.id}-flash-${changeSeq ?? 0}`}
					x={node.x - 2}
					y={node.y - 2}
					width={node.w + 4}
					height={node.h + 4}
					rx={9.5}
					className={styles.changeFlash}
				/>
			)}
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
		</>
	);

	if (ghost) {
		return <g className={styles.nodeExit}>{body}</g>;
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
			data-change={change}
			className={[
				styles.nodeInteractive,
				node.dimmed ? styles.dim : "",
				change === "added" ? styles.nodeEnter : change === "updated" ? styles.nodeUpdate : "",
			]
				.filter(Boolean)
				.join(" ")}
			onClick={handleClick}
			onKeyDown={handleKeyDown}
			onPointerEnter={(e) => {
				if (e.pointerType === "mouse" && e.buttons === 0) onHover(node.id);
			}}
			onPointerLeave={() => onHover(null)}
		>
			{body}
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
	if (!vals?.length) return null;
	// The first reading is a point, not a trend. Do not invent a previous sample.
	if (vals.length === 1 && chart.type === "sparkline")
		return (
			<circle data-sample="" cx={rect.x + rect.w - 2} cy={rect.y + rect.h / 2} r={2} fill={stroke}>
				<title>{vals[0]}</title>
			</circle>
		);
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

function EdgeGraphic({ edge, change }: { readonly edge: SystemMapEdgeLayout; readonly change?: "added" | "exiting" }) {
	const isSolid = edge.style === "solid-strong" || edge.style === "solid-thin";
	const cls = [
		styles.edge,
		edgeStyleClass(edge.style),
		edge.dimmed ? styles.edgeDim : "",
		change === "added" ? (isSolid ? styles.edgeEnterSolid : styles.edgeEnter) : "",
	]
		.filter(Boolean)
		.join(" ");
	const arrowCls = [
		styles.edge,
		edge.style === "solid-strong"
			? styles.edgeSolidStrong
			: edge.style === "solid-thin"
				? styles.edgeSolidThin
				: styles.edgeDashed,
		edge.dimmed ? styles.edgeDim : "",
		change === "added" ? styles.edgeArrowEnter : "",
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
		<g
			data-edge-id={change === "exiting" ? undefined : edge.id}
			data-change={change === "added" ? "added" : undefined}
			className={change === "exiting" ? styles.edgeExit : undefined}
		>
			{edge.pathD && (
				<path d={edge.pathD} pathLength={change === "added" && isSolid ? 1 : undefined} className={cls} />
			)}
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
