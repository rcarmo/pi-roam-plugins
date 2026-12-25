import { Stack } from "@earendil-works/elanor-react";
import { thingMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, MessageMention } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo } from "react";
import { MapKind, messages } from "./contract.ts";
import type { MapSendData } from "./send.contract.ts";

const mapMention = thingMentionType(MapKind).name;

/** The transcript supplies the author and bubble, including while a follow-up is queued. */
export function MapSendBody({ entry, session }: EntryRendererProps<MapSendData>) {
	const { t } = useMessages(messages);
	const { map, name, revision, focus, point, highlights, note } = entry.data;
	const subject = useMemo(() => ({ workspace: session, thing: map }), [session, map]);
	const details = [t("sentRevision", revision)];
	if (focus?.node) details.push(t("sentNode", focus.node));
	if (focus?.loop) details.push(t("sentLoop", focus.loop));
	if (point) details.push(t("sentPoint", point));
	if (highlights.length) details.push(t("sentHighlights", highlights.join(", ")));
	return (
		<Stack gap="xSmall" style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
			<div>
				<MessageMention label={name} subject={subject} type={mapMention} />{" "}
				<span
					style={{
						color: "var(--semantic-color-text-secondary)",
						font: "var(--semantic-typography-ui-secondary)",
					}}
				>
					{details.join(" · ")}
				</span>
			</div>
			{note === null ? null : <span style={{ whiteSpace: "pre-wrap" }}>{note}</span>}
		</Stack>
	);
}
