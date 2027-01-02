import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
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
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { thingCloseContract } from "../../shared/pane-close/thing-close.ts";
import { FindFilesInputSchema, FindFilesResultSchema } from "../../shared/workspace-finder/schema.ts";
import { messages } from "./messages.ts";
import {
	ALIGN,
	BLOCKS,
	COORD,
	DENSITIES,
	HIERARCHIES,
	LAYOUTS,
	MAX_BOARDS,
	MAX_BYTES,
	MAX_EXTENT,
	MAX_NODES,
	MAX_OPS,
	MIN_EXTENT,
	TONES,
} from "./model.ts";
import { puckPlugin } from "./plugin.ts";
import { MAX_SVG } from "./svg.ts";

export const PUCK_PANE = puckPlugin.id("pane");
export const SWITCHES = ["open", "close", "inspect", "render", "change", "export"] as const;
export type Switch = (typeof SWITCHES)[number];
const baseTools = toolSwitches(SWITCHES, "Puck");
export const FileEditor = puckPlugin.role("fileeditor", { label: messages.message("fileEditor") });
export const PuckTools = puckPlugin.thing("tools", {
	...baseTools,
	ticks: {
		...baseTools.ticks,
		changeFiles: {
			label: messages.message("changeFiles"),
			for: "agents",
			atLeast: [admin, FileEditor],
			gives: ["use"],
		},
	},
});
export const Path = str({ min: 1, max: 4096 });
export const Revision = str({ min: 64, max: 64, pattern: "^[a-f0-9]{64}$" });
export const LayerId = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]*$" });
const name = str({ max: 120 });
const paint = str({ max: 65 });
const source = str({ max: MAX_BYTES });
const offset = num({ min: -COORD, max: COORD });
const position = opt(offset);
const extent = opt(num({ min: MIN_EXTENT, max: MAX_EXTENT }));
const geometry = { x: position, y: position, width: extent, height: extent };
const boardPatch = obj({ ...geometry, name: opt(name), background: opt(paint) });
export const NodePatch = obj({
	...geometry,
	name: opt(name),
	text: opt(str({ max: 2_000 })),
	detail: opt(str({ max: 180 })),
	fill: opt(paint),
	ink: opt(paint),
	border: opt(paint),
	borderWidth: opt(num({ min: 0, max: 24 })),
	radius: opt(num({ min: 0, max: 128 })),
	opacity: opt(num({ min: 0, max: 1 })),
	shadow: opt(bool()),
	fontSize: opt(num({ min: 8, max: 96 })),
	bold: opt(bool()),
	layout: opt(oneOf(...LAYOUTS)),
	align: opt(oneOf(...ALIGN)),
	columns: opt(int({ min: 1, max: 12 })),
	gap: opt(num({ min: 0, max: 96 })),
	padding: opt(num({ min: 0, max: 96 })),
	hierarchy: opt(oneOf(...HIERARCHIES)),
	density: opt(oneOf(...DENSITIES)),
	tone: opt(oneOf(...TONES)),
	checked: opt(bool()),
	hidden: opt(bool()),
	locked: opt(bool()),
	wrap: opt(bool()),
	svg: opt(str({ max: MAX_SVG })),
	values: opt(str({ max: 640 })),
});
const board = LayerId;
const node = LayerId;
const index = opt(int({ min: 0, max: MAX_NODES }));
export const Operations = arr(
	union([
		obj({ op: lit("document"), name: opt(name), note: opt(str({ max: 2_000 })) }),
		obj({ op: lit("token"), name: LayerId, color: opt(paint) }),
		obj({ op: lit("new_board"), id: board, patch: opt(boardPatch) }),
		obj({ op: lit("set_board"), board, patch: boardPatch }),
		obj({ op: lit("duplicate_board"), board, id: LayerId }),
		obj({ op: lit("remove_board"), board }),
		obj({ op: lit("reorder_board"), board, index: int({ min: 0, max: MAX_BOARDS - 1 }) }),
		obj({
			op: lit("add"),
			board,
			parent: opt(node),
			index,
			id: node,
			block: oneOf(...BLOCKS),
			patch: opt(NodePatch),
		}),
		obj({ op: lit("set"), board, node, patch: NodePatch }),
		obj({ op: lit("remove"), board, node }),
		obj({ op: lit("duplicate"), board, node, id: node }),
		obj({ op: lit("move"), board, node, toBoard: board, parent: opt(node), index, x: position, y: position }),
	]),
	{ min: 1, max: MAX_OPS },
);
export const Selection = obj({ board: opt(board), node: opt(node) });
export const Snapshot = obj({ content: source, revision: Revision, mtimeMs: num() });
export type Snapshot = Static<typeof Snapshot>;
const saveFields = { expectedRevision: Revision, content: source };
const Save = obj(saveFields);
const changeFields = { expectedRevision: Revision, operations: Operations };
const Change = obj(changeFields);
export const Saved = union([
	obj({ ok: lit(true), snapshot: Snapshot }),
	obj({ ok: lit(false), reason: oneOf("stale", "busy", "missing"), revision: opt(Revision) }),
]);
export type Saved = Static<typeof Saved>;
export const Canvas = puckPlugin.thing("canvas", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ name: opt(name), content: opt(source) }),
	state: { content: Snapshot },
	methods: { readContent: method(obj({}), Snapshot), save: method(Save, Saved), change: method(Change, Saved) },
	ticks: {
		read: { label: messages.message("readCanvas"), atLeast: viewer, gives: ["content", "readContent"] },
		write: { label: messages.message("writeCanvas"), atLeast: editor, gives: ["read", "save", "change"] },
	},
});
export type CanvasId = IdOf<typeof Canvas>;
export const CanvasId = str<CanvasId>({ min: 1, max: 160 });
export const CanvasView = puckPlugin.view("canvas");
export const CanvasClose = thingCloseContract(puckPlugin);
const fileFields = { machine: MachineId, path: Path };
export const FileTarget = obj(fileFields);
export type FileTarget = Static<typeof FileTarget>;
export const FileSnapshot = obj({ ...fileFields, snapshot: Snapshot, writable: bool() });
export const FileService = puckPlugin.remote("files", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		findFiles: method(FindFilesInputSchema, FindFilesResultSchema),
		read: method(
			obj({ ...fileFields, tool: opt(oneOf("open", "close", "inspect", "render", "export")) }),
			FileSnapshot,
		),
		create: method(obj({ ...fileFields, content: source }), FileSnapshot),
		save: method(obj({ ...fileFields, ...saveFields }), Saved),
		change: method(obj({ ...fileFields, ...changeFields }), Saved),
	},
});
export const CloseEvent = obj({ id: int({ min: 1 }), file: opt(FileTarget), canvas: opt(CanvasId) });
export type CloseEvent = Static<typeof CloseEvent>;
export const PaneClose = puckPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: CloseEvent },
	ticks: { read: { gives: ["requested"] } },
});
