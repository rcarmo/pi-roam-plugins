import {
	arr,
	bool,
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
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { drawioPlugin } from "./plugin.ts";

export const MAX_DIAGRAM_BYTES = 2 * 1024 * 1024;
export const MAX_XML_CHARS = 8 * 1024 * 1024;
export const MAX_DIAGRAM_PAGES = 100;
export const MAX_PAGE_NAME = 256;
export const MAX_EXPORT_BYTES = 4 * 1024 * 1024;
export const MAX_PNG_SIDE = 4096;
export const FRAME_ROUTE = drawioPlugin.route("frame");
export const PANE_ID = drawioPlugin.id("pane");

export function diagramKind(path: string): "xml" | "svg" | undefined {
	return /\.(drawio|dio)\.svg$/i.test(path) ? "svg" : /\.(drawio|dio)$/i.test(path) ? "xml" : undefined;
}

const coord = opt(num());
const Cell = obj({
	id: str(),
	label: opt(str()),
	parent: opt(str()),
	source: opt(str()),
	target: opt(str()),
	geometry: opt(obj({ x: coord, y: coord, width: coord, height: coord })),
});
export const DiagramInspection = obj({
	format: oneOf("svg", "mxfile", "mxGraphModel"),
	pages: arr(
		obj({
			id: opt(str()),
			name: str(),
			encoding: oneOf("xml", "deflate"),
			cells: int({ min: 0 }),
			nodeCount: int({ min: 0 }),
			edgeCount: int({ min: 0 }),
			nodes: arr(Cell),
			edges: arr(Cell),
		}),
	),
	truncated: bool(),
});
export type DiagramInspection = Static<typeof DiagramInspection>;
export const DiagramValidation = union([
	obj({ valid: lit(true), format: oneOf("svg", "mxfile", "mxGraphModel"), pages: int({ min: 1 }) }),
	obj({ valid: lit(false), error: str() }),
]);

export const DiagramTarget = obj({ workspace: WorkspaceId, machine: MachineId, path: str({ min: 1, max: 4096 }) });
export type DiagramTarget = Static<typeof DiagramTarget>;
const revision = str({ min: 64, max: 64 });
export const DiagramSnapshot = obj({
	xml: str(),
	revision,
	writable: bool(),
	frame: opt(str()),
	setupError: opt(str()),
});
export type DiagramSnapshot = Static<typeof DiagramSnapshot>;
export const SaveResult = union([obj({ ok: lit(true), revision }), obj({ ok: lit(false), conflict: lit(true) })]);
export type SaveResult = Static<typeof SaveResult>;

// A live request, not saved layout state. Reopening later cannot replay a close.
export const DrawioPaneCloseEvent = obj({ id: int({ min: 1 }), target: opt(str({ min: 1, max: 2048 })) });

export const DrawioPaneClose = drawioPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: DrawioPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export const DrawioService = drawioPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		open: method(DiagramTarget, DiagramSnapshot),
		save: method(
			obj({ target: DiagramTarget, content: str({ max: MAX_DIAGRAM_BYTES }), expected: revision }),
			SaveResult,
		),
	},
});
