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
	map,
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
	unknown,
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
import { messages } from "./messages.ts";
import { MAX_MINDMAP_OPERATIONS } from "./mindmap-diff.ts";
import { mindmapPlugin } from "./plugin.ts";
import { MINDMAP_LAYOUTS, MINDMAP_MAX_BYTES, MINDMAP_MAX_COORD } from "./yaml-codec.ts";

export const MINDMAP_FILE_TYPES = [{ extension: "myaml", type: "application/yaml" }] as const;
export { messages } from "./messages.ts";
export {
	type AppliedMindmapOperations,
	applyMindmapOperations,
	type DeletedNodeSummary,
	diffMindmapDocuments,
	MAX_MINDMAP_OPERATIONS,
	type MindmapDiff,
	type MindmapOperation,
	type MindmapOperationStep,
} from "./mindmap-diff.ts";
export {
	isMindmapPath,
	MINDMAP_LAYOUTS,
	MINDMAP_MAX_BYTES,
	MINDMAP_MAX_COORD,
	MINDMAP_MAX_DEPTH,
	MINDMAP_MAX_LINKS,
	MINDMAP_MAX_NODES,
	type MindmapDiagnostic,
	type MindmapDocument,
	type MindmapLayout,
	type MindmapLink,
	type MindmapNode,
	type MindmapParseResult,
	type MindmapPosition,
	type MindmapSide,
	parseMindmapYaml,
	serializeMindmapYaml,
	validateMindmapDocument,
} from "./yaml-codec.ts";

export { FindFilesInputSchema, FindFilesResultSchema, TypeaheadItemSchema };

/**
 * Mindmap agent tool switches (`AgentTools` override kind).
 * Read/view/guide/open/close require `use` on the nearest in-effect `MindmapToolsKind` Thing.
 * File-mutating `change` additionally requires a session-local (`depth === 0`) `MindmapToolsKind`
 * override granting `changeFiles` (`[admin, MindmapFileEditorRole]`) and `"change"` not in `disabled`.
 */
export const MINDMAP_TOOL_SWITCHES = ["read", "view", "change", "guide", "open", "close"] as const;
export type MindmapToolSwitch = (typeof MINDMAP_TOOL_SWITCHES)[number];

export const MindmapFileEditorRole = mindmapPlugin.role("fileeditor", {
	label: messages.message("roleFileEditor"),
});

const baseToolSwitches = toolSwitches(MINDMAP_TOOL_SWITCHES, "Mindmap");

export const MindmapToolsKind = mindmapPlugin.thing("tools", {
	...baseToolSwitches,
	ticks: {
		...baseToolSwitches.ticks,
		changeFiles: {
			label: messages.message("tickChangeFiles"),
			for: "agents",
			gives: ["read"],
			atLeast: [admin, MindmapFileEditorRole],
		},
	},
});

const revisionSchema = str({ min: 64, max: 64, pattern: "^[0-9a-f]{64}$" });
const nodeIdSchema = str({ min: 1, max: 256 });
const coordSchema = num({ min: -MINDMAP_MAX_COORD, max: MINDMAP_MAX_COORD });
const extentSchema = num({ min: 0.01, max: 2_000_000 });
const layoutSchema = oneOf(...MINDMAP_LAYOUTS);
const sideSchema = oneOf("left", "right");

export const MindmapPositionSchema = obj({
	x: coordSchema,
	y: coordSchema,
});

export const MindmapDiagnosticSchema = obj({
	severity: lit("error"),
	message: str(),
	line: opt(int({ min: 1 })),
	column: opt(int({ min: 1 })),
	path: opt(str()),
});

export const MindmapFileSnapshotSchema = obj({
	machine: MachineId,
	path: str({ min: 1 }),
	content: str(),
	size: int({ min: 0 }),
	mtimeMs: num(),
	revision: revisionSchema,
	writable: bool(),
	valid: bool(),
	diagnostics: arr(MindmapDiagnosticSchema),
});
export type MindmapFileSnapshot = Static<typeof MindmapFileSnapshotSchema>;

export const MindmapResolvedTargetSchema = obj({
	machine: MachineId,
	resolvedPath: str(),
	kind: oneOf("mindmap", "other-file", "directory", "missing"),
});
export type MindmapResolvedTarget = Static<typeof MindmapResolvedTargetSchema>;

export const MindmapSaveResultSchema = union([
	obj({
		ok: lit(true),
		path: str(),
		size: int({ min: 0 }),
		mtimeMs: num(),
		revision: revisionSchema,
	}),
	obj({
		ok: lit(false),
		conflict: lit(true),
		reason: oneOf("busy", "missing", "stale"),
		error: str(),
		remoteContent: opt(str()),
		remoteMtimeMs: opt(num()),
		remoteRevision: opt(revisionSchema),
		remoteValid: opt(bool()),
	}),
]);
export type MindmapSaveResult = Static<typeof MindmapSaveResultSchema>;

export const MindmapOperationSchema = union([
	obj({
		op: lit("addNode"),
		parentId: nodeIdSchema,
		id: opt(nodeIdSchema),
		text: str({ max: 65_536 }),
		index: opt(int({ min: 0, max: 2_000 })),
		side: opt(sideSchema),
		collapsed: opt(bool()),
		image: opt(str({ max: 4_096 })),
		position: opt(MindmapPositionSchema),
	}),
	obj({
		op: lit("updateNode"),
		id: nodeIdSchema,
		text: opt(str({ max: 65_536 })),
		side: opt(union([sideSchema, nul()])),
		collapsed: opt(union([bool(), nul()])),
		image: opt(union([str({ max: 4_096 }), nul()])),
		position: opt(union([MindmapPositionSchema, nul()])),
	}),
	obj({
		op: lit("moveNode"),
		id: nodeIdSchema,
		newParentId: nodeIdSchema,
		index: opt(int({ min: 0, max: 2_000 })),
		side: opt(sideSchema),
	}),
	obj({
		op: lit("reorderNode"),
		id: nodeIdSchema,
		delta: opt(union([lit(-1), lit(1)])),
		index: opt(int({ min: 0, max: 2_000 })),
	}),
	obj({
		op: lit("promoteNode"),
		id: nodeIdSchema,
	}),
	obj({
		op: lit("deleteNode"),
		id: nodeIdSchema,
		mode: opt(oneOf("subtree", "reparentChildren")),
	}),
	obj({
		op: lit("upsertLink"),
		from: nodeIdSchema,
		to: nodeIdSchema,
		label: opt(union([str({ max: 1_024 }), nul()])),
	}),
	obj({
		op: lit("removeLink"),
		from: nodeIdSchema,
		to: nodeIdSchema,
	}),
	obj({
		op: lit("setLayout"),
		layout: layoutSchema,
		resetPositions: opt(bool()),
	}),
]);

export const MindmapChangeResultSchema = union([
	obj({
		ok: lit(true),
		path: str(),
		revision: revisionSchema,
		applied: int({ min: 1 }),
		createdIds: arr(nodeIdSchema),
		idRemaps: arr(obj({ from: nodeIdSchema, to: nodeIdSchema }), { max: 2_000 }),
		touchedNodeIds: arr(nodeIdSchema),
		removedNodeIds: arr(nodeIdSchema),
		touchedLinks: arr(obj({ from: nodeIdSchema, to: nodeIdSchema })),
	}),
	obj({
		ok: lit(false),
		conflict: lit(true),
		reason: oneOf("busy", "missing", "stale"),
		error: str(),
		currentRevision: opt(revisionSchema),
		currentValid: opt(bool()),
	}),
]);
export type MindmapChangeResult = Static<typeof MindmapChangeResultSchema>;

// ── Live Room, Presence, Guidance & Modification Tracking Schemas ────────────

export const MindmapPointSchema = obj({
	x: num({ min: -1_000_000, max: 1_000_000 }),
	y: num({ min: -1_000_000, max: 1_000_000 }),
	nodeId: opt(nodeIdSchema),
	offsetX: opt(num({ min: -10_000, max: 10_000 })),
	offsetY: opt(num({ min: -10_000, max: 10_000 })),
});
export type MindmapPoint = Static<typeof MindmapPointSchema>;

export const MindmapViewportRectSchema = obj({
	x: num({ min: -1_000_000, max: 1_000_000 }),
	y: num({ min: -1_000_000, max: 1_000_000 }),
	w: extentSchema,
	h: extentSchema,
});
export type MindmapViewportRect = Static<typeof MindmapViewportRectSchema>;

export const MindmapCalloutToneSchema = oneOf("info", "warning", "danger", "ok");
export type MindmapCalloutTone = Static<typeof MindmapCalloutToneSchema>;

export const MindmapCalloutSchema = obj({
	nodeId: nodeIdSchema,
	label: str({ min: 1, max: 160 }),
	detail: opt(str({ max: 400 })),
	tone: opt(MindmapCalloutToneSchema),
});
export type MindmapCallout = Static<typeof MindmapCalloutSchema>;

export const MindmapTabIdSchema = str({ min: 1, max: 80, pattern: "^[A-Za-z0-9_-]+$" });

const pointFields = {
	revision: revisionSchema,
	tab: MindmapTabIdSchema,
	at: union([MindmapPointSchema, nul()]),
	pulse: opt(int({ min: 0 })),
};
export const MindmapPointInputSchema = obj(pointFields);

const liveFields = {
	tab: MindmapTabIdSchema,
	revision: revisionSchema,
	cursor: union([MindmapPointSchema, nul()]),
	viewport: union([MindmapViewportRectSchema, nul()]),
	selectedNodeId: union([nodeIdSchema, nul()]),
	point: union([nodeIdSchema, nul()]),
	highlights: arr(nodeIdSchema, { max: 32 }),
	highlightedLinks: opt(arr(obj({ from: nodeIdSchema, to: nodeIdSchema }), { max: 32 })),
	callouts: opt(arr(MindmapCalloutSchema, { max: 8 })),
};

export const MindmapLookSchema = obj(liveFields);
export type MindmapLook = Static<typeof MindmapLookSchema>;

export const MindmapViewerSchema = obj({
	...liveFields,
	guideId: opt(MindmapTabIdSchema),
	by: Caller,
	name: str({ max: 120 }),
});
export type MindmapViewer = Static<typeof MindmapViewerSchema>;

export const MindmapGuideSchema = obj({
	revision: revisionSchema,
	point: opt(union([nodeIdSchema, nul()])),
	selectedNodeId: opt(union([nodeIdSchema, nul()])),
	highlights: opt(arr(nodeIdSchema, { max: 32 })),
	highlightedLinks: opt(arr(obj({ from: nodeIdSchema, to: nodeIdSchema }), { max: 32 })),
	callouts: opt(arr(MindmapCalloutSchema, { max: 8 })),
	clear: opt(bool()),
	stage: opt(MindmapTabIdSchema),
	request: opt(MindmapTabIdSchema),
});
export type MindmapGuide = Static<typeof MindmapGuideSchema>;

/** Ephemeral cursor motion only — never broadcasts private uncommitted drafts. */
export const MindmapMotionSchema = obj({
	who: Caller,
	name: str({ max: 120 }),
	...pointFields,
});
export type MindmapMotion = Static<typeof MindmapMotionSchema>;

export const MindmapActorSchema = obj({
	kind: oneOf("person", "agent", "external"),
	identity: str({ min: 1, max: 160 }),
	name: str({ min: 1, max: 120 }),
});
export type MindmapActor = Static<typeof MindmapActorSchema>;

export const MindmapChangeRecordSchema = obj({
	id: str({ min: 1, max: 64 }),
	seq: int({ min: 1 }),
	revision: revisionSchema,
	previousRevision: opt(revisionSchema),
	idRemaps: opt(arr(obj({ from: nodeIdSchema, to: nodeIdSchema }), { max: 2000 })),
	at: num(),
	actor: MindmapActorSchema,
	summary: str({ max: 240 }),
	addedNodeIds: arr(nodeIdSchema, { max: 2_000 }),
	updatedNodeIds: arr(nodeIdSchema, { max: 2_000 }),
	movedNodeIds: arr(nodeIdSchema, { max: 2_000 }),
	deletedNodes: arr(
		obj({
			id: nodeIdSchema,
			title: str({ max: 120 }),
			parentId: union([nodeIdSchema, nul()]),
		}),
		{ max: 2_000 },
	),
	addedLinks: arr(obj({ from: nodeIdSchema, to: nodeIdSchema, label: opt(str({ max: 1_024 })) }), { max: 2_000 }),
	updatedLinks: arr(obj({ from: nodeIdSchema, to: nodeIdSchema, label: opt(str({ max: 1_024 })) }), { max: 2_000 }),
	removedLinks: arr(obj({ from: nodeIdSchema, to: nodeIdSchema }), { max: 2_000 }),
	layoutChanged: opt(obj({ from: layoutSchema, to: layoutSchema })),
});
export type MindmapChangeRecord = Static<typeof MindmapChangeRecordSchema>;

export const MindmapRoomStateSnapshotSchema = union([
	nul(),
	obj({
		machine: MachineId,
		path: str({ min: 1 }),
		size: int({ min: 0 }),
		mtimeMs: num(),
		revision: revisionSchema,
		valid: bool(),
		diagnostics: arr(MindmapDiagnosticSchema),
	}),
]);
export type MindmapRoomStateSnapshot = Static<typeof MindmapRoomStateSnapshotSchema>;

/**
 * Session/workspace-scoped multiplayer room for one canonical `(machine, path)` mind map file.
 * File snapshot & watcher invalidation share `(machine, path)`; participant presence (`here`),
 * cursor motion (`motion`), callouts (`guide`), and actor-attributed `activity` stay scoped to `workspace`.
 */
export const MindmapRoom = mindmapPlugin.remote("room", {
	version: 1,
	params: {
		workspace: WorkspaceId,
		machine: MachineId,
		path: str({ min: 1, max: 4096 }),
	},
	hostAddress: () => Server(),
	admission: obj({
		writable: bool(),
	}),
	state: {
		snapshot: MindmapRoomStateSnapshotSchema,
		here: arr(MindmapViewerSchema),
		activity: arr(MindmapChangeRecordSchema),
	},
	events: {
		motion: MindmapMotionSchema,
	},
	methods: {
		look: method(MindmapLookSchema, nul()),
		leave: method(obj({ tab: MindmapTabIdSchema }), nul()),
		point: method(MindmapPointInputSchema, nul()),
		inspect: method(obj({}), obj({ here: arr(MindmapViewerSchema), activity: arr(MindmapChangeRecordSchema) })),
		stageGuide: method(obj({ revision: revisionSchema, request: opt(MindmapTabIdSchema) }), MindmapTabIdSchema),
		guide: method(MindmapGuideSchema, nul()),
	},
	ticks: {
		read: {
			gives: ["snapshot", "here", "activity", "motion", "look", "leave", "point"],
		},
		edit: {
			gives: ["read", "guide"],
		},
		// Workers cannot subscribe to state; read/guide permissions are checked on each RPC.
		worker: {
			gives: ["inspect", "look", "leave", "point", "guide", "stageGuide"],
		},
	},
});

/** Internal ticket relay. A reservation carries ordering only; it cannot read or edit a map. */
export const MindmapGuidance = mindmapPlugin.remote("guidance", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		reserve: method(obj({}), MindmapTabIdSchema),
		discard: method(obj({ request: MindmapTabIdSchema }), nul()),
	},
});

export const MindmapCreateResult = obj({ machine: MachineId, path: str(), revision: revisionSchema });

export const MindmapStarter = mindmapPlugin.remote("starter", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		create: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				title: str({ min: 1, max: 240 }),
			}),
			MindmapCreateResult,
		),
	},
});

export const MindmapService = mindmapPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		findFiles: method(FindFilesInputSchema, FindFilesResultSchema),
		openTarget: method(
			obj({ workspace: WorkspaceId, machine: MachineId, path: str({ min: 1, max: 4096 }) }),
			obj({ machine: MachineId, path: str() }),
		),
		resolveTarget: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				expectedCanonicalPath: opt(str({ min: 1, max: 4096 })),
			}),
			MindmapResolvedTargetSchema,
		),
		readFile: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				folder: opt(str({ max: 4096 })),
				path: str({ min: 1, max: 4096 }),
				expectedCanonicalPath: opt(str({ min: 1, max: 4096 })),
			}),
			MindmapFileSnapshotSchema,
		),
		saveFile: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				content: str({ max: MINDMAP_MAX_BYTES }),
				expectedRevision: revisionSchema,
				expectedCanonicalPath: opt(str({ min: 1, max: 4096 })),
				summary: opt(str({ max: 240 })),
			}),
			MindmapSaveResultSchema,
		),
		changeMap: method(
			obj({
				workspace: WorkspaceId,
				machine: MachineId,
				path: str({ min: 1, max: 4096 }),
				expectedRevision: revisionSchema,
				operations: arr(MindmapOperationSchema, { min: 1, max: MAX_MINDMAP_OPERATIONS }),
				summary: opt(str({ max: 240 })),
			}),
			MindmapChangeResultSchema,
		),
	},
});

export const MindmapThingSnapshot = obj({
	content: str({ max: MINDMAP_MAX_BYTES }),
	revision: revisionSchema,
	mtimeMs: num(),
});
export type MindmapThingSnapshot = Static<typeof MindmapThingSnapshot>;
const MindmapThingInput = obj({ yaml: opt(str({ max: MINDMAP_MAX_BYTES })), title: opt(str({ min: 1, max: 240 })) });
const MindmapThingSave = union([
	obj({ ok: lit(true), revision: revisionSchema, size: int({ min: 0 }), mtimeMs: num() }),
	obj({ ok: lit(false), reason: lit("stale"), remote: MindmapThingSnapshot }),
]);
export const MindmapThingChange = union([
	obj({
		ok: lit(true),
		revision: revisionSchema,
		applied: int({ min: 1 }),
		createdIds: arr(nodeIdSchema),
		idRemaps: arr(obj({ from: nodeIdSchema, to: nodeIdSchema }), { max: 2_000 }),
		touchedNodeIds: arr(nodeIdSchema),
		removedNodeIds: arr(nodeIdSchema),
		touchedLinks: arr(obj({ from: nodeIdSchema, to: nodeIdSchema })),
	}),
	obj({ ok: lit(false), conflict: lit(true), reason: lit("stale"), error: str(), currentRevision: revisionSchema }),
]);
export const MindmapKind = mindmapPlugin.thing("map", {
	version: 1,
	make: { atLeast: editor },
	input: MindmapThingInput,
	state: { content: MindmapThingSnapshot, here: arr(MindmapViewerSchema), activity: arr(MindmapChangeRecordSchema) },
	events: { motion: MindmapMotionSchema },
	methods: {
		readMap: method(obj({}), MindmapThingSnapshot),
		saveMap: method(
			obj({ expectedRevision: revisionSchema, content: str({ max: MINDMAP_MAX_BYTES }) }),
			MindmapThingSave,
		),
		changeMap: method(
			obj({
				expectedRevision: revisionSchema,
				operations: arr(MindmapOperationSchema, { min: 1, max: MAX_MINDMAP_OPERATIONS }),
				summary: opt(str({ max: 240 })),
			}),
			MindmapThingChange,
		),
		look: method(MindmapLookSchema, nul()),
		leave: method(obj({ tab: MindmapTabIdSchema }), nul()),
		point: method(MindmapPointInputSchema, nul()),
		guide: method(MindmapGuideSchema, nul()),
	},
	ticks: {
		read: {
			label: messages.message("tickReadThing"),
			atLeast: viewer,
			gives: ["content", "here", "activity", "motion", "readMap", "look", "leave", "point"],
		},
		write: {
			label: messages.message("tickWriteThing"),
			atLeast: editor,
			gives: ["read", "saveMap", "changeMap", "guide"],
		},
	},
});
export type MindmapId = IdOf<typeof MindmapKind>;
export const MindmapId = str<MindmapId>();
export const MindmapView = mindmapPlugin.view("map");
export const MindmapTabClose = thingCloseContract(mindmapPlugin);

export const MindmapPaneCloseEvent = obj({
	id: int({ min: 1 }),
	map: opt(MindmapId),
	machine: opt(MachineId),
	path: opt(str({ min: 1, max: 2048 })),
});
export type MindmapPaneCloseEvent = Static<typeof MindmapPaneCloseEvent>;

export const MindmapPaneClose = mindmapPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: MindmapPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export interface MindmapSpot {
	readonly machine: MachineId;
	readonly path: string;
}

export const MINDMAP_PANE_ID = mindmapPlugin.id("pane");

export function encodeMindmapShowSpot(spot: MindmapSpot): string {
	return `${spot.machine}:${spot.path}`;
}

export function decodeMindmapShowSpot(raw: string): MindmapSpot | undefined {
	const colon = raw.indexOf(":");
	if (colon <= 0) return undefined;
	const machine = raw.slice(0, colon);
	const path = raw.slice(colon + 1);
	if (checkValue(MachineId, machine) !== undefined || !isFullPath(path)) {
		return undefined;
	}
	return { machine: machine as MachineId, path };
}

export const MindmapSerializedRootSchema = map(unknown());
