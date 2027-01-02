// Splittable session Scheduler side-pane (`~side/rcarmo.scheduler.pane`) and
// `SchedulerSettingsPanel` (`Your preferences -> Scheduler`) for `rcarmo.scheduler`.

import { Button, Field, IconButton, Input, SegmentedControl, TextArea } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	type Context,
	PI_WORKSPACE,
	type SessionId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	CloseIcon,
	type Command,
	ConfirmPopover,
	ErrorLine,
	type Held,
	NotAvailable,
	RowList,
	RowNote,
	SettingsIcon,
	useCommand,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { PaneReadCache } from "../../shared/pane-read-cache/cache.ts";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import {
	DEFAULT_SCHEDULER_SYSTEM_PROMPT,
	DEFAULT_SCRIPT_TIMEOUT_SEC,
	defaultSystemTimezone,
	type ScheduledTask,
	type ScheduledTaskRun,
	type ScheduleKind,
	type SchedulerConfigureInput,
	SchedulerService,
	type SchedulerSettings,
	type TaskExecutionKind,
} from "./contract.ts";
import { SchedulerPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { schedulerPlugin } from "./plugin.ts";
import styles from "./scheduler.module.css";

const PANE_HOLD_READ = ["revision"] as const;
const SETTINGS_HOLD_READ = ["revision"] as const;
type SchedulerReader = Held<typeof SchedulerService, typeof PANE_HOLD_READ>["plain"];
const taskReads = new PaneReadCache<Awaited<ReturnType<SchedulerReader["list"]>>>(8);
const defaultReads = new PaneReadCache<Awaited<ReturnType<SchedulerReader["settings"]>>>(4);
type ScopeFilter = "session" | "all";
type SendSelection = { readonly kind: "task" | "run"; readonly id: string };

export const CloseSchedulerPaneCommand: Command = {
	id: schedulerPlugin.id("close-pane"),
	title: messages.message("commandClosePane"),
	icon: CloseIcon,
};

const timeFmt = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

function formatTimestamp(ms: number | null): string {
	if (ms === null || !Number.isFinite(ms)) return "—";
	return timeFmt.format(ms);
}

function formatSchedulerModelLabel(choice: ModelChoice, rows: readonly ProviderRows[] | undefined): string {
	if (rows) {
		for (const row of rows) {
			if (row.provider !== choice.provider) continue;
			const found = row.models.find((m) => m.model === choice.model);
			if (found) return `${found.name} (${row.name})`;
		}
	}
	return choice.model;
}

export function SchedulerSidePane({ session, conversation, route }: SidePartProps<ConversationKey | undefined>) {
	const targetConv = route.value ?? conversation;
	return (
		<SchedulerPaneBody
			closeKey={route.value ?? ""}
			conversation={targetConv}
			key={session}
			sendTarget={{ session, conversation }}
			session={session}
		/>
	);
}

function SchedulerPaneBody({
	closeKey,
	session,
	conversation,
	sendTarget,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly sendTarget: SendTarget;
	readonly closeKey: string;
}) {
	const { t } = useMessages(messages);
	const tabs = useSessionTabs();
	const openIds = tabs ? closableSidePaneIds(tabs.views, SchedulerPane.part) : [];
	useCommand(CloseSchedulerPaneCommand, openIds.length > 0 ? () => tabs?.close(openIds) : undefined);

	const hold = useHeld(SchedulerService, {}, PANE_HOLD_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-scheduler-pane="loading">
				<LoadingStatus label={t("loading")} />
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-scheduler-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.view} data-scheduler-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return (
		<SchedulerConnectedView
			client={hold.held.plain}
			closeKey={closeKey}
			conversation={conversation}
			revision={hold.held.data.revision}
			sendTarget={sendTarget}
			session={session}
		/>
	);
}

export function SchedulerConnectedView({
	closeKey,
	session,
	conversation,
	client,
	revision,
	sendTarget,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly client: Held<typeof SchedulerService, typeof PANE_HOLD_READ>["plain"];
	readonly revision: number;
	readonly sendTarget?: SendTarget | undefined;
	readonly closeKey?: string | undefined;
}) {
	const { t } = useMessages(messages);
	const [scope, setScope] = useState<ScopeFilter>("session");
	const [tasks, setTasks] = useState<readonly ScheduledTask[]>([]);
	const [runs, setRuns] = useState<readonly ScheduledTaskRun[]>([]);
	const [selection, setSelection] = useState<SendSelection | null>(null);
	const loadId = useRef(0);
	const loadAbort = useRef<AbortController | null>(null);
	const [defaults, setDefaults] = useState<SchedulerSettings | null>(null);
	const [loadingOrActing, setBusy] = useState(false);
	const [removing, setRemoving] = useState(false);
	const busy = loadingOrActing || removing;
	const [error, setError] = useState<string | undefined>(undefined);
	const [creating, setCreating] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const editedAt = useRef(0);
	const tasksHeading = useRef<HTMLHeadingElement>(null);
	const taskList = useRef<HTMLUListElement>(null);
	// A failed refresh or a list request already in flight must not bring a removed task back.
	const removedIds = useRef(new Set<string>());

	// Form state (shared by Create & Edit)
	const [kind, setKind] = useState<ScheduleKind>("cron");
	const [execKind, setExecKind] = useState<TaskExecutionKind>("agent");
	const [name, setName] = useState("");
	const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
	const [runAtIso, setRunAtIso] = useState(() => `${new Date(Date.now() + 3600_000).toISOString().slice(0, 16)}:00Z`);
	const [timezone, setTimezone] = useState(() => defaultSystemTimezone());
	const [quietStart, setQuietStart] = useState("");
	const [quietEnd, setQuietEnd] = useState("");
	const [prompt, setPrompt] = useState("");
	const [systemPromptOverride, setSystemPromptOverride] = useState("");
	const [modelOverride, setModelOverride] = useState<ModelChoice | null>(null);
	const [cwd, setCwd] = useState("");
	const [timeoutSecStr, setTimeoutSecStr] = useState("");

	const offeredModels = useSessionModels(session, "own");
	const sessionModels = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const moveFocusFromMissingRow = useCallback((isMissing: (id: string) => boolean) => {
		const list = taskList.current;
		if (list === null) return;
		const doc = list.ownerDocument;
		const active = doc.activeElement;
		const rows = Array.from(list.querySelectorAll<HTMLLIElement>("[data-scheduler-task]"));
		const missing = (row: HTMLLIElement) => isMissing(row.dataset.schedulerTask!);
		const at = rows.findIndex((row) => {
			if (!missing(row)) return false;
			if (row.contains(active)) return true;
			// ConfirmPopover is portalled; locate it through its trigger in this pane.
			const popupId = row.querySelector("[data-scheduler-remove]")?.getAttribute("aria-controls");
			return popupId != null && doc.getElementById(popupId)?.contains(active) === true;
		});
		if (at === -1) return;
		const next = rows.slice(at + 1).find((row) => !missing(row));
		(next ?? tasksHeading.current)?.focus();
	}, []);

	const load = useCallback(
		async (force = false) => {
			loadAbort.current?.abort();
			const request = new AbortController();
			loadAbort.current = request;
			const id = ++loadId.current;
			setBusy(true);
			setError(undefined);
			try {
				const options = { expiresAt: (at: number) => at + 10_000, force };
				const targetSession = scope === "session" ? session : undefined;
				const [res, nextSettings] = await Promise.all([
					taskReads.consume(
						client,
						JSON.stringify([targetSession, revision]),
						(signal) =>
							client.list(
								targetSession === undefined ? {} : { session: targetSession },
								withAbortSignal(signal, BACKGROUND_CONTEXT),
							),
						options,
						request.signal,
					),
					defaultReads
						.consume(
							client,
							String(revision),
							(signal) => client.settings({}, withAbortSignal(signal, BACKGROUND_CONTEXT)),
							options,
							request.signal,
						)
						.catch(() => null),
				]);
				if (id !== loadId.current) return;
				const nextTasks = res.tasks.filter((task) => !removedIds.current.has(task.id));
				const nextIds = new Set(nextTasks.map((task) => task.id));
				moveFocusFromMissingRow((id) => !nextIds.has(id));
				setTasks(nextTasks);
				setRuns(res.runs);
				setSelection((before) => {
					if (!before) return null;
					const stillVisible =
						before.kind === "task"
							? nextIds.has(before.id)
							: res.runs.slice(0, 12).some((run) => run.runId === before.id);
					return stillVisible ? before : null;
				});
				if (nextSettings) setDefaults(nextSettings);
			} catch (err) {
				if (id === loadId.current) setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (id === loadId.current) setBusy(false);
			}
		},
		[client, moveFocusFromMissingRow, revision, scope, session],
	);

	useEffect(() => {
		void load();
		return () => {
			loadId.current++;
			loadAbort.current?.abort();
		};
	}, [load]);

	const openCreateForm = () => {
		setEditingId(null);
		setKind("cron");
		setExecKind(defaults?.defaultExecutionKind ?? "agent");
		setName("");
		setCronExpr("0 9 * * 1-5");
		setTimezone(defaults?.defaultTimezone ?? defaultSystemTimezone());
		setQuietStart("");
		setQuietEnd("");
		setPrompt("");
		setSystemPromptOverride("");
		setModelOverride(null);
		setCwd("");
		setTimeoutSecStr("");
		setCreating(true);
	};

	const openEditForm = (task: ScheduledTask) => {
		setCreating(false);
		setEditingId(task.id);
		editedAt.current = task.updatedAtMs;
		setKind(task.kind);
		setExecKind(task.executionKind);
		setName(task.name);
		if (task.cron) setCronExpr(task.cron);
		if (task.runAtMs !== null) setRunAtIso(new Date(task.runAtMs).toISOString());
		setTimezone(task.timezone);
		setQuietStart(task.quietHours?.start ?? "");
		setQuietEnd(task.quietHours?.end ?? "");
		setPrompt(task.prompt);
		setSystemPromptOverride(task.systemPromptOverride ?? "");
		setModelOverride(task.modelOverride);
		setCwd(task.cwd ?? "");
		setTimeoutSecStr(task.timeoutSec !== null ? String(task.timeoutSec) : "");
	};

	const closeForm = () => {
		setCreating(false);
		setEditingId(null);
	};

	const handleSubmit = async (e: FormEvent) => {
		e.preventDefault();
		if (!name.trim() || !prompt.trim()) return;
		setBusy(true);
		setError(undefined);
		try {
			const quietHours =
				quietStart.trim() && quietEnd.trim() ? { start: quietStart.trim(), end: quietEnd.trim() } : null;
			const parsedTimeout = timeoutSecStr.trim() ? Number.parseInt(timeoutSecStr.trim(), 10) : null;
			const timeoutSec =
				parsedTimeout !== null && Number.isFinite(parsedTimeout)
					? Math.max(1, Math.min(3_600, parsedTimeout))
					: null;

			if (editingId) {
				await client.update(
					{
						id: editingId,
						expectedUpdatedAtMs: editedAt.current,
						name: name.trim(),
						executionKind: execKind,
						...(kind === "cron" ? { cron: cronExpr.trim() } : { runAt: runAtIso.trim() }),
						timezone: timezone.trim() || "UTC",
						...(execKind === "script" ? { command: prompt.trim() } : { prompt: prompt.trim() }),
						systemPromptOverride: execKind === "agent" ? systemPromptOverride.trim() || null : null,
						modelOverride: execKind === "agent" ? modelOverride : null,
						cwd: execKind === "script" ? cwd.trim() || null : null,
						timeoutSec: execKind === "script" ? timeoutSec : null,
						quietHours,
					},
					BACKGROUND_CONTEXT,
				);
			} else {
				await client.make(
					{
						name: name.trim(),
						session,
						conversation,
						kind,
						executionKind: execKind,
						...(kind === "cron" ? { cron: cronExpr.trim() } : { runAt: runAtIso.trim() }),
						timezone: timezone.trim() || "UTC",
						...(execKind === "script" ? { command: prompt.trim() } : { prompt: prompt.trim() }),
						systemPromptOverride: execKind === "agent" ? systemPromptOverride.trim() || null : null,
						modelOverride: execKind === "agent" ? modelOverride : null,
						cwd: execKind === "script" ? cwd.trim() || null : null,
						timeoutSec: execKind === "script" ? timeoutSec : null,
						quietHours,
					},
					BACKGROUND_CONTEXT,
				);
			}
			closeForm();
			await load(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const runAction = async (fn: () => Promise<unknown>) => {
		setBusy(true);
		setError(undefined);
		try {
			await fn();
			await load(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const removeTask = async (id: string, ctx: Context) => {
		setRemoving(true);
		setError(undefined);
		try {
			await client.remove({ id }, ctx);
			if (ctx.abortSignal?.aborted === true) return;
			removedIds.current.add(id);
			moveFocusFromMissingRow((rowId) => rowId === id);
			setTasks((before) => before.filter((task) => task.id !== id));
			setSelection((before) => (before?.kind === "task" && before.id === id ? null : before));
			setEditingId((before) => (before === id ? null : before));
			// The server bumps revision on removal. Let the effect do the one refresh, independently of confirmation.
		} finally {
			setRemoving(false);
		}
	};

	const formOpen = creating || editingId !== null;
	usePaneCloseProtection(SchedulerPane.part, closeKey, formOpen || removing);
	const sendHere = sendTarget?.session === session ? sendTarget : undefined;
	const canSelect = (row: { readonly session: SessionId }) => sendHere !== undefined && row.session === session;
	const select = (kind: SendSelection["kind"], id: string) => {
		setSelection((before) => (before?.kind === kind && before.id === id ? null : { kind, id }));
	};
	const visibleRuns = runs.slice(0, 12);
	const sendContext = (): string | null => {
		if (busy || !selection) return null;
		if (selection.kind === "task") {
			const task = tasks.find((row) => row.id === selection.id && canSelect(row));
			if (!task) return null;
			return t(
				"sendTaskContext",
				task.name,
				task.enabled ? t("taskEnabled") : t("taskPaused"),
				task.executionKind === "script" ? t("execScript") : t("execAgent"),
				`${task.kind === "cron" ? task.cron : formatTimestamp(task.runAtMs)} · ${task.timezone}`,
			);
		}
		const run = visibleRuns.find((row) => row.runId === selection.id && canSelect(row));
		if (!run) return null;
		const result = run.exitCode != null ? t("sendRunExit", run.status, run.exitCode) : run.status;
		return t("sendRunContext", run.taskName, result, formatTimestamp(run.startedAtMs));
	};

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-scheduler-pane="ready">
			<header className={styles.bar}>
				<SegmentedControl.Root<ScopeFilter>
					aria-label={t("paneTitle")}
					density="compact"
					onValueChange={([next]) => {
						if (next && next !== scope) {
							loadId.current++;
							setBusy(true);
							setSelection(null);
							setScope(next);
						}
					}}
					value={[scope]}
				>
					<SegmentedControl.Item data-scheduler-scope="session" value="session">
						{t("scopeSession")}
					</SegmentedControl.Item>
					<SegmentedControl.Item data-scheduler-scope="all" value="all">
						{t("scopeAll")}
					</SegmentedControl.Item>
				</SegmentedControl.Root>

				<div className={styles.headTools}>
					{sendHere && selection ? (
						<SendToAgent
							compact
							context={sendContext}
							disabled={busy || error !== undefined}
							key={`${selection.kind}:${selection.id}`}
							source={t("paneTitle")}
							t={t}
							target={sendHere}
						/>
					) : null}
					<RefreshAction
						label={t("refreshButton")}
						data={{ "data-scheduler-refresh": "" }}
						onClick={() => void load(true)}
						busy={busy}
					/>
					<span data-scheduler-open-settings="" style={{ display: "contents" }}>
						<IconButton
							aria-label={t("commandOpenSettings")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => openModalRoute(MeModalRoute, ["scheduler"])}
							title={t("commandOpenSettings")}
						>
							<SettingsIcon />
						</IconButton>
					</span>
					<span data-scheduler-new="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy}
							hierarchy={formOpen ? "secondary" : "primary"}
							onClick={() => (formOpen ? closeForm() : openCreateForm())}
						>
							{formOpen ? t("cancelButton") : t("newTaskButton")}
						</Button>
					</span>
				</div>
			</header>

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				{formOpen ? (
					<form className={styles.formPanel} data-scheduler-form="" onSubmit={(e) => void handleSubmit(e)}>
						<div className={styles.segmentedRow}>
							{editingId === null ? (
								<SegmentedControl.Root<ScheduleKind>
									aria-label={t("scheduleKindLabel")}
									density="compact"
									onValueChange={([next]) => {
										if (next) setKind(next);
									}}
									value={[kind]}
								>
									<SegmentedControl.Item value="cron">{t("kindCron")}</SegmentedControl.Item>
									<SegmentedControl.Item value="once">{t("kindOnce")}</SegmentedControl.Item>
								</SegmentedControl.Root>
							) : null}

							<SegmentedControl.Root<TaskExecutionKind>
								aria-label={t("executionModeLabel")}
								density="compact"
								onValueChange={([next]) => {
									if (next && next !== execKind) {
										setExecKind(next);
										setPrompt("");
									}
								}}
								value={[execKind]}
							>
								<SegmentedControl.Item data-scheduler-exec="agent" value="agent">
									{t("execAgent")}
								</SegmentedControl.Item>
								<SegmentedControl.Item data-scheduler-exec="script" value="script">
									{t("execScript")}
								</SegmentedControl.Item>
							</SegmentedControl.Root>
						</div>

						<div className={styles.fieldGrid}>
							<Field.Root>
								<Field.Label>{t("nameLabel")}</Field.Label>
								<Input
									data-scheduler-input="name"
									onValueChange={setName}
									placeholder={t("namePlaceholder")}
									required
									value={name}
								/>
							</Field.Root>
							<Field.Root>
								<Field.Label>{kind === "cron" ? t("cronLabel") : t("runAtLabel")}</Field.Label>
								<Input
									className={styles.codeInput}
									data-scheduler-input="spec"
									onValueChange={kind === "cron" ? setCronExpr : setRunAtIso}
									placeholder={kind === "cron" ? t("cronPlaceholder") : t("runAtPlaceholder")}
									required
									value={kind === "cron" ? cronExpr : runAtIso}
								/>
							</Field.Root>
							<Field.Root>
								<Field.Label>{t("timezoneLabel")}</Field.Label>
								<Input
									className={styles.codeInput}
									data-scheduler-input="timezone"
									onValueChange={setTimezone}
									placeholder={t("timezonePlaceholder")}
									value={timezone}
								/>
							</Field.Root>
						</div>

						{execKind === "agent" ? (
							<>
								<div data-scheduler-task-model="">
									<RowList data={{ "data-scheduler-task-model-rows": "" }}>
										<ModelPicker
											models={sessionModels}
											onChange={(choice) => setModelOverride(choice)}
											onNone={() => setModelOverride(null)}
											value={modelOverride}
											variant="rows"
										/>
									</RowList>
								</div>

								<Field.Root>
									<Field.Label>{t("promptLabel")}</Field.Label>
									<TextArea
										data-scheduler-input="prompt"
										onValueChange={setPrompt}
										placeholder={t("promptPlaceholder")}
										required
										rows={3}
										value={prompt}
									/>
								</Field.Root>

								<Field.Root>
									<Field.Label>{t("systemPromptOverrideLabel")}</Field.Label>
									<Input
										data-scheduler-input="system-prompt"
										onValueChange={setSystemPromptOverride}
										placeholder={t("systemPromptOverridePlaceholder")}
										value={systemPromptOverride}
									/>
								</Field.Root>
							</>
						) : (
							<>
								<Field.Root>
									<Field.Label>{t("commandLabel")}</Field.Label>
									<TextArea
										data-scheduler-input="command"
										monospace
										onValueChange={setPrompt}
										placeholder={t("commandPlaceholder")}
										required
										rows={3}
										value={prompt}
									/>
								</Field.Root>

								<div className={styles.fieldGrid}>
									<Field.Root>
										<Field.Label>{t("cwdLabel")}</Field.Label>
										<Input
											className={styles.codeInput}
											data-scheduler-input="cwd"
											onValueChange={setCwd}
											placeholder={t("cwdPlaceholder")}
											value={cwd}
										/>
									</Field.Root>
									<Field.Root>
										<Field.Label>{t("timeoutLabel")}</Field.Label>
										{/* Elanor Input is text-only; retain native number validation. */}
										<Field.Control
											className={styles.timeoutInput}
											data-scheduler-input="timeout"
											min={1}
											max={3600}
											onValueChange={setTimeoutSecStr}
											placeholder={String(defaults?.defaultTimeoutSec ?? DEFAULT_SCRIPT_TIMEOUT_SEC)}
											type="number"
											value={timeoutSecStr}
										/>
									</Field.Root>
								</div>
							</>
						)}

						<div className={styles.fieldGrid}>
							<Field.Root>
								<Field.Label>{t("quietStartLabel")}</Field.Label>
								<Input
									className={styles.codeInput}
									onValueChange={setQuietStart}
									placeholder={t("quietStartPlaceholder")}
									value={quietStart}
								/>
							</Field.Root>
							<Field.Root>
								<Field.Label>{t("quietEndLabel")}</Field.Label>
								<Input
									className={styles.codeInput}
									onValueChange={setQuietEnd}
									placeholder={t("quietEndPlaceholder")}
									value={quietEnd}
								/>
							</Field.Root>
						</div>

						<div className={styles.formActions}>
							<Button
								className={styles.quiet}
								density="compact"
								hierarchy="tertiary"
								onClick={closeForm}
								type="button"
							>
								{t("cancelButton")}
							</Button>
							<span data-scheduler-submit="" style={{ display: "contents" }}>
								<Button density="compact" disabled={busy || !name.trim() || !prompt.trim()} type="submit">
									{editingId ? t("saveButton") : t("createButton")}
								</Button>
							</span>
						</div>
					</form>
				) : null}

				<h3 className={`${styles.sectionHeading} ${styles.taskFocusTarget}`} ref={tasksHeading} tabIndex={-1}>
					{t("tasksHeading")}
				</h3>
				{tasks.length === 0 ? (
					<p className={styles.empty} data-scheduler-empty="">
						{t("emptyTasks")}
					</p>
				) : (
					<ul className={styles.list} data-scheduler-tasks="" ref={taskList}>
						{tasks.map((task) => {
							const modeLabel =
								task.executionKind === "script"
									? `script · ${task.timeoutSec ?? defaults?.defaultTimeoutSec ?? DEFAULT_SCRIPT_TIMEOUT_SEC}s`
									: task.modelOverride
										? `model: ${formatSchedulerModelLabel(task.modelOverride, sessionModels)}`
										: defaults?.defaultModel
											? `default: ${formatSchedulerModelLabel(defaults.defaultModel, sessionModels)}`
											: "session model";
							return (
								<li
									className={`${styles.row} ${styles.taskFocusTarget}${task.enabled ? "" : ` ${styles.rowPaused}`}`}
									data-scheduler-task={task.id}
									key={task.id}
									tabIndex={-1}
								>
									<div className={styles.rowHead}>
										<span className={styles.taskName}>{task.name}</span>
										<span className={styles.modeBadge} data-scheduler-mode={task.executionKind}>
											{modeLabel}
										</span>
										<span className={styles.specBadge}>
											{task.kind === "cron" ? task.cron : formatTimestamp(task.runAtMs)} · {task.timezone}
										</span>
										<div className={styles.rowActions}>
											{canSelect(task) ? (
												<Button
													aria-label={t("selectTaskLabel", task.name)}
													aria-pressed={selection?.kind === "task" && selection.id === task.id}
													density="compact"
													disabled={busy}
													hierarchy={
														selection?.kind === "task" && selection.id === task.id
															? "secondary"
															: "tertiary"
													}
													onClick={() => select("task", task.id)}
												>
													{t("selectButton")}
												</Button>
											) : null}
											<span data-scheduler-edit={task.id} style={{ display: "contents" }}>
												<Button
													className={styles.quiet}
													density="compact"
													disabled={busy}
													hierarchy="tertiary"
													onClick={() => openEditForm(task)}
												>
													{t("editButton")}
												</Button>
											</span>
											<span data-scheduler-toggle={task.id} style={{ display: "contents" }}>
												<Button
													className={styles.quiet}
													density="compact"
													disabled={busy}
													hierarchy="tertiary"
													onClick={() =>
														void runAction(() =>
															task.enabled
																? client.pause({ id: task.id }, BACKGROUND_CONTEXT)
																: client.resume({ id: task.id }, BACKGROUND_CONTEXT),
														)
													}
												>
													{task.enabled ? t("pauseButton") : t("resumeButton")}
												</Button>
											</span>
											<span data-scheduler-run-now={task.id} style={{ display: "contents" }}>
												<Button
													className={styles.quiet}
													density="compact"
													disabled={busy}
													hierarchy="tertiary"
													onClick={() =>
														void runAction(() =>
															client.runNow({ id: task.id, force: true }, BACKGROUND_CONTEXT),
														)
													}
												>
													{t("runNowButton")}
												</Button>
											</span>
											<ConfirmPopover
												act={t("removeTaskAct")}
												data={{ "data-scheduler-confirm-remove": task.id }}
												onConfirm={(ctx) => removeTask(task.id, ctx)}
												text={t("removeTaskConsequence")}
												title={t("removeTaskTitle", task.name)}
												trigger={
													<Button
														aria-label={t("removeTaskLabel", task.name)}
														className={styles.quiet}
														data-scheduler-remove={task.id}
														density="compact"
														disabled={busy}
														hierarchy="tertiary"
													>
														{t("removeButton")}
													</Button>
												}
											/>
										</div>
									</div>
									<div className={styles.metaLine}>
										<span>Next: {task.enabled ? formatTimestamp(task.nextRunMs) : "Paused"}</span>
										{task.cwd ? <span>cwd: {task.cwd}</span> : null}
										{task.quietHours ? (
											<span>
												Quiet {task.quietHours.start}–{task.quietHours.end}
											</span>
										) : null}
										{task.lastRunMs ? <span>Last: {formatTimestamp(task.lastRunMs)}</span> : null}
									</div>
									<p
										className={
											task.executionKind === "script"
												? `${styles.promptExcerpt} ${styles.codeExcerpt}`
												: styles.promptExcerpt
										}
									>
										{task.prompt}
									</p>
								</li>
							);
						})}
					</ul>
				)}

				<div>
					<h3 className={styles.sectionHeading}>{t("runsHeading")}</h3>
					{runs.length === 0 ? (
						<p className={styles.empty}>{t("emptyRuns")}</p>
					) : (
						<ul className={styles.list} data-scheduler-runs="">
							{visibleRuns.map((run) => {
								const statusClass =
									run.status === "dispatched" || run.status === "succeeded"
										? styles.statusOk
										: run.status === "failed"
											? styles.statusErr
											: styles.statusWarn;
								const exitBadge =
									run.exitCode !== null && run.exitCode !== undefined ? ` (exit ${run.exitCode})` : "";
								const detail = run.outputSummary ?? run.error;
								return (
									<li className={styles.runRow} data-scheduler-run={run.runId} key={run.runId}>
										<div className={styles.runHead}>
											<span>
												{run.taskName} ·{" "}
												<span className={statusClass}>
													{run.status}
													{exitBadge}
												</span>
											</span>
											<span>{formatTimestamp(run.startedAtMs)}</span>
											{canSelect(run) ? (
												<Button
													aria-label={t("selectRunLabel", run.taskName, formatTimestamp(run.startedAtMs))}
													aria-pressed={selection?.kind === "run" && selection.id === run.runId}
													density="compact"
													disabled={busy}
													hierarchy={
														selection?.kind === "run" && selection.id === run.runId
															? "secondary"
															: "tertiary"
													}
													onClick={() => select("run", run.runId)}
												>
													{t("selectButton")}
												</Button>
											) : null}
										</div>
										{detail ? <p className={styles.runOutput}>{detail}</p> : null}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			</div>
		</section>
	);
}

/**
 * Owner-only Scheduler defaults configuration panel rendered in `Your preferences -> Scheduler`.
 */
export function SchedulerSettingsPanel() {
	const { t } = useMessages(messages);
	const hold = useHeld(SchedulerService, {}, SETTINGS_HOLD_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.settingsWrap} data-scheduler-settings-panel="loading">
				<LoadingStatus label={t("loadingSettings")} />
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.settingsWrap} data-scheduler-settings-panel="unavailable">
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.settingsWrap} data-scheduler-settings-panel="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <SchedulerConnectedSettings client={hold.held.plain} revision={hold.held.data.revision} />;
}

function SchedulerConnectedSettings({
	client,
	revision,
}: {
	readonly client: Held<typeof SchedulerService, typeof SETTINGS_HOLD_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [settings, setSettings] = useState<SchedulerSettings | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SCHEDULER_SYSTEM_PROMPT);
	const [timezone, setTimezone] = useState(() => defaultSystemTimezone());
	const [timeoutStr, setTimeoutStr] = useState(String(DEFAULT_SCRIPT_TIMEOUT_SEC));
	const [fieldsEdited, setFieldsEdited] = useState(false);

	const rootHold = useWorkspace(PI_WORKSPACE, ["info"] as const);
	const fallbackPiWorkspace = rootHold.kind === "ready" ? rootHold.held.data.info.workspace : undefined;
	const offeredModels = useSessionModels(settings?.piWorkspace ?? fallbackPiWorkspace, "new");
	const models = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const loadSettings = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await client.settings({}, BACKGROUND_CONTEXT);
			setSettings(next);
			if (!fieldsEdited) {
				setSystemPrompt(next.defaultSystemPrompt);
				setTimezone(next.defaultTimezone);
				setTimeoutStr(String(next.defaultTimeoutSec));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client, fieldsEdited]);

	useEffect(() => {
		void revision;
		void loadSettings();
	}, [loadSettings, revision]);

	const applyPatch = async (patch: SchedulerConfigureInput) => {
		setBusy(true);
		setError(undefined);
		try {
			const updated = await client.configure(patch, BACKGROUND_CONTEXT);
			setSettings(updated);
			setSystemPrompt(updated.defaultSystemPrompt);
			setTimezone(updated.defaultTimezone);
			setTimeoutStr(String(updated.defaultTimeoutSec));
			setFieldsEdited(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleSaveFields = async (e: FormEvent) => {
		e.preventDefault();
		const parsedTimeout = Number.parseInt(timeoutStr.trim(), 10);
		const nextTimeout = Number.isFinite(parsedTimeout)
			? Math.max(1, Math.min(3_600, parsedTimeout))
			: DEFAULT_SCRIPT_TIMEOUT_SEC;
		await applyPatch({
			defaultSystemPrompt: systemPrompt.trim(),
			defaultTimezone: timezone.trim() || "UTC",
			defaultTimeoutSec: nextTimeout,
		});
	};

	const dirty =
		settings !== null &&
		(systemPrompt.trim() !== settings.defaultSystemPrompt ||
			timezone.trim() !== settings.defaultTimezone ||
			timeoutStr.trim() !== String(settings.defaultTimeoutSec));
	const differsFromDefaultPrompt = systemPrompt.trim() !== DEFAULT_SCHEDULER_SYSTEM_PROMPT;

	return (
		<div className={styles.settingsWrap} data-scheduler-settings-panel="ready">
			<ErrorLine text={error} />

			{settings ? (
				<form className={styles.section} data-scheduler-defaults-form="" onSubmit={(e) => void handleSaveFields(e)}>
					<h3 className={styles.sectionHeading}>
						<span>{t("defaultsHeading")}</span>
					</h3>

					<div className={styles.defaultMode}>
						<span>{t("defaultExecLabel")}</span>
						<SegmentedControl.Root<TaskExecutionKind>
							aria-label={t("defaultExecLabel")}
							density="compact"
							onValueChange={([next]) => {
								if (next && next !== settings.defaultExecutionKind) {
									void applyPatch({ defaultExecutionKind: next });
								}
							}}
							value={[settings.defaultExecutionKind]}
						>
							<SegmentedControl.Item data-scheduler-default-exec="agent" value="agent">
								{t("execAgent")}
							</SegmentedControl.Item>
							<SegmentedControl.Item data-scheduler-default-exec="script" value="script">
								{t("execScript")}
							</SegmentedControl.Item>
						</SegmentedControl.Root>
					</div>

					<RowList data={{ "data-scheduler-default-model-rows": "" }}>
						<ModelPicker
							models={models}
							onChange={(choice) => void applyPatch({ defaultModel: choice })}
							onNone={() => void applyPatch({ defaultModel: null })}
							value={settings.defaultModel}
							variant="rows"
						/>
					</RowList>

					<Field.Root>
						<Field.Label>{t("defaultPromptLabel")}</Field.Label>
						<TextArea
							data-scheduler-default-input="system-prompt"
							disabled={busy}
							maxLength={8192}
							onValueChange={(next) => {
								setSystemPrompt(next);
								setFieldsEdited(true);
							}}
							rows={3}
							value={systemPrompt}
						/>
					</Field.Root>

					<div className={styles.fieldGrid}>
						<Field.Root>
							<Field.Label>{t("defaultTimezoneLabel")}</Field.Label>
							<Input
								className={styles.codeInput}
								data-scheduler-default-input="timezone"
								disabled={busy}
								onValueChange={(next) => {
									setTimezone(next);
									setFieldsEdited(true);
								}}
								value={timezone}
							/>
						</Field.Root>
						<Field.Root>
							<Field.Label>{t("defaultTimeoutLabel")}</Field.Label>
							<Field.Control
								className={styles.timeoutInput}
								data-scheduler-default-input="timeout"
								disabled={busy}
								max={3600}
								min={1}
								onValueChange={(next) => {
									setTimeoutStr(next);
									setFieldsEdited(true);
								}}
								type="number"
								value={timeoutStr}
							/>
						</Field.Root>
					</div>

					{differsFromDefaultPrompt || dirty ? (
						<div className={styles.formActions}>
							{differsFromDefaultPrompt ? (
								<span data-scheduler-reset-prompt="" style={{ display: "contents" }}>
									<Button
										className={styles.quiet}
										density="compact"
										disabled={busy}
										hierarchy="tertiary"
										onClick={() => void applyPatch({ defaultSystemPrompt: DEFAULT_SCHEDULER_SYSTEM_PROMPT })}
										type="button"
									>
										{t("resetPromptButton")}
									</Button>
								</span>
							) : null}
							{dirty ? (
								<span data-scheduler-save-defaults="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} hierarchy="secondary" type="submit">
										{t("saveDefaultsButton")}
									</Button>
								</span>
							) : null}
						</div>
					) : null}
				</form>
			) : null}
		</div>
	);
}
