// Interactive `.kanban.md` board editor (`~side/rcarmo.kanban.pane`):
// - Freezes `{ workspace, machine, path }` with each opened snapshot (independent of live conversation folder shifts)
// - Guards saves with SHA-256 revisions, transitions cleanly to read-only if `Use` is revoked, and keeps reload errors visible
// - Supports grip-initiated HTML5 drag-and-drop (before/after slot positioning) AND keyboard card movement
// - Guards open inline forms against silent replacement and restores focus to initiating controls on Escape / Cancel / Apply
// - Checks live source access via `SendToAgent` `guard` right before sending

import {
	Button,
	Checkbox,
	Chip,
	EmptyState,
	Field,
	IconButton,
	Input,
	Link,
	SegmentedControl,
	Stack,
	TextArea,
} from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	lastName,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	AddIcon,
	ArchiveIcon,
	CodeIcon,
	CommandScope,
	ConfirmPopover,
	DescriptionIcon,
	ErrorLine,
	type Held,
	KeyboardIcon,
	LinkIcon,
	Menu,
	MoreHorizIcon,
	NotAvailable,
	Popover,
	RefreshIcon,
	RowNote,
	UnarchiveIcon,
	useCommandTakes,
	useHeld,
	useMessages,
	usePopup,
	useRegistry,
	ViewColumn2Icon,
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
	type FocusEvent,
	type FormEvent,
	type KeyboardEvent,
	type MutableRefObject,
	type ReactNode,
	type RefObject,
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
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { ShortcutReference } from "../../shared/shortcut-reference/shortcut-reference.tsx";
import { ThingEditorPicker } from "../../shared/thing-editor/picker.web.tsx";
import { SendThingSnapshot } from "../../shared/thing-editor/send.web.tsx";
import { isThingSpot } from "../../shared/thing-editor/target.ts";
import {
	useWorkspaceMachinePicker,
	WorkspaceMachinePicker,
} from "../../shared/workspace-finder/machine-picker.web.tsx";
import { WorkspacePathFinder } from "../../shared/workspace-finder/path-typeahead.tsx";
import {
	addCard,
	addLane,
	archiveCard,
	type CardInlineToken,
	canDeleteLane,
	deleteCard,
	deleteLane,
	extractCardBoardLinks,
	type KanbanBoardDocument,
	type KanbanBoardId,
	KanbanBoardKind,
	type KanbanBoardSnapshot,
	type KanbanCard,
	type KanbanLane,
	KanbanService,
	type KanbanSpot,
	messages,
	moveCard,
	moveLane,
	parseKanbanMarkdown,
	renameLane,
	restoreArchivedCard,
	type SaveBoardResult,
	serializeKanbanMarkdown,
	toggleCardChecked,
	tokenizeCardInline,
	updateCardTitle,
} from "./contract.ts";
import { KanbanPane, type KanbanPaneSpot, kanbanPaneKey, kanbanPaneRoute } from "./contract.web.ts";
import styles from "./kanban.module.css";
import { useNavigationKeys, useNavigationReference } from "./navigation-keys.ts";
import {
	Activity,
	type BoardPresence,
	boardItems,
	locate,
	NO_PEERS,
	PeerOverlay,
	presenceLook,
	useBoardPresence,
} from "./presence.web.tsx";
import type { KanbanThingSurface } from "./thing.web.tsx";

const EMPTY_READ = [] as const;
type KanbanClient = Held<typeof KanbanService, typeof EMPTY_READ>["plain"];

type ViewMode = "board" | "source";

interface LoadedBoardState {
	readonly epoch: number;
	readonly workspace: WorkspaceId;
	readonly snapshot: BoardSnapshot;
	readonly key: string;
	readonly initialBoard: KanbanBoardDocument;
}

interface ConflictState {
	readonly remoteRevision: string;
	readonly remoteMtimeMs: number;
	readonly remoteContent?: string;
}

interface DragCardState {
	readonly cardId: string;
	readonly fromLaneId: string;
	readonly fromIndex: number;
}

interface VerifiedRouteTarget {
	readonly workspace: WorkspaceId;
	readonly routeMachine: MachineId;
	readonly routePath: string;
	readonly resolved: KanbanSpot;
}

type BoardFocusZone =
	| { readonly kind: "form" }
	| { readonly kind: "card"; readonly laneId: string; readonly cardId: string }
	| { readonly kind: "lane"; readonly laneId: string }
	| { readonly kind: "archive"; readonly cardId: string }
	| { readonly kind: "surface"; readonly laneId?: string | undefined };

const NO_TEXT_INPUTS: ReadonlySet<string> = new Set([
	"button",
	"checkbox",
	"color",
	"file",
	"image",
	"radio",
	"range",
	"reset",
	"submit",
]);

function isTextFieldTarget(element: Element | null): boolean {
	if (!element) return false;
	if (element.tagName === "TEXTAREA" || element.tagName === "SELECT") return true;
	if (element.tagName === "INPUT") return !NO_TEXT_INPUTS.has(element.getAttribute("type") ?? "text");
	return (
		element.closest(
			'[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]',
		) !== null
	);
}

function classifyFocusTarget(target: Element | null, root: HTMLElement | null): BoardFocusZone | undefined {
	if (!target || !root || !root.contains(target)) return undefined;
	if (
		isTextFieldTarget(target) ||
		target.closest(
			"[data-kanban-card-edit], [data-kanban-add-card-form], [data-kanban-add-lane-form], [data-kanban-lane-rename]",
		)
	) {
		return { kind: "form" };
	}
	const laneEl = target.closest<HTMLElement>("[data-kanban-lane]");
	if (target.matches("[data-kanban-card]") && laneEl?.dataset.kanbanLane) {
		return {
			kind: "card",
			laneId: laneEl.dataset.kanbanLane,
			cardId: (target as HTMLElement).dataset.kanbanCard!,
		};
	}
	if (target.matches("[data-kanban-lane-focus]")) {
		return { kind: "lane", laneId: (target as HTMLElement).dataset.kanbanLaneFocus! };
	}
	if (target.matches("[data-kanban-archive-item]")) {
		return { kind: "archive", cardId: (target as HTMLElement).dataset.kanbanArchiveItem! };
	}
	return { kind: "surface", laneId: laneEl?.dataset.kanbanLane };
}

function isUsableFocusElement(node: HTMLElement | null | undefined, root: HTMLElement | null): node is HTMLElement {
	if (!node || !node.isConnected || !root || !root.contains(node)) return false;
	if (node.closest("[hidden],[inert]")) return false;
	if ("disabled" in node && Boolean((node as HTMLButtonElement).disabled)) return false;
	return node.getAttribute("aria-disabled") !== "true";
}

function holdEscapeCancel(element: HTMLElement | null, nativeEvent: globalThis.KeyboardEvent): void {
	const win = element?.ownerDocument.defaultView;
	if (win) holdDismissedEscape(win, nativeEvent);
}

function findCardInBoard(
	board: KanbanBoardDocument,
	cardId: string,
): {
	readonly lane: KanbanLane;
	readonly laneIndex: number;
	readonly card: KanbanCard;
	readonly cardIndex: number;
} | null {
	for (let laneIndex = 0; laneIndex < board.lanes.length; laneIndex += 1) {
		const lane = board.lanes[laneIndex]!;
		const cardIndex = lane.cards.findIndex((candidate) => candidate.id === cardId);
		if (cardIndex !== -1) {
			return { lane, laneIndex, card: lane.cards[cardIndex]!, cardIndex };
		}
	}
	return null;
}

function cardSummary(title: string): string {
	const first = (title.split("\n")[0] ?? "").trim();
	if (!first) return "card";
	return first.length > 48 ? `${first.slice(0, 47)}…` : first;
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function isForbiddenError(err: unknown): boolean {
	return Boolean(err && typeof err === "object" && (err as { code?: unknown }).code === "forbidden");
}

function splitLinesWithOffsets(title: string): Array<{ readonly offset: number; readonly line: string }> {
	const raw = title.split("\n");
	const entries: Array<{ readonly offset: number; readonly line: string }> = [];
	let cursor = 0;
	for (const line of raw) {
		entries.push({ offset: cursor, line });
		cursor += line.length + 1;
	}
	return entries;
}

function renderInlineTokens(
	tokens: readonly CardInlineToken[],
	onBoardLink: (target: string) => void,
	openBoardAria: (label: string) => string,
): ReactNode[] {
	return tokens.map((tok): ReactNode => {
		switch (tok.kind) {
			case "text":
				return tok.text;
			case "code":
				return (
					<code className={styles.inlineCode} key={tok.offset}>
						{tok.text}
					</code>
				);
			case "strong":
				return <strong key={tok.offset}>{renderInlineTokens(tok.children, onBoardLink, openBoardAria)}</strong>;
			case "em":
				return <em key={tok.offset}>{renderInlineTokens(tok.children, onBoardLink, openBoardAria)}</em>;
			case "del":
				return <del key={tok.offset}>{renderInlineTokens(tok.children, onBoardLink, openBoardAria)}</del>;
			case "boardLink":
				return (
					<button
						aria-label={openBoardAria(tok.label)}
						className={styles.boardLink}
						data-kanban-link={tok.target}
						key={tok.offset}
						onClick={(event) => {
							event.stopPropagation();
							onBoardLink(tok.target);
						}}
						type="button"
					>
						<LinkIcon aria-hidden="true" size={13} />
						<span>{tok.label}</span>
					</button>
				);
			case "externalLink":
				return (
					<a
						className={styles.externalLink}
						href={tok.href}
						key={tok.offset}
						rel="noopener noreferrer"
						target="_blank"
					>
						{tok.label}
					</a>
				);
			default:
				return null;
		}
	});
}

function CardTitleContent({
	title,
	checked,
	onBoardLink,
	openBoardAria,
}: {
	readonly title: string;
	readonly checked: boolean;
	readonly onBoardLink: (target: string) => void;
	readonly openBoardAria: (label: string) => string;
}) {
	const entries = useMemo(() => splitLinesWithOffsets(title), [title]);
	return (
		<div className={`${styles.cardBody}${checked ? ` ${styles.cardBodyCompleted}` : ""}`}>
			{entries.map((entry) =>
				entry.line.length === 0 ? (
					<div className={styles.cardBlankLine} key={entry.offset} />
				) : (
					<p className={styles.cardLine} key={entry.offset}>
						{renderInlineTokens(tokenizeCardInline(entry.line, 0, entry.offset), onBoardLink, openBoardAria)}
					</p>
				),
			)}
		</div>
	);
}

type CardMenuAction =
	| { readonly kind: "edit" }
	| { readonly kind: "moveUp" }
	| { readonly kind: "moveDown" }
	| { readonly kind: "moveToLane"; readonly laneId: string }
	| { readonly kind: "archive" }
	| { readonly kind: "delete" };

interface KanbanCardItemProps {
	readonly card: KanbanCard;
	readonly cardIndex: number;
	readonly lane: KanbanLane;
	readonly allLanes: readonly KanbanLane[];
	readonly canEdit: boolean;
	readonly canMutate: boolean;
	readonly selected: boolean;
	readonly editingDraft: string | undefined;
	readonly onSelect: () => void;
	readonly onStartEdit: () => void;
	readonly onChangeEditDraft: (next: string) => void;
	readonly onApplyEdit: () => void;
	readonly onCancelEdit: () => void;
	readonly onToggleChecked: () => void;
	readonly onMoveCard: (toLaneId: string, toIndex?: number, keepFocus?: boolean, movedCardId?: string) => void;
	readonly onArchiveCard: () => void;
	readonly onDeleteCard: () => void;
	readonly onBoardLink: (target: string) => void;
	readonly dragStateRef: MutableRefObject<DragCardState | null>;
	readonly dragCancelSeq: number;
}

function KanbanCardItem({
	card,
	cardIndex,
	lane,
	allLanes,
	canEdit,
	canMutate,
	selected,
	editingDraft,
	onSelect,
	onStartEdit,
	onChangeEditDraft,
	onApplyEdit,
	onCancelEdit,
	onToggleChecked,
	onMoveCard,
	onArchiveCard,
	onDeleteCard,
	onBoardLink,
	dragStateRef,
	dragCancelSeq,
}: KanbanCardItemProps) {
	const { t } = useMessages(messages);
	const isEditing = editingDraft !== undefined;
	const summary = cardSummary(card.title);
	const slotRef = useRef<HTMLDivElement>(null);
	const gripButtonRef = useRef<HTMLButtonElement>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const pendingMenuAction = useRef<CardMenuAction | undefined>(undefined);
	const [dragging, setDragging] = useState(false);
	const [dropEdge, setDropEdge] = useState<"before" | "after" | null>(null);

	useLayoutEffect(() => {
		if (dragCancelSeq === 0) return;
		setDragging(false);
		setDropEdge(null);
	}, [dragCancelSeq]);

	const dropCallbacksRef = useRef({
		canMutate,
		isEditing,
		cardId: card.id,
		laneId: lane.id,
		cardIndex,
		onMoveCard,
	});
	dropCallbacksRef.current = {
		canMutate,
		isEditing,
		cardId: card.id,
		laneId: lane.id,
		cardIndex,
		onMoveCard,
	};

	useEffect(() => {
		if (isEditing && textareaRef.current) {
			textareaRef.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
			textareaRef.current.focus();
			const end = textareaRef.current.value.length;
			textareaRef.current.setSelectionRange(end, end);
		}
	}, [isEditing]);

	// Attach native HTML5 dragstart/dragend on the card grip button only, and dragover/drop on the slot.
	useEffect(() => {
		const gripEl = gripButtonRef.current;
		const slotEl = slotRef.current;
		if (!gripEl || !slotEl) return;

		const onDragStart = (event: globalThis.DragEvent) => {
			const curr = dropCallbacksRef.current;
			if (!curr.canMutate || curr.isEditing) {
				event.preventDefault();
				return;
			}
			dragStateRef.current = {
				cardId: curr.cardId,
				fromLaneId: curr.laneId,
				fromIndex: curr.cardIndex,
			};
			if (event.dataTransfer) {
				event.dataTransfer.effectAllowed = "move";
				event.dataTransfer.setData("text/plain", curr.cardId);
			}
			setDragging(true);
		};

		const onDragEnd = () => {
			dragStateRef.current = null;
			setDragging(false);
			setDropEdge(null);
		};

		const onDragOver = (event: globalThis.DragEvent) => {
			const curr = dropCallbacksRef.current;
			const drag = dragStateRef.current;
			if (!curr.canMutate || !drag || curr.isEditing || drag.cardId === curr.cardId) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.dataTransfer) {
				event.dataTransfer.dropEffect = "move";
			}
			const rect = slotEl.getBoundingClientRect();
			setDropEdge(event.clientY >= rect.top + rect.height / 2 ? "after" : "before");
		};

		const onDragLeave = (event: globalThis.DragEvent) => {
			const related = event.relatedTarget as Node | null;
			if (related && slotEl.contains(related)) return;
			setDropEdge(null);
		};

		const onDrop = (event: globalThis.DragEvent) => {
			const curr = dropCallbacksRef.current;
			const drag = dragStateRef.current;
			if (!curr.canMutate || !drag || curr.isEditing) return;
			event.preventDefault();
			event.stopPropagation();
			setDropEdge(null);
			if (drag.cardId === curr.cardId && drag.fromLaneId === curr.laneId) {
				dragStateRef.current = null;
				return;
			}
			const rect = slotEl.getBoundingClientRect();
			const after = event.clientY >= rect.top + rect.height / 2;
			dragStateRef.current = null;

			if (drag.fromLaneId === curr.laneId) {
				const rawSlot = curr.cardIndex + (after ? 1 : 0);
				const adjusted = rawSlot > drag.fromIndex ? rawSlot - 1 : rawSlot;
				curr.onMoveCard(curr.laneId, adjusted, false, drag.cardId);
			} else {
				curr.onMoveCard(curr.laneId, curr.cardIndex + (after ? 1 : 0), false, drag.cardId);
			}
		};

		gripEl.addEventListener("dragstart", onDragStart);
		gripEl.addEventListener("dragend", onDragEnd);
		slotEl.addEventListener("dragover", onDragOver);
		slotEl.addEventListener("dragleave", onDragLeave);
		slotEl.addEventListener("drop", onDrop);
		return () => {
			gripEl.removeEventListener("dragstart", onDragStart);
			gripEl.removeEventListener("dragend", onDragEnd);
			slotEl.removeEventListener("dragover", onDragOver);
			slotEl.removeEventListener("dragleave", onDragLeave);
			slotEl.removeEventListener("drop", onDrop);
		};
	}, [dragStateRef]);

	const otherLanes = allLanes.filter((item) => item.id !== lane.id);

	const runMenuAction = (action: CardMenuAction) => {
		switch (action.kind) {
			case "edit":
				onStartEdit();
				break;
			case "moveUp":
				onMoveCard(lane.id, cardIndex - 1, true, card.id);
				break;
			case "moveDown":
				onMoveCard(lane.id, cardIndex + 1, true, card.id);
				break;
			case "moveToLane":
				onMoveCard(action.laneId, undefined, true, card.id);
				break;
			case "archive":
				onArchiveCard();
				break;
			case "delete":
				onDeleteCard();
				break;
		}
	};

	const slotClass =
		dropEdge === "before"
			? `${styles.cardSlot} ${styles.cardSlotDropBefore}`
			: dropEdge === "after"
				? `${styles.cardSlot} ${styles.cardSlotDropAfter}`
				: styles.cardSlot;

	const cardClass = [styles.card, selected ? styles.cardSelected : "", dragging ? styles.cardDragging : ""]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			className={slotClass}
			data-kanban-card-slot={card.id}
			data-kanban-drop-edge={dropEdge ?? undefined}
			ref={slotRef}
		>
			<article
				aria-label={summary}
				className={cardClass}
				data-kanban-card-item={card.id}
				data-kanban-checked={card.checked ? "true" : "false"}
				onFocusCapture={() => {
					if (!isEditing) onSelect();
				}}
			>
				<button
					aria-label={t("selectCardAria", summary)}
					aria-pressed={selected}
					className={`${styles.cardGrip}${canMutate ? "" : ` ${styles.cardGripReadOnly}`}`}
					data-kanban-card={card.id}
					draggable={canMutate && !isEditing}
					onClick={onSelect}
					ref={gripButtonRef}
					type="button"
				>
					<svg aria-hidden="true" fill="currentColor" height="12" viewBox="0 0 12 12" width="12">
						<circle cx="4" cy="2.5" r="1" />
						<circle cx="8" cy="2.5" r="1" />
						<circle cx="4" cy="6" r="1" />
						<circle cx="8" cy="6" r="1" />
						<circle cx="4" cy="9.5" r="1" />
						<circle cx="8" cy="9.5" r="1" />
					</svg>
				</button>

				<div className={styles.cardCheckWrap}>
					<Checkbox.Root
						aria-label={t("toggleCardAria", summary, card.checked)}
						checked={card.checked}
						data-kanban-checkbox={card.id}
						disabled={!canMutate}
						onCheckedChange={() => onToggleChecked()}
					>
						<Checkbox.Indicator />
					</Checkbox.Root>
				</div>

				{isEditing ? (
					<form
						className={styles.inlineForm}
						data-kanban-card-edit={card.id}
						onSubmit={(event: FormEvent) => {
							event.preventDefault();
							if (!canEdit) return;
							onApplyEdit();
						}}
					>
						<Field.Root disabled={!canEdit}>
							<Field.Label>{t("cardTextLabel")}</Field.Label>
							<TextArea
								data-kanban-card-textarea={card.id}
								disabled={!canEdit}
								onKeyDown={(event) => {
									if (!canEdit || keepDraft(event.nativeEvent)) return;
									if (event.key === "Enter" && !event.shiftKey) {
										event.preventDefault();
										onApplyEdit();
									} else if (event.key === "Escape") {
										event.preventDefault();
										holdEscapeCancel(event.currentTarget, event.nativeEvent);
										onCancelEdit();
									}
								}}
								onValueChange={(next) => {
									if (!canEdit) return;
									onChangeEditDraft(next);
								}}
								ref={textareaRef}
								rows={Math.max(2, Math.min(6, editingDraft.split("\n").length))}
								value={editingDraft}
							/>
						</Field.Root>
						<div className={styles.inlineFormActions}>
							<Button density="compact" disabled={!canEdit || !editingDraft.trim()} type="submit">
								{t("saveCardEdit")}
							</Button>
							<Button
								density="compact"
								disabled={!canEdit}
								hierarchy="secondary"
								onClick={() => {
									if (!canEdit) return;
									onCancelEdit();
								}}
								type="button"
							>
								{t("cancelEdit")}
							</Button>
						</div>
					</form>
				) : (
					<CardTitleContent
						checked={card.checked}
						onBoardLink={onBoardLink}
						openBoardAria={(label) => t("openBoardLinkAria", label)}
						title={card.title}
					/>
				)}

				{canEdit && !isEditing ? (
					<Menu.Root
						onOpenChangeComplete={(open) => {
							if (open || !pendingMenuAction.current) return;
							const next = pendingMenuAction.current;
							pendingMenuAction.current = undefined;
							runMenuAction(next);
						}}
					>
						<Menu.Trigger
							render={
								<IconButton
									aria-label={t("cardActionsAria", summary)}
									data-kanban-card-menu={card.id}
									density="compact"
									disabled={!canMutate}
								/>
							}
						>
							<MoreHorizIcon />
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner align="end" sideOffset={4}>
								<Menu.Popup>
									<Menu.Item
										onClick={() => {
											pendingMenuAction.current = { kind: "edit" };
										}}
									>
										{t("editCardMenu")}
									</Menu.Item>
									<Menu.Item
										disabled={cardIndex === 0}
										onClick={() => {
											pendingMenuAction.current = { kind: "moveUp" };
										}}
									>
										{t("moveCardUp")}
									</Menu.Item>
									<Menu.Item
										disabled={cardIndex >= lane.cards.length - 1}
										onClick={() => {
											pendingMenuAction.current = { kind: "moveDown" };
										}}
									>
										{t("moveCardDown")}
									</Menu.Item>
									{otherLanes.map((dest) => (
										<Menu.Item
											key={dest.id}
											onClick={() => {
												pendingMenuAction.current = { kind: "moveToLane", laneId: dest.id };
											}}
										>
											{t("moveToLane", dest.title)}
										</Menu.Item>
									))}
									<Menu.Item
										onClick={() => {
											pendingMenuAction.current = { kind: "archive" };
										}}
									>
										{t("archiveCardMenu")}
									</Menu.Item>
									<Menu.Item
										onClick={() => {
											pendingMenuAction.current = { kind: "delete" };
										}}
									>
										{t("deleteCardMenu")}
									</Menu.Item>
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				) : null}
			</article>
		</div>
	);
}

type LaneMenuAction =
	| { readonly kind: "rename" }
	| { readonly kind: "moveLeft" }
	| { readonly kind: "moveRight" }
	| { readonly kind: "deleteEmpty" }
	| { readonly kind: "deleteConfirm" };

interface KanbanLaneColumnProps {
	readonly lane: KanbanLane;
	readonly laneIndex: number;
	readonly board: KanbanBoardDocument;
	readonly canEdit: boolean;
	readonly canMutate: boolean;
	readonly laneDeletable: boolean;
	readonly laneSelected: boolean;
	readonly selectedCard: { readonly laneId: string; readonly cardId: string } | null;
	readonly editingCard: { readonly laneId: string; readonly cardId: string; readonly draft: string } | null;
	readonly addingCardDraft: string | undefined;
	readonly renamingDraft: string | undefined;
	readonly confirmDeleteOpen: boolean;
	readonly dragStateRef: MutableRefObject<DragCardState | null>;
	readonly dragCancelSeq: number;
	readonly onSelectLane: () => void;
	readonly onStartRename: (fromMenu?: boolean) => void;
	readonly onChangeRename: (next: string) => void;
	readonly onApplyRename: () => void;
	readonly onCancelRename: () => void;
	readonly onMoveLane: (toIndex: number, fromMenu?: boolean) => void;
	readonly onRequestDeleteLane: (requireConfirm: boolean) => void;
	readonly onConfirmDeleteLane: () => void;
	readonly onStartAddCard: () => void;
	readonly onChangeAddCard: (next: string) => void;
	readonly onConfirmAddCard: () => void;
	readonly onCancelAddCard: () => void;
	readonly onSelectCard: (cardId: string) => void;
	readonly onStartEditCard: (card: KanbanCard) => void;
	readonly onChangeEditCard: (cardId: string, next: string) => void;
	readonly onApplyEditCard: (cardId: string) => void;
	readonly onCancelEditCard: (cardId: string) => void;
	readonly onToggleCard: (cardId: string) => void;
	readonly onMoveCard: (
		fromLaneId: string,
		cardId: string,
		toLaneId: string,
		toIndex?: number,
		keepFocus?: boolean,
	) => void;
	readonly onArchiveCard: (cardId: string, cardIndex: number) => void;
	readonly onDeleteCard: (cardId: string, cardIndex: number) => void;
	readonly onBoardLink: (target: string) => void;
}

function KanbanLaneColumn({
	lane,
	laneIndex,
	board,
	canEdit,
	canMutate,
	laneDeletable,
	laneSelected,
	selectedCard,
	editingCard,
	addingCardDraft,
	renamingDraft,
	confirmDeleteOpen,
	dragStateRef,
	dragCancelSeq,
	onSelectLane,
	onStartRename,
	onChangeRename,
	onApplyRename,
	onCancelRename,
	onMoveLane,
	onRequestDeleteLane,
	onConfirmDeleteLane,
	onStartAddCard,
	onChangeAddCard,
	onConfirmAddCard,
	onCancelAddCard,
	onSelectCard,
	onStartEditCard,
	onChangeEditCard,
	onApplyEditCard,
	onCancelEditCard,
	onToggleCard,
	onMoveCard,
	onArchiveCard,
	onDeleteCard,
	onBoardLink,
}: KanbanLaneColumnProps) {
	const { t } = useMessages(messages);
	const laneRef = useRef<HTMLElement>(null);
	const renameInputRef = useRef<HTMLInputElement>(null);
	const addCardInputRef = useRef<HTMLTextAreaElement>(null);
	const pendingLaneMenu = useRef<LaneMenuAction | undefined>(undefined);
	const [dropActive, setDropActive] = useState(false);

	useLayoutEffect(() => {
		if (dragCancelSeq === 0) return;
		setDropActive(false);
	}, [dragCancelSeq]);

	const isRenaming = renamingDraft !== undefined;
	const isAddingCard = addingCardDraft !== undefined;

	useEffect(() => {
		if (isRenaming && renameInputRef.current) {
			renameInputRef.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
			renameInputRef.current.focus();
			renameInputRef.current.select();
		}
	}, [isRenaming]);

	useEffect(() => {
		if (isAddingCard && addCardInputRef.current) {
			addCardInputRef.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
			addCardInputRef.current.focus();
		}
	}, [isAddingCard]);

	const dropRef = useRef({ canMutate, laneId: lane.id, onMoveCard });
	dropRef.current = { canMutate, laneId: lane.id, onMoveCard };

	useEffect(() => {
		const el = laneRef.current;
		if (!el) return;

		const onDragOver = (event: globalThis.DragEvent) => {
			if (!dropRef.current.canMutate || !dragStateRef.current) return;
			event.preventDefault();
			if (event.dataTransfer) {
				event.dataTransfer.dropEffect = "move";
			}
			setDropActive(true);
		};

		const onDragLeave = (event: globalThis.DragEvent) => {
			const related = event.relatedTarget as Node | null;
			if (related && el.contains(related)) return;
			setDropActive(false);
		};

		const onDrop = (event: globalThis.DragEvent) => {
			const drag = dragStateRef.current;
			setDropActive(false);
			if (!dropRef.current.canMutate || !drag) return;
			event.preventDefault();
			dragStateRef.current = null;
			dropRef.current.onMoveCard(drag.fromLaneId, drag.cardId, dropRef.current.laneId, undefined, false);
		};

		el.addEventListener("dragover", onDragOver);
		el.addEventListener("dragleave", onDragLeave);
		el.addEventListener("drop", onDrop);
		return () => {
			el.removeEventListener("dragover", onDragOver);
			el.removeEventListener("dragleave", onDragLeave);
			el.removeEventListener("drop", onDrop);
		};
	}, [dragStateRef]);

	const runLaneMenu = (act: LaneMenuAction) => {
		switch (act.kind) {
			case "rename":
				onStartRename(true);
				break;
			case "moveLeft":
				onMoveLane(laneIndex - 1, true);
				break;
			case "moveRight":
				onMoveLane(laneIndex + 1, true);
				break;
			case "deleteEmpty":
				onRequestDeleteLane(false);
				break;
			case "deleteConfirm":
				onRequestDeleteLane(true);
				break;
		}
	};

	const laneClass = [styles.lane, dropActive ? styles.laneDropActive : "", laneSelected ? styles.laneSelected : ""]
		.filter(Boolean)
		.join(" ");

	return (
		<section
			aria-label={lane.title}
			className={laneClass}
			data-kanban-lane={lane.id}
			data-kanban-lane-title={lane.title}
			ref={laneRef}
		>
			<header className={styles.laneHeader}>
				{isRenaming ? (
					<form
						className={styles.inlineForm}
						data-kanban-lane-rename={lane.id}
						onSubmit={(event) => {
							event.preventDefault();
							if (!canEdit) return;
							onApplyRename();
						}}
					>
						<Field.Root disabled={!canEdit}>
							<Field.Label>{t("laneTitleLabel")}</Field.Label>
							<Input
								aria-label={t("renameLaneAria", lane.title)}
								disabled={!canEdit}
								onKeyDown={(event) => {
									if (!canEdit || keepDraft(event.nativeEvent)) return;
									if (event.key === "Enter") {
										event.preventDefault();
										onApplyRename();
									} else if (event.key === "Escape") {
										event.preventDefault();
										holdEscapeCancel(event.currentTarget, event.nativeEvent);
										onCancelRename();
									}
								}}
								onValueChange={(next) => {
									if (!canEdit) return;
									onChangeRename(next);
								}}
								ref={renameInputRef}
								value={renamingDraft}
							/>
						</Field.Root>
						<div className={styles.inlineFormActions}>
							<Button density="compact" disabled={!canEdit || !renamingDraft.trim()} type="submit">
								{t("saveCardEdit")}
							</Button>
							<Button
								density="compact"
								disabled={!canEdit}
								hierarchy="secondary"
								onClick={() => {
									if (!canEdit) return;
									onCancelRename();
								}}
								type="button"
							>
								{t("cancelEdit")}
							</Button>
						</div>
					</form>
				) : (
					<>
						<div className={styles.laneTitleGroup}>
							<h3 className={styles.laneTitleHeading}>
								<button
									aria-label={t("selectLaneAria", lane.title, lane.cards.length)}
									aria-pressed={laneSelected}
									className={styles.laneTitleButton}
									data-kanban-lane-focus={lane.id}
									onClick={onSelectLane}
									type="button"
								>
									<span className={styles.laneTitle}>{lane.title}</span>
								</button>
							</h3>
						</div>

						<Stack align="center" className={styles.laneActions} direction="row" gap="xxSmall">
							{canEdit && confirmDeleteOpen && laneDeletable && canMutate ? (
								<ConfirmPopover
									act={t("deleteLaneConfirmAct")}
									onConfirm={async () => onConfirmDeleteLane()}
									text={t("deleteLaneConfirmText", lane.title, lane.cards.length)}
									title={t("deleteLaneConfirmTitle")}
									trigger={
										<Button data-kanban-confirm-delete-lane={lane.id} density="compact" hierarchy="secondary">
											{t("deleteLaneConfirmAct")}
										</Button>
									}
								/>
							) : null}
							<span aria-hidden="true" className={styles.laneCount}>
								{lane.cards.length}
							</span>
							{canEdit ? (
								<Menu.Root
									onOpenChangeComplete={(open) => {
										if (open || !pendingLaneMenu.current) return;
										const act = pendingLaneMenu.current;
										pendingLaneMenu.current = undefined;
										runLaneMenu(act);
									}}
								>
									<Menu.Trigger
										render={
											<IconButton
												aria-label={t("laneActionsAria", lane.title)}
												data-kanban-lane-menu={lane.id}
												density="compact"
												disabled={!canMutate}
											/>
										}
									>
										<MoreHorizIcon />
									</Menu.Trigger>
									<Menu.Portal>
										<Menu.Positioner align="end" sideOffset={4}>
											<Menu.Popup>
												<Menu.Item
													onClick={() => {
														pendingLaneMenu.current = { kind: "rename" };
													}}
												>
													{t("renameLaneMenu")}
												</Menu.Item>
												<Menu.Item
													disabled={laneIndex === 0}
													onClick={() => {
														pendingLaneMenu.current = { kind: "moveLeft" };
													}}
												>
													{t("moveLaneLeft")}
												</Menu.Item>
												<Menu.Item
													disabled={laneIndex >= board.lanes.length - 1}
													onClick={() => {
														pendingLaneMenu.current = { kind: "moveRight" };
													}}
												>
													{t("moveLaneRight")}
												</Menu.Item>
												<Menu.Item
													disabled={!laneDeletable}
													onClick={() => {
														if (!laneDeletable) return;
														pendingLaneMenu.current =
															lane.cards.length === 0
																? { kind: "deleteEmpty" }
																: { kind: "deleteConfirm" };
													}}
												>
													{t("deleteLaneMenu")}
												</Menu.Item>
											</Menu.Popup>
										</Menu.Positioner>
									</Menu.Portal>
								</Menu.Root>
							) : null}
						</Stack>
					</>
				)}
			</header>

			<div className={styles.laneCards}>
				{lane.cards.length === 0 && !isAddingCard ? <p className={styles.laneEmpty}>{t("emptyLane")}</p> : null}
				{lane.cards.map((card, cardIndex) => (
					<KanbanCardItem
						allLanes={board.lanes}
						canEdit={canEdit}
						canMutate={canMutate}
						card={card}
						cardIndex={cardIndex}
						dragCancelSeq={dragCancelSeq}
						dragStateRef={dragStateRef}
						editingDraft={
							editingCard?.laneId === lane.id && editingCard.cardId === card.id ? editingCard.draft : undefined
						}
						key={card.id}
						lane={lane}
						onApplyEdit={() => onApplyEditCard(card.id)}
						onArchiveCard={() => onArchiveCard(card.id, cardIndex)}
						onBoardLink={onBoardLink}
						onCancelEdit={() => onCancelEditCard(card.id)}
						onChangeEditDraft={(next) => onChangeEditCard(card.id, next)}
						onDeleteCard={() => onDeleteCard(card.id, cardIndex)}
						onMoveCard={(toLaneId, toIndex, keepFocus, movedCardId) =>
							onMoveCard(
								movedCardId && movedCardId !== card.id
									? (dragStateRef.current?.fromLaneId ??
											board.lanes.find((l) => l.cards.some((c) => c.id === movedCardId))?.id ??
											lane.id)
									: lane.id,
								movedCardId ?? card.id,
								toLaneId,
								toIndex,
								keepFocus,
							)
						}
						onSelect={() => onSelectCard(card.id)}
						onStartEdit={() => onStartEditCard(card)}
						onToggleChecked={() => onToggleCard(card.id)}
						selected={selectedCard?.laneId === lane.id && selectedCard.cardId === card.id}
					/>
				))}

				{isAddingCard ? (
					<form
						className={styles.inlineForm}
						data-kanban-add-card-form={lane.id}
						onSubmit={(event) => {
							event.preventDefault();
							if (!canEdit) return;
							onConfirmAddCard();
						}}
					>
						<Field.Root disabled={!canEdit}>
							<Field.Label>{t("cardTextLabel")}</Field.Label>
							<TextArea
								data-kanban-new-card-input={lane.id}
								disabled={!canEdit}
								onKeyDown={(event) => {
									if (!canEdit || keepDraft(event.nativeEvent)) return;
									if (event.key === "Enter" && !event.shiftKey) {
										event.preventDefault();
										onConfirmAddCard();
									} else if (event.key === "Escape") {
										event.preventDefault();
										holdEscapeCancel(event.currentTarget, event.nativeEvent);
										onCancelAddCard();
									}
								}}
								onValueChange={(next) => {
									if (!canEdit) return;
									onChangeAddCard(next);
								}}
								placeholder={t("cardTextPlaceholder")}
								ref={addCardInputRef}
								rows={2}
								value={addingCardDraft}
							/>
						</Field.Root>
						<div className={styles.inlineFormActions}>
							<Button density="compact" disabled={!canEdit || !addingCardDraft.trim()} type="submit">
								{t("confirmAddCard")}
							</Button>
							<Button
								density="compact"
								disabled={!canEdit}
								hierarchy="secondary"
								onClick={() => {
									if (!canEdit) return;
									onCancelAddCard();
								}}
								type="button"
							>
								{t("cancelEdit")}
							</Button>
						</div>
					</form>
				) : null}
			</div>

			{canEdit && !isAddingCard ? (
				<footer className={styles.laneFooter}>
					<Button
						aria-label={t("addCardAria", lane.title)}
						data-kanban-add-card={lane.id}
						density="compact"
						disabled={!canMutate}
						hierarchy="tertiary"
						iconStart={<AddIcon />}
						onClick={onStartAddCard}
					>
						{t("addCardButton")}
					</Button>
				</footer>
			) : null}
		</section>
	);
}

export interface NavigationSlot {
	readonly isCurrent: () => boolean;
	readonly signal: AbortSignal;
	readonly cancel: () => void;
	readonly finish: () => void;
}

export interface KanbanBoardEditorProps {
	readonly workspace: WorkspaceId;
	readonly target: KanbanSpot;
	readonly client: KanbanClient;
	readonly paneRef?: RefObject<HTMLElement | null> | undefined;
	readonly sendTarget?: SendTarget | undefined;
	readonly closeKey?: string | undefined;
	readonly onGuardChange?: ((guard: (() => boolean) | undefined) => void) | undefined;
	readonly beginNavigation?: ((showLoading?: boolean) => NavigationSlot) | undefined;
	readonly onOpenBoard: (spot: KanbanSpot) => void;
}

const AUTOSAVE_DEBOUNCE_MS = 1_000;

type BoardSnapshot = Pick<KanbanBoardSnapshot, "content" | "revision" | "mtimeMs" | "size" | "writable">;
export type BoardEditorIO = {
	readonly key: string;
	readonly label: string;
	readonly file?: (KanbanSpot & { client: KanbanClient }) | undefined;
	readonly thing?: KanbanBoardId | undefined;
	readonly read: (ctx: Context) => Promise<BoardSnapshot>;
	readonly save: (content: string, revision: string, ctx: Context) => Promise<SaveBoardResult>;
	readonly presence?: BoardPresence | undefined;
};

type EditorSurfaceProps = Omit<KanbanBoardEditorProps, "target" | "client" | "onOpenBoard"> & {
	readonly io: BoardEditorIO;
	readonly access?: { readonly readable: boolean; readonly writable: boolean };
	readonly onOpenBoard?: KanbanBoardEditorProps["onOpenBoard"];
	readonly session?: SessionId | undefined;
	readonly onPreviewChange?: ((open: boolean) => void) | undefined;
};

export function KanbanBoardEditor({ target, client, workspace, ...props }: KanbanBoardEditorProps) {
	const { machine, path } = target;
	const io = useMemo<BoardEditorIO>(
		() => ({
			key: JSON.stringify([machine, path]),
			label: path,
			file: { machine, path, client },
			read: async (ctx) => {
				const snap = await client.openBoard({ workspace, machine, path, expectedCanonicalPath: path }, ctx);
				if (snap.machine !== machine || snap.path !== path)
					throw new Error("Board canonical target changed; refusing to retarget.");
				return snap;
			},
			save: (content, expectedRevision, ctx) =>
				client.saveBoard({ workspace, machine, path, content, expectedRevision }, ctx),
		}),
		[client, machine, path, workspace],
	);
	return <KanbanEditorSurface {...props} io={io} workspace={workspace} />;
}

function reconcileLocalIds(before: KanbanBoardDocument, after: KanbanBoardDocument): KanbanBoardDocument {
	const unique = <T extends { readonly title: string }>(rows: readonly T[]) => {
		const map = new Map<string, T | undefined>();
		for (const row of rows) map.set(row.title, map.has(row.title) ? undefined : row);
		return map;
	};
	const old = unique(before.lanes),
		now = unique(after.lanes);
	const retain = (prior: readonly KanbanCard[], next: readonly KanbanCard[]) => {
		const left = unique(prior),
			right = unique(next);
		return next.map((c) => {
			const id = right.get(c.title) && left.get(c.title)?.id;
			return id ? { ...c, id } : c;
		});
	};
	return {
		...after,
		archive: retain(before.archive, after.archive),
		lanes: after.lanes.map((lane) => {
			const row = now.get(lane.title) && old.get(lane.title);
			return row ? { ...lane, id: row.id, cards: retain(row.cards, lane.cards) } : lane;
		}),
	};
}

export function KanbanEditorSurface(props: EditorSurfaceProps) {
	return (
		<CommandScope>
			<KanbanEditorSurfaceInner {...props} />
		</CommandScope>
	);
}

function KanbanEditorSurfaceInner({
	workspace,
	io,
	paneRef,
	access,
	session,
	onPreviewChange,
	sendTarget,
	closeKey,
	onGuardChange,
	beginNavigation,
	onOpenBoard,
}: EditorSurfaceProps) {
	const { t } = useMessages(messages);
	const tRef = useRef(t);
	const onGuardChangeRef = useRef(onGuardChange);
	const side = useSessionSide();
	const readable = access?.readable ?? true;
	const nativeThing = access !== undefined;
	const shown = usePaneShown() && readable;
	const rootRef = useRef<HTMLDivElement>(null);
	const owningPaneRef = paneRef ?? rootRef;
	const mouse = useRef<{ x: number; y: number } | null>(null);
	const pendingReveal = useRef<string>(undefined);
	const [dismissedGuide, setDismissedGuide] = useState<string>();
	const [feedError, setFeedError] = useState<"access" | "unavailable">();
	const [remoteStatus, setRemoteStatus] = useState<{ key: string; text: string }>();
	const [manualNavigation, setManualNavigation] = useState(0);

	const commandTakes = useCommandTakes();
	const shortcutPopup = usePopup();
	const keySettings = useRegistry(PreferenceSections)?.find((section) => section.name === "keys");
	const modalHref = useModalRouteHref();
	const shortcutTrigger = useRef<HTMLButtonElement>(null);
	const shortcutInvoker = useRef<HTMLElement | null>(null);
	const restoreShortcutFocus = useRef(false);

	const [sendPreview, setSendPreview] = useState(false);
	const previewChanged = useCallback(
		(open: boolean) => {
			setSendPreview(open);
			onPreviewChange?.(open);
		},
		[onPreviewChange],
	);
	const [reloadSeq, setReloadSeq] = useState(0);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | undefined>(undefined);
	const [loaded, setLoaded] = useState<LoadedBoardState | null>(null);
	const loadedRef = useRef<LoadedBoardState | null>(null);
	const [board, setBoard] = useState<KanbanBoardDocument | null>(null);

	const [viewMode, setViewMode] = useState<ViewMode>("board");
	const [saving, setSaving] = useState(false);
	const [saveRefused, setSaveRefused] = useState(false);
	const [justSaved, setJustSaved] = useState(false);
	const [actionError, setActionError] = useState<string | undefined>(undefined);
	const [conflict, setConflict] = useState<ConflictState | null>(null);

	const [selectedCard, setSelectedCard] = useState<{ laneId: string; cardId: string } | null>(null);
	const [selectedLaneId, setSelectedLaneId] = useState<string | null>(null);
	const [selectedArchiveId, setSelectedArchiveId] = useState<string | null>(null);
	const [activeLaneId, setActiveLaneId] = useState<string | null>(null);
	const [focusZone, setFocusZone] = useState<BoardFocusZone | undefined>(undefined);
	const [keyboardHighlightDismissed, setKeyboardHighlightDismissed] = useState(false);
	const [editingCard, setEditingCard] = useState<{ laneId: string; cardId: string; draft: string } | null>(null);
	const [addingCard, setAddingCard] = useState<{ laneId: string; draft: string } | null>(null);
	const [addingLane, setAddingLane] = useState<{ draft: string } | null>(null);
	const [renamingLane, setRenamingLane] = useState<{ laneId: string; draft: string } | null>(null);
	const [confirmDeleteLaneId, setConfirmDeleteLaneId] = useState<string | null>(null);
	const [showArchive, setShowArchive] = useState(false);
	const [dragCancelSeq, setDragCancelSeq] = useState(0);

	const dragStateRef = useRef<DragCardState | null>(null);
	const autosaveTimerRef = useRef<number | null>(null);
	const pendingFocusSelectorsRef = useRef<readonly string[] | null>(null);
	const renameReturnSelectorRef = useRef<string | null>(null);
	const addCardReturnSelectorRef = useRef<string | null>(null);
	const addLaneReturnSelectorRef = useRef<string | null>(null);
	const lastFocusedInsideRef = useRef(false);
	const addLaneInputRef = useRef<HTMLInputElement>(null);
	const localLinkSeqRef = useRef(0);
	const localLinkAbortRef = useRef<AbortController | null>(null);

	const clearAutosaveTimer = useCallback(() => {
		if (autosaveTimerRef.current !== null) {
			window.clearTimeout(autosaveTimerRef.current);
			autosaveTimerRef.current = null;
		}
	}, []);

	useLayoutEffect(() => {
		tRef.current = t;
		onGuardChangeRef.current = onGuardChange;
		loadedRef.current = loaded;
	});

	const queueFocus = useCallback((...selectors: readonly (string | null | undefined)[]) => {
		const valid = selectors.filter((sel): sel is string => Boolean(sel));
		if (valid.length > 0) {
			pendingFocusSelectorsRef.current = valid;
		}
	}, []);

	const cancelActiveDrag = useCallback(
		(restoreDraggedCardFocus = false) => {
			const activeDrag = dragStateRef.current;
			if (!activeDrag) return false;
			dragStateRef.current = null;
			setDragCancelSeq((n) => n + 1);
			if (restoreDraggedCardFocus) {
				queueFocus(`[data-kanban-card="${CSS.escape(activeDrag.cardId)}"]`, "[data-kanban-lane-focus]");
			}
			return true;
		},
		[queueFocus],
	);

	useEffect(() => {
		return () => {
			clearAutosaveTimer();
			localLinkAbortRef.current?.abort();
			onGuardChangeRef.current?.(undefined);
		};
	}, [clearAutosaveTimer]);

	const isAddingLaneOpen = addingLane !== null;

	// Load snapshot strictly for frozen canonical `(workspace, target.machine, target.path)`.
	// Never include live conversation folder here: changing conversation CWD must not reload an open tab!
	useEffect(() => {
		const epoch = reloadSeq;
		const controller = new AbortController();
		const currentLoaded = loadedRef.current;
		if (
			!readable ||
			(nativeThing &&
				currentLoaded?.key === io.key &&
				currentLoaded.workspace === workspace &&
				currentLoaded.epoch === epoch)
		)
			return;
		const isSameTargetReload =
			currentLoaded !== null && currentLoaded.workspace === workspace && currentLoaded.key === io.key;

		setLoading(true);
		setLoadError(undefined);
		setActionError(undefined);
		if (!isSameTargetReload) {
			setConflict(null);
		}

		void io.read(withAbortSignal(controller.signal, BACKGROUND_CONTEXT)).then(
			(snap) => {
				if (controller.signal.aborted) return;
				const initialBoard = parseKanbanMarkdown(snap.content);
				setLoaded({ epoch, workspace, key: io.key, snapshot: snap, initialBoard });
				setBoard(initialBoard);
				setFeedError(undefined);
				setRemoteStatus(undefined);
				setConflict(null);
				setEditingCard(null);
				setAddingCard(null);
				setAddingLane(null);
				setRenamingLane(null);
				setConfirmDeleteLaneId(null);
				setSelectedCard(null);
				setSelectedLaneId(null);
				setSelectedArchiveId(null);
				setActiveLaneId(initialBoard.lanes[0]?.id ?? null);
				setActionError(undefined);
				setLoadError(undefined);
				setJustSaved(false);
				setLoading(false);
			},
			(err) => {
				if (controller.signal.aborted) return;
				const msg = errorMessage(err);
				if (loadedRef.current !== null) {
					// Keep existing board, unsaved draft and conflict banner intact when a reload fails!
					setActionError(msg);
				} else {
					setLoadError(msg);
				}
				setLoading(false);
			},
		);

		return () => controller.abort();
	}, [io, workspace, reloadSeq, readable, nativeThing]);

	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const selectors = pendingFocusSelectorsRef.current;
		if (selectors) {
			pendingFocusSelectorsRef.current = null;
			for (const selector of selectors) {
				const el = root.querySelector<HTMLElement>(selector);
				if (isUsableFocusElement(el, root)) {
					el.focus();
					el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
					return;
				}
			}
		}
		if (!shown || shortcutPopup.open || sendPreview || !lastFocusedInsideRef.current) return;
		const doc = root.ownerDocument;
		const currentActive = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
		if (currentActive && currentActive !== doc.body && isUsableFocusElement(currentActive, root)) return;
		const fallbackSelectors = [
			selectedCard ? `[data-kanban-card="${CSS.escape(selectedCard.cardId)}"]` : null,
			showArchive && selectedArchiveId ? `[data-kanban-archive-item="${CSS.escape(selectedArchiveId)}"]` : null,
			activeLaneId ? `[data-kanban-lane-focus="${CSS.escape(activeLaneId)}"]` : null,
			"[data-kanban-lane-focus]",
			"[data-kanban-source-view]",
			'[data-kanban-mode="board"]',
			'[data-kanban-mode="source"]',
		];
		for (const selector of fallbackSelectors) {
			if (!selector) continue;
			const el = root.querySelector<HTMLElement>(selector);
			if (isUsableFocusElement(el, root)) {
				el.focus();
				return;
			}
		}
	});

	useEffect(() => {
		if (isAddingLaneOpen && addLaneInputRef.current) {
			addLaneInputRef.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
			addLaneInputRef.current.focus();
		}
	}, [isAddingLaneOpen]);

	const serializedDraft = useMemo(() => {
		if (!loaded || !board) return "";
		if (!board.editable) return loaded.snapshot.content;
		if (board === loaded.initialBoard) return loaded.snapshot.content;
		try {
			return serializeKanbanMarkdown(board);
		} catch {
			return loaded.snapshot.content;
		}
	}, [board, loaded]);

	const dirty = Boolean(loaded && board && board.editable && serializedDraft !== loaded.snapshot.content);
	const hasOpenForm = Boolean(editingCard || addingCard || addingLane || renamingLane);
	const hasWrite = access ? access.readable && access.writable : loaded?.snapshot.writable;
	const canEdit = Boolean(hasWrite && board?.editable && !saving && !loading && !feedError);
	const canMutate = canEdit && !hasOpenForm;

	const initial = loaded?.initialBoard,
		revision = loaded?.snapshot.revision;
	const items = useMemo(() => (initial && revision ? boardItems(initial, revision) : undefined), [initial, revision]);
	const status = useRef({ dirty, hasOpenForm, saving, loading });
	useLayoutEffect(() => {
		status.current = { dirty, hasOpenForm, saving, loading };
	});
	useLayoutEffect(() => {
		if (!canMutate || shortcutPopup.open) {
			cancelActiveDrag(false);
		}
	}, [canMutate, cancelActiveDrag, shortcutPopup.open]);
	const { state: live, tab: liveTab } = useBoardPresence(
		loaded && io.file ? { workspace: loaded.workspace, machine: io.file.machine, path: io.file.path } : undefined,
		shown,
		loaded?.snapshot.revision,
		() =>
			presenceLook(
				rootRef.current,
				items ?? undefined,
				viewMode === "board" ? mouse.current : null,
				hasWrite ? (editingCard?.cardId ?? renamingLane?.laneId ?? addingCard?.laneId) : undefined,
			),
		async (next, context, error) => {
			const current = loadedRef.current;
			if (!current) return;
			if (!next) {
				setRemoteStatus(undefined);
				setFeedError(isForbiddenError(error) ? "access" : "unavailable");
				return;
			}
			// Do not reconcile against a snapshot that's being replaced by our own save/reload.
			if (status.current.loading || status.current.saving) return;
			const baseRevision = current.snapshot.revision;
			const confirmAccess = (writable: boolean) => {
				setFeedError(undefined);
				setLoaded((old) =>
					old && old.snapshot.revision === baseRevision && old.snapshot.writable !== writable
						? { ...old, snapshot: { ...old.snapshot, writable } }
						: old,
				);
			};
			// The feed may reuse a recent snapshot. A save can have found newer bytes
			// than that heartbeat, so verify a suspected return to the base on disk.
			const baseReported = next.revision === baseRevision;
			if (baseReported && !conflict) {
				confirmAccess(next.writable);
				return;
			}
			const guarded = () =>
				Boolean(dragStateRef.current) ||
				status.current.dirty ||
				status.current.hasOpenForm ||
				status.current.saving ||
				status.current.loading;
			const notice = (remoteRevision: string, remoteMtimeMs: number) =>
				setConflict((old) => (old?.remoteRevision === remoteRevision ? old : { remoteRevision, remoteMtimeMs }));
			if (!baseReported && guarded()) {
				confirmAccess(next.writable);
				notice(next.revision, next.activity[0]?.at ?? 0);
				return;
			}
			const snap = await io.read(context);
			if (
				context.abortSignal?.aborted ||
				loadedRef.current?.snapshot.revision !== current.snapshot.revision ||
				loadedRef.current?.epoch !== current.epoch
			)
				return;

			if (guarded()) {
				if (!status.current.saving && !status.current.loading) {
					confirmAccess(snap.writable);
					if (snap.revision === baseRevision) setConflict(null);
					else notice(snap.revision, snap.mtimeMs);
				}
				return;
			}
			setFeedError(undefined);
			if (snap.revision === current.snapshot.revision) {
				setLoaded((old) => (old ? { ...old, snapshot: snap } : old));
				setConflict(null);
				return;
			}
			const change = next.activity[0];
			setRemoteStatus({
				key: `${snap.revision}:${change?.seq ?? ""}`,
				text:
					change?.revision === snap.revision
						? tRef.current(
								"remoteChange",
								change.actorName ?? tRef.current("externalSourceLabel"),
								change.summary,
							)
						: tRef.current(io.thing ? "thingRefreshed" : "remoteRefreshed"),
			});
			const initialBoard = reconcileLocalIds(current.initialBoard, parseKanbanMarkdown(snap.content));
			cancelActiveDrag(false);
			setLoaded({ ...current, snapshot: snap, initialBoard });
			setBoard(initialBoard);
			setConflict(null);
			setJustSaved(false);
			setSelectedCard((old) =>
				old && initialBoard.lanes.some((l) => l.id === old.laneId && l.cards.some((c) => c.id === old.cardId))
					? old
					: null,
			);
			setSelectedLaneId((old) => (old && initialBoard.lanes.some((l) => l.id === old) ? old : null));
			setSelectedArchiveId((old) => (old && initialBoard.archive.some((c) => c.id === old) ? old : null));
			setActiveLaneId((old) =>
				old && initialBoard.lanes.some((l) => l.id === old) ? old : (initialBoard.lanes[0]?.id ?? null),
			);
		},
		io.presence,
	);
	const reveal = useCallback(
		(id: string) => {
			pendingReveal.current = id;
			setViewMode("board");
			if (items?.byId.get(id)?.kind === "archive") setShowArchive(true);
			const el = locate(rootRef.current, id, items ?? undefined);
			if (el) {
				pendingReveal.current = undefined;
				el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
				el.dataset.kanbanLocated = "";
				window.setTimeout(() => {
					delete el.dataset.kanbanLocated;
				}, 1200);
			}
		},
		[items],
	);
	useLayoutEffect(() => {
		const id = pendingReveal.current;
		if (id && viewMode === "board" && (items?.byId.get(id)?.kind !== "archive" || showArchive)) reveal(id);
	}, [reveal, viewMode, showArchive, items]);

	// Protect dirty drafts, open forms and active loads/saves against agent close requests and picker navigation.
	// A clean reverted tab (even with a stale-disk conflict notice) remains closable so the person is never trapped.
	const protectedFromClose = dirty || hasOpenForm || saving || loading || sendPreview;
	const checkClose = useCallback(
		() => Boolean(dragStateRef.current) || Object.values(status.current).some(Boolean),
		[],
	);
	usePaneCloseProtection(KanbanPane.part, closeKey, checkClose);
	usePaneCloseProtection(KanbanPane.part, closeKey, sendPreview);

	const focusOpenFormControl = useCallback(() => {
		const el = rootRef.current?.querySelector<HTMLElement>(
			"[data-kanban-card-textarea], [data-kanban-card-textarea] textarea, [data-kanban-new-card-input], [data-kanban-new-card-input] textarea, input[data-kanban-new-lane-input], [data-kanban-new-lane-input] input, [data-kanban-lane-rename] input",
		);
		el?.focus();
	}, []);

	const guardOpenForm = useCallback((): boolean => {
		if (!hasOpenForm) return false;
		setActionError(t("finishEditFirst"));
		focusOpenFormControl();
		return true;
	}, [focusOpenFormControl, hasOpenForm, t]);

	useLayoutEffect(() => {
		if (!onGuardChange) return;
		if (!protectedFromClose && !io.thing) {
			onGuardChange(undefined);
			return;
		}
		onGuardChange(() => {
			if (!checkClose() && !sendPreview) return false;
			if (saving || loading) {
				setActionError(tRef.current("finishSaveBeforeOpen"));
				return true;
			}
			if (hasOpenForm) {
				setActionError(tRef.current("finishEditBeforeOpen"));
				focusOpenFormControl();
				return true;
			}
			setActionError(tRef.current("discardBeforeOpen"));
			return true;
		});
	}, [
		checkClose,
		focusOpenFormControl,
		hasOpenForm,
		io.thing,
		loading,
		onGuardChange,
		protectedFromClose,
		saving,
		sendPreview,
	]);

	const applyBoardMutation = useCallback((next: KanbanBoardDocument) => {
		setBoard(next);
		setSaveRefused(false);
		setJustSaved(false);
		setActionError(undefined);
	}, []);

	const saveBoardNow = useCallback(async () => {
		clearAutosaveTimer();
		if (
			!loaded ||
			!board ||
			!loaded.snapshot.writable ||
			!board.editable ||
			saving ||
			loading ||
			feedError ||
			conflict
		)
			return;
		if (loaded.workspace !== workspace || loaded.key !== io.key) {
			setActionError("Board target changed; reload before saving.");
			return;
		}

		let nextMarkdown: string;
		try {
			nextMarkdown = serializeKanbanMarkdown(board);
		} catch (err) {
			setActionError(errorMessage(err));
			return;
		}

		setSaving(true);
		setSaveRefused(false);
		setActionError(undefined);
		try {
			const res = await io.save(nextMarkdown, loaded.snapshot.revision, BACKGROUND_CONTEXT);
			if (res.ok) {
				setSaveRefused(false);
				const nextSnapshot: BoardSnapshot = {
					...loaded.snapshot,
					content: nextMarkdown,
					size: res.size,
					mtimeMs: res.mtimeMs,
					revision: res.revision,
				};
				setLoaded({
					epoch: loaded.epoch,
					workspace: loaded.workspace,
					key: loaded.key,
					snapshot: nextSnapshot,
					initialBoard: board,
				});
				setConflict(null);
				setJustSaved(true);
				return;
			}
			if (res.reason === "conflict") {
				setSaveRefused(true);
				setConflict({
					remoteRevision: res.remoteRevision,
					remoteMtimeMs: res.remoteMtimeMs,
					...(res.remoteContent !== undefined ? { remoteContent: res.remoteContent } : {}),
				});
				return;
			}
			if (res.reason === "missing") setFeedError("unavailable");
			setSaveRefused(true);
			if (res.reason === "readonly") {
				// Transition view to read-only while keeping the unsaved draft intact and inspectable in Source.
				setLoaded((prev) => (prev ? { ...prev, snapshot: { ...prev.snapshot, writable: false } } : prev));
				setActionError(res.error);
				return;
			}
			setActionError(res.error);
		} catch (err) {
			setSaveRefused(true);
			if (isForbiddenError(err)) {
				setLoaded((prev) => (prev ? { ...prev, snapshot: { ...prev.snapshot, writable: false } } : prev));
			}
			setActionError(errorMessage(err));
		} finally {
			setSaving(false);
		}
	}, [board, clearAutosaveTimer, io, conflict, feedError, loaded, loading, saving, workspace]);

	useEffect(() => {
		clearAutosaveTimer();
		if (
			!dirty ||
			hasOpenForm ||
			saving ||
			loading ||
			conflict !== null ||
			feedError !== undefined ||
			saveRefused ||
			!loaded?.snapshot.writable ||
			!board?.editable
		) {
			return;
		}
		autosaveTimerRef.current = window.setTimeout(() => {
			autosaveTimerRef.current = null;
			void saveBoardNow();
		}, AUTOSAVE_DEBOUNCE_MS);
		return clearAutosaveTimer;
	}, [
		board?.editable,
		clearAutosaveTimer,
		conflict,
		dirty,
		feedError,
		hasOpenForm,
		loaded?.snapshot.writable,
		loading,
		saveBoardNow,
		saveRefused,
		saving,
	]);

	const handleRevert = useCallback(() => {
		if (!loaded || loading || saving) return;
		const reverted = loaded.initialBoard;
		setBoard(reverted);
		setEditingCard(null);
		setAddingCard(null);
		setAddingLane(null);
		setRenamingLane(null);
		setConfirmDeleteLaneId(null);
		setSelectedCard((old) =>
			old && reverted.lanes.some((l) => l.id === old.laneId && l.cards.some((c) => c.id === old.cardId))
				? old
				: null,
		);
		setSelectedLaneId((old) => (old && reverted.lanes.some((l) => l.id === old) ? old : null));
		setSelectedArchiveId((old) => (old && reverted.archive.some((c) => c.id === old) ? old : null));
		setActionError(undefined);
		setSaveRefused(false);
		setJustSaved(false);
		if (lastFocusedInsideRef.current || rootRef.current?.contains(rootRef.current.ownerDocument.activeElement)) {
			const keptCard =
				selectedCard &&
				reverted.lanes.some(
					(l) => l.id === selectedCard.laneId && l.cards.some((c) => c.id === selectedCard.cardId),
				)
					? selectedCard.cardId
					: null;
			queueFocus(
				keptCard ? `[data-kanban-card="${CSS.escape(keptCard)}"]` : null,
				"[data-kanban-lane-focus]",
				"[data-kanban-source-view]",
				'[data-kanban-mode="board"]',
			);
		}
	}, [loaded, loading, queueFocus, saving, selectedCard]);

	// Keep conflict and local draft mounted until the reload request succeeds!
	const handleReloadDisk = useCallback(() => {
		if (loading || saving) return;
		clearAutosaveTimer();
		setActionError(undefined);
		setSaveRefused(false);
		setReloadSeq((n) => n + 1);
	}, [clearAutosaveTimer, loading, saving]);

	const handleFollowBoardLink = useCallback(
		async (rawLinkTarget: string) => {
			if (!loaded) return;
			if (!io.file || !onOpenBoard) {
				setActionError(tRef.current("boardLinksNeedFile"));
				return;
			}
			const file = io.file;
			const slot: NavigationSlot = beginNavigation
				? beginNavigation(false)
				: (() => {
						localLinkAbortRef.current?.abort();
						const controller = new AbortController();
						localLinkAbortRef.current = controller;
						const seq = ++localLinkSeqRef.current;
						return {
							isCurrent: () => !controller.signal.aborted && seq === localLinkSeqRef.current,
							signal: controller.signal,
							cancel: () => {
								if (localLinkSeqRef.current === seq) {
									localLinkSeqRef.current += 1;
								}
								controller.abort();
								if (localLinkAbortRef.current === controller) {
									localLinkAbortRef.current = null;
								}
							},
							finish: () => {
								if (localLinkAbortRef.current === controller) {
									localLinkAbortRef.current = null;
								}
							},
						};
					})();

			setActionError(undefined);
			try {
				const res = await file.client.resolveTarget(
					{
						workspace: loaded.workspace,
						machine: file.machine,
						baseBoardPath: file.path,
						target: rawLinkTarget,
					},
					withAbortSignal(slot.signal, BACKGROUND_CONTEXT),
				);
				if (!slot.isCurrent()) return;
				if (res.kind === "board") {
					onOpenBoard({ machine: res.machine, path: res.resolvedPath });
					return;
				}
				if (res.kind === "missing") {
					setActionError(tRef.current("missingLinkedBoard", res.resolvedPath));
					return;
				}
				if (res.kind === "invalid") {
					setActionError(tRef.current("unavailableLinkedBoard", rawLinkTarget, res.error));
					return;
				}
			} catch (err) {
				if (!slot.isCurrent()) return;
				setActionError(tRef.current("unavailableLinkedBoard", rawLinkTarget, errorMessage(err)));
			} finally {
				slot.finish();
			}
		},
		[beginNavigation, io.file, loaded, onOpenBoard],
	);

	const focusAdjacentAfterCardRemoval = useCallback(
		(lane: KanbanLane, removedIndex: number) => {
			const remaining = lane.cards.filter((_, idx) => idx !== removedIndex);
			const neighbor = remaining[Math.min(removedIndex, remaining.length - 1)];
			if (neighbor) {
				setSelectedCard({ laneId: lane.id, cardId: neighbor.id });
				queueFocus(
					`[data-kanban-card="${CSS.escape(neighbor.id)}"]`,
					`[data-kanban-add-card="${CSS.escape(lane.id)}"]`,
					`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
				);
				return;
			}
			setSelectedCard(null);
			queueFocus(
				`[data-kanban-add-card="${CSS.escape(lane.id)}"]`,
				`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
			);
		},
		[queueFocus],
	);

	const preferredBoardSelectors = useCallback(
		() => [
			selectedCard ? `[data-kanban-card="${CSS.escape(selectedCard.cardId)}"]` : null,
			selectedLaneId ? `[data-kanban-lane-focus="${CSS.escape(selectedLaneId)}"]` : null,
			showArchive && selectedArchiveId ? `[data-kanban-archive-item="${CSS.escape(selectedArchiveId)}"]` : null,
			activeLaneId ? `[data-kanban-lane-focus="${CSS.escape(activeLaneId)}"]` : null,
			"[data-kanban-card]",
			"[data-kanban-lane-focus]",
			"[data-kanban-archive-toggle]",
			'[data-kanban-mode="board"]',
		],
		[activeLaneId, selectedArchiveId, selectedCard, selectedLaneId, showArchive],
	);

	const currentFocusSelector = (): string | null => {
		if (!focusZone) return null;
		if (focusZone.kind === "card") return `[data-kanban-card="${CSS.escape(focusZone.cardId)}"]`;
		if (focusZone.kind === "lane") return `[data-kanban-lane-focus="${CSS.escape(focusZone.laneId)}"]`;
		if (focusZone.kind === "archive") return `[data-kanban-archive-item="${CSS.escape(focusZone.cardId)}"]`;
		return null;
	};

	const performMoveCard = (
		fromLaneId: string,
		cardId: string,
		toLaneId: string,
		toIndex?: number,
		keepFocus?: boolean,
	) => {
		if (!board || guardOpenForm()) return;
		setManualNavigation((n) => n + 1);
		if (keepFocus) {
			queueFocus(`[data-kanban-card="${CSS.escape(cardId)}"]`);
			setFocusZone({ kind: "card", laneId: toLaneId, cardId });
		}
		setActiveLaneId(toLaneId);
		setSelectedCard({ laneId: toLaneId, cardId });
		setSelectedLaneId(null);
		setSelectedArchiveId(null);
		applyBoardMutation(
			moveCard(board, {
				cardId,
				fromLaneId,
				toLaneId,
				...(toIndex !== undefined ? { toIndex } : {}),
			}),
		);
	};

	const performArchiveCard = (lane: KanbanLane, cardId: string, cardIndex: number) => {
		if (!board || !canEdit || guardOpenForm()) return;
		setManualNavigation((n) => n + 1);
		focusAdjacentAfterCardRemoval(lane, cardIndex);
		setShowArchive(true);
		applyBoardMutation(archiveCard(board, lane.id, cardId));
	};

	const performDeleteCard = (lane: KanbanLane, cardId: string, cardIndex: number) => {
		if (!board || !canEdit || guardOpenForm()) return;
		setManualNavigation((n) => n + 1);
		focusAdjacentAfterCardRemoval(lane, cardIndex);
		applyBoardMutation(deleteCard(board, lane.id, cardId));
	};

	const performRestoreCard = (cardId: string, archiveIndex: number) => {
		if (!board || !canEdit || guardOpenForm()) return;
		setManualNavigation((n) => n + 1);
		const nextBoard = restoreArchivedCard(board, cardId);
		if (nextBoard.archive.length > 0) {
			const nextArch = nextBoard.archive[Math.min(archiveIndex, nextBoard.archive.length - 1)]!;
			setSelectedArchiveId(nextArch.id);
			queueFocus(`[data-kanban-archive-item="${CSS.escape(nextArch.id)}"]`, "[data-kanban-archive-toggle]");
		} else {
			setSelectedArchiveId(null);
			const destLane = nextBoard.lanes.find((l) => l.cards.some((c) => c.id === cardId));
			if (destLane) {
				setSelectedCard({ laneId: destLane.id, cardId });
				setActiveLaneId(destLane.id);
			}
			queueFocus(`[data-kanban-card="${CSS.escape(cardId)}"]`, "[data-kanban-lane-focus]");
		}
		applyBoardMutation(nextBoard);
	};

	const performDeleteLane = (lane: KanbanLane, laneIndex: number) => {
		if (!board || !canEdit || guardOpenForm() || !canDeleteLane(board, lane.id)) return;
		setManualNavigation((n) => n + 1);
		setConfirmDeleteLaneId(null);
		if (selectedCard?.laneId === lane.id) setSelectedCard(null);
		if (selectedLaneId === lane.id) setSelectedLaneId(null);
		const nextBoard = deleteLane(board, lane.id);
		const adjacent = nextBoard.lanes[Math.min(laneIndex, nextBoard.lanes.length - 1)];
		setActiveLaneId(adjacent?.id ?? null);
		queueFocus(
			adjacent ? `[data-kanban-lane-focus="${CSS.escape(adjacent.id)}"]` : null,
			"[data-kanban-add-lane]",
			'[data-kanban-mode="board"]',
		);
		applyBoardMutation(nextBoard);
	};

	const requestDeleteLane = (lane: KanbanLane, laneIndex: number, requireConfirm: boolean) => {
		if (!board || !canEdit || guardOpenForm() || !canDeleteLane(board, lane.id)) return;
		if (requireConfirm) {
			setConfirmDeleteLaneId(lane.id);
			queueFocus(`[data-kanban-confirm-delete-lane="${CSS.escape(lane.id)}"]`);
		} else {
			performDeleteLane(lane, laneIndex);
		}
	};

	const commandsActive =
		Boolean(loaded && board) &&
		!loading &&
		!shortcutPopup.open &&
		!sendPreview &&
		!dragStateRef.current &&
		focusZone?.kind !== "form";

	const cardLoc =
		commandsActive && board && focusZone?.kind === "card" ? findCardInBoard(board, focusZone.cardId) : null;
	const targetLaneId =
		commandsActive && board
			? focusZone?.kind === "card"
				? cardLoc?.lane.id
				: focusZone?.kind === "lane"
					? focusZone.laneId
					: focusZone?.kind === "surface" && focusZone.laneId
						? focusZone.laneId
						: (activeLaneId ?? board.lanes[0]?.id)
			: undefined;
	const targetLaneIndex =
		commandsActive && board && targetLaneId ? board.lanes.findIndex((l) => l.id === targetLaneId) : -1;
	const targetLane = targetLaneIndex >= 0 && board ? board.lanes[targetLaneIndex] : undefined;
	const targetArchiveIndex =
		commandsActive && board && focusZone?.kind === "archive"
			? board.archive.findIndex((c) => c.id === focusZone.cardId)
			: -1;
	const targetArchiveCard = targetArchiveIndex >= 0 && board ? board.archive[targetArchiveIndex] : undefined;
	const firstBoardLink =
		commandsActive && viewMode === "board" && !hasOpenForm && io.file
			? cardLoc
				? extractCardBoardLinks(cardLoc.card.title)[0]?.target
				: targetArchiveCard
					? extractCardBoardLinks(targetArchiveCard.title)[0]?.target
					: undefined
			: undefined;

	const keys = useNavigationKeys(
		commandsActive && board
			? {
					shortcuts: shown
						? () => {
								const active = rootRef.current?.ownerDocument.activeElement;
								shortcutInvoker.current =
									active instanceof HTMLElement && rootRef.current?.contains(active)
										? active
										: shortcutTrigger.current;
								shortcutPopup.onOpenChange(true);
							}
						: undefined,
					toggleSource:
						!hasOpenForm && !(feedError && !dirty)
							? () => {
									setManualNavigation((n) => n + 1);
									const next: ViewMode = viewMode === "board" ? "source" : "board";
									setViewMode(next);
									if (next === "source") {
										queueFocus("[data-kanban-source-view]", '[data-kanban-mode="source"]');
									} else {
										queueFocus(...preferredBoardSelectors());
									}
								}
							: undefined,
					toggleArchive:
						viewMode === "board" && !hasOpenForm && board.archive.length > 0
							? () => {
									setManualNavigation((n) => n + 1);
									setShowArchive((prev) => {
										const next = !prev;
										if (!next && focusZone?.kind === "archive") {
											queueFocus("[data-kanban-archive-toggle]");
										}
										return next;
									});
								}
							: undefined,
					openLink: firstBoardLink ? () => void handleFollowBoardLink(firstBoardLink) : undefined,
					save: canMutate && dirty && conflict === null ? () => void saveBoardNow() : undefined,
					addLane:
						viewMode === "board" && canEdit
							? () => {
									if (guardOpenForm()) return;
									addLaneReturnSelectorRef.current = currentFocusSelector() ?? "[data-kanban-add-lane]";
									setActionError(undefined);
									setAddingLane({ draft: "" });
								}
							: undefined,
					renameLane:
						viewMode === "board" && canEdit && targetLane
							? () => {
									if (guardOpenForm()) return;
									renameReturnSelectorRef.current =
										currentFocusSelector() ?? `[data-kanban-lane-focus="${CSS.escape(targetLane.id)}"]`;
									setRenamingLane({ laneId: targetLane.id, draft: targetLane.title });
								}
							: undefined,
					moveLaneLeft:
						viewMode === "board" && canMutate && targetLane && targetLaneIndex > 0
							? () => {
									setManualNavigation((n) => n + 1);
									queueFocus(
										currentFocusSelector(),
										`[data-kanban-lane-focus="${CSS.escape(targetLane.id)}"]`,
									);
									applyBoardMutation(moveLane(board, targetLane.id, targetLaneIndex - 1));
								}
							: undefined,
					moveLaneRight:
						viewMode === "board" && canMutate && targetLane && targetLaneIndex < board.lanes.length - 1
							? () => {
									setManualNavigation((n) => n + 1);
									queueFocus(
										currentFocusSelector(),
										`[data-kanban-lane-focus="${CSS.escape(targetLane.id)}"]`,
									);
									applyBoardMutation(moveLane(board, targetLane.id, targetLaneIndex + 1));
								}
							: undefined,
					deleteLane:
						viewMode === "board" && canMutate && targetLane && canDeleteLane(board, targetLane.id)
							? () => requestDeleteLane(targetLane, targetLaneIndex, targetLane.cards.length > 0)
							: undefined,
					addCard:
						viewMode === "board" && canEdit && targetLane
							? () => {
									if (guardOpenForm()) return;
									addCardReturnSelectorRef.current =
										currentFocusSelector() ?? `[data-kanban-add-card="${CSS.escape(targetLane.id)}"]`;
									setActionError(undefined);
									setAddingCard({ laneId: targetLane.id, draft: "" });
								}
							: undefined,
					editCard:
						viewMode === "board" && canEdit && cardLoc
							? () => {
									if (guardOpenForm()) return;
									setSelectedCard({ laneId: cardLoc.lane.id, cardId: cardLoc.card.id });
									setSelectedLaneId(null);
									setSelectedArchiveId(null);
									setEditingCard({
										laneId: cardLoc.lane.id,
										cardId: cardLoc.card.id,
										draft: cardLoc.card.title,
									});
								}
							: undefined,
					toggleCard:
						viewMode === "board" && canMutate && cardLoc
							? () => {
									queueFocus(`[data-kanban-card="${CSS.escape(cardLoc.card.id)}"]`);
									applyBoardMutation(toggleCardChecked(board, cardLoc.lane.id, cardLoc.card.id));
								}
							: undefined,
					moveCardUp:
						viewMode === "board" && canMutate && cardLoc && cardLoc.cardIndex > 0
							? () =>
									performMoveCard(
										cardLoc.lane.id,
										cardLoc.card.id,
										cardLoc.lane.id,
										cardLoc.cardIndex - 1,
										true,
									)
							: undefined,
					moveCardDown:
						viewMode === "board" && canMutate && cardLoc && cardLoc.cardIndex < cardLoc.lane.cards.length - 1
							? () =>
									performMoveCard(
										cardLoc.lane.id,
										cardLoc.card.id,
										cardLoc.lane.id,
										cardLoc.cardIndex + 1,
										true,
									)
							: undefined,
					moveCardLeft:
						viewMode === "board" && canMutate && cardLoc && cardLoc.laneIndex > 0
							? () =>
									performMoveCard(
										cardLoc.lane.id,
										cardLoc.card.id,
										board.lanes[cardLoc.laneIndex - 1]!.id,
										undefined,
										true,
									)
							: undefined,
					moveCardRight:
						viewMode === "board" && canMutate && cardLoc && cardLoc.laneIndex < board.lanes.length - 1
							? () =>
									performMoveCard(
										cardLoc.lane.id,
										cardLoc.card.id,
										board.lanes[cardLoc.laneIndex + 1]!.id,
										undefined,
										true,
									)
							: undefined,
					archiveCard:
						viewMode === "board" && canMutate && cardLoc
							? () => performArchiveCard(cardLoc.lane, cardLoc.card.id, cardLoc.cardIndex)
							: undefined,
					deleteCard:
						viewMode === "board" && canMutate && cardLoc
							? () => performDeleteCard(cardLoc.lane, cardLoc.card.id, cardLoc.cardIndex)
							: undefined,
					restoreCard:
						viewMode === "board" && canMutate && targetArchiveCard
							? () => performRestoreCard(targetArchiveCard.id, targetArchiveIndex)
							: undefined,
				}
			: undefined,
	);

	const shortcutGroups = useNavigationReference(keys, canEdit);

	const changeShortcutPopup: typeof shortcutPopup.onOpenChange = (open, details) => {
		if (open) {
			if (!shown || loading || Boolean(dragStateRef.current)) return;
			const active = rootRef.current?.ownerDocument.activeElement;
			shortcutInvoker.current =
				shortcutInvoker.current ??
				(active instanceof HTMLElement && rootRef.current?.contains(active) ? active : shortcutTrigger.current);
		} else {
			const reason = details && "reason" in details ? details.reason : undefined;
			restoreShortcutFocus.current =
				reason === "escape-key" || reason === "close-press" || reason === "trigger-press";
			const win = rootRef.current?.ownerDocument.defaultView;
			if (reason === "escape-key" && details?.event instanceof globalThis.KeyboardEvent && win) {
				holdDismissedEscape(win, details.event);
				if ("allowPropagation" in details && typeof details.allowPropagation === "function") {
					details.allowPropagation();
				}
			}
		}
		shortcutPopup.onOpenChange(open, details);
	};

	useLayoutEffect(() => {
		if (shortcutPopup.open) {
			if (!shown || loading) shortcutPopup.onOpenChange(false);
			return;
		}
		const from = shortcutInvoker.current;
		shortcutInvoker.current = null;
		if (!restoreShortcutFocus.current) return;
		restoreShortcutFocus.current = false;
		if (!shown || loading) return;
		const root = rootRef.current;
		if (isUsableFocusElement(from, root)) {
			from.focus({ preventScroll: true });
			return;
		}
		for (const selector of preferredBoardSelectors()) {
			if (!selector) continue;
			const el = root?.querySelector<HTMLElement>(selector);
			if (isUsableFocusElement(el, root)) {
				el.focus({ preventScroll: true });
				return;
			}
		}
		shortcutTrigger.current?.focus({ preventScroll: true });
	}, [loading, preferredBoardSelectors, shortcutPopup, shown]);

	if (!readable) return <NotAvailable />;
	if (loading && !loaded) {
		return <LoadingStatus label={t("loading")} />;
	}
	if (loadError && !loaded) {
		return <ErrorLine text={loadError} />;
	}
	if (!loaded || !board) {
		return null;
	}

	const focusFirstUsable = (...selectors: readonly (string | null | undefined)[]): boolean => {
		const root = rootRef.current;
		if (!root) return false;
		for (const selector of selectors) {
			if (!selector) continue;
			const el = root.querySelector<HTMLElement>(selector);
			if (isUsableFocusElement(el, root)) {
				setManualNavigation((n) => n + 1);
				el.focus();
				el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
				return true;
			}
		}
		return false;
	};

	const handleSurfaceKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
		if (shortcutPopup.open || sendPreview || event.defaultPrevented) return;
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const target = event.target instanceof HTMLElement ? event.target : null;
		if (!target || !rootRef.current?.contains(target)) return;
		if (target.closest('[role="dialog"], [role="menu"]')) return;

		if (
			event.key === "Escape" &&
			!event.repeat &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			dragStateRef.current
		) {
			event.preventDefault();
			holdEscapeCancel(rootRef.current, event.nativeEvent);
			cancelActiveDrag(true);
			return;
		}

		if (
			isTextFieldTarget(target) ||
			target.closest(
				"[data-kanban-card-edit], [data-kanban-add-card-form], [data-kanban-add-lane-form], [data-kanban-lane-rename]",
			)
		) {
			return;
		}

		if (commandTakes(event.nativeEvent)) return;

		if (
			event.key === "?" &&
			!event.repeat &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			shown &&
			!loading &&
			!hasOpenForm &&
			!dragStateRef.current &&
			rootRef.current.ownerDocument.activeElement === target
		) {
			event.preventDefault();
			shortcutInvoker.current = target;
			shortcutPopup.onOpenChange(true, { event: event.nativeEvent });
		}
	};

	const handleSurfaceKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (shortcutPopup.open || sendPreview || event.defaultPrevented || keepDraft(event.nativeEvent)) return;
		const target = event.target instanceof HTMLElement ? event.target : null;
		const root = rootRef.current;
		if (!target || !root || !root.contains(target)) return;
		if (target.closest('[role="dialog"], [role="menu"]')) return;
		if (
			isTextFieldTarget(target) ||
			target.closest(
				"[data-kanban-card-edit], [data-kanban-add-card-form], [data-kanban-add-lane-form], [data-kanban-lane-rename]",
			)
		) {
			return;
		}
		if (commandTakes(event.nativeEvent)) return;

		// Prevent browser Save Page dialog on Mod+S when clean, read-only or in conflict.
		if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
			event.preventDefault();
			return;
		}
		// Prevent accidental browser Back/Forward on boundary Alt+Left/Right card moves.
		if (
			event.altKey &&
			!event.ctrlKey &&
			!event.metaKey &&
			(event.key === "ArrowLeft" || event.key === "ArrowRight")
		) {
			event.preventDefault();
			return;
		}

		const ownsBoardKey =
			shown &&
			!loading &&
			!hasOpenForm &&
			!dragStateRef.current &&
			!confirmDeleteLaneId &&
			root.ownerDocument.activeElement === target;
		if (ownsBoardKey && event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
			setKeyboardHighlightDismissed(false);
		}

		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;

		if (
			event.key === "Enter" &&
			!event.repeat &&
			ownsBoardKey &&
			target.matches("[data-kanban-card], [data-kanban-lane-focus], [data-kanban-archive-item], [data-kanban-link]")
		) {
			// The native button still activates once, including after Escape cleared the selection.
			setKeyboardHighlightDismissed(true);
			return;
		}

		if (event.key === "Escape") {
			if (confirmDeleteLaneId !== null) {
				event.preventDefault();
				const cancelledLaneId = confirmDeleteLaneId;
				setConfirmDeleteLaneId(null);
				focusFirstUsable(`[data-kanban-lane-focus="${CSS.escape(cancelledLaneId)}"]`, "[data-kanban-lane-focus]");
				return;
			}
			if (selectedCard !== null || selectedLaneId !== null || selectedArchiveId !== null) {
				event.preventDefault();
				setSelectedCard(null);
				setSelectedLaneId(null);
				setSelectedArchiveId(null);
			}
			return;
		}

		const { key } = event;
		const isArrowOrEdge =
			key === "ArrowUp" ||
			key === "ArrowDown" ||
			key === "ArrowLeft" ||
			key === "ArrowRight" ||
			key === "Home" ||
			key === "End";
		if (!isArrowOrEdge) return;

		const focusByKey = (...selectors: readonly (string | null | undefined)[]) => {
			const moved = focusFirstUsable(...selectors);
			if (moved && ownsBoardKey) setKeyboardHighlightDismissed(false);
			return moved;
		};

		// Toolbar arrow navigation
		const toolbar = target.closest<HTMLElement>("[data-kanban-toolbar]");
		if (toolbar) {
			if (key === "ArrowDown") {
				const moved =
					viewMode === "source"
						? focusByKey("[data-kanban-source-view]")
						: focusByKey(...preferredBoardSelectors());
				if (moved) event.preventDefault();
				return;
			}
			if (
				!target.hasAttribute("data-kanban-mode") &&
				(key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End")
			) {
				const activeMode =
					toolbar.querySelector<HTMLElement>(
						'[data-kanban-mode][aria-checked="true"], [data-kanban-mode][data-checked]',
					) ?? toolbar.querySelector<HTMLElement>("[data-kanban-mode]");
				const others = [...toolbar.querySelectorAll<HTMLElement>("button:not([data-kanban-mode])")].filter((el) =>
					isUsableFocusElement(el, root),
				);
				const items = [...(isUsableFocusElement(activeMode, root) ? [activeMode] : []), ...others];
				const idx = items.indexOf(target);
				if (idx !== -1 && items.length > 1) {
					const nextIdx =
						key === "Home"
							? 0
							: key === "End"
								? items.length - 1
								: Math.max(0, Math.min(items.length - 1, idx + (key === "ArrowRight" ? 1 : -1)));
					if (nextIdx !== idx) {
						event.preventDefault();
						items[nextIdx]?.focus();
						if (ownsBoardKey) setKeyboardHighlightDismissed(false);
					}
				}
			}
			return;
		}

		// Leave native scrolling to Source <pre>.
		if (viewMode === "source") return;

		const scroller = root.querySelector<HTMLElement>("[data-kanban-lanes]");
		const narrowStacked = Boolean(
			scroller && root.ownerDocument.defaultView?.getComputedStyle(scroller).flexDirection === "column",
		);

		// Archive section navigation
		const archiveSection = target.closest<HTMLElement>("[data-kanban-archive]");
		if (archiveSection) {
			if (target.hasAttribute("data-kanban-archive-toggle")) {
				if (key === "ArrowUp") {
					const refIdx =
						activeLaneId !== null
							? board.lanes.findIndex((l) => l.id === activeLaneId)
							: narrowStacked
								? board.lanes.length - 1
								: 0;
					const refLane = board.lanes[refIdx >= 0 ? refIdx : 0];
					const lastCard = refLane?.cards.at(-1);
					if (
						focusByKey(
							refLane ? `[data-kanban-add-card="${CSS.escape(refLane.id)}"]` : null,
							lastCard ? `[data-kanban-card="${CSS.escape(lastCard.id)}"]` : null,
							refLane ? `[data-kanban-lane-focus="${CSS.escape(refLane.id)}"]` : null,
							'[data-kanban-mode="board"]',
						)
					) {
						event.preventDefault();
					}
				} else if (key === "ArrowDown" && showArchive && board.archive.length > 0) {
					if (focusByKey(`[data-kanban-archive-item="${CSS.escape(board.archive[0]!.id)}"]`)) {
						event.preventDefault();
					}
				}
				return;
			}
			const archiveRow = target.closest<HTMLElement>("[data-kanban-archived-card]");
			const archiveId = archiveRow?.dataset.kanbanArchivedCard;
			const archIdx = archiveId ? board.archive.findIndex((c) => c.id === archiveId) : -1;
			if (archIdx !== -1) {
				if (key === "ArrowUp") {
					const moved =
						archIdx > 0
							? focusByKey(`[data-kanban-archive-item="${CSS.escape(board.archive[archIdx - 1]!.id)}"]`)
							: focusByKey("[data-kanban-archive-toggle]");
					if (moved) event.preventDefault();
				} else if (key === "ArrowDown" && archIdx < board.archive.length - 1) {
					if (focusByKey(`[data-kanban-archive-item="${CSS.escape(board.archive[archIdx + 1]!.id)}"]`)) {
						event.preventDefault();
					}
				} else if (key === "Home") {
					if (focusByKey(`[data-kanban-archive-item="${CSS.escape(board.archive[0]!.id)}"]`)) {
						event.preventDefault();
					}
				} else if (key === "End") {
					const last = board.archive.at(-1);
					if (last && focusByKey(`[data-kanban-archive-item="${CSS.escape(last.id)}"]`)) {
						event.preventDefault();
					}
				}
			}
			return;
		}

		// Lane and card spatial navigation
		const laneEl = target.closest<HTMLElement>("[data-kanban-lane]");
		const laneId = laneEl?.dataset.kanbanLane;
		const laneIdx = laneId ? board.lanes.findIndex((l) => l.id === laneId) : -1;
		if (laneIdx === -1) {
			if (focusByKey(...preferredBoardSelectors())) {
				event.preventDefault();
			}
			return;
		}
		const lane = board.lanes[laneIdx]!;

		// Add card footer button
		if (target.hasAttribute("data-kanban-add-card")) {
			if (key === "ArrowUp") {
				const lastCard = lane.cards.at(-1);
				if (
					focusByKey(
						lastCard ? `[data-kanban-card="${CSS.escape(lastCard.id)}"]` : null,
						`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
					)
				) {
					event.preventDefault();
				}
			} else if (key === "ArrowDown") {
				const nextLane = narrowStacked ? board.lanes[laneIdx + 1] : undefined;
				if (
					focusByKey(
						nextLane ? `[data-kanban-lane-focus="${CSS.escape(nextLane.id)}"]` : null,
						"[data-kanban-archive-toggle]",
					)
				) {
					event.preventDefault();
				}
			} else if (key === "ArrowLeft" || key === "ArrowRight") {
				const adjLane = board.lanes[laneIdx + (key === "ArrowRight" ? 1 : -1)];
				const adjLastCard = adjLane?.cards.at(-1);
				if (
					adjLane &&
					focusByKey(
						`[data-kanban-add-card="${CSS.escape(adjLane.id)}"]`,
						adjLastCard ? `[data-kanban-card="${CSS.escape(adjLastCard.id)}"]` : null,
						`[data-kanban-lane-focus="${CSS.escape(adjLane.id)}"]`,
					)
				) {
					event.preventDefault();
				}
			} else if (key === "Home") {
				if (focusByKey(`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`)) {
					event.preventDefault();
				}
			} else if (key === "End") {
				if (focusByKey("[data-kanban-archive-toggle]")) {
					event.preventDefault();
				}
			}
			return;
		}

		// Card item navigation
		const cardArticle = target.closest<HTMLElement>("[data-kanban-card-item]");
		if (cardArticle) {
			const cardId = cardArticle.dataset.kanbanCardItem!;
			const cardIdx = lane.cards.findIndex((c) => c.id === cardId);
			if (cardIdx === -1) return;
			if (key === "ArrowUp") {
				const moved =
					cardIdx > 0
						? focusByKey(`[data-kanban-card="${CSS.escape(lane.cards[cardIdx - 1]!.id)}"]`)
						: focusByKey(`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`);
				if (moved) event.preventDefault();
			} else if (key === "ArrowDown") {
				if (cardIdx < lane.cards.length - 1) {
					if (focusByKey(`[data-kanban-card="${CSS.escape(lane.cards[cardIdx + 1]!.id)}"]`)) {
						event.preventDefault();
					}
				} else {
					const nextLane = narrowStacked ? board.lanes[laneIdx + 1] : undefined;
					if (
						focusByKey(
							`[data-kanban-add-card="${CSS.escape(lane.id)}"]`,
							nextLane ? `[data-kanban-lane-focus="${CSS.escape(nextLane.id)}"]` : null,
							"[data-kanban-archive-toggle]",
						)
					) {
						event.preventDefault();
					}
				}
			} else if (key === "ArrowLeft" || key === "ArrowRight") {
				const adjLane = board.lanes[laneIdx + (key === "ArrowRight" ? 1 : -1)];
				if (adjLane) {
					const adjCard =
						adjLane.cards.length > 0 ? adjLane.cards[Math.min(cardIdx, adjLane.cards.length - 1)] : undefined;
					if (
						focusByKey(
							adjCard ? `[data-kanban-card="${CSS.escape(adjCard.id)}"]` : null,
							`[data-kanban-lane-focus="${CSS.escape(adjLane.id)}"]`,
						)
					) {
						event.preventDefault();
					}
				}
			} else if (key === "Home") {
				if (focusByKey(`[data-kanban-card="${CSS.escape(lane.cards[0]!.id)}"]`)) {
					event.preventDefault();
				}
			} else if (key === "End") {
				const last = lane.cards.at(-1);
				if (last && focusByKey(`[data-kanban-card="${CSS.escape(last.id)}"]`)) {
					event.preventDefault();
				}
			}
			return;
		}

		// Lane header navigation (`[data-kanban-lane-focus]`, `[data-kanban-lane-menu]`, `[data-kanban-confirm-delete-lane]`)
		if (key === "ArrowLeft") {
			if (!target.hasAttribute("data-kanban-lane-focus")) {
				if (focusByKey(`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`)) {
					event.preventDefault();
				}
			} else if (laneIdx > 0) {
				if (focusByKey(`[data-kanban-lane-focus="${CSS.escape(board.lanes[laneIdx - 1]!.id)}"]`)) {
					event.preventDefault();
				}
			}
		} else if (key === "ArrowRight") {
			if (laneIdx < board.lanes.length - 1) {
				if (focusByKey(`[data-kanban-lane-focus="${CSS.escape(board.lanes[laneIdx + 1]!.id)}"]`)) {
					event.preventDefault();
				}
			}
		} else if (key === "Home") {
			if (focusByKey(`[data-kanban-lane-focus="${CSS.escape(board.lanes[0]!.id)}"]`)) {
				event.preventDefault();
			}
		} else if (key === "End") {
			const lastLane = board.lanes.at(-1);
			if (lastLane && focusByKey(`[data-kanban-lane-focus="${CSS.escape(lastLane.id)}"]`)) {
				event.preventDefault();
			}
		} else if (key === "ArrowDown") {
			const firstCard = lane.cards[0];
			const nextLane = narrowStacked ? board.lanes[laneIdx + 1] : undefined;
			if (
				focusByKey(
					firstCard ? `[data-kanban-card="${CSS.escape(firstCard.id)}"]` : null,
					`[data-kanban-add-card="${CSS.escape(lane.id)}"]`,
					nextLane ? `[data-kanban-lane-focus="${CSS.escape(nextLane.id)}"]` : null,
					"[data-kanban-archive-toggle]",
				)
			) {
				event.preventDefault();
			}
		} else if (key === "ArrowUp") {
			if (narrowStacked && laneIdx > 0) {
				const prevLane = board.lanes[laneIdx - 1]!;
				const prevLastCard = prevLane.cards.at(-1);
				if (
					focusByKey(
						`[data-kanban-add-card="${CSS.escape(prevLane.id)}"]`,
						prevLastCard ? `[data-kanban-card="${CSS.escape(prevLastCard.id)}"]` : null,
						`[data-kanban-lane-focus="${CSS.escape(prevLane.id)}"]`,
					)
				) {
					event.preventDefault();
				}
			} else if (focusByKey('[data-kanban-mode="board"]')) {
				event.preventDefault();
			}
		}
	};

	const fileName = lastName(io.label) || io.label;
	const file = io.file;
	const share = {
		compact: true,
		t,
		source: t("paneTitle"),
		onPreviewChange: previewChanged,
		disabled: !shown || Boolean(feedError),
		context: () => {
			const lines: string[] = [
				io.thing ? t("shareThing", io.thing) : t("shareFile", io.label),
				t("shareRevision", loaded.snapshot.revision),
			];
			if (!io.thing)
				lines.push(
					t(
						"shareSummary",
						loaded.initialBoard.lanes.length,
						loaded.initialBoard.lanes.reduce((n, lane) => n + lane.cards.length, 0),
						loaded.initialBoard.lanes.reduce(
							(n, lane) => n + lane.cards.filter((card) => card.checked).length,
							0,
						),
					),
				);
			if (selectedCard) {
				const lane = loaded.initialBoard.lanes.find((candidate) => candidate.id === selectedCard.laneId);
				const card = lane?.cards.find((candidate) => candidate.id === selectedCard.cardId);
				if (lane && card) {
					lines.push(t("shareSelectedCard", lane.title, cardSummary(card.title)));
					const id = items?.byLocal.get(card.id)?.id;
					if (id) lines.push(t("shareItemId", id));
				}
			}
			if (!io.thing && dirty) lines.push(t("shareDraft"));
			return lines.join("\n");
		},
		guard: {
			denied: t("shareStaleRevision"),
			authorize: async (ctx: Context) => {
				try {
					return (await io.read(ctx)).revision === loaded.snapshot.revision;
				} catch {
					return false;
				}
			},
		},
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Delegates spatial keyboard navigation across focusable board controls.
		<div
			className={styles.editorRoot}
			data-kanban-board={io.label}
			data-kanban-editable={canEdit ? "true" : "false"}
			data-kanban-keyboard-highlight-dismissed={keyboardHighlightDismissed || undefined}
			onClick={(event) => {
				const target = event.target;
				if (
					shown &&
					!shortcutPopup.open &&
					!sendPreview &&
					!dragStateRef.current &&
					!confirmDeleteLaneId &&
					!hasOpenForm &&
					!event.defaultPrevented &&
					event.detail > 0 &&
					target instanceof HTMLElement &&
					(target === event.currentTarget ||
						target.matches("[data-kanban-viewport], [data-kanban-lanes], [data-kanban-empty-board]"))
				) {
					setKeyboardHighlightDismissed(true);
				}
			}}
			onBlurCapture={(event: FocusEvent<HTMLDivElement>) => {
				const related = event.relatedTarget;
				if (related instanceof Node && !rootRef.current?.contains(related)) {
					lastFocusedInsideRef.current = false;
				}
			}}
			onFocusCapture={(event: FocusEvent<HTMLDivElement>) => {
				const target = event.target instanceof Element ? event.target : null;
				lastFocusedInsideRef.current = true;
				const zone = classifyFocusTarget(target, rootRef.current);
				setFocusZone(zone);
				if (
					shown &&
					zone &&
					zone.kind !== "form" &&
					target?.matches(":focus-visible") &&
					event.relatedTarget instanceof HTMLElement &&
					!event.currentTarget.contains(event.relatedTarget) &&
					!event.relatedTarget.closest('[role="dialog"], [role="menu"]')
				) {
					setKeyboardHighlightDismissed(false);
				}
				if (zone && "laneId" in zone && zone.laneId) {
					setActiveLaneId(zone.laneId);
				}
			}}
			onKeyDown={handleSurfaceKeyDown}
			onKeyDownCapture={handleSurfaceKeyDownCapture}
			onPointerLeave={() => {
				mouse.current = null;
			}}
			onPointerMove={(event) => {
				mouse.current = { x: event.clientX, y: event.clientY };
			}}
			ref={rootRef}
			tabIndex={-1}
		>
			<header aria-label={t("toolbarAria")} className={styles.toolbar} data-kanban-toolbar="" role="toolbar">
				<div className={styles.toolbarStart}>
					<SegmentedControl.Root<ViewMode>
						aria-label={t("viewModeLabel")}
						data-kanban-modes=""
						density="compact"
						onValueChange={([next]) => {
							if (next) setViewMode(next);
						}}
						value={[viewMode]}
					>
						<SegmentedControl.Item data-kanban-mode="board" value="board">
							<ViewColumn2Icon size={14} /> {t("modeBoard")}
						</SegmentedControl.Item>
						<SegmentedControl.Item data-kanban-mode="source" value="source">
							<CodeIcon size={14} /> {t("modeSource")}
						</SegmentedControl.Item>
					</SegmentedControl.Root>

					{live ? (
						<Activity
							state={live}
							items={items ?? undefined}
							revision={loaded.snapshot.revision}
							onLocate={(id) => {
								setManualNavigation((n) => n + 1);
								reveal(id);
							}}
						/>
					) : null}
					{!hasWrite || feedError ? (
						<Chip.Root data-kanban-readonly="">
							<Chip.Label>{t("readOnlyBadge")}</Chip.Label>
						</Chip.Root>
					) : !board.editable ? (
						<Chip.Root data-kanban-unsupported="">
							<Chip.Label>{t("unsupportedBadge")}</Chip.Label>
						</Chip.Root>
					) : null}

					{saving ? (
						<output className={styles.statusText} data-kanban-status="saving">
							{t("statusSaving")}
						</output>
					) : dirty ? (
						<output className={`${styles.statusText} ${styles.statusDirty}`} data-kanban-status="dirty">
							{t("statusModified")}
						</output>
					) : justSaved ? (
						<output className={`${styles.statusText} ${styles.statusSaved}`} data-kanban-status="saved">
							{t("statusSaved")}
						</output>
					) : null}
				</div>
				<div className={styles.toolbarEnd}>
					{viewMode === "board" && canEdit ? (
						<Button
							data-kanban-add-lane=""
							density="compact"
							disabled={!canMutate}
							hierarchy="secondary"
							iconStart={<AddIcon />}
							onClick={() => {
								if (guardOpenForm()) return;
								addLaneReturnSelectorRef.current = "[data-kanban-add-lane]";
								setActionError(undefined);
								setAddingLane({ draft: "" });
							}}
						>
							{t("addLaneButton")}
						</Button>
					) : null}

					{side && file ? (
						<Button
							aria-label={t("openInFilesAria", fileName)}
							data-kanban-open-files=""
							density="compact"
							hierarchy="secondary"
							iconStart={<DescriptionIcon />}
							onClick={() => {
								side.open(FilePane, {
									machine: file.machine,
									path: file.path,
								});
							}}
						>
							{t("openInFiles")}
						</Button>
					) : null}

					{io.thing ? (
						sendTarget ? (
							<SendToAgent {...share} target={sendTarget} />
						) : (
							<SendThingSnapshot {...share} session={session} />
						)
					) : sendTarget ? (
						<SendToAgent {...share} target={sendTarget} />
					) : null}

					{(!loaded.snapshot.writable || feedError) && conflict === null ? (
						dirty || hasOpenForm ? (
							<ConfirmPopover
								act={t("reloadConfirmAct")}
								onConfirm={async () => handleReloadDisk()}
								text={t(io.thing ? "reloadThingWarning" : "reloadConfirmText")}
								title={t("reloadConfirmTitle")}
								trigger={
									<Button
										data-kanban-reload-readonly=""
										density="compact"
										disabled={saving || loading}
										hierarchy="secondary"
										iconStart={<RefreshIcon />}
										pending={loading}
									>
										{t(io.thing ? "reloadThing" : "reloadDiskButton")}
									</Button>
								}
							/>
						) : (
							<Button
								data-kanban-reload-readonly=""
								density="compact"
								disabled={saving || loading}
								hierarchy="secondary"
								iconStart={<RefreshIcon />}
								onClick={handleReloadDisk}
								pending={loading}
							>
								{t(io.thing ? "reloadThing" : "reloadDiskButton")}
							</Button>
						)
					) : null}

					{board.editable && (dirty || hasOpenForm) ? (
						loaded.snapshot.writable && !feedError ? (
							<Button
								data-kanban-revert=""
								density="compact"
								disabled={saving || loading}
								hierarchy="tertiary"
								onClick={handleRevert}
							>
								{t("revertButton")}
							</Button>
						) : (
							<ConfirmPopover
								act={t("revertConfirmAct")}
								onConfirm={async () => handleRevert()}
								text={t("revertConfirmText")}
								title={t("reloadConfirmTitle")}
								trigger={
									<Button
										data-kanban-revert=""
										density="compact"
										disabled={saving || loading}
										hierarchy="tertiary"
									>
										{t("revertButton")}
									</Button>
								}
							/>
						)
					) : null}

					{loaded.snapshot.writable && board.editable ? (
						<Button
							data-kanban-save=""
							density="compact"
							disabled={!canMutate || !dirty || conflict !== null}
							hierarchy={dirty ? "primary" : "secondary"}
							onClick={() => void saveBoardNow()}
							pending={saving}
						>
							{t("saveButton")}
						</Button>
					) : null}

					<Popover.Root
						modal="trap-focus"
						popup={draftPopup({ ...shortcutPopup, onOpenChange: changeShortcutPopup })}
					>
						<Popover.Trigger
							render={
								<IconButton
									aria-label={t("shortcuts")}
									data-kanban-shortcuts-trigger=""
									density="compact"
									onClick={() => {
										shortcutInvoker.current = shortcutTrigger.current;
									}}
									ref={shortcutTrigger}
									title={t("shortcuts")}
								/>
							}
						>
							<KeyboardIcon />
						</Popover.Trigger>
						<ShortcutReference
							dataAttribute="data-kanban-shortcuts"
							footerAction={
								keySettings ? (
									<Link
										data-kanban-shortcut-settings=""
										href={modalHref(
											MeModalRoute,
											meRoute.format({ kind: "section", name: keySettings.name }),
										)}
										onClick={(event) => {
											if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
												shortcutPopup.onOpenChange(false);
											}
										}}
									>
										{t("shortcutPreferences")}
									</Link>
								) : undefined
							}
							groups={shortcutGroups}
							labels={{
								title: t("shortcuts"),
								close: t("shortcutClose"),
								action: t("shortcutAction"),
								shortcut: t("shortcutKey"),
								unassigned: t("shortcutUnassigned"),
								defaults: t("shortcutDefaults"),
							}}
							notes={[t("shortcutSettings"), t("shortcutFallbacks")]}
							pane={owningPaneRef}
						/>
					</Popover.Root>
				</div>
			</header>

			<div className={styles.editorBody} inert={shortcutPopup.open}>
				<LoadingStatus label={loading ? t("loading") : undefined} />
				<ErrorLine
					text={
						feedError === "access"
							? t("boardAccessLost")
							: feedError
								? t(io.thing ? "thingUnavailable" : "boardUnavailable")
								: actionError
					}
				/>
				<output className={styles.srStatus} aria-atomic="true" data-kanban-remote-status="">
					{remoteStatus ? <span key={remoteStatus.key}>{remoteStatus.text}</span> : null}
				</output>
				{shown && viewMode === "board" && live ? (
					<PeerOverlay
						root={rootRef}
						items={items ?? undefined}
						views={live.revision === loaded.snapshot.revision ? live.here : NO_PEERS}
						tab={liveTab}
						scope={JSON.stringify([loaded.workspace, loaded.key])}
						editing={hasOpenForm}
						revision={loaded.snapshot.revision}
						onLocate={reveal}
						pulse={live.activity[0]?.seq}
						manualNavigation={manualNavigation}
						dismissedGuide={dismissedGuide}
						onDismissGuide={setDismissedGuide}
					/>
				) : null}

				{!board.editable && board.unsupportedReason ? (
					<div className={styles.noticeBanner} data-kanban-unsupported-banner="" role="alert">
						<span>{board.unsupportedReason}</span>
					</div>
				) : null}

				{conflict ? (
					<div className={styles.noticeBanner} data-kanban-conflict="" role="alert">
						<span>
							{dirty || hasOpenForm
								? live?.activity[0]?.revision === conflict.remoteRevision && live.activity[0].actorName
									? t(
											io.thing ? "statusThingConflictActor" : "statusConflictActor",
											live.activity[0].actorName,
											live.activity[0].summary,
										)
									: t(io.thing ? "statusThingConflict" : "statusConflict")
								: t(io.thing ? "statusThingStale" : "statusStale")}
						</span>
						<div className={styles.noticeActions}>
							{dirty || hasOpenForm ? (
								<ConfirmPopover
									act={t("reloadConfirmAct")}
									onConfirm={async () => handleReloadDisk()}
									text={t(io.thing ? "reloadThingWarning" : "reloadConfirmText")}
									title={t("reloadConfirmTitle")}
									trigger={
										<Button
											data-kanban-reload-disk=""
											density="compact"
											disabled={loading || saving}
											hierarchy="secondary"
											pending={loading}
										>
											{t(io.thing ? "reloadThing" : "reloadDiskButton")}
										</Button>
									}
								/>
							) : (
								<Button
									data-kanban-reload-disk=""
									density="compact"
									disabled={loading || saving}
									hierarchy="secondary"
									onClick={handleReloadDisk}
									pending={loading}
								>
									{t(io.thing ? "reloadThing" : "reloadDiskButton")}
								</Button>
							)}
						</div>
					</div>
				) : null}

				{feedError && !dirty && !hasOpenForm ? null : viewMode === "source" ? (
					<section
						aria-label={t("modeSource")}
						className={styles.sourceContainer}
						data-kanban-source-view=""
						// biome-ignore lint/a11y/noNoninteractiveTabindex: A keyboard user must be able to focus and scroll Markdown source.
						tabIndex={0}
					>
						<RowNote>{t(io.thing ? "sourceThingReadOnlyNote" : "sourceReadOnlyNote")}</RowNote>
						<pre className={styles.sourcePre} data-kanban-source="" data-selectable="">
							{serializedDraft}
						</pre>
					</section>
				) : (
					<div className={styles.boardViewport} data-kanban-viewport="">
						{board.lanes.length === 0 && (!addingLane || !hasWrite) ? (
							<EmptyState.Root data-kanban-empty-board="">
								<EmptyState.Body>
									<EmptyState.Copy>
										<EmptyState.Description>{t("emptyBoard")}</EmptyState.Description>
									</EmptyState.Copy>
								</EmptyState.Body>
							</EmptyState.Root>
						) : (
							<div className={styles.lanesScroller} data-kanban-lanes="">
								{board.lanes.map((lane, laneIndex) => (
									<KanbanLaneColumn
										addingCardDraft={
											hasWrite && addingCard?.laneId === lane.id ? addingCard.draft : undefined
										}
										board={board}
										canEdit={canEdit}
										canMutate={canMutate}
										confirmDeleteOpen={!!hasWrite && confirmDeleteLaneId === lane.id}
										dragCancelSeq={dragCancelSeq}
										dragStateRef={dragStateRef}
										editingCard={hasWrite ? editingCard : null}
										key={lane.id}
										lane={lane}
										laneDeletable={canDeleteLane(board, lane.id)}
										laneIndex={laneIndex}
										laneSelected={selectedLaneId === lane.id && selectedCard === null}
										onApplyEditCard={(cardId) => {
											if (!canEdit) return;
											if (editingCard?.draft.trim()) {
												applyBoardMutation(updateCardTitle(board, lane.id, cardId, editingCard.draft));
											}
											setEditingCard(null);
											queueFocus(`[data-kanban-card="${CSS.escape(cardId)}"]`);
										}}
										onApplyRename={() => {
											if (!canEdit) return;
											if (renamingLane?.draft.trim()) {
												applyBoardMutation(renameLane(board, lane.id, renamingLane.draft));
											}
											setRenamingLane(null);
											const ret = renameReturnSelectorRef.current;
											renameReturnSelectorRef.current = null;
											queueFocus(
												ret,
												`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
												`[data-kanban-lane-menu="${CSS.escape(lane.id)}"]`,
											);
										}}
										onArchiveCard={(cardId, cardIndex) => performArchiveCard(lane, cardId, cardIndex)}
										onBoardLink={(linkTarget) => void handleFollowBoardLink(linkTarget)}
										onCancelAddCard={() => {
											if (!canEdit) return;
											setAddingCard(null);
											const ret = addCardReturnSelectorRef.current;
											addCardReturnSelectorRef.current = null;
											queueFocus(
												ret,
												`[data-kanban-add-card="${CSS.escape(lane.id)}"]`,
												`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
											);
										}}
										onCancelEditCard={(cardId) => {
											if (!canEdit) return;
											setEditingCard(null);
											queueFocus(`[data-kanban-card="${CSS.escape(cardId)}"]`);
										}}
										onCancelRename={() => {
											if (!canEdit) return;
											setRenamingLane(null);
											const ret = renameReturnSelectorRef.current;
											renameReturnSelectorRef.current = null;
											queueFocus(
												ret,
												`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
												`[data-kanban-lane-menu="${CSS.escape(lane.id)}"]`,
											);
										}}
										onChangeAddCard={(next) => {
											if (!canEdit) return;
											setAddingCard({ laneId: lane.id, draft: next });
										}}
										onChangeEditCard={(cardId, next) => {
											if (!canEdit) return;
											setEditingCard({ laneId: lane.id, cardId, draft: next });
										}}
										onChangeRename={(next) => {
											if (!canEdit) return;
											setRenamingLane({ laneId: lane.id, draft: next });
										}}
										onConfirmAddCard={() => {
											if (!canEdit || !addingCard?.draft.trim()) return;
											const res = addCard(board, lane.id, addingCard.draft);
											applyBoardMutation(res.board);
											setAddingCard(null);
											addCardReturnSelectorRef.current = null;
											if (res.cardId) {
												setSelectedCard({ laneId: lane.id, cardId: res.cardId });
												setSelectedLaneId(null);
												setSelectedArchiveId(null);
												queueFocus(`[data-kanban-card="${CSS.escape(res.cardId)}"]`);
											}
										}}
										onConfirmDeleteLane={() => performDeleteLane(lane, laneIndex)}
										onDeleteCard={(cardId, cardIndex) => performDeleteCard(lane, cardId, cardIndex)}
										onMoveCard={(fromLaneId, cardId, toLaneId, toIndex, keepFocus) =>
											performMoveCard(fromLaneId, cardId, toLaneId, toIndex, keepFocus)
										}
										onMoveLane={(toIndex, fromMenu) => {
											if (guardOpenForm()) return;
											setManualNavigation((n) => n + 1);
											queueFocus(
												fromMenu
													? `[data-kanban-lane-menu="${CSS.escape(lane.id)}"]`
													: `[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
												`[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`,
											);
											applyBoardMutation(moveLane(board, lane.id, toIndex));
										}}
										onRequestDeleteLane={(requireConfirm) =>
											requestDeleteLane(lane, laneIndex, requireConfirm)
										}
										onSelectCard={(cardId) => {
											setSelectedCard({ laneId: lane.id, cardId });
											setSelectedLaneId(null);
											setSelectedArchiveId(null);
										}}
										onSelectLane={() => {
											setSelectedLaneId(lane.id);
											setSelectedCard(null);
											setSelectedArchiveId(null);
										}}
										onStartAddCard={() => {
											if (guardOpenForm()) return;
											addCardReturnSelectorRef.current = `[data-kanban-add-card="${CSS.escape(lane.id)}"]`;
											setActionError(undefined);
											setAddingCard({ laneId: lane.id, draft: "" });
										}}
										onStartEditCard={(card) => {
											if (guardOpenForm()) return;
											setSelectedCard({ laneId: lane.id, cardId: card.id });
											setSelectedLaneId(null);
											setSelectedArchiveId(null);
											setEditingCard({ laneId: lane.id, cardId: card.id, draft: card.title });
										}}
										onStartRename={(fromMenu) => {
											if (guardOpenForm()) return;
											renameReturnSelectorRef.current = fromMenu
												? `[data-kanban-lane-menu="${CSS.escape(lane.id)}"]`
												: `[data-kanban-lane-focus="${CSS.escape(lane.id)}"]`;
											setRenamingLane({ laneId: lane.id, draft: lane.title });
										}}
										onToggleCard={(cardId) => {
											if (guardOpenForm()) return;
											applyBoardMutation(toggleCardChecked(board, lane.id, cardId));
										}}
										renamingDraft={
											hasWrite && renamingLane?.laneId === lane.id ? renamingLane.draft : undefined
										}
										selectedCard={selectedCard}
									/>
								))}

								{hasWrite && addingLane ? (
									<form
										className={`${styles.addLaneCard} ${styles.inlineForm}`}
										data-kanban-add-lane-form=""
										onSubmit={(event) => {
											event.preventDefault();
											if (!canEdit || !addingLane.draft.trim()) return;
											const nextBoard = addLane(board, addingLane.draft);
											const createdLane = nextBoard.lanes.at(-1);
											applyBoardMutation(nextBoard);
											setAddingLane(null);
											addLaneReturnSelectorRef.current = null;
											if (createdLane) {
												setActiveLaneId(createdLane.id);
												queueFocus(
													`[data-kanban-add-card="${CSS.escape(createdLane.id)}"]`,
													`[data-kanban-lane-focus="${CSS.escape(createdLane.id)}"]`,
												);
											}
										}}
									>
										<Field.Root disabled={!canEdit}>
											<Field.Label>{t("laneTitleLabel")}</Field.Label>
											<Input
												data-kanban-new-lane-input=""
												disabled={!canEdit}
												onKeyDown={(event) => {
													if (!canEdit || keepDraft(event.nativeEvent)) return;
													if (event.key === "Enter") {
														event.preventDefault();
														if (!addingLane.draft.trim()) return;
														const nextBoard = addLane(board, addingLane.draft);
														const createdLane = nextBoard.lanes.at(-1);
														applyBoardMutation(nextBoard);
														setAddingLane(null);
														addLaneReturnSelectorRef.current = null;
														if (createdLane) {
															setActiveLaneId(createdLane.id);
															queueFocus(
																`[data-kanban-add-card="${CSS.escape(createdLane.id)}"]`,
																`[data-kanban-lane-focus="${CSS.escape(createdLane.id)}"]`,
															);
														}
													} else if (event.key === "Escape") {
														event.preventDefault();
														holdEscapeCancel(event.currentTarget, event.nativeEvent);
														setAddingLane(null);
														const ret = addLaneReturnSelectorRef.current;
														addLaneReturnSelectorRef.current = null;
														queueFocus(ret, "[data-kanban-add-lane]", "[data-kanban-lane-focus]");
													}
												}}
												onValueChange={(next) => {
													if (!canEdit) return;
													setAddingLane({ draft: next });
												}}
												placeholder={t("laneTitlePlaceholder")}
												ref={addLaneInputRef}
												value={addingLane.draft}
											/>
										</Field.Root>
										<div className={styles.inlineFormActions}>
											<Button
												density="compact"
												disabled={!canEdit || !addingLane.draft.trim()}
												type="submit"
											>
												{t("confirmAddLane")}
											</Button>
											<Button
												density="compact"
												disabled={!canEdit}
												hierarchy="secondary"
												onClick={() => {
													if (!canEdit) return;
													setAddingLane(null);
													const ret = addLaneReturnSelectorRef.current;
													addLaneReturnSelectorRef.current = null;
													queueFocus(ret, "[data-kanban-add-lane]", "[data-kanban-lane-focus]");
												}}
												type="button"
											>
												{t("cancelEdit")}
											</Button>
										</div>
									</form>
								) : null}
							</div>
						)}

						{board.archive.length > 0 ? (
							<section className={styles.archiveSection} data-kanban-archive="">
								<div className={styles.archiveHeader}>
									<h4 className={styles.archiveTitle}>
										<ArchiveIcon aria-hidden="true" size={14} />
										<span>{t("archiveHeading", board.archive.length)}</span>
									</h4>
									<Button
										aria-expanded={showArchive}
										data-kanban-archive-toggle=""
										density="compact"
										hierarchy="tertiary"
										onClick={() =>
											setShowArchive((prev) => {
												const next = !prev;
												if (!next && focusZone?.kind === "archive") {
													queueFocus("[data-kanban-archive-toggle]");
												}
												return next;
											})
										}
									>
										{showArchive ? t("hideArchive") : t("showArchive")}
									</Button>
								</div>
								{showArchive ? (
									<div className={styles.archiveList}>
										{board.archive.map((item, archiveIndex) => {
											const summary = cardSummary(item.title);
											const isArchiveSelected = selectedArchiveId === item.id;
											return (
												<div
													className={`${styles.archiveRow}${isArchiveSelected ? ` ${styles.archiveRowSelected}` : ""}`}
													data-kanban-archived-card={item.id}
													key={item.id}
												>
													<button
														aria-label={t("archivedCardAria", summary)}
														aria-pressed={isArchiveSelected}
														className={styles.archiveCardButton}
														data-kanban-archive-item={item.id}
														onClick={() => {
															setSelectedArchiveId(item.id);
															setSelectedCard(null);
															setSelectedLaneId(null);
														}}
														type="button"
													>
														<span className={styles.archiveCardLabel}>{summary}</span>
													</button>
													{canEdit ? (
														<Button
															aria-label={t("restoreCardAria", summary)}
															density="compact"
															disabled={!canMutate}
															hierarchy="secondary"
															iconStart={<UnarchiveIcon />}
															onClick={() => performRestoreCard(item.id, archiveIndex)}
														>
															{t("restoreCardButton")}
														</Button>
													) : null}
												</div>
											);
										})}
									</div>
								) : null}
							</section>
						) : null}
					</div>
				)}
			</div>
		</div>
	);
}

// Match existing open Kanban tabs by decoded `{ machine, path }`, never by tab title.
function kanbanTabs(tabs: SessionTabs, spot: KanbanSpot | undefined) {
	if (!spot) {
		return tabs.views
			.filter((view) => view.closable && view.pane === `side:${KanbanPane.part}`)
			.map((view) => view.pane);
	}
	const key = kanbanPaneKey(spot);
	return closableSidePaneIds(tabs.views, KanbanPane.part, (piece) => {
		const parsed = kanbanPaneRoute.parse(piece);
		return Boolean(parsed && kanbanPaneKey(parsed.value) === key);
	});
}

export function KanbanSidePaneView({
	ThingSurface,
	...props
}: SidePartProps<KanbanPaneSpot | undefined> & { readonly ThingSurface: typeof KanbanThingSurface }) {
	const { session, conversation, route } = props;
	const side = useSessionSide();
	const { t } = useMessages(messages);
	const paneRef = useRef<HTMLElement>(null);
	const spot = route.value;
	if (isThingSpot<typeof KanbanBoardKind>(spot))
		return (
			<section className={styles.pane} data-kanban-thing-pane="" ref={paneRef}>
				<div className={styles.finderWrap}>
					<ThingEditorPicker
						kind={KanbanBoardKind}
						workspace={session}
						value={spot.thing}
						input={{}}
						labels={{ pick: t("pickThing"), empty: t("noThings"), make: t("makeThing"), name: t("kindTitle") }}
						canSwitch={() => Boolean(side)}
						onPick={(next) => side?.open(KanbanPane, next)}
					/>
				</div>
				<ThingSurface
					key={spot.thing}
					paneRef={paneRef}
					workspace={session}
					board={spot.thing}
					closeKey={kanbanPaneKey(spot)}
					sendTarget={{ session, conversation }}
				/>
			</section>
		);
	return <KanbanFilePane {...props} />;
}

function KanbanFilePane({ session, conversation, route }: SidePartProps<KanbanPaneSpot | undefined>) {
	const { t } = useMessages(messages);
	const paneRef = useRef<HTMLElement>(null);
	const tRef = useRef(t);
	useLayoutEffect(() => {
		tRef.current = t;
	});
	const hold = useHeld(KanbanService, {}, EMPTY_READ);
	const client = hold.kind === "ready" ? hold.held.plain : undefined;
	const tabs = useSessionTabs();
	const side = useSessionSide();
	const convLoc = useConversationLocation(session, conversation);
	const sessionMachine = convLoc.kind === "ready" ? (convLoc.chosen?.machine ?? undefined) : undefined;
	const sessionFolder = convLoc.kind === "ready" ? (convLoc.chosen?.folder ?? undefined) : undefined;

	const routeSpot = isThingSpot(route.value) ? undefined : (route.value as KanbanSpot | undefined);
	const routePath = routeSpot?.path;
	const routeMachine = routeSpot?.machine;
	const routeKey = kanbanPaneKey(routeSpot);

	const [pathInput, setPathInput] = useState(routePath ?? "");
	const [localSpot, setLocalSpot] = useState<KanbanSpot | undefined>(undefined);
	const [checkedRoute, setCheckedRoute] = useState<VerifiedRouteTarget | undefined>(undefined);
	const [loadErr, setLoadErr] = useState<string | undefined>(undefined);
	const [routeResolving, setRouteResolving] = useState(false);
	const [resolvingNavSeq, setResolvingNavSeq] = useState<number | null>(null);
	const [hasProtectedDraft, setHasProtectedDraft] = useState(false);
	const resolving = routeResolving || resolvingNavSeq !== null;

	const guardRef = useRef<(() => boolean) | undefined>(undefined);
	const lastVerifiedRef = useRef<{ readonly workspace: WorkspaceId; readonly spot: KanbanSpot } | null>(null);
	const replacingRef = useRef<{ from: PaneId; to: KanbanSpot } | null>(null);
	const navSeqRef = useRef(0);
	const navAbortRef = useRef<AbortController | null>(null);
	const resolvedNavRef = useRef<{ readonly seq: number; readonly spot: KanbanSpot } | null>(null);

	const cancelPendingNav = useCallback(() => {
		navSeqRef.current += 1;
		navAbortRef.current?.abort();
		navAbortRef.current = null;
		resolvedNavRef.current = null;
		setResolvingNavSeq(null);
	}, []);

	const beginNavigation = useCallback((showLoading = false): NavigationSlot & { readonly seq: number } => {
		navAbortRef.current?.abort();
		const controller = new AbortController();
		navAbortRef.current = controller;
		const seq = ++navSeqRef.current;
		resolvedNavRef.current = null;
		setResolvingNavSeq(showLoading ? seq : null);
		return {
			seq,
			isCurrent: () => !controller.signal.aborted && seq === navSeqRef.current,
			signal: controller.signal,
			cancel: () => {
				if (navSeqRef.current === seq) {
					navSeqRef.current += 1;
					resolvedNavRef.current = null;
				}
				controller.abort();
				setResolvingNavSeq((curr) => (curr === seq ? null : curr));
				if (navAbortRef.current === controller) {
					navAbortRef.current = null;
				}
			},
			finish: () => {
				setResolvingNavSeq((curr) => (curr === seq ? null : curr));
				if (navAbortRef.current === controller) {
					navAbortRef.current = null;
				}
			},
		};
	}, []);

	const handlePathInputChange = useCallback(
		(next: string) => {
			cancelPendingNav();
			setLoadErr(undefined);
			setPathInput(next);
		},
		[cancelPendingNav],
	);

	useEffect(() => {
		return () => {
			navAbortRef.current?.abort();
		};
	}, []);

	const onGuardChange = useCallback((next: (() => boolean) | undefined) => {
		guardRef.current = next;
		setHasProtectedDraft(Boolean(next));
	}, []);

	useEffect(() => {
		const move = replacingRef.current;
		if (!tabs || !move || tabs.shown === move.from) return;
		replacingRef.current = null;
		if (!guardRef.current && kanbanTabs(tabs, move.to).includes(tabs.shown)) {
			tabs.close([move.from]);
		}
	}, [tabs]);

	const activeSpot = localSpot ?? routeSpot;
	const picker = useWorkspaceMachinePicker(session, activeSpot?.machine ?? sessionMachine);
	const effectiveMachine = picker.machine;
	// Never pass a session folder that belongs to a different machine!
	const effectiveFolder =
		effectiveMachine !== undefined && effectiveMachine === sessionMachine ? sessionFolder : undefined;

	useEffect(() => {
		cancelPendingNav();
		if (!guardRef.current) {
			if (!routeKey) {
				setPathInput("");
			} else if (routePath) {
				setPathInput(routePath);
			}
			setLocalSpot(undefined);
		}
		setLoadErr(undefined);
	}, [cancelPendingNav, routeKey, routePath]);

	const resolvePath = useCallback(
		async (path: string, context: Context) => {
			if (!client) return undefined;
			if (!effectiveMachine) {
				setLoadErr(tRef.current("selectMachineFirst"));
				return undefined;
			}
			const nav = beginNavigation(true);
			const onCallerAbort = () => nav.cancel();
			if (context.abortSignal?.aborted) {
				nav.cancel();
				return undefined;
			}
			context.abortSignal?.addEventListener("abort", onCallerAbort, { once: true });

			setLoadErr(undefined);
			try {
				const target = await client.resolveTarget(
					{
						workspace: session,
						machine: effectiveMachine,
						...(effectiveFolder !== undefined ? { folder: effectiveFolder } : {}),
						target: path,
					},
					withAbortSignal(nav.signal, context),
				);
				if (!nav.isCurrent() || context.abortSignal?.aborted) {
					return undefined;
				}
				if (target.kind === "missing") {
					setLoadErr(tRef.current("missingBoard"));
					return undefined;
				}
				if (target.kind === "invalid") {
					setLoadErr(target.error);
					return undefined;
				}
				if (target.kind === "board") {
					// Re-check draft guard after async resolution so edits started while resolving are never replaced!
					if (guardRef.current?.()) return undefined;
					resolvedNavRef.current = {
						seq: nav.seq,
						spot: { machine: target.machine, path: target.resolvedPath },
					};
				}
				return {
					kind: target.kind === "directory" ? ("directory" as const) : ("file" as const),
					machine: target.machine,
					path: target.resolvedPath,
				};
			} catch (err) {
				if (nav.isCurrent() && !context.abortSignal?.aborted) {
					setLoadErr(errorMessage(err));
				}
				return undefined;
			} finally {
				context.abortSignal?.removeEventListener("abort", onCallerAbort);
				nav.finish();
			}
		},
		[beginNavigation, client, effectiveFolder, effectiveMachine, session],
	);

	const hasLocalSpot = localSpot !== undefined;

	// Verify restored and agent-opened route targets via the service, bound strictly to route identity
	// `(session, routeMachine, routePath)` — never `t`, so live language switches never re-probe or drop drafts!
	useEffect(() => {
		if (!client || !routePath || !routeMachine || hasLocalSpot) {
			setRouteResolving(false);
			if ((!routePath || !routeMachine) && !guardRef.current) {
				setCheckedRoute(undefined);
			}
			return;
		}
		const controller = new AbortController();
		setRouteResolving(true);
		setLoadErr(undefined);
		void client
			.resolveTarget(
				{
					workspace: session,
					machine: routeMachine,
					target: routePath,
				},
				withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
			)
			.then(
				(res) => {
					if (controller.signal.aborted) return;
					setRouteResolving(false);
					const pinned =
						guardRef.current && lastVerifiedRef.current?.workspace === session
							? lastVerifiedRef.current.spot
							: undefined;
					const isSameAsPinnedRoute =
						pinned !== undefined && pinned.machine === routeMachine && pinned.path === routePath;
					if (res.kind === "board") {
						// Restored/route targets must already be canonical (`res.resolvedPath === routePath`).
						// Explicit picker/link alias opens canonicalize the route via `commitReplaceSpot`/`openLinkedBoard`
						// first, so refusing a mismatch here blocks silent symlink retargeting (`A -> B`) before opening `B`!
						if (res.machine !== routeMachine || res.resolvedPath !== routePath) {
							if (pinned) {
								guardRef.current?.();
							}
							if (!isSameAsPinnedRoute) {
								setCheckedRoute(undefined);
							}
							setLoadErr(tRef.current("boardRetargeted"));
							return;
						}
						const nextSpot = { machine: res.machine, path: res.resolvedPath };
						if (pinned && (pinned.machine !== nextSpot.machine || pinned.path !== nextSpot.path)) {
							guardRef.current?.();
						}
						// Keep verified `nextSpot` recorded so releasing the guard on `A` (via Revert or Save)
						// transitions smoothly to `B` without dropping the editor!
						setCheckedRoute({
							workspace: session,
							routeMachine,
							routePath,
							resolved: nextSpot,
						});
					} else {
						if (pinned && !isSameAsPinnedRoute) {
							guardRef.current?.();
						}
						if (!isSameAsPinnedRoute) {
							setCheckedRoute(undefined);
						}
						if (res.kind === "directory") {
							const dir = res.resolvedPath.endsWith("/") ? res.resolvedPath : `${res.resolvedPath}/`;
							if (!guardRef.current) {
								setPathInput((curr) => (curr === routePath ? dir : curr));
							}
						} else if (res.kind === "missing") {
							setLoadErr(tRef.current("missingBoard"));
						} else if (res.kind === "invalid") {
							setLoadErr(res.error);
						}
					}
				},
				(err) => {
					if (controller.signal.aborted) return;
					setRouteResolving(false);
					const pinned =
						guardRef.current && lastVerifiedRef.current?.workspace === session
							? lastVerifiedRef.current.spot
							: undefined;
					const isSameAsPinnedRoute =
						pinned !== undefined && pinned.machine === routeMachine && pinned.path === routePath;
					if (pinned && !isSameAsPinnedRoute) {
						guardRef.current?.();
					}
					if (!isSameAsPinnedRoute) {
						setCheckedRoute(undefined);
					}
					setLoadErr(errorMessage(err));
				},
			);
		return () => {
			controller.abort();
			setRouteResolving(false);
		};
	}, [client, hasLocalSpot, routeMachine, routePath, session]);

	const rawVerifiedSpot =
		localSpot ??
		(checkedRoute &&
		checkedRoute.workspace === session &&
		checkedRoute.routeMachine === routeMachine &&
		checkedRoute.routePath === routePath
			? checkedRoute.resolved
			: undefined);

	const isProtected = hasProtectedDraft || Boolean(guardRef.current);
	const verifiedSpot =
		isProtected && lastVerifiedRef.current?.workspace === session ? lastVerifiedRef.current.spot : rawVerifiedSpot;

	if (verifiedSpot) {
		lastVerifiedRef.current = { workspace: session, spot: verifiedSpot };
	} else {
		lastVerifiedRef.current = null;
	}

	const verifiedKey = kanbanPaneKey(verifiedSpot);
	const prevVerifiedKeyRef = useRef(verifiedKey);
	useEffect(() => {
		if (prevVerifiedKeyRef.current === verifiedKey) return;
		prevVerifiedKeyRef.current = verifiedKey;
		if (verifiedSpot) {
			setPathInput(verifiedSpot.path);
			setLoadErr(undefined);
		} else {
			setPathInput(routePath ?? "");
		}
	}, [routePath, verifiedKey, verifiedSpot]);

	const commitReplaceSpot = useCallback(
		(nextSpot: KanbanSpot) => {
			if (guardRef.current?.()) return;
			setLoadErr(undefined);
			setPathInput(nextSpot.path);

			if (!side || !tabs) {
				setLocalSpot(nextSpot);
				return;
			}
			const sources = kanbanTabs(tabs, routeSpot);
			const from = sources.length === 1 ? sources[0] : undefined;
			if (!from) return;
			if (kanbanPaneKey(routeSpot) === kanbanPaneKey(nextSpot)) {
				setCheckedRoute({
					workspace: session,
					routeMachine: nextSpot.machine,
					routePath: nextSpot.path,
					resolved: nextSpot,
				});
				return;
			}
			replacingRef.current = { from, to: nextSpot };
			const existing = kanbanTabs(tabs, nextSpot)[0];
			if (existing) tabs.show(existing);
			else route.replace(nextSpot);
		},
		[route, routeSpot, session, side, tabs],
	);

	const replaceBoardInPane = useCallback(
		(path: string, machine = effectiveMachine) => {
			if (!machine) {
				setLoadErr(tRef.current("selectMachineFirst"));
				return;
			}
			if (guardRef.current?.()) return;

			// Fast-path when `resolvePath` already canonicalized this exact navigation request at `navSeqRef.current`.
			const preResolved = resolvedNavRef.current;
			if (
				preResolved &&
				preResolved.seq === navSeqRef.current &&
				preResolved.spot.machine === machine &&
				preResolved.spot.path === path
			) {
				resolvedNavRef.current = null;
				commitReplaceSpot(preResolved.spot);
				return;
			}

			// Otherwise (e.g. clicking a typeahead candidate directly), canonicalize under unified `beginNavigation(true)`!
			if (!client) return;
			const nav = beginNavigation(true);
			setLoadErr(undefined);

			void client
				.resolveTarget(
					{
						workspace: session,
						machine,
						...(effectiveFolder !== undefined && machine === sessionMachine ? { folder: effectiveFolder } : {}),
						target: path,
					},
					withAbortSignal(nav.signal, BACKGROUND_CONTEXT),
				)
				.then(
					(res) => {
						if (!nav.isCurrent()) return;
						if (res.kind === "board") {
							commitReplaceSpot({ machine: res.machine, path: res.resolvedPath });
						} else if (res.kind === "missing") {
							setLoadErr(tRef.current("missingBoard"));
						} else if (res.kind === "invalid") {
							setLoadErr(res.error);
						}
					},
					(err) => {
						if (!nav.isCurrent()) return;
						setLoadErr(errorMessage(err));
					},
				)
				.finally(() => {
					nav.finish();
				});
		},
		[beginNavigation, client, commitReplaceSpot, effectiveFolder, effectiveMachine, session, sessionMachine],
	);

	// Following a board link opens (or focuses) a kept tab for the target board without replacing a dirty current board.
	const openLinkedBoard = useCallback(
		(spot: KanbanSpot) => {
			cancelPendingNav();
			if (tabs) {
				const existing = kanbanTabs(tabs, spot)[0];
				if (existing) {
					tabs.show(existing);
					return;
				}
			}
			if (side) {
				side.open(KanbanPane, spot);
				return;
			}
			if (guardRef.current?.()) return;
			setPathInput(spot.path);
			setLocalSpot(spot);
		},
		[cancelPendingNav, side, tabs],
	);

	if (hold.kind === "loading") {
		return (
			<div className={styles.pane} data-kanban-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.pane} data-kanban-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.pane} data-kanban-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.pane}
			data-coding-session={session as SessionId}
			data-kanban-pane="ready"
			ref={paneRef}
		>
			<div className={styles.finderWrap}>
				<ThingEditorPicker
					kind={KanbanBoardKind}
					workspace={session}
					input={{}}
					labels={{ pick: t("pickThing"), empty: t("noThings"), make: t("makeThing"), name: t("kindTitle") }}
					canSwitch={() => Boolean(side) || !guardRef.current?.()}
					onPick={(next) => (side ? side.open(KanbanPane, next) : route.go(next))}
				/>
				<WorkspaceMachinePicker
					picker={picker}
					sessionMachine={sessionMachine}
					label={t("pickMachine")}
					onChange={cancelPendingNav}
				/>
				<WorkspacePathFinder
					findFiles={effectiveMachine ? hold.held.plain.findFiles : undefined}
					folder={effectiveFolder}
					folderLabel={t("typeaheadFolder")}
					machine={effectiveMachine}
					noMatchesLabel={t("typeaheadNoMatches")}
					onChange={handlePathInputChange}
					onOpenFile={replaceBoardInPane}
					openLabel={t("openFileButton")}
					placeholder={t("pathPlaceholder")}
					resolvePath={resolvePath}
					value={pathInput}
					workspace={session}
				/>
			</div>

			<ErrorLine text={loadErr} />
			<LoadingStatus label={resolving ? t("loading") : undefined} />

			{verifiedSpot ? (
				<KanbanBoardEditor
					beginNavigation={beginNavigation}
					client={hold.held.plain}
					closeKey={kanbanPaneKey(routeSpot ?? verifiedSpot)}
					key={`${session}:${verifiedSpot.machine}:${verifiedSpot.path}`}
					onGuardChange={onGuardChange}
					onOpenBoard={openLinkedBoard}
					paneRef={paneRef}
					sendTarget={{ session, conversation }}
					target={verifiedSpot}
					workspace={session}
				/>
			) : (
				<EmptyState.Root data-kanban-empty-pane="">
					<EmptyState.Body>
						<EmptyState.Copy>
							<EmptyState.Description>
								{effectiveMachine ? t("emptyPane") : t("selectMachineFirst")}
							</EmptyState.Description>
						</EmptyState.Copy>
					</EmptyState.Body>
				</EmptyState.Root>
			)}
		</section>
	);
}
