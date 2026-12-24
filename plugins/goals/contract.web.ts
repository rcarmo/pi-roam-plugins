// Web-only side-part token and route shape for `rcarmo.goals`.

import { checkValue } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

const goalsWeb = plugin("rcarmo.goals");

export const GoalsPane = goalsWeb.sidePart<ConversationKey | undefined>("pane");

export const goalsPaneRoute: RouteShape<ConversationKey | undefined> = {
	parse: (segments) => {
		const [conversation, ...inner] = segments;
		if (conversation === undefined || conversation === "") return { value: undefined, inner: [] };
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return { value: conversation as ConversationKey, inner };
	},
	format: (conversation) => (conversation === undefined ? [] : [conversation]),
};
