import { arr, bool, map, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";

/** Semantic glyph family displayed before a card title. */
export const SystemMapNodeKindSchema = oneOf("process", "endpoint", "store", "stopped");
export type SystemMapNodeKind = Static<typeof SystemMapNodeKindSchema>;

/** Operational health state — chromatic colour is reserved for anomalies (`warning`, `offline`). */
export const SystemMapStatusSchema = oneOf("normal", "active", "warning", "offline");
export type SystemMapStatus = Static<typeof SystemMapStatusSchema>;

/** Stroke cadence and weight for a connector family in the legend. */
export const SystemMapEdgeStyleSchema = oneOf("solid-strong", "solid-thin", "dashed", "dotted");
export type SystemMapEdgeStyle = Static<typeof SystemMapEdgeStyleSchema>;

/** Cardinal card boundary where a connector may depart or arrive. */
export const SystemMapPortSideSchema = oneOf("left", "right", "top", "bottom");
export type SystemMapPortSide = Static<typeof SystemMapPortSideSchema>;

/** Inline micro-visualisation rendered inside a node card. */
export const SystemMapChartSchema = obj({
	type: oneOf("sparkline", "threshold", "bars"),
	values: opt(arr(num())),
	level: opt(num()),
	height: opt(num({ min: 14, max: 120 })),
});
export type SystemMapChartSpec = Static<typeof SystemMapChartSchema>;

/** Individual service, process, store, region, or actor card inside a zone. */
export const SystemMapNodeSchema = obj({
	id: str({ min: 1 }),
	title: str({ min: 1 }),
	kind: opt(SystemMapNodeKindSchema),
	status: opt(SystemMapStatusSchema),
	subtitle: opt(str()),
	note: opt(str()),
	span: opt(num({ min: 1, max: 4 })),
	minHeight: opt(num({ min: 44, max: 320 })),
	chart: opt(SystemMapChartSchema),
});
export type SystemMapNodeSpec = Static<typeof SystemMapNodeSchema>;

/** Named sub-group inside a zone (for example repository or environment groups). */
export const SystemMapSectionSchema = obj({
	id: opt(str({ min: 1 })),
	label: opt(str()),
	columns: opt(num({ min: 1, max: 4 })),
	nodes: arr(SystemMapNodeSchema),
});
export type SystemMapSectionSpec = Static<typeof SystemMapSectionSchema>;

/** Ownership, host, or runtime boundary placed in a macro column. */
export const SystemMapZoneSchema = obj({
	id: str({ min: 1 }),
	title: str({ min: 1 }),
	meta: opt(str()),
	column: opt(num({ min: 0, max: 8 })),
	columns: opt(num({ min: 1, max: 4 })),
	status: opt(SystemMapStatusSchema),
	nodes: opt(arr(SystemMapNodeSchema)),
	sections: opt(arr(SystemMapSectionSchema)),
});
export type SystemMapZoneSpec = Static<typeof SystemMapZoneSchema>;

/** Legend entry mapping an edge `kind` identifier to a monochrome stroke style. */
export const SystemMapEdgeKindSchema = obj({
	id: str({ min: 1 }),
	label: str({ min: 1 }),
	style: SystemMapEdgeStyleSchema,
});
export type SystemMapEdgeKindSpec = Static<typeof SystemMapEdgeKindSchema>;

/** Directed or bidirectional relationship between two node cards. */
export const SystemMapEdgeSchema = obj({
	id: opt(str({ min: 1 })),
	from: str({ min: 1 }),
	to: str({ min: 1 }),
	kind: opt(str({ min: 1 })),
	bidirectional: opt(bool()),
	targetCaption: opt(str()),
	sourceCaption: opt(str()),
	fromSide: opt(SystemMapPortSideSchema),
	toSide: opt(SystemMapPortSideSchema),
});
export type SystemMapEdgeSpec = Static<typeof SystemMapEdgeSchema>;

/** Named operational narrative ("Follow a loop") highlighting a causal slice of the map. */
export const SystemMapLoopSchema = obj({
	id: str({ min: 1 }),
	label: str({ min: 1 }),
	summary: opt(str()),
	nodes: opt(arr(str({ min: 1 }))),
	edges: opt(arr(str({ min: 1 }))),
	captions: opt(map(str())),
});
export type SystemMapLoopSpec = Static<typeof SystemMapLoopSchema>;

/** Top-bar status callout paired with the map headline. */
export const SystemMapAlertSchema = obj({
	text: str({ min: 1 }),
	status: opt(SystemMapStatusSchema),
	focusLoop: opt(str({ min: 1 })),
	focusNode: opt(str({ min: 1 })),
});
export type SystemMapAlertSpec = Static<typeof SystemMapAlertSchema>;

/** Initial focus slice when the map first opens (`node` or `loop`). */
export const SystemMapFocusSchema = obj({
	node: opt(str({ min: 1 })),
	loop: opt(str({ min: 1 })),
});
export type SystemMapFocus = Static<typeof SystemMapFocusSchema>;

/** Complete declarative specification for an operational loop & topology map. */
export const SystemMapSpecSchema = obj({
	id: opt(str({ min: 1 })),
	title: opt(str()),
	headline: opt(str()),
	alert: opt(SystemMapAlertSchema),
	loopPrompt: opt(str()),
	defaultFocus: opt(SystemMapFocusSchema),
	columnWidth: opt(num({ min: 220, max: 640 })),
	columnGap: opt(num({ min: 36, max: 160 })),
	edgeKinds: opt(arr(SystemMapEdgeKindSchema)),
	loops: opt(arr(SystemMapLoopSchema)),
	zones: arr(SystemMapZoneSchema),
	edges: arr(SystemMapEdgeSchema),
});
export type SystemMapSpec = Static<typeof SystemMapSpecSchema>;

export { DEFAULT_SYSTEM_MAP_EDGE_KINDS } from "./layout.ts";
