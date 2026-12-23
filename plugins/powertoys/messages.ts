// English strings for `rcarmo.powertoys`.

import { powertoysPlugin } from "./plugin.ts";

export const messages = powertoysPlugin.messages({
	en: {
		settingsTitle: "PowerToys",
		settingsLead: "Client shell enhancements. Each option takes effect immediately without reloading the page.",
		composerResizeLabel: "Enable resizable compose box",
		composerResizeDescription:
			"Show a top thumb dragger on compose boxes to resize their height (double-click to reset).",
		handleLabel: "Resize compose box",
		handleHint: "Drag vertically to resize compose box; double-click to reset height",
	},
});
