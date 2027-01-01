import {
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
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { thingCloseContract } from "../../shared/pane-close/thing-close.ts";
import { messages } from "./messages.ts";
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
export const DiagramRevision = str({ min: 64, max: 64, pattern: "^[0-9a-f]{64}$" });
export const DiagramInspection = obj({
	revision: opt(DiagramRevision),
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
const revision = DiagramRevision;
export const DiagramXml = str({ min: 1, max: MAX_DIAGRAM_BYTES });
export const DiagramSummary = obj({ pages: int({ min: 1 }), nodes: int({ min: 0 }), edges: int({ min: 0 }) });
export type DiagramSummary = Static<typeof DiagramSummary>;
export const DiagramSnapshot = obj({
	xml: str(),
	revision,
	writable: bool(),
	frame: opt(str()),
	setupError: opt(str()),
	summary: opt(DiagramSummary),
});
export type DiagramSnapshot = Static<typeof DiagramSnapshot>;
export const SaveResult = union([
	obj({ ok: lit(true), revision, summary: opt(DiagramSummary) }),
	obj({ ok: lit(false), conflict: lit(true) }),
]);
export type SaveResult = Static<typeof SaveResult>;

export const DiagramThingValue = obj({ xml: DiagramXml, revision });
export const DrawioDiagramKind = drawioPlugin.thing("diagram", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ xml: opt(DiagramXml) }),
	state: { revision },
	methods: {
		openDiagram: method(obj({}), DiagramSnapshot),
		inspectDiagram: method(obj({}), DiagramInspection),
		saveDiagram: method(obj({ xml: DiagramXml, expectedRevision: revision }), SaveResult),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			atLeast: viewer,
			gives: ["revision", "inspectDiagram", "openDiagram"],
		},
		write: { label: messages.message("tickWrite"), atLeast: editor, gives: ["read", "saveDiagram"] },
	},
});
export type DrawioDiagramId = IdOf<typeof DrawioDiagramKind>;
export const DrawioDiagramId = str<DrawioDiagramId>();
export const DrawioDiagramView = drawioPlugin.view("diagram");
export const DrawioTabClose = thingCloseContract(drawioPlugin);

// A live request, not saved layout state. Reopening later cannot replay a close.
export const DrawioPaneCloseEvent = obj({
	id: int({ min: 1 }),
	target: opt(str({ min: 1, max: 4096 })),
	machine: opt(MachineId),
	diagram: opt(DrawioDiagramId),
});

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
		resolve: method(DiagramTarget, obj({ path: str() })),
		save: method(
			obj({ target: DiagramTarget, content: str({ max: MAX_DIAGRAM_BYTES }), expected: revision }),
			SaveResult,
		),
	},
});

const AgentFile = { machine: MachineId, path: str({ min: 1, max: 4096 }) };
export const DrawioAgentFiles = drawioPlugin.remote("agent-files", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		inspect: method(obj(AgentFile), DiagramInspection),
		open: method(obj(AgentFile), obj({ path: str() })),
		closeTarget: method(obj(AgentFile), obj({ path: str() })),
		write: method(
			obj({
				...AgentFile,
				folder: opt(str({ max: 4096 })),
				xml: DiagramXml,
				expectedRevision: opt(revision),
				overwrite: opt(bool()),
			}),
			obj({ path: str(), revision }),
		),
	},
});
