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
	ConfirmPopover,
	DescriptionIcon,
	ErrorLine,
	type Held,
	LinkIcon,
	Menu,
	MoreHorizIcon,
	NotAvailable,
	RefreshIcon,
	RowNote,
	UnarchiveIcon,
	useHeld,
	useMessages,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { type SessionTabs, useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
import { type PaneId, usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type FormEvent,
	type KeyboardEvent,
	type MutableRefObject,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { keepDraft } from "../../shared/draft-keys/draft-keys.ts";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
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
import { KanbanThingSurface } from "./thing.web.tsx";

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

	const laneIdx = allLanes.findIndex((item) => item.id === lane.id);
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

	const handleGripKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (!canEdit || isEditing) return;

		if (event.altKey && !event.ctrlKey && !event.metaKey) {
			if (event.key === "ArrowUp" && cardIndex > 0) {
				event.preventDefault();
				onMoveCard(lane.id, cardIndex - 1, true, card.id);
				return;
			}
			if (event.key === "ArrowDown" && cardIndex < lane.cards.length - 1) {
				event.preventDefault();
				onMoveCard(lane.id, cardIndex + 1, true, card.id);
				return;
			}
			if (event.key === "ArrowLeft" && laneIdx > 0) {
				event.preventDefault();
				onMoveCard(allLanes[laneIdx - 1]!.id, undefined, true, card.id);
				return;
			}
			if (event.key === "ArrowRight" && laneIdx >= 0 && laneIdx < allLanes.length - 1) {
				event.preventDefault();
				onMoveCard(allLanes[laneIdx + 1]!.id, undefined, true, card.id);
				return;
			}
		}

		if (!event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "e" || event.key === "F2")) {
			event.preventDefault();
			onStartEdit();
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
					onKeyDown={handleGripKeyDown}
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
										event.stopPropagation();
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
	| { readonly kind: "deleteEmpty" };

interface KanbanLaneColumnProps {
	readonly lane: KanbanLane;
	readonly laneIndex: number;
	readonly board: KanbanBoardDocument;
	readonly canEdit: boolean;
	readonly canMutate: boolean;
	readonly laneDeletable: boolean;
	readonly selectedCard: { readonly laneId: string; readonly cardId: string } | null;
	readonly editingCard: { readonly laneId: string; readonly cardId: string; readonly draft: string } | null;
	readonly addingCardDraft: string | undefined;
	readonly renamingDraft: string | undefined;
	readonly confirmDeleteOpen: boolean;
	readonly dragStateRef: MutableRefObject<DragCardState | null>;
	readonly onStartRename: () => void;
	readonly onChangeRename: (next: string) => void;
	readonly onApplyRename: () => void;
	readonly onCancelRename: () => void;
	readonly onMoveLane: (toIndex: number) => void;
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
	selectedCard,
	editingCard,
	addingCardDraft,
	renamingDraft,
	confirmDeleteOpen,
	dragStateRef,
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

	const isRenaming = renamingDraft !== undefined;
	const isAddingCard = addingCardDraft !== undefined;

	useEffect(() => {
		if (isRenaming && renameInputRef.current) {
			renameInputRef.current.focus();
			renameInputRef.current.select();
		}
	}, [isRenaming]);

	useEffect(() => {
		if (isAddingCard && addCardInputRef.current) {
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
				onStartRename();
				break;
			case "moveLeft":
				onMoveLane(laneIndex - 1);
				break;
			case "moveRight":
				onMoveLane(laneIndex + 1);
				break;
			case "deleteEmpty":
				onRequestDeleteLane(false);
				break;
		}
	};

	return (
		<section
			aria-label={lane.title}
			className={`${styles.lane}${dropActive ? ` ${styles.laneDropActive}` : ""}`}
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
									if (event.key === "Escape") {
										event.preventDefault();
										event.stopPropagation();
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
							<h3 className={styles.laneTitle}>{lane.title}</h3>
							<span className={styles.laneCount}>{lane.cards.length}</span>
						</div>

						{canEdit ? (
							<Stack align="center" direction="row" gap="xxSmall">
								{confirmDeleteOpen && laneDeletable && canMutate ? (
									<ConfirmPopover
										act={t("deleteLaneConfirmAct")}
										onConfirm={async () => onConfirmDeleteLane()}
										text={t("deleteLaneConfirmText", lane.title, lane.cards.length)}
										title={t("deleteLaneConfirmTitle")}
										trigger={
											<Button
												data-kanban-confirm-delete-lane={lane.id}
												density="compact"
												hierarchy="secondary"
											>
												{t("deleteLaneConfirmAct")}
											</Button>
										}
									/>
								) : null}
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
														if (lane.cards.length === 0) {
															pendingLaneMenu.current = { kind: "deleteEmpty" };
														} else {
															onRequestDeleteLane(true);
														}
													}}
												>
													{t("deleteLaneMenu")}
												</Menu.Item>
											</Menu.Popup>
										</Menu.Positioner>
									</Menu.Portal>
								</Menu.Root>
							</Stack>
						) : null}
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
										event.stopPropagation();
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

export function KanbanEditorSurface({
	workspace,
	io,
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
	tRef.current = t;
	const onGuardChangeRef = useRef(onGuardChange);
	onGuardChangeRef.current = onGuardChange;
	const side = useSessionSide();
	const readable = access?.readable ?? true;
	const nativeThing = access !== undefined;
	const shown = usePaneShown() && readable;
	const rootRef = useRef<HTMLDivElement>(null);
	const mouse = useRef<{ x: number; y: number } | null>(null);
	const pendingReveal = useRef<string>(undefined);
	const [dismissedGuide, setDismissedGuide] = useState<string>();
	const [feedError, setFeedError] = useState<"access" | "unavailable">();
	const [remoteStatus, setRemoteStatus] = useState<{ key: string; text: string }>();
	const [manualNavigation, setManualNavigation] = useState(0);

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
	loadedRef.current = loaded;
	const [board, setBoard] = useState<KanbanBoardDocument | null>(null);

	const [viewMode, setViewMode] = useState<ViewMode>("board");
	const [saving, setSaving] = useState(false);
	const [saveRefused, setSaveRefused] = useState(false);
	const [justSaved, setJustSaved] = useState(false);
	const [actionError, setActionError] = useState<string | undefined>(undefined);
	const [conflict, setConflict] = useState<ConflictState | null>(null);

	const [selectedCard, setSelectedCard] = useState<{ laneId: string; cardId: string } | null>(null);
	const [editingCard, setEditingCard] = useState<{ laneId: string; cardId: string; draft: string } | null>(null);
	const [addingCard, setAddingCard] = useState<{ laneId: string; draft: string } | null>(null);
	const [addingLane, setAddingLane] = useState<{ draft: string } | null>(null);
	const [renamingLane, setRenamingLane] = useState<{ laneId: string; draft: string } | null>(null);
	const [confirmDeleteLaneId, setConfirmDeleteLaneId] = useState<string | null>(null);
	const [showArchive, setShowArchive] = useState(false);

	const dragStateRef = useRef<DragCardState | null>(null);
	const autosaveTimerRef = useRef<number | null>(null);
	const pendingFocusSelectorRef = useRef<string | null>(null);
	const addLaneInputRef = useRef<HTMLInputElement>(null);
	const localLinkSeqRef = useRef(0);
	const localLinkAbortRef = useRef<AbortController | null>(null);

	const clearAutosaveTimer = useCallback(() => {
		if (autosaveTimerRef.current !== null) {
			window.clearTimeout(autosaveTimerRef.current);
			autosaveTimerRef.current = null;
		}
	}, []);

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
		const selector = pendingFocusSelectorRef.current;
		if (!selector) return;
		pendingFocusSelectorRef.current = null;
		const el = rootRef.current?.querySelector<HTMLElement>(selector);
		el?.focus();
	});

	useEffect(() => {
		if (isAddingLaneOpen && addLaneInputRef.current) {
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
	status.current = { dirty, hasOpenForm, saving, loading };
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
			dragStateRef.current = null;
			setLoaded({ ...current, snapshot: snap, initialBoard });
			setBoard(initialBoard);
			setConflict(null);
			setJustSaved(false);
			setSelectedCard((old) =>
				old && initialBoard.lanes.some((l) => l.id === old.laneId && l.cards.some((c) => c.id === old.cardId))
					? old
					: null,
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
			"[data-kanban-card-textarea], [data-kanban-new-card-input], [data-kanban-new-lane-input], [data-kanban-lane-rename] input",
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
		setBoard(loaded.initialBoard);
		setEditingCard(null);
		setAddingCard(null);
		setAddingLane(null);
		setRenamingLane(null);
		setConfirmDeleteLaneId(null);
		setActionError(undefined);
		setSaveRefused(false);
		setJustSaved(false);
	}, [loaded, loading, saving]);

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

	const focusAdjacentAfterCardRemoval = useCallback((lane: KanbanLane, removedIndex: number) => {
		const remaining = lane.cards.filter((_, idx) => idx !== removedIndex);
		const neighbor = remaining[Math.min(removedIndex, remaining.length - 1)];
		if (neighbor) {
			pendingFocusSelectorRef.current = `[data-kanban-card="${CSS.escape(neighbor.id)}"]`;
			return;
		}
		pendingFocusSelectorRef.current = `[data-kanban-add-card="${CSS.escape(lane.id)}"]`;
	}, []);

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
		<div
			className={styles.editorRoot}
			data-kanban-board={io.label}
			data-kanban-editable={canEdit ? "true" : "false"}
			onPointerMove={(event) => {
				mouse.current = { x: event.clientX, y: event.clientY };
			}}
			onPointerLeave={() => {
				mouse.current = null;
			}}
			onKeyDownCapture={(event) => {
				if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
					event.preventDefault();
					event.stopPropagation();
					if (canMutate && dirty && !conflict) {
						void saveBoardNow();
					}
				}
			}}
			ref={rootRef}
		>
			<header className={styles.toolbar} data-kanban-toolbar="">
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
				</div>
			</header>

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
				<div className={styles.sourceContainer} data-kanban-source-view="">
					<RowNote>{t(io.thing ? "sourceThingReadOnlyNote" : "sourceReadOnlyNote")}</RowNote>
					<pre className={styles.sourcePre} data-kanban-source="" data-selectable="">
						{serializedDraft}
					</pre>
				</div>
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
									addingCardDraft={hasWrite && addingCard?.laneId === lane.id ? addingCard.draft : undefined}
									board={board}
									canEdit={canEdit}
									canMutate={canMutate}
									confirmDeleteOpen={!!hasWrite && confirmDeleteLaneId === lane.id}
									dragStateRef={dragStateRef}
									editingCard={hasWrite ? editingCard : null}
									key={lane.id}
									lane={lane}
									laneDeletable={canDeleteLane(board, lane.id)}
									laneIndex={laneIndex}
									onApplyEditCard={(cardId) => {
										if (!canEdit) return;
										if (editingCard?.draft.trim()) {
											applyBoardMutation(updateCardTitle(board, lane.id, cardId, editingCard.draft));
										}
										setEditingCard(null);
										pendingFocusSelectorRef.current = `[data-kanban-card="${CSS.escape(cardId)}"]`;
									}}
									onApplyRename={() => {
										if (!canEdit) return;
										if (renamingLane?.draft.trim()) {
											applyBoardMutation(renameLane(board, lane.id, renamingLane.draft));
										}
										setRenamingLane(null);
										pendingFocusSelectorRef.current = `[data-kanban-lane-menu="${CSS.escape(lane.id)}"]`;
									}}
									onArchiveCard={(cardId, cardIndex) => {
										if (!canEdit || guardOpenForm()) return;
										focusAdjacentAfterCardRemoval(lane, cardIndex);
										setShowArchive(true);
										applyBoardMutation(archiveCard(board, lane.id, cardId));
									}}
									onBoardLink={(linkTarget) => void handleFollowBoardLink(linkTarget)}
									onCancelAddCard={() => {
										if (!canEdit) return;
										setAddingCard(null);
										pendingFocusSelectorRef.current = `[data-kanban-add-card="${CSS.escape(lane.id)}"]`;
									}}
									onCancelEditCard={(cardId) => {
										if (!canEdit) return;
										setEditingCard(null);
										pendingFocusSelectorRef.current = `[data-kanban-card="${CSS.escape(cardId)}"]`;
									}}
									onCancelRename={() => {
										if (!canEdit) return;
										setRenamingLane(null);
										pendingFocusSelectorRef.current = `[data-kanban-lane-menu="${CSS.escape(lane.id)}"]`;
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
										if (res.cardId) {
											setSelectedCard({ laneId: lane.id, cardId: res.cardId });
											pendingFocusSelectorRef.current = `[data-kanban-card="${CSS.escape(res.cardId)}"]`;
										}
									}}
									onConfirmDeleteLane={() => {
										if (guardOpenForm() || !canDeleteLane(board, lane.id)) return;
										setConfirmDeleteLaneId(null);
										if (selectedCard?.laneId === lane.id) setSelectedCard(null);
										applyBoardMutation(deleteLane(board, lane.id));
									}}
									onDeleteCard={(cardId, cardIndex) => {
										if (guardOpenForm()) return;
										focusAdjacentAfterCardRemoval(lane, cardIndex);
										if (selectedCard?.cardId === cardId) setSelectedCard(null);
										applyBoardMutation(deleteCard(board, lane.id, cardId));
									}}
									onMoveCard={(fromLaneId, cardId, toLaneId, toIndex, keepFocus) => {
										if (guardOpenForm()) return;
										if (keepFocus) {
											pendingFocusSelectorRef.current = `[data-kanban-card="${CSS.escape(cardId)}"]`;
										}
										setSelectedCard({ laneId: toLaneId, cardId });
										applyBoardMutation(
											moveCard(board, {
												cardId,
												fromLaneId,
												toLaneId,
												...(toIndex !== undefined ? { toIndex } : {}),
											}),
										);
									}}
									onMoveLane={(toIndex) => {
										if (guardOpenForm()) return;
										applyBoardMutation(moveLane(board, lane.id, toIndex));
									}}
									onRequestDeleteLane={(requireConfirm) => {
										if (guardOpenForm() || !canDeleteLane(board, lane.id)) return;
										if (requireConfirm) {
											setConfirmDeleteLaneId(lane.id);
										} else {
											if (selectedCard?.laneId === lane.id) setSelectedCard(null);
											applyBoardMutation(deleteLane(board, lane.id));
										}
									}}
									onSelectCard={(cardId) => setSelectedCard({ laneId: lane.id, cardId })}
									onStartAddCard={() => {
										if (guardOpenForm()) return;
										setActionError(undefined);
										setAddingCard({ laneId: lane.id, draft: "" });
									}}
									onStartEditCard={(card) => {
										if (guardOpenForm()) return;
										setSelectedCard({ laneId: lane.id, cardId: card.id });
										setEditingCard({ laneId: lane.id, cardId: card.id, draft: card.title });
									}}
									onStartRename={() => {
										if (guardOpenForm()) return;
										setRenamingLane({ laneId: lane.id, draft: lane.title });
									}}
									onToggleCard={(cardId) => {
										if (guardOpenForm()) return;
										applyBoardMutation(toggleCardChecked(board, lane.id, cardId));
									}}
									renamingDraft={hasWrite && renamingLane?.laneId === lane.id ? renamingLane.draft : undefined}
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
										if (createdLane) {
											pendingFocusSelectorRef.current = `[data-kanban-add-card="${CSS.escape(createdLane.id)}"]`;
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
												if (event.key === "Escape") {
													event.preventDefault();
													event.stopPropagation();
													setAddingLane(null);
													pendingFocusSelectorRef.current = "[data-kanban-add-lane]";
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
										<Button density="compact" disabled={!canEdit || !addingLane.draft.trim()} type="submit">
											{t("confirmAddLane")}
										</Button>
										<Button
											density="compact"
											disabled={!canEdit}
											hierarchy="secondary"
											onClick={() => {
												if (!canEdit) return;
												setAddingLane(null);
												pendingFocusSelectorRef.current = "[data-kanban-add-lane]";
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
									data-kanban-archive-toggle=""
									density="compact"
									hierarchy="tertiary"
									onClick={() => setShowArchive((prev) => !prev)}
								>
									{showArchive ? t("hideArchive") : t("showArchive")}
								</Button>
							</div>
							{showArchive ? (
								<div className={styles.archiveList}>
									{board.archive.map((item) => {
										const summary = cardSummary(item.title);
										return (
											<div className={styles.archiveRow} data-kanban-archived-card={item.id} key={item.id}>
												<span className={styles.archiveCardLabel}>{summary}</span>
												{canEdit ? (
													<Button
														aria-label={t("restoreCardAria", summary)}
														density="compact"
														disabled={!canMutate}
														hierarchy="secondary"
														iconStart={<UnarchiveIcon />}
														onClick={() => {
															if (guardOpenForm()) return;
															applyBoardMutation(restoreArchivedCard(board, item.id));
														}}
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

export function KanbanSidePane(props: SidePartProps<KanbanPaneSpot | undefined>) {
	const { session, conversation, route } = props;
	const side = useSessionSide();
	const { t } = useMessages(messages);
	const spot = route.value;
	if (isThingSpot<typeof KanbanBoardKind>(spot))
		return (
			<section className={styles.pane} data-kanban-thing-pane="">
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
				<KanbanThingSurface
					key={spot.thing}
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
	const tRef = useRef(t);
	tRef.current = t;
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
