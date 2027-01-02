import type { Design } from "./model.ts";
import type { LayerSelection } from "./selection.ts";

const HISTORY_FRAMES = 32;
export type TimelineFrame = { design: Design; selection: LayerSelection };
export type Timeline = { all: TimelineFrame[]; at: number };

export function recordTimeline(previous: Timeline | undefined, from: TimelineFrame, to: TimelineFrame): Timeline {
	const all = previous ? [...previous.all.slice(0, previous.at), from, to].slice(-HISTORY_FRAMES) : [to];
	return { all, at: all.length - 1 };
}

export function stepTimeline(previous: Timeline, delta: number) {
	const at = Math.max(0, Math.min(previous.all.length - 1, previous.at + delta));
	const frame = previous.all[at];
	return at === previous.at || !frame ? undefined : { timeline: { ...previous, at }, frame };
}
