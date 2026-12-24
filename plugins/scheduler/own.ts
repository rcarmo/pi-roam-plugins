// Internal server <-> worker bridge contract for `rcarmo.scheduler`.
// Dispatches fenced `<sender kind="plugin">` prompts (with optional model override) or executes
// shell scripts inside the target session's working environment.

import { bool, int, method, nul, obj, opt, Session, SessionId, str, union } from "@earendil-works/pi-roam/v1";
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
				systemPrompt: opt(union([str(), nul()])),
				requestId: str(),
				modelOverride: opt(union([ModelChoice, nul()])),
			}),
			obj({ dispatched: bool(), error: union([str(), nul()]) }),
		),
		executeScript: method(
			obj({
				conversation: ConversationKey,
				taskName: str(),
				command: str(),
				cwd: opt(union([str(), nul()])),
				timeoutSec: int({ min: 1, max: 3_600 }),
			}),
			obj({
				ok: bool(),
				exitCode: union([int(), nul()]),
				outputSummary: union([str(), nul()]),
				error: union([str(), nul()]),
			}),
		),
	},
});
