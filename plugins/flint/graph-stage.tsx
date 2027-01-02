import { ContextMenu, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { attachGestures } from "../../shared/canvas-gestures/gestures.ts";
import { ZoomStrip } from "../../shared/navigation-controls/zoom-strip.tsx";
import { CameraStore } from "../../shared/viewport/camera.ts";
import { type Camera, fitted } from "../../shared/viewport/geometry.ts";
import styles from "./graph.module.css";
import { type RetainedTransform, retainedCss, retainedPick, retainedTransform } from "./graph-motion.ts";
import { type Backend, type Display, GraphRenderer, graphPalette } from "./graph-render.ts";
import { type GraphForces, GraphLayout, type Group, type Scene } from "./graph-scene.ts";
import { messages as graphMessages } from "./messages.ts";

export interface GraphPose {
	camera: Camera | null;
	layout: GraphLayout | null;
}

interface Props {
	readonly pose: RefObject<GraphPose>;
	readonly scene: Scene;
	readonly groups: readonly Group[];
	readonly forces: GraphForces;
	readonly display: Display;
	readonly paused: boolean;
	readonly hidden: boolean;
	readonly selected: string | null;
	readonly reveal: { id: string; sequence: number } | null;
	readonly onSelect: (id: string | null) => void;
	readonly onOpen: (id: string) => void;
	readonly onLocal: (id: string) => void;
}
export function GraphStage(props: Props) {
	const { t } = useMessages(graphMessages);
	const helpId = useId();
	const host = useRef<HTMLDivElement>(null);
	const surface = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const overlay = useRef<HTMLCanvasElement>(null);
	const [backend, setBackend] = useState<Backend>("none");
	const [scale, setScale] = useState(100);
	const [hover, setHover] = useState<string | null>(null);
	const [menuNode, setMenuNode] = useState<string | null>(null);
	const actions = useRef<{ fit(): void; zoom(direction: number): void; reset(): void; schedule(): void } | null>(null);
	const latest = useRef(props);
	const { pose } = props;

	useLayoutEffect(() => {
		latest.current = props;
		actions.current?.schedule();
	});
	useLayoutEffect(() => {
		if (!host.current || !surface.current || !canvas.current || !overlay.current) return;
		const area = host.current,
			stage = surface.current;
		const camera = new CameraStore(pose.current.camera ?? { x: 0, y: 0, zoom: 1 }, { min: 0.025, max: 6 });
		const layout = pose.current.layout ?? new GraphLayout();
		pose.current.layout = layout;
		const reduce = matchMedia("(prefers-reduced-motion: reduce)");
		const scheme = matchMedia("(prefers-color-scheme: dark)");
		let palette = graphPalette(area);
		let ink = true;
		let movingUntil = 0;
		let settle: ReturnType<typeof setTimeout> | undefined;
		let lastDraw: { camera: typeof camera.value; display: Display; focus: string | null; motion: boolean } | null =
			null;
		let frame: number | null = null;
		let dead = false;
		let scene: Scene | null = null;
		let forces: GraphForces | null = null;
		let groups: readonly Group[] | null = null;
		let pointed: string | null = null;
		let revealed = -1;
		let drag: { id: string; pointer: number; x: number; y: number; moved: boolean } | null = null;
		let press: { pointer: number; x: number; y: number } | null = null;
		const touching = new Set<number>();
		let everVisible = pose.current.camera !== null;
		const surfaces = [canvas.current, overlay.current];
		let backendKind: Backend = "none";
		let retained: RetainedTransform | null = null;
		const applyRetained = (motion: RetainedTransform | null) => {
			if (!motion && !retained) return;
			retained = motion;
			for (const surface of surfaces) surface.style.transform = motion ? retainedCss(motion) : "";
		};
		const renderer = new GraphRenderer(canvas.current, overlay.current, (kind) => {
			backendKind = kind;
			setBackend(kind);
			ink = true;
			queueMicrotask(schedule);
		});
		function schedule() {
			if (!dead && !document.hidden && frame === null) frame = requestAnimationFrame(draw);
		}
		function frameAll() {
			if (!layout.positions.size) return;
			let minX = Infinity,
				minY = Infinity,
				maxX = -Infinity,
				maxY = -Infinity;
			for (const { x, y } of layout.positions.values()) {
				minX = Math.min(minX, x);
				minY = Math.min(minY, y);
				maxX = Math.max(maxX, x);
				maxY = Math.max(maxY, y);
			}
			const framed = fitted(
				[{ x: minX - 24, y: minY - 24, w: maxX - minX + 48, h: maxY - minY + 48 }],
				camera.size,
				{ top: 25, right: 25, bottom: 25, left: 25 },
				1.8,
				0.025,
				6,
			);
			if (framed) camera.set(framed, "auto-fit");
		}
		function draw() {
			frame = null;
			if (dead || latest.current.hidden || document.hidden || !stage.clientWidth || !stage.clientHeight) return;
			const state = latest.current;
			let dirty = ink;
			if (scene !== state.scene) {
				scene = state.scene;
				layout.update(scene);
				dirty = true;
			}
			if (forces !== state.forces) {
				forces = state.forces;
				layout.wake();
			}
			if (groups !== state.groups) {
				groups = state.groups;
				dirty = true;
			}
			if (!everVisible && scene.nodes.length) {
				everVisible = true;
				frameAll();
			}
			if (state.reveal && state.reveal.sequence !== revealed) {
				revealed = state.reveal.sequence;
				const p = layout.positions.get(state.reveal.id);
				if (p) {
					const zoom = Math.max(0.8, camera.value.zoom);
					camera.set(
						{ x: p.x - camera.size.width / (2 * zoom), y: p.y - camera.size.height / (2 * zoom), zoom },
						"reveal",
					);
				}
			}
			const cameraMotion = performance.now() < movingUntil;
			if (backendKind === "canvas2d" && cameraMotion && lastDraw && !dirty && lastDraw.display === state.display) {
				applyRetained(retainedTransform(lastDraw.camera, camera.value));
				return;
			}
			const restore = retained !== null;
			applyRetained(null);
			const moving = !cameraMotion && !state.paused && !reduce.matches && layout.active;
			if (moving && layout.step(state.forces, 4)) dirty = true;
			const motion = moving || !!drag || cameraMotion;
			const focus = (moving ? null : pointed) ?? state.selected;
			if (
				dirty ||
				restore ||
				!lastDraw ||
				lastDraw.camera !== camera.value ||
				lastDraw.display !== state.display ||
				lastDraw.focus !== focus ||
				lastDraw.motion !== motion
			) {
				renderer.draw(scene, layout, state.groups, palette, camera.value, state.display, dirty, focus, motion);
				lastDraw = { camera: camera.value, display: state.display, focus, motion };
			}
			ink = false;
			if (moving) schedule();
		}
		const resize = () => {
			applyRetained(null);
			camera.resize(stage.clientWidth, stage.clientHeight);
			renderer.resize(stage.clientWidth, stage.clientHeight);
			lastDraw = null;
			schedule();
		};
		const observer = new ResizeObserver(resize);
		observer.observe(stage);
		resize();
		const redrawPalette = () => {
			palette = graphPalette(area);
			ink = true;
			schedule();
		};
		const theme = new MutationObserver(redrawPalette);
		for (let parent: HTMLElement | null = area; parent; parent = parent.parentElement)
			theme.observe(parent, {
				attributes: true,
				attributeFilter: ["class", "style", "data-theme", "data-color-scheme", "data-scheme"],
			});
		if (document.head) theme.observe(document.head, { childList: true, subtree: true, characterData: true });
		scheme.addEventListener("change", redrawPalette);
		reduce.addEventListener("change", schedule);
		const visibility = () => {
			if (document.hidden && frame !== null) {
				cancelAnimationFrame(frame);
				frame = null;
			} else schedule();
		};
		document.addEventListener("visibilitychange", visibility);
		const stopCamera = camera.subscribe((value, cause) => {
			pose.current.camera = value;
			if (cause === "manual") {
				movingUntil = performance.now() + 170;
				clearTimeout(settle);
				settle = setTimeout(schedule, 180);
			}
			setScale(Math.round(value.zoom * 100));
			schedule();
		});
		const coords = (event: { clientX: number; clientY: number }) => {
			const rect = stage.getBoundingClientRect();
			return { x: event.clientX - rect.left, y: event.clientY - rect.top };
		};
		const hit = (event: { clientX: number; clientY: number }) => {
			const screen = coords(event);
			const p = retained ? retainedPick(screen, retained) : screen;
			return renderer.pick(p.x, p.y);
		};
		const drop = () => {
			if (drag && stage.hasPointerCapture(drag.pointer)) stage.releasePointerCapture(drag.pointer);
			drag = null;
			press = null;
			layout.pinned = null;
			schedule();
		};
		const detach = attachGestures(stage, {
			camera,
			allowCtrlWheel: true,
			pointerAccepts: (event) => event.pointerType === "touch" || event.button === 1 || !hit(event),
			onStart: drop,
		});
		const down = (event: PointerEvent) => {
			if (event.pointerType === "touch") {
				touching.add(event.pointerId);
				if (touching.size > 1) {
					drop();
					return;
				}
			}
			if (event.button !== 0) return;
			press = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
			const id = hit(event);
			if (id && event.pointerType !== "touch") {
				drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
				layout.pinned = id;
			}
		};
		const move = (event: PointerEvent) => {
			if (drag?.pointer === event.pointerId) {
				if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
				if (!drag.moved) stage.setPointerCapture(event.pointerId);
				drag.moved = true;
				const p = layout.positions.get(drag.id),
					mouse = coords(event),
					{ zoom, x, y } = camera.value;
				if (p) {
					p.x = x + mouse.x / zoom;
					p.y = y + mouse.y / zoom;
					ink = true;
					schedule();
				}
				return;
			}
			if (event.pointerType === "touch" || document.hidden || performance.now() < movingUntil) return;
			const id = hit(event);
			if (id !== pointed) {
				pointed = id;
				setHover(id);
				schedule();
			}
		};
		const leave = () => {
			pointed = null;
			setHover(null);
			schedule();
		};
		const up = (event: PointerEvent) => {
			const multi = touching.size > 1;
			touching.delete(event.pointerId);
			if (
				!multi &&
				press?.pointer === event.pointerId &&
				!drag?.moved &&
				Math.hypot(event.clientX - press.x, event.clientY - press.y) < 7
			) {
				const id = hit(event);
				latest.current.onSelect(id);
				if (id && event.pointerType === "mouse") latest.current.onOpen(id);
			}
			if (press?.pointer === event.pointerId || drag?.pointer === event.pointerId) drop();
		};
		const blur = () => {
			touching.clear();
			drop();
		};
		const cancel = (event: PointerEvent) => {
			touching.delete(event.pointerId);
			drop();
		};
		const menu = (event: MouseEvent) => {
			const id = hit(event) ?? latest.current.selected;
			if (id) latest.current.onSelect(id);
			setMenuNode(id);
		};
		const key = (event: KeyboardEvent) => {
			const step = event.shiftKey ? 90 : 25;
			switch (event.key) {
				case "+":
				case "=":
					camera.zoomBy(1.2);
					break;
				case "-":
					camera.zoomBy(1 / 1.2);
					break;
				case "Home":
					frameAll();
					break;
				case "0":
					camera.zoomBy(1 / camera.value.zoom);
					break;
				case "ArrowLeft":
					camera.panBy(step, 0);
					break;
				case "ArrowRight":
					camera.panBy(-step, 0);
					break;
				case "ArrowUp":
					camera.panBy(0, step);
					break;
				case "ArrowDown":
					camera.panBy(0, -step);
					break;
				case "Enter":
					if (latest.current.selected) latest.current.onOpen(latest.current.selected);
					break;
				case "Escape":
					drop();
					latest.current.onSelect(null);
					break;
				default:
					return;
			}
			event.preventDefault();
			event.stopPropagation();
		};
		stage.addEventListener("pointerdown", down);
		stage.addEventListener("pointermove", move);
		stage.addEventListener("pointerleave", leave);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("blur", blur);
		stage.addEventListener("keydown", key);
		stage.addEventListener("contextmenu", menu, true);
		actions.current = {
			fit: frameAll,
			zoom: (direction) => camera.zoomBy(1.2 ** direction),
			reset: () => camera.zoomBy(1 / camera.value.zoom),
			schedule,
		};
		schedule();
		return () => {
			dead = true;
			actions.current = null;
			if (frame !== null) cancelAnimationFrame(frame);
			stage.removeEventListener("pointerdown", down);
			stage.removeEventListener("pointermove", move);
			stage.removeEventListener("pointerleave", leave);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("blur", blur);
			stage.removeEventListener("keydown", key);
			stage.removeEventListener("contextmenu", menu, true);
			document.removeEventListener("visibilitychange", visibility);
			scheme.removeEventListener("change", redrawPalette);
			reduce.removeEventListener("change", schedule);
			observer.disconnect();
			clearTimeout(settle);
			theme.disconnect();
			detach();
			stopCamera();
			camera.dispose();
			applyRetained(null);
			renderer.dispose();
		};
	}, [pose]);
	const hovered = hover ? props.scene.nodes.find(({ id }) => id === hover) : undefined;
	const menuId = menuNode ?? props.selected;
	const menuNote = menuId && props.scene.nodes.find((node) => node.id === menuId && node.kind === "note");
	return (
		<div className={styles.stageFrame} ref={host} hidden={props.hidden} data-flint-graph-backend={backend}>
			<ContextMenu.Root>
				<ContextMenu.Trigger
					render={
						// biome-ignore-start lint/a11y/noNoninteractiveTabindex: interactive canvas has scoped keyboard commands.
						<div
							ref={surface}
							className={styles.stage}
							tabIndex={0}
							role="application"
							aria-label={t("surface")}
							aria-describedby={helpId}
						/>
						// biome-ignore-end lint/a11y/noNoninteractiveTabindex: end interactive canvas.
					}
				>
					<canvas ref={canvas} />
					<canvas ref={overlay} />
				</ContextMenu.Trigger>
				<ContextMenu.Portal>
					<ContextMenu.Positioner>
						<ContextMenu.Popup>
							<ContextMenu.Item
								disabled={!menuNote}
								onClick={() => {
									if (menuNote) props.onOpen(menuNote.id);
								}}
							>
								{t("openNote")}
							</ContextMenu.Item>
							<ContextMenu.Item
								disabled={!menuNote}
								onClick={() => {
									if (menuNote) props.onLocal(menuNote.id);
								}}
							>
								{t("localHere")}
							</ContextMenu.Item>
							<ContextMenu.Item onClick={() => actions.current?.fit()}>{t("fit")}</ContextMenu.Item>
						</ContextMenu.Popup>
					</ContextMenu.Positioner>
				</ContextMenu.Portal>
			</ContextMenu.Root>
			<span id={helpId} className={styles.visuallyHidden}>
				{t("graphKeys")}
			</span>
			{hovered && (
				<span className={styles.hover} aria-hidden="true">
					{hovered.path ?? hovered.label}
				</span>
			)}
			<div className={styles.zoom}>
				<ZoomStrip
					value={`${scale}%`}
					labels={{
						group: t("navigation"),
						zoomIn: t("zoomIn"),
						zoomOut: t("zoomOut"),
						fit: t("fit"),
						reset: t("reset"),
					}}
					onStep={(direction) => actions.current?.zoom(direction)}
					onFit={() => actions.current?.fit()}
					onReset={() => actions.current?.reset()}
				/>
			</div>
		</div>
	);
}
