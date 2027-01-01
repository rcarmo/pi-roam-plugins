// Shared wire schemas, spot helpers, `KanbanToolsKind`, `KanbanService`, `KanbanBoardFeed` and `KanbanAgentService`
// contracts for `rcarmo.kanban`.

import {
	admin,
	arr,
	bool,
	Caller,
	checkValue,
	editor,
	type IdOf,
	int,
	isFullPath,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { thingCloseContract } from "../../shared/pane-close/thing-close.ts";
import {
	FindFilesInputSchema,
	FindFilesResultSchema,
	TypeaheadItemSchema,
} from "../../shared/workspace-finder/schema.ts";
import {
	KANBAN_MAX_BYTES,
	MAX_CARD_TITLE_CHARS,
	MAX_DIFF_ITEMS,
	MAX_EXCERPT_CHARS,
	MAX_KANBAN_BATCH_OPS,
	MAX_LANE_TITLE_CHARS,
} from "./board-ops.ts";
import { messages } from "./messages.ts";
import { kanbanPlugin } from "./plugin.ts";

export {
	addCard,
	addLane,
	archiveCard,
	canDeleteLane,
	deleteArchivedCard,
	deleteCard,
	deleteLane,
	escapeCardLine,
	type KanbanBoardDocument,
	type KanbanCard,
	type KanbanLane,
	makeKanbanId,
	moveCard,
	moveLane,
	normalizeCardTitle,
	normalizeLaneTitle,
	parseKanbanMarkdown,
	renameLane,
	restoreArchivedCard,
	serializeKanbanMarkdown,
	setCardChecked,
	toggleCardChecked,
	unescapeCardLine,
	updateCardTitle,
} from "./board-format.ts";
export {
	type BoardLinkResolution,
	type CardInlineToken,
	defaultBoardLinkLabel,
	isKanbanBoardPath,
	KANBAN_SUFFIX,
	type ParsedWikiLink,
	parseWikiLinkInner,
	resolveBoardLinkTargetPath,
	tokenizeCardInline,
} from "./board-links.ts";
export {
	type ActiveCardSelector,
	type AppliedKanbanBatch,
	type ArchiveCardSelector,
	applyKanbanOperations,
	assignRevisionIds,
	type BoardChangeItem,
	type BoardChangeKind,
	type BoardDiffSummary,
	type BoardLinkRef,
	cardFirstLineExcerpt,
	diffKanbanBoards,
	extractCardBoardLinks,
	fnv1aHex,
	type KanbanBoardOutline,
	type KanbanOperation,
	type KanbanOutlineCard,
	type KanbanOutlineLane,
	type LaneSelector,
	MAX_CARD_TITLE_CHARS,
	MAX_DIFF_ITEMS,
	MAX_EXCERPT_CHARS,
	MAX_KANBAN_BATCH_OPS,
	MAX_LANE_TITLE_CHARS,
	makeArchiveCardRevisionId,
	makeCardRevisionId,
	makeLaneRevisionId,
	readKanbanOutline,
	type SemanticBoardAnchor,
} from "./board-ops.ts";
export { messages } from "./messages.ts";

/** Maximum UTF-8 `.kanban.md` board size (2 MiB). */
export { KANBAN_MAX_BYTES };

export const KANBAN_PANE_ID = kanbanPlugin.id("pane");

export const RevisionSchema = str({ min: 64, max: 64, pattern: "^[0-9a-fA-F]{64}$" });

// ---------------------------------------------------------------------------
// Explicit Agent Tools capability (`KanbanToolsKind` + `FileEditorRole`)
// ---------------------------------------------------------------------------

/**
 * Explicit plugin role required (or `admin`) to grant `changeFiles` to a session's agents
 * on a session-local `Kanban` agent-tools override (`answer.depth === 0`).
 * Ordinary `editor` or `Viewer + Work` never satisfies `changeFiles`.
 */
export const FileEditorRole = kanbanPlugin.role("fileeditor", {
	label: messages.message("roleFileEditor"),
});

export const KANBAN_SWITCHES = ["open", "close", "read", "change", "guide"] as const;
export type KanbanSwitch = (typeof KANBAN_SWITCHES)[number];

const baseKanbanSwitches = toolSwitches(KANBAN_SWITCHES, "Kanban");

export const KanbanToolsKind = kanbanPlugin.thing("tools", {
	...baseKanbanSwitches,
	ticks: {
		...baseKanbanSwitches.ticks,
		changeFiles: {
			label: messages.message("tickChangeFiles"),
			for: "agents",
			gives: ["use"],
			atLeast: [admin, FileEditorRole],
		},
	},
});
export type KanbanToolsId = IdOf<typeof KanbanToolsKind>;
export const KanbanToolsId = str<KanbanToolsId>({ min: 1, max: 200 });

// ---------------------------------------------------------------------------
// Multiplayer presence, motion, guidance & truthful modification tracking
// ---------------------------------------------------------------------------

export const BoardItemIdSchema = str({ min: 1, max: 120 });
export const TabIdSchema = str({ min: 1, max: 80, pattern: "^[A-Za-z0-9_-]+$" });

export const SemanticAnchorSchema = obj({
	kind: oneOf("lane", "card", "archive"),
	targetId: opt(BoardItemIdSchema),
	laneIndex: opt(int({ min: 0, max: 500 })),
	laneTitle: opt(str({ min: 1, max: MAX_LANE_TITLE_CHARS })),
	cardIndex: opt(int({ min: 0 })),
	rx: num({ min: 0, max: 1 }),
	ry: num({ min: 0, max: 1 }),
});
export type SemanticAnchor = Static<typeof SemanticAnchorSchema>;

export const KanbanCalloutToneSchema = oneOf("neutral", "accent", "warning");
export type KanbanCalloutTone = Static<typeof KanbanCalloutToneSchema>;

export const KanbanCalloutSchema = obj({
	targetId: BoardItemIdSchema,
	text: str({ min: 1, max: 240 }),
	tone: opt(KanbanCalloutToneSchema),
});
export type KanbanCallout = Static<typeof KanbanCalloutSchema>;

const lookFields = {
	tab: TabIdSchema,
	revision: RevisionSchema,
	cursor: union([SemanticAnchorSchema, nul()]),
	focusTargetId: union([BoardItemIdSchema, nul()]),
	// Carries ONLY the item ID of an open inline form — never private draft text!
	editingTargetId: opt(union([BoardItemIdSchema, nul()])),
	pointTargetId: opt(union([BoardItemIdSchema, nul()])),
	highlights: opt(arr(BoardItemIdSchema, { max: 32 })),
	callouts: opt(arr(KanbanCalloutSchema, { max: 16 })),
};

export const KanbanLookSchema = obj(lookFields);
export type KanbanLook = Static<typeof KanbanLookSchema>;

export const KanbanViewerSchema = obj({
	...lookFields,
	by: Caller,
	name: str({ max: 200 }),
	guideId: opt(TabIdSchema),
});
export type KanbanViewer = Static<typeof KanbanViewerSchema>;

export const KanbanGuideInputSchema = obj({
	revision: RevisionSchema,
	point: opt(union([SemanticAnchorSchema, nul()])),
	focusTargetId: opt(union([BoardItemIdSchema, nul()])),
	highlights: opt(arr(BoardItemIdSchema, { max: 32 })),
	callouts: opt(arr(KanbanCalloutSchema, { max: 16 })),
	clear: opt(bool()),
});
export type KanbanGuideInput = Static<typeof KanbanGuideInputSchema>;

export const BoardChangeItemSchema = obj({
	kind: oneOf(
		"lane_added",
		"lane_renamed",
		"lane_reordered",
		"lane_deleted",
		"card_added",
		"card_edited",
		"card_completed",
		"card_reopened",
		"card_moved",
		"card_archived",
		"card_restored",
		"card_deleted",
	),
	laneTitle: opt(str({ max: MAX_LANE_TITLE_CHARS })),
	laneIndex: opt(int({ min: -1 })),
	sameLane: opt(bool()),
	fromLaneTitle: opt(str({ max: MAX_LANE_TITLE_CHARS })),
	cardIndex: opt(int({ min: 0 })),
	titleExcerpt: opt(str({ max: MAX_EXCERPT_CHARS })),
	beforeExcerpt: opt(str({ max: MAX_EXCERPT_CHARS })),
	afterExcerpt: opt(str({ max: MAX_EXCERPT_CHARS })),
});

export const KanbanActivityEntrySchema = obj({
	seq: int({ min: 1 }),
	at: int({ min: 0 }),
	revision: RevisionSchema,
	previousRevision: opt(RevisionSchema),
	source: oneOf("person", "agent", "external"),
	actorKey: opt(str({ max: 240 })),
	actorName: opt(str({ max: 200 })),
	summary: str({ max: 300 }),
	totalChanges: int({ min: 0 }),
	items: arr(BoardChangeItemSchema, { max: MAX_DIFF_ITEMS }),
});
export type KanbanActivityEntry = Static<typeof KanbanActivityEntrySchema>;

// ---------------------------------------------------------------------------
// Semantic agent operation schemas (`KanbanOperationSchema`)
// ---------------------------------------------------------------------------

export const LaneSelectorSchema = union([
	obj({ id: BoardItemIdSchema }),
	obj({ title: str({ min: 1, max: MAX_LANE_TITLE_CHARS }) }),
	obj({ index: int({ min: 0, max: 500 }) }),
]);

export const ActiveCardSelectorSchema = union([
	obj({ id: BoardItemIdSchema }),
	obj({
		lane: LaneSelectorSchema,
		index: int({ min: 0, max: 5000 }),
		expectedTitle: opt(str({ min: 1, max: MAX_CARD_TITLE_CHARS })),
	}),
]);

export const ArchiveCardSelectorSchema = union([
	obj({ id: BoardItemIdSchema }),
	obj({
		archiveIndex: int({ min: 0, max: 5000 }),
		expectedTitle: opt(str({ min: 1, max: MAX_CARD_TITLE_CHARS })),
	}),
]);

const ClientIdSchema = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });
const CheckCharSchema = str({ min: 1, max: 8 });

export const KanbanOperationSchema = union([
	obj({
		op: lit("add_lane"),
		title: str({ min: 1, max: MAX_LANE_TITLE_CHARS }),
		atIndex: opt(int({ min: 0, max: 500 })),
		clientId: opt(ClientIdSchema),
	}),
	obj({
		op: lit("rename_lane"),
		lane: LaneSelectorSchema,
		title: str({ min: 1, max: MAX_LANE_TITLE_CHARS }),
	}),
	obj({
		op: lit("move_lane"),
		lane: LaneSelectorSchema,
		toIndex: int({ min: 0, max: 500 }),
	}),
	obj({
		op: lit("delete_lane"),
		lane: LaneSelectorSchema,
		allowNonEmpty: opt(bool()),
	}),
	obj({
		op: lit("add_card"),
		lane: LaneSelectorSchema,
		title: str({ min: 1, max: MAX_CARD_TITLE_CHARS }),
		atIndex: opt(int({ min: 0, max: 5000 })),
		checked: opt(bool()),
		checkChar: opt(CheckCharSchema),
		clientId: opt(ClientIdSchema),
	}),
	obj({
		op: lit("edit_card"),
		card: ActiveCardSelectorSchema,
		title: str({ min: 1, max: MAX_CARD_TITLE_CHARS }),
	}),
	obj({
		op: lit("set_checked"),
		card: ActiveCardSelectorSchema,
		checked: bool(),
		checkChar: opt(CheckCharSchema),
	}),
	obj({
		op: lit("move_card"),
		card: ActiveCardSelectorSchema,
		toLane: LaneSelectorSchema,
		toIndex: opt(int({ min: 0, max: 5000 })),
	}),
	obj({
		op: lit("archive_card"),
		card: ActiveCardSelectorSchema,
	}),
	obj({
		op: lit("restore_card"),
		card: ArchiveCardSelectorSchema,
		toLane: opt(LaneSelectorSchema),
		atIndex: opt(int({ min: 0, max: 5000 })),
	}),
	obj({
		op: lit("delete_card"),
		card: ActiveCardSelectorSchema,
	}),
	obj({
		op: lit("delete_archived_card"),
		card: ArchiveCardSelectorSchema,
	}),
]);

export const OutlineLinkSchema = obj({
	target: str({ max: 4096 }),
	label: str({ max: 1024 }),
});

export const KanbanOutlineCardSchema = obj({
	id: BoardItemIdSchema,
	index: int({ min: 0 }),
	title: str(),
	checked: bool(),
	checkChar: str(),
	links: arr(OutlineLinkSchema),
});

export const KanbanOutlineLaneSchema = obj({
	id: BoardItemIdSchema,
	index: int({ min: 0 }),
	title: str(),
	cards: arr(KanbanOutlineCardSchema),
});

export const AgentReadBoardResultSchema = obj({
	machine: MachineId,
	path: str({ min: 1 }),
	size: int({ min: 0 }),
	mtimeMs: num(),
	revision: RevisionSchema,
	editable: bool(),
	unsupportedReason: opt(str()),
	hasPreamble: bool(),
	hasArchiveSection: bool(),
	hasSettingsFooter: bool(),
	lanes: arr(KanbanOutlineLaneSchema),
	archive: arr(KanbanOutlineCardSchema),
	views: arr(KanbanViewerSchema),
});
export type AgentReadBoardResult = Static<typeof AgentReadBoardResultSchema>;

export const AgentChangeBoardResultSchema = union([
	obj({
		ok: lit(true),
		machine: MachineId,
		path: str({ min: 1 }),
		revision: RevisionSchema,
		previousRevision: RevisionSchema,
		size: int({ min: 0 }),
		mtimeMs: num(),
		appliedCount: int({ min: 1 }),
		summary: str(),
		totalChanges: int({ min: 0 }),
		items: arr(BoardChangeItemSchema),
	}),
	obj({
		ok: lit(false),
		reason: lit("conflict"),
		error: str(),
		currentRevision: RevisionSchema,
		mtimeMs: num(),
	}),
	obj({
		ok: lit(false),
		reason: oneOf("busy", "missing"),
		error: str(),
	}),
]);
export type AgentChangeBoardResult = Static<typeof AgentChangeBoardResultSchema>;

export const AgentGuideBoardResultSchema = obj({
	guided: lit(true),
	machine: MachineId,
	path: str({ min: 1 }),
	revision: RevisionSchema,
});
export type AgentGuideBoardResult = Static<typeof AgentGuideBoardResultSchema>;

// ---------------------------------------------------------------------------
// Remote contracts (`KanbanService`, `KanbanBoardFeed`, `KanbanAgentService`)
// ---------------------------------------------------------------------------

export const KanbanBoardSnapshotSchema = obj({
	machine: MachineId,
	path: str({ min: 1 }),
	content: str(),
	size: int({ min: 0 }),
	mtimeMs: num(),
	revision: RevisionSchema,
	writable: bool(),
	formatEditable: bool(),
	unsupportedReason: opt(str()),
});
export type KanbanBoardSnapshot = Static<typeof KanbanBoardSnapshotSchema>;

export const KanbanResolvedTargetSchema = union([
	obj({
		kind: oneOf("board", "directory", "missing"),
		machine: MachineId,
		resolvedPath: str({ min: 1 }),
	}),
	obj({
		kind: lit("invalid"),
		machine: MachineId,
		error: str(),
	}),
]);
export type KanbanResolvedTarget = Static<typeof KanbanResolvedTargetSchema>;

export const SaveBoardResultSchema = union([
	obj({
		ok: lit(true),
		path: str({ min: 1 }),
		size: int({ min: 0 }),
		mtimeMs: num(),
		revision: RevisionSchema,
	}),
	obj({
		ok: lit(false),
		reason: lit("conflict"),
		error: str(),
		remoteRevision: RevisionSchema,
		remoteMtimeMs: num(),
		remoteContent: opt(str()),
	}),
	obj({
		ok: lit(false),
		reason: oneOf("busy", "missing", "readonly"),
		error: str(),
	}),
]);
export type SaveBoardResult = Static<typeof SaveBoardResultSchema>;

export { FindFilesResultSchema as KanbanFindFilesResultSchema, TypeaheadItemSchema as KanbanTypeaheadItemSchema };
export type KanbanFindFilesResult = Static<typeof FindFilesResultSchema>;
export type KanbanTypeaheadItem = Static<typeof TypeaheadItemSchema>;

export const KanbanService = kanbanPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		findFiles: method(FindFilesInputSchema, FindFilesResultSchema),
		resolveTarget: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				folder: opt(str({ max: 4096 })),
				baseBoardPath: opt(str({ min: 1, max: 4096 })),
				target: str({ min: 1, max: 4096 }),
			}),
			KanbanResolvedTargetSchema,
		),
		openBoard: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				expectedCanonicalPath: opt(str({ min: 1, max: 4096 })),
			}),
			KanbanBoardSnapshotSchema,
		),
		saveBoard: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				content: str({ max: KANBAN_MAX_BYTES }),
				expectedRevision: RevisionSchema,
			}),
			SaveBoardResultSchema,
		),
	},
});

export const KanbanSyncResultSchema = obj({
	revision: RevisionSchema,
	writable: bool(),
	here: arr(KanbanViewerSchema),
	activity: arr(KanbanActivityEntrySchema),
});
export type KanbanSyncResult = Static<typeof KanbanSyncResultSchema>;

// No standing feed of private data. Each sync renews machine, workspace and path access.
export const KanbanBoardFeed = kanbanPlugin.remote("board-feed", {
	version: 1,
	params: { workspace: WorkspaceId, machine: MachineId, path: str({ min: 1, max: 4096 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		sync: method(KanbanLookSchema, KanbanSyncResultSchema),
		leave: method(obj({ tab: TabIdSchema })),
	},
});

export const StarterLanesSchema = arr(str({ min: 1, max: MAX_LANE_TITLE_CHARS }), { min: 1, max: 12 });
export const CreatedBoardSchema = obj({ machine: MachineId, path: str(), revision: RevisionSchema });

export const KanbanAgentService = kanbanPlugin.remote("agent-service", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		openTarget: method(
			obj({ machine: MachineId, path: str({ min: 1, max: 4096 }) }),
			obj({ machine: MachineId, path: str() }),
		),
		readBoard: method(
			obj({
				machine: MachineId,

				path: str({ min: 1, max: 4096 }),
			}),
			AgentReadBoardResultSchema,
		),
		createBoard: method(
			obj({ machine: MachineId, path: str({ min: 1, max: 4096 }), lanes: StarterLanesSchema }),
			CreatedBoardSchema,
		),
		changeBoard: method(
			obj({
				machine: MachineId,

				path: str({ min: 1, max: 4096 }),
				expectedRevision: RevisionSchema,
				operations: arr(KanbanOperationSchema, { min: 1, max: MAX_KANBAN_BATCH_OPS }),
			}),
			AgentChangeBoardResultSchema,
		),
		guideBoard: method(
			obj({
				machine: MachineId,

				path: str({ min: 1, max: 4096 }),
				guide: KanbanGuideInputSchema,
			}),
			AgentGuideBoardResultSchema,
		),
	},
});

export interface KanbanSpot {
	readonly machine: MachineId;
	readonly path: string;
}

export const KanbanThingSnapshot = obj({
	markdown: str({ max: KANBAN_MAX_BYTES }),
	revision: RevisionSchema,
	mtimeMs: num(),
});
export type KanbanThingSnapshot = Static<typeof KanbanThingSnapshot>;
const kanbanThingReadFields = {
	revision: RevisionSchema,
	size: int({ min: 0 }),
	mtimeMs: num(),
	editable: bool(),
	unsupportedReason: opt(str()),
	hasPreamble: bool(),
	hasArchiveSection: bool(),
	hasSettingsFooter: bool(),
	lanes: arr(KanbanOutlineLaneSchema),
	archive: arr(KanbanOutlineCardSchema),
	views: arr(KanbanViewerSchema),
};
export const KanbanThingRead = obj(kanbanThingReadFields);
export const KanbanThingReadTool = obj({ ...kanbanThingReadFields, board: str<IdOf<typeof KanbanBoardKind>>() });
export const KanbanThingChange = union([
	obj({
		ok: lit(true),
		revision: RevisionSchema,
		previousRevision: RevisionSchema,
		size: int({ min: 0 }),
		mtimeMs: num(),
		appliedCount: int({ min: 1 }),
		summary: str(),
		totalChanges: int({ min: 0 }),
		items: arr(BoardChangeItemSchema),
	}),
	obj({ ok: lit(false), reason: lit("conflict"), error: str(), currentRevision: RevisionSchema, mtimeMs: num() }),
]);
const KanbanThingSave = union([
	obj({ ok: lit(true), revision: RevisionSchema, size: int({ min: 0 }), mtimeMs: num() }),
	obj({ ok: lit(false), reason: lit("conflict"), remote: KanbanThingSnapshot }),
]);
export const KanbanBoardKind = kanbanPlugin.thing("board", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ lanes: opt(StarterLanesSchema) }),
	state: { content: KanbanThingSnapshot },
	methods: {
		readBoard: method(obj({}), KanbanThingRead),
		readContent: method(obj({}), KanbanThingSnapshot),
		saveBoard: method(
			obj({ expectedRevision: RevisionSchema, markdown: str({ max: KANBAN_MAX_BYTES }) }),
			KanbanThingSave,
		),
		changeBoard: method(
			obj({
				expectedRevision: RevisionSchema,
				operations: arr(KanbanOperationSchema, { min: 1, max: MAX_KANBAN_BATCH_OPS }),
			}),
			KanbanThingChange,
		),
		guideBoard: method(KanbanGuideInputSchema, nul()),
		sync: method(KanbanLookSchema, KanbanSyncResultSchema),
		leave: method(obj({ tab: TabIdSchema }), nul()),
	},
	ticks: {
		read: {
			label: messages.message("tickReadThing"),
			atLeast: viewer,
			gives: ["content", "readBoard", "readContent", "sync", "leave"],
		},
		write: {
			label: messages.message("tickWriteThing"),
			atLeast: editor,
			gives: ["read", "saveBoard", "changeBoard", "guideBoard"],
		},
	},
});
export type KanbanBoardId = IdOf<typeof KanbanBoardKind>;
export const KanbanBoardId = str<KanbanBoardId>();
export const KanbanBoardView = kanbanPlugin.view("board");
export const KanbanTabClose = thingCloseContract(kanbanPlugin);

export const KanbanCloseTargetSchema = obj({
	machine: MachineId,
	path: str({ min: 1, max: 4096 }),
});
export type KanbanCloseTarget = Static<typeof KanbanCloseTargetSchema>;

// Live close request, not persisted layout state.
export const KanbanPaneCloseEvent = obj({
	id: int({ min: 1 }),
	target: opt(KanbanCloseTargetSchema),
	board: opt(KanbanBoardId),
});

export const KanbanPaneClose = kanbanPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: KanbanPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

/** Encodes a `KanbanSpot` into a single `Shows.showPart` wire value. */
export function encodeKanbanShowSpot(spot: KanbanSpot): string {
	return `${spot.machine}::${spot.path}`;
}

/** Decodes either a `"<machine>::<path>"` wire string or an existing `KanbanSpot`. */
export function decodeKanbanShowSpot(raw: string | KanbanSpot | undefined): KanbanSpot | undefined {
	if (!raw) return undefined;
	if (typeof raw === "object") {
		return raw.machine && raw.path ? raw : undefined;
	}
	const sep = raw.indexOf("::");
	if (sep <= 0) return undefined;
	const machine = raw.slice(0, sep) as MachineId;
	const path = raw.slice(sep + 2);
	if (!machine || !path || !isFullPath(path) || checkValue(MachineId, machine) !== undefined) {
		return undefined;
	}
	return { machine, path };
}
