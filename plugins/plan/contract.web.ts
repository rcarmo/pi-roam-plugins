// Web-only side-part token and route shape for the `rcarmo.plan` session Plan pane.

import { checkValue } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

const planWeb = plugin("rcarmo.plan");

/**
 * Splittable session Plan checklist pane (`~side/rcarmo.plan.pane[/<conversation>]`).
 * `undefined` follows the session view's bound conversation (`Main`) when submitting prompts.
 */
export const PlanPane = planWeb.sidePart<ConversationKey | undefined>("pane");

/** Route shape for `PlanPane`: optional `<conversation>` segment. */
export const planPaneRoute: RouteShape<ConversationKey | undefined> = {
	parse: (segments) => {
		const [conversation, ...inner] = segments;
		if (conversation === undefined || conversation === "") return { value: undefined, inner: [] };
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return { value: conversation as ConversationKey, inner };
	},
	format: (conversation) => (!conversation ? [] : [conversation]),
};
