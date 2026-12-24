// Server facet for `rcarmo.plan`: registers the `PlanPanePreference` personal preference.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { PlanPanePreference } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [PlanPanePreference]);
});
