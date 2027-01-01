import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComponentProps } from "react";
import type { recipientLabels } from "../send-to-agent/messages.ts";
import { RecipientPicker } from "../send-to-agent/recipient-picker.tsx";
import { SendToAgent, SendToChosenAgent } from "../send-to-agent/send-to-agent.tsx";

/** A verified local session uses its main conversation; a detached or inherited view asks. */
export function SendThingSnapshot({
	session,
	t,
	...props
}: Omit<ComponentProps<typeof SendToAgent>, "target" | "t"> & {
	readonly session?: SessionId | undefined;
	readonly t: ComponentProps<typeof SendToAgent>["t"] & ((key: keyof typeof recipientLabels) => string);
}) {
	if (session !== undefined) return <LocalSend {...props} t={t} session={session} />;
	return (
		<SendToChosenAgent {...props} t={t} chooseRecipient={(review) => <RecipientPicker t={t} review={review} />} />
	);
}
function LocalSend({ session, ...props }: Omit<ComponentProps<typeof SendToAgent>, "target"> & { session: SessionId }) {
	const main = useMainConversation(session);
	return main.kind === "ready" ? <SendToAgent {...props} target={{ session, conversation: main.main }} /> : null;
}
