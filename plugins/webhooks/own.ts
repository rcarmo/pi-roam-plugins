// Server-only bridge. Evaluation does not open or access the session harness.

import {
	method,
	nul,
	obj,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, Location, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	RedirectName,
	ScriptOutcomeFields,
	WEBHOOK_PROMPT_MAX_CHARS,
	WEBHOOK_SCRIPT_MAX_CHARS,
	WebhookId,
} from "./contract.ts";
import { webhooksPlugin } from "./plugin.ts";

export const ScriptEvaluation = obj({ ...ScriptOutcomeFields, redirectTo: opt(RedirectName) });
export type ScriptEvaluation = Static<typeof ScriptEvaluation>;

export const SessionWebhookScripts = webhooksPlugin.remote("script-evaluation", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		evaluate: method(obj({ script: str({ max: WEBHOOK_SCRIPT_MAX_CHARS }), request: unknown() }), ScriptEvaluation),
	},
});

export const SessionWebhooksBridge = webhooksPlugin.remote("delivery-bridge", {
	// The v1 bridge is private to this plugin. A mismatched worker must fail closed, not run the old combined path.
	version: 2,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		deliver: method(
			obj({
				webhook: WebhookId,
				conversation: ConversationKey,
				requestId: str({ min: 1, max: 200 }),
				model: union([ModelChoice, nul()]),
				location: union([Location, nul()]),
				prompt: str({ min: 1, max: WEBHOOK_PROMPT_MAX_CHARS }),
			}),
			nul(),
		),
	},
});
