import { Button, EmptyState, Field, IconButton, Input, Link, TextArea } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	lastName,
	QUERY_MAX,
	type SessionId,
	uuidv7,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	AddIcon,
	AutoAwesomeIcon,
	CodeIcon,
	CommandScope,
	ConfirmPopover,
	DeleteIcon,
	DownloadIcon,
	EditIcon,
	ErrorLine,
	type Held,
	KeyboardIcon,
	LinkIcon,
	MoveUpIcon,
	NotAvailable,
	OpenInFullIcon,
	OpenInNewIcon,
	PageConnection,
	Popover,
	RedoIcon,
	RefreshIcon,
	RowNote,
	SearchIcon,
	SubdirectoryArrowRightIcon,
	UndoIcon,
	useCommandTakes,
	useHeld,
	useMessages,
	useNarrowViewport,
	usePopup,
	useRegistry,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { type SessionTabs, useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
import { useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { type PaneId, usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { attachGestures, holdDismissedEscape } from "../../shared/canvas-gestures/gestures.ts";
import { CompactMarkdown } from "../../shared/compact-markdown/compact-markdown.tsx";
import { draftPopup, keepDraft } from "../../shared/draft-keys/draft-keys.ts";
import { DraftSearch } from "../../shared/draft-keys/draft-search.tsx";
import { useGuidedNavigation } from "../../shared/guided-navigation/guide-bar.tsx";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { OverviewMap } from "../../shared/navigation-controls/overview-map.tsx";
import { NavigationHint, ZoomStrip } from "../../shared/navigation-controls/zoom-strip.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { ShortcutReference } from "../../shared/shortcut-reference/shortcut-reference.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import { ThingEditorPicker } from "../../shared/thing-editor/picker.web.tsx";
import { SendThingSnapshot } from "../../shared/thing-editor/send.web.tsx";
import { isThingSpot } from "../../shared/thing-editor/target.ts";
import { CameraStore } from "../../shared/viewport/camera.ts";
import { boundsOf, fitted, viewOf, zoomedTo } from "../../shared/viewport/geometry.ts";
import {
	useWorkspaceMachinePicker,
	WorkspaceMachinePicker,
} from "../../shared/workspace-finder/machine-picker.web.tsx";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import { CanvasMenu } from "./canvas-menu.tsx";
import {
	MINDMAP_MAX_LINKS,
	type MindmapChangeRecord,
	type MindmapDocument,
	type MindmapFileSnapshot,
	type MindmapId,
	MindmapKind,
	type MindmapLayout,
	type MindmapLook,
	type MindmapNode,
	type MindmapSaveResult,
	MindmapService,
	type MindmapSpot,
	messages,
	parseMindmapYaml,
	serializeMindmapYaml,
	validateMindmapDocument,
} from "./contract.ts";
import { MindmapPane, type MindmapPaneSpot, mindmapPaneKey, mindmapPaneRoute } from "./contract.web.ts";
import { CrossLinkComposer } from "./cross-link-composer.tsx";
import { dragTranslation, GRID_UNIT, previewDrag, type Translation } from "./drag-layout.ts";
import {
	cameraOf,
	computeMindmapLayout,
	ensureNodeVisibleTransform,
	estimateTextLinePx,
	MAX_ZOOM,
	MIN_ZOOM,
	type MindmapLayoutResult,
	type MindmapViewportTransform,
	makeEdgeKey,
	navigateMindmapNode,
	type PositionedMindmapNode,
	transformOf,
} from "./layout.ts";
import { MindmapLiveControls, MindmapLiveOverlay, viewerKey } from "./live-controls.web.tsx";
import styles from "./mindmap.module.css";
import { persistedNodeIds } from "./mindmap-diff.ts";
import {
	addChildNode,
	addCrossLink,
	addSiblingNode,
	captureSubtreeClipboard,
	deleteNode,
	describeNodeTitle,
	EMPTY_MINDMAP_HISTORY,
	findNode,
	findParent,
	flattenAllNodes,
	isDescendantOrSelf,
	linksForNode,
	type MindmapClipboardPayload,
	type MindmapHistory,
	moveNodeGroup,
	moveNodePosition,
	pasteSubtree,
	preserveCommittedIds,
	previewMindmap,
	promoteNode,
	recordHistory,
	redoHistory,
	removeCrossLink,
	reorderSibling,
	reparentNode,
	resetNodePositions,
	switchMindmapLayout,
	toggleNodeCollapsed,
	undoHistory,
	updateCrossLinkLabel,
	updateNodeText,
	validReparentTargets,
} from "./mindmap-model.ts";
import { useNavigationKeys, useNavigationReference } from "./navigation-keys.ts";
import { MindmapPresencePublisher, useMindmapRoom } from "./presence.web.tsx";
import { type MindmapColorScheme, rasterizeMindmapSvgToPng, renderMindmapExportSvg } from "./svg-export.ts";
import type { MindmapThingSurface } from "./thing.web.tsx";

const EMPTY_READ = [] as const;
const AUTOSAVE_DEBOUNCE_MS = 220;
const ZOOM_FACTOR = 1.25;
// Reserve the actual rendered trays, including touch targets, wrapping, and the raised phone overview.
const EMPTY_STAGE = { width: 0, height: 0, tools: 0, tray: 0, side: 0, rtl: false };
function fitCanvas({ bounds }: MindmapLayoutResult, size: typeof EMPTY_STAGE) {
	const { width, height, tools, tray, side, rtl } = size;
	const pad = Math.min(18, width * 0.1, Math.max(1, (height - tray) * 0.1));
	const fit = (bottom: number, left: number, right: number) =>
		fitted(
			[{ x: bounds.minX, y: bounds.minY, w: bounds.width, h: bounds.height }],
			size,
			{ left: left + pad, right: right + pad, top: pad, bottom: bottom + pad },
			1,
			MIN_ZOOM,
			MAX_ZOOM,
		);
	const above = fit(Math.max(tools, tray), 0, 0);
	const beside = fit(tools, rtl ? side : 0, rtl ? 0 : side);
	const chosen = beside && (!above || beside.zoom > above.zoom) ? beside : above;
	return chosen ? transformOf(chosen) : { panX: 0, panY: 0, zoom: 1 };
}
const GLANCE_ZOOM = 0.7;

type MindmapClient = Held<typeof MindmapService, typeof EMPTY_READ>["plain"];

function detectColorScheme(): MindmapColorScheme {
	if (typeof document !== "undefined") {
		const explicit =
			document.documentElement.style.colorScheme ||
			(document.documentElement.getAttribute("data-color-scheme") ??
				document.documentElement.getAttribute("data-theme"));
		if (explicit === "dark") return "dark";
		if (explicit === "light") return "light";
	}
	if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
		try {
			if (window.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
		} catch {
			// Ignore unsupported media queries.
		}
	}
	return "light";
}

export function useActiveColorScheme(): MindmapColorScheme {
	const [scheme, setScheme] = useState<MindmapColorScheme>(detectColorScheme);
	useEffect(() => {
		const sync = () => {
			const next = detectColorScheme();
			setScheme((prev) => (prev === next ? prev : next));
		};
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-color-scheme", "data-theme", "class", "style"],
		});
		const mql = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
		mql?.addEventListener?.("change", sync);
		return () => {
			observer.disconnect();
			mql?.removeEventListener?.("change", sync);
		};
	}, []);
	return scheme;
}

function downloadBlob(filePath: string, suffix: "svg" | "png", blob: Blob): void {
	const base =
		lastName(filePath)
			.replace(/\.(?:mindmap\.ya?ml|myaml)$/i, "")
			.trim() || "mindmap";
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = `${base}-mindmap.${suffix}`;
	document.body.append(link);
	try {
		link.click();
	} finally {
		link.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}

function mindmapTabs(tabs: SessionTabs, spot: MindmapSpot | undefined): PaneId[] {
	if (!spot) {
		return tabs.views
			.filter((view) => view.closable && view.pane === `side:${MindmapPane.part}`)
			.map((view) => view.pane);
	}
	const key = mindmapPaneKey(spot);
	return closableSidePaneIds(tabs.views, MindmapPane.part, (piece) => {
		const parsed = mindmapPaneRoute.parse(piece);
		return !!parsed && mindmapPaneKey(parsed.value) === key;
	});
}

function findHitNode(
	layoutResult: MindmapLayoutResult,
	worldX: number,
	worldY: number,
	excludeId: string,
): PositionedMindmapNode | undefined {
	const pad = 14;
	let best: PositionedMindmapNode | undefined;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const candidate of layoutResult.nodes) {
		if (candidate.id === excludeId) continue;
		const halfW = candidate.width / 2 + pad;
		const halfH = candidate.height / 2 + pad;
		if (Math.abs(worldX - candidate.x) <= halfW && Math.abs(worldY - candidate.y) <= halfH) {
			const dist = Math.hypot(worldX - candidate.x, worldY - candidate.y);
			if (dist < bestDist) {
				bestDist = dist;
				best = candidate;
			}
		}
	}
	return best;
}

// The stage is clipped, not scrollable. Measure the rendered focus target (Markdown can
// grow beyond its layout box) and leave room for its focus ring. Never change the zoom.
function focusPan(view: DOMRect, card: DOMRect, overview?: DOMRect) {
	const gap = 12;
	function shift(start: number, end: number, min: number, max: number) {
		const pad = Math.max(0, Math.min(gap, (max - min - (end - start)) / 2));
		if (end - start > max - min) return (min + max - start - end) / 2;
		return Math.max(min + pad - start, Math.min(0, max - pad - end));
	}
	let x = shift(card.left, card.right, view.left, view.right);
	let y = shift(card.top, card.bottom, view.top, view.bottom);
	if (
		overview &&
		card.right + x > overview.left - gap &&
		card.left + x < overview.right + gap &&
		card.bottom + y > overview.top - gap
	) {
		// The overview occupies the bottom inline-end corner. Prefer the smaller pan
		// that fits the whole card, including when inline-end is on the left.
		const above = overview.top - gap - card.bottom;
		const onRight = overview.left > view.left + view.width / 2;
		const beside = onRight ? overview.left - gap - card.right : overview.right + gap - card.left;
		const fitsBeside = card.left + beside >= view.left && card.right + beside <= view.right;
		if (fitsBeside && (card.top + above < view.top || Math.abs(beside) < Math.abs(above))) x = beside;
		else y = Math.max(view.top - card.top, above);
	}
	return { x, y };
}

// Keep the editor at reading size and inside the stage even when a large map fits at 10%.
function editorPlacement(
	node: PositionedMindmapNode,
	view: MindmapViewportTransform,
	size: { width: number; height: number },
) {
	// The minimap hides during editing, but the two floating toolbars remain usable.
	const availableHeight = size.height - (size.width < 780 ? 144 : 76);
	const width = Math.min(340, Math.max(1, size.width - 16));
	const height = Math.min(132, Math.max(1, availableHeight - 16));
	const x = Math.max(8, Math.min(size.width - width - 8, view.panX + node.x * view.zoom - width / 2));
	const y = Math.max(8, Math.min(availableHeight - height - 8, view.panY + node.y * view.zoom - height / 2));
	return {
		left: (x - view.panX) / view.zoom,
		top: (y - view.panY) / view.zoom,
		width,
		// A vertically resized textarea may need more room below the node.
		maxHeight: Math.max(1, availableHeight - 16),
		overflow: "auto",
		transform: `scale(${1 / view.zoom}) translateY(min(0px, calc(${availableHeight - y - 8}px - 100%)))`,
		transformOrigin: "top left",
		zIndex: 2,
	};
}

function NodeFinder({
	nodes,
	onPick,
	disabled,
}: {
	readonly nodes: readonly PositionedMindmapNode[];
	readonly onPick: (node: PositionedMindmapNode) => void;
	readonly disabled: boolean;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const narrow = useNarrowViewport();
	const [query, setQuery] = useState("");
	const matches = useMemo(() => {
		const term = query.trim().toLowerCase();
		return nodes.filter((item) => item.node.text.toLowerCase().includes(term));
	}, [nodes, query]);
	return (
		<Popover.Root popup={draftPopup(popup)}>
			<Popover.Trigger render={<IconButton aria-label={t("findNode")} title={t("findNode")} disabled={disabled} />}>
				<SearchIcon />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" side="bottom" sideOffset={4}>
					<Popover.Popup className={styles.popoverBody} aria-label={t("findNode")}>
						<DraftSearch
							aria-label={t("findNode")}
							autoFocus={!narrow}
							maxLength={QUERY_MAX}
							value={query}
							onValueChange={setQuery}
							onClear={query ? () => setQuery("") : undefined}
							placeholder={t("findNode")}
							clearLabel={t("clearSearch")}
						/>
						<div className={styles.targetList} data-mindmap-results="">
							{matches.length === 0 ? (
								<RowNote>{t("noNodes")}</RowNote>
							) : (
								matches.map((item) => (
									<button
										type="button"
										className={styles.targetOption}
										key={item.id}
										disabled={disabled}
										style={{ paddingInlineStart: 8 + Math.min(item.depth, 5) * 10 }}
										onClick={() => {
											popup.onOpenChange(false);
											onPick(item);
										}}
									>
										{item.lines.join(" ")}
									</button>
								))
							)}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

function formatZoomPercent(zoom: number): string {
	const pct = zoom * 100;
	if (pct < 1) return `${pct.toFixed(1)}%`;
	if (pct < 10 && Math.abs(pct - Math.round(pct)) >= 0.05) return `${pct.toFixed(1)}%`;
	return `${Math.round(pct)}%`;
}

function trySerializeValidDocument(
	doc: MindmapDocument,
): { readonly ok: true; readonly yaml: string } | { readonly ok: false; readonly message: string } {
	const problems = validateMindmapDocument(doc);
	if (problems.length > 0) {
		return { ok: false, message: problems[0]!.message };
	}
	try {
		return { ok: true, yaml: serializeMindmapYaml(doc) };
	} catch (err) {
		return { ok: false, message: err instanceof Error ? err.message : String(err) };
	}
}

type SaveStatus = "clean" | "unsaved" | "saving" | "saved" | "conflict" | "refused";
type ConflictRecord = Extract<MindmapSaveResult, { readonly ok: false }>;

interface FrozenTarget {
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly path: string;
}

interface CheckedRouteRecord {
	readonly requestKey: string;
	readonly kind: "mindmap" | "other-file";
	readonly spot: MindmapSpot;
}

export function MindmapSidePaneView({
	ThingSurface,
	...props
}: SidePartProps<MindmapPaneSpot | undefined> & { readonly ThingSurface: typeof MindmapThingSurface }) {
	const { session, conversation, route } = props;
	const side = useSessionSide();
	const { t } = useMessages(messages);
	const spot = route.value;
	if (isThingSpot<typeof MindmapKind>(spot))
		return (
			<section className={styles.pane} data-mindmap-thing-pane="">
				<div className={styles.finderBar}>
					<ThingEditorPicker
						kind={MindmapKind}
						workspace={session}
						value={spot.thing}
						input={{}}
						labels={{ pick: t("pickThing"), empty: t("noThings"), make: t("makeThing"), name: t("kindTitle") }}
						canSwitch={() => Boolean(side)}
						onPick={(next) => side?.open(MindmapPane, next)}
					/>
				</div>
				<ThingSurface
					key={spot.thing}
					workspace={session}
					map={spot.thing}
					closeKey={mindmapPaneKey(spot)}
					sendTarget={{ session, conversation }}
				/>
			</section>
		);
	return <MindmapFilePane {...props} />;
}

function MindmapFilePane({ session, conversation, route }: SidePartProps<MindmapPaneSpot | undefined>) {
	const { t } = useMessages(messages);
	const paneRef = useRef<HTMLElement>(null);
	const hold = useHeld(MindmapService, {}, EMPTY_READ);
	const client = hold.kind === "ready" ? hold.held.plain : undefined;
	const tabs = useSessionTabs();
	const side = useSessionSide();
	const convLoc = useConversationLocation(session, conversation);
	const sessionMachine = convLoc.kind === "ready" ? (convLoc.chosen?.machine ?? undefined) : undefined;
	const sessionFolder = convLoc.kind === "ready" ? (convLoc.chosen?.folder ?? undefined) : undefined;

	const routeSpot = isThingSpot(route.value) ? undefined : (route.value as MindmapSpot | undefined);
	const routeMachine = routeSpot?.machine;
	const routePath = routeSpot?.path;
	const currentRequestKey =
		routeMachine !== undefined && routePath !== undefined ? `${routeMachine}:${routePath}` : undefined;

	const [pathInput, setPathInput] = useState(routePath ?? "");
	const [localSpot, setLocalSpot] = useState<MindmapSpot>();
	const [checkedRoute, setCheckedRoute] = useState<CheckedRouteRecord>();
	const [loadErr, setLoadErr] = useState<string>();
	const [resolvingRoute, setResolvingRoute] = useState(false);
	const [pinnedDirty, setPinnedDirty] = useState<{
		readonly spot: MindmapSpot;
		readonly closeKey: string;
	} | null>(null);

	const unsavedRef = useRef(false);
	const pinnedDirtyRef = useRef<{ readonly spot: MindmapSpot; readonly closeKey: string } | null>(null);
	const activeVerifiedRef = useRef<{ readonly spot: MindmapSpot; readonly closeKey: string } | null>(null);
	const replacing = useRef<{ from: PaneId; to: MindmapSpot } | null>(null);

	const onUnsavedChange = useCallback((dirty: boolean) => {
		unsavedRef.current = dirty;
		if (dirty) {
			if (pinnedAtRouteKeyRef.current === null) {
				pinnedAtRouteKeyRef.current = lastSettledRouteKeyRef.current;
			}
			const current = pinnedDirtyRef.current ?? activeVerifiedRef.current;
			if (current) {
				pinnedDirtyRef.current = current;
				setPinnedDirty((prev) =>
					prev &&
					prev.spot.machine === current.spot.machine &&
					prev.spot.path === current.spot.path &&
					prev.closeKey === current.closeKey
						? prev
						: current,
				);
			}
		} else if (pinnedDirtyRef.current !== null) {
			pinnedDirtyRef.current = null;
			setPinnedDirty(null);
		} else {
			pinnedAtRouteKeyRef.current = null;
		}
	}, []);

	const currentRouteCloseKey = mindmapPaneKey(routeSpot);
	usePaneCloseProtection(MindmapPane.part, currentRouteCloseKey, pinnedDirty !== null);

	useEffect(() => {
		const move = replacing.current;
		if (!tabs || !move || tabs.shown === move.from) return;
		replacing.current = null;
		if (!unsavedRef.current && mindmapTabs(tabs, move.to).includes(tabs.shown)) {
			tabs.close([move.from]);
		}
	}, [tabs]);

	const finderActionRef = useRef<{ seq: number; controller: AbortController | null }>({
		seq: 0,
		controller: null,
	});
	const verifiedFinderTargetRef = useRef<MindmapSpot | null>(null);
	const cancelPendingFinderOpen = useCallback(() => {
		finderActionRef.current.seq += 1;
		if (finderActionRef.current.controller) {
			finderActionRef.current.controller.abort();
			finderActionRef.current.controller = null;
		}
		verifiedFinderTargetRef.current = null;
	}, []);

	useEffect(() => () => cancelPendingFinderOpen(), [cancelPendingFinderOpen]);

	const isPinnedDirty = pinnedDirty !== null;
	const prevRequestKeyRef = useRef(currentRequestKey);
	const lastSettledRouteKeyRef = useRef(currentRequestKey ?? "");
	const pinnedAtRouteKeyRef = useRef<string | null>(null);

	// Scope route-sync and finder cancellation strictly to real external `currentRequestKey` transitions,
	// never to `localSpot` picker opens or `isPinnedDirty` autosave transitions on an unchanged route.
	useEffect(() => {
		if (prevRequestKeyRef.current === currentRequestKey) return;
		prevRequestKeyRef.current = currentRequestKey;
		cancelPendingFinderOpen();
		const pinned = pinnedDirtyRef.current;
		if (unsavedRef.current && pinned) {
			setPathInput(pinned.spot.path);
			const sameAsPinned = routeMachine === pinned.spot.machine && routePath === pinned.spot.path;
			setLoadErr(sameAsPinned ? undefined : routeNavRef.current.t("unsavedSwitchBlocked"));
			return;
		}
		lastSettledRouteKeyRef.current = currentRequestKey ?? "";
		setPathInput(routePath ?? "");
		setLocalSpot(undefined);
		setLoadErr(undefined);
	}, [cancelPendingFinderOpen, currentRequestKey, routeMachine, routePath]);

	// Catch up deferred external route transitions ONLY when the external route key `(currentRequestKey ?? "")`
	// actually changed away from `pinnedAtRouteKeyRef.current` while `pinnedDirty` was active.
	// Standalone `localSpot` edits/cancels/saves where the incoming `route` prop stayed on `B` or empty `""`
	// have `(currentRequestKey ?? "") === pinnedRouteKey`, so `localSpot` and any in-flight finder Open stay intact.
	useEffect(() => {
		if (pinnedDirty !== null) {
			if (pinnedAtRouteKeyRef.current === null) {
				pinnedAtRouteKeyRef.current = lastSettledRouteKeyRef.current;
			}
			return;
		}
		const pinnedRouteKey = pinnedAtRouteKeyRef.current;
		pinnedAtRouteKeyRef.current = null;
		if (pinnedRouteKey === null) return;
		const nowRouteKey = currentRequestKey ?? "";
		if (nowRouteKey !== pinnedRouteKey) {
			lastSettledRouteKeyRef.current = nowRouteKey;
			setPathInput(routePath ?? "");
			setLocalSpot(undefined);
			setLoadErr(undefined);
		}
	}, [currentRequestKey, pinnedDirty, routePath]);

	const activeSpot = pinnedDirty?.spot ?? localSpot ?? routeSpot;
	const picker = useWorkspaceMachinePicker(session, activeSpot?.machine ?? sessionMachine);
	const effectiveMachine = picker.machine;
	// Never pass a session folder belonging to a different machine.
	const effectiveFolder =
		effectiveMachine !== undefined && effectiveMachine === sessionMachine ? sessionFolder : undefined;

	const openTargetSpot = useCallback(
		(spot: MindmapSpot) => {
			const currentActive =
				pinnedDirtyRef.current?.spot ?? activeVerifiedRef.current?.spot ?? localSpot ?? routeSpot;
			const isSameTarget = currentActive !== undefined && mindmapPaneKey(currentActive) === mindmapPaneKey(spot);

			if (!side || !tabs) {
				if (unsavedRef.current && currentActive && !isSameTarget) {
					setPathInput(currentActive.path);
					setLoadErr(routeNavRef.current.t("unsavedSwitchBlocked"));
					return;
				}
				setLoadErr(undefined);
				setPathInput(spot.path);
				setLocalSpot(spot);
				setCheckedRoute({
					requestKey: `${spot.machine}:${spot.path}`,
					kind: "mindmap",
					spot,
				});
				return;
			}
			const existing = mindmapTabs(tabs, spot)[0];
			const currentKey = mindmapPaneKey(routeSpot);
			const nextKey = mindmapPaneKey(spot);
			if (currentKey === nextKey && !unsavedRef.current) {
				setLoadErr(undefined);
				setPathInput(spot.path);
				setCheckedRoute({
					requestKey: `${spot.machine}:${spot.path}`,
					kind: "mindmap",
					spot,
				});
				return;
			}
			// Never discard or close a tab that has unsaved edits; open the new file beside it.
			if (unsavedRef.current) {
				if (currentActive) setPathInput(currentActive.path);
				setLoadErr(undefined);
				if (!isSameTarget) {
					side.open(MindmapPane, spot);
				}
				return;
			}
			setLoadErr(undefined);
			setPathInput(spot.path);
			const sources = mindmapTabs(tabs, routeSpot);
			const from = sources.length === 1 ? sources[0] : undefined;
			if (!from) {
				side.open(MindmapPane, spot);
				return;
			}
			replacing.current = { from, to: spot };
			if (existing) {
				tabs.show(existing);
			} else {
				route.replace(spot);
			}
		},
		[localSpot, routeSpot, route, side, tabs],
	);

	// Finder resolution never unmounts an already-open mind map on missing or non-mindmap inputs,
	// and caches the verified target so `onOpenFile` never starts an uncancelled duplicate resolve.
	const resolveFinderPath = useCallback(
		async (typedPath: string, context: Context) => {
			if (!client || !effectiveMachine) return undefined;
			cancelPendingFinderOpen();
			const seq = finderActionRef.current.seq;
			setLoadErr(undefined);
			try {
				const target = await client.resolveTarget(
					{
						workspace: session,
						machine: effectiveMachine,
						...(effectiveFolder !== undefined ? { folder: effectiveFolder } : {}),
						path: typedPath,
					},
					context,
				);
				if (context.abortSignal?.aborted || finderActionRef.current.seq !== seq) return undefined;
				if (target.kind === "missing") {
					setLoadErr(routeNavRef.current.t("missingFile"));
					return undefined;
				}
				if (target.kind === "directory") {
					return { kind: "directory" as const, machine: target.machine, path: target.resolvedPath };
				}
				if (target.kind === "other-file") {
					if (side) {
						side.open(FilePane, { machine: target.machine, path: target.resolvedPath });
					} else {
						setLoadErr(routeNavRef.current.t("notMindmapFile"));
					}
					return undefined;
				}
				verifiedFinderTargetRef.current = { machine: target.machine, path: target.resolvedPath };
				return { kind: "file" as const, machine: target.machine, path: target.resolvedPath };
			} catch (err) {
				if (!context.abortSignal?.aborted && finderActionRef.current.seq === seq) {
					setLoadErr(err instanceof Error ? err.message : String(err));
				}
				return undefined;
			}
		},
		[cancelPendingFinderOpen, client, effectiveFolder, effectiveMachine, session, side],
	);

	const handleFinderOpen = useCallback(
		(path: string, machine = effectiveMachine) => {
			if (!client || !machine) return;
			const preverified = verifiedFinderTargetRef.current;
			verifiedFinderTargetRef.current = null;
			if (preverified && preverified.machine === machine && preverified.path === path) {
				cancelPendingFinderOpen();
				openTargetSpot(preverified);
				return;
			}
			cancelPendingFinderOpen();
			const seq = finderActionRef.current.seq;
			const controller = new AbortController();
			finderActionRef.current.controller = controller;
			void client
				.resolveTarget(
					{
						workspace: session,
						machine,
						...(machine === sessionMachine && sessionFolder ? { folder: sessionFolder } : {}),
						path,
					},
					withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
				)
				.then(
					(resolved) => {
						if (controller.signal.aborted || finderActionRef.current.seq !== seq) return;
						finderActionRef.current.controller = null;
						if (resolved.kind === "missing") {
							setLoadErr(routeNavRef.current.t("missingFile"));
							return;
						}
						if (resolved.kind === "directory") {
							const dir = resolved.resolvedPath.endsWith("/")
								? resolved.resolvedPath
								: `${resolved.resolvedPath}/`;
							setPathInput(dir);
							return;
						}
						if (resolved.kind === "other-file") {
							if (side) {
								side.open(FilePane, { machine: resolved.machine, path: resolved.resolvedPath });
							} else {
								setLoadErr(routeNavRef.current.t("notMindmapFile"));
							}
							return;
						}
						openTargetSpot({ machine: resolved.machine, path: resolved.resolvedPath });
					},
					(err) => {
						if (!controller.signal.aborted && finderActionRef.current.seq === seq) {
							finderActionRef.current.controller = null;
							setLoadErr(err instanceof Error ? err.message : String(err));
						}
					},
				);
		},
		[cancelPendingFinderOpen, client, effectiveMachine, openTargetSpot, session, sessionFolder, sessionMachine, side],
	);

	const handleFinderInputChange = useCallback(
		(next: string) => {
			cancelPendingFinderOpen();
			setPathInput(next);
		},
		[cancelPendingFinderOpen],
	);

	const routeNavRef = useRef({ route, side, tabs, t });
	routeNavRef.current = { route, side, tabs, t };
	const clientRef = useRef(client);
	clientRef.current = client;
	const checkedRouteRef = useRef(checkedRoute);
	checkedRouteRef.current = checkedRoute;

	// Canonicalize restored or agent-opened route targets before mounting the document editor.
	// Keyed strictly by exact `(session, routeMachine, routePath)` request identity so:
	// 1. Live conversation machine/folder changes never reload an open draft.
	// 2. Navigating the route to a new/missing path never leaves the previous file's board editable.
	const hasClient = client !== undefined;
	useEffect(() => {
		const activeClient = clientRef.current;
		if (!hasClient || !activeClient || !routeMachine || !routePath || localSpot || isPinnedDirty) return;
		const reqKey = `${routeMachine}:${routePath}`;
		// Freeze verified route target for the lifetime of `(session, routeMachine, routePath)` so
		// language/theme/client re-renders never re-resolve and unmount an open draft after external disk deletion.
		if (checkedRouteRef.current?.requestKey === reqKey) return;
		const controller = new AbortController();
		setResolvingRoute(true);
		setLoadErr(undefined);
		void activeClient
			.resolveTarget(
				{
					workspace: session,
					machine: routeMachine,
					path: routePath,
					expectedCanonicalPath: routePath,
				},
				withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
			)
			.then(
				(resolved) => {
					if (controller.signal.aborted) return;
					setResolvingRoute(false);
					const nav = routeNavRef.current;
					if (resolved.kind === "missing") {
						setCheckedRoute(undefined);
						setLoadErr(nav.t("missingFile"));
						return;
					}
					if (resolved.kind === "directory") {
						setCheckedRoute(undefined);
						const dir = resolved.resolvedPath.endsWith("/") ? resolved.resolvedPath : `${resolved.resolvedPath}/`;
						setPathInput(dir);
						return;
					}
					const canonicalSpot: MindmapSpot = {
						machine: resolved.machine,
						path: resolved.resolvedPath,
					};
					if (resolved.kind === "other-file") {
						setCheckedRoute({ requestKey: reqKey, kind: "other-file", spot: canonicalSpot });
						return;
					}
					if (resolved.machine !== routeMachine || resolved.resolvedPath !== routePath) {
						setCheckedRoute(undefined);
						setLoadErr(
							"Mind map target changed on disk (symbolic link or path replacement); open the target file explicitly.",
						);
						return;
					}
					setCheckedRoute({ requestKey: reqKey, kind: "mindmap", spot: canonicalSpot });
				},
				(err) => {
					if (!controller.signal.aborted) {
						setResolvingRoute(false);
						setCheckedRoute(undefined);
						setLoadErr(err instanceof Error ? err.message : String(err));
					}
				},
			);
		return () => controller.abort();
	}, [hasClient, isPinnedDirty, localSpot, routeMachine, routePath, session]);

	if (hold.kind === "loading") {
		return (
			<div className={styles.pane} data-mindmap-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.pane} data-mindmap-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.pane} data-mindmap-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	const readyClient = hold.held.plain;
	const exactChecked =
		currentRequestKey !== undefined && checkedRoute?.requestKey === currentRequestKey ? checkedRoute : undefined;
	const candidateSpot = localSpot ?? (exactChecked?.kind === "mindmap" ? exactChecked.spot : undefined);
	const candidateCloseKey = candidateSpot
		? mindmapPaneKey(localSpot ? candidateSpot : (routeSpot ?? candidateSpot))
		: "";
	const verifiedSpot = pinnedDirty ? pinnedDirty.spot : candidateSpot;
	const verifiedCloseKey = pinnedDirty ? pinnedDirty.closeKey : candidateCloseKey;
	activeVerifiedRef.current = verifiedSpot ? { spot: verifiedSpot, closeKey: verifiedCloseKey } : null;
	const rejectedOtherSpot =
		!pinnedDirty && !localSpot && exactChecked?.kind === "other-file" ? exactChecked.spot : undefined;

	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.pane}
			data-coding-session={session}
			data-mindmap-pane="ready"
			ref={paneRef}
		>
			<div className={styles.finderBar}>
				<ThingEditorPicker
					kind={MindmapKind}
					workspace={session}
					input={{}}
					labels={{ pick: t("pickThing"), empty: t("noThings"), make: t("makeThing"), name: t("kindTitle") }}
					canSwitch={() => Boolean(side) || !unsavedRef.current}
					onPick={(next) => (side ? side.open(MindmapPane, next) : route.go(next))}
				/>
				<WorkspaceMachinePicker
					picker={picker}
					sessionMachine={sessionMachine}
					label={t("pickMachine")}
					onChange={cancelPendingFinderOpen}
				/>
				<WorkspacePathFinder
					findFiles={effectiveMachine ? readyClient.findFiles : undefined}
					folder={effectiveFolder}
					folderLabel={t("typeaheadFolder")}
					machine={effectiveMachine}
					noMatchesLabel={t("typeaheadNoMatches")}
					onChange={handleFinderInputChange}
					onOpenFile={handleFinderOpen}
					openLabel={t("openFileButton")}
					placeholder={t("pathPlaceholder")}
					resolvePath={effectiveMachine ? resolveFinderPath : undefined}
					value={pathInput}
					workspace={session}
				/>
			</div>

			<ErrorLine text={loadErr} />
			<LoadingStatus label={resolvingRoute ? t("loading") : undefined} />

			{rejectedOtherSpot ? (
				<section
					aria-label={t("notMindmapFile")}
					className={styles.diagnosticsPanel}
					data-mindmap-fallback="other-file"
				>
					<div className={styles.diagnosticsHeader}>
						<h3 className={styles.diagnosticsTitle}>{t("notMindmapFile")}</h3>
						{side ? (
							<Button
								density="compact"
								onClick={() =>
									side.open(FilePane, {
										machine: rejectedOtherSpot.machine,
										path: rejectedOtherSpot.path,
									})
								}
							>
								<OpenInNewIcon />
								{t("openInFiles")}
							</Button>
						) : null}
					</div>
				</section>
			) : verifiedSpot ? (
				<MindmapDocumentHost
					paneRef={paneRef}
					client={readyClient}
					closeKey={verifiedCloseKey}
					key={`${session}\0${verifiedSpot.machine}\0${verifiedSpot.path}`}
					onUnsavedChange={onUnsavedChange}
					sendTarget={{ session, conversation }}
					target={{
						workspace: session,
						machine: verifiedSpot.machine,
						path: verifiedSpot.path,
					}}
				/>
			) : !resolvingRoute ? (
				<EmptyState.Root data-mindmap-empty="">
					<EmptyState.Body>
						<EmptyState.Copy>
							<EmptyState.Description>
								{effectiveMachine ? t("emptyPane") : t("noMachine")}
							</EmptyState.Description>
						</EmptyState.Copy>
					</EmptyState.Body>
				</EmptyState.Root>
			) : null}
		</section>
	);
}

type MapSnapshot = Omit<MindmapFileSnapshot, "machine" | "path">;
type MapSaved = ConflictRecord | Omit<Extract<MindmapSaveResult, { ok: true }>, "path">;
export type MindmapEditorIO = {
	readonly key: string;
	readonly label: string;
	readonly workspace: WorkspaceId;
	readonly file?: FrozenTarget | undefined;
	readonly thing?: MindmapId | undefined;
	readonly read: (ctx: Context) => Promise<MapSnapshot>;
	readonly save: (content: string, revision: string, ctx: Context) => Promise<MapSaved>;
};
type EditorHostProps = {
	readonly access?: { readonly readable: boolean; readonly writable: boolean };
	readonly paneRef: RefObject<HTMLElement | null>;
	readonly closeKey?: string | undefined;
	readonly sendTarget?: SendTarget | undefined;
	readonly session?: SessionId | undefined;
	readonly onPreviewChange?: ((open: boolean) => void) | undefined;
	readonly onUnsavedChange: (unsaved: boolean) => void;
	readonly onCloseGuard?: ((guard: () => boolean) => void) | undefined;
};
class MindmapTargetChanged extends Error {}

function MindmapDocumentHost({
	target,
	client,
	...props
}: EditorHostProps & { target: FrozenTarget; client: MindmapClient }) {
	const { workspace, machine, path } = target;
	const io = useMemo<MindmapEditorIO>(
		() => ({
			key: JSON.stringify([workspace, machine, path]),
			label: path,
			workspace,
			file: { workspace, machine, path },
			read: async (ctx) => {
				const snap = await client.readFile({ workspace, machine, path, expectedCanonicalPath: path }, ctx);
				if (snap.machine !== machine || snap.path !== path)
					throw new MindmapTargetChanged("Mind map target changed on disk; refusing to retarget open tab.");
				return snap;
			},
			save: async (content, expectedRevision, ctx) => {
				const res = await client.saveFile(
					{ workspace, machine, path, expectedCanonicalPath: path, content, expectedRevision },
					ctx,
				);
				if (res.ok && res.path !== path)
					throw new MindmapTargetChanged("Mind map target changed on disk; refusing to retarget open tab.");
				return res;
			},
		}),
		[client, workspace, machine, path],
	);
	return <MindmapEditorHost {...props} io={io} />;
}
export function MindmapEditorHost({ io, ...props }: EditorHostProps & { readonly io: MindmapEditorIO }) {
	const { t } = useMessages(messages);
	const [loaded, setLoaded] = useState<{
		readonly snapshot: MapSnapshot;
		readonly epoch: number;
	}>();
	const [initialError, setInitialError] = useState<string>();
	const [reloading, setReloading] = useState(false);
	const [reloadError, setReloadError] = useState<string>();
	const mountedRef = useRef(true);
	const hostIO = useRef(io);
	hostIO.current = io;
	const targetKey = io.key;
	const readable = props.access?.readable ?? true;
	const loadedTarget = useRef<string>(undefined);

	useEffect(() => {
		mountedRef.current = true;
		let active = true;
		if (!readable || loadedTarget.current === targetKey) return;
		setLoaded(undefined);
		setInitialError(undefined);
		setReloadError(undefined);
		void hostIO.current.read(BACKGROUND_CONTEXT).then(
			(snapshot) => {
				if (!active || hostIO.current.key !== targetKey) return;
				loadedTarget.current = targetKey;
				setLoaded({ snapshot, epoch: 0 });
			},
			(err) => {
				if (active) {
					setInitialError(err instanceof Error ? err.message : String(err));
				}
			},
		);
		return () => {
			active = false;
			mountedRef.current = false;
		};
	}, [targetKey, readable]);

	// Non-destructive reload: keeps the current editor and local draft mounted until `readFile` succeeds
	// AND matches the frozen canonical `(machine, path)` target.
	const triggerReload = useCallback(async () => {
		if (reloading) return;
		setReloading(true);
		setReloadError(undefined);
		try {
			const snapshot = await io.read(BACKGROUND_CONTEXT);
			if (!mountedRef.current) return;
			props.onUnsavedChange(false);
			setLoaded((prev) => ({ snapshot, epoch: (prev?.epoch ?? 0) + 1 }));
		} catch (err) {
			if (mountedRef.current) {
				setReloadError(
					err instanceof MindmapTargetChanged
						? "Mind map target changed on disk; keeping your draft in this tab."
						: err instanceof Error
							? err.message
							: String(err),
				);
			}
		} finally {
			if (mountedRef.current) {
				setReloading(false);
			}
		}
	}, [io, props.onUnsavedChange, reloading]);

	if (!loaded) {
		if (!readable) return <NotAvailable />;
		if (initialError !== undefined) {
			return <ErrorLine text={initialError} />;
		}
		return <LoadingStatus label={t("loading")} />;
	}

	return (
		<>
			{readable && <ErrorLine text={reloadError} />}
			<MindmapEditorSurface
				{...props}
				io={io}
				key={`${loaded.snapshot.revision}\0${loaded.epoch}`}
				onReloadDisk={triggerReload}
				reloading={reloading}
				snapshot={loaded.snapshot}
			/>
		</>
	);
}

function MindmapEditorSurface({
	io,
	snapshot,
	reloading,
	onReloadDisk,
	...props
}: EditorHostProps & {
	readonly io: MindmapEditorIO;
	readonly snapshot: MapSnapshot;
	readonly reloading: boolean;
	readonly onReloadDisk: () => Promise<void>;
}) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const scheme = useActiveColorScheme();
	const svgMarkerId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

	const initialParsed = useMemo(() => parseMindmapYaml(snapshot.content), [snapshot.content]);
	const initialSerialized = useMemo(
		() => (initialParsed.ok ? trySerializeValidDocument(initialParsed.document) : undefined),
		[initialParsed],
	);

	const openInFiles = useCallback(() => {
		if (io.file) side?.open(FilePane, { machine: io.file.machine, path: io.file.path });
	}, [side, io.file]);

	if (!snapshot.valid || !initialParsed.ok || !initialSerialized?.ok) {
		if (props.access?.readable === false) return <NotAvailable />;
		const diagnostics = !initialParsed.ok
			? initialParsed.diagnostics
			: snapshot.diagnostics.length > 0
				? snapshot.diagnostics
				: [
						{
							severity: "error" as const,
							message: initialSerialized?.ok === false ? initialSerialized.message : t("diagnosticsLead"),
						},
					];
		return (
			<section
				aria-label={t("diagnosticsHeading")}
				className={styles.diagnosticsPanel}
				data-mindmap-diagnostics=""
				data-mindmap-scheme={scheme}
			>
				<div className={styles.diagnosticsHeader}>
					<h3 className={styles.diagnosticsTitle}>{t("diagnosticsHeading")}</h3>
					<div className={styles.bannerActions}>
						<Button density="compact" onClick={() => void onReloadDisk()} pending={reloading}>
							<RefreshIcon />
							{t(io.thing ? "reloadThing" : "reloadDisk")}
						</Button>
						{side && io.file ? (
							<Button density="compact" onClick={openInFiles}>
								<OpenInNewIcon />
								{t("openInFiles")}
							</Button>
						) : null}
					</div>
				</div>
				<RowNote>{t("diagnosticsLead")}</RowNote>
				<ul className={styles.diagnosticsList}>
					{diagnostics.map((diag, idx) => (
						<li key={`${idx}-${diag.line ?? 0}-${diag.column ?? 0}`}>
							{diag.line !== undefined ? (
								<span className={styles.diagnosticsLocation}>
									{diag.column !== undefined
										? t("diagnosticLineCol", diag.line, diag.column)
										: t("diagnosticLine", diag.line)}
									:
								</span>
							) : null}
							<span>{diag.message}</span>
						</li>
					))}
				</ul>
				<pre className={styles.sourceDrawer} data-mindmap-raw-source="" data-selectable="">
					{snapshot.content}
				</pre>
			</section>
		);
	}

	return (
		<CommandScope>
			<MindmapValidCanvas
				{...props}
				io={io}
				initialDoc={initialParsed.document}
				initialSerializedYaml={initialSerialized.yaml}
				onOpenInFiles={side && io.file ? openInFiles : undefined}
				onReloadDisk={onReloadDisk}
				reloading={reloading}
				scheme={scheme}
				snapshot={snapshot}
				svgMarkerId={svgMarkerId}
			/>
		</CommandScope>
	);
}

interface GroupDrag {
	readonly ids: ReadonlySet<string>;
	readonly layout: MindmapLayoutResult;
	readonly revision: string;
}
interface ActiveDragState {
	readonly group?: GroupDrag | undefined;
	readonly kind: "node" | "select" | "crosslink";
	readonly extend?: boolean;
	readonly pointerId: number;
	readonly startClientX: number;
	readonly startClientY: number;
	readonly nodeId?: string | undefined;
	readonly startNodeX?: number | undefined;
	readonly startNodeY?: number | undefined;
	currentWorldX: number;
	currentWorldY: number;
	rawHitId?: string | undefined;
	moved: boolean;
	hoverTargetId: string | null;
}

// Shared by immediate mouse gestures and a touch the adapter has classified as a hold.
function startDrag(
	event: Pick<PointerEvent, "pointerId" | "clientX" | "clientY" | "shiftKey">,
	item?: PositionedMindmapNode,
	group?: GroupDrag,
): ActiveDragState {
	return {
		kind: item ? "node" : "select",
		group,
		extend: event.shiftKey,
		pointerId: event.pointerId,
		startClientX: event.clientX,
		startClientY: event.clientY,
		nodeId: item?.id,
		startNodeX: item?.x,
		startNodeY: item?.y,
		currentWorldX: item?.x ?? 0,
		currentWorldY: item?.y ?? 0,
		moved: false,
		hoverTargetId: null,
	};
}

function ReloadDiskControl({
	unsaved,
	reloading,
	label,
	title,
	warning,
	confirmLabel,
	onConfirm,
	dataAttr,
}: {
	readonly unsaved: boolean;
	readonly reloading: boolean;
	readonly label: string;
	readonly title: string;
	readonly warning: string;
	readonly confirmLabel: string;
	readonly onConfirm: () => Promise<void>;
	readonly dataAttr?: boolean;
}) {
	if (!unsaved) {
		return (
			<Button
				density="compact"
				{...(dataAttr ? { "data-mindmap-reload-disk": "" } : {})}
				hierarchy="secondary"
				onClick={() => void onConfirm()}
				pending={reloading}
			>
				<RefreshIcon />
				{label}
			</Button>
		);
	}
	return (
		<ConfirmPopover
			act={confirmLabel}
			onConfirm={onConfirm}
			text={warning}
			title={title}
			trigger={
				<Button
					density="compact"
					{...(dataAttr ? { "data-mindmap-reload-disk": "" } : {})}
					hierarchy="secondary"
					pending={reloading}
				>
					<RefreshIcon />
					{label}
				</Button>
			}
		/>
	);
}

function wireIdentity(local: MindmapDocument, persisted: MindmapDocument) {
	const toWire = persistedNodeIds(local, persisted);
	const toLocal = new Map([...toWire].map(([a, b]) => [b, a]));
	return { toWire, toLocal };
}

interface ContextLinkDraft {
	readonly source: string;
	readonly sourceTitle: string;
	readonly document: MindmapDocument;
	readonly revision: string;
	readonly map: string;
}

function crossLinkTargets(
	entries: ReturnType<typeof flattenAllNodes>,
	links: MindmapDocument["links"],
	source: string,
) {
	const excluded = new Set([source, ...links.filter((link) => link.from === source).map((link) => link.to)]);
	return entries.filter((entry) => !excluded.has(entry.node.id));
}

function MindmapValidCanvas({
	access,
	paneRef,
	io,
	snapshot,
	initialDoc,
	initialSerializedYaml,
	sendTarget,
	session,
	scheme,
	svgMarkerId,
	closeKey,
	reloading,
	onOpenInFiles,
	onReloadDisk,
	onUnsavedChange,
	onCloseGuard,
	onPreviewChange,
}: EditorHostProps & {
	readonly io: MindmapEditorIO;
	readonly snapshot: MapSnapshot;
	readonly initialDoc: MindmapDocument;
	readonly initialSerializedYaml: string;
	readonly scheme: MindmapColorScheme;
	readonly svgMarkerId: string;
	readonly reloading: boolean;
	readonly onOpenInFiles: (() => void) | undefined;
	readonly onReloadDisk: () => Promise<void>;
}) {
	const { t } = useMessages(messages);
	const tRef = useRef(t);
	tRef.current = t;
	const readable = access?.readable ?? true;
	const currentRead = useRef(readable);
	currentRead.current = readable;
	const shown = usePaneShown() && readable;
	const connection = useRegistry(PageConnection);

	const baseRevisionRef = useRef(snapshot.revision);
	const [tabId] = useState(() => uuidv7());
	const room = useMindmapRoom(
		shown ? io.file : undefined,
		tabId,
		shown && io.thing ? { workspace: io.workspace, thing: io.thing } : undefined,
	);
	const [sendPreview, setSendPreview] = useState(false);
	const previewChanged = useCallback(
		(open: boolean) => {
			setSendPreview(open);
			onPreviewChange?.(open);
		},
		[onPreviewChange],
	);
	const [following, setFollowing] = useState<string | null>(null);
	const [dismissedGuide, setDismissedGuide] = useState<string | null>(null);
	const [activeChange, setActiveChange] = useState<MindmapChangeRecord | null>(null);
	const [liveReadError, setLiveReadError] = useState(false);
	const [remoteAnnouncement, setRemoteAnnouncement] = useState<{ revision: string; text: string }>();
	const hasSeenRoomFile = useRef(false);
	const savedYamlRef = useRef(initialSerializedYaml);
	const savedDocument = useRef(initialDoc);
	const rawSavedYaml = useRef(snapshot.content);
	const committedIds = useRef(new WeakSet<symbol>());
	const latestDocument = useRef(initialDoc);
	const [ids, setIds] = useState(() => wireIdentity(initialDoc, initialDoc));
	const latestYamlRef = useRef(initialSerializedYaml);
	const conflictRef = useRef<ConflictRecord | null>(null);
	const saveErrorRef = useRef<string | undefined>(undefined);
	const unmountedRef = useRef(false);
	const saveInFlightRef = useRef(false);
	const autosaveTimerRef = useRef<number | null>(null);

	const [doc, setDoc] = useState<MindmapDocument>(initialDoc);
	const [previewLayout, setPreviewLayout] = useState<MindmapLayout>();
	const [previewBranches, setPreviewBranches] = useState<ReadonlyMap<string, boolean>>(() => new Map());
	const [history, setHistory] = useState<MindmapHistory>(EMPTY_MINDMAP_HISTORY);
	const [keyboardHighlightDismissed, setKeyboardHighlightDismissed] = useState(false);
	const [requestedSelection, setSelectedNodeIdState] = useState<string | null>(initialDoc.root.id);
	// Only the primary node is published. Retain the private selection across our own translation only.
	const [group, setGroup] = useState<{ document: MindmapDocument; ids: ReadonlySet<string> }>();
	const selectedNodeIdRef = useRef<string | null>(initialDoc.root.id);
	const setSelectedNodeId = useCallback((next: string | null) => {
		setGroup(undefined);
		selectedNodeIdRef.current = next;
		setSelectedNodeIdState(next);
	}, []);
	const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
	const [editingDraft, setEditingDraft] = useState("");
	const [clipboardSubtree, setClipboardSubtree] = useState<MindmapClipboardPayload | null>(null);

	const [saveStatus, setSaveStatus] = useState<SaveStatus>("clean");
	const [isSaving, setIsSaving] = useState(false);
	const [conflict, setConflict] = useState<ConflictRecord | null>(null);
	const [saveError, setSaveError] = useState<string | undefined>();
	const [mutationError, setMutationError] = useState<string | undefined>();
	const [exportError, setExportError] = useState<string | undefined>();
	const [showSource, setShowSource] = useState(false);

	// Popover & per-directed-pair cross-link form draft states
	const movePopup = usePopup();
	const linksPopup = usePopup();
	const contextLinkPopup = usePopup();
	const [contextLink, setContextLink] = useState<ContextLinkDraft>();
	const [contextTarget, setContextTarget] = useState("");
	const [contextLabel, setContextLabel] = useState("");
	const [contextLinkError, setContextLinkError] = useState<string>();
	const [checkingContextLink, setCheckingContextLink] = useState(false);
	const contextLinkCheck = useRef<AbortController>(null);
	const restoreContextLinkFocus = useRef(false);
	const discardContextLinkOnClose = useRef(false);
	const hasContextLinkInput = Boolean(contextLink && (contextTarget || contextLabel));
	const exportPopup = usePopup();
	const shortcutPopup = usePopup();
	// Use the registered native preference section; hosted previews may not have it.
	const keySettings = useRegistry(PreferenceSections)?.find((section) => section.name === "keys");
	const modalHref = useModalRouteHref();
	const shortcutTrigger = useRef<HTMLButtonElement>(null);
	const shortcutInvoker = useRef<HTMLElement | null>(null);
	const restoreShortcutFocus = useRef(false);
	const restoringShortcutFocus = useRef(false);
	const [linkTargetChoice, setLinkTargetChoice] = useState("");
	const [pendingNewLinkDrafts, setPendingNewLinkDrafts] = useState<
		Readonly<Record<string, { readonly from: string; readonly to: string; readonly label: string }>>
	>({});
	const [editingLinkLabels, setEditingLinkLabels] = useState<
		Readonly<Record<string, { readonly from: string; readonly to: string; readonly value: string }>>
	>({});

	const viewportRef = useRef<HTMLDivElement>(null);
	const editorRootRef = useRef<HTMLDivElement>(null);
	const overviewRef = useRef<HTMLDivElement>(null);
	const toolsRef = useRef<HTMLDivElement>(null);
	const nodeElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
	const focusedTreeCard = useRef<HTMLElement | null>(null);
	const inlineTextareaRef = useRef<HTMLTextAreaElement>(null);
	const isComposingRef = useRef(false);
	const undoBtnRef = useRef<HTMLButtonElement>(null);
	const redoBtnRef = useRef<HTMLButtonElement>(null);
	const pendingNodeFocusRef = useRef<string | null>(null);
	const pendingToolbarFocusRef = useRef<"undo" | "redo" | null>(null);

	// Drag preview state (does not mutate `doc` until `pointerup`; `pointercancel` aborts cleanly)
	const dragRef = useRef<ActiveDragState | null>(null);
	const ignoreDragClick = useRef(false);
	const [dragOverlay, setDragOverlay] = useState<{
		readonly kind: "node" | "crosslink";
		readonly translation?: Translation;
		readonly nodeId: string;
		readonly x: number;
		readonly y: number;
		readonly hoverTargetId: string | null;
	} | null>(null);

	const [snapshotWritable, setSnapshotWritable] = useState(snapshot.writable);
	const previouslyAdmitted = useRef(false);
	if (room.canEdit !== undefined) previouslyAdmitted.current = true;
	const fileUnavailable =
		hasSeenRoomFile.current && (room.roomSnapshot === null || room.roomSnapshot?.valid === false);
	const writable =
		readable &&
		!liveReadError &&
		!fileUnavailable &&
		(access?.writable ?? room.canEdit ?? (!previouslyAdmitted.current && snapshotWritable));
	const writableRef = useRef(writable);
	writableRef.current = writable;
	const displayDoc = useMemo(
		() => (writable ? doc : previewMindmap(doc, previewLayout, previewBranches)),
		[doc, writable, previewLayout, previewBranches],
	);
	const layoutResult = useMemo(() => computeMindmapLayout(displayDoc), [displayDoc]);
	const painted = useMemo(
		() => previewDrag(layoutResult, dragOverlay?.translation),
		[layoutResult, dragOverlay?.translation],
	);
	// Derive the selection from the rendered tree before restoring write controls. A read-only
	// projection can make a collapsed descendant visible, but it is not editable on the saved tree.
	let visibleSelection = requestedSelection;
	while (visibleSelection && !layoutResult.nodeById.has(visibleSelection))
		visibleSelection = findParent(doc.root, visibleSelection)?.parent.id ?? null;
	const selectedNodeId = visibleSelection ?? doc.root.id;
	const selection = group?.document === displayDoc ? group.ids : undefined;
	const selectGroup = useCallback(
		(ids: Set<string>, primary: string) => {
			setSelectedNodeId(primary);
			if (ids.size > 1) setGroup({ ids, document: displayDoc });
		},
		[setSelectedNodeId, displayDoc],
	);
	useEffect(() => {
		function trackCard(event: Event) {
			const el =
				event.target instanceof HTMLElement
					? event.target.closest<HTMLElement>('[role="treeitem"][data-node-id]')
					: null;
			focusedTreeCard.current = el && viewportRef.current?.contains(el) ? el : null;
		}
		document.addEventListener("focusin", trackCard);
		document.addEventListener("pointerdown", trackCard);
		return () => {
			document.removeEventListener("focusin", trackCard);
			document.removeEventListener("pointerdown", trackCard);
		};
	}, []);

	useEffect(() => {
		if (writable) {
			setPreviewLayout(undefined);
			setPreviewBranches((old) => (old.size ? new Map() : old));
		}
	}, [writable]);

	// A null camera tracks the whole map, including the first non-zero measurement
	// after mounting in a hidden or still-resizing session pane. Local navigation detaches it.
	const [manualView, updateCamera] = useState<MindmapViewportTransform | null>(null);
	const motion = useRef<(() => void) | null>(null);
	const stopMotion = useCallback(() => {
		motion.current?.();
		motion.current = null;
	}, []);
	const setTransform = useCallback(
		(value: Parameters<typeof updateCamera>[0]) => {
			stopMotion();
			updateCamera(value);
		},
		[stopMotion],
	);
	const [hand, setHand] = useState(false);
	const [space, setSpace] = useState(false);
	const tapSpace = useRef<HTMLElement | null>(null);
	const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number }>();
	const moving = (hand || space) && !editingNodeId;
	const touchNavigation = useRef(false);
	const touchContacts = useRef(new Set<number>());
	const [showOverview, setShowOverview] = useState<boolean>();
	const [viewportSize, setViewportSize] = useState(EMPTY_STAGE);
	const overviewOpen = showOverview ?? (layoutResult.nodes.length > 1 && viewportSize.width >= 780);
	const overviewVisible = overviewOpen && viewportSize.width > 0 && viewportSize.height > 0 && !editingNodeId;
	const fittedView = useMemo(() => fitCanvas(layoutResult, viewportSize), [layoutResult, viewportSize]);
	const transform = manualView ?? fittedView;
	// Continue Kurowire’s 20-unit dot lattice below 10% without turning it into a solid fill.
	let gridSpacing = GRID_UNIT * transform.zoom * (transform.zoom < 0.35 ? 4 : transform.zoom < 0.7 ? 2 : 1);
	while (gridSpacing > 0 && gridSpacing < 8) gridSpacing *= 2;
	// Do not cancel a glide when the changing percentage reflows the tray. A completed whole-map fit
	// returns to the live measured camera. A stage resize stops motion via setTransform below.
	// biome-ignore lint/correctness/useExhaustiveDependencies: changing the map, editor or overview invalidates the gesture.
	useLayoutEffect(() => stopMotion, [stopMotion, layoutResult, editingNodeId, overviewVisible]);
	const glide = (to: MindmapViewportTransform | null) => {
		stopMotion();
		const camera = new CameraStore(
			cameraOf(transform),
			{ min: MIN_ZOOM, max: MAX_ZOOM },
			{
				now: () => performance.now(),
				request: requestAnimationFrame.bind(window),
				cancel: cancelAnimationFrame.bind(window),
				reducedMotion: () => matchMedia("(prefers-reduced-motion: reduce)").matches,
			},
		);
		camera.resize(viewportSize.width, viewportSize.height);
		const target = cameraOf(to ?? fittedView);
		const finish = () => {
			updateCamera(to);
			stopMotion();
		};
		if (transform.zoom === target.zoom && camera.value.x === target.x && camera.value.y === target.y) {
			finish();
			return;
		}
		motion.current = () => camera.dispose();
		camera.subscribe((next) => {
			if (
				Math.abs(next.zoom - target.zoom) < 1e-10 &&
				Math.abs(next.x - target.x) < 1e-6 &&
				Math.abs(next.y - target.y) < 1e-6
			)
				finish();
			else updateCamera(transformOf(next));
		});
		camera.glide(target, "auto-fit");
	};
	const measuredSize = useRef(viewportSize);
	// biome-ignore lint/correctness/useExhaustiveDependencies: measure the newly mounted tray before paint, not one ResizeObserver frame later.
	useLayoutEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const measure = () => {
			const view = el.getBoundingClientRect(),
				{ width, height } = view;
			if (width <= 0 || height <= 0) return;
			const before = measuredSize.current;
			const dock = toolsRef.current?.getBoundingClientRect(),
				tray = overviewRef.current?.getBoundingClientRect();
			const rtl = !!tray && tray.left - view.left < view.right - tray.right;
			const next = {
				width,
				height,
				tools: dock?.height ? Math.max(0, view.bottom - dock.top) : 0,
				tray: tray?.height ? Math.max(0, view.bottom - tray.top) : 0,
				side: tray?.width ? Math.max(0, rtl ? tray.right - view.left : view.right - tray.left) : 0,
				rtl,
			};
			if (
				before.width === width &&
				before.height === height &&
				before.tools === next.tools &&
				before.tray === next.tray &&
				before.side === next.side &&
				before.rtl === rtl
			)
				return;
			measuredSize.current = next;
			setViewportSize(next);
			// Retain the same world point at the centre when resizing a manually chosen view.
			if (before.width && before.height && (before.width !== width || before.height !== height))
				setTransform(
					(prev) =>
						prev && {
							...prev,
							panX: prev.panX + (width - before.width) / 2,
							panY: prev.panY + (height - before.height) / 2,
						},
				);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		if (toolsRef.current) observer.observe(toolsRef.current);
		if (overviewRef.current) observer.observe(overviewRef.current);
		return () => observer.disconnect();
	}, [setTransform, overviewVisible]);

	// Retain close protection for any unfinished new or existing link label draft even if the Popover closes.
	const hasPendingLinkDraft =
		contextLinkPopup.open ||
		hasContextLinkInput ||
		Object.values(pendingNewLinkDrafts).some((entry) => entry.label.trim().length > 0) ||
		Object.keys(editingLinkLabels).length > 0;
	// Protect the tab whenever a write is in flight, even if Undo temporarily matches prior saved text.
	const isUnsaved =
		isSaving ||
		reloading ||
		saveStatus === "unsaved" ||
		saveStatus === "saving" ||
		saveStatus === "conflict" ||
		saveStatus === "refused" ||
		editingNodeId !== null ||
		hasPendingLinkDraft;

	// Group motion is offered only for the current clean, writable projection. Never fall back to
	// moving a single member if another action invalidates the group while the pointer is down.
	const groupDrag: GroupDrag | undefined =
		selection && writable && !isUnsaved
			? { ids: selection, layout: layoutResult, revision: baseRevisionRef.current }
			: undefined;
	const blockedFromLiveUpdate = useRef(isUnsaved);
	blockedFromLiveUpdate.current = isUnsaved;
	const currentDocumentRef = useRef(doc);
	currentDocumentRef.current = doc;
	const latestIO = useRef(io);
	latestIO.current = io;
	const closeGuard = useCallback(
		() => blockedFromLiveUpdate.current || Boolean(dragRef.current) || saveInFlightRef.current,
		[],
	);
	usePaneCloseProtection(MindmapPane.part, closeKey, closeGuard);
	usePaneCloseProtection(MindmapPane.part, closeKey, sendPreview);
	useLayoutEffect(() => onCloseGuard?.(closeGuard), [onCloseGuard, closeGuard]);
	useLayoutEffect(() => {
		onUnsavedChange(isUnsaved || sendPreview);
	}, [isUnsaved, sendPreview, onUnsavedChange]);

	const clearAutosaveTimer = useCallback(() => {
		if (autosaveTimerRef.current !== null) {
			window.clearTimeout(autosaveTimerRef.current);
			autosaveTimerRef.current = null;
		}
	}, []);

	useEffect(() => {
		unmountedRef.current = false;
		return () => {
			unmountedRef.current = true;
			clearAutosaveTimer();
		};
	}, [clearAutosaveTimer]);

	useEffect(() => {
		if (contextLinkPopup.open && shown && readable && !reloading) return;
		contextLinkCheck.current?.abort();
		contextLinkCheck.current = null;
		setCheckingContextLink(false);
		if (contextLinkPopup.open) {
			contextLinkPopup.onOpenChange(false);
		} else if (!hasContextLinkInput || discardContextLinkOnClose.current) {
			setContextLink(undefined);
			setContextTarget("");
			setContextLabel("");
			setContextLinkError(undefined);
		}
	}, [contextLinkPopup, hasContextLinkInput, shown, readable, reloading]);
	useEffect(() => () => contextLinkCheck.current?.abort(), []);

	// Reconcile `editingNodeId` whenever the edited node is removed OR hidden behind a collapsed ancestor,
	// and prune orphaned link-label drafts whose endpoints no longer exist.
	useLayoutEffect(() => {
		if (editingNodeId !== null && !layoutResult.nodeById.has(editingNodeId)) {
			setEditingNodeId(null);
		}
	}, [editingNodeId, layoutResult]);

	useEffect(() => {
		setPendingNewLinkDrafts((prev) => {
			const keys = Object.keys(prev);
			if (keys.length === 0) return prev;
			let changed = false;
			const next: Record<string, { readonly from: string; readonly to: string; readonly label: string }> = {};
			for (const [k, entry] of Object.entries(prev)) {
				const validEndpoints = Boolean(findNode(doc.root, entry.from) && findNode(doc.root, entry.to));
				const alreadyLinked = doc.links.some((l) => l.from === entry.from && l.to === entry.to);
				if (validEndpoints && !alreadyLinked && entry.label.trim().length > 0) {
					next[k] = entry;
				} else {
					changed = true;
				}
			}
			return changed ? next : prev;
		});
		setEditingLinkLabels((prev) => {
			const keys = Object.keys(prev);
			if (keys.length === 0) return prev;
			let changed = false;
			const next: Record<string, { readonly from: string; readonly to: string; readonly value: string }> = {};
			for (const [k, entry] of Object.entries(prev)) {
				if (doc.links.some((l) => l.from === entry.from && l.to === entry.to)) {
					next[k] = entry;
				} else {
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, [doc.links, doc.root]);

	// Cancel active drags and close action popovers when a disk reload starts.
	useEffect(() => {
		if (!reloading) return;
		if (dragRef.current) {
			dragRef.current = null;
			setDragOverlay(null);
			setMarquee(undefined);
		}
		movePopup.onOpenChange(false);
		linksPopup.onOpenChange(false);
	}, [linksPopup, movePopup, reloading]);

	function revealFocus(card: HTMLElement, target: Element = card) {
		const stage = viewportRef.current?.getBoundingClientRect();
		const view = stage && new DOMRect(stage.x, stage.y, stage.width, Math.max(1, stage.height - viewportSize.tools));
		if (!view || view.width <= 0 || view.height <= 0) return;
		const bounds = card.getBoundingClientRect();
		const box =
			target !== card && (bounds.width > view.width || bounds.height > view.height)
				? target.getBoundingClientRect()
				: bounds;
		const { x, y } = focusPan(view, box, overviewRef.current?.getBoundingClientRect());
		if (!x && !y) return;
		// A search result may already have queued a new, centred camera before focus fires.
		setTransform((current) =>
			current === manualView ? { ...transform, panX: transform.panX + x, panY: transform.panY + y } : current,
		);
	}

	// Restore focus to a target node card (or enabled Undo/Redo toolbar button when the clicked one became disabled)
	// AND pan the viewport if the focused node is clipped.
	useLayoutEffect(() => {
		if (requestedSelection !== selectedNodeId) {
			const previousCard = focusedTreeCard.current;
			if (
				previousCard?.dataset.nodeId === requestedSelection &&
				(document.activeElement === previousCard ||
					(!previousCard.isConnected && document.activeElement === document.body))
			)
				pendingNodeFocusRef.current = selectedNodeId;
			setSelectedNodeId(selectedNodeId);
		}
		if (pendingNodeFocusRef.current && !layoutResult.nodeById.has(pendingNodeFocusRef.current))
			pendingNodeFocusRef.current = selectedNodeId;

		const toolbarTarget = pendingToolbarFocusRef.current;
		if (toolbarTarget !== null) {
			pendingToolbarFocusRef.current = null;
			const btn = toolbarTarget === "redo" ? redoBtnRef.current : undoBtnRef.current;
			if (btn && !btn.disabled) {
				btn.focus({ preventScroll: true });
			}
		}
		const focusId = pendingNodeFocusRef.current;
		if (!focusId) return;
		const el = nodeElementsRef.current.get(focusId);
		pendingNodeFocusRef.current = null;
		if (el) {
			el.focus({ preventScroll: true });
			revealFocus(el);
		}
	});

	useEffect(() => {
		isComposingRef.current = false;
		if (editingNodeId) {
			inlineTextareaRef.current?.focus({ preventScroll: true });
			inlineTextareaRef.current?.select();
		}
	}, [editingNodeId]);

	/**
	 * Single awaited save queue loop: serializes saves within this tab without recursive `finally`
	 * races, clears any armed debounce timer on entry/conflict/error, and keeps the tab protected
	 * until the latest in-memory YAML matches the last persisted YAML and no write remains in flight.
	 */
	const runSaveLoop = useCallback(
		async (overrideExpectedRevision?: string) => {
			clearAutosaveTimer();
			if (reloading || unmountedRef.current || saveInFlightRef.current) return;
			if (!writableRef.current) {
				if (!conflictRef.current && latestYamlRef.current !== savedYamlRef.current) {
					const msg = tRef.current("liveWriteAccessLost");
					saveErrorRef.current = msg;
					setSaveError(msg);
					setSaveStatus("refused");
				}
				return;
			}

			saveInFlightRef.current = true;
			setIsSaving(true);
			setSaveStatus("saving");
			saveErrorRef.current = undefined;
			setSaveError(undefined);

			let pendingOverride = overrideExpectedRevision;

			try {
				while (!unmountedRef.current && writableRef.current) {
					clearAutosaveTimer();
					const docToSave = preserveCommittedIds(latestDocument.current, committedIds.current);
					if (docToSave !== latestDocument.current) {
						const normalized = trySerializeValidDocument(docToSave);
						if (!normalized.ok) throw new Error(normalized.message);
						latestDocument.current = docToSave;
						latestYamlRef.current = normalized.yaml;
						setDoc(docToSave);
					}
					const yamlToSave = latestYamlRef.current;
					if (pendingOverride === undefined && yamlToSave === savedYamlRef.current) {
						setSaveStatus("saved");
						break;
					}

					const expectedRevision = pendingOverride ?? baseRevisionRef.current;
					pendingOverride = undefined;

					// Check semantic identity before writing: whitespace and quoting may change, node data may not.
					const persisted = parseMindmapYaml(yamlToSave);
					if (!persisted.ok)
						throw new Error(`Mind map cannot be saved: ${persisted.diagnostics[0]?.message ?? "invalid YAML"}`);
					const remaps = wireIdentity(docToSave, persisted.document);
					const result = await io.save(yamlToSave, expectedRevision, BACKGROUND_CONTEXT);
					if (unmountedRef.current) return;

					if (!result.ok) {
						clearAutosaveTimer();
						conflictRef.current = result;
						setConflict(result);
						setSaveStatus("conflict");
						return;
					}

					const wireExplicit = new Set(
						flattenAllNodes(persisted.document.root)
							.map((entry) => entry.node)
							.filter((node) => node.sourceExplicitId)
							.map((node) => node.id),
					);
					for (const { node } of flattenAllNodes(docToSave.root)) {
						if (
							node.instanceToken &&
							!node.sourceExplicitId &&
							wireExplicit.has(remaps.toWire.get(node.id) ?? "")
						)
							committedIds.current.add(node.instanceToken);
					}
					baseRevisionRef.current = result.revision;
					savedDocument.current = persisted.document;
					rawSavedYaml.current = yamlToSave;
					setIds(remaps);
					savedYamlRef.current = yamlToSave;
					conflictRef.current = null;
					setConflict(null);
					saveErrorRef.current = undefined;
					setSaveError(undefined);

					const latest = latestDocument.current;
					if (latest === docToSave) {
						const promoted = preserveCommittedIds(latest, committedIds.current);
						if (promoted !== latest) {
							latestDocument.current = promoted;
							setDoc(promoted);
						}
						setSaveStatus("saved");
						break;
					}
					// A queued edit or Undo is normalised on the next pass before comparing bytes.
				}
				if (!unmountedRef.current && latestYamlRef.current !== savedYamlRef.current && !writableRef.current) {
					const msg = tRef.current("liveWriteAccessLost");
					saveErrorRef.current = msg;
					setSaveError(msg);
					setSaveStatus("refused");
				}
			} catch (err) {
				clearAutosaveTimer();
				if (!unmountedRef.current) {
					const msg = err instanceof Error ? err.message : String(err);
					saveErrorRef.current = msg;
					setSaveError(msg);
					setSaveStatus(conflictRef.current ? "conflict" : "refused");
				}
			} finally {
				saveInFlightRef.current = false;
				if (!unmountedRef.current) {
					setIsSaving(false);
				}
			}
		},
		[clearAutosaveTimer, io, reloading],
	);

	useEffect(() => {
		if (
			!writable &&
			!saveInFlightRef.current &&
			!conflictRef.current &&
			latestYamlRef.current !== savedYamlRef.current
		)
			void runSaveLoop();
	}, [writable, runSaveLoop]);

	const enqueueSerializedSave = useCallback(
		(nextYaml: string, nextDoc: MindmapDocument) => {
			if (!writable || reloading) return;
			latestYamlRef.current = nextYaml;
			latestDocument.current = nextDoc;
			clearAutosaveTimer();

			// While a write is already in flight, `runSaveLoop` will observe `latestYamlRef.current`
			// after the current request settles; never mark `"saved"` early or arm an overlapping timer.
			if (saveInFlightRef.current) {
				setIsSaving(true);
				setSaveStatus("saving");
				return;
			}

			// Do not auto-retry over an unresolved disk conflict or write refusal.
			if (conflictRef.current !== null) {
				setSaveStatus("conflict");
				return;
			}
			if (saveErrorRef.current !== undefined) {
				setSaveStatus("refused");
				return;
			}

			if (nextYaml === savedYamlRef.current) {
				setSaveStatus("saved");
				return;
			}

			setSaveStatus("unsaved");
			autosaveTimerRef.current = window.setTimeout(() => {
				autosaveTimerRef.current = null;
				void runSaveLoop();
			}, AUTOSAVE_DEBOUNCE_MS);
		},
		[clearAutosaveTimer, reloading, runSaveLoop, writable],
	);

	const applyMutation = useCallback(
		(
			candidate: MindmapDocument,
			label: string,
			nextSelected?: string | null,
			focusNode = false,
			retain?: ReadonlySet<string>,
		): boolean => {
			if (!writableRef.current || reloading) return false;
			const nextDoc = preserveCommittedIds(candidate, committedIds.current);
			const checked = trySerializeValidDocument(nextDoc);
			if (!checked.ok) {
				setMutationError(checked.message);
				return false;
			}
			setMutationError(undefined);
			if (editingNodeId !== null && !findNode(nextDoc.root, editingNodeId)) {
				setEditingNodeId(null);
			}
			setHistory((prev) => recordHistory(prev, doc, label));
			setDoc(nextDoc);
			if (nextSelected !== undefined) {
				setSelectedNodeId(nextSelected);
				if (retain) setGroup({ ids: retain, document: nextDoc });
				if (focusNode && nextSelected) {
					pendingNodeFocusRef.current = nextSelected;
				}
			}
			enqueueSerializedSave(checked.yaml, nextDoc);
			return true;
		},
		[doc, editingNodeId, enqueueSerializedSave, reloading, setSelectedNodeId],
	);

	const resolveVisibleSelection = useCallback(
		(previousDoc: MindmapDocument, restoredDoc: MindmapDocument, preferredId: string | null): string => {
			const restoredLayout = computeMindmapLayout(restoredDoc);
			let cursor = preferredId;
			while (cursor) {
				if (restoredLayout.nodeById.has(cursor)) return cursor;
				cursor =
					findParent(restoredDoc.root, cursor)?.parent.id ??
					findParent(previousDoc.root, cursor)?.parent.id ??
					null;
			}
			return restoredDoc.root.id;
		},
		[],
	);

	// Room snapshots are invalidations, not unconditional replacements. Re-read with the
	// current caller's authority and preserve any draft started while the request was in flight.
	const roomSnapshot = room.roomSnapshot;
	const nativeThing = io.thing !== undefined;
	useEffect(() => {
		if (roomSnapshot === undefined) return;
		if (roomSnapshot) hasSeenRoomFile.current = true;
		if (roomSnapshot?.revision === baseRevisionRef.current) {
			setLiveReadError(false);
			if (!conflict || saveInFlightRef.current || reloading) return;
			const abort = new AbortController();
			// A cached heartbeat is not evidence that the disk is back at our base.
			void latestIO.current.read(withAbortSignal(abort.signal, BACKGROUND_CONTEXT)).then(
				(snap) => {
					if (
						abort.signal.aborted ||
						conflictRef.current !== conflict ||
						!snap.valid ||
						snap.revision !== baseRevisionRef.current
					)
						return;
					const message = tRef.current("baseRestored");
					setConflict(null);
					conflictRef.current = null;
					setSaveError(message);
					saveErrorRef.current = message;
					setSaveStatus("refused");
				},
				() => {},
			);
			return () => abort.abort();
		}
		if (!hasSeenRoomFile.current || isUnsaved || saveInFlightRef.current) return;
		if (!roomSnapshot?.valid) {
			setLiveReadError(true);
			return;
		}
		const controller = new AbortController();
		const stillClean = () =>
			!controller.signal.aborted &&
			!closeGuard() &&
			!saveInFlightRef.current &&
			savedYamlRef.current === latestYamlRef.current;
		void latestIO.current.read(withAbortSignal(controller.signal, BACKGROUND_CONTEXT)).then(
			(next) => {
				if (!stillClean()) return;
				if (!next.valid) {
					setLiveReadError(true);
					return;
				}
				setSnapshotWritable(next.writable);
				if (next.revision === baseRevisionRef.current) return;
				const parsed = parseMindmapYaml(next.content);
				const serialized = parsed.ok ? trySerializeValidDocument(parsed.document) : undefined;
				if (!parsed.ok || !serialized?.ok) {
					setLiveReadError(true);
					return;
				}
				const previous = currentDocumentRef.current;
				const current = parsed.document;
				// A shorthand positional ID can identify a different node after an external reorder.
				// Only use same-session agent lineage, or an explicit persisted ID otherwise.
				const selectedId = selectedNodeIdRef.current;
				const wire = selectedId ? ids.toWire.get(selectedId) : undefined;
				const activity = room.activity.findLast(
					(entry) => entry.revision === next.revision && entry.previousRevision === baseRevisionRef.current,
				);
				const remap = wire ? activity?.idRemaps?.find((row) => row.from === wire) : undefined;
				const removed = wire && activity?.deletedNodes.some((node) => node.id === wire);
				const reused =
					wire &&
					!remap &&
					(activity?.idRemaps?.some((row) => row.to === wire) || activity?.addedNodeIds.includes(wire));
				const explicit =
					wire &&
					findNode(savedDocument.current.root, wire)?.sourceExplicitId &&
					findNode(current.root, wire)?.sourceExplicitId;
				const related =
					!removed && !reused ? (remap?.to ?? (activity?.idRemaps || explicit ? wire : undefined)) : undefined;
				const selected = resolveVisibleSelection(current, current, related ?? null);
				const focused = document.activeElement?.closest("[data-node-id]");
				if (
					focused &&
					viewportRef.current?.contains(focused) &&
					focused.getAttribute("data-node-id") !== selected
				) {
					pendingNodeFocusRef.current = selected;
				}
				baseRevisionRef.current = next.revision;
				savedYamlRef.current = serialized.yaml;
				latestYamlRef.current = serialized.yaml;
				savedDocument.current = current;
				rawSavedYaml.current = next.content;
				latestDocument.current = current;
				committedIds.current = new WeakSet();
				setPreviewLayout(undefined);
				setPreviewBranches(new Map());
				setIds(wireIdentity(current, current));
				setActiveChange(null);
				setRemoteAnnouncement({
					revision: next.revision,
					text: activity
						? tRef.current(
								"liveSavedChange",
								activity.actor.kind === "external" ? tRef.current("externalUpdateActor") : activity.actor.name,
								activity.summary,
							)
						: tRef.current(nativeThing ? "thingRefreshed" : "liveRefreshed"),
				});
				setSelectedNodeId(selected);
				setHistory(EMPTY_MINDMAP_HISTORY);
				dragRef.current = null;
				setDragOverlay(null);
				setMarquee(undefined);
				setDoc({
					...current,
					reservedIds: new Set([...(previous.reservedIds ?? []), ...(current.reservedIds ?? [])]),
				});
				setLiveReadError(false);
			},
			() => {
				if (stillClean()) setLiveReadError(true);
			},
		);
		return () => controller.abort();
	}, [
		roomSnapshot,
		conflict,
		reloading,
		room.activity,
		ids,
		isUnsaved,
		resolveVisibleSelection,
		setSelectedNodeId,
		closeGuard,
		nativeThing,
	]);

	const handleUndo = useCallback(() => {
		if (!writable || reloading || editingNodeId !== null) return;
		const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
		const focusWasTreeItem = Boolean(activeEl?.closest('[role="treeitem"]'));
		const focusWasUndoBtn = activeEl !== null && activeEl === undoBtnRef.current;
		const res = undoHistory(history, doc);
		if (!res.restored) return;
		const restored = preserveCommittedIds(res.restored, committedIds.current);
		const checked = trySerializeValidDocument(restored);
		if (!checked.ok) {
			setMutationError(checked.message);
			return;
		}
		setMutationError(undefined);
		setHistory(res.history);
		setDoc(restored);
		const keepSel = resolveVisibleSelection(doc, restored, selectedNodeId);
		setSelectedNodeId(keepSel);
		if (focusWasTreeItem) {
			pendingNodeFocusRef.current = keepSel;
		} else if (focusWasUndoBtn && res.history.undoStack.length === 0 && res.history.redoStack.length > 0) {
			pendingToolbarFocusRef.current = "redo";
		}
		enqueueSerializedSave(checked.yaml, restored);
	}, [
		doc,
		editingNodeId,
		enqueueSerializedSave,
		history,
		reloading,
		resolveVisibleSelection,
		selectedNodeId,
		writable,
		setSelectedNodeId,
	]);

	const handleRedo = useCallback(() => {
		if (!writable || reloading || editingNodeId !== null) return;
		const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
		const focusWasTreeItem = Boolean(activeEl?.closest('[role="treeitem"]'));
		const focusWasRedoBtn = activeEl !== null && activeEl === redoBtnRef.current;
		const res = redoHistory(history, doc);
		if (!res.restored) return;
		const restored = preserveCommittedIds(res.restored, committedIds.current);
		const checked = trySerializeValidDocument(restored);
		if (!checked.ok) {
			setMutationError(checked.message);
			return;
		}
		setMutationError(undefined);
		setHistory(res.history);
		setDoc(restored);
		const keepSel = resolveVisibleSelection(doc, restored, selectedNodeId);
		setSelectedNodeId(keepSel);
		if (focusWasTreeItem) {
			pendingNodeFocusRef.current = keepSel;
		} else if (focusWasRedoBtn && res.history.redoStack.length === 0 && res.history.undoStack.length > 0) {
			pendingToolbarFocusRef.current = "undo";
		}
		enqueueSerializedSave(checked.yaml, restored);
	}, [
		doc,
		editingNodeId,
		enqueueSerializedSave,
		history,
		reloading,
		resolveVisibleSelection,
		selectedNodeId,
		writable,
		setSelectedNodeId,
	]);

	const startEditing = useCallback(
		(nodeId: string) => {
			if (!writable || reloading || editingNodeId !== null) return false;
			const targetNode = findNode(doc.root, nodeId);
			if (!targetNode) return false;
			setMutationError(undefined);
			setSelectedNodeId(nodeId);
			setEditingNodeId(nodeId);
			setEditingDraft(targetNode.text);
			return true;
		},
		[doc.root, editingNodeId, reloading, writable, setSelectedNodeId],
	);

	const commitInlineEdit = useCallback((): boolean => {
		if (!editingNodeId) return true;
		if (reloading) return false;
		const targetId = editingNodeId;
		const updated = updateNodeText(doc, targetId, editingDraft);
		if (!updated) {
			setMutationError(undefined);
			setEditingNodeId(null);
			pendingNodeFocusRef.current = targetId;
			return true;
		}
		const committed = applyMutation(updated.document, updated.label, targetId, true);
		if (!committed) {
			inlineTextareaRef.current?.focus({ preventScroll: true });
			return false;
		}
		setEditingNodeId(null);
		pendingNodeFocusRef.current = targetId;
		return true;
	}, [applyMutation, doc, editingDraft, editingNodeId, reloading]);

	const cancelInlineEdit = useCallback(() => {
		if (!editingNodeId || reloading) return;
		const targetId = editingNodeId;
		setMutationError(undefined);
		setEditingNodeId(null);
		pendingNodeFocusRef.current = targetId;
	}, [editingNodeId, reloading]);

	const commitPendingLinkLabel = useCallback(
		(fromId: string, toId: string): boolean => {
			if (reloading) return false;
			const edgeKey = makeEdgeKey(fromId, toId);
			const rawDraft = editingLinkLabels[edgeKey];
			if (rawDraft === undefined) return true;
			const updated = updateCrossLinkLabel(doc, fromId, toId, rawDraft.value);
			if (updated && !applyMutation(updated.document, updated.label)) {
				return false;
			}
			setEditingLinkLabels((prev) => {
				const { [edgeKey]: _removed, ...rest } = prev;
				return rest;
			});
			return true;
		},
		[applyMutation, doc, editingLinkLabels, reloading],
	);

	const handleZoomStep = (factor: number | null) => {
		const at = { x: viewportSize.width / 2, y: viewportSize.height / 2 };
		setTransform((current) => {
			const prev = current ?? fittedView;
			const zoom = factor === null ? 1 : Math.round(prev.zoom * factor * 1_000_000) / 1_000_000;
			return transformOf(zoomedTo(cameraOf(prev), zoom, at, MIN_ZOOM, MAX_ZOOM));
		});
	};

	const handleLayoutSwitch = useCallback(
		(nextLayout: MindmapLayout) => {
			if (reloading || editingNodeId !== null || displayDoc.layout === nextLayout) return;
			if (!writable) {
				setPreviewLayout(nextLayout);
				setTransform(null);
				return;
			}
			const switched = switchMindmapLayout(doc, nextLayout);
			if (switched && applyMutation(switched.document, switched.label)) setTransform(null);
		},
		[reloading, editingNodeId, displayDoc, writable, doc, applyMutation, setTransform],
	);

	const handleToggleCollapsed = useCallback(
		(nodeId: string, focusNode = true) => {
			if (reloading || editingNodeId !== null) return;
			if (!writable) {
				const node = findNode(displayDoc.root, nodeId);
				if (!node || node === displayDoc.root || !node.children.length) return;
				setPreviewBranches((prev) => new Map(prev).set(nodeId, !node.collapsed));
				setSelectedNodeId(nodeId);
				if (focusNode) pendingNodeFocusRef.current = nodeId;
				return;
			}
			const toggled = toggleNodeCollapsed(doc, nodeId);
			if (toggled) applyMutation(toggled.document, toggled.label, nodeId, focusNode);
		},
		[reloading, editingNodeId, writable, displayDoc, doc, applyMutation, setSelectedNodeId],
	);

	const handleAddChild = useCallback(
		(focusCreated = true) => {
			if (reloading || editingNodeId !== null) return;
			const targetId = selectedNodeIdRef.current ?? doc.root.id;
			const res = addChildNode(doc, targetId, "New node", clipboardSubtree?.allReferencedIds);
			if (!res) return;
			applyMutation(res.document, res.label, res.createdId, focusCreated);
		},
		[applyMutation, clipboardSubtree, doc, editingNodeId, reloading],
	);

	const handleAddSibling = useCallback(
		(focusCreated = true) => {
			if (reloading || editingNodeId !== null) return;
			const currentId = selectedNodeIdRef.current;
			if (!currentId || currentId === doc.root.id) return;
			const res = addSiblingNode(doc, currentId, "New node", clipboardSubtree?.allReferencedIds);
			if (!res) return;
			applyMutation(res.document, res.label, res.createdId, focusCreated);
		},
		[applyMutation, clipboardSubtree, doc, editingNodeId, reloading],
	);

	const handleDeleteSelected = useCallback(
		(focusNext = true) => {
			if (reloading || editingNodeId !== null) return;
			if (!layoutResult.nodeById.has(selectedNodeId) || selectedNodeId === doc.root.id) return;
			const res = deleteNode(doc, selectedNodeId);
			if (!res) return;
			applyMutation(res.document, res.label, res.nextSelectedId, focusNext);
		},
		[applyMutation, doc, editingNodeId, reloading, layoutResult, selectedNodeId],
	);

	const handleExportSvg = useCallback(() => {
		if (!currentRead.current) return;
		setExportError(undefined);
		try {
			const exported = renderMindmapExportSvg(displayDoc, layoutResult, {
				scheme,
				selectedNodeId,
			});
			const blob = new Blob([exported.svg], { type: "image/svg+xml;charset=utf-8" });
			downloadBlob(io.label, "svg", blob);
			exportPopup.onOpenChange(false);
		} catch (err) {
			setExportError(err instanceof Error ? err.message : t("exportFailed"));
		}
	}, [displayDoc, exportPopup, layoutResult, scheme, selectedNodeId, io.label, t]);

	const handleExportPng = useCallback(async () => {
		if (!currentRead.current) return;
		setExportError(undefined);
		try {
			const exported = renderMindmapExportSvg(displayDoc, layoutResult, {
				scheme,
				selectedNodeId,
			});
			const pngBlob = await rasterizeMindmapSvgToPng(exported, 2);
			if (!currentRead.current) return;
			downloadBlob(io.label, "png", pngBlob);
			exportPopup.onOpenChange(false);
		} catch (err) {
			setExportError(err instanceof Error ? err.message : t("exportFailed"));
		}
	}, [displayDoc, exportPopup, layoutResult, scheme, selectedNodeId, io.label, t]);

	const cancelActiveDrag = useCallback(() => {
		if (!dragRef.current) return;
		dragRef.current = null;
		setDragOverlay(null);
		setMarquee(undefined);
	}, []);

	// Do not keep a preview (or a pending drop) over a different document or after losing access.
	useLayoutEffect(() => {
		const drag = dragRef.current;
		if (!drag) return;
		if (
			reloading ||
			editingNodeId ||
			(drag.kind !== "select" && !writable) ||
			(drag.group &&
				(isUnsaved ||
					drag.group.ids !== selection ||
					drag.group.layout !== layoutResult ||
					drag.group.revision !== baseRevisionRef.current))
		)
			cancelActiveDrag();
	}, [cancelActiveDrag, selection, layoutResult, reloading, editingNodeId, writable, isUnsaved]);

	const commandTakes = useCommandTakes();
	// The tree supplies default arrow navigation only when Pi has no command or chord for the press.
	const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
		if (
			shortcutPopup.open ||
			editingNodeId ||
			reloading ||
			event.target !== event.currentTarget ||
			event.nativeEvent.isComposing ||
			event.keyCode === 229 ||
			event.defaultPrevented ||
			commandTakes(event.nativeEvent)
		)
			return;
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const dir =
			event.key === "ArrowUp"
				? "up"
				: event.key === "ArrowDown"
					? "down"
					: event.key === "ArrowLeft"
						? "left"
						: event.key === "ArrowRight"
							? "right"
							: undefined;
		if (!dir) return;
		event.preventDefault();
		if (shown) setKeyboardHighlightDismissed(false);
		const nextId = navigateMindmapNode(displayDoc, layoutResult, selectedNodeId, dir);
		setSelectedNodeId(nextId);
		pendingNodeFocusRef.current = nextId;
	};

	// Global pointer listeners during active node drag, cross-link drag, or canvas pan.
	// `pointercancel` aborts the gesture without committing any reparent, position, or link change.
	useEffect(() => {
		const clientToWorld = (clientX: number, clientY: number, tr: MindmapViewportTransform) => {
			const rect = viewportRef.current?.getBoundingClientRect();
			const left = rect?.left ?? 0;
			const top = rect?.top ?? 0;
			return {
				x: (clientX - left - tr.panX) / tr.zoom,
				y: (clientY - top - tr.panY) / tr.zoom,
			};
		};

		const onPointerMove = (ev: PointerEvent) => {
			const drag = dragRef.current;
			if (!drag || ev.pointerId !== drag.pointerId) return;

			const dxPx = ev.clientX - drag.startClientX;
			const dyPx = ev.clientY - drag.startClientY;
			if (!drag.moved && Math.hypot(dxPx, dyPx) > 4) {
				drag.moved = true;
			}

			if (drag.kind === "select") {
				if (!drag.moved) return;
				const box = viewportRef.current?.getBoundingClientRect();
				if (box)
					setMarquee({
						left: Math.min(drag.startClientX, ev.clientX) - box.left,
						top: Math.min(drag.startClientY, ev.clientY) - box.top,
						width: Math.abs(dxPx),
						height: Math.abs(dyPx),
					});
				return;
			}
			const world = clientToWorld(ev.clientX, ev.clientY, transform);
			drag.currentWorldX = world.x;
			drag.currentWorldY = world.y;

			if (drag.kind === "crosslink" && drag.nodeId) {
				const hit = findHitNode(layoutResult, world.x, world.y, drag.nodeId);
				drag.hoverTargetId = hit?.id ?? null;
				setDragOverlay({
					kind: "crosslink",
					nodeId: drag.nodeId,
					x: world.x,
					y: world.y,
					hoverTargetId: drag.hoverTargetId,
				});
				return;
			}

			if (drag.kind === "node" && drag.nodeId && drag.moved) {
				const delta = { x: dxPx / transform.zoom, y: dyPx / transform.zoom };
				const startX = drag.startNodeX ?? 0,
					startY = drag.startNodeY ?? 0;
				// A guide must never turn a free drop into a reparent (or move a branch across the origin).
				const hit =
					!drag.group && drag.nodeId !== doc.root.id
						? findHitNode(layoutResult, startX + delta.x, startY + delta.y, drag.nodeId)
						: undefined;
				drag.rawHitId = hit?.id;
				const movingNode = layoutResult.nodeById.get(drag.nodeId);
				const validDropId = hit && movingNode && !isDescendantOrSelf(movingNode.node, hit.id) ? hit.id : null;
				const ids = drag.group?.ids ?? new Set([drag.nodeId]);
				let translation = dragTranslation(
					layoutResult.nodes,
					ids,
					delta,
					viewOf(cameraOf(transform), viewportSize),
					transform.zoom,
					ev.altKey || !!hit || Math.hypot(dxPx, dyPx) <= 4,
				);
				if (
					!drag.group &&
					movingNode?.depth === 1 &&
					doc.layout === "horizontal-tree" &&
					Math.sign(startX + delta.x) !== Math.sign(startX + translation.dx)
				)
					translation = { ids, dx: delta.x, dy: delta.y, guides: [] };
				drag.currentWorldX = startX + translation.dx;
				drag.currentWorldY = startY + translation.dy;
				drag.hoverTargetId = validDropId;
				ignoreDragClick.current = true;
				setDragOverlay({
					kind: "node",
					nodeId: drag.nodeId,
					x: drag.currentWorldX,
					y: drag.currentWorldY,
					translation,
					hoverTargetId: validDropId,
				});
			}
		};

		const onPointerUp = (ev: PointerEvent) => {
			const drag = dragRef.current;
			if (!drag || ev.pointerId !== drag.pointerId) return;
			dragRef.current = null;
			setDragOverlay(null);
			setMarquee(undefined);

			if (drag.kind === "select") {
				if (!drag.moved) {
					if (shown) setKeyboardHighlightDismissed(true);
					return;
				}
				const start = clientToWorld(drag.startClientX, drag.startClientY, transform),
					end = clientToWorld(ev.clientX, ev.clientY, transform);
				const hits = layoutResult.nodes
					.filter(
						(n) =>
							n.x + n.width / 2 >= Math.min(start.x, end.x) &&
							n.x - n.width / 2 <= Math.max(start.x, end.x) &&
							n.y + n.height / 2 >= Math.min(start.y, end.y) &&
							n.y - n.height / 2 <= Math.max(start.y, end.y),
					)
					.sort((a, b) => Math.hypot(a.x - end.x, a.y - end.y) - Math.hypot(b.x - end.x, b.y - end.y));
				if (hits.length) {
					const ids = new Set(drag.extend ? (selection ?? [selectedNodeId]) : []);
					for (const hit of hits) ids.add(hit.id);
					selectGroup(ids, hits[0].id);
					pendingNodeFocusRef.current = hits[0].id;
				} else if (!drag.extend) setGroup(undefined);
				return;
			}
			if (drag.kind === "crosslink" && drag.nodeId && drag.hoverTargetId && writable) {
				const pairKey = makeEdgeKey(drag.nodeId, drag.hoverTargetId);
				const pendingLabel = pendingNewLinkDrafts[pairKey]?.label;
				const linked = addCrossLink(doc, drag.nodeId, drag.hoverTargetId, pendingLabel);
				if (linked && applyMutation(linked.document, linked.label)) {
					setPendingNewLinkDrafts((prev) => {
						if (!(pairKey in prev)) return prev;
						const { [pairKey]: _drop, ...rest } = prev;
						return rest;
					});
				}
				return;
			}

			if (drag.kind === "node" && drag.nodeId && drag.moved && writable) {
				if (drag.group) {
					const { ids, layout, revision } = drag.group;
					if (
						selection !== ids ||
						layoutResult !== layout ||
						revision !== baseRevisionRef.current ||
						blockedFromLiveUpdate.current ||
						currentDocumentRef.current !== doc
					)
						return;
					const delta = {
						x: drag.currentWorldX - (drag.startNodeX ?? 0),
						y: drag.currentWorldY - (drag.startNodeY ?? 0),
					};
					if (Math.hypot(delta.x, delta.y) * transform.zoom <= 4) return;
					const batch = moveNodeGroup(doc, ids, layout.nodeById, delta);
					if (batch) applyMutation(batch.document, batch.label, selectedNodeId, true, ids);
					else setMutationError(t("groupOutOfBounds"));
					return;
				}
				if (drag.rawHitId) {
					const reparented = reparentNode(doc, drag.nodeId, drag.rawHitId);
					if (reparented.ok) {
						applyMutation(reparented.document, reparented.label, drag.nodeId);
					}
					return;
				}
				const moved = moveNodePosition(doc, drag.nodeId, {
					x: drag.currentWorldX,
					y: drag.currentWorldY,
				});
				if (moved) {
					applyMutation(moved.document, moved.label, drag.nodeId);
				}
			}
		};

		const onPointerCancel = (ev: PointerEvent) => {
			const drag = dragRef.current;
			if (!drag || ev.pointerId !== drag.pointerId) return;
			dragRef.current = null;
			setDragOverlay(null);
			setMarquee(undefined);
		};

		window.addEventListener("pointermove", onPointerMove);
		window.addEventListener("pointerup", onPointerUp);
		window.addEventListener("pointercancel", onPointerCancel);
		return () => {
			window.removeEventListener("pointermove", onPointerMove);
			window.removeEventListener("pointerup", onPointerUp);
			window.removeEventListener("pointercancel", onPointerCancel);
		};
	}, [
		applyMutation,
		doc,
		layoutResult,
		pendingNewLinkDrafts,
		t,
		transform,
		viewportSize,
		writable,
		selectGroup,
		selection,
		selectedNodeId,
		shown,
	]);

	const handleViewportPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.pointerType === "touch" || event.button !== 0 || reloading || moving || touchNavigation.current) return;
		if (event.target instanceof Element && event.target.closest("[data-node-id]")) return;
		if (editingNodeId && !commitInlineEdit()) return;
		dragRef.current = startDrag(event);
	};

	const handleNodePointerDown = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>, item: PositionedMindmapNode) => {
			// A touch belongs to the shared adapter until it explicitly yields a held card.
			if (event.pointerType === "touch" || event.button !== 0 || reloading || moving || touchNavigation.current)
				return;
			const targetEl = event.target as HTMLElement | null;
			if (targetEl?.closest("textarea, input, button, a") || editingNodeId === item.id) {
				return;
			}
			event.stopPropagation();
			if (editingNodeId && editingNodeId !== item.id) {
				if (!commitInlineEdit()) return;
			}
			if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
				event.preventDefault();
				const ids = new Set(selection ?? [selectedNodeId]);
				if (!ids.delete(item.id)) ids.add(item.id);
				const primary = ids.has(item.id)
					? item.id
					: ids.has(selectedNodeId)
						? selectedNodeId
						: (ids.values().next().value ?? item.id);
				selectGroup(ids, primary);
				nodeElementsRef.current.get(primary)?.focus({ preventScroll: true });
				return;
			}
			if (!event.ctrlKey && !event.metaKey && selection?.has(item.id) && writable) {
				event.preventDefault();
				if (groupDrag) {
					nodeElementsRef.current.get(selectedNodeId)?.focus({ preventScroll: true });
					dragRef.current = startDrag(event, item, groupDrag);
				}
				return;
			}
			setSelectedNodeId(item.id);
			nodeElementsRef.current.get(item.id)?.focus({ preventScroll: true });

			if (!writable) return;

			if (event.ctrlKey || event.metaKey) {
				event.preventDefault();
				dragRef.current = {
					kind: "crosslink",
					pointerId: event.pointerId,
					startClientX: event.clientX,
					startClientY: event.clientY,
					nodeId: item.id,
					currentWorldX: item.x,
					currentWorldY: item.y,
					moved: true,
					hoverTargetId: null,
				};
				setDragOverlay({
					kind: "crosslink",
					nodeId: item.id,
					x: item.x,
					y: item.y,
					hoverTargetId: null,
				});
				return;
			}

			dragRef.current = startDrag(event, item);
		},
		[
			moving,
			commitInlineEdit,
			editingNodeId,
			reloading,
			writable,
			groupDrag,
			setSelectedNodeId,
			selection,
			selectedNodeId,
			selectGroup,
		],
	);

	const handleNodeBodyClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
		const anchor = (event.target as HTMLElement | null)?.closest("a");
		if (!anchor) return;
		const href = anchor.getAttribute("href") ?? "";
		event.preventDefault();
		event.stopPropagation();
		if (/^(?:https?:|mailto:)/i.test(href)) {
			window.open(href, "_blank", "noopener,noreferrer");
		}
	}, []);

	const allFlattened = useMemo(() => flattenAllNodes(doc.root), [doc.root]);
	const moveTargets = useMemo(
		() => (selectedNodeId ? validReparentTargets(doc, selectedNodeId) : []),
		[doc, selectedNodeId],
	);
	const currentNodeLinks = useMemo(
		() => (selectedNodeId ? linksForNode(doc, selectedNodeId) : []),
		[doc, selectedNodeId],
	);
	const availableLinkTargets = useMemo(
		() => (selectedNodeId ? crossLinkTargets(allFlattened, doc.links, selectedNodeId) : []),
		[allFlattened, doc.links, selectedNodeId],
	);
	const contextLinkTargets = useMemo(() => {
		if (!contextLink) return [];
		const flattened = flattenAllNodes(contextLink.document.root);
		const entries = crossLinkTargets(flattened, contextLink.document.links, contextLink.source);
		const titlesById = new Map(flattened.map(({ node }) => [node.id, describeNodeTitle(node)]));
		const counts = new Map<string, number>();
		for (const { node } of entries) {
			const title = titlesById.get(node.id)!;
			counts.set(title, (counts.get(title) ?? 0) + 1);
		}
		return entries.map(({ node, parentId }) => {
			const title = titlesById.get(node.id)!;
			const parent = parentId ? titlesById.get(parentId) : undefined;
			return {
				id: node.id,
				name:
					counts.get(title) === 1
						? title
						: parent
							? t("linkTargetWithParent", title, parent, node.id)
							: t("linkTargetWithId", title, node.id),
			};
		});
	}, [contextLink, t]);

	useEffect(() => {
		if (availableLinkTargets.length === 0) {
			setLinkTargetChoice("");
		} else if (!availableLinkTargets.some((e) => e.node.id === linkTargetChoice)) {
			setLinkTargetChoice(availableLinkTargets[0]!.node.id);
		}
	}, [availableLinkTargets, linkTargetChoice]);

	// Keep the exact disk source visible until an edit changes the normalised document.
	const serializedYaml = latestYamlRef.current === savedYamlRef.current ? rawSavedYaml.current : latestYamlRef.current;

	const sourceNodeForLinkDrag =
		dragOverlay?.kind === "crosslink" ? layoutResult.nodeById.get(dragOverlay.nodeId) : undefined;

	const effectiveStatus: SaveStatus = isSaving ? "saving" : saveStatus;
	const statusText = !writable
		? t("readOnly")
		: effectiveStatus === "saving"
			? t("saving")
			: effectiveStatus === "unsaved"
				? t("unsaved")
				: effectiveStatus === "saved"
					? t("saved")
					: undefined;

	useEffect(() => {
		const rootEl = editorRootRef.current;
		if (!rootEl) return;
		const onRootKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			const targetEl = event.target as HTMLElement | null;
			if (
				targetEl &&
				(targetEl.tagName === "INPUT" ||
					targetEl.tagName === "TEXTAREA" ||
					targetEl.tagName === "SELECT" ||
					targetEl.closest("[data-mindmap-viewport]"))
			) {
				return;
			}
			if (event.ctrlKey || event.metaKey) {
				const lower = event.key.toLowerCase();
				if (lower === "z") {
					event.preventDefault();
					if (event.shiftKey) handleRedo();
					else handleUndo();
				} else if (lower === "y") {
					event.preventDefault();
					handleRedo();
				}
			}
		};
		rootEl.addEventListener("keydown", onRootKeyDown);
		return () => rootEl.removeEventListener("keydown", onRootKeyDown);
	}, [handleRedo, handleUndo]);

	const handleLinksPopupOpenChange = useCallback<typeof linksPopup.onOpenChange>(
		(nextOpen, details) => {
			if (reloading && nextOpen) return;
			if (!nextOpen) {
				let baseDoc = doc;
				for (const entry of Object.values(editingLinkLabels)) {
					const updated = updateCrossLinkLabel(baseDoc, entry.from, entry.to, entry.value);
					if (updated) {
						if (!applyMutation(updated.document, updated.label)) {
							return;
						}
						baseDoc = updated.document;
					}
				}
				if (Object.keys(editingLinkLabels).length > 0) {
					setEditingLinkLabels({});
				}
			}
			linksPopup.onOpenChange(nextOpen, details);
		},
		[applyMutation, doc, editingLinkLabels, linksPopup, reloading],
	);

	const activePairKey = selectedNodeId && linkTargetChoice ? makeEdgeKey(selectedNodeId, linkTargetChoice) : null;
	const activePairNewLinkLabel = activePairKey !== null ? (pendingNewLinkDrafts[activePairKey]?.label ?? "") : "";
	const hiddenPendingLinkDrafts = Object.entries(pendingNewLinkDrafts).filter(
		([pairKey, entry]) =>
			entry.label.trim().length > 0 && (availableLinkTargets.length === 0 || pairKey !== activePairKey),
	);

	const displayRevision = baseRevisionRef.current;
	const liveFileChanged =
		roomSnapshot !== undefined && hasSeenRoomFile.current && roomSnapshot?.revision !== displayRevision;
	const contextLinkBlock = !contextLink
		? undefined
		: !writable
			? t("linkWriteRefused")
			: liveFileChanged ||
					conflict ||
					doc !== contextLink.document ||
					io.key !== contextLink.map ||
					baseRevisionRef.current !== contextLink.revision
				? t("linkMapChanged")
				: doc.links.length >= MINDMAP_MAX_LINKS
					? t("linkLimitReached", MINDMAP_MAX_LINKS)
					: undefined;
	const contextCheckState = useRef({ blocked: contextLinkBlock, shown, reloading });
	contextCheckState.current = { blocked: contextLinkBlock, shown, reloading };

	function showContextLink() {
		restoreContextLinkFocus.current = false;
		discardContextLinkOnClose.current = false;
		contextLinkPopup.onOpenChange(true);
	}

	function openContextLink(source: string) {
		if (!shown || !writableRef.current || reloading || editingNodeId !== null || contextLinkPopup.open) return;
		if (hasContextLinkInput && contextLink?.map === io.key) {
			if (contextLink.source !== source) setContextLinkError(t("linkResumeExisting"));
			showContextLink();
			return;
		}
		const node = findNode(doc.root, source);
		if (!node) return;
		setContextLink({
			source,
			sourceTitle: describeNodeTitle(node),
			document: doc,
			revision: displayRevision,
			map: io.key,
		});
		setContextTarget("");
		setContextLabel("");
		setContextLinkError(undefined);
		showContextLink();
	}

	function stopContextLinkCheck() {
		contextLinkCheck.current?.abort();
		contextLinkCheck.current = null;
		setCheckingContextLink(false);
	}

	function closeContextLink() {
		restoreContextLinkFocus.current = true;
		discardContextLinkOnClose.current = true;
		stopContextLinkCheck();
		contextLinkPopup.onOpenChange(false);
	}

	async function addContextLink() {
		const draft = contextLink;
		if (!draft || !contextLinkPopup.open || contextLinkBlock || !contextTarget || contextLinkCheck.current) return;
		const abort = new AbortController();
		contextLinkCheck.current = abort;
		setCheckingContextLink(true);
		setContextLinkError(undefined);
		try {
			// Check current access and disk revision before recording a local edit. The autosave
			// still checks the same revision when it writes, in case another writer wins the race.
			const fresh = await latestIO.current.read(withAbortSignal(abort.signal, BACKGROUND_CONTEXT));
			if (abort.signal.aborted || unmountedRef.current) return;
			const state = contextCheckState.current;
			if (!state.shown || state.reloading) return;
			if (!fresh.writable || !writableRef.current) {
				setContextLinkError(t("linkWriteRefused"));
				return;
			}
			if (
				!fresh.valid ||
				fresh.revision !== draft.revision ||
				baseRevisionRef.current !== draft.revision ||
				latestIO.current.key !== draft.map ||
				latestDocument.current !== draft.document ||
				state.blocked
			) {
				setContextLinkError(t("linkMapChanged"));
				return;
			}
			const added = addCrossLink(draft.document, draft.source, contextTarget, contextLabel);
			if (!added || !applyMutation(added.document, added.label)) {
				setContextLinkError(t("linkTargetUnavailable"));
				return;
			}
			closeContextLink();
		} catch {
			if (!abort.signal.aborted && !unmountedRef.current) setContextLinkError(t("linkWriteRefused"));
		} finally {
			if (contextLinkCheck.current === abort && !unmountedRef.current) {
				contextLinkCheck.current = null;
				setCheckingContextLink(false);
			}
		}
	}

	const people = useMemo(
		() => room.here.filter((viewer) => viewer.tab !== tabId && viewer.tab !== "guide"),
		[room.here, tabId],
	);
	const viewMatchesFile = !isUnsaved && !liveFileChanged && !liveReadError;
	const currentGuide = viewMatchesFile
		? room.here.findLast((viewer) => viewer.tab === "guide" && viewer.revision === displayRevision)
		: undefined;
	const guideKey = currentGuide?.guideId ?? null;
	const toLocal = (id: string) => ids.toLocal.get(id);
	const localIds = (wire: readonly string[]) => wire.flatMap((id) => toLocal(id) ?? []);
	const localEdges = <T extends { readonly from: string; readonly to: string }>(edges: readonly T[]) =>
		edges.flatMap((edge) => {
			const from = toLocal(edge.from),
				to = toLocal(edge.to);
			return from && to ? [{ ...edge, from, to }] : [];
		});
	const guide =
		currentGuide && guideKey !== dismissedGuide
			? {
					...currentGuide,
					point: currentGuide.point ? (toLocal(currentGuide.point) ?? null) : null,
					selectedNodeId: currentGuide.selectedNodeId ? (toLocal(currentGuide.selectedNodeId) ?? null) : null,
					highlights: localIds(currentGuide.highlights),
					highlightedLinks: localEdges(currentGuide.highlightedLinks ?? []),
					callouts: currentGuide.callouts?.flatMap((callout) => {
						const nodeId = toLocal(callout.nodeId);
						return nodeId ? [{ ...callout, nodeId }] : [];
					}),
				}
			: undefined;
	const guideScope = JSON.stringify([io.key, displayRevision]);
	const { navigation: guided, state: guidedState } = useGuidedNavigation<
		string,
		MindmapViewportTransform,
		MindmapViewportTransform
	>({
		scope: () => guideScope,
		revision: () => displayRevision,
		resolve: (wireId) => {
			const local = ids.toLocal.get(wireId),
				node = local ? layoutResult.nodeById.get(local) : undefined;
			if (!node || !viewMatchesFile || viewportSize.width <= 0 || viewportSize.height <= 0) return undefined;
			return ensureNodeVisibleTransform(transform, node, viewportSize.width, viewportSize.height);
		},
		capture: () => transform,
		reveal: (next) => {
			setFollowing(null);
			setTransform(next);
		},
		restore: (previous) => {
			if (!viewMatchesFile) return false;
			setFollowing(null);
			setTransform(previous);
			return true;
		},
		isEditing: () => isUnsaved,
	});
	const receivedGuide = useRef<{ id: string; scope: string } | undefined>(undefined);
	const guideSequence = useRef(0);
	useEffect(() => {
		if (!viewMatchesFile || !room.read || connection !== "connected") {
			guided.reset();
			receivedGuide.current = undefined;
			return;
		}
		guided.sync();
		if (!currentGuide || !currentGuide.guideId || currentGuide.guideId === dismissedGuide) {
			if (receivedGuide.current) guided.revoke(receivedGuide.current.id);
			receivedGuide.current = undefined;
			return;
		}
		const id = currentGuide.guideId;
		if (receivedGuide.current?.id === id && receivedGuide.current.scope === guideScope) return;
		if (receivedGuide.current) guided.revoke(receivedGuide.current.id);
		const candidates = [
			currentGuide.point,
			currentGuide.selectedNodeId,
			...(currentGuide.callouts?.map((callout) => callout.nodeId) ?? []),
			...currentGuide.highlights,
		];
		const anchor = candidates.find(
			(wire): wire is string =>
				!!wire && !!ids.toLocal.get(wire) && layoutResult.nodeById.has(ids.toLocal.get(wire)!),
		);
		if (!anchor) {
			receivedGuide.current = undefined;
			return;
		}
		receivedGuide.current = { id, scope: guideScope };
		const targetNode = layoutResult.nodeById.get(ids.toLocal.get(anchor)!);
		void guided.receive({
			label: targetNode ? describeNodeTitle(targetNode.node) : undefined,
			id,
			scope: guideScope,
			revision: displayRevision,
			seq: ++guideSequence.current,
			at: Date.now(),
			anchor,
			by: {
				key: viewerKey(currentGuide),
				name: currentGuide.name,
				kind: currentGuide.by.kind === "agent" ? "agent" : "person",
			},
		});
	}, [
		connection,
		currentGuide,
		displayRevision,
		dismissedGuide,
		guideScope,
		guided,
		ids.toLocal,
		layoutResult.nodeById,
		room.read,
		viewMatchesFile,
	]);
	const mapMarks = useMemo(
		() =>
			layoutResult.nodes.map((node) => ({
				id: node.id,
				x: node.x - node.width / 2,
				y: node.y - node.height / 2,
				w: node.width,
				h: node.height,
				selected: node.id === selectedNodeId || !!selection?.has(node.id),
			})),
		[layoutResult.nodes, selectedNodeId, selection],
	);
	const fitLabel = selection ? t("fitGroup", selection.size) : t("fitBranch");
	const fitBranch = () => {
		if (!selection && selectedNodeId === displayDoc.root.id) {
			setFollowing(null);
			guided.navigated();
			glide(null);
			return;
		}
		const branch = findNode(displayDoc.root, selectedNodeId);
		if (!branch) return;
		const branchIds = selection ?? new Set(flattenAllNodes(branch).map((item) => item.node.id));
		const box = boundsOf(mapMarks.filter((mark) => branchIds.has(mark.id)));
		if (!box) return;
		setFollowing(null);
		guided.navigated();
		const next = {
			...layoutResult,
			bounds: {
				minX: box.x,
				minY: box.y,
				maxX: box.x + box.w,
				maxY: box.y + box.h,
				width: Math.max(1, box.w),
				height: Math.max(1, box.h),
			},
		};
		glide(fitCanvas(next, viewportSize));
	};
	// Read current participants and fit without restarting a captured gesture on every frame.
	const navigation = useRef({
		guided,
		fittedView,
		moving,
		reloading,
		layoutResult,
		writable,
		editingNodeId,
		selection,
		groupDrag,
	});
	useLayoutEffect(() => {
		// A replacement may reuse an implicit ID. Never finish an old drop against its new owner.
		if (navigation.current.layoutResult !== layoutResult) cancelActiveDrag();
		navigation.current = {
			guided,
			fittedView,
			moving,
			reloading,
			layoutResult,
			writable,
			editingNodeId,
			selection,
			groupDrag,
		};
	});
	useEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const begin = () => {
			stopMotion();
			setFollowing(null);
			navigation.current.guided.navigated();
		};
		const pan = (x: number, y: number) =>
			updateCamera((value) => {
				const current = value ?? navigation.current.fittedView;
				return { ...current, panX: current.panX + x, panY: current.panY + y };
			});
		const clear = () => {
			touchContacts.current.clear();
			tapSpace.current = null;
			setSpace(false);
			cancelActiveDrag();
			stopMotion();
		};
		const up = (e: KeyboardEvent) => {
			if (e.code === "Space" || e.key === " ") {
				setSpace(false);

				tapSpace.current = null;
			}
		};
		const endTouch = (e: PointerEvent) => touchContacts.current.delete(e.pointerId);
		window.addEventListener("keyup", up);
		window.addEventListener("pointerup", endTouch, true);
		window.addEventListener("pointercancel", endTouch, true);
		window.addEventListener("blur", clear);
		const detach = attachGestures(el, {
			wheel: "grid",
			allowCtrlWheel: true,
			cancelDrag() {
				if (!dragRef.current) return false;
				cancelActiveDrag();
				ignoreDragClick.current = true;
				tapSpace.current = null;
				setGroup(undefined);
				return true;
			},
			pointerAccepts: (e) =>
				!navigation.current.reloading && (e.pointerType === "touch" || e.button === 1 || navigation.current.moving),
			touchDrag(event) {
				const start = navigation.current;
				const card = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-node-id]") : null;
				const id = card?.dataset.nodeId;
				const item = id ? start.layoutResult.nodeById.get(id) : undefined;
				if (start.moving || start.editingNodeId || (card && (!item || !start.writable))) return;
				const revision = baseRevisionRef.current;
				const current = () => {
					const now = navigation.current;
					return (
						!now.moving &&
						!now.reloading &&
						!now.editingNodeId &&
						now.layoutResult === start.layoutResult &&
						revision === baseRevisionRef.current &&
						(!item || (now.writable && nodeElementsRef.current.get(item.id) === card))
					);
				};
				return {
					lift() {
						if (current()) {
							begin();
							card?.setAttribute("data-held", "");
						}
					},
					drop() {
						card?.removeAttribute("data-held");
					},
					menu({ clientX, clientY }) {
						if (!current() || !navigation.current.writable) return;
						ignoreDragClick.current = true;
						(card ?? el).dispatchEvent(
							new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX, clientY }),
						);
					},
					claim() {
						if (!current()) return false;
						const now = navigation.current;
						begin();
						const inGroup = item && start.selection?.has(item.id);
						if (
							start.selection !== now.selection ||
							(inGroup &&
								(!start.groupDrag || !now.groupDrag || start.groupDrag.revision !== now.groupDrag.revision))
						)
							return false;
						dragRef.current = startDrag(event, item, inGroup ? now.groupDrag : undefined);
						return true;
					},
				};
			},
			onStart() {
				begin();
				cancelActiveDrag();
				touchNavigation.current = true;
			},
			onEnd(cancelled) {
				if (cancelled) cancelActiveDrag();
				touchNavigation.current = false;
			},
			onRelease({ x, y }) {
				if (Math.hypot(x, y) < 0.3 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
				let last = performance.now(),
					speed = 1,
					frame = 0;
				const coast = (time: number) => {
					const ms = Math.min(64, Math.max(0, time - last));
					last = time;
					speed *= 0.996 ** ms;
					if (Math.hypot(x, y) * speed < 0.05) {
						stopMotion();
						return;
					}
					pan(x * ms * speed, y * ms * speed);
					frame = requestAnimationFrame(coast);
				};
				motion.current = () => cancelAnimationFrame(frame);
				frame = requestAnimationFrame(coast);
			},
			camera: {
				panBy(x, y) {
					begin();
					pan(x, y);
				},
				zoomBy(factor, at) {
					begin();
					updateCamera((value) => {
						const current = value ?? navigation.current.fittedView;
						return transformOf(zoomedTo(cameraOf(current), current.zoom * factor, at, MIN_ZOOM, MAX_ZOOM));
					});
				},
			},
		});
		return () => {
			detach();
			window.removeEventListener("keyup", up);
			window.removeEventListener("pointerup", endTouch, true);
			window.removeEventListener("pointercancel", endTouch, true);
			window.removeEventListener("blur", clear);
		};
	}, [cancelActiveDrag, stopMotion]);
	const followed = following ? people.find((viewer) => viewerKey(viewer) === following) : undefined;
	useEffect(() => {
		if (following && (!followed || !viewMatchesFile || !room.read || connection !== "connected")) {
			setFollowing(null);
			return;
		}
		if (!viewMatchesFile || !followed?.viewport || followed.revision !== displayRevision) return;
		const rect = viewportSize;
		if (rect.width <= 0 || rect.height <= 0) return;
		const vp = followed.viewport;
		const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(rect.width / vp.w, rect.height / vp.h)));
		const next = {
			zoom,
			panX: rect.width / 2 - (vp.x + vp.w / 2) * zoom,
			panY: rect.height / 2 - (vp.y + vp.h / 2) * zoom,
		};
		setTransform((prev) =>
			prev?.zoom === next.zoom && prev.panX === next.panX && prev.panY === next.panY ? prev : next,
		);
	}, [connection, following, followed, displayRevision, room.read, viewMatchesFile, viewportSize, setTransform]);

	const activity = room.activity;
	const remoteChange = roomSnapshot
		? activity.findLast((entry) => entry.revision === roomSnapshot.revision)
		: undefined;
	const active = viewMatchesFile && activeChange?.revision === displayRevision ? activeChange : null;
	const affectedIds = (entry: MindmapChangeRecord) =>
		localIds([
			...entry.addedNodeIds,
			...entry.updatedNodeIds,
			...entry.movedNodeIds,
			...entry.deletedNodes.flatMap(({ parentId }) => (parentId === null ? [] : [parentId])),
			...[...entry.addedLinks, ...entry.updatedLinks].flatMap(({ from, to }) => [from, to]),
		]);
	const highlightedNodes = new Set([
		...(active ? affectedIds(active) : []),
		...(guide?.highlights ?? []),
		...(guide?.callouts?.map(({ nodeId }) => nodeId) ?? []),
		...(guide?.selectedNodeId ? [guide.selectedNodeId] : []),
		...(guide?.point ? [guide.point] : []),
	]);
	const highlightedEdges = new Set(
		[
			...localEdges(active ? [...active.addedLinks, ...active.updatedLinks] : []),
			...(guide?.highlightedLinks ?? []),
		].map(({ from, to }) => makeEdgeKey(from, to)),
	);
	const inspectChange = (change: MindmapChangeRecord | null) => {
		setActiveChange(change);
		setFollowing(null);
		if (!change || !viewMatchesFile || change.revision !== displayRevision) return;
		const candidate = affectedIds(change).find((id) => layoutResult.nodeById.has(id));
		if (!candidate) return;
		setSelectedNodeId(candidate);
		const positioned = layoutResult.nodeById.get(candidate),
			rect = viewportRef.current?.getBoundingClientRect();
		if (positioned && rect) {
			const visible = ensureNodeVisibleTransform(transform, positioned, rect.width, rect.height, 14);
			if (visible !== transform) setTransform(visible);
		}
	};

	function currentLook(): Omit<MindmapLook, "tab"> {
		const rect = viewportRef.current?.getBoundingClientRect();
		const { panX, panY, zoom } = transform;
		const limit = (n: number) => Math.min(1_000_000, Math.max(-1_000_000, n));
		return {
			revision: baseRevisionRef.current,
			cursor: null,
			viewport:
				viewMatchesFile && !following && rect && rect.width > 0 && rect.height > 0
					? {
							x: limit(-panX / zoom),
							y: limit(-panY / zoom),
							w: Math.min(2_000_000, rect.width / zoom),
							h: Math.min(2_000_000, rect.height / zoom),
						}
					: null,
			selectedNodeId: viewMatchesFile && selectedNodeId ? (ids.toWire.get(selectedNodeId) ?? null) : null,
			point: null,
			highlights: [],
		};
	}

	const actionsBlocked = reloading || editingNodeId !== null;
	const branches = useMemo(
		() => flattenAllNodes(displayDoc.root).filter(({ node }) => node !== displayDoc.root && node.children.length),
		[displayDoc],
	);
	const folded = branches.length > 0 && branches.every(({ node }) => node.collapsed);
	const foldLabel = t(folded ? "expandAll" : "foldAll");
	const foldAll = () => {
		if (actionsBlocked || !branches.length) return;
		if (!writable) setPreviewBranches(new Map(branches.map(({ node }) => [node.id, !folded])));
		else {
			const fold = (node: MindmapNode): MindmapNode => {
				if (!node.children.length) return node;
				const { collapsed: _collapsed, ...rest } = node;
				const children = node.children.map(fold);
				return node === doc.root
					? { ...node, children }
					: folded
						? { ...rest, children }
						: { ...rest, children, collapsed: true };
			};
			applyMutation({ ...doc, root: fold(doc.root) }, foldLabel);
		}
	};
	const tidy = () => {
		if (actionsBlocked || !writable) return;
		const reset = resetNodePositions(doc);
		if (reset) applyMutation(reset.document, reset.label);
		setTransform(null);
	};
	const selected = layoutResult.nodeById.get(selectedNodeId)!;
	const [canvasFocus, setCanvasFocus] = useState<"node" | "canvas">();
	useLayoutEffect(() => {
		if (contextLinkPopup.open || !restoreContextLinkFocus.current) return;
		restoreContextLinkFocus.current = false;
		if (!shown || reloading) return;
		// Commands target the primary node. A pointer can invoke the menu on a different node.
		const primary = nodeElementsRef.current.get(selectedNodeId);
		const focus = primary?.isConnected ? primary : viewportRef.current;
		if (!focus) return;
		focus.focus({ preventScroll: true });
		if (focus.ownerDocument.activeElement === focus) {
			setCanvasFocus(focus === primary ? "node" : "canvas");
		}
	}, [contextLinkPopup.open, reloading, selectedNodeId, shown]);
	const title = selected.lines.join(" ").slice(0, 256) || describeNodeTitle(selected.node);
	const navigate = (action: () => void) => {
		setFollowing(null);
		guided.navigated();
		action();
	};
	const command = (action: () => void) => () => {
		if (!shortcutPopup.open && !dragRef.current && !touchNavigation.current && !actionsBlocked) navigate(action);
	};
	const nodeCommand = (action: () => void) =>
		canvasFocus === "node" && writable
			? command(() => {
					// A focused card can change before React installs the next scoped handler.
					if (
						writableRef.current &&
						selectedNodeIdRef.current === selectedNodeId &&
						currentDocumentRef.current === doc
					)
						action();
				})
			: undefined;
	const nonRoot = selectedNodeId !== doc.root.id;
	const reorder = (direction: -1 | 1) => {
		const res = reorderSibling(doc, selectedNodeId, direction);
		if (res) applyMutation(res.document, res.label, selectedNodeId, true);
	};
	const keys = useNavigationKeys(
		canvasFocus && !actionsBlocked
			? {
					edit: nodeCommand(() => {
						if (startEditing(selectedNodeId)) setKeyboardHighlightDismissed(true);
					}),
					child: nodeCommand(() => handleAddChild()),
					sibling: nodeCommand(() => (nonRoot ? handleAddSibling() : handleAddChild())),
					remove: nonRoot ? nodeCommand(() => handleDeleteSelected()) : undefined,
					up: nonRoot ? nodeCommand(() => reorder(-1)) : undefined,
					down: nonRoot ? nodeCommand(() => reorder(1)) : undefined,
					promote: nonRoot
						? nodeCommand(() => {
								const res = promoteNode(doc, selectedNodeId);
								if (res.ok) applyMutation(res.document, res.label, selectedNodeId, true);
							})
						: undefined,
					copy:
						canvasFocus === "node"
							? command(() => {
									const copy = captureSubtreeClipboard(doc, selectedNodeId, false);
									if (copy) setClipboardSubtree(copy);
								})
							: undefined,
					cut: nonRoot
						? nodeCommand(() => {
								const copy = captureSubtreeClipboard(doc, selectedNodeId, true);
								const res = deleteNode(doc, selectedNodeId);
								if (copy && res && applyMutation(res.document, res.label, res.nextSelectedId, true))
									setClipboardSubtree(copy);
							})
						: undefined,
					paste: clipboardSubtree
						? nodeCommand(() => {
								const res = pasteSubtree(doc, selectedNodeId, clipboardSubtree);
								if (res && applyMutation(res.document, res.label, res.pastedId, true) && res.nextClipboard)
									setClipboardSubtree(res.nextClipboard);
							})
						: undefined,
					undo: writable && history.undoStack.length ? command(handleUndo) : undefined,
					redo: writable && history.redoStack.length ? command(handleRedo) : undefined,
					zoomIn: command(() => handleZoomStep(ZOOM_FACTOR)),
					zoomOut: command(() => handleZoomStep(1 / ZOOM_FACTOR)),
					reset: command(() => handleZoomStep(null)),
					hand: command(() => setHand(true)),
					select: command(() => setHand(false)),
					foldAll: branches.length ? command(foldAll) : undefined,
					fold: command(() => handleToggleCollapsed(selectedNodeId)),
					tidy: writable ? command(tidy) : undefined,
					fit: command(() => glide(null)),
					branch: command(fitBranch),
					all: command(() => selectGroup(new Set(layoutResult.nodeById.keys()), selectedNodeId)),
				}
			: undefined,
	);
	const shortcutGroups = useNavigationReference(keys, writable);
	const shortcutGestureActive = () =>
		!!dragRef.current || touchNavigation.current || touchContacts.current.size > 0 || space;
	const changeShortcutPopup: typeof shortcutPopup.onOpenChange = (open, details) => {
		if (open) {
			if (!shown || reloading || shortcutGestureActive()) return;
			shortcutInvoker.current = shortcutTrigger.current;
		} else {
			const reason = details && "reason" in details ? details.reason : undefined;
			restoreShortcutFocus.current =
				reason === "escape-key" || reason === "close-press" || reason === "trigger-press";
			const win = editorRootRef.current?.ownerDocument.defaultView;
			if (reason === "escape-key" && details?.event instanceof KeyboardEvent && win) {
				holdDismissedEscape(win, details.event);
				// Let the prevented dismissal clear Pi's pending chord as a cancelled gesture does.
				if ("allowPropagation" in details && typeof details.allowPropagation === "function")
					details.allowPropagation();
			}
		}
		shortcutPopup.onOpenChange(open, details);
	};
	useLayoutEffect(() => {
		if (shortcutPopup.open) {
			if (!shown || reloading) shortcutPopup.onOpenChange(false);
			return;
		}
		const from = shortcutInvoker.current;
		shortcutInvoker.current = null;
		if (!restoreShortcutFocus.current) return;
		restoreShortcutFocus.current = false;
		if (!shown || reloading) return;
		const usable = (node: HTMLElement | null | undefined): node is HTMLElement =>
			!!node?.isConnected &&
			!!editorRootRef.current?.contains(node) &&
			!node.closest("[hidden],[inert],:disabled") &&
			node.getClientRects().length > 0;
		const selected = nodeElementsRef.current.get(selectedNodeId);
		const focus = usable(from) ? from : usable(selected) ? selected : viewportRef.current;
		// Restoring the same invoking focus must not reveal a card the person had panned away from.
		restoringShortcutFocus.current = true;
		focus?.focus({ preventScroll: true });
		restoringShortcutFocus.current = false;
	}, [shortcutPopup, shown, reloading, selectedNodeId]);
	const focusNode = (node: PositionedMindmapNode) =>
		navigate(() => {
			setTransform({
				zoom: 1,
				panX: viewportSize.width / 2 - node.x,
				panY: viewportSize.height / 2 - node.y,
			});
			nodeElementsRef.current.get(node.id)?.focus({ preventScroll: true });
		});

	const share = {
		compact: true,
		t,
		source: t("shareSource"),
		disabled: !shown,
		onPreviewChange: previewChanged,
		context: () => {
			const id = selectedNodeId ? ids.toWire.get(selectedNodeId) : undefined;
			const saved = id ? findNode(savedDocument.current.root, id) : undefined;
			return [
				io.thing ? t("shareThing", io.thing) : t("sharePath", io.label),
				t("shareRevision", displayRevision),
				...(saved ? [t("shareNode", saved.id, describeNodeTitle(saved))] : []),
			].join("\n");
		},
		guard: {
			denied: t("shareAccessDenied"),
			authorize: async (ctx: Context) => {
				const res = await io.read(ctx);
				return res.valid && res.revision === displayRevision;
			},
		},
	};

	if (!readable) return <NotAvailable />;
	return (
		<div
			onFocusCapture={(e) => {
				const zone =
					e.target === viewportRef.current
						? "canvas"
						: viewportRef.current?.contains(e.target) && e.target.matches("[role=treeitem]")
							? "node"
							: undefined;
				setCanvasFocus(zone);
				if (
					shown &&
					zone &&
					e.target.matches(":focus-visible") &&
					e.relatedTarget instanceof HTMLElement &&
					!e.currentTarget.contains(e.relatedTarget) &&
					!e.relatedTarget.closest('[role="dialog"], [role="menu"]')
				) {
					setKeyboardHighlightDismissed(false);
				}
			}}
			onKeyUpCapture={(e) => {
				if (shortcutPopup.open) return;
				if (
					e.key === " " &&
					tapSpace.current === e.target &&
					document.activeElement === e.target &&
					!actionsBlocked
				)
					handleToggleCollapsed(selectedNodeId);
			}}
			onKeyDownCapture={(e) => {
				if (shortcutPopup.open || e.defaultPrevented) return;
				const ownsNavigationKey =
					shown &&
					!actionsBlocked &&
					!e.repeat &&
					!keepDraft(e.nativeEvent) &&
					!e.ctrlKey &&
					!e.metaKey &&
					!e.altKey &&
					!shortcutGestureActive() &&
					!movePopup.open &&
					!linksPopup.open &&
					!exportPopup.open &&
					!contextLinkPopup.open &&
					e.target instanceof HTMLElement &&
					e.currentTarget.contains(e.target) &&
					document.activeElement === e.target &&
					!e.target.matches("input,textarea,select,[contenteditable]") &&
					!e.target.closest('[role="dialog"], [role="menu"]');
				if (ownsNavigationKey && e.key === "Tab" && !commandTakes(e.nativeEvent)) {
					setKeyboardHighlightDismissed(false);
				}
				if (
					!actionsBlocked &&
					!e.nativeEvent.isComposing &&
					e.keyCode !== 229 &&
					e.target instanceof HTMLElement &&
					viewportRef.current?.contains(e.target) &&
					!e.target.isContentEditable &&
					!e.target.closest("input,textarea,select,button,a")
				) {
					const key = e.key.toLowerCase();
					if (commandTakes(e.nativeEvent)) return;
					const mod = e.ctrlKey || e.metaKey;
					if (
						ownsNavigationKey &&
						e.key === "Enter" &&
						!e.shiftKey &&
						(e.target === viewportRef.current || e.target.matches('[role="treeitem"][data-node-id]'))
					) {
						// An unclaimed Return (for example on a read-only node) has no edit action.
						setKeyboardHighlightDismissed(true);
					}
					if (
						e.key === "?" &&
						!mod &&
						!e.altKey &&
						!e.repeat &&
						shown &&
						document.activeElement === e.target &&
						(e.target === viewportRef.current || e.target.matches('[role="treeitem"][data-node-id]')) &&
						!e.target.closest('[role="dialog"], [role="menu"]') &&
						!isComposingRef.current &&
						!shortcutGestureActive() &&
						!movePopup.open &&
						!linksPopup.open &&
						!exportPopup.open
					) {
						// Pi still needs the prevented event to clear an unmatched first step.
						e.preventDefault();
						shortcutInvoker.current = e.target;
						shortcutPopup.onOpenChange(true, { event: e.nativeEvent });
						return;
					}
					if (!mod && !e.altKey && key === " ") {
						if (!e.repeat) {
							setSpace(true);
							tapSpace.current = e.target;
						}
						e.preventDefault();
						e.stopPropagation();
						return;
					}
					if (key === "escape" && !e.repeat) setGroup(undefined);
				}
				if (e.key === "Tab" || e.key.startsWith("Arrow")) {
					setFollowing(null);
					guided.navigated();
				}
			}}
			aria-busy={reloading || undefined}
			className={styles.editorRoot}
			data-mindmap-editor=""
			data-mindmap-keyboard-highlight-dismissed={keyboardHighlightDismissed || undefined}
			data-mindmap-layout={displayDoc.layout}
			data-mindmap-reloading={reloading ? "true" : undefined}
			data-mindmap-scheme={scheme}
			data-mindmap-status={effectiveStatus}
			ref={editorRootRef}
		>
			<div aria-label={t("paneTitle")} className={styles.toolbar} role="toolbar">
				<TargetPicker<MindmapLayout>
					disabled={actionsBlocked}
					label={t("layoutLabel")}
					value={displayDoc.layout}
					onChange={(value) => navigate(() => handleLayoutSwitch(value))}
					items={[
						{ value: "horizontal-tree", label: t("layoutHorizontal") },
						{ value: "vertical-tree", label: t("layoutVertical") },
						{ value: "radial", label: t("layoutRadial") },
						{ value: "force-directed", label: t("layoutForce") },
					]}
				/>

				<div className={styles.toolbarGroup}>
					{hasContextLinkInput && !contextLinkPopup.open && contextLink?.map === io.key ? (
						<Button density="compact" hierarchy="secondary" disabled={actionsBlocked} onClick={showContextLink}>
							{t("linkResumeDraft")}
						</Button>
					) : null}

					<Popover.Root popup={draftPopup({ ...linksPopup, onOpenChange: handleLinksPopupOpenChange })}>
						<Popover.Trigger
							render={
								<IconButton
									aria-label={t("crossLinks")}
									title={t("crossLinks")}
									data-mindmap-links-trigger=""
									disabled={!selectedNodeId || actionsBlocked}
								/>
							}
						>
							<LinkIcon />
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner align="start" side="bottom" sideOffset={4}>
								<Popover.Popup aria-label={t("crossLinksHeading")} className={styles.popoverBody}>
									<h4 className={styles.popoverHeading}>{t("crossLinksHeading")}</h4>
									{writable ? <RowNote>{t("startPointerLink")}</RowNote> : null}
									{currentNodeLinks.length === 0 ? (
										<RowNote>{t("noCrossLinks")}</RowNote>
									) : !writable ? (
										<ul className={styles.diagnosticsList} data-mindmap-readonly-links="">
											{currentNodeLinks.map((link) => {
												const edgeKey = makeEdgeKey(link.from, link.to);
												const fromTitle = describeNodeTitle(findNode(doc.root, link.from));
												const toTitle = describeNodeTitle(findNode(doc.root, link.to));
												return (
													<li data-mindmap-link-row={edgeKey} key={edgeKey}>
														{fromTitle} → {toTitle}
														{link.label ? `: ${link.label}` : ""}
													</li>
												);
											})}
										</ul>
									) : (
										<div className={styles.targetList}>
											{currentNodeLinks.map((link) => {
												const edgeKey = makeEdgeKey(link.from, link.to);
												const fromTitle = describeNodeTitle(findNode(doc.root, link.from));
												const toTitle = describeNodeTitle(findNode(doc.root, link.to));
												const currentInputVal = editingLinkLabels[edgeKey]?.value ?? link.label ?? "";
												return (
													<div className={styles.linkRow} data-mindmap-link-row={edgeKey} key={edgeKey}>
														<div className={styles.linkRowTop}>
															<span>
																{fromTitle} → {toTitle}
															</span>
															<IconButton
																aria-label={t("removeCrossLink")}
																data-mindmap-remove-link={edgeKey}
																onClick={() => {
																	setEditingLinkLabels((prev) => {
																		const { [edgeKey]: _drop, ...rest } = prev;
																		return rest;
																	});
																	const removed = removeCrossLink(doc, link.from, link.to);
																	if (removed) {
																		applyMutation(removed.document, removed.label);
																	}
																}}
																title={t("removeCrossLink")}
															>
																<DeleteIcon />
															</IconButton>
														</div>
														<Input
															aria-label={t("crossLinkLabel")}
															data-mindmap-existing-link-label={edgeKey}
															onBlur={() => commitPendingLinkLabel(link.from, link.to)}
															onKeyDown={(e) => {
																if (e.key === "Enter" && !keepDraft(e.nativeEvent)) {
																	e.preventDefault();
																	commitPendingLinkLabel(link.from, link.to);
																}
															}}
															onValueChange={(next) => {
																setEditingLinkLabels((prev) => ({
																	...prev,
																	[edgeKey]: {
																		from: link.from,
																		to: link.to,
																		value: next,
																	},
																}));
															}}
															placeholder={t("crossLinkLabel")}
															value={currentInputVal}
														/>
													</div>
												);
											})}
										</div>
									)}

									{writable
										? hiddenPendingLinkDrafts.map(([pairKey, draft]) => (
												<div
													className={styles.linkRow}
													data-mindmap-pending-link-draft={pairKey}
													key={pairKey}
												>
													<RowNote>
														{t(
															"pendingLinkDraftNote",
															describeNodeTitle(findNode(doc.root, draft.from)),
															describeNodeTitle(findNode(doc.root, draft.to)),
														)}
													</RowNote>
													<Button
														density="compact"
														data-mindmap-discard-link-draft={pairKey}
														hierarchy="secondary"
														onClick={() =>
															setPendingNewLinkDrafts((prev) => {
																const { [pairKey]: _drop, ...rest } = prev;
																return rest;
															})
														}
													>
														{t("discardLinkDraft")}
													</Button>
												</div>
											))
										: null}

									{writable ? (
										availableLinkTargets.length === 0 ? (
											<RowNote>{t("noLinkTargets")}</RowNote>
										) : (
											<>
												<Field.Root>
													<Field.Label>{t("crossLinkTarget")}</Field.Label>
													<select
														aria-label={t("crossLinkTarget")}
														className={styles.nativeSelect}
														data-mindmap-link-target-select=""
														onChange={(e) => setLinkTargetChoice(e.target.value)}
														value={linkTargetChoice}
													>
														{availableLinkTargets.map((entry) => (
															<option key={entry.node.id} value={entry.node.id}>
																{describeNodeTitle(entry.node)}
															</option>
														))}
													</select>
												</Field.Root>
												<Field.Root>
													<Field.Label>{t("crossLinkLabel")}</Field.Label>
													<Input
														data-mindmap-link-label-input=""
														onValueChange={(next) => {
															if (!selectedNodeId || !linkTargetChoice) return;
															const pKey = makeEdgeKey(selectedNodeId, linkTargetChoice);
															if (!next.trim()) {
																setPendingNewLinkDrafts((prev) => {
																	if (!(pKey in prev)) return prev;
																	const { [pKey]: _drop, ...rest } = prev;
																	return rest;
																});
															} else {
																setPendingNewLinkDrafts((prev) => ({
																	...prev,
																	[pKey]: {
																		from: selectedNodeId,
																		to: linkTargetChoice,
																		label: next,
																	},
																}));
															}
														}}
														placeholder={t("crossLinkLabel")}
														value={activePairNewLinkLabel}
													/>
												</Field.Root>
												<Button
													density="compact"
													data-mindmap-add-link=""
													disabled={!selectedNodeId || !linkTargetChoice}
													onClick={() => {
														if (!selectedNodeId || !linkTargetChoice) return;
														const pKey = makeEdgeKey(selectedNodeId, linkTargetChoice);
														const added = addCrossLink(
															doc,
															selectedNodeId,
															linkTargetChoice,
															activePairNewLinkLabel,
														);
														if (added && applyMutation(added.document, added.label)) {
															setPendingNewLinkDrafts((prev) => {
																if (!(pKey in prev)) return prev;
																const { [pKey]: _drop, ...rest } = prev;
																return rest;
															});
														}
													}}
												>
													{t("addCrossLink")}
												</Button>
											</>
										)
									) : null}
								</Popover.Popup>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>
				</div>

				{room.read ? (
					<MindmapLiveControls
						people={people}
						following={following}
						onFollow={(next) => {
							guided.navigated();
							setFollowing(next);
						}}
						activity={activity}
						activeChange={active?.id ?? null}
						canInspect={(entry) =>
							viewMatchesFile &&
							entry.revision === displayRevision &&
							affectedIds(entry).some((id) => layoutResult.nodeById.has(id))
						}
						onHighlight={inspectChange}
						guide={guide}
						describeTarget={(id) => {
							const node = findNode(doc.root, id);
							return node ? describeNodeTitle(node) : id;
						}}
						onDismissGuide={() => {
							setDismissedGuide(guideKey);
							guided.dismiss();
						}}
					/>
				) : null}
				{(guidedState.offer || guidedState.back) && viewMatchesFile ? (
					<Button
						density="compact"
						hierarchy="secondary"
						onClick={() => {
							if (guidedState.offer) void guided.show();
							else guided.back();
						}}
					>
						{guidedState.offer
							? t("showGuide", guidedState.offer.guide.by.name, guidedState.offer.guide.label ?? "")
							: t("backFromGuide")}
					</Button>
				) : null}
				{guidedState.offer && guidedState.back && viewMatchesFile ? (
					<Button density="compact" hierarchy="secondary" onClick={() => guided.back()}>
						{t("backFromGuide")}
					</Button>
				) : null}
				<div className={styles.toolbarSpacer} />

				<div className={styles.toolbarGroup}>
					<Popover.Root popup={exportPopup}>
						<Popover.Trigger
							render={
								<IconButton
									data-mindmap-export-trigger=""
									aria-label={t("exportMenu")}
									title={t("exportMenu")}
								/>
							}
						>
							<DownloadIcon />
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner align="end" side="bottom" sideOffset={4}>
								<Popover.Popup aria-label={t("exportMenu")} className={styles.popoverBody}>
									<Button density="compact" data-mindmap-export-svg="" onClick={handleExportSvg}>
										{t("exportSvg")}
									</Button>
									<Button
										density="compact"
										data-mindmap-export-png=""
										hierarchy="secondary"
										onClick={() => void handleExportPng()}
									>
										{t("exportPng")}
									</Button>
								</Popover.Popup>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>

					<IconButton
						aria-pressed={showSource}
						data-mindmap-source-toggle=""
						title={showSource ? t("hideSource") : t("toggleSource")}
						aria-label={showSource ? t("hideSource") : t("toggleSource")}
						onClick={() => setShowSource((s) => !s)}
					>
						<CodeIcon />
					</IconButton>
					{sendTarget ? (
						<SendToAgent {...share} target={sendTarget} />
					) : io.thing ? (
						<SendThingSnapshot {...share} session={session} />
					) : null}

					{onOpenInFiles ? (
						<IconButton
							aria-label={t("openInFiles")}
							title={t("openInFiles")}
							data-mindmap-open-files=""
							onClick={onOpenInFiles}
						>
							<OpenInNewIcon />
						</IconButton>
					) : null}
					<Popover.Root
						modal="trap-focus"
						popup={draftPopup({ ...shortcutPopup, onOpenChange: changeShortcutPopup })}
					>
						<Popover.Trigger
							render={<IconButton ref={shortcutTrigger} title={t("shortcuts")} aria-label={t("shortcuts")} />}
						>
							<KeyboardIcon />
						</Popover.Trigger>
						<ShortcutReference
							pane={paneRef}
							dataAttribute="data-mindmap-shortcuts"
							labels={{
								title: t("shortcuts"),
								close: t("shortcutClose"),
								action: t("shortcutAction"),
								shortcut: t("shortcutKey"),
								unassigned: t("shortcutUnassigned"),
								defaults: t("shortcutDefaults"),
							}}
							groups={shortcutGroups}
							footerAction={
								keySettings ? (
									<Link
										data-mindmap-shortcut-settings=""
										href={modalHref(
											MeModalRoute,
											meRoute.format({ kind: "section", name: keySettings.name }),
										)}
										onClick={(event) => {
											if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)
												shortcutPopup.onOpenChange(false);
										}}
									>
										{t("shortcutPreferences")}
									</Link>
								) : undefined
							}
							notes={[
								t("shortcutSettings"),
								t("shortcutFallbacks"),
								...(writable ? [t("shortcutPrimary")] : []),
							]}
						/>
					</Popover.Root>
				</div>
			</div>

			<output className={styles.liveAnnouncement} aria-atomic="true" data-mindmap-live-announcement="">
				{remoteAnnouncement ? <span key={remoteAnnouncement.revision}>{remoteAnnouncement.text}</span> : null}
			</output>
			{room.read ? <MindmapPresencePublisher read={room.read} tab={tabId} current={currentLook} /> : null}
			{!conflict && !saveError && (liveReadError || (liveFileChanged && isUnsaved && !isSaving)) ? (
				<div className={styles.banner} data-mindmap-live-change="">
					<output>
						{isUnsaved
							? remoteChange && remoteChange.actor.kind !== "external"
								? t("conflictUpdatedBy", remoteChange.actor.name)
								: t("liveDraftNotice")
							: t("liveFileNotice")}
					</output>
					<ReloadDiskControl
						confirmLabel={t("reloadConfirm")}
						label={t(io.thing ? "reloadThing" : "reloadDisk")}
						onConfirm={onReloadDisk}
						reloading={reloading}
						title={t("reloadTitle")}
						unsaved={isUnsaved}
						warning={t(io.thing ? "reloadThingWarning" : "reloadWarning")}
					/>
				</div>
			) : null}
			{conflict ? (
				<div className={styles.banner} data-mindmap-conflict={conflict.reason} role="alert">
					<span>
						{conflict.reason === "missing"
							? t("missingBanner")
							: conflict.reason === "busy"
								? t("busyBanner")
								: conflict.remoteValid === false
									? t("conflictMalformedBanner")
									: remoteChange?.revision === conflict.remoteRevision &&
											remoteChange?.actor.kind !== "external" &&
											remoteChange
										? t("conflictUpdatedBy", remoteChange.actor.name)
										: t(io.thing ? "conflictThing" : "conflictBanner")}
					</span>
					{!writable || saveError ? <RowNote>{saveError ?? t("liveWriteAccessLost")}</RowNote> : null}
					<div className={styles.bannerActions}>
						<ReloadDiskControl
							confirmLabel={t("reloadConfirm")}
							dataAttr
							label={t(io.thing ? "reloadThing" : "reloadDisk")}
							onConfirm={onReloadDisk}
							reloading={reloading}
							title={t("reloadTitle")}
							unsaved={isUnsaved}
							warning={t(io.thing ? "reloadThingWarning" : "reloadWarning")}
						/>
						{conflict.reason === "stale" && conflict.remoteRevision && conflict.remoteValid === true ? (
							<Button
								density="compact"
								data-mindmap-overwrite-disk=""
								disabled={!writable || reloading}
								hierarchy="secondary"
								onClick={() => void runSaveLoop(conflict.remoteRevision)}
								pending={isSaving}
							>
								{t(io.thing ? "overwriteThing" : "overwriteDisk")}
							</Button>
						) : conflict.reason === "busy" ? (
							<Button
								density="compact"
								data-mindmap-retry-save=""
								disabled={!writable || reloading}
								hierarchy="secondary"
								onClick={() => void runSaveLoop()}
								pending={isSaving}
							>
								{t("retrySave")}
							</Button>
						) : null}
						{onOpenInFiles ? (
							<Button density="compact" hierarchy="secondary" onClick={onOpenInFiles}>
								{t("openInFiles")}
							</Button>
						) : null}
					</div>
				</div>
			) : null}

			{saveError && !conflict ? (
				<div className={styles.banner} data-mindmap-save-refused="" role="alert">
					<span>
						{t("saveRefused")} ({saveError})
					</span>
					<div className={styles.bannerActions}>
						<Button
							density="compact"
							data-mindmap-retry-save=""
							disabled={!writable || reloading}
							onClick={() => void runSaveLoop()}
							pending={isSaving}
						>
							{t("retrySave")}
						</Button>
						<ReloadDiskControl
							confirmLabel={t("reloadConfirm")}
							label={t(io.thing ? "reloadThing" : "reloadDisk")}
							onConfirm={onReloadDisk}
							reloading={reloading}
							title={t("reloadTitle")}
							unsaved={isUnsaved}
							warning={t(io.thing ? "reloadThingWarning" : "reloadWarning")}
						/>
					</div>
				</div>
			) : null}

			<div className={styles.selection}>
				<IconButton
					title={t("toggleOverview")}
					aria-label={t("toggleOverview")}
					aria-pressed={!editingNodeId && overviewOpen}
					disabled={!!editingNodeId}
					onClick={() => setShowOverview(!overviewOpen)}
				>
					<VisibilityIcon />
				</IconButton>
				<NavigationHint label={fitLabel} keys={keys.branch}>
					<IconButton aria-label={fitLabel} onClick={fitBranch} disabled={actionsBlocked}>
						<OpenInFullIcon />
					</IconButton>
				</NavigationHint>
				{writable ? (
					<Popover.Root popup={movePopup}>
						<Popover.Trigger
							render={
								<IconButton
									aria-label={t("moveNode")}
									title={t("moveNode")}
									data-mindmap-move-trigger=""
									disabled={!selectedNodeId || selectedNodeId === doc.root.id || actionsBlocked}
								/>
							}
						>
							<MoveUpIcon />
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner align="start" side="bottom" sideOffset={4}>
								<Popover.Popup aria-label={t("moveNodeHeading")} className={styles.popoverBody}>
									<h4 className={styles.popoverHeading}>{t("moveNodeHeading")}</h4>
									{moveTargets.length === 0 ? (
										<RowNote>{t("noMoveTargets")}</RowNote>
									) : (
										<div className={styles.targetList}>
											{moveTargets.map((entry) => (
												<button
													className={styles.targetOption}
													data-mindmap-move-option={entry.node.id}
													key={entry.node.id}
													onClick={() => {
														if (!selectedNodeId) return;
														const moved = reparentNode(doc, selectedNodeId, entry.node.id);
														if (moved.ok) {
															movePopup.onOpenChange(false);
															applyMutation(moved.document, moved.label, selectedNodeId, true);
														}
													}}
													style={{
														paddingInlineStart: `${8 + entry.depth * 12}px`,
													}}
													type="button"
												>
													{describeNodeTitle(entry.node)}
												</button>
											))}
										</div>
									)}
								</Popover.Popup>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>
				) : null}
				<NodeFinder nodes={layoutResult.nodes} onPick={focusNode} disabled={actionsBlocked} />
				<Button
					hierarchy="tertiary"
					density="compact"
					className={styles.focusSelected}
					aria-label={t("focusSelected", title)}
					title={t("focusSelected", title)}
					onClick={() => focusNode(selected)}
					disabled={actionsBlocked}
				>
					<OpenInFullIcon />
					<span>{selection ? t("groupPrimary", selection.size, title) : title}</span>
				</Button>
				{statusText ? (
					<span
						className={styles.statusBadge}
						data-mindmap-status-badge=""
						data-tone={!writable ? "warning" : undefined}
					>
						{statusText}
					</span>
				) : null}
			</div>
			{!writable && !liveReadError && !fileUnavailable ? (
				<div className={styles.notice} data-mindmap-readonly-reason="access">
					{t(io.thing ? "accessThingReadonly" : "accessReadonly")}
				</div>
			) : null}
			<ErrorLine text={mutationError ?? exportError} />
			{!writable && editingNodeId !== null ? <RowNote>{t("liveWriteAccessLost")}</RowNote> : null}

			{contextLink?.map === io.key ? (
				<CrossLinkComposer
					anchor={nodeElementsRef.current.get(contextLink.source)}
					disabled={Boolean(contextLinkBlock)}
					error={contextLinkBlock ?? contextLinkError}
					label={contextLabel}
					onAdd={() => void addContextLink()}
					onCancel={closeContextLink}
					onLabel={(label) => {
						stopContextLinkCheck();
						setContextLabel(label);
					}}
					onTarget={(target) => {
						stopContextLinkCheck();
						setContextTarget(target);
					}}
					pending={checkingContextLink}
					popup={draftPopup({
						...contextLinkPopup,
						onOpenChange(open, details) {
							if (!open) {
								restoreContextLinkFocus.current =
									details?.event instanceof KeyboardEvent && details.event.key === "Escape";
								discardContextLinkOnClose.current = restoreContextLinkFocus.current;
								contextLinkCheck.current?.abort();
							}
							contextLinkPopup.onOpenChange(open, details);
						},
					})}
					source={contextLink.sourceTitle}
					target={contextTarget}
					targets={contextLinkTargets}
					viewport={viewportRef}
				/>
			) : null}

			<div className={styles.workspaceSplit} inert={shortcutPopup.open}>
				<div className={styles.stage}>
					<CanvasMenu
						disabled={!writable || actionsBlocked}
						layout={layoutResult}
						edit={startEditing}
						link={openContextLink}
						centre={focusNode}
						fit={() => navigate(() => glide(null))}
					>
						<div
							className={styles.canvasViewport}
							data-moving-group={
								dragOverlay?.translation && dragOverlay.translation.ids.size > 1
									? dragOverlay.translation.ids.size
									: undefined
							}
							data-creating-link={dragOverlay?.kind === "crosslink" ? "true" : undefined}
							data-mindmap-viewport=""
							tabIndex={-1}
							style={{
								backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
								backgroundPosition: `${transform.panX}px ${transform.panY}px`,
							}}
							data-moving={moving || undefined}
							onClickCapture={(e) => {
								if (ignoreDragClick.current && e.detail > 0) {
									ignoreDragClick.current = false;
									e.preventDefault();
									e.stopPropagation();
									return;
								}
								if (
									e.target === e.currentTarget &&
									e.detail > 0 &&
									!e.defaultPrevented &&
									shown &&
									!actionsBlocked &&
									!shortcutGestureActive() &&
									!shortcutPopup.open &&
									!movePopup.open &&
									!linksPopup.open &&
									!exportPopup.open &&
									!contextLinkPopup.open
								) {
									setKeyboardHighlightDismissed(true);
								}
							}}
							onPointerDownCapture={(e) => {
								if (e.pointerType === "touch") touchContacts.current.add(e.pointerId);
								ignoreDragClick.current = false;
								if (e.target === e.currentTarget && e.pointerType !== "touch" && !editingNodeId)
									e.currentTarget.focus({ preventScroll: true });
								tapSpace.current = null;
								stopMotion();
								setFollowing(null);
								guided.navigated();
							}}
							onPointerDown={handleViewportPointerDown}
							onPointerMove={(event) => {
								if (!viewMatchesFile || dragRef.current || event.pointerType !== "mouse") return;
								const rect = event.currentTarget.getBoundingClientRect();
								const x = (event.clientX - rect.left - transform.panX) / transform.zoom;
								const y = (event.clientY - rect.top - transform.panY) / transform.zoom;
								if (Math.abs(x) > 1_000_000 || Math.abs(y) > 1_000_000) return;
								const card =
									event.target instanceof Element ? event.target.closest<HTMLElement>("[data-node-id]") : null;
								const local = card?.dataset.nodeId;
								const nodeId = local ? ids.toWire.get(local) : undefined;
								const positioned = local ? layoutResult.nodeById.get(local) : undefined;
								const offsetX = positioned ? x - positioned.x : 0;
								const offsetY = positioned ? y - positioned.y : 0;
								room.pointAt(displayRevision, {
									x,
									y,
									...(nodeId && positioned && Math.abs(offsetX) <= 10_000 && Math.abs(offsetY) <= 10_000
										? { nodeId, offsetX, offsetY }
										: {}),
								});
							}}
							onPointerLeave={() => room.pointAt(displayRevision, null)}
							ref={viewportRef}
						>
							<svg aria-hidden="true" className={styles.connectorSvg} data-mindmap-svg="">
								<defs>
									<marker
										id={`${svgMarkerId}-arrow`}
										markerHeight="6"
										markerWidth="6"
										orient="auto"
										refX="8"
										refY="0"
										viewBox="0 -5 10 10"
									>
										<path className={styles.crossArrow} d="M0,-4.5L10,0L0,4.5" />
									</marker>
								</defs>
								<g
									data-mindmap-zoom-layer=""
									transform={`translate(${transform.panX}, ${transform.panY}) scale(${transform.zoom})`}
								>
									<g data-layer="tree-edges">
										{painted.treeEdges.map((edge) => (
											<path
												className={styles.treeEdge}
												d={edge.path}
												data-tree-edge={edge.key}
												key={edge.key}
											/>
										))}
									</g>
									<g data-layer="cross-links">
										{painted.crossLinks.map((link) => {
											const pillW = link.label ? Math.max(32, estimateTextLinePx(link.label) + 14) : 0;
											return (
												<g
													data-crosslink={link.key}
													data-live-highlight={highlightedEdges.has(link.key) ? "true" : undefined}
													key={link.key}
												>
													<path
														className={styles.crossEdge}
														d={link.path}
														markerEnd={`url(#${svgMarkerId}-arrow)`}
													/>
													{link.label ? (
														<>
															<rect
																className={styles.crossLabelPill}
																height="20"
																rx="10"
																width={pillW}
																x={link.labelX - pillW / 2}
																y={link.labelY - 15}
															/>
															<text
																className={styles.crossLabelText}
																textAnchor="middle"
																x={link.labelX}
																y={link.labelY}
															>
																{link.label}
															</text>
														</>
													) : null}
												</g>
											);
										})}
									</g>
									{dragOverlay?.translation?.guides.map(({ axis, at, from, to }) => (
										<line
											key={axis}
											data-snap-guide={axis}
											className={styles.snapGuide}
											x1={axis === "x" ? at : from}
											x2={axis === "x" ? at : to}
											y1={axis === "y" ? at : from}
											y2={axis === "y" ? at : to}
										/>
									))}
									{sourceNodeForLinkDrag && dragOverlay?.kind === "crosslink" ? (
										<line
											className={styles.linkPreview}
											data-mindmap-link-preview=""
											x1={sourceNodeForLinkDrag.x}
											x2={dragOverlay.x}
											y1={sourceNodeForLinkDrag.y}
											y2={dragOverlay.y}
										/>
									) : null}
								</g>
							</svg>

							<div
								aria-label={t("paneTitle")}
								className={styles.nodeLayer}
								role="tree"
								aria-multiselectable="true"
								style={{
									transform: `translate(${transform.panX}px, ${transform.panY}px) scale(${transform.zoom})`,
									...{ "--mm-inverse": Math.min(8, 1 / transform.zoom) },
								}}
							>
								{painted.nodes.map((item) => {
									const isSelected = selectedNodeId === item.id || !!selection?.has(item.id);
									const isEditing = (access?.writable ?? true) && editingNodeId === item.id;
									const isRoot = item.depth === 0;
									const hasChildren = item.node.children.length > 0;
									const isDropTarget = dragOverlay?.kind === "node" && dragOverlay.hoverTargetId === item.id;
									const isLinkTarget =
										dragOverlay?.kind === "crosslink" && dragOverlay.hoverTargetId === item.id;

									return (
										<div
											aria-expanded={hasChildren && !isRoot ? !item.node.collapsed : undefined}
											aria-label={describeNodeTitle(item.node)}
											aria-level={item.depth + 1}
											aria-selected={isSelected}
											className={styles.nodeCard}
											title={
												!isEditing && transform.zoom < GLANCE_ZOOM
													? item.lines.join(" ").slice(0, 256)
													: undefined
											}
											data-far={!isEditing && transform.zoom < GLANCE_ZOOM ? "" : undefined}
											data-drop-target={isDropTarget ? "true" : undefined}
											data-link-target={isLinkTarget ? "true" : undefined}
											data-live-highlight={highlightedNodes.has(item.id) ? "true" : undefined}
											data-node-id={item.id}
											data-readonly={!writable ? "true" : undefined}
											data-root={isRoot ? "true" : undefined}
											data-selected={isSelected ? "true" : undefined}
											key={item.id}
											onClick={(e) => {
												handleNodeBodyClick(e);
												if (e.shiftKey) return;
												const targetEl = e.target as HTMLElement | null;
												if (
													editingNodeId !== null ||
													reloading ||
													targetEl?.closest("textarea, input, button, a")
												) {
													return;
												}
												if (selection || selectedNodeIdRef.current !== item.id) {
													setSelectedNodeId(item.id);
													nodeElementsRef.current.get(item.id)?.focus({ preventScroll: true });
												}
											}}
											onDoubleClick={(e) => {
												const targetEl = e.target as HTMLElement | null;
												// Ignore double-clicks inside interactive controls or while any inline editor is active
												// so selecting a word inside `<textarea>` never resets the unsaved draft.
												if (editingNodeId !== null || targetEl?.closest("textarea, input, button, a")) {
													return;
												}
												e.stopPropagation();
												if (writable) startEditing(item.id);
											}}
											onFocus={(e) => {
												if (
													!restoringShortcutFocus.current &&
													!isEditing &&
													e.target.matches(":focus-visible")
												)
													revealFocus(e.currentTarget, e.target);
												if (e.target === e.currentTarget && selectedNodeIdRef.current !== item.id) {
													setSelectedNodeId(item.id);
												}
											}}
											onKeyDown={handleCanvasKeyDown}
											onPointerDown={(e) => handleNodePointerDown(e, item)}
											ref={(el) => {
												if (el) nodeElementsRef.current.set(item.id, el);
												else nodeElementsRef.current.delete(item.id);
											}}
											role="treeitem"
											style={{
												...(isEditing
													? editorPlacement(item, transform, viewportSize)
													: {
															left: item.x - item.width / 2,
															top: item.y - item.height / 2,
															width: item.width,
															minHeight: item.height,
														}),
											}}
											tabIndex={selectedNodeId === item.id ? 0 : -1}
										>
											{isEditing ? (
												<div className={styles.inlineEditorWrap}>
													<TextArea
														aria-label={t("nodeEditorLabel")}
														className={styles.inlineTextarea}
														style={{ maxHeight: Math.max(52, viewportSize.height - 80) }}
														data-node-editor={item.id}
														onCompositionEnd={() => {
															isComposingRef.current = false;
														}}
														onCompositionStart={() => {
															isComposingRef.current = true;
														}}
														onKeyDown={(e) => {
															if (reloading || isComposingRef.current || keepDraft(e.nativeEvent))
																return;
															if (e.key === "Escape") {
																e.preventDefault();
																e.stopPropagation();
																cancelInlineEdit();
															} else if (e.key === "Enter" && !e.shiftKey) {
																e.preventDefault();
																e.stopPropagation();
																commitInlineEdit();
															}
														}}
														onValueChange={(next) => {
															if (!reloading) setEditingDraft(next);
														}}
														readOnly={reloading || !writable}
														ref={inlineTextareaRef}
														value={editingDraft}
													/>
													<div className={styles.inlineEditorActions}>
														<Button
															density="compact"
															disabled={reloading}
															hierarchy="secondary"
															onClick={(e) => {
																e.stopPropagation();
																cancelInlineEdit();
															}}
														>
															{t("cancelEdit")}
														</Button>
														<Button
															density="compact"
															data-node-editor-apply=""
															disabled={reloading || !writable}
															onClick={(e) => {
																e.stopPropagation();
																commitInlineEdit();
															}}
														>
															{t("applyEdit")}
														</Button>
													</div>
												</div>
											) : (
												<>
													<div className={styles.nodeBody}>
														{transform.zoom < GLANCE_ZOOM ? (
															<span className={styles.farLabel} aria-hidden="true">
																{item.lines.join(" ")}
															</span>
														) : null}
														<CompactMarkdown text={item.node.text} />
													</div>
													{hasChildren && !isRoot ? (
														<button
															aria-label={item.node.collapsed ? t("expandBranch") : t("collapseBranch")}
															className={styles.collapseButton}
															data-node-collapse={item.id}
															disabled={actionsBlocked}
															onClick={(e) => {
																e.stopPropagation();
																handleToggleCollapsed(item.id, false);
															}}
															title={item.node.collapsed ? t("expandBranch") : t("collapseBranch")}
															type="button"
														>
															{item.node.collapsed ? `+${item.hiddenChildCount}` : "−"}
														</button>
													) : null}
												</>
											)}
										</div>
									);
								})}
							</div>
							{room.read ? (
								<MindmapLiveOverlay
									visible={viewMatchesFile}
									read={room.read}
									myTab={tabId}
									toLocal={ids.toLocal}
									revision={displayRevision}
									layout={layoutResult}
									transform={transform}
									guide={guide}
								/>
							) : null}
						</div>
					</CanvasMenu>
					{marquee && <div className={styles.marquee} style={marquee} />}
					<div className={styles.overview} ref={overviewRef} data-mindmap-zoom-controls="">
						{overviewVisible ? (
							<OverviewMap
								grid
								marks={mapMarks}
								visible={viewOf(cameraOf(transform), viewportSize)}
								label={t("overviewLabel")}
								instructions={t("overviewInstructions")}
								onCentre={(point) => {
									setFollowing(null);
									guided.navigated();
									setTransform(
										transformOf({
											x: point.x - viewportSize.width / (2 * transform.zoom),
											y: point.y - viewportSize.height / (2 * transform.zoom),
											zoom: transform.zoom,
										}),
									);
								}}
							/>
						) : null}
						<ZoomStrip
							value={formatZoomPercent(transform.zoom)}
							labels={{
								group: t("zoomControls"),
								zoomIn: t("zoomIn"),
								zoomOut: t("zoomOut"),
								fit: t("fitShort"),
								fitLabel: t("zoomFit"),

								reset: t("zoomReset"),
							}}
							canZoomIn={transform.zoom < MAX_ZOOM}
							canZoomOut={transform.zoom > MIN_ZOOM}
							onStep={(direction) =>
								navigate(() => handleZoomStep(direction === 1 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR))
							}
							onReset={() => navigate(() => handleZoomStep(null))}
							onFit={() => navigate(() => glide(null))}
							grid={{
								keys: {
									in: keys.zoomIn,
									out: keys.zoomOut,
									reset: keys.reset,
									fit: keys.fit,
								},
								actions: (
									<>
										{writable && (
											<NavigationHint label={t("tidy")} keys={keys.tidy}>
												<IconButton
													aria-label={t("tidy")}
													aria-description={t("resetPositions")}
													data-mindmap-reset-positions=""
													disabled={actionsBlocked}
													onClick={tidy}
												>
													<AutoAwesomeIcon />
												</IconButton>
											</NavigationHint>
										)}
										<NavigationHint label={foldLabel} keys={keys.foldAll}>
											<IconButton
												aria-label={foldLabel}
												aria-pressed={folded}
												disabled={actionsBlocked || !branches.length}
												onClick={foldAll}
											>
												<svg
													fill="none"
													stroke="currentColor"
													strokeWidth="2"
													width="20"
													height="20"
													viewBox="0 0 24 24"
													aria-hidden="true"
												>
													<path d={folded ? "M4 13v7h7M20 11V4h-7" : "M4 13h7v7M20 11h-7V4"} />
												</svg>
											</IconButton>
										</NavigationHint>
									</>
								),
							}}
						/>
					</div>
					<div className={styles.dock} ref={toolsRef} data-mindmap-tools="" data-readonly={!writable || undefined}>
						<NavigationHint label={t("select")} keys={keys.select}>
							<IconButton
								density="default"
								aria-label={t("select")}
								aria-pressed={!moving}
								onClick={() => setHand(false)}
							>
								<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
									<path d="M5 3l14 8.2-6.1 1.5L9.6 19z" />
								</svg>
							</IconButton>
						</NavigationHint>
						<NavigationHint label={t("hand")} keys={keys.hand}>
							<IconButton
								density="default"
								aria-label={t("hand")}
								aria-pressed={moving}
								onClick={() => setHand(true)}
							>
								<svg
									width="18"
									height="18"
									viewBox="0 0 24 24"
									stroke="currentColor"
									fill="none"
									strokeWidth="2"
									aria-hidden="true"
								>
									<path d="M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5" />
								</svg>
							</IconButton>
						</NavigationHint>
						{writable ? (
							<>
								<span className={styles.divider} />
								<span className={styles.split}>
									<NavigationHint label={t("addChild")} keys={keys.child}>
										<Button
											hierarchy="primary"
											iconStart={<AddIcon />}
											aria-label={t("addChild")}
											data-mindmap-add-child=""
											disabled={!selectedNodeId || actionsBlocked}
											onClick={() => handleAddChild(true)}
										>
											{t("node")}
										</Button>
									</NavigationHint>
									<NavigationHint label={t("addSibling")} keys={keys.sibling}>
										<Button
											hierarchy="primary"
											aria-label={t("addSibling")}
											data-mindmap-add-sibling=""
											disabled={!selectedNodeId || selectedNodeId === doc.root.id || actionsBlocked}
											onClick={() => handleAddSibling(true)}
										>
											<SubdirectoryArrowRightIcon />
										</Button>
									</NavigationHint>
								</span>
								<NavigationHint label={t("undo")} keys={keys.undo}>
									<IconButton
										density="default"
										aria-label={t("undo")}
										data-mindmap-undo=""
										disabled={history.undoStack.length === 0 || actionsBlocked}
										onClick={handleUndo}
										ref={undoBtnRef}
									>
										<UndoIcon />
									</IconButton>
								</NavigationHint>
								<NavigationHint label={t("redo")} keys={keys.redo}>
									<IconButton
										density="default"
										aria-label={t("redo")}
										data-mindmap-redo=""
										disabled={history.redoStack.length === 0 || actionsBlocked}
										onClick={handleRedo}
										ref={redoBtnRef}
									>
										<RedoIcon />
									</IconButton>
								</NavigationHint>
								<NavigationHint label={t("editNode")} keys={keys.edit}>
									<IconButton
										density="default"
										aria-label={t("editNode")}
										data-mindmap-edit-node=""
										disabled={!selectedNodeId || actionsBlocked}
										onClick={() => selectedNodeId && startEditing(selectedNodeId)}
									>
										<EditIcon />
									</IconButton>
								</NavigationHint>
								<NavigationHint label={t("deleteNode")} keys={keys.remove}>
									<IconButton
										density="default"
										aria-label={t("deleteNode")}
										data-mindmap-delete-node=""
										disabled={!selectedNodeId || selectedNodeId === doc.root.id || actionsBlocked}
										onClick={() => handleDeleteSelected(true)}
									>
										<DeleteIcon />
									</IconButton>
								</NavigationHint>
							</>
						) : null}
					</div>
				</div>
				{showSource ? (
					<pre className={styles.sourceDrawer} data-mindmap-source="" data-selectable="">
						{serializedYaml}
					</pre>
				) : null}
			</div>
		</div>
	);
}
