// English strings for `rcarmo.notify` (sentence case per Pi Roam `docs/names.md`).

import { sendLabels } from "../../shared/send-to-agent/messages.ts";
import { notifyPlugin } from "./plugin.ts";

export const messages = notifyPlugin.messages({
	en: {
		...sendLabels,
		deliveryScope: "Notification log scope",
		scopeAllDeliveries: "All notifications",
		scopeSessionDeliveries: "This session",
		pickDelivery: "Delivery status to send",
		noDelivery: "Choose a delivery",
		deliveryOption: (title: string, time: string) => `${title} · ${time}`,
		noDeliveryChannel: "None",
		sendDeliveryContext: (time: string, status: string, trigger: string, priority: string, channels: string) =>
			`Delivery: ${time} · ${status}\nTrigger: ${trigger} · Priority: ${priority}\nChannels delivered: ${channels}`,
		sectionTitle: "Notify",
		sectionLead:
			"Configure Pushover and HTTPS Web Push / webhook channels sealed in pi.secrets, optional model-backed notification synthesis, session triggers, Markdown stripping, quiet hours, and 30-day log retention.",
		paneTitle: "Notify",
		viewerSummary: (notifications: number, channels: number) =>
			`${notifications} ${notifications === 1 ? "notification" : "notifications"} · ${channels} ${channels === 1 ? "channel" : "channels"} active`,
		commandOpenPane: "Open notify pane",
		commandOpenSettings: "Open notify settings…",
		enablePaneLabel: "Enable notify pane",
		enablePaneDescription: "Show Notify in session + menus and the command palette to view recent notifications.",
		formatSwitchLabel: "Notification text format",
		formatMarkdown: "Markdown",
		formatPlain: "Plaintext",
		testButton: "Send test notification",
		saveQuietButton: "Save quiet hours",
		pushoverHeading: "Pushover (pi.secrets)",
		pushoverTokenLabel: "App token",
		pushoverUserLabel: "User key",
		pushoverDeviceLabel: "Device (optional)",
		savePushoverButton: "Seal Pushover",
		webhookHeading: "HTTPS Web Push / webhook (pi.secrets)",
		webhookUrlLabel: "HTTPS endpoint URL",
		webhookSecretLabel: "HMAC signing secret (optional)",
		saveWebhookButton: "Seal endpoint",
		clearPushoverButton: "Clear Pushover",
		clearWebhookButton: "Clear Web Push / webhook",
		summarizerHeading: "Notification summarizer",
		summarizerEnableLabel: "Summarize notifications before sending",
		summarizerEnableDescription:
			"Synthesize outbound alerts with a selected provider and model. Token spend is tracked here and in Usage.",
		summarizerPromptLabel: "Summarizer prompt",
		savePromptButton: "Save prompt",
		resetPromptButton: "Reset default prompt",
		clearLogHeading: "Local notification log (30-day cap)",
		clearLogNote: "Notifications older than 30 days are pruned automatically from the local SQLite log.",
		clearLogButton: "Clear local log",
		clearLogQuestion: "Clear the local notification log?",
		clearLogConsequence:
			"This permanently deletes all delivery records from Pi Roam’s local notification log. Your notification channels and settings will not change.",
		clearLogConfirm: "Clear log",
		clearedLogNotice: "Cleared local notification log.",
		refreshButton: "Refresh notifications",
		triggerFailedLabel: "Alert when a session fails",
		triggerNeedsYouLabel: "Alert when a session needs input",
		triggerCompletedLabel: "Alert when a background run completes",
		stripMarkdownLabel: "Strip Markdown from notifications",
		stripMarkdownDescription:
			"Convert headings, emphasis, links, lists, and code blocks to plain text before sending alerts.",
		quietHoursLabel: "Suppress low and normal alerts during quiet hours",
		quietHoursDescription: (start: string, end: string, timezone: string) =>
			`${start}–${end} (${timezone}) — high-priority alerts still deliver.`,
		quietStartLabel: "Start (HH:MM)",
		quietEndLabel: "End (HH:MM)",
		quietTimezoneLabel: "Timezone",
		emptyDeliveries: "No notifications dispatched yet.",
		emptyUnconfiguredHint: "Configure Pushover or an HTTPS webhook in Your preferences → Notify.",
		loading: "Loading notifications…",
		loadingSettings: "Loading notification settings…",
		unavailable: "Notifications require owner access.",
		settingsUnavailable: "Channel credentials, triggers, and quiet hours require owner access.",
	},
});
