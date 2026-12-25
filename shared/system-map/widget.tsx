// Standalone widget entry only. Catalog plugins import system-map.tsx instead.
import "@earendil-works/design-tokens/pi.css";
import "@earendil-works/elanor-react/elanor.min.css";
import { CloseIcon, CodeIcon, ContentCopyIcon } from "@earendil-works/elanor-icons-react";
import { Button, Dropdown, IconButton, TextArea } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PHOTO_MAP_SPEC, SYSTEM_MAP_EXAMPLES } from "./examples.ts";
import { actionHistory, cards, checkFocus, parseMap } from "./interaction.ts";
import { edgeIdentifier, resolveSystemMapFocus } from "./layout.ts";
import type { SystemMapFocus, SystemMapSpec } from "./schema.ts";
import { renderSystemMapSvg } from "./svg.ts";
import { type MapCursor, type MapHandle, SystemMap, type ViewportTransform } from "./system-map.tsx";
import "./widget.css";

type Pointer = { x: number; y: number; node: string | null };
type Viewer = { frame: string; person?: string; name: string; me: boolean; visible: boolean; value: unknown };
declare const pi:
	| {
			send(value: unknown): Promise<void>;
			presence: { set(value: unknown): void; watch(callback: (viewers: Viewer[]) => void): () => void };
	  }
	| undefined;
const bridge = typeof pi === "undefined" ? undefined : pi;
const examples = SYSTEM_MAP_EXAMPLES;
const currentScheme = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const names = examples.map((item) => item.title ?? item.id ?? "System Map");
const history = actionHistory();
const format = (spec: SystemMapSpec) => JSON.stringify(spec, null, 2);

function App() {
	const [index, setIndex] = useState(0);
	const [spec, setSpec] = useState(PHOTO_MAP_SPEC);

	const [focus, setFocus] = useState<SystemMapFocus | null>(null);
	const [point, setPoint] = useState<string | null>(null);
	const [highlights, setHighlights] = useState<string[]>([]);
	const [peers, setPeers] = useState<MapCursor[]>([]);
	const [panel, setPanel] = useState<"spec" | "svg" | null>(null);
	const [draft, setDraft] = useState(() => format(spec));
	const [exportText, setExportText] = useState("");
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const [pending, setPending] = useState(false);
	const map = useRef<MapHandle>(null);
	const pointer = useRef<Pointer | null>(null);
	const opener = useRef<HTMLButtonElement | null>(null);
	const editor = useRef<HTMLTextAreaElement>(null);
	const nodes = useMemo(() => cards(spec), [spec]);
	const slice = useMemo(() => resolveSystemMapFocus(spec, focus), [spec, focus]);
	const selection =
		nodes.find((n) => n.id === focus?.node)?.title ?? spec.loops?.find((l) => l.id === focus?.loop)?.label;
	const pointed = nodes.find((n) => n.id === point)?.title;
	const marked = Boolean(point || highlights.length);
	const clear = useCallback(() => {
		setStatus("");
		setPoint(null);
		setHighlights([]);
	}, []);
	function choose(next: SystemMapFocus | null) {
		history.record("focus", next);
		setFocus(next);
		clear();
		setStatus("");
	}
	function load(i: number, source = "map") {
		const next = examples[i];
		if (!next) throw Error("Unknown example");
		setIndex(i);
		setSpec(next);
		setFocus(next.defaultFocus ?? null);
		clear();
		pointer.current = null;
		setStatus("");
		setError("");
		setDraft(format(next));
		history.record(source, next.id);
	}
	function close() {
		setPanel(null);
		setError("");
		requestAnimationFrame(() => opener.current?.focus());
	}
	useEffect(() => {
		if (panel) {
			editor.current?.focus();
			if (panel === "svg") editor.current?.select();
		}
	}, [panel]);
	useEffect(() => {
		if (panel !== "spec") return;
		const timer = setTimeout(() => {
			try {
				const next = parseMap(draft);
				setError("");
				if (format(next) === format(spec)) return;
				setSpec(next);
				setFocus(next.defaultFocus ?? null);
				clear();
				pointer.current = null;
				history.record("edit", { nodes: cards(next).length, edges: next.edges.length });
			} catch (e) {
				setError((e as Error).message);
			}
		}, 350);
		return () => clearTimeout(timer);
	}, [panel, draft, spec, clear]);
	const onViewChange = useMemo(() => {
		let timer: number | undefined;
		return (view: ViewportTransform) => {
			clearTimeout(timer);
			timer = window.setTimeout(() => history.record("view", view), 200);
		};
	}, []);
	// Share transient coordinates only between viewers looking at the same bundled example.
	const room = spec === examples[index] ? names[index] : null;
	useEffect(() => {
		setPeers([]);
		if (!room || !bridge) return;
		const unsubscribe = bridge.presence.watch((viewers) => {
			const cursors: MapCursor[] = [];
			for (const v of viewers) {
				const pos = v.value as { room?: string; x: number; y: number } | null;
				if (!v.me && v.visible && pos?.room === room && Number.isFinite(pos.x) && Number.isFinite(pos.y))
					cursors.push({
						key: v.frame,
						identity: v.person ? `person:${v.person}` : v.frame,
						name: v.name,
						x: pos.x,
						y: pos.y,
					});
			}
			setPeers(cursors);
		});
		let previous: Pointer | null = null;
		const timer = setInterval(() => {
			if (previous === pointer.current) return;
			previous = pointer.current;
			bridge?.presence.set(previous && room ? { room, x: previous.x, y: previous.y } : null);
		}, 125);
		return () => {
			unsubscribe();
			clearInterval(timer);
			bridge?.presence.set(null);
		};
	}, [room]);
	useEffect(() => {
		function onEscape(e: KeyboardEvent) {
			if (
				e.key !== "Escape" ||
				e.defaultPrevented ||
				document.querySelector('[role="combobox"][aria-expanded="true"]')
			)
				return;
			if (panel) close();
			else if (marked) clear();
			else choose(null);
		}
		document.addEventListener("keydown", onEscape);
		return () => document.removeEventListener("keydown", onEscape);
	});
	// Frame-scoped commands: no synthetic clicks, transcript messages or saved camera state.
	useLayoutEffect(() => {
		function requireNode(id: string) {
			if (!nodes.some((n) => n.id === id)) throw Error(`Unknown card: ${id}`);
		}
		const api = {
			read: (after = 0) => ({
				example: names[index],
				map: spec.id,
				theme: currentScheme(),
				focus,
				point,
				highlights,
				pointer: pointer.current,
				view: map.current?.view(),
				panel,
				nodes: nodes.map((n) => ({ id: n.id, title: n.title, active: slice.activeNodeIds.has(n.id) })),
				loops: spec.loops?.map((l) => l.id),
				events: history.since(after),
			}),
			example(name: string) {
				const i = names.indexOf(name);
				if (i < 0) throw Error(`Choose ${names.join(", ")}`);
				load(i, "agent-map");
			},
			focus(next: SystemMapFocus | null) {
				checkFocus(spec, next);
				setFocus(next);
				history.record("agent-focus", next);
			},
			highlight(ids: string[]) {
				for (const id of ids) requireNode(id);
				setStatus("");
				setHighlights([...new Set(ids)]);
			},
			point(id: string | null) {
				if (id !== null) {
					requireNode(id);
					const el = Array.from(document.querySelectorAll<SVGGElement>("[data-node-id]")).find(
						(el) => el.dataset.nodeId === id,
					);
					const r = el?.getBoundingClientRect(),
						v = el?.ownerSVGElement?.getBoundingClientRect();
					if (r && v && (r.right > v.right - 6 || r.top < v.top + 6 || r.bottom > v.bottom || r.left < v.left))
						map.current?.reveal(id);
				}
				setStatus("");
				setPoint(id);
			},
			reveal(id: string) {
				requireNode(id);
				map.current?.reveal(id);
			},
			fit: () => map.current?.fit(),
			zoom(factor: number) {
				if (!Number.isFinite(factor) || factor <= 0) throw Error("Expected positive zoom factor");
				map.current?.zoom(factor);
			},
			clear,
		};
		Object.assign(window, { systemMap: api });
		return () => {
			Reflect.deleteProperty(window, "systemMap");
		};
	});
	async function sendToAgent() {
		if (!bridge || pending) return;
		setPending(true);
		setStatus("");
		try {
			const context = {
				kind: "System Map",
				request: "Explain this selection and its connections.",
				example: names[index],
				focus,
				point,
				highlights,
				cards: nodes
					.filter((n) => (focus ? slice.activeNodeIds.has(n.id) : highlights.includes(n.id) || point === n.id))
					.map((n) => ({
						id: n.id,
						title: n.title,
						status: n.status,
						caption: slice.captionOverrides.get(n.id) ?? n.subtitle,
					})),
				connections: spec.edges
					.filter((e, i) =>
						focus
							? slice.activeEdgeIds.has(edgeIdentifier(e, i))
							: highlights.includes(e.from) || highlights.includes(e.to) || e.from === point || e.to === point,
					)
					.map((e) => [e.from, e.kind ?? "data", e.to]),
			};
			await bridge.send(context);
			history.record("send", focus);
			setStatus("Sent to agent");
		} catch {
			setStatus("Could not send to agent");
		} finally {
			setPending(false);
		}
	}
	async function copy() {
		const svg = renderSystemMapSvg(spec, { theme: currentScheme(), focus, includeChrome: true });
		try {
			await navigator.clipboard.writeText(svg);
			setStatus("SVG copied");
		} catch {
			setExportText(svg);
			setPanel("svg");
		}
	}
	return (
		<>
			<main>
				<SystemMap
					ref={map}
					heading={
						<Dropdown.Root<string>
							value={names[index]}
							onValueChange={(v) => {
								if (v && v !== names[index]) load(names.indexOf(v));
							}}
						>
							<Dropdown.Trigger aria-label="Example system" variant="ghost" density="compact">
								<Dropdown.Value>{spec.headline ?? spec.title ?? names[index]}</Dropdown.Value>
								<Dropdown.Icon />
							</Dropdown.Trigger>
							<Dropdown.Portal>
								<Dropdown.Positioner sideOffset={4}>
									<Dropdown.Popup>
										<Dropdown.List>
											{names.map((n) => (
												<Dropdown.Item key={n} value={n}>
													<Dropdown.ItemText>{n}</Dropdown.ItemText>
													<Dropdown.ItemIndicator />
												</Dropdown.Item>
											))}
										</Dropdown.List>
									</Dropdown.Popup>
								</Dropdown.Positioner>
							</Dropdown.Portal>
						</Dropdown.Root>
					}
					actions={
						<div className="actions">
							<IconButton
								aria-label="Map spec"
								title="Map spec"
								hierarchy={panel === "spec" ? "secondary" : "tertiary"}
								aria-expanded={panel === "spec"}
								onClick={(e) => {
									opener.current = e.currentTarget;
									if (panel === "spec") close();
									else setPanel("spec");
								}}
							>
								<CodeIcon />
							</IconButton>
							<IconButton
								title="Copy SVG"
								aria-label="Copy SVG"
								onClick={(e) => {
									opener.current = e.currentTarget;
									void copy();
								}}
							>
								<ContentCopyIcon />
							</IconButton>
						</div>
					}
					spec={spec}
					focus={focus}
					onFocusChange={choose}
					onViewChange={onViewChange}
					onPointer={(p) => {
						pointer.current = p;
					}}
					cursors={peers}
					pointAt={point}
					highlights={highlights}
				/>
				{panel && (
					<aside>
						<div className="actions">
							<strong>{panel === "spec" ? "Map spec · JSON" : "Copy SVG"}</strong>
							{panel === "spec" && (
								<>
									<Button
										density="compact"
										hierarchy="tertiary"
										onClick={() => {
											try {
												setDraft(format(parseMap(draft)));
											} catch (e) {
												setError((e as Error).message);
											}
										}}
									>
										Format
									</Button>
									<Button density="compact" hierarchy="tertiary" onClick={() => load(index)}>
										Reset
									</Button>
								</>
							)}
							<IconButton aria-label="Close panel" onClick={close}>
								<CloseIcon />
							</IconButton>
						</div>
						<TextArea
							ref={editor}
							aria-label={panel === "spec" ? "Map spec" : "SVG source"}
							monospace
							spellCheck={false}
							readOnly={panel === "svg"}
							value={panel === "spec" ? draft : exportText}
							onValueChange={(v) => {
								if (panel === "spec") setDraft(v);
							}}
						/>
						<output data-error={Boolean(error)}>
							{panel === "svg"
								? "Select and copy the SVG source."
								: error || `${nodes.length} cards · ${spec.edges.length} connections`}
						</output>
					</aside>
				)}
			</main>
			<footer>
				<output title={spec.loops?.find((l) => l.id === focus?.loop)?.summary}>
					{status ||
						(pointed
							? `Pi points to ${pointed}`
							: marked
								? `Pi highlighted ${highlights.length} cards`
								: selection || "Select a card or path")}
				</output>
				{marked && (
					<Button density="compact" hierarchy="tertiary" onClick={clear}>
						Clear
					</Button>
				)}
				<Button
					density="compact"
					hierarchy="secondary"
					disabled={!bridge || (!focus && !marked)}
					title="Send this selection and its connections to the agent in this session"
					pending={pending}
					onClick={sendToAgent}
				>
					Send to Agent
				</Button>
			</footer>
		</>
	);
}
createRoot(document.getElementById("app")!).render(<App />);
