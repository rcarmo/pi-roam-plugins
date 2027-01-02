import {
	arr,
	bool,
	event,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { GRAPH_GROUP_MAX, GRAPH_QUERY_MAX } from "./graph-query.ts";
import { flintPlugin } from "./plugin.ts";

export const GRAPH_NODES_MAX = 20_000;
export const GRAPH_EDGES_MAX = 100_000;
export const GRAPH_WIRE_MAX = 12 * 1024 * 1024;
export const GRAPH_PATH_MAX = 4096;
export const GRAPH_LABEL_MAX = 256;
export const GRAPH_NEIGHBOURS_MAX = 50;
const boundedPath = str({ min: 1, max: GRAPH_PATH_MAX });
const nodeId = str({ min: 1, max: GRAPH_PATH_MAX + 16 });
const query = str({ max: GRAPH_QUERY_MAX });
export const GraphDirection = oneOf("both", "incoming", "outgoing");
export const GraphNode = obj({
	id: nodeId,
	kind: oneOf("note", "attachment", "tag", "missing", "ambiguous"),
	label: str({ min: 1, max: GRAPH_LABEL_MAX }),
	path: union([boundedPath, nul()]),
	modified: union([num(), nul()]),
});
export const GraphEdge = obj({
	from: nodeId,
	to: nodeId,
	count: int({ min: 1 }),
	embed: bool(),
});
export const GraphProjection = obj({
	revision: int({ min: 0 }),
	watching: bool(),
	nodes: arr(GraphNode, { max: GRAPH_NODES_MAX }),
	edges: arr(GraphEdge, { max: GRAPH_EDGES_MAX }),
	groups: arr(arr(nodeId, { max: GRAPH_NODES_MAX }), { max: GRAPH_GROUP_MAX }),
	matches: union([arr(nodeId, { max: GRAPH_NODES_MAX }), nul()]),
	excluded: arr(nodeId, { max: GRAPH_NODES_MAX }),
	partial: arr(oneOf("index", "nodes", "edges", "references", "response"), { max: 5 }),
});
export const GraphQueryInput = obj({
	query,
	exclude: query,
	groups: arr(query, { max: GRAPH_GROUP_MAX }),
	refresh: bool(),
});
export const GraphNeighboursResult = obj({
	path: boundedPath,
	incoming: arr(boundedPath, { max: GRAPH_NEIGHBOURS_MAX }),
	outgoing: arr(boundedPath, { max: GRAPH_NEIGHBOURS_MAX }),
	truncated: bool(),
});
export type GraphNode = Static<typeof GraphNode>;
export type GraphEdge = Static<typeof GraphEdge>;
export type GraphProjection = Static<typeof GraphProjection>;
export type GraphDirection = Static<typeof GraphDirection>;
export type GraphQueryInput = Static<typeof GraphQueryInput>;

export const FlintGraph = flintPlugin.remote(
	"graph-data",
	{
		version: 1,
		params: { session: SessionId, machine: MachineId, folder: boundedPath },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { revision: int({ min: 0 }), watching: bool() },
		methods: {
			snapshot: method(GraphQueryInput, GraphProjection),
			note: method(obj({ path: boundedPath }), obj({ path: boundedPath })),
		},
	},
	{ linger: false },
);

export const FlintGraphAgent = flintPlugin.remote("graph-neighbours", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		neighbours: method(
			obj({
				session: SessionId,
				machine: MachineId,
				folder: boundedPath,
				path: boundedPath,
				limit: int({ min: 1, max: GRAPH_NEIGHBOURS_MAX }),
			}),
			GraphNeighboursResult,
		),
	},
});

export const GraphCloseEvent = obj({ id: int({ min: 1 }) });
export const FlintGraphClose = flintPlugin.remote("graph-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: GraphCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});
export const GraphRequested = obj({ requested: lit(true) });
export const FlintGraphCloseRequests = flintPlugin.local("graph-close-requests", {
	version: 1,
	params: {},
	members: { requested: event(GraphCloseEvent), close: method(obj({}), GraphRequested) },
});
