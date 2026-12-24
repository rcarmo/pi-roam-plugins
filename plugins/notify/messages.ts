// English strings for `rcarmo.notify` (sentence case per Pi Roam `docs/names.md`).

import { notifyPlugin } from "./plugin.ts";

export const messages = notifyPlugin.messages({
	en: {
		sectionTitle: "Notify",
		sectionLead:
			"Pushover and HTTPS Web Push / webhook alerts sealed in pi.secrets, with per-trigger rules and quiet-hour suppression.",
		paneTitle: "Notify",
		commandOpenPane: "Open notify pane",
		commandOpenSettings: "Open notify settings…",
		enablePaneLabel: "Enable notify pane",
		enablePaneDescription:
			"Show Notify in session + menus and the command palette to inspect alert history and send test notifications.",
		testButton: "Send test notification",
		saveButton: "Save settings",
		clearPushoverButton: "Clear Pushover",
		clearWebhookButton: "Clear Web Push / webhook",
		refreshButton: "Refresh alerts",
		triggerFailedLabel: "Alert when a session fails",
		triggerNeedsYouLabel: "Alert when a session needs input",
		triggerCompletedLabel: "Alert when a background run completes",
		deliveriesHeading: "Recent deliveries",
		emptyDeliveries: "No notifications dispatched yet.",
		loading: "Loading notification settings…",
		unavailable: "Notification settings require owner access.",
	},
});
