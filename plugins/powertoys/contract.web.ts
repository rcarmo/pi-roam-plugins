// Web-only side-part token and route shape for the `rcarmo.powertoys` Timing pane.

import { checkValue } from "@earendil-works/pi-roam/v1";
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
