// Shared wire schemas, preferences, and owner/worker remote contracts for `rcarmo.notify`.
// Plaintext credentials never cross worker or read responses: secrets are sealed exclusively via `pi.secrets`.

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
	validateHttpsDestinationUrl,
} from "./policy.ts";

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

export const NotifyQuietHoursSchema = obj({
	enabled: bool(),
	start: str({ min: 4, max: 5 }),
	end: str({ min: 4, max: 5 }),
	timezone: str({ min: 1, max: 120 }),
});
export type NotifyQuietHours = Static<typeof NotifyQuietHoursSchema>;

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
	triggers: opt(NotifyTriggersConfigSchema),
	quietHours: opt(NotifyQuietHoursSchema),
});
export type ConfigureNotifyInput = Static<typeof ConfigureNotifyInputSchema>;

/** Personal preference toggling whether Notify appears in session `+` menus and `Cmd+K`. */
export const NotifyPanePreference = notifyPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Owner-only server administration contract (`pi.secrets`-sealed credentials + Test Notification). */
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
