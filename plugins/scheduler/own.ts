// Internal server <-> worker bridge contract for `rcarmo.scheduler`.
// Dispatches fenced `<sender kind="plugin">` prompts into target conversations.

import { bool, method, nul, obj, opt, Session, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { schedulerPlugin } from "./plugin.ts";

export const SessionSchedulerBridge = schedulerPlugin.remote("worker-bridge", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		validateModel: method(obj({ model: ModelChoice }), obj({ ok: bool(), reason: union([str(), nul()]) })),
		dispatchPrompt: method(
			obj({
				conversation: ConversationKey,
				taskName: str(),
				prompt: str(),
				requestId: str(),
				modelOverride: opt(union([ModelChoice, nul()])),
			}),
			obj({ dispatched: bool(), error: union([str(), nul()]) }),
		),
	},
});
