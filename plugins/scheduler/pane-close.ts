import { obj, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { schedulerPlugin } from "./plugin.ts";

// A live request, not saved layout state. Reopening later cannot replay a close.
export const SchedulerPaneCloseEvent = obj({});

export const SchedulerPaneClose = schedulerPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: SchedulerPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});
