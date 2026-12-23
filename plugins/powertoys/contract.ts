// Plugin settings Thing kind, personal preferences, and clamp constants for `rcarmo.powertoys`.

import { bool, obj, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { powertoysPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";
export {
	COMPOSER_HEIGHT_STORAGE_KEY,
	COMPOSER_MAX_HEIGHT_CAP,
	COMPOSER_MIN_HEIGHT_DESKTOP,
	COMPOSER_MIN_HEIGHT_MOBILE,
	clampComposerHeight,
	readStoredComposerHeight,
	writeStoredComposerHeight,
} from "./resize.ts";

/** Seeded Global settings Thing for PowerToys (`Settings -> PowerToys`). */
export const PowertoysSettingsKind = powertoysPlugin.thing("settings", {
	version: 1,
	seed: { name: "PowerToys", input: {} },
	input: obj({}),
	ticks: {
		view: { label: messages.message("settingsTitle"), atLeast: viewer, for: "people", gives: [] },
	},
});

/** Enables the vertical thumb dragger on Pi Roam compose boxes when `rcarmo.powertoys` is active. */
export const ComposerResizePreference = powertoysPlugin.preference<boolean>("composer-resize", {
	version: 1,
	schema: bool(),
	default: true,
});
