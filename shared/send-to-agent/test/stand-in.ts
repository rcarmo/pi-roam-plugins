import { allow, constant, type SessionId, type Static } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, type Send } from "@earendil-works/pi-roam/v1/sessions";
import type { StandIn } from "@earendil-works/pi-roam/v1/testing/page";

/** No real worker or transcript. A test may refuse a call or hold it pending. */
export function sendStandIn(
	session: SessionId,
	onSend?: (message: Static<typeof Send>, conversation: ConversationKey) => void | Promise<void>,
	canSend = true,
): StandIn {
	return {
		session,
		serve: (host) =>
			host.serve(
				AgentConversation,
				({ conversation }) => ({
					view: () => constant(null),
					returned: () => constant([]),
					submit: async (args) => {
						await onSend?.(args, conversation);
						return null;
					},
					entries: async () => ({ items: [], more: false }),
					image: async () => new Uint8Array(),
					withdraw: async () => "gone" as const,
					take: async () => false,
					abort: async () => null,
					compact: async () => null,
					cancelCompaction: async () => null,
				}),
				{ admit: () => constant(allow({ granted: canSend ? (["read", "send"] as const) : (["read"] as const) })) },
			),
	};
}
