// Web-only side-part token and route shape for `rcarmo.powertoys` (`Timing`).

import { checkValue, map, num } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

const powertoysWeb = plugin("rcarmo.powertoys");

/**
 * Splittable session Timing waterfall pane (`~side/rcarmo.powertoys.timing[/<conversation>]`).
 * `undefined` follows the session view's bound conversation (`Main`).
 */
export const TimingPane = powertoysWeb.sidePart<ConversationKey | undefined>("timing");

/** Route shape for `TimingPane`: optional `<conversation>` segment. */
export const timingPaneRoute: RouteShape<ConversationKey | undefined> = {
	parse: (segments) => {
		const [conversation, ...inner] = segments;
		if (conversation === undefined || conversation === "") return { value: undefined, inner: [] };
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return { value: conversation as ConversationKey, inner };
	},
	format: (conversation) => (!conversation ? [] : [conversation]),
};

/** Recency of model providers picked on this device. */
export const PowertoysRecentProviders = powertoysWeb.pageSlot("recent-providers", {
	initial: {},
	stored: { version: 1, schema: map(num()) },
});
