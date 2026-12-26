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
	WorkspaceId,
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

export const DEFAULT_SCHEDULER_SYSTEM_PROMPT =
	"Execute the scheduled task concisely and report any actionable findings or failures.";
export const DEFAULT_SCRIPT_TIMEOUT_SEC = 120;

export const ScheduleKindSchema = oneOf("cron", "once");
export type ScheduleKind = Static<typeof ScheduleKindSchema>;

export const TaskExecutionKindSchema = oneOf("agent", "script");
export type TaskExecutionKind = Static<typeof TaskExecutionKindSchema>;

export const TaskRunStatusSchema = oneOf(
	"dispatched",
	"succeeded",
	"skipped_quiet",
	"skipped_muted",
	"skipped_archived",
	"failed",
);
export type TaskRunStatus = Static<typeof TaskRunStatusSchema>;

export const QuietHoursSchema = obj({
	start: str({ min: 4, max: 5 }),
	end: str({ min: 4, max: 5 }),
});
export type QuietHours = Static<typeof QuietHoursSchema>;

export const SchedulerSettingsSchema = obj({
	piWorkspace: opt(WorkspaceId),
	defaultExecutionKind: TaskExecutionKindSchema,
	defaultModel: union([ModelChoice, nul()]),
	defaultSystemPrompt: str({ max: 8_192 }),
	defaultTimeoutSec: int({ min: 1, max: 3_600 }),
	defaultTimezone: str({ min: 1, max: 120 }),
});
export type SchedulerSettings = Static<typeof SchedulerSettingsSchema>;

export const SchedulerConfigureInputSchema = obj({
	defaultExecutionKind: opt(TaskExecutionKindSchema),
	defaultModel: opt(union([ModelChoice, nul()])),
	defaultSystemPrompt: opt(str({ max: 8_192 })),
	defaultTimeoutSec: opt(int({ min: 1, max: 3_600 })),
	defaultTimezone: opt(str({ min: 1, max: 120 })),
});
export type SchedulerConfigureInput = Static<typeof SchedulerConfigureInputSchema>;

export const ScheduledTaskSchema = obj({
	id: str({ min: 1, max: 120 }),
	name: str({ min: 1, max: 160 }),
	session: SessionId,
	conversation: ConversationKey,
	kind: ScheduleKindSchema,
	executionKind: TaskExecutionKindSchema,
	cron: union([str(), nul()]),
	runAtMs: union([int({ min: 0 }), nul()]),
	timezone: str({ min: 1, max: 120 }),
	// Display body (including unconfirmed legacy scripts); only `command` can be executed.
	prompt: str({ min: 1, max: 32_768 }),
	command: opt(union([str({ min: 1, max: 32_768 }), nul()])),
	systemPromptOverride: union([str({ max: 8_192 }), nul()]),
	modelOverride: union([ModelChoice, nul()]),
	cwd: union([str({ max: 1_024 }), nul()]),
	timeoutSec: union([int({ min: 1, max: 3_600 }), nul()]),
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
	executionKind: opt(TaskExecutionKindSchema),
	trigger: oneOf("schedule", "manual"),
	status: TaskRunStatusSchema,
	startedAtMs: int({ min: 0 }),
	finishedAtMs: int({ min: 0 }),
	exitCode: opt(union([int(), nul()])),
	outputSummary: opt(union([str(), nul()])),
	error: union([str(), nul()]),
	requestId: str(),
});
export type ScheduledTaskRun = Static<typeof ScheduledTaskRunSchema>;

export const MakeScheduledTaskInputSchema = obj({
	name: str({ min: 1, max: 160 }),
	session: opt(SessionId),
	conversation: opt(ConversationKey),
	kind: ScheduleKindSchema,
	executionKind: opt(TaskExecutionKindSchema),
	cron: opt(str({ min: 1, max: 120 })),
	runAt: opt(str({ min: 1, max: 64 })),
	timezone: opt(str({ min: 1, max: 120 })),
	prompt: opt(str({ min: 1, max: 32_768 })),
	command: opt(str({ min: 1, max: 32_768 })),
	systemPromptOverride: opt(union([str({ max: 8_192 }), nul()])),
	modelOverride: opt(union([ModelChoice, nul()])),
	cwd: opt(union([str({ max: 1_024 }), nul()])),
	timeoutSec: opt(union([int({ min: 1, max: 3_600 }), nul()])),
	quietHours: opt(union([QuietHoursSchema, nul()])),
	enabled: opt(bool()),
	muted: opt(bool()),
});
export type MakeScheduledTaskInput = Static<typeof MakeScheduledTaskInputSchema>;

const updateTaskFields = {
	id: str({ min: 1, max: 120 }),
	name: opt(str({ min: 1, max: 160 })),
	executionKind: opt(TaskExecutionKindSchema),
	cron: opt(str({ min: 1, max: 120 })),
	runAt: opt(str({ min: 1, max: 64 })),
	timezone: opt(str({ min: 1, max: 120 })),
	prompt: opt(str({ min: 1, max: 32_768 })),
	command: opt(str({ min: 1, max: 32_768 })),
	systemPromptOverride: opt(union([str({ max: 8_192 }), nul()])),
	modelOverride: opt(union([ModelChoice, nul()])),
	cwd: opt(union([str({ max: 1_024 }), nul()])),
	timeoutSec: opt(union([int({ min: 1, max: 3_600 }), nul()])),
	quietHours: opt(union([QuietHoursSchema, nul()])),
	enabled: opt(bool()),
	muted: opt(bool()),
};
export const UpdateScheduledTaskInputSchema = obj(updateTaskFields);
const GuardedUpdateTaskSchema = obj({ ...updateTaskFields, expectedUpdatedAtMs: opt(int({ min: 0 })) });
export type GuardedUpdateTaskInput = Static<typeof GuardedUpdateTaskSchema>;
export type UpdateScheduledTaskInput = Static<typeof UpdateScheduledTaskInputSchema>;

/** Personal preference toggling whether Scheduler appears in session `+` menus and `Cmd+K`. */
export const SchedulerPanePreference = schedulerPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Server-hosted Scheduler management, defaults configuration & reactive state contract. */
export const SchedulerService = schedulerPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		revision: int({ min: 0 }),
	},
	methods: {
		settings: method(obj({}), SchedulerSettingsSchema),
		configure: method(SchedulerConfigureInputSchema, SchedulerSettingsSchema),
		list: method(
			obj({ session: opt(SessionId) }),
			obj({
				tasks: arr(ScheduledTaskSchema),
				runs: arr(ScheduledTaskRunSchema),
			}),
		),
		make: method(MakeScheduledTaskInputSchema, obj({ task: ScheduledTaskSchema })),
		update: method(GuardedUpdateTaskSchema, obj({ task: ScheduledTaskSchema })),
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
