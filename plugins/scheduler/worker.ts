// Worker facet for `rcarmo.scheduler`: serves `SessionSchedulerBridge` to accept fenced
// `<sender kind="plugin">` task dispatches (with optional model overrides) or shell script executions,
// and exposes `rcarmo__scheduler` Code Mode tools (`task__*`, `settings__*`, `pane__open`, `pane__close`).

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
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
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
	SchedulerSettingsSchema,
	UpdateScheduledTaskInputSchema,
} from "./contract.ts";
import { SessionSchedulerBridge } from "./own.ts";
import { SchedulerPaneCloseRequests, serveSchedulerPaneClose } from "./pane-close.worker.ts";
import { schedulerPlugin } from "./plugin.ts";

const MAX_OUTPUT_SUMMARY = 1_000;
const HARNESS_OPEN_TIMEOUT_MS = 15_000;

function trimSummary(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	return trimmed.length <= MAX_OUTPUT_SUMMARY ? trimmed : `…${trimmed.slice(-(MAX_OUTPUT_SUMMARY - 1))}`;
}

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveSchedulerPaneClose(host);
	contribute(host, schedulerPlugin.id("tools"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;

		const listTool = defineTool({
			name: "rcarmo__scheduler__task__list",
			description: "List scheduled cron and one-shot tasks in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				tasks: arr(ScheduledTaskSchema),
				runs: arr(ScheduledTaskRunSchema),
			}),
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const svc = await ctx.get(SchedulerService, {});
						return svc.list({ session }, ctx);
					}, context),
				),
		});

		const makeTool = defineTool({
			name: "rcarmo__scheduler__task__make",
			description:
				"Schedule an agent prompt in this session. Use `executionKind: 'agent'` and `prompt` with a 5-field `cron` (`kind: 'cron'`) or ISO `runAt` (`kind: 'once'`). The owner manages shell scripts in the Scheduler pane.",
			parameters: MakeScheduledTaskInputSchema,
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async (args, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const svc = await ctx.get(SchedulerService, {});
						return svc.make(
							{ ...args, executionKind: args.executionKind ?? "agent", session: args.session ?? session },
							ctx,
						);
					}, context),
				),
		});

		const updateTool = defineTool({
			name: "rcarmo__scheduler__task__update",
			description:
				"Update an agent task in this session: schedule, prompt, quiet hours, timezone, model or instructions. The owner edits shell scripts in the Scheduler pane.",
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
			description: "Pause an agent task (`enabled: false`).",
			parameters: obj({ id: str() }),
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async ({ id }, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).pause({ id }, ctx), context)),
		});

		const resumeTool = defineTool({
			name: "rcarmo__scheduler__task__resume",
			description: "Resume a paused agent task (`enabled: true`) and compute its next fire time.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: obj({ task: ScheduledTaskSchema }),
			execute: async ({ id }, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).resume({ id }, ctx), context)),
		});

		const runNowTool = defineTool({
			name: "rcarmo__scheduler__task__run",
			description: "Trigger an agent task immediately (`force: true` bypasses quiet-hour and mute gates).",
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
			description: "Permanently delete an agent task.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: obj({ removed: lit(true) }),
			execute: async ({ id }, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).remove({ id }, ctx), context)),
		});

		const runsTool = defineTool({
			name: "rcarmo__scheduler__task__runs",
			description:
				"Read bounded execution history (including script exit codes and output summaries) for a task or session.",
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

		const settingsReadTool = defineTool({
			name: "rcarmo__scheduler__settings__read",
			description:
				"Read global Scheduler defaults (default execution kind, default model, default instructions, script timeout, and timezone).",
			parameters: obj({}),
			structuredOutputSchema: SchedulerSettingsSchema,
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).settings({}, ctx), context)),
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

		const closePaneTool = defineTool({
			name: "rcarmo__scheduler__pane__close",
			description: "Close any open Scheduler side-pane in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) =>
				answered(
					await chord(async (ctx) => (await ctx.get(SchedulerPaneCloseRequests, {})).close({}, ctx), context),
				),
		});

		const extension = defineExtension({
			name: schedulerPlugin.id("extension"),
			namespace: {
				name: "rcarmo__scheduler",
				description:
					"List tasks and run history in this session, manage scheduled agent prompts, read defaults, and open or close the Scheduler pane.",
			},
			tools: [
				listTool,
				makeTool,
				updateTool,
				pauseTool,
				resumeTool,
				runNowTool,
				removeTool,
				runsTool,
				settingsReadTool,
				openPaneTool,
				closePaneTool,
			],
		});

		self.contribute(HarnessPlugins, [extension]);
	});

	host.serve(
		SessionSchedulerBridge,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(WorkerRuntime);
			const harness = self.registry(SessionHarness);

			const requireOpen = async (ctx: Context): Promise<OpenHarness> => {
				const open = await until(harness, (value) => value !== undefined, ctx);
				if (!open || open.closing || runtime.value.ending)
					throw new Error("Target session harness is unavailable.");
				return open;
			};

			return {
				dispatchPrompt: async ({ conversation, taskName, prompt, systemPrompt, requestId, modelOverride }, ctx) => {
					try {
						const open = await requireOpen(withAbortSignal(AbortSignal.timeout(HARNESS_OPEN_TIMEOUT_MS), ctx));
						const convId = conversationId(conversation);
						const conv = await open.durable.conversation(convId, ctx);
						if (!conv) {
							return { dispatched: false, error: `Conversation "${conversation}" not found.` };
						}

						const instructions = systemPrompt?.trim();
						const framedPrompt = instructions
							? `[Scheduled task: ${taskName}]\nInstructions: ${instructions}\n\n${prompt}`
							: `[Scheduled task: ${taskName}]\n\n${prompt}`;

						if (modelOverride) {
							await open.ready(ctx);
							const agent = open.objects?.agent;
							if (!agent?.setModel) throw new Error("Target agent's model settings are unavailable.");
							// This is the conversation's persistent setting; Pi Roam does not pin a model to an input.
							await agent.setModel({ conversation, model: modelOverride }, ctx);
						}

						await open.submit(
							conversation,
							{
								text: framedPrompt,
								author: { kind: "plugin", plugin: schedulerPlugin.name, name: "Scheduler" },
								whenBusy: "followUp",
								requestId,
							},
							ctx,
						);

						return { dispatched: true, error: null };
					} catch (err) {
						return {
							dispatched: false,
							error: err instanceof Error ? err.message : String(err),
						};
					}
				},
				executeScript: async ({ conversation, command, cwd, timeoutSec }, ctx) => {
					try {
						if (!command.trim()) throw new Error("An explicit shell command is required.");
						const setup = withAbortSignal(AbortSignal.timeout(HARNESS_OPEN_TIMEOUT_MS), ctx);
						const open = await requireOpen(setup);
						await open.ready(setup);
						const conv = await open.durable.conversation(conversationId(conversation), setup);
						if (!conv) throw new Error(`Conversation "${conversation}" not found.`);
						const loc = await open.location(conversation, setup);
						if (!loc) throw new Error("Target conversation has no working location.");
						const execEnv = await open.env(loc, setup);
						if (!execEnv) throw new Error("No execution environment for the target conversation's location.");
						if (harness.value !== open || open.closing || runtime.value.ending)
							throw new Error("Target session harness is unavailable.");
						setup.abortSignal?.throwIfAborted();
						let captured = "";
						const res = await execEnv.exec(
							command,
							{
								cwd: cwd?.trim() || loc.folder,
								timeout: timeoutSec * 1_000,
								onOutput: (chunk) => {
									captured += chunk;
									if (captured.length > MAX_OUTPUT_SUMMARY)
										captured = captured.slice(-(MAX_OUTPUT_SUMMARY + 1));
								},
							},
							ctx,
						);
						const summary = trimSummary(captured);
						if (!res.ok) {
							return { ok: false, exitCode: null, outputSummary: summary, error: res.error.message };
						}
						const { exitCode } = res.value;
						return {
							ok: exitCode === 0,
							exitCode,
							outputSummary: summary,
							error: exitCode === 0 ? null : `Exited with code ${exitCode}.`,
						};
					} catch (err) {
						return {
							ok: false,
							exitCode: null,
							outputSummary: null,
							error: err instanceof Error ? err.message : String(err),
						};
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "server"
					? constant(allow({}))
					: constant(deny("rcarmo.scheduler: server dispatch only")),
		},
	);
});
