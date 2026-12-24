// Server facet for `rcarmo.powertoys`: registers personal PowerToys preferences.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	HideInvitePreference,
	TimingPanePreference,
} from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [
		TimingPanePreference,
		ComposerResizePreference,
		HideInvitePreference,
		FocusTitlePreference,
	]);
});
