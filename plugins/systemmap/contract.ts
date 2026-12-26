import { Callouts, Focus, Highlights, Revision, Target } from "./selection.ts";

export { Callout, Callouts, CalloutTone, Focus, Highlights, Id, Revision, Target } from "./selection.ts";

import {
	arr,
	bool,
	Caller,
	editor,
	type IdOf,
	method,
	nul,
	num,
	obj,
	opt,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { thingCloseContract } from "../../shared/pane-close/thing-close.ts";
import { SystemMapSpecSchema } from "../../shared/system-map/schema.ts";
import { FeedAction, FeedReply, Proposal, SourceChange, SourceList } from "./feed.ts";
import { messages } from "./messages.ts";
import { systemmapPlugin } from "./plugin.ts";
import { SendArgs } from "./send.contract.ts";

export { messages };
export const Snapshot = obj({ revision: Revision, spec: SystemMapSpecSchema });
export type Snapshot = Static<typeof Snapshot>;
const Coordinate = num({ min: -1_000_000, max: 1_000_000 });
const Extent = num({ min: 0.01, max: 2_000_000 });
export const Point = obj({ x: Coordinate, y: Coordinate });
export type Point = Static<typeof Point>;
export const Viewport = obj({ x: Coordinate, y: Coordinate, w: Extent, h: Extent });
export type Viewport = Static<typeof Viewport>;
const Tab = str({ min: 1, max: 80, pattern: "^[A-Za-z0-9_-]+$" });
const live = {
	tab: Tab,
	revision: Revision,
	cursor: union([Point, nul()]),
	viewport: union([Viewport, nul()]),
	focus: Focus,
	point: Target,
	highlights: Highlights,
	callouts: opt(Callouts),
};
export const Look = obj(live);
export type Look = Static<typeof Look>;
export const Viewer = obj({ ...live, by: Caller, name: str() });
export type Viewer = Static<typeof Viewer>;
export const Guide = obj({
	revision: Revision,
	point: opt(Target),
	highlights: opt(Highlights),
	callouts: opt(Callouts),
	focus: opt(Focus),
	clear: opt(bool()),
});
export type Guide = Static<typeof Guide>;
export const Motion = obj({
	who: Caller,
	at: opt(union([Point, nul()])),
	stage: opt(union([Snapshot, nul()])),
});
export type Motion = Static<typeof Motion>;
export const MapView = systemmapPlugin.view("map");

/** Scripts are stored separately from exported specs. The live views and cursor motion are scoped to one workspace. */
export const MapKind = systemmapPlugin.thing("map", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ spec: opt(SystemMapSpecSchema) }),
	state: { snapshot: Snapshot, here: arr(Viewer) },
	events: { motion: Motion },
	methods: {
		feeds: method(FeedAction, FeedReply),
		sources: method(obj({ revision: Revision, set: opt(SourceChange) }), SourceList),
		propose: method(obj({ revision: Revision, script: Proposal })),
		readMap: method(obj({}), Snapshot),
		write: method(Snapshot, Revision),
		stage: method(union([Snapshot, nul()])),
		look: method(Look),
		leave: method(obj({ tab: Tab })),
		point: method(union([Point, nul()])),
		guide: method(Guide),
		send: method(SendArgs, nul()),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["snapshot", "here", "motion", "readMap", "look", "leave", "point", "send"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "write", "stage", "guide", "feeds", "propose", "sources"],
			atLeast: participant,
		},
	},
});
export type MapId = IdOf<typeof MapKind>;
export const MapId = str<MapId>();

export const MapTabClose = thingCloseContract(systemmapPlugin);
