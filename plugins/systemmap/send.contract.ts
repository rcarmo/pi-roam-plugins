import { obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import type { MapId } from "./contract.ts";
import { systemmapPlugin } from "./plugin.ts";
import { Focus, Highlights, Revision, Target } from "./selection.ts";

export const NOTE_MAX = 4_000;

export const SendArgs = obj({
	// The server prefixes the map id; SessionControl permits 200 characters in all.
	requestId: str({ min: 1, max: 160 }),
	note: opt(str({ min: 1, max: NOTE_MAX })),
	revision: Revision,
	focus: Focus,
	highlights: Highlights,
	point: Target,
});
export type SendArgs = Static<typeof SendArgs>;

/** A transcript keeps the selection as sent, not a subscription to the map or the sender's live view. */
export type MapSendData = Pick<SendArgs, "revision" | "focus" | "highlights" | "point"> & {
	readonly map: MapId;
	readonly name: string;
	readonly note: string | null;
};
export const MapSend = systemmapPlugin.entry<MapSendData>("send");
