// Server facet for `rcarmo.powertoys`: serves the seeded PowerToys settings Thing and composer-resize preference.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ComposerResizePreference, PowertoysSettingsKind } from "./contract.ts";

export default defineFacet((host, self) => {
	thingServer(host, PowertoysSettingsKind, { implement: () => ({}) });
	self.contribute(Preferences, [ComposerResizePreference]);
});
