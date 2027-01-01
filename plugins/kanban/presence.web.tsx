import { Button } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	callerKeyOf,
	uuidv7,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Popover, useHeld, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGuidedNavigation } from "../../shared/guided-navigation/guide-bar.tsx";
import { PresenceCursor } from "../../shared/presence-cursor/presence-cursor.tsx";
import {
	assignRevisionIds,
	type BoardChangeItem,
	type KanbanBoardDocument,
	KanbanBoardFeed,
	type KanbanLook,
	type KanbanSpot,
	type KanbanSyncResult,
	type KanbanViewer,
	messages,
	type SemanticAnchor,
} from "./contract.ts";
import styles from "./kanban.module.css";

const attrs = {
	lane: "data-kanban-lane",
	card: "data-kanban-card-item",
	archive: "data-kanban-archived-card",
} as const;
const selector = Object.values(attrs)
	.map((a) => `[${a}]`)
	.join(",");
type Kind = keyof typeof attrs;
type Item = { kind: Kind; id: string; local: string };
export function boardItems(doc: KanbanBoardDocument, revision: string) {
	const assigned = assignRevisionIds(doc, revision);
	const byId = new Map<string, Item>(),
		byLocal = new Map<string, Item>();
	const put = (kind: Kind, local: string, id: string) => {
		const item = { kind, local, id };
		byId.set(id, item);
		byLocal.set(local, item);
	};
	doc.lanes.forEach((lane, i) => {
		const copy = assigned.lanes[i]!;
		put("lane", lane.id, copy.id);
		lane.cards.forEach((card, j) => void put("card", card.id, copy.cards[j]!.id));
	});
	doc.archive.forEach((card, i) => void put("archive", card.id, assigned.archive[i]!.id));
	return { byId, byLocal, assigned };
}
export type Items = ReturnType<typeof boardItems>;
function localItem(el: Element | null | undefined, items: Items | undefined) {
	const target = el?.closest(selector);
	for (const a of Object.values(attrs)) {
		const id = target?.getAttribute(a);
		if (id) return items?.byLocal.get(id);
	}
	return undefined;
}
export function locate(root: HTMLElement | null, id: string | null | undefined, items: Items | undefined) {
	const item = id && items?.byId.get(id);
	return item ? root?.querySelector<HTMLElement>(`[${attrs[item.kind]}="${CSS.escape(item.local)}"]`) : undefined;
}
const peerKey = (view: KanbanViewer) =>
	view.by.kind === "agent" ? callerKeyOf(view.by) : `${callerKeyOf(view.by)}/${view.tab}`;
type Look = Pick<KanbanLook, "cursor" | "focusTargetId" | "editingTargetId">;
const NOTHING = [] as const;
export const NO_PEERS: readonly KanbanViewer[] = [];

const samePresence = (a: KanbanSyncResult | undefined, b: KanbanSyncResult) => {
	if (
		!a ||
		a.revision !== b.revision ||
		a.writable !== b.writable ||
		a.activity[0]?.seq !== b.activity[0]?.seq ||
		a.activity[0]?.at !== b.activity[0]?.at ||
		a.here.length !== b.here.length
	)
		return false;
	return a.here.every((v, i) => {
		const w = b.here[i];
		return (
			w &&
			peerKey(v) === peerKey(w) &&
			v.tab === w.tab &&
			v.guideId === w.guideId &&
			v.name === w.name &&
			v.focusTargetId === w.focusTargetId &&
			v.editingTargetId === w.editingTargetId &&
			v.cursor?.targetId === w.cursor?.targetId &&
			v.cursor?.rx === w.cursor?.rx &&
			v.cursor?.ry === w.cursor?.ry &&
			v.revision === w.revision &&
			JSON.stringify(v.highlights) === JSON.stringify(w.highlights) &&
			JSON.stringify(v.callouts) === JSON.stringify(w.callouts)
		);
	});
};

export type BoardPresence = {
	readonly sync: (look: KanbanLook, ctx: Context) => Promise<KanbanSyncResult>;
	readonly leave: (params: { tab: string }, ctx: Context) => Promise<unknown>;
};

export function useBoardPresence(
	scope: (KanbanSpot & { workspace: WorkspaceId }) | undefined,
	shown: boolean,
	revision: string | undefined,
	look: () => Look,
	onSync: (
		state: KanbanSyncResult | undefined,
		context: ReturnType<typeof withAbortSignal>,
		error?: unknown,
	) => Promise<void>,
	thingClient?: BoardPresence,
) {
	const { workspace, machine, path } = scope ?? {};
	const hold = useHeld(
		KanbanBoardFeed,
		shown && workspace && machine && path ? { workspace, machine, path } : undefined,
		NOTHING,
	);
	const client = thingClient ?? (hold.kind === "ready" ? hold.held.plain : undefined);
	const capture = useRef({ revision, look, onSync });
	capture.current = { revision, look, onSync };
	const tabRef = useRef<string>(undefined);
	const [state, setState] = useState<KanbanSyncResult>();
	const established = useRef(false);
	useEffect(() => {
		if (!client || !shown) {
			setState(undefined);
			if (shown && established.current) void capture.current.onSync(undefined, BACKGROUND_CONTEXT);
			return;
		}
		const tab = uuidv7();
		tabRef.current = tab;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		async function tick() {
			const context = withAbortSignal(
				AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
				BACKGROUND_CONTEXT,
			);
			const { revision, look } = capture.current;
			try {
				if (revision && client) {
					const next = await client.sync({ tab, revision, ...look() }, context);
					if (controller.signal.aborted) return;
					established.current = true;
					// Do not rerender every board card for a heartbeat or this tab's own cursor.
					const shared = { ...next, here: next.here.filter((v) => v.tab !== tab) };
					setState((old) => (samePresence(old, shared) ? old : shared));
					await capture.current.onSync(next, context);
				}
			} catch (error) {
				if (!controller.signal.aborted) {
					setState(undefined);
					await capture.current.onSync(undefined, context, error);
				}
			} finally {
				if (!controller.signal.aborted) timer = setTimeout(() => void tick(), 500);
			}
		}
		void tick();
		return () => {
			clearTimeout(timer);
			controller.abort();
			void client.leave({ tab }, BACKGROUND_CONTEXT).catch(() => {});
		};
	}, [client, shown]);
	return { state, tab: tabRef.current };
}
export function presenceLook(
	root: HTMLElement | null,
	items: Items | undefined,
	point: { x: number; y: number } | null,
	openId: string | undefined,
): Look {
	let cursor: SemanticAnchor | null = null;
	const doc = root?.ownerDocument;
	const focus = localItem(root?.contains(doc?.activeElement ?? null) ? doc?.activeElement : null, items);
	const editingTargetId = openId ? (items?.byLocal.get(openId)?.id ?? null) : null;
	if (point && root) {
		const el = doc?.elementFromPoint(point.x, point.y);
		const item = el && root.contains(el) ? localItem(el, items) : undefined;
		const target = item && locate(root, item.id, items);
		if (item && target) {
			const r = target.getBoundingClientRect();
			const clamp = (n: number) => Math.max(0, Math.min(1, n));
			if (r.width && r.height)
				cursor = {
					kind: item.kind,
					targetId: item.id,
					rx: clamp((point.x - r.left) / r.width),
					ry: clamp((point.y - r.top) / r.height),
				};
		}
	}
	return { cursor, focusTargetId: focus?.id ?? null, editingTargetId };
}
function changeId(items: Items | undefined, item: BoardChangeItem) {
	const lane = item.laneIndex;
	if (lane === undefined || item.kind.endsWith("_deleted")) return undefined;
	if (lane === -1) return item.cardIndex === undefined ? undefined : items?.assigned.archive[item.cardIndex]?.id;
	const row = items?.assigned.lanes[lane];
	return item.cardIndex === undefined ? row?.id : row?.cards[item.cardIndex]?.id;
}
export function Activity({
	state,
	items,
	revision,
	onLocate,
}: {
	state: KanbanSyncResult;
	items: Items | undefined;
	revision: string;
	onLocate: (id: string) => void;
}) {
	const { t } = useMessages(messages),
		popup = usePopup();
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger render={<Button hierarchy="tertiary" density="compact" data-kanban-activity="" />}>
				{t("activityButton", state.activity.length)}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="end" sideOffset={4}>
					<Popover.Popup className={styles.activity} aria-label={t("activityAria")}>
						{state.activity.length === 0 ? (
							<p>{t("activityEmpty")}</p>
						) : (
							<ol>
								{state.activity.map((entry) => (
									<li key={entry.seq}>
										<strong>{entry.actorName ?? t("externalSourceLabel")}</strong>
										<span> · {entry.summary}</span>
										{entry.items.length > 0 ? (
											<ul>
												{entry.items.map((item, i) => {
													const id =
														entry === state.activity[0] &&
														entry.revision === revision &&
														state.revision === revision
															? changeId(items, item)
															: undefined;
													return (
														<li key={`${i}:${item.kind}`}>
															<span>
																{item.kind.replaceAll("_", " ")}: {item.titleExcerpt ?? item.laneTitle}
															</span>
															{id ? (
																<Button
																	density="compact"
																	hierarchy="tertiary"
																	aria-label={t(
																		"jumpToChangeAria",
																		item.titleExcerpt ?? item.laneTitle ?? item.kind,
																	)}
																	onClick={() => {
																		popup.onOpenChange(false);
																		onLocate(id);
																	}}
																>
																	{t("locateChange")}
																</Button>
															) : null}
															{item.beforeExcerpt ? <del>{item.beforeExcerpt}</del> : null}
															{item.afterExcerpt ? <ins>{item.afterExcerpt}</ins> : null}
														</li>
													);
												})}
											</ul>
										) : null}
									</li>
								))}
							</ol>
						)}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

export function PeerOverlay({
	root,
	items,
	views,
	tab,
	scope,
	revision,
	editing,
	onLocate,
	pulse,
	manualNavigation,
	dismissedGuide,
	onDismissGuide,
}: {
	root: RefObject<HTMLDivElement | null>;
	items: Items | undefined;
	views: readonly KanbanViewer[];
	tab: string | undefined;
	scope: string;
	revision: string;
	editing: boolean;
	onLocate: (id: string) => void;
	pulse?: number | undefined;
	manualNavigation: number;
	dismissedGuide: string | undefined;
	onDismissGuide: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const [following, setFollowing] = useState<string>();
	const sequence = useRef(0);
	const scrollers = () => {
		const lanes = root.current?.querySelector<HTMLElement>("[data-kanban-lanes]");
		return lanes ? [lanes, ...lanes.querySelectorAll<HTMLElement>(`[data-kanban-lane] .${styles.laneCards}`)] : [];
	};
	const { navigation: jumps, state: jumpState } = useGuidedNavigation({
		scope: () => scope,
		revision: () => revision,
		resolve: (id: string) => (items?.byId.has(id) ? id : undefined),
		capture: () => ({
			revision,
			locations: scrollers().map((el) => ({ el, left: el.scrollLeft, top: el.scrollTop })),
		}),
		reveal: onLocate,
		restore: ({ revision: original, locations }) => {
			if (revision !== original || !root.current || !locations.some(({ el }) => root.current?.contains(el)))
				return false;
			for (const { el, left, top } of locations) {
				if (root.current.contains(el)) el.scrollTo({ left, top, behavior: "instant" });
			}
			return true;
		},
		isEditing: () => editing,
	});
	const past = useRef({ scope, revision });
	useLayoutEffect(() => {
		if (past.current.scope === scope && past.current.revision === revision) return;
		past.current = { scope, revision };
		jumps.reset();
	}, [jumps, scope, revision]);

	const peers = useMemo(() => {
		const active = new Map<string, KanbanViewer>();
		for (const view of views) {
			if (view.tab === tab || view.revision !== revision || (view.guideId && view.guideId === dismissedGuide))
				continue;
			const key = peerKey(view);
			// One Follow target per agent across guidance and commit. Prefer explicit guidance.
			if (active.get(key)?.tab !== "guide") active.set(key, view);
		}
		return [...active.values()];
	}, [views, tab, revision, dismissedGuide]);
	const last = useRef("");
	const overlay = useRef<HTMLDivElement>(null);
	const [positions, setPositions] = useState<
		{ peer: KanbanViewer; x: number; y: number; bounds: { width: number; height: number } }[]
	>([]);
	useLayoutEffect(() => {
		const frame = overlay.current,
			scope = root.current;
		if (!frame || !scope) return;
		let tick = 0;
		function paint() {
			cancelAnimationFrame(tick);
			tick = requestAnimationFrame(() => {
				const rect = frame!.getBoundingClientRect();
				const next: typeof positions = [];
				for (const peer of peers) {
					const point = peer.cursor,
						el = locate(scope, point?.targetId, items);
					if (point && el) {
						const target = el.getBoundingClientRect();
						next.push({
							peer,
							x: target.left - rect.left + target.width * point.rx,
							y: target.top - rect.top + target.height * point.ry,
							bounds: { width: rect.width, height: rect.height },
						});
					}
				}
				setPositions(next);
			});
		}
		paint();
		scope.addEventListener("scroll", paint, true);
		const observer = new ResizeObserver(paint);
		observer.observe(frame);
		return () => {
			scope.removeEventListener("scroll", paint, true);
			observer.disconnect();
			cancelAnimationFrame(tick);
		};
	}, [root, items, peers]);
	useEffect(() => {
		const scope = root.current;
		if (!scope) return;
		function stop(event: Event) {
			// Tab is navigation from anywhere in the editor, including the Follow button.
			const tabbing = event instanceof KeyboardEvent && event.key === "Tab";
			if (!tabbing && (!(event.target instanceof Element) || !event.target.closest("[data-kanban-viewport]")))
				return;
			if (
				event instanceof KeyboardEvent &&
				!/^(?:Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Escape|Tab)$/.test(event.key)
			)
				return;
			jumps.navigated();
			last.current = "";
			setFollowing(undefined);
		}
		scope.addEventListener("wheel", stop, { capture: true, passive: true });
		scope.addEventListener("pointerdown", stop, true);
		scope.addEventListener("keydown", stop, true);
		return () => {
			scope.removeEventListener("wheel", stop, true);
			scope.removeEventListener("pointerdown", stop, true);
			scope.removeEventListener("keydown", stop, true);
		};
	}, [root, jumps]);
	const navigation = useRef(manualNavigation);
	const peer = peers.find((v) => peerKey(v) === following);
	const followId = peer?.focusTargetId ?? peer?.cursor?.targetId;
	useEffect(() => {
		if (navigation.current !== manualNavigation) {
			jumps.navigated();
			navigation.current = manualNavigation;
			last.current = "";
			setFollowing(undefined);
			return;
		}
		if (!peer || editing) {
			last.current = "";
			return;
		}
		if (followId && last.current !== followId) {
			last.current = followId;
			onLocate(followId);
		}
	}, [peer, followId, onLocate, manualNavigation, jumps, editing]);
	const activeGuide = peers.findLast((view) => view.by.kind === "agent" && view.tab === "guide");
	useLayoutEffect(() => {
		const marked = (activeGuide?.highlights ?? []).flatMap((id) => {
			const el = locate(root.current, id, items);
			return el ? [el] : [];
		});
		marked.forEach((el) => {
			el.dataset.kanbanGuided = "";
		});
		return () =>
			marked.forEach((el) => {
				delete el.dataset.kanbanGuided;
			});
	});
	return (
		<>
			{peers.length > 0 ? (
				<section className={styles.peers} aria-label={t("viewersLabel")}>
					{peers.map((v) => {
						const key = peerKey(v);
						const name = v.name || t("agentLabel");
						return (
							<Button
								key={key}
								density="compact"
								hierarchy={following === key ? "secondary" : "tertiary"}
								aria-pressed={following === key}
								aria-label={t(following === key ? "followingPeerAria" : "followPeerAria", name)}
								onClick={() => {
									last.current = "";
									setFollowing((current) => (current === key ? undefined : key));
								}}
							>
								{v.editingTargetId ? t("peerEditingBadge", name) : name}
							</Button>
						);
					})}
				</section>
			) : null}
			{activeGuide ? (
				<section className={styles.callouts} aria-label={t("guideLabel")}>
					<Button
						density="compact"
						hierarchy="tertiary"
						aria-label={t("dismissGuidance")}
						onClick={() => {
							if (activeGuide.guideId) onDismissGuide(activeGuide.guideId);
							if (following === peerKey(activeGuide)) setFollowing(undefined);
							root.current?.querySelector<HTMLElement>('[data-kanban-mode="board"]')?.focus();
						}}
					>
						{t("dismissGuidance")}
					</Button>
					{activeGuide.callouts?.map(({ targetId, text }, i) => (
						<Button
							key={`${i}:${targetId}`}
							density="compact"
							hierarchy="tertiary"
							onClick={() => {
								setFollowing(undefined);
								const seq = ++sequence.current;
								const offered = jumps.receive({
									id: String(seq),
									scope,
									revision,
									anchor: targetId,
									by: { key: peerKey(activeGuide), name: activeGuide.name || t("agentLabel"), kind: "agent" },
									at: seq,
									seq,
								});
								if (offered === "offered") void jumps.show();
							}}
						>
							{text}
						</Button>
					))}
				</section>
			) : null}
			{jumpState.back && (
				<div className={styles.callouts}>
					<Button
						density="compact"
						hierarchy="tertiary"
						onClick={() => {
							setFollowing(undefined);
							jumps.back();
							root.current?.querySelector<HTMLElement>('[data-kanban-mode="board"]')?.focus();
						}}
					>
						{t("backToBoardPosition")}
					</Button>
				</div>
			)}
			<div ref={overlay} className={styles.cursorOverlay} aria-hidden="true">
				{positions
					.filter(({ peer }) =>
						peers.some(
							(v) =>
								peerKey(v) === peerKey(peer) &&
								v.revision === peer.revision &&
								v.tab === peer.tab &&
								v.guideId === peer.guideId,
						),
					)
					.map(({ peer, x, y, bounds }) => (
						<PresenceCursor
							key={peerKey(peer)}
							identity={peerKey(peer)}
							name={peer.name || t("agentLabel")}
							x={x}
							y={y}
							bounds={bounds}
							glide
							shape={peer.by.kind === "agent" ? "arrow" : "dot"}
							{...(pulse !== undefined && peer.tab === "commit" ? { pulseKey: pulse } : {})}
						/>
					))}
			</div>
		</>
	);
}
