import { method, obj, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { scriptFields } from "./feed.ts";
import { systemmapPlugin } from "./plugin.ts";
import { FeedUpdates } from "./sample.ts";

/** Server-only: no file name, URL or credential crosses into the sandbox. */
export const FeedBridge = systemmapPlugin.remote("feed-worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		compute: method(obj({ code: scriptFields.code, input: str({ max: 512 * 1024 }) }), FeedUpdates),
	},
});
