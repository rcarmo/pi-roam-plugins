// Shared wire schemas, remote contracts, and preferences for `rcarmo.scheduler`.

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
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { schedulerPlugin } from "./plugin.ts";

export {
	defaultSystemTimezone,
	getZonedParts,
	isInQuietHours,
	isValidIanaTimezone,
	nextCronFireMs,
	type ParsedCron,
	parseClockHhMm,
	parseCronExpression,
	type QuietHoursWindow,
} from "./cron.ts";
export { messages } from "./messages.ts";

export const ScheduleKindSchema = oneOf("cron", "once");
export type ScheduleKind = Static<typeof ScheduleKindSchema>;

export const TaskRunStatusSchema = oneOf("dispatched", "skipped_quiet", "skipped_muted", "skipped_archived", "failed");
export type TaskRunStatus = Static<typeof TaskRunStatusSchema>;

export const QuietHoursSchema = obj({
	start: str({ min: 4, max: 5 }),
	end: str({ min: 4, max: 5 }),
});
export type QuietHours = Static<typeof QuietHoursSchema>;

export const ScheduledTaskSchema = obj({
	id: str({ min: 1, max: 120 }),
	name: str({ min: 1, max: 160 }),
	session: SessionId,
	conversation: ConversationKey,
	kind: ScheduleKindSchema,
	cron: union([str(), nul()]),
	runAtMs: union([int({ min: 0 }), nul()]),
	timezone: str({ min: 1, max: 120 }),
	prompt: str({ min: 1, max: 32_768 }),
	modelOverride: union([ModelChoice, nul()]),
	quietHours: union([QuietHoursSchema, nul()]),
	enabled: bool(),
	muted: bool(),
	nextRunMs: union([int({ min: 0 }), nul()]),
	lastRunMs: union([int({ min: 0 }), nul()]),
	lastStatus: union([TaskRunStatusSchema, nul()]),
	createdAtMs: int({ min: 0 }),
	updatedAtMs: int({ min: 0 }),
});
export type ScheduledTask = Static<typeof ScheduledTaskSchema>;

export const ScheduledTaskRunSchema = obj({
	runId: str(),
	taskId: str(),
	taskName: str(),
	session: SessionId,
	trigger: oneOf("schedule", "manual"),
	status: TaskRunStatusSchema,
	startedAtMs: int({ min: 0 }),
	finishedAtMs: int({ min: 0 }),
	error: union([str(), nul()]),
	requestId: str(),
});
export type ScheduledTaskRun = Static<typeof ScheduledTaskRunSchema>;

export const MakeScheduledTaskInputSchema = obj({
	name: str({ min: 1, max: 160 }),
	session: opt(SessionId),
	conversation: opt(ConversationKey),
	kind: ScheduleKindSchema,
	cron: opt(str({ min: 1, max: 120 })),
	runAt: opt(str({ min: 1, max: 64 })),
	timezone: opt(str({ min: 1, max: 120 })),
	prompt: str({ min: 1, max: 32_768 }),
	modelOverride: opt(union([ModelChoice, nul()])),
	quietHours: opt(union([QuietHoursSchema, nul()])),
	enabled: opt(bool()),
	muted: opt(bool()),
});
export type MakeScheduledTaskInput = Static<typeof MakeScheduledTaskInputSchema>;

export const UpdateScheduledTaskInputSchema = obj({
	id: str({ min: 1, max: 120 }),
	name: opt(str({ min: 1, max: 160 })),
	cron: opt(str({ min: 1, max: 120 })),
	runAt: opt(str({ min: 1, max: 64 })),
	timezone: opt(str({ min: 1, max: 120 })),
	prompt: opt(str({ min: 1, max: 32_768 })),
	modelOverride: opt(union([ModelChoice, nul()])),
	quietHours: opt(union([QuietHoursSchema, nul()])),
	enabled: opt(bool()),
	muted: opt(bool()),
});
export type UpdateScheduledTaskInput = Static<typeof UpdateScheduledTaskInputSchema>;

/** Personal preference toggling whether Scheduler appears in session `+` menus and `Cmd+K`. */
export const SchedulerPanePreference = schedulerPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Server-hosted Scheduler management & reactive state contract. */
export const SchedulerService = schedulerPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		revision: int({ min: 0 }),
	},
	methods: {
		list: method(
			obj({ session: opt(SessionId) }),
			obj({
				tasks: arr(ScheduledTaskSchema),
				runs: arr(ScheduledTaskRunSchema),
			}),
		),
		make: method(MakeScheduledTaskInputSchema, obj({ task: ScheduledTaskSchema })),
		update: method(UpdateScheduledTaskInputSchema, obj({ task: ScheduledTaskSchema })),
		pause: method(obj({ id: str() }), obj({ task: ScheduledTaskSchema })),
		resume: method(obj({ id: str() }), obj({ task: ScheduledTaskSchema })),
		remove: method(obj({ id: str() }), obj({ removed: lit(true) })),
		runNow: method(obj({ id: str(), force: opt(bool()) }), obj({ run: ScheduledTaskRunSchema })),
		runs: method(
			obj({ taskId: opt(str()), session: opt(SessionId), limit: opt(int({ min: 1, max: 200 })) }),
			obj({ runs: arr(ScheduledTaskRunSchema) }),
		),
	},
});
