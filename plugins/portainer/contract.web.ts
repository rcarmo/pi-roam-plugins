// Web-only side-part token and route shape for `rcarmo.portainer`.
// Note: never re-export `./contract.ts` from a facet contract (`pi-roam plugin check` boundary rule).

import { checkValue } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

const portainerWeb = plugin("rcarmo.portainer");

export const PortainerPane = portainerWeb.sidePart<ConversationKey | undefined>("pane");

export const portainerPaneRoute: RouteShape<ConversationKey | undefined> = {
	parse: (segments) => {
		const [conversation, ...inner] = segments;
		if (conversation === undefined || conversation === "") return { value: undefined, inner: [] };
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return { value: conversation as ConversationKey, inner };
	},
	format: (conversation) => (!conversation ? [] : [conversation]),
};
