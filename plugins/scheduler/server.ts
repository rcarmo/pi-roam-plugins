// Server facet for `rcarmo.scheduler`: manages the SQLite WAL `SchedulerStore`, validates `modelOverride`
// and `defaultModel` against `SessionModels` (`listOffers`), executes due `"agent"` and `"script"` tasks
// + `SchedulerJobs` registry, and serves `SchedulerService`.

import { execFile } from "node:child_process";
import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	collectedByKey,
	constant,
	contribute,
	defineFacet,
	forbidden,
	type Host,
	invalid,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { listOffers } from "@earendil-works/pi-roam/v1/server/providers";
import { type RegisteredServerJob, SchedulerJobs } from "./contract.server.ts";
import {
	defaultSystemTimezone,
	isInQuietHours,
	nextCronFireMs,
	type ScheduledTask,
	type ScheduledTaskRun,
	SchedulerPanePreference,
	SchedulerService,
	type SchedulerSettings,
} from "./contract.ts";
import { SessionSchedulerBridge } from "./own.ts";
import { schedulerPlugin } from "./plugin.ts";
import { SchedulerStore } from "./store.ts";

const TICK_INTERVAL_MS = 15_000;
const ROOT_MAIN_CONVERSATION = "1" as ConversationKey;
const MAX_SCRIPT_OUTPUT_SUMMARY = 1_000;

function summarizeScriptOutput(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (trimmed.length <= MAX_SCRIPT_OUTPUT_SUMMARY) return trimmed;
	return `…${trimmed.slice(-(MAX_SCRIPT_OUTPUT_SUMMARY - 1))}`;
}

export async function runLocalShellScript(
	command: string,
	cwd: string | null | undefined,
	timeoutSec: number,
): Promise<{
	readonly ok: boolean;
	readonly exitCode: number | null;
	readonly outputSummary: string | null;
	readonly error: string | null;
}> {
	return new Promise((resolve) => {
		const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
		const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];
		execFile(
			shell,
			shellArgs,
			{
				...(cwd ? { cwd } : {}),
				timeout: Math.max(1, timeoutSec) * 1_000,
				maxBuffer: 2 * 1024 * 1024,
			},
			(err, stdout, stderr) => {
				const combined = [stdout, stderr].filter(Boolean).join("\n");
				const summary = summarizeScriptOutput(combined);
				if (!err) {
					resolve({ ok: true, exitCode: 0, outputSummary: summary, error: null });
					return;
				}
				const anyErr = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
				const numericCode = typeof anyErr.code === "number" ? anyErr.code : null;
				const errText = anyErr.killed
					? `Script timed out after ${timeoutSec}s.`
					: (summary ?? (err.message || "Script failed."));
				resolve({
					ok: false,
					exitCode: numericCode,
					outputSummary: summary,
					error: errText,
				});
			},
		);
	});
}

async function assertModelOfferedToWorkspace(
	serverHost: Host<PiRoamPrincipal>,
	workspace: WorkspaceId,
	agents: "own" | "new",
	model: ModelChoice,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const offered = await serverHost.root(
		async (root) => listOffers(await root.get(SessionModels, { workspace, agents }), model, root),
		ctx,
	);
	if (!offered) {
		throw forbidden(
			`rcarmo.scheduler: model ${model.model} (${model.provider}) is not offered at workspace ${workspace}`,
		);
	}
}

async function resolveDefaultTargetSession(
	callerSession: SessionId | undefined,
	explicitSession: SessionId | undefined,
): Promise<SessionId> {
	if (explicitSession) return explicitSession;
	if (callerSession) return callerSession;
	throw invalid("args", "Target `session` is required when creating a scheduled task outside a session worker.");
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [SchedulerPanePreference]);

	host.serve(SchedulerJobs, {
		compose: (table, { report }) => collectedByKey(table, (job) => job.id, report),
	});

	let store: SchedulerStore | undefined;
	let revision = 1;
	let paneCloseSeq = 0;
	const revisionListeners = new Set<(rev: number) => void>();
	const closeListeners = new Set<(seq: number) => void>();

	const bumpRevision = () => {
		revision += 1;
		for (const fn of revisionListeners) fn(revision);
	};

	const bumpPaneClose = () => {
		paneCloseSeq += 1;
		for (const fn of closeListeners) fn(paneCloseSeq);
	};

	const ensureStore = (dataDir: string): SchedulerStore => {
		if (!store) {
			store = new SchedulerStore(join(dataDir, "scheduler", "scheduler.sqlite"));
		}
		return store;
	};

	let registeredJobs: readonly RegisteredServerJob[] = [];
	const jobNextFire = new Map<string, number | null>();

	const executeTaskAttempt = async (
		serverHost: Host<PiRoamPrincipal>,
		thingsRef: {
			archivedOf(
				args: { workspaces: WorkspaceId[] },
				context: Context,
			): Promise<{ workspace: WorkspaceId; archived: boolean }[]>;
		},
		activeStore: SchedulerStore,
		task: ScheduledTask,
		opts: {
			readonly runId: string;
			readonly requestId: string;
			readonly trigger: "schedule" | "manual";
			readonly force?: boolean;
			readonly leaseToken?: string;
		},
	): Promise<ScheduledTaskRun> => {
		const startedAtMs = Date.now();

		if (task.muted && !opts.force) {
			const done = activeStore.completeRun({
				runId: opts.runId,
				taskId: task.id,
				taskName: task.name,
				session: task.session,
				executionKind: task.executionKind,
				trigger: opts.trigger,
				status: "skipped_muted",
				startedAtMs,
				finishedAtMs: Date.now(),
				error: null,
				requestId: opts.requestId,
				leaseToken: opts.leaseToken,
			});
			bumpRevision();
			return done;
		}

		if (!opts.force && task.quietHours && isInQuietHours(startedAtMs, task.timezone, task.quietHours)) {
			const done = activeStore.completeRun({
				runId: opts.runId,
				taskId: task.id,
				taskName: task.name,
				session: task.session,
				executionKind: task.executionKind,
				trigger: opts.trigger,
				status: "skipped_quiet",
				startedAtMs,
				finishedAtMs: Date.now(),
				error: null,
				requestId: opts.requestId,
				leaseToken: opts.leaseToken,
			});
			bumpRevision();
			return done;
		}

		try {
			const [dest] = await thingsRef.archivedOf({ workspaces: [task.session] }, BACKGROUND_CONTEXT);
			if (!dest || dest.archived) {
				const done = activeStore.completeRun({
					runId: opts.runId,
					taskId: task.id,
					taskName: task.name,
					session: task.session,
					executionKind: task.executionKind,
					trigger: opts.trigger,
					status: "skipped_archived",
					startedAtMs,
					finishedAtMs: Date.now(),
					error: !dest ? "Target session no longer exists." : "Target session is archived.",
					requestId: opts.requestId,
					leaseToken: opts.leaseToken,
				});
				bumpRevision();
				return done;
			}

			const settings = activeStore.getSettings();

			if (task.executionKind === "script") {
				const timeoutSec = task.timeoutSec ?? settings.defaultTimeoutSec;
				let scriptOutcome: {
					ok: boolean;
					exitCode: number | null;
					outputSummary: string | null;
					error: string | null;
				};
				try {
					scriptOutcome = await serverHost.root(async (root) => {
						const bridge = await root.get(SessionSchedulerBridge, { session: task.session });
						return bridge.executeScript(
							{
								conversation: task.conversation,
								taskName: task.name,
								command: task.prompt,
								cwd: task.cwd,
								timeoutSec,
							},
							root,
						);
					}, BACKGROUND_CONTEXT);
				} catch {
					scriptOutcome = await runLocalShellScript(task.prompt, task.cwd, timeoutSec);
				}

				const done = activeStore.completeRun({
					runId: opts.runId,
					taskId: task.id,
					taskName: task.name,
					session: task.session,
					executionKind: "script",
					trigger: opts.trigger,
					status: scriptOutcome.ok ? "succeeded" : "failed",
					startedAtMs,
					finishedAtMs: Date.now(),
					exitCode: scriptOutcome.exitCode,
					outputSummary: scriptOutcome.outputSummary,
					error: scriptOutcome.error,
					requestId: opts.requestId,
					leaseToken: opts.leaseToken,
				});
				bumpRevision();
				return done;
			}

			const effectiveModel = task.modelOverride ?? settings.defaultModel;
			const effectiveSystemPrompt = (task.systemPromptOverride ?? settings.defaultSystemPrompt).trim() || null;

			const outcome = await serverHost.root(async (root) => {
				const bridge = await root.get(SessionSchedulerBridge, { session: task.session });
				return bridge.dispatchPrompt(
					{
						conversation: task.conversation,
						taskName: task.name,
						prompt: task.prompt,
						systemPrompt: effectiveSystemPrompt,
						requestId: opts.requestId,
						modelOverride: effectiveModel,
					},
					root,
				);
			}, BACKGROUND_CONTEXT);

			const done = activeStore.completeRun({
				runId: opts.runId,
				taskId: task.id,
				taskName: task.name,
				session: task.session,
				executionKind: "agent",
				trigger: opts.trigger,
				status: outcome.dispatched ? "dispatched" : "failed",
				startedAtMs,
				finishedAtMs: Date.now(),
				error: outcome.error,
				requestId: opts.requestId,
				leaseToken: opts.leaseToken,
			});
			bumpRevision();
			return done;
		} catch (err) {
			const done = activeStore.completeRun({
				runId: opts.runId,
				taskId: task.id,
				taskName: task.name,
				session: task.session,
				executionKind: task.executionKind,
				trigger: opts.trigger,
				status: "failed",
				startedAtMs,
				finishedAtMs: Date.now(),
				error: err instanceof Error ? err.message : String(err),
				requestId: opts.requestId,
				leaseToken: opts.leaseToken,
			});
			bumpRevision();
			return done;
		}
	};

	// Background scheduler loop on the server.
	contribute(host, schedulerPlugin.id("runner"), (runnerSelf) => {
		const runtime = runnerSelf.registry(ServerRuntime);
		const things = runnerSelf.get(Things, {});
		const jobsReg = runnerSelf.registry(SchedulerJobs);

		const syncJobs = () => {
			registeredJobs = [...jobsReg.value.values()].map((item) => item.value);
		};
		runnerSelf.on(jobsReg, syncJobs);
		syncJobs();

		runnerSelf.onLive(async (ctx) => {
			let busy = false;
			const tick = async () => {
				if (busy || ctx.abortSignal?.aborted) return;
				busy = true;
				try {
					const nowMs = Date.now();
					const s = ensureStore(runtime.value.dataDir);
					const due = s.claimDueTasks(nowMs);
					for (const claimed of due) {
						if (ctx.abortSignal?.aborted) break;
						await executeTaskAttempt(runtime.value.host, things, s, claimed.task, {
							runId: claimed.runId,
							requestId: claimed.requestId,
							trigger: "schedule",
							leaseToken: claimed.leaseToken,
						});
					}

					for (const job of registeredJobs) {
						const tz = job.timezone || defaultSystemTimezone();
						let nextFire = jobNextFire.get(job.id);
						if (nextFire === undefined) {
							nextFire = nextCronFireMs(job.cron, tz, nowMs);
							jobNextFire.set(job.id, nextFire);
						}
						if (nextFire !== null && nowMs >= nextFire) {
							jobNextFire.set(job.id, nextCronFireMs(job.cron, tz, nowMs));
							try {
								await job.run(nowMs);
							} catch (err) {
								reportError(`rcarmo.scheduler: job ${job.id} failed`, err, BACKGROUND_CONTEXT);
							}
						}
					}
				} catch (err) {
					reportError("rcarmo.scheduler: tick failed", err, BACKGROUND_CONTEXT);
				} finally {
					busy = false;
				}
			};

			const interval = setInterval(() => {
				void tick();
			}, TICK_INTERVAL_MS);
			interval.unref?.();
			void tick();

			try {
				await new Promise<void>((resolve) => {
					if (ctx.abortSignal?.aborted) {
						resolve();
						return;
					}
					ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
				});
			} finally {
				clearInterval(interval);
				store?.close();
				store = undefined;
			}
		});
	});

	host.serve(
		SchedulerService,
		(_params, principal, _admitted, svcSelf) => {
			const runtime = svcSelf.registry(ServerRuntime);
			const things = svcSelf.get(Things, {});
			const revCell = svcSelf.writable(revision);
			const closeCell = svcSelf.writable(paneCloseSeq);
			const isPerson = principal?.kind === "person";

			svcSelf.onLive(async (ctx) => {
				const onRev = (nextRev: number) => revCell.set(nextRev);
				const onClose = (nextSeq: number) => closeCell.set(nextSeq);
				revisionListeners.add(onRev);
				closeListeners.add(onClose);
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					revisionListeners.delete(onRev);
					closeListeners.delete(onClose);
				}
			});

			const readSettingsWithWorkspace = async (callCtx: Ctx<PiRoamPrincipal>): Promise<SchedulerSettings> => {
				const s = ensureStore(runtime.value.dataDir);
				const piWorkspace = isPerson ? await things.pi({}, callCtx).catch(() => undefined) : undefined;
				return {
					...s.getSettings(),
					...(piWorkspace ? { piWorkspace } : {}),
				};
			};

			return {
				revision: svcSelf.derive([revCell], ([r]) => r),
				paneCloseSeq: svcSelf.derive([closeCell], ([c]) => c),
				settings: async (_args, callCtx) => readSettingsWithWorkspace(callCtx),
				configure: async (patch, callCtx) => {
					if (patch.defaultModel) {
						const piWs = await things.pi({}, callCtx).catch(() => undefined);
						if (piWs) {
							await assertModelOfferedToWorkspace(runtime.value.host, piWs, "new", patch.defaultModel, callCtx);
						}
					}
					const s = ensureStore(runtime.value.dataDir);
					try {
						s.updateSettings(patch);
						bumpRevision();
						return readSettingsWithWorkspace(callCtx);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				closePane: async () => {
					bumpPaneClose();
					return { closed: true as const };
				},
				list: async ({ session }) => {
					const s = ensureStore(runtime.value.dataDir);
					return {
						tasks: s.listTasks(session),
						runs: s.listRuns({ ...(session !== undefined ? { session } : {}), limit: 40 }),
					};
				},
				make: async (input, callCtx) => {
					const callerSession = callCtx.principal?.kind === "worker" ? callCtx.principal.session : undefined;
					const targetSession = await resolveDefaultTargetSession(callerSession, input.session);
					if (input.modelOverride) {
						await assertModelOfferedToWorkspace(
							runtime.value.host,
							targetSession,
							"own",
							input.modelOverride,
							callCtx,
						);
					}
					const s = ensureStore(runtime.value.dataDir);
					try {
						const task = s.createTask({
							...input,
							session: targetSession,
							conversation: input.conversation ?? ROOT_MAIN_CONVERSATION,
						});
						bumpRevision();
						return { task };
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				update: async (input, callCtx) => {
					const s = ensureStore(runtime.value.dataDir);
					const existing = s.getTask(input.id);
					if (!existing) throw invalid("args", `Scheduled task "${input.id}" not found.`);
					if (input.modelOverride) {
						await assertModelOfferedToWorkspace(
							runtime.value.host,
							existing.session,
							"own",
							input.modelOverride,
							callCtx,
						);
					}
					try {
						const task = s.updateTask(input);
						bumpRevision();
						return { task };
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				pause: async ({ id }) => {
					const s = ensureStore(runtime.value.dataDir);
					try {
						const task = s.setEnabled(id, false);
						bumpRevision();
						return { task };
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				resume: async ({ id }) => {
					const s = ensureStore(runtime.value.dataDir);
					try {
						const task = s.setEnabled(id, true);
						bumpRevision();
						return { task };
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
				remove: async ({ id }) => {
					const s = ensureStore(runtime.value.dataDir);
					if (!s.removeTask(id)) {
						throw invalid("args", `Scheduled task "${id}" not found.`);
					}
					bumpRevision();
					return { removed: true as const };
				},
				runNow: async ({ id, force }) => {
					const s = ensureStore(runtime.value.dataDir);
					const task = s.getTask(id);
					if (!task) throw invalid("args", `Scheduled task "${id}" not found.`);
					const runId = uuidv7();
					const run = await executeTaskAttempt(runtime.value.host, things, s, task, {
						runId,
						requestId: `rcarmo.scheduler:manual:${runId}`,
						trigger: "manual",
						force: force === true,
					});
					return { run };
				},
				runs: async ({ taskId, session, limit }) => {
					const s = ensureStore(runtime.value.dataDir);
					return {
						runs: s.listRuns({
							...(taskId !== undefined ? { taskId } : {}),
							...(session !== undefined ? { session } : {}),
							...(limit !== undefined ? { limit } : {}),
						}),
					};
				},
			};
		},
		{
			admit: (params, principal, admitSelf) =>
				principal?.kind === "worker" || principal?.kind === "server"
					? constant(allow({}))
					: admitOwner(params, principal, admitSelf),
		},
	);
});
