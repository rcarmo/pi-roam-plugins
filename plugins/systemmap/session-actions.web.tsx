import { type SessionId, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useEvents, useHeld, useLocate, usePageView } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useState } from "react";
import { useSessionThingTab } from "../../shared/pane-close/use-session-thing-tab.ts";
import { type MapId, MapTabClose } from "./contract.ts";
import type { MapRead } from "./presence.web.tsx";
import type { SendArgs } from "./send.contract.ts";
import { SendToAgent } from "./send-to-agent.web.tsx";

const NO_READ = [] as const;
type Props = {
	workspace: WorkspaceId;
	thing: MapId;
	read: MapRead | undefined;
	selection: Omit<SendArgs, "requestId" | "note">;
	summary: string;
	editing: boolean;
};

export function MapSessionActions(props: Props) {
	const { workspace, thing } = props;
	const tab = useSessionThingTab(workspace, thing);
	const page = usePageView();
	// The existing typed sender also supports an explicitly addressed view of a session's own Map.
	const target = page.kind === "target" || page.kind === "app" ? page.target : undefined;
	const direct =
		target?.kind === "thing" &&
		target.workspace === workspace &&
		target.thing === thing &&
		(page.kind === "target" || page.kind === "app") &&
		page.path.at(-1)?.kind === SessionWorkspace.name;
	const location = useLocate(direct ? { kind: "thing", workspace, thing } : undefined);
	const local = location.kind === "ready" && location.placement === "here" && location.row.letIn;
	const session = tab?.session ?? (direct && local ? sessionOf(workspace) : undefined);
	return session && <SessionActions key={session} {...props} tab={tab} session={session} />;
}

function SessionActions({
	tab,
	session,
	read,
	thing,
	selection,
	summary,
	editing,
}: Props & {
	tab: ReturnType<typeof useSessionThingTab>;
	session: SessionId;
}) {
	const [previewOpen, setPreviewOpen] = useState(false);
	const main = useMainConversation(session);
	const conversation = useHeld(
		AgentConversation,
		main.kind === "ready" ? { session, conversation: main.main } : undefined,
		NO_READ,
	);
	const send = read !== undefined && conversation.kind === "ready" && conversation.held.can.send !== undefined;
	const close = useHeld(MapTabClose, tab && { session }, NO_READ);
	useEvents(close.kind === "ready" ? close.held.can.read?.requested : undefined, ({ value }) => {
		if (tab && value.thing === thing && !editing && !(send && previewOpen)) tab.tabs.close([tab.pane]);
	});
	return (
		send && (
			<SendToAgent
				key={main.kind === "ready" ? main.main : undefined}
				read={read}
				selection={selection}
				summary={summary}
				onPreviewChange={setPreviewOpen}
			/>
		)
	);
}
