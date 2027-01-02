import { useCommandTakes, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { attachGestures } from "../../shared/canvas-gestures/gestures.ts";
import { OverviewMap } from "../../shared/navigation-controls/overview-map.tsx";
import { ZoomStrip } from "../../shared/navigation-controls/zoom-strip.tsx";
import { CameraStore } from "../../shared/viewport/camera.ts";
import { framed } from "../../shared/viewport/framing.ts";
import { type Box as SceneBox, type ViewSize, viewOf } from "../../shared/viewport/geometry.ts";
import { layoutOf } from "./layout.ts";
import { PuckMark } from "./marks.web.tsx";
import { messages } from "./messages.ts";
import {
	COORD,
	type Design,
	isContainer,
	lookup,
	MAX_EXTENT,
	MIN_EXTENT,
	type Operation,
	type Pick,
	resolvePaint,
} from "./model.ts";
import styles from "./puck.module.css";
import { RenderArtboard } from "./registry.web.tsx";
import { type LayerSelection, type SelectLayers, sameLayer, scopedHit } from "./selection.ts";

const limits = { min: 0.1, max: 4 };
const fitOptions = { ...limits, closest: 1.35, insets: { left: 18, right: 18, top: 50, bottom: 56 } };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));
type Pointer = {
	pointerId: number;
	clientX: number;
	clientY: number;
	target: EventTarget | null;
};
type LayerClick = {
	pick: Pick;
	x: number;
	y: number;
	pointer: number;
	at: number;
	handled?: boolean;
	toggle?: boolean;
	resize?: boolean;
};
type Drag = {
	pointer: number;
	x: number;
	y: number;
	box: SceneBox;
	selection: Pick;
	resize: boolean;
	flow: boolean;
	originX: number;
	originY: number;
	zoom: number;
};

export type CanvasPlacement = { board: string; parent?: string; index?: number; x?: number; y?: number };

export function DesignCanvas(props: {
	design: Design;
	selected?: Pick;
	selection: LayerSelection;
	onSelect: SelectLayers;
	onDrill: (target: Pick) => void;
	placing: boolean;
	onPlace: (target: CanvasPlacement) => void;
	cancelPlacement: () => void;
	edit: (op: Operation) => void;
	onDragDraft: (pending: boolean) => void;
	writable: boolean;
	shown: boolean;
	mode: "select" | "pan" | "preview";
	controls: ReactNode;
}) {
	const { design, selected, selection, writable, shown, mode, controls, placing } = props;
	const { t } = useMessages(messages);
	const commandTakes = useCommandTakes();
	const [camera] = useState(() => new CameraStore({ x: 0, y: 0, zoom: 1 }, limits));
	const [view, setView] = useState(camera.value);
	const [, setSize] = useState<ViewSize>(camera.size);
	const stage = useRef<HTMLElement>(null);
	const drag = useRef<Drag | null>(null);
	const [ghost, setGhost] = useState<SceneBox>();
	const [selectionBox, setSelectionBox] = useState<SceneBox>();
	const [others, setOthers] = useState<{ id: string; box: SceneBox }[]>([]);
	const pointerType = useRef("");
	const clickOrigin = useRef<LayerClick | undefined>(undefined);
	const lastClick = useRef<LayerClick | undefined>(undefined);
	const placementPress = useRef<Pointer | undefined>(undefined);
	const [placementOutline, setPlacementOutline] = useState<SceneBox>();
	const [locked, setLocked] = useState(false);
	const fitted = useRef(false);
	const latest = useRef(props);
	latest.current = props;
	const marks = design.artboards.map((b) => ({
		id: b.id,
		x: b.x,
		y: b.y,
		w: b.width,
		h: b.height,
		selected: b.id === selected?.board,
	}));
	const fit = useCallback(
		(boxes: SceneBox[]) => {
			const next = framed(boxes, camera.size, fitOptions);
			if (next) camera.set(next, "auto-fit");
		},
		[camera],
	);
	const elementOf = useCallback(
		(pick: Pick) =>
			stage.current?.querySelector<HTMLElement>(
				pick.node ? `[data-puck-node="${pick.node}"]` : `[data-puck-artboard="${pick.board}"]`,
			),
		[],
	);
	const rectOf = useCallback(
		(pick: Pick, at = camera.value): SceneBox | undefined => {
			const el = elementOf(pick),
				host = stage.current;
			if (!el || !host) return undefined;
			const rect = el.getBoundingClientRect(),
				outer = host.getBoundingClientRect();
			if (!(rect.width && rect.height)) return undefined;
			const { x, y, zoom } = at;
			return {
				x: x + (rect.left - outer.left) / zoom,
				y: y + (rect.top - outer.top) / zoom,
				w: rect.width / zoom,
				h: rect.height / zoom,
			};
		},
		[camera, elementOf],
	);
	const cancelled = useCallback(() => {
		const active = drag.current,
			el = stage.current;
		if (!active) return false;
		drag.current = null;
		latest.current.onDragDraft(false);
		setGhost(undefined);
		if (el?.hasPointerCapture(active.pointer)) el.releasePointerCapture(active.pointer);
		return true;
	}, []);
	const rawHit = useCallback((target: EventTarget | null): Pick | undefined => {
		if (!(target instanceof Element)) return undefined;

		const board = target.closest<HTMLElement>("[data-puck-board]")?.dataset.puckBoard;
		const node = target.closest<HTMLElement>("[data-puck-node]")?.dataset.puckNode;
		const scope = latest.current.selection.scope;
		if (scope && (scope.board !== board || (scope.node && !target.closest(`[data-puck-node="${scope.node}"]`))))
			return undefined;
		return board ? { board, ...(node ? { node } : {}) } : undefined;
	}, []);
	const hit = useCallback(
		(target: EventTarget | null): Pick | undefined => {
			if (!(target instanceof Element)) return undefined;
			if (target.closest("[data-puck-resize]")) return latest.current.selected;
			const raw = rawHit(target);
			return raw && scopedHit(latest.current.design, raw, latest.current.selection.scope);
		},
		[rawHit],
	);
	const blocked = useCallback((el: Element | null | undefined, target: Pick) => {
		const board = latest.current.design.artboards.find((item) => item.id === target.board);
		if (!board) return true;
		let current = target.node ? lookup(board.data.content, target.node) : undefined;
		if (current?.node.props.locked) return true;
		while (current?.parent) {
			if (current.parent.props.locked) return true;
			current = lookup(board.data.content, current.parent.props.id);
		}
		return !el;
	}, []);
	const start = useCallback(
		(event: Pointer, hold = false) => {
			const { mode, onSelect, writable, design } = latest.current;
			if (mode !== "select" || drag.current || latest.current.placing) return false;
			const pick = hit(event.target);
			if (!pick) return false;
			onSelect(pick);
			const board = design.artboards.find((item) => item.id === pick.board);
			const layer = board && pick.node ? lookup(board.data.content, pick.node) : undefined;
			const target = elementOf(pick),
				box = rectOf(pick);
			if (!writable || !board || !box || blocked(target, pick)) return false;
			const resize = event.target instanceof Element && Boolean(event.target.closest("[data-puck-resize]"));
			const props = layer?.node.props ?? board;
			const flow = Boolean(layer?.parent?.props.layout && layer.parent.props.layout !== "free");
			if (flow && !resize) return false; // Flow position is controlled by the parent and accessible layer ordering.
			const el = stage.current;
			if (!el) return false;
			if (!hold) el.setPointerCapture(event.pointerId);
			el.focus({ preventScroll: true });
			drag.current = {
				pointer: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				zoom: camera.value.zoom,
				box,
				originX: props.x,
				originY: props.y,
				selection: pick,
				resize,
				flow,
			};
			latest.current.onDragDraft(true);
			return true;
		},
		[blocked, camera, elementOf, hit, rectOf],
	);
	function placementFor(event: Pointer) {
		const pick = rawHit(event.target);
		const board = latest.current.design.artboards.find(({ id }) => id === pick?.board);
		if (!board) return;
		const found = pick?.node ? lookup(board.data.content, pick.node) : undefined;
		const node = found && isContainer(found.node.type) ? found.node : found?.parent;
		const outlinePick = { board: board.id, ...(node ? { node: node.props.id } : {}) };
		const element = node
			? stage.current?.querySelector<HTMLElement>(`[data-puck-slot="${node.props.id}"]`)
			: elementOf(outlinePick);
		if (!element || blocked(element, outlinePick)) return;
		const rect = element.getBoundingClientRect();
		if (
			event.clientX < rect.left ||
			event.clientX > rect.right ||
			event.clientY < rect.top ||
			event.clientY > rect.bottom
		)
			return;
		const mode = layoutOf(node?.props);
		const target: CanvasPlacement = { board: board.id, ...(node ? { parent: node.props.id } : {}) };
		if (mode === "free") {
			const { zoom } = camera.value;
			target.x = Math.round((event.clientX - rect.left) / zoom);
			target.y = Math.round((event.clientY - rect.top) / zoom);
		} else {
			const children = node?.props.children ?? [];
			const visible = children.flatMap(({ props }, index) => {
				const box = elementOf({ board: board.id, node: props.id })?.getBoundingClientRect();
				return box?.width && box.height ? [{ box, index }] : [];
			});
			const horizontal = mode === "row";
			const nearest = visible
				.map(({ box, index }) => ({
					index,
					primary: horizontal
						? box.left + box.width / 2 - event.clientX
						: box.top + box.height / 2 - event.clientY,
					cross: horizontal ? box.top + box.height / 2 - event.clientY : box.left + box.width / 2 - event.clientX,
				}))
				.sort((a, b) => Math.hypot(a.primary, a.cross) - Math.hypot(b.primary, b.cross))[0];
			target.index = nearest ? nearest.index + (nearest.primary <= 0 ? 1 : 0) : children.length;
		}
		return { target, box: rectOf(outlinePick, view) };
	}
	function motion(active: Drag, event: Pointer) {
		const dx = (event.clientX - active.x) / active.zoom,
			dy = (event.clientY - active.y) / active.zoom;
		if (Math.hypot(event.clientX - active.x, event.clientY - active.y) < 3) return undefined;
		const { box, originX, originY } = active;
		return active.resize
			? { ...box, w: clamp(box.w + dx, MIN_EXTENT, MAX_EXTENT), h: clamp(box.h + dy, MIN_EXTENT, MAX_EXTENT) }
			: {
					...box,
					x: box.x + clamp(originX + dx, -COORD, COORD) - originX,
					y: box.y + clamp(originY + dy, -COORD, COORD) - originY,
				};
	}
	function finishClick(event: ReactPointerEvent) {
		const before = clickOrigin.current;
		clickOrigin.current = undefined;
		if (
			!before ||
			before.pointer !== event.pointerId ||
			Math.hypot(before.x - event.clientX, before.y - event.clientY) >= 3
		) {
			lastClick.current = undefined;
			return;
		}
		if (!before.handled) latest.current.onSelect(before.pick, before.toggle ? "toggle" : "only");
		if (before.toggle || before.resize || !before.pick.node) {
			lastClick.current = undefined;
			return;
		}
		const previous = lastClick.current;
		if (
			previous &&
			sameLayer(before.pick, previous.pick) &&
			event.timeStamp - previous.at <= 450 &&
			Math.hypot(previous.x - before.x, previous.y - before.y) <= 5
		) {
			lastClick.current = undefined;
			latest.current.onDrill(before.pick);
		} else lastClick.current = { ...before, at: event.timeStamp };
	}
	function move(event: ReactPointerEvent) {
		const active = drag.current;
		if (active?.pointer === event.pointerId) setGhost(motion(active, event));
	}
	function end(event: ReactPointerEvent, save: boolean) {
		const active = drag.current;
		if (!active || active.pointer !== event.pointerId) return;
		cancelled();
		if (!save || !latest.current.writable) return;
		const box = motion(active, event);
		if (!box) return;
		const { board, node } = active.selection;
		const patch = active.resize
			? { width: box.w, height: box.h }
			: { x: active.originX + box.x - active.box.x, y: active.originY + box.y - active.box.y };
		latest.current.edit(node ? { op: "set", board, node, patch } : { op: "set_board", board, patch });
	}
	useEffect(() => {
		const el = stage.current;
		if (!el || !shown) return;
		const size = (width: number, height: number) => {
			if (!width || !height) return;
			camera.resize(width, height);
			setSize(camera.size);
			if (!fitted.current) {
				fitted.current = true;
				fit(latest.current.design.artboards.map((b) => ({ x: b.x, y: b.y, w: b.width, h: b.height })));
			}
		};
		const observer = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			if (rect) size(rect.width, rect.height);
		});
		const stop = camera.subscribe(setView);
		observer.observe(el);
		size(el.clientWidth, el.clientHeight);
		const detach = attachGestures(el, {
			camera,
			wheel: "grid",
			allowCtrlWheel: true,
			pointerAccepts: (e) =>
				latest.current.mode !== "preview" &&
				!latest.current.placing &&
				(e.button === 1 || latest.current.mode === "pan" || e.pointerType === "touch" || !hit(e.target)),
			wheelAccepts: () => !drag.current && latest.current.mode !== "preview",
			touchDrag: (e) => (hit(e.target) ? () => start(e, true) : undefined),
			onStart: cancelled,
			cancelDrag: cancelled,
		});
		return () => {
			cancelled();
			detach();
			observer.disconnect();
			stop();
		};
	}, [camera, shown, fit, cancelled, hit, start]);
	useEffect(() => {
		if (!writable || mode !== "select") cancelled();
	}, [writable, mode, cancelled]);
	useLayoutEffect(() => {
		const previous = stage.current;
		const target = selected && elementOf(selected);
		if (
			!previous ||
			!target ||
			!selected ||
			mode === "preview" ||
			!design.artboards.some((b) => b.id === selected.board)
		) {
			setSelectionBox(undefined);
			setOthers([]);
			return;
		}
		const measure = () => {
			setSelectionBox(rectOf(selected, view));
			setLocked(blocked(target, selected));
			setOthers(
				selection.items.flatMap((pick) => {
					const box = sameLayer(pick, selected) ? undefined : rectOf(pick, view);
					return box ? [{ id: `${pick.board}/${pick.node ?? ""}`, box }] : [];
				}),
			);
		};
		measure();
		const resize = new ResizeObserver(measure);
		resize.observe(target);
		resize.observe(previous);
		for (const pick of selection.items) {
			const layer = elementOf(pick);
			if (layer && layer !== target) resize.observe(layer);
		}
		return () => resize.disconnect();
	}, [design, selected, selection.items, view, mode, blocked, elementOf, rectOf]);
	useEffect(() => {
		if (!placing) {
			placementPress.current = undefined;
			setPlacementOutline(undefined);
		}
	}, [placing]);
	const box = ghost ?? selectionBox;
	const board = design.artboards.find(({ id }) => id === selected?.board);
	const selectedNode = selected?.node && board ? lookup(board.data.content, selected.node)?.node : undefined;
	const grouped = selectedNode?.type === "Frame" && !!selectedNode.props.children?.length;
	return (
		<div className={styles.canvasArea}>
			<section
				ref={stage}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: focus is required to navigate and edit the canvas.
				tabIndex={0}
				aria-label={t("canvas")}
				aria-description={t("coordinates")}
				className={styles.stage}
				data-puck-stage=""
				data-mode={mode}
				data-placing={placing}
				data-zoom={view.zoom}
				style={{
					backgroundPosition: `${-view.x * view.zoom}px ${-view.y * view.zoom}px`,
					backgroundSize: `${Math.max(8, 18 * view.zoom)}px ${Math.max(8, 18 * view.zoom)}px`,
				}}
				onPointerDownCapture={(e) => {
					pointerType.current = e.pointerType;
					clickOrigin.current = undefined;
					if (placing || e.pointerType !== "mouse" || e.button !== 0 || mode !== "select") return;
					const pick = hit(e.target);
					if (pick)
						clickOrigin.current = {
							pick,
							pointer: e.pointerId,
							x: e.clientX,
							y: e.clientY,
							at: e.timeStamp,
							toggle: e.metaKey || e.ctrlKey,
							resize: e.target instanceof Element && !!e.target.closest("[data-puck-resize]"),
						};
				}}
				onPointerDown={(e) => {
					if (placing && e.button === 0) {
						placementPress.current = e;
						setPlacementOutline(placementFor(e)?.box);
						return;
					}
					if (e.pointerType === "touch" || e.button !== 0 || mode !== "select") return;
					if (clickOrigin.current?.pointer === e.pointerId) clickOrigin.current.handled = true;
					if (e.metaKey || e.ctrlKey) {
						const pick = hit(e.target);
						if (pick) props.onSelect(pick, "toggle");
					} else start(e);
				}}
				onKeyDown={(e) => {
					if (
						e.target !== stage.current ||
						e.defaultPrevented ||
						commandTakes(e.nativeEvent) ||
						e.ctrlKey ||
						e.metaKey ||
						e.altKey ||
						mode === "preview"
					)
						return;
					if (["=", "+"].includes(e.key)) camera.zoomBy(1.25);
					else if (e.key === "-") camera.zoomBy(0.8);
					else if (e.key === "0") camera.zoomBy(1 / camera.value.zoom);
					else if (e.key.toLowerCase() === "f") fit(e.shiftKey && selectionBox ? [selectionBox] : marks);
					else return;
					e.preventDefault();
					e.stopPropagation();
				}}
				onPointerMove={(e) => {
					if (placing) setPlacementOutline(placementFor(e)?.box);
					else move(e);
				}}
				onPointerLeave={() => {
					placementPress.current = undefined;
					if (placing) setPlacementOutline(undefined);
				}}
				onPointerUpCapture={(e) => {
					if (!placing) finishClick(e);
				}}
				onPointerUp={(e) => {
					if (!placing) {
						end(e, true);
						return;
					}
					const at = placementPress.current;
					placementPress.current = undefined;
					if (
						!at ||
						at.pointerId !== e.pointerId ||
						Math.hypot(at.clientX - e.clientX, at.clientY - e.clientY) > 8
					)
						return;
					const place = placementFor(e);
					if (place) props.onPlace(place.target);
				}}
				onPointerCancel={(e) => {
					clickOrigin.current = lastClick.current = undefined;
					if (placing) props.cancelPlacement();
					else end(e, false);
				}}
				onLostPointerCapture={(e) => {
					if (placing) props.cancelPlacement();
					else end(e, false);
				}}
				onClick={(e) => {
					if (!placing && mode === "select" && !drag.current && pointerType.current === "touch") {
						const pick = hit(e.target);
						if (pick) props.onSelect(pick);
					}
				}}
				onDoubleClick={(e) => {
					if (placing || mode !== "select" || pointerType.current === "mouse") return;
					const pick = hit(e.target) ?? hit(e.currentTarget.ownerDocument.elementFromPoint(e.clientX, e.clientY));
					if (pick?.node) props.onDrill(pick);
				}}
			>
				<div
					className={styles.world}
					style={{
						transform: `translate(${-view.x * view.zoom}px, ${-view.y * view.zoom}px) scale(${view.zoom})`,
					}}
				>
					{design.artboards.map((board) => (
						<section
							key={board.id}
							data-puck-board={board.id}
							aria-label={board.name}
							className={styles.board}
							style={{ left: board.x, top: board.y, width: board.width }}
							data-selected={selected?.board === board.id}
						>
							<div className={styles.boardLabel}>
								{board.name}
								<small>
									{board.width} × {board.height}
								</small>
							</div>
							<div
								className={styles.artboard}
								data-puck-artboard={board.id}
								style={{ height: board.height, backgroundColor: resolvePaint(design, board.background) }}
							>
								<RenderArtboard board={board} tokens={design.tokens} editing={mode !== "preview"} />
							</div>
						</section>
					))}
				</div>
				{placing && placementOutline && (
					<div
						className={styles.placementOutline}
						data-puck-placement=""
						style={{
							left: (placementOutline.x - view.x) * view.zoom,
							top: (placementOutline.y - view.y) * view.zoom,
							width: placementOutline.w * view.zoom,
							height: placementOutline.h * view.zoom,
						}}
					/>
				)}

				{mode !== "preview" &&
					others.map(({ id, box: area }) => (
						<div
							className={styles.selection}
							key={id}
							data-puck-additional-selection=""
							style={{
								left: (area.x - view.x) * view.zoom,
								top: (area.y - view.y) * view.zoom,
								width: area.w * view.zoom,
								height: area.h * view.zoom,
							}}
						/>
					))}
				{box && mode !== "preview" && (
					<div
						className={styles.selection}
						data-puck-selection=""
						data-locked={locked}
						data-grouped={grouped}
						style={{
							left: (box.x - view.x) * view.zoom,
							top: (box.y - view.y) * view.zoom,
							width: box.w * view.zoom,
							height: box.h * view.zoom,
						}}
					>
						{grouped && (
							<span className={styles.groupMark}>
								<PuckMark name="group" />
							</span>
						)}
						{writable && !locked && <span className={styles.resize} aria-hidden="true" data-puck-resize="" />}
					</div>
				)}
			</section>
			<div className={styles.float} data-canvas-navigation="">
				{controls}
			</div>
			<div className={styles.nav}>
				<ZoomStrip
					grid={{ actions: null, keys: { in: "=", out: "−", fit: "F", reset: "0" } }}
					value={`${Math.round(view.zoom * 100)}%`}
					labels={{
						group: t("zoom"),
						zoomIn: t("zoomIn"),
						zoomOut: t("zoomOut"),
						fit: t("fit"),
						reset: t("resetZoom"),
						fitSelection: t("fitSelection"),
					}}
					onStep={(direction) => camera.zoomBy(direction === 1 ? 1.25 : 0.8)}
					onFit={() => fit(marks)}
					onFitSelection={selectionBox ? () => fit([selectionBox]) : undefined}
					onReset={() => camera.zoomBy(1 / view.zoom)}
					canZoomIn={view.zoom < limits.max}
					canZoomOut={view.zoom > limits.min}
				/>
			</div>
			<div className={styles.minimap} data-puck-overview="">
				<OverviewMap
					grid
					marks={marks}
					visible={viewOf(view, camera.size)}
					label={t("overview")}
					instructions={t("overviewKeys")}
					onCentre={(point) =>
						camera.set(
							{
								x: point.x - camera.size.width / view.zoom / 2,
								y: point.y - camera.size.height / view.zoom / 2,
								zoom: view.zoom,
							},
							"manual",
						)
					}
				/>
			</div>
		</div>
	);
}
