// Shared wire schemas, preferences, and owner/worker remote contracts for `rcarmo.notify`.
// Plaintext credentials never cross worker, preference, or read responses: secrets are sealed exclusively via `pi.secrets`.

import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { notifyPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";
export {
	isQuietNow,
	parseNotifyClockMinutes,
	shouldSuppressAlert,
	stripNotifyMarkdown,
	validateHttpsDestinationUrl,
} from "./policy.ts";

export const NOTIFY_RETENTION_DAYS = 30;
export const NOTIFY_RETENTION_MS = NOTIFY_RETENTION_DAYS * 86_400_000;

export const NotifyLogFormatSchema = oneOf("markdown", "plain");
export type NotifyLogFormat = Static<typeof NotifyLogFormatSchema>;

export const NotifyPrioritySchema = oneOf("low", "normal", "high");
export type NotifyPriority = Static<typeof NotifyPrioritySchema>;

export const NotifyTriggerKindSchema = oneOf("agent", "test", "failed", "needs_you", "completed");
export type NotifyTriggerKind = Static<typeof NotifyTriggerKindSchema>;

export const NotifyDeliveryStatusSchema = oneOf(
	"sent",
	"suppressed_quiet_hours",
	"skipped_unconfigured",
	"skipped_disabled_trigger",
	"failed",
);
export type NotifyDeliveryStatus = Static<typeof NotifyDeliveryStatusSchema>;

export const NotifyTriggersConfigSchema = obj({
	onFailed: bool(),
	onNeedsYou: bool(),
	onCompleted: bool(),
});
export type NotifyTriggersConfig = Static<typeof NotifyTriggersConfigSchema>;

export const DEFAULT_NOTIFY_TRIGGERS: NotifyTriggersConfig = {
	onFailed: true,
	onNeedsYou: true,
	onCompleted: false,
};

export const NotifyQuietHoursSchema = obj({
	enabled: bool(),
	start: str({ min: 4, max: 5 }),
	end: str({ min: 4, max: 5 }),
	timezone: str({ min: 1, max: 120 }),
});
export type NotifyQuietHours = Static<typeof NotifyQuietHoursSchema>;

export const DEFAULT_NOTIFY_QUIET_HOURS: NotifyQuietHours = {
	enabled: false,
	start: "23:00",
	end: "07:00",
	timezone: "UTC",
};

export const NotifyDeliveryRecordSchema = obj({
	id: str(),
	trigger: NotifyTriggerKindSchema,
	priority: NotifyPrioritySchema,
	title: str(),
	message: str(),
	channels: arr(str()),
	status: NotifyDeliveryStatusSchema,
	error: union([str(), nul()]),
	timestampMs: int({ min: 0 }),
});
export type NotifyDeliveryRecord = Static<typeof NotifyDeliveryRecordSchema>;

export const NotifyPublicStatusSchema = obj({
	pushoverConfigured: bool(),
	pushoverHint: union([str(), nul()]),
	webhookConfigured: bool(),
	webhookHostHint: union([str(), nul()]),
	stripMarkdown: bool(),
	triggers: NotifyTriggersConfigSchema,
	quietHours: NotifyQuietHoursSchema,
	recentDeliveries: arr(NotifyDeliveryRecordSchema),
});
export type NotifyPublicStatus = Static<typeof NotifyPublicStatusSchema>;

export const ConfigureNotifyInputSchema = obj({
	pushover: opt(
		union([
			obj({
				appToken: str({ min: 1, max: 256 }),
				userKey: str({ min: 1, max: 256 }),
				device: opt(str({ max: 120 })),
			}),
			nul(),
		]),
	),
	webhook: opt(
		union([
			obj({
				url: str({ min: 8, max: 1024 }),
				signingSecret: opt(str({ max: 256 })),
				vapidPublicKey: opt(str({ max: 256 })),
			}),
			nul(),
		]),
	),
	stripMarkdown: opt(bool()),
	triggers: opt(NotifyTriggersConfigSchema),
	quietHours: opt(NotifyQuietHoursSchema),
});
export type ConfigureNotifyInput = Static<typeof ConfigureNotifyInputSchema>;

/** Personal preference toggling whether the Notify viewer appears in session `+` menus and `Cmd+K`. */
export const NotifyPanePreference = notifyPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Personal preference choosing Markdown preview or raw plaintext in the Notify viewer pane. */
export const NotifyLogFormatPreference = notifyPlugin.preference<NotifyLogFormat>("log-format", {
	version: 1,
	schema: NotifyLogFormatSchema,
	default: "markdown",
});

/** Personal preference toggling whether Markdown formatting is stripped into plain text before dispatching alerts. */
export const NotifyStripMarkdownPreference = notifyPlugin.preference<boolean>("strip-markdown", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Personal preference storing per-transition automatic alert triggers. */
export const NotifyTriggersPreference = notifyPlugin.preference<NotifyTriggersConfig>("triggers", {
	version: 1,
	schema: NotifyTriggersConfigSchema,
	default: DEFAULT_NOTIFY_TRIGGERS,
});

/** Personal preference storing quiet-hour suppression rules. */
export const NotifyQuietHoursPreference = notifyPlugin.preference<NotifyQuietHours>("quiet-hours", {
	version: 1,
	schema: NotifyQuietHoursSchema,
	default: DEFAULT_NOTIFY_QUIET_HOURS,
});

/** Owner-only server contract backing `Your preferences -> Notify` (`pi.secrets` sealing + Test Notification) and the read-only `Notify` viewer pane. */
export const NotifyAdmin = notifyPlugin.remote("admin", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		revision: int({ min: 0 }),
	},
	methods: {
		status: method(obj({}), NotifyPublicStatusSchema),
		configure: method(ConfigureNotifyInputSchema, NotifyPublicStatusSchema),
		clearDeliveries: method(obj({}), NotifyPublicStatusSchema),
		sendTest: method(
			obj({
				title: opt(str({ max: 160 })),
				message: opt(str({ max: 1000 })),
			}),
			obj({ delivery: NotifyDeliveryRecordSchema, status: NotifyPublicStatusSchema }),
		),
	},
});

/** Worker-only outbound gateway (cannot read or mutate `pi.secrets`; only dispatches nudges & transition events). */
export const NotifyWorkerGateway = notifyPlugin.remote("worker-gateway", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		status: method(obj({}), NotifyPublicStatusSchema),
		sendPush: method(
			obj({
				session: SessionId,
				title: opt(str({ min: 1, max: 160 })),
				message: str({ min: 1, max: 2000 }),
				priority: opt(NotifyPrioritySchema),
				force: opt(bool()),
			}),
			obj({ delivery: NotifyDeliveryRecordSchema }),
		),
		reportTransition: method(
			obj({
				session: SessionId,
				kind: oneOf("failed", "needs_you", "completed"),
				summary: str({ max: 600 }),
			}),
			obj({ recorded: lit(true) }),
		),
	},
});
