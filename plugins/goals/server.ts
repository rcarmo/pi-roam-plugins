// Server facet for `rcarmo.goals`: registers the `GoalsPanePreference` personal preference.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { GoalsPanePreference } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [GoalsPanePreference]);
});
