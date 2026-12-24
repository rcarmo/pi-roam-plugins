// Worker facet for `rcarmo.scheduler`: serves `SessionSchedulerBridge` to accept fenced
// `<sender kind="plugin">` task dispatches (with optional model overrides) or shell script executions,
// and exposes `rcarmo__scheduler` Code Mode tools (`task__*`, `settings__*`, `pane__open`, `pane__close`).

import { execFile } from "node:child_process";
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
import { chord, configure, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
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
	SchedulerConfigureInputSchema,
	SchedulerService,
	SchedulerSettingsSchema,
	UpdateScheduledTaskInputSchema,
} from "./contract.ts";
import { SessionSchedulerBridge } from "./own.ts";
import { schedulerPlugin } from "./plugin.ts";

const MAX_OUTPUT_SUMMARY = 1_000;

function trimSummary(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	return trimmed.length <= MAX_OUTPUT_SUMMARY ? trimmed : `…${trimmed.slice(-(MAX_OUTPUT_SUMMARY - 1))}`;
}

function execFallbackShell(
	command: string,
	cwd: string | undefined,
	timeoutSec: number,
): Promise<{ ok: boolean; exitCode: number | null; outputSummary: string | null; error: string | null }> {
	return new Promise((resolve) => {
		const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
		const args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];
		execFile(
			shell,
			args,
			{
				...(cwd ? { cwd } : {}),
				timeout: Math.max(1, timeoutSec) * 1_000,
				maxBuffer: 2 * 1024 * 1024,
			},
			(err, stdout, stderr) => {
				const summary = trimSummary([stdout, stderr].filter(Boolean).join("\n"));
				if (!err) {
					resolve({ ok: true, exitCode: 0, outputSummary: summary, error: null });
					return;
				}
				const anyErr = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
				const exitCode = typeof anyErr.code === "number" ? anyErr.code : null;
				const errMsg = anyErr.killed
					? `Script timed out after ${timeoutSec}s.`
					: (summary ?? (err.message || "Script failed."));
				resolve({ ok: false, exitCode, outputSummary: summary, error: errMsg });
			},
		);
	});
}

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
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
				"Create a cron (`kind: 'cron'`, 5-field `cron`) or one-shot (`kind: 'once'`, ISO `runAt`) task. Supports `executionKind: 'agent'` (prompt + optional `modelOverride` / `systemPromptOverride`) or `executionKind: 'script'` (shell `command`, optional `cwd` and `timeoutSec`).",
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
			description:
				"Update an existing scheduled task's schedule, executionKind (`agent` or `script`), prompt/command, timezone, quiet hours, modelOverride, systemPromptOverride, cwd, or timeoutSec.",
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

		const settingsConfigureTool = defineTool({
			name: "rcarmo__scheduler__settings__configure",
			description:
				"Update global Scheduler defaults (`defaultExecutionKind`, `defaultModel`, `defaultSystemPrompt`, `defaultTimeoutSec`, `defaultTimezone`).",
			parameters: SchedulerConfigureInputSchema,
			structuredOutputSchema: SchedulerSettingsSchema,
			execute: async (args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SchedulerService, {})).configure(args, ctx), context)),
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
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(
					await chord(async (ctx) => (await ctx.get(SchedulerService, {})).closePane({ session }, ctx), context),
				),
		});

		const extension = defineExtension({
			name: schedulerPlugin.id("extension"),
			namespace: {
				name: "rcarmo__scheduler",
				description:
					"Cron and one-shot scheduled agent prompts and shell scripts: list, create, update, pause, resume, run now, configure defaults, inspect run logs, and open or close the Scheduler pane.",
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
				settingsConfigureTool,
				openPaneTool,
				closePaneTool,
			],
		});

		self.contribute(HarnessPlugins, [extension]);
	});

	host.serve(
		SessionSchedulerBridge,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);

			const requireOpen = async (ctx: Context): Promise<OpenHarness> =>
				(await until(harness, (v) => v !== undefined && !v.closing, ctx))!;

			return {
				validateModel: async () => ({ ok: true, reason: null }),
				dispatchPrompt: async ({ conversation, taskName, prompt, systemPrompt, requestId, modelOverride }, ctx) => {
					try {
						const open = await requireOpen(ctx);
						const convId = conversationId(conversation);
						const conv = await open.durable.conversation(convId, ctx);
						if (!conv) {
							return { dispatched: false, error: `Conversation "${conversation}" not found.` };
						}

						const instructions = systemPrompt?.trim();
						const framedPrompt = instructions
							? `[Scheduled task: ${taskName}]\nInstructions: ${instructions}\n\n${prompt}`
							: `[Scheduled task: ${taskName}]\n\n${prompt}`;

						const draft = inputDraft(
							{ kind: "plugin", plugin: schedulerPlugin.name, name: "Scheduler" },
							framedPrompt,
							[],
						);

						if (modelOverride) {
							try {
								await open.objects?.agent.setModel?.({ conversation, model: modelOverride }, ctx);
							} catch {
								// Apply directly on Durable's AgentDoc below when agent Configure tick is absent.
							}
						}

						await open.durable.commit(async (tx) => {
							if (modelOverride) {
								await configure(tx, convId, {
									model: { provider: modelOverride.provider, modelId: modelOverride.model },
									thinkingLevel: modelOverride.thinking,
								});
							}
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
				executeScript: async ({ conversation, command, cwd, timeoutSec }, ctx) => {
					try {
						const open = harness.value;
						if (open && !open.closing) {
							const loc = await open.location(conversation, ctx);
							if (loc) {
								const execEnv = await open.env(loc, ctx);
								if (execEnv) {
									let captured = "";
									const effectiveCwd = cwd?.trim() || loc.folder;
									const res = await execEnv.exec(
										command,
										{
											cwd: effectiveCwd,
											timeout: Math.max(1, timeoutSec) * 1_000,
											onOutput: (chunk) => {
												captured += chunk;
												if (captured.length > MAX_OUTPUT_SUMMARY * 4) {
													captured = captured.slice(-(MAX_OUTPUT_SUMMARY * 2));
												}
											},
										},
										ctx,
									);
									const summary = trimSummary(captured);
									if (!res.ok) {
										return {
											ok: false,
											exitCode: null,
											outputSummary: summary,
											error: res.error.message,
										};
									}
									const ok = res.value.exitCode === 0;
									return {
										ok,
										exitCode: res.value.exitCode,
										outputSummary: summary,
										error: ok ? null : (summary ?? `Exited with code ${res.value.exitCode}.`),
									};
								}
							}
						}
						return execFallbackShell(command, cwd?.trim() || undefined, timeoutSec);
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
				principal?.kind === "server" || principal === undefined
					? constant(allow({}))
					: constant(deny("rcarmo.scheduler: server dispatch only")),
		},
	);
});
