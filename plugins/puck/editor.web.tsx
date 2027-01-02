import { Button, IconButton, SegmentedControl, Stack, TextArea } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	CommandScope,
	ErrorLine,
	KeyboardIcon,
	Menu,
	NotAvailable,
	Popover,
	useAction,
	useCommand,
	useCommandTakes,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import {
	type ClipboardEvent,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { holdDismissedEscape } from "../../shared/canvas-gestures/gestures.ts";
import { draftPopup, keepDraft } from "../../shared/draft-keys/draft-keys.ts";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { NavigationHint } from "../../shared/navigation-controls/zoom-strip.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { type CanvasPlacement, DesignCanvas } from "./canvas.web.tsx";
import { puckCommands } from "./commands.web.ts";
import { PUCK_PANE, type Saved, type Snapshot } from "./contract.ts";
import { renderHtml } from "./export.ts";
import { PuckMark } from "./marks.web.tsx";
import { messages } from "./messages.ts";
import {
	apply,
	type Block,
	type Design,
	decode,
	encode,
	isContainer,
	lookup,
	type Operation,
	type Pick,
} from "./model.ts";
import { freshId, Inspector, InspectorDrafts, LayerTree, Palette, type PaletteFilter } from "./panels.web.tsx";
import styles from "./puck.module.css";
import { type RecipeId, recipeOperations } from "./recipes.ts";
import { type LayerSelection, liveSelection, type SelectLayers, sameLayer, selectLayers } from "./selection.ts";
import { PuckShortcutReference, usePuckCommandKeys } from "./shortcuts.web.tsx";
import { identity, type Spot } from "./spot.ts";
import { applyStructure, relativeMove, type StructureEdit } from "./structure.ts";
import { MAX_SVG, safeSvg } from "./svg.ts";
import { recordTimeline, stepTimeline, type Timeline } from "./timeline.ts";

export type DesignIO = {
	read: (ctx: Context) => Promise<{ snapshot: Snapshot; writable: boolean }>;
	save: (content: string, revision: string, ctx: Context) => Promise<Saved>;
};
export type CopySource = { read: DesignIO["read"]; content: string; savedRevision: string };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
type Placement = { kind: "block"; block: Block; direction?: "row" | "column" } | { kind: "recipe"; recipe: RecipeId };

function download(content: string, name: string, type: string) {
	const url = URL.createObjectURL(new Blob([content], { type }));
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const protectedElement = (target: EventTarget | null | undefined) =>
	target instanceof HTMLElement &&
	(target.isContentEditable ||
		target.closest(
			"input,textarea,select,[role=combobox],[role=menuitem],[role=textbox],.cm-editor,[role=terminal],iframe",
		));
const overlayElement = (target: EventTarget | null | undefined) =>
	target instanceof Element && target.closest('[role="dialog"],[role="menu"],[role="listbox"]');

type EditorProps = Parameters<typeof ScopedEditor>[0];
export function DesignEditor(props: EditorProps) {
	return (
		<CommandScope>
			<ScopedEditor {...props} />
		</CommandScope>
	);
}

function ScopedEditor({
	spot,
	io,
	sendTarget,
	closeKey,
	header,
	mainGuard,
	live,
	connected = true,
	unavailable,
}: {
	spot: Spot;
	io: DesignIO;
	sendTarget?: SendTarget;
	closeKey?: string;
	header?: (copy?: CopySource) => ReactNode;
	mainGuard?: (guard: () => boolean) => void;
	live?: Snapshot;
	connected?: boolean;
	unavailable?: boolean;
}) {
	const { t } = useMessages(messages);
	const shown = usePaneShown();
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [encodedBase, setEncodedBase] = useState("");
	const [history, setHistory] = useState<Timeline>();
	const timeline = useRef<Timeline | undefined>(undefined);
	const [readable, setReadable] = useState(false);
	const [writable, setWritable] = useState(false);
	const [failed, setFailed] = useState<string>();
	const [error, setError] = useState<string>();
	const [changed, setChanged] = useState(false);
	const [saving, setSaving] = useState(false);
	const [review, setReview] = useState(false);
	const help = usePopup();
	const editorRoot = useRef<HTMLElement>(null);
	const helpTrigger = useRef<HTMLButtonElement>(null);
	const helpInvoker = useRef<HTMLElement | null>(null);
	const suspendedBlur = useRef(false);
	const restoreHelpFocus = useRef(false);
	const pointerContacts = useRef(new Set<number>());
	const [reload, askReload] = useState(false);
	const [pulling, setPulling] = useState(false);
	const pull = useRef<symbol | undefined>(undefined);
	const generation = useRef(0);
	const fields = useRef(new Map<string, string>());
	const dragging = useRef(false);
	const placementRef = useRef<Placement | undefined>(undefined);
	const [placement, setPlacement] = useState<Placement>();
	const armPlacement = useCallback((next: Placement | undefined) => {
		if (next) generation.current += 1;
		placementRef.current = next;
		setPlacement(next);
	}, []);
	const hasPending = useCallback(() => dragging.current || !!placementRef.current || fields.current.size > 0, []);
	const [pendingFields, setPendingFields] = useState(false);
	const [pendingDrag, setPendingDrag] = useState(false);
	const [fieldEpoch, resetFields] = useState(0);
	const inspectorDrafts = useMemo(
		() => ({
			get: (key: string) => fields.current.get(key),
			commitsPaused: () => suspendedBlur.current,
			set: (key: string, value: string | undefined) => {
				if (fields.current.get(key) === value) return;
				if (value === undefined) fields.current.delete(key);
				else fields.current.set(key, value);
				generation.current += 1;
				setPendingFields(fields.current.size > 0);
			},
		}),
		[],
	);
	const markDrag = useCallback((active: boolean) => {
		if (active) generation.current += 1;
		dragging.current = active;
		setPendingDrag(active);
	}, []);
	const pending = pendingFields || pendingDrag || !!placement;
	function discardFields() {
		fields.current.clear();
		generation.current += 1;
		setPendingFields(false);
		resetFields((epoch) => epoch + 1);
	}
	const [mode, setMode] = useState<"select" | "pan" | "preview">("select");
	const [commandFocusBlocked, setCommandFocusBlocked] = useState(false);
	const [keyboardMarker, setKeyboardMarker] = useState<Pick>();
	const [drawer, setDrawer] = useState<"layers" | "inspector">();
	const [hideWidePanels, setHideWidePanels] = useState(false);
	const [leftPanel, setLeftPanel] = useState<"layers" | "components">("layers");
	useEffect(() => {
		const win = editorRoot.current?.ownerDocument.defaultView;
		if (!win || !shown) return;
		const contacts = pointerContacts.current;
		const clear = () => contacts.clear();
		const release = (event: PointerEvent) => contacts.delete(event.pointerId);
		win.addEventListener("pointerup", release, true);
		win.addEventListener("pointercancel", release, true);
		win.addEventListener("blur", clear);
		return () => {
			clear();
			win.removeEventListener("pointerup", release, true);
			win.removeEventListener("pointercancel", release, true);
			win.removeEventListener("blur", clear);
		};
	}, [shown]);

	const palettePopup = usePopup();
	const [paletteFilter, setPaletteFilter] = useState<PaletteFilter>({ query: "", category: "all" });
	const [paste, setPaste] = useState<string>();
	const [selection, setSelection] = useState<LayerSelection>(() => {
		const initial = spot.board ? { board: spot.board, ...(spot.node ? { node: spot.node } : {}) } : undefined;
		return initial ? { items: [initial], primary: initial, anchor: initial } : { items: [] };
	});
	const selectionRef = useRef(selection);
	const showSelection = useCallback((next: LayerSelection) => {
		selectionRef.current = next;
		setSelection(next);
	}, []);
	const choose: SelectLayers = (pick, mode, order) =>
		showSelection(selectLayers(selectionRef.current, pick, mode, order));
	const file = useRef<HTMLInputElement>(null);
	const viewport = useRef<HTMLDivElement>(null);
	const retargetFocus = useRef<Pick | undefined>(undefined);
	const drawerButtons = useRef<{ layers?: HTMLButtonElement; inspector?: HTMLButtonElement }>({});
	const action = useAction();
	const commandTakes = useCommandTakes();
	const design = history?.all[history.at]?.design;
	const activeSelection = useMemo(() => (design ? liveSelection(design, selection) : selection), [design, selection]);
	const selected = activeSelection.primary;
	useLayoutEffect(() => {
		const pick = retargetFocus.current;
		if (!pick || !sameLayer(pick, activeSelection.primary)) return;
		retargetFocus.current = undefined;
		const row = viewport.current?.querySelector<HTMLElement>(`[data-puck-layer="${pick.node ?? pick.board}"]`);
		if (row?.getClientRects().length) row.focus();
		else viewport.current?.querySelector<HTMLElement>("[data-puck-stage]")?.focus();
	}, [activeSelection]);
	const serialized = useMemo(() => (design ? encode(design) : ""), [design]);
	const dirty = Boolean(design && serialized !== encodedBase);
	const guarded = useRef(false);
	guarded.current = dirty || saving || changed || review || reload || paste !== undefined;
	const checkGuard = useMemo(() => () => guarded.current || hasPending(), [hasPending]);
	usePaneCloseProtection(PUCK_PANE, closeKey, checkGuard);
	useEffect(() => {
		mainGuard?.(checkGuard);
		return () => mainGuard?.(() => false);
	}, [mainGuard, checkGuard]);
	const authorized = connected && readable;
	useLayoutEffect(() => {
		if (!shown || !authorized || !writable || mode !== "select") armPlacement(undefined);
	}, [shown, authorized, writable, mode, armPlacement]);
	const latest = useRef({ io, snapshot, dirty, saving, changed, writable: authorized && writable, design });
	latest.current = { io, snapshot, dirty, saving, changed, writable: authorized && writable, design };
	useLayoutEffect(() => {
		if (connected) return;
		generation.current += 1;
		setReadable(false);
		setWritable(false);
	}, [connected]);
	const intake = useCallback(
		(incoming: Snapshot) => {
			const parsed = decode(incoming.content);
			setSnapshot(incoming);
			setEncodedBase(encode(parsed));
			const former = selectionRef.current;
			const opened = former.primary;
			const board = parsed.artboards.find(({ id }) => id === opened?.board);
			const parent =
				!timeline.current && opened?.node && board ? lookup(board.data.content, opened.node)?.parent : undefined;
			const nextSelection = liveSelection(
				parsed,
				parent && opened ? { ...former, scope: { board: opened.board, node: parent.props.id } } : former,
			);
			const next = { all: [{ design: parsed, selection: nextSelection }], at: 0 };
			timeline.current = next;
			setHistory(next);
			showSelection(nextSelection);
			setChanged(false);
		},
		[showSelection],
	);
	const liveRevision = live?.revision;
	useEffect(() => {
		if (!shown || !connected) return;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		let active = false;
		async function refresh() {
			if (controller.signal.aborted || active || latest.current.saving) return;
			active = true;
			const prior = latest.current.snapshot?.revision;
			try {
				const read = await latest.current.io.read(ctx);
				if (controller.signal.aborted || latest.current.saving || prior !== latest.current.snapshot?.revision)
					return;
				const previous = latest.current.snapshot;
				if (!previous) intake(read.snapshot);
				else if (read.snapshot.revision !== previous.revision) {
					if (latest.current.dirty || latest.current.changed || hasPending()) setChanged(true);
					else intake(read.snapshot);
				}
				setReadable(true);
				setWritable(read.writable);
				setFailed(undefined);
			} catch (error) {
				if (controller.signal.aborted) return;
				setReadable(false);
				setWritable(false);
				setFailed(message(error));
			} finally {
				active = false;
			}
		}
		void refresh();
		const timer = setInterval(
			() => {
				void refresh();
			},
			liveRevision ? 2500 : 3500,
		);
		return () => {
			controller.abort();
			clearInterval(timer);
		};
	}, [shown, liveRevision, intake, connected, hasPending]);
	useEffect(() => {
		const el = viewport.current;
		if (!el || !readable) return;
		const resize = new ResizeObserver((entries) => {
			const focused = document.activeElement?.closest<HTMLElement>("[data-puck-panel]");
			if (focused && el.contains(focused) && (entries[0]?.contentRect.width ?? 0) <= 832) {
				const panel = focused.dataset.puckPanel;
				if (panel === "layers" || panel === "inspector") setDrawer(panel);
			}
		});
		resize.observe(el);
		return () => resize.disconnect();
	}, [readable]);
	function publishDraft(next: Design, content: string, picks?: readonly Pick[]) {
		const current = latest.current;
		if (!current.design || content === encode(current.design)) return true;
		const former = liveSelection(current.design, selectionRef.current);
		const first = picks?.[0];
		const nextSelection = liveSelection(
			next,
			first ? { ...former, items: picks, primary: first, anchor: first } : former,
		);
		const frame = recordTimeline(
			timeline.current,
			{ design: current.design, selection: former },
			{ design: next, selection: nextSelection },
		);
		generation.current += 1;
		timeline.current = frame;
		setHistory(frame);
		showSelection(nextSelection);
		current.design = next;
		current.dirty = content !== encodedBase;
		guarded.current = true;
		setError(undefined);
		return true;
	}
	function editBatch(ops: Operation[], picks?: readonly Pick[]) {
		const current = latest.current;
		if (!current.writable || current.saving || !current.design || mode === "preview") return false;
		try {
			const next = apply(current.design, ops);
			return publishDraft(next, encode(next), picks);
		} catch (error) {
			setError(message(error));
			return false;
		}
	}
	function edit(op: Operation, picks?: readonly Pick[]) {
		return editBatch([op], picks);
	}
	function structure(op: StructureEdit) {
		const current = latest.current;
		if (
			!current.writable ||
			current.saving ||
			!current.design ||
			mode === "preview" ||
			(op.kind !== "patch" && hasPending()) ||
			dragging.current
		)
			return false;
		try {
			const fromTree = document.activeElement?.closest('[role="tree"]');
			const result = applyStructure(current.design, op);
			const applied = publishDraft(result.design, result.content, result.selection);
			if (applied && fromTree && op.kind !== "patch") retargetFocus.current = result.selection?.[0];
			return applied;
		} catch (error) {
			setError(message(error));
			return false;
		}
	}
	function moveLayers(
		source: { board: string; nodes: readonly string[] },
		target: Pick,
		zone: "before" | "inside" | "after",
		dragFrom?: Design,
	) {
		const current = latest.current.design;
		if (!current) return false;
		if (dragFrom && (dragFrom !== current || latest.current.changed)) {
			setError(t("staleDrag"));
			return false;
		}
		try {
			return structure(relativeMove(current, source, target, zone));
		} catch (error) {
			setError(message(error));
			return false;
		}
	}
	function undo(delta: number) {
		const current = latest.current;
		const previous = timeline.current;
		if (!current.writable || mode === "preview" || current.saving || hasPending() || !previous) return;
		const stepped = stepTimeline(previous, delta);
		if (!stepped) return;
		generation.current += 1;
		const { timeline: next, frame } = stepped;
		if (document.activeElement?.closest('[role="tree"]')) retargetFocus.current = frame.selection.primary;
		timeline.current = next;
		setHistory(next);
		showSelection(frame.selection);
		current.design = frame.design;
		current.dirty = encode(frame.design) !== encodedBase;
		setError(undefined);
	}
	async function save() {
		const current = latest.current;
		if (
			!current.snapshot ||
			!current.design ||
			!current.writable ||
			current.changed ||
			current.saving ||
			hasPending()
		)
			return;
		const content = encode(current.design);
		if (content === encodedBase) return;
		current.saving = true;
		guarded.current = true;
		setSaving(true);
		try {
			const saved = await action.run((ctx) => current.io.save(content, current.snapshot!.revision, ctx));
			if (saved.kind !== "done") return;
			if (saved.value.ok) {
				setSnapshot(saved.value.snapshot);
				setEncodedBase(content);
				setChanged(false);
			} else if (saved.value.reason === "stale" || saved.value.reason === "missing") setChanged(true);
			else setError("A save is already in progress. Try again after it completes.");
		} finally {
			setSaving(false);
		}
	}
	async function reloadDesign() {
		if (pull.current || hasPending()) return;
		const start = generation.current;
		const signal = Symbol("reload");
		pull.current = signal;
		setPulling(true);
		try {
			const pulled = await action.run((ctx) => latest.current.io.read(ctx));
			if (pull.current !== signal || pulled.kind !== "done") return;
			if (generation.current !== start || hasPending() || latest.current.saving) {
				setError(t("reloadInterrupted"));
				return;
			}
			intake(pulled.value.snapshot);
			setWritable(pulled.value.writable);
			setReadable(true);
			setError(undefined);
			askReload(false);
		} finally {
			if (pull.current === signal) {
				pull.current = undefined;
				setPulling(false);
			}
		}
	}
	function cancelReload() {
		pull.current = undefined;
		setPulling(false);
		askReload(false);
	}
	const selectedBoard = design?.artboards.find((item) => item.id === selected?.board);
	const selectedLayer =
		selected?.node && selectedBoard ? lookup(selectedBoard.data.content, selected.node) : undefined;
	const insertDestination =
		selectedLayer && isContainer(selectedLayer.node.type) && !selectedLayer.node.props.locked
			? selectedLayer.node
			: selectedLayer?.parent;
	const insertLabel = insertDestination?.props.name ?? selectedBoard?.name;

	const pickedNodes = selected
		? activeSelection.items.flatMap((item) => (item.board === selected.board && item.node ? [item.node] : []))
		: [];
	function groupSelection() {
		if (!selected || pickedNodes.length < 2) return false;
		return structure({
			kind: "group",
			board: selected.board,
			nodes: pickedNodes,
			id: freshId("layer"),
			name: t("groupedLayer"),
		});
	}
	function ungroupSelection() {
		if (!selected?.node || pickedNodes.length !== 1 || selectedLayer?.node.type !== "Frame") return false;
		return structure({ kind: "ungroup", board: selected.board, node: selected.node });
	}
	function drill(pick: Pick) {
		const board = latest.current.design?.artboards.find(({ id }) => id === pick.board);
		const node = pick.node && board && lookup(board.data.content, pick.node)?.node;
		if (!node || !isContainer(node.type)) return;
		const child = node.props.children?.find(({ props }) => !props.hidden);
		const next = child ? { board: pick.board, node: child.props.id } : pick;
		showSelection({ items: [next], primary: next, anchor: next, scope: pick });
	}
	function leaveScope() {
		const scope = selectionRef.current.scope;
		if (!scope) return;
		const board = latest.current.design?.artboards.find(({ id }) => id === scope.board);
		const parent = scope.node && board && lookup(board.data.content, scope.node)?.parent;
		showSelection({
			items: [scope],
			primary: scope,
			anchor: scope,
			...(parent ? { scope: { board: scope.board, node: parent.props.id } } : {}),
		});
	}
	function insertAt(): CanvasPlacement | undefined {
		if (!selectedBoard) return;
		const target = insertDestination;
		const siblings = target?.props.children ?? selectedBoard.data.content;
		const step = (siblings.length % 10) * 12;
		return { board: selectedBoard.id, ...(target ? { parent: target.props.id } : {}), x: 16 + step, y: 16 + step };
	}
	function insert(block: Block, svg?: string, target = insertAt(), direction?: "row" | "column") {
		if (!target) return false;
		const id = freshId("layer");
		const { x, y, ...place } = target;
		const patch = {
			...(svg === undefined ? {} : { svg, name: t("blockLabel", "Svg") }),
			...(direction ? { layout: direction } : {}),
			...(x === undefined ? {} : { x }),
			...(y === undefined ? {} : { y }),
		};
		return editBatch([{ op: "add", ...place, id, block, patch }], [{ board: target.board, node: id }]);
	}
	function insertRecipe(recipe: RecipeId, target = insertAt()) {
		if (!target) return false;
		const id = freshId("layer");
		try {
			return editBatch(recipeOperations(recipe, { ...target, id }), [{ board: target.board, node: id }]);
		} catch (error) {
			setError(message(error));
			return false;
		}
	}
	function placeLayer(target: CanvasPlacement) {
		const pending = placementRef.current;
		if (!pending || fields.current.size || dragging.current) return;
		const inserted =
			pending.kind === "recipe"
				? insertRecipe(pending.recipe, target)
				: insert(pending.block, undefined, target, pending.direction);
		if (inserted) armPlacement(undefined);
	}
	function insertFromPalette(input: Placement) {
		if (!latest.current.writable || latest.current.saving || hasPending()) {
			setError(t("insertBlocked"));
			return false;
		}
		if (!paletteFilter.place)
			return input.kind === "recipe"
				? insertRecipe(input.recipe)
				: insert(input.block, undefined, undefined, input.direction);
		setMode("select");
		armPlacement(input);
		viewport.current?.querySelector<HTMLElement>("[data-puck-stage]")?.focus();
		return true;
	}
	function svgPaste(text: string) {
		try {
			const target = insertAt();
			if (target && insert("Svg", safeSvg(text), { ...target, x: 16, y: 16 })) setPaste(undefined);
		} catch (error) {
			setError(message(error));
		}
	}
	function handlePaste(event: ClipboardEvent<HTMLElement>) {
		if (!writable || mode === "preview" || protectedElement(event.target)) return;
		const text = event.clipboardData.getData("image/svg+xml") || event.clipboardData.getData("text/plain");
		if (!/^\s*(?:<\?xml[^?]*\?>\s*)?<svg[\s>]/i.test(text)) return;
		event.preventDefault();
		svgPaste(text);
	}
	function canOpenHelp() {
		const root = editorRoot.current;
		const focused = root?.ownerDocument.activeElement;
		return (
			!!root &&
			shown &&
			authorized &&
			!!design &&
			!help.open &&
			!dragging.current &&
			!pointerContacts.current.size &&
			!placementRef.current &&
			!palettePopup.open &&
			!review &&
			!reload &&
			!pulling &&
			paste === undefined &&
			!overlayElement(focused) &&
			!root.querySelector('[aria-haspopup][aria-expanded="true"],[role="combobox"][aria-expanded="true"]')
		);
	}
	function openHelp(invoker: HTMLElement | null, event?: Event) {
		if (!canOpenHelp()) return false;
		helpInvoker.current = invoker;
		suspendedBlur.current = true;
		help.onOpenChange(true, event ? { event } : undefined);
		return true;
	}
	const changeHelp: typeof help.onOpenChange = (open, details) => {
		if (open) {
			const active = editorRoot.current?.ownerDocument.activeElement;
			openHelp(
				active instanceof HTMLElement && editorRoot.current?.contains(active) ? active : helpTrigger.current,
				details?.event,
			);
			return;
		}
		const reason = details && "reason" in details ? details.reason : undefined;
		restoreHelpFocus.current = reason === "escape-key" || reason === "close-press" || reason === "trigger-press";
		const win = editorRoot.current?.ownerDocument.defaultView;
		if (reason === "escape-key" && details?.event instanceof globalThis.KeyboardEvent && win) {
			holdDismissedEscape(win, details.event);
			if ("allowPropagation" in details && typeof details.allowPropagation === "function")
				details.allowPropagation();
		}
		help.onOpenChange(false, details);
	};
	useLayoutEffect(() => {
		if (help.open) {
			if (!shown || !authorized) help.onOpenChange(false);
			return;
		}
		const invoker = helpInvoker.current;
		helpInvoker.current = null;
		suspendedBlur.current = false;
		if (!restoreHelpFocus.current) return;
		restoreHelpFocus.current = false;
		if (!shown || !authorized) return;
		const root = editorRoot.current;
		const available = (node: HTMLElement | null | undefined): node is HTMLElement =>
			!!node?.isConnected &&
			!!root?.contains(node) &&
			!node.closest("[hidden],[inert],:disabled") &&
			!!node.getClientRects().length;
		const fallback = root?.querySelector<HTMLElement>("[data-puck-stage]");
		(available(invoker) ? invoker : available(fallback) ? fallback : helpTrigger.current)?.focus({
			preventScroll: true,
		});
	}, [help, shown, authorized]);
	function maybeOpenHelp(event: KeyboardEvent<HTMLElement>) {
		if (
			event.key !== "?" ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			event.repeat ||
			keepDraft(event.nativeEvent) ||
			commandTakes(event.nativeEvent)
		)
			return;
		const target = event.target;
		if (
			!(target instanceof HTMLElement) ||
			target.ownerDocument.activeElement !== target ||
			!editorRoot.current?.contains(target) ||
			!target.matches('[data-puck-stage], [role="treeitem"][data-puck-layer]') ||
			event.nativeEvent.composedPath().some((entry) => protectedElement(entry) || overlayElement(entry))
		)
			return;
		if (openHelp(target, event.nativeEvent)) event.preventDefault();
	}

	function keyboard(event: KeyboardEvent<HTMLElement>) {
		if (
			!shown ||
			help.open ||
			keepDraft(event.nativeEvent) ||
			commandTakes(event.nativeEvent) ||
			event.altKey ||
			protectedElement(event.target)
		)
			return;
		const key = event.key.toLowerCase(),
			mod = event.ctrlKey || event.metaKey;
		if (!mod && key === "escape" && placementRef.current) armPlacement(undefined);
		else if (!mod && key === "escape" && drawer) {
			const button = drawerButtons.current[drawer];
			setDrawer(undefined);
			button?.focus();
		} else if (!mod && key === "escape" && activeSelection.scope && !pendingDrag) leaveScope();
		else if (
			!mod &&
			mode !== "preview" &&
			event.target instanceof Element &&
			event.target.closest("[data-puck-stage]")
		) {
			if (key === "enter" && placementRef.current) {
				const target = insertAt();
				if (target) placeLayer(target);
			} else if (key === "enter" && selected) drill(selected);
			else if (writable && selected && selectedBoard) {
				if ((key === "delete" || key === "backspace") && selected.node)
					structure({ kind: "remove", board: selected.board, nodes: pickedNodes });
				else if (/^arrow(up|down|left|right)$/.test(key)) {
					const before = selectedLayer?.node.props ?? selectedBoard;
					const parent = selectedLayer?.parent?.props;
					if (parent?.layout && parent.layout !== "free") return;
					const unit = event.shiftKey ? 10 : 1;
					const patch = {
						x: before.x + (key === "arrowleft" ? -unit : key === "arrowright" ? unit : 0),
						y: before.y + (key === "arrowup" ? -unit : key === "arrowdown" ? unit : 0),
					};
					edit(
						selected.node
							? { op: "set", board: selected.board, node: selected.node, patch }
							: { op: "set_board", board: selected.board, patch },
					);
				} else return;
			} else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	}
	async function exportDesign(format: "json" | "html") {
		if (!design || !snapshot || !readable) return;
		await action.run(async (ctx) => {
			await latest.current.io.read(ctx);
			const name = (design.name || "design").replace(/[^\p{L}\p{N}_. -]/gu, "_").slice(0, 100);
			if (format === "json")
				download(dirty ? serialized : snapshot.content, `${name}.puck.json`, "application/json");
			else download(renderHtml(design), `${name}.html`, "text/html");
		});
	}
	const copy =
		snapshot && authorized && design
			? { read: io.read, content: dirty ? serialized : snapshot.content, savedRevision: snapshot.revision }
			: undefined;
	const reference = spot.kind === "file" ? t("shareFile", spot.machine, spot.path) : t("shareCanvas", spot.thing);
	const share =
		!dirty && !pending && !changed && !saving && snapshot && selected
			? [
					reference,
					t("shareRevision", snapshot.revision),
					t("shareBoard", selected.board),
					...(selected.node ? [t("shareNode", selected.node)] : []),
				].join("\n")
			: null;
	const editEnabled = authorized && writable && !saving && mode !== "preview";
	const canGroup = editEnabled && !pending && pickedNodes.length >= 2;
	const canUngroup =
		editEnabled &&
		!pending &&
		pickedNodes.length === 1 &&
		selectedLayer?.node.type === "Frame" &&
		!!selectedLayer.node.props.children?.length;
	const canUndo = editEnabled && !pending && !!history && history.at > 0;
	const canRedo = editEnabled && !pending && !!history && history.at < history.all.length - 1;
	const commandsAvailable = shown && !commandFocusBlocked && !help.open;
	useCommand(
		puckCommands.save,
		commandsAvailable && authorized && writable && !saving && !changed && (dirty || pending) ? save : undefined,
	);
	useCommand(puckCommands.undo, commandsAvailable && canUndo ? () => undo(-1) : undefined);
	useCommand(puckCommands.redo, commandsAvailable && canRedo ? () => undo(1) : undefined);
	useCommand(puckCommands.group, commandsAvailable && canGroup ? () => void groupSelection() : undefined);
	useCommand(puckCommands.ungroup, commandsAvailable && canUngroup ? () => void ungroupSelection() : undefined);
	useCommand(
		puckCommands.select,
		commandsAvailable && authorized && mode !== "preview" ? () => setMode("select") : undefined,
	);
	useCommand(
		puckCommands.pan,
		commandsAvailable && authorized && mode !== "preview" ? () => setMode("pan") : undefined,
	);
	useCommand(
		puckCommands.help,
		commandsAvailable && authorized
			? () => {
					const target = editorRoot.current?.ownerDocument.activeElement;
					if (
						target instanceof HTMLElement &&
						editorRoot.current?.contains(target) &&
						!protectedElement(target) &&
						!overlayElement(target)
					)
						openHelp(target);
				}
			: undefined,
	);
	const keys = usePuckCommandKeys();
	const {
		save: saveKey,
		undo: undoKey,
		redo: redoKey,
		group: groupKey,
		ungroup: ungroupKey,
		select: selectKey,
		pan: panKey,
	} = keys;

	const properties = design
		? {
				design,
				selected,
				selection: activeSelection,
				edit,
				structure,
				writable: editEnabled,
				onSelect: choose,
				onDrill: drill,
				onMove: moveLayers,
				onTreeDrag: markDrag,
				onKeyboardFocus: setKeyboardMarker,
				keyboardMarker,
				onExport: exportDesign,
			}
		: undefined;
	const command = (
		label: string,
		inside: ReactNode,
		run: () => void,
		pressed?: boolean,
		disabled?: boolean,
		keys?: string | null,
	) => (
		<NavigationHint label={label} keys={keys ?? undefined}>
			<Button
				aria-label={label}
				aria-pressed={pressed}
				hierarchy={pressed ? "primary" : "tertiary"}
				density="compact"
				disabled={disabled}
				onClick={run}
			>
				{inside}
			</Button>
		</NavigationHint>
	);
	return (
		<section
			ref={editorRoot}
			aria-label={t("canvas")}
			className={styles.surface}
			data-puck-editor=""
			data-puck-target={spot.kind}
			onFocusCapture={(event) => setCommandFocusBlocked(Boolean(protectedElement(event.target)))}
			onBlurCapture={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) setCommandFocusBlocked(false);
			}}
			onKeyDownCapture={(event) => {
				if (!help.open && keyboardMarker && (event.key === "Enter" || event.key === "Escape"))
					setKeyboardMarker(undefined);
				maybeOpenHelp(event);
			}}
			onPointerDownCapture={(event) => {
				if (event.target instanceof Element && event.target.closest("[data-puck-stage]"))
					pointerContacts.current.add(event.pointerId);
				if (keyboardMarker && !help.open) setKeyboardMarker(undefined);
			}}
			onKeyDown={keyboard}
			onPaste={handlePaste}
		>
			{header?.(copy)}
			{failed && <ErrorLine text={failed} />}
			{(!connected || !readable) && !failed && !unavailable && <LoadingStatus label={t("loading")} />}
			{((!readable && failed) || unavailable) && <NotAvailable />}
			{authorized && design && properties && (
				<>
					<div
						className={styles.statusBar}
						data-puck-status={changed ? "conflict" : dirty || pending ? "dirty" : "saved"}
					>
						<output>
							<PuckMark
								name={changed ? "warning" : !writable ? "locked" : dirty || pending ? "rename" : "saved"}
							/>
							{changed ? t("conflict") : !writable ? t("readOnly") : dirty || pending ? t("draft") : t("saved")}
						</output>
						<Stack direction="row" gap="xxSmall" align="center" wrap="wrap">
							{command(t("undo"), <PuckMark name="undo" />, () => undo(-1), undefined, !canUndo, undoKey)}
							{command(t("redo"), <PuckMark name="redo" />, () => undo(1), undefined, !canRedo, redoKey)}
							<Button
								hierarchy="tertiary"
								density="compact"
								onClick={() => setMode(mode === "preview" ? "select" : "preview")}
							>
								{mode === "preview" ? t("edit") : t("preview")}
							</Button>
							<Popover.Root modal="trap-focus" popup={draftPopup({ ...help, onOpenChange: changeHelp })}>
								<NavigationHint label={t("shortcuts")} keys={keys.help ?? "?"}>
									<Popover.Trigger
										render={
											<IconButton
												ref={helpTrigger}
												density="compact"
												hierarchy="tertiary"
												aria-label={t("shortcuts")}
												onMouseDown={(event) => {
													if (canOpenHelp()) event.preventDefault();
												}}
											/>
										}
									>
										<KeyboardIcon />
									</Popover.Trigger>
								</NavigationHint>
								<PuckShortcutReference
									pane={editorRoot}
									keys={keys}
									writable={writable}
									preview={mode === "preview"}
									close={() => help.onOpenChange(false)}
								/>
							</Popover.Root>
							{sendTarget && (
								<SendToAgent
									key={`${identity(spot)}:${snapshot?.revision}:${selected?.board}:${selected?.node}`}
									target={sendTarget}
									compact
									t={t}
									source={t("canvas")}
									context={() => share}
									disabled={!share}
									captureOnPointerDown={false}
									onPreviewChange={setReview}
									guard={{
										denied: t("shareDenied"),
										authorize: async (ctx) => {
											if (
												!share ||
												!snapshot ||
												latest.current.dirty ||
												latest.current.saving ||
												hasPending()
											)
												return false;
											const version = generation.current;
											const saved = await latest.current.io.read(ctx);
											return (
												generation.current === version &&
												!latest.current.saving &&
												saved.snapshot.revision === snapshot.revision
											);
										},
									}}
								/>
							)}
							<Button
								hierarchy="secondary"
								density="compact"
								pending={saving}
								title={saveKey || undefined}
								disabled={(!dirty && !pending) || !writable || changed}
								onClick={() => void save()}
							>
								{t("save")}
							</Button>
						</Stack>
					</div>
					{pendingFields && (
						<div className={styles.controls}>
							<span>{t("unfinishedFields")}</span>
							<Button
								hierarchy="tertiary"
								onMouseDown={(event) => event.preventDefault()}
								onClick={discardFields}
							>
								{t("discardFields")}
							</Button>
						</div>
					)}
					{changed && (
						<div className={styles.controls}>
							{reload ? (
								<>
									<span>{t("confirmReload")}</span>
									<Button
										semantic="negative"
										hierarchy="secondary"
										pending={pulling}
										onClick={() => void reloadDesign()}
									>
										{t("reload")}
									</Button>
									<Button hierarchy="tertiary" onClick={cancelReload}>
										{t("cancel")}
									</Button>
								</>
							) : (
								<Button hierarchy="tertiary" onClick={() => askReload(true)}>
									{t("reload")}
								</Button>
							)}
						</div>
					)}
					<ErrorLine text={error ?? action.error} />
					{placement ? <output>{t("placeHelp")}</output> : null}
					{paste !== undefined && (
						<div className={styles.pastePanel}>
							<TextArea
								aria-label={t("pasteSvg")}
								value={paste}
								rows={3}
								maxLength={MAX_SVG}
								onChange={(event) => setPaste(event.target.value)}
							/>
							<Button
								hierarchy="secondary"
								disabled={!paste.trim() || !editEnabled}
								onClick={() => svgPaste(paste)}
							>
								{t("pasteAction")}
							</Button>
							<Button hierarchy="tertiary" onClick={() => setPaste(undefined)}>
								{t("cancel")}
							</Button>
						</div>
					)}
					<div
						ref={viewport}
						className={styles.frame}
						data-drawer={drawer}
						data-wide-panels-hidden={hideWidePanels}
						data-preview={mode === "preview"}
						inert={help.open}
					>
						<aside className={styles.left} data-puck-panel="layers" aria-label={t("layers")}>
							<SegmentedControl.Root
								className={styles.sideViewSelector}
								aria-label={t("layers")}
								density="compact"
								value={[leftPanel]}
								onValueChange={([panel]) => {
									if (panel === "layers" || panel === "components") setLeftPanel(panel);
								}}
							>
								<SegmentedControl.Item value="layers">
									<PuckMark name="layer" /> {t("layers")}
								</SegmentedControl.Item>
								<SegmentedControl.Item value="components">{t("components")}</SegmentedControl.Item>
							</SegmentedControl.Root>
							{drawer === "layers" && (
								<Button
									className={styles.drawerClose}
									hierarchy="tertiary"
									density="compact"
									onClick={() => {
										setDrawer(undefined);
										drawerButtons.current.layers?.focus();
									}}
								>
									{t("closePanel", t("layers"))}
								</Button>
							)}
							{leftPanel === "layers" ? (
								<InspectorDrafts.Provider value={inspectorDrafts}>
									<LayerTree key={fieldEpoch} {...properties} />
								</InspectorDrafts.Provider>
							) : (
								<Palette
									add={(block, direction) => insertFromPalette({ kind: "block", block, direction })}
									addRecipe={(recipe) => insertFromPalette({ kind: "recipe", recipe })}
									disabled={!editEnabled}
									filter={paletteFilter}
									destination={insertLabel}
									change={setPaletteFilter}
								/>
							)}
						</aside>
						<DesignCanvas
							design={design}
							selected={selected}
							selection={activeSelection}
							onSelect={choose}
							onDrill={drill}
							placing={!!placement}
							onPlace={placeLayer}
							cancelPlacement={() => armPlacement(undefined)}
							edit={edit}
							onDragDraft={markDrag}
							writable={writable && !saving}
							shown={shown}
							mode={mode}
							controls={
								<>
									{mode !== "preview" && (
										<>
											{command(
												t("select"),
												<PuckMark name="select" />,
												() => setMode("select"),
												mode === "select",
												false,
												selectKey,
											)}
											{command(
												t("hand"),
												<PuckMark name="pan" />,
												() => setMode("pan"),
												mode === "pan",
												false,
												panKey,
											)}
											{command(
												t("addArtboard"),
												<PuckMark name="addBoard" />,
												() => {
													const id = freshId("board");
													editBatch([{ op: "new_board", id }], [{ board: id }]);
												},
												undefined,
												!editEnabled,
											)}
											{command(
												t("groupLayers"),
												<PuckMark name="group" />,
												groupSelection,
												undefined,
												!canGroup,
												groupKey,
											)}
											{command(
												t("ungroupLayers"),
												<PuckMark name="ungroup" />,
												ungroupSelection,
												undefined,
												!canUngroup,
												ungroupKey,
											)}
											{activeSelection.scope
												? command(
														t("leaveScope"),
														<PuckMark name="collapsed" />,
														leaveScope,
														undefined,
														pending,
														"Esc",
													)
												: null}
											{command(
												t("pasteSvg"),
												<PuckMark name="paste" />,
												() => setPaste(""),
												undefined,
												!editEnabled,
											)}
											{command(
												t("importSvg"),
												<PuckMark name="import" />,
												() => file.current?.click(),
												undefined,
												!editEnabled,
											)}
											<Popover.Root popup={palettePopup}>
												<Popover.Trigger
													render={
														<Button hierarchy="tertiary" density="compact" disabled={!editEnabled} />
													}
												>
													{t("insert")}
												</Popover.Trigger>
												<Popover.Portal>
													<Popover.Positioner align="start" sideOffset={4}>
														<Popover.Popup
															className={styles.insertPopup}
															finalFocus={paletteFilter.place ? false : undefined}
														>
															<Palette
																add={(block, direction) => {
																	if (insertFromPalette({ kind: "block", block, direction }))
																		palettePopup.onOpenChange(false);
																}}
																addRecipe={(recipe) => {
																	if (insertFromPalette({ kind: "recipe", recipe }))
																		palettePopup.onOpenChange(false);
																}}
																filter={paletteFilter}
																destination={insertLabel}
																change={setPaletteFilter}
																disabled={!editEnabled}
															/>
														</Popover.Popup>
													</Popover.Positioner>
												</Popover.Portal>
											</Popover.Root>
											<Button
												className={styles.wideOnly}
												hierarchy="tertiary"
												density="compact"
												aria-pressed={hideWidePanels}
												onClick={() => setHideWidePanels((hide) => !hide)}
											>
												{t(hideWidePanels ? "showPanels" : "hidePanels")}
											</Button>
										</>
									)}
									<Menu.Root>
										<Menu.Trigger render={<Button hierarchy="tertiary" density="compact" />}>
											{t("export")}
										</Menu.Trigger>
										<Menu.Portal>
											<Menu.Positioner align="end" sideOffset={4}>
												<Menu.Popup>
													<Menu.Item onClick={() => void exportDesign("json")}>
														{t("exportJson")}
													</Menu.Item>
													<Menu.Item onClick={() => void exportDesign("html")}>
														{t("exportHtml")}
													</Menu.Item>
												</Menu.Popup>
											</Menu.Positioner>
										</Menu.Portal>
									</Menu.Root>
								</>
							}
						/>
						<aside className={styles.right} data-puck-panel="inspector" aria-label={t("inspector")}>
							{drawer === "inspector" && (
								<Button
									className={styles.drawerClose}
									hierarchy="tertiary"
									density="compact"
									onClick={() => {
										setDrawer(undefined);
										drawerButtons.current.inspector?.focus();
									}}
								>
									{t("closePanel", t("inspector"))}
								</Button>
							)}
							<InspectorDrafts.Provider value={inspectorDrafts}>
								<Inspector key={fieldEpoch} {...properties} />
							</InspectorDrafts.Provider>
						</aside>
					</div>
					<div className={styles.drawerControls} hidden={mode === "preview"}>
						{(["layers", "inspector"] as const).map((key) => (
							<Button
								key={key}
								density="compact"
								hierarchy="secondary"
								aria-expanded={drawer === key}
								ref={(el) => {
									if (el) drawerButtons.current[key] = el;
								}}
								onClick={() => {
									if (drawer === key) {
										setDrawer(undefined);
										drawerButtons.current[key]?.focus();
									} else {
										setDrawer(key);
										requestAnimationFrame(() =>
											viewport.current
												?.querySelector<HTMLElement>(
													`[data-puck-panel="${key}"] input:not(:disabled),[data-puck-panel="${key}"] button[tabindex="0"]`,
												)
												?.focus(),
										);
									}
								}}
							>
								<PuckMark name={key === "layers" ? "layer" : "inspector"} /> {t(key)}
							</Button>
						))}
					</div>
					<input
						ref={file}
						hidden
						type="file"
						accept=".svg,image/svg+xml"
						onChange={(event) => {
							const chosen = event.currentTarget.files?.[0];
							event.currentTarget.value = "";
							if (!chosen) return;
							if (chosen.size > MAX_SVG) {
								setError("SVG exceeds 48 KiB.");
								return;
							}
							void chosen.text().then(
								(text) => {
									if (latest.current.writable) svgPaste(text);
								},
								(error) => setError(message(error)),
							);
						}}
					/>
				</>
			)}
		</section>
	);
}
