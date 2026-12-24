// Server facet for `rcarmo.themes`: registers personal appearance preferences and the zero-FOUC head script.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { PageHeadScripts } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { PalettePreference, StripedTablesPreference, TintPreference } from "./contract.ts";
import { THEME_HEAD_SCRIPT } from "./head-script.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [PalettePreference, StripedTablesPreference, TintPreference]);
	self.contribute(PageHeadScripts, { source: THEME_HEAD_SCRIPT, when: "always" });
});
