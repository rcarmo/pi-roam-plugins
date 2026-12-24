// Worker facet for `rcarmo.scheduler`: serves `SessionSchedulerBridge` to accept fenced
// `<sender kind="plugin">` task dispatches and exposes `rcarmo__scheduler` Code Mode tools
// (`task__list`, `task__make`, `task__update`, `task__pause`, `task__resume`, `task__run`, `task__remove`, `task__runs`, `pane__open`).

import {
	allow,
	arr,
	bool,
	type Context,
	constant,
	contribute,
	defineFacet,
	deny,
	int,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	SessionId,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	Shows,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	MakeScheduledTaskInputSchema,
	ScheduledTaskRunSchema,
	ScheduledTaskSchema,
	SchedulerService,
	UpdateScheduledTaskInputSchema,
} from "./contract.ts";
import { SessionSchedulerBridge } from "./own.ts";
import { schedulerPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	// 1. Expose `rcarmo__scheduler` Code Mode tools + `pane__open` UI controller.
	contribute(host, schedulerPlugin.id("tools"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;

		const listTool = defineTool({
			name: "rcarmo__scheduler__task__list",
			description: "List scheduled cron and one-shot tasks (defaults to this session unless `allSessions: true`).",
			parameters: obj({ allSessions: opt(bool()) }),
			structuredOutputSchema: obj({
				tasks: arr(ScheduledTaskSchema),
				runs: arr(ScheduledTaskRunSchema),
			}),
			replay: "safe",
			execute: async ({ allSessions }, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const svc = await ctx.get(SchedulerService, {});
						return svc.list(allSessions ? {} : { session }, ctx);
					}, context),
				),
		});

		const makeTool = defineTool({
			name: "rcarmo__scheduler__task__make",
			description:
				"Create a cron (`kind: 'cron'`, 5-field `cron`) or one-shot (`kind: 'once'`, ISO `runAt`) scheduled task with IANA `timezone`, optional `quietHours` (`{ start: '23:00', end: '07:00' }`), and optional `modelOverride`.",
			parameters: MakeScheduledTaskInputSchema,
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async (args, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const svc = await ctx.get(SchedulerService, {});
						return svc.make({ ...args, session: args.session ?? session }, ctx);
					}, context),
				),
		});

		const updateTool = defineTool({
			name: "rcarmo__scheduler__task__update",
			description: "Update an existing scheduled task's schedule, prompt, timezone, quiet hours, or model override.",
			parameters: UpdateScheduledTaskInputSchema,
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async (args, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const svc = await ctx.get(SchedulerService, {});
						return svc.update(args, ctx);
					}, context),
				),
		});

		const pauseTool = defineTool({
			name: "rcarmo__scheduler__task__pause",
			description: "Pause a scheduled task (`enabled: false`).",
			parameters: obj({ id: str() }),
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async ({ id }, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).pause({ id }, ctx), context)),
		});

		const resumeTool = defineTool({
			name: "rcarmo__scheduler__task__resume",
			description: "Resume a paused scheduled task (`enabled: true`) and compute its next fire time.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async ({ id }, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).resume({ id }, ctx), context)),
		});

		const runNowTool = defineTool({
			name: "rcarmo__scheduler__task__run",
			description: "Trigger a scheduled task immediately (`force: true` bypasses quiet-hour and mute gates).",
			parameters: obj({ id: str(), force: opt(bool()) }),
			structuredOutputSchema: obj({ run: ScheduledTaskRunSchema }),
			execute: async ({ id, force }, _api, context) =>
				answered(
					await chord(
						async (ctx) =>
							(await ctx.get(SchedulerService, {})).runNow(
								{ id, ...(force !== undefined ? { force } : {}) },
								ctx,
							),
						context,
					),
				),
		});

		const removeTool = defineTool({
			name: "rcarmo__scheduler__task__remove",
			description: "Permanently delete a scheduled task.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: obj({ removed: lit(true) }),
			execute: async ({ id }, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).remove({ id }, ctx), context)),
		});

		const runsTool = defineTool({
			name: "rcarmo__scheduler__task__runs",
			description: "Read bounded execution history for a task or session.",
			parameters: obj({
				taskId: opt(str()),
				session: opt(SessionId),
				limit: opt(int({ min: 1, max: 200 })),
			}),
			structuredOutputSchema: obj({ runs: arr(ScheduledTaskRunSchema) }),
			replay: "safe",
			execute: async (args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).runs(args, ctx), context)),
		});

		const openPaneTool = defineTool({
			name: "rcarmo__scheduler__pane__open",
			description: "Open the Scheduler side-pane beside the conversation for everyone viewing this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: schedulerPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const extension = defineExtension({
			name: schedulerPlugin.id("extension"),
			namespace: {
				name: "rcarmo__scheduler",
				description:
					"Cron and one-shot scheduled tasks: list, create, update, pause, resume, run now, inspect run logs, and open the Scheduler pane.",
			},
			tools: [listTool, makeTool, updateTool, pauseTool, resumeTool, runNowTool, removeTool, runsTool, openPaneTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});

	// 2. Serve `SessionSchedulerBridge` to accept server-dispatched `<sender kind="plugin">` runs.
	host.serve(
		SessionSchedulerBridge,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);

			const requireOpen = async (ctx: Context): Promise<OpenHarness> =>
				(await until(harness, (v) => v !== undefined && !v.closing, ctx))!;

			return {
				validateModel: async () => ({ ok: true, reason: null }),
				dispatchPrompt: async ({ conversation, taskName, prompt, requestId }, ctx) => {
					try {
						const open = await requireOpen(ctx);
						const convId = conversationId(conversation);
						const conv = await open.durable.conversation(convId, ctx);
						if (!conv) {
							return { dispatched: false, error: `Conversation "${conversation}" not found.` };
						}

						const framedPrompt = `[Scheduled task: ${taskName}]\n\n${prompt}`;
						const draft = inputDraft(
							{ kind: "plugin", plugin: schedulerPlugin.name, name: "Scheduler" },
							framedPrompt,
							[],
						);

						await open.durable.commit(async (tx) => {
							await conv.admit(tx, {
								...draft,
								whenBusy: "followUp",
								requestId,
							});
						}, ctx);

						return { dispatched: true, error: null };
					} catch (err) {
						return {
							dispatched: false,
							error: err instanceof Error ? err.message : String(err),
						};
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "server" || principal === undefined
					? constant(allow({}))
					: constant(deny("rcarmo.scheduler: server dispatch only")),
		},
	);
});
