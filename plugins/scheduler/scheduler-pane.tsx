// Splittable session Scheduler side-pane (`~side/rcarmo.scheduler.pane`) and
// `SchedulerSettingsPanel` (`Your preferences -> Scheduler`) for `rcarmo.scheduler`.

import { Button, IconButton, SegmentedControl } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, PI_WORKSPACE, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	CloseIcon,
	type Command,
	ErrorLine,
	type Held,
	NotAvailable,
	RefreshIcon,
	RowList,
	RowNote,
	SettingsIcon,
	useCommand,
	useEvents,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useState } from "react";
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
import { SchedulerPaneClose } from "./pane-close.ts";
import { schedulerPlugin } from "./plugin.ts";
import styles from "./scheduler.module.css";

const PANE_HOLD_READ = ["revision"] as const;
const CLOSE_READ = [] as const;
const SETTINGS_HOLD_READ = ["revision"] as const;
type ScopeFilter = "session" | "all";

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
	return <SchedulerPaneBody conversation={targetConv} key={session} session={session} />;
}

function SchedulerPaneBody({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
}) {
	const { t } = useMessages(messages);
	const tabs = useSessionTabs();
	const prefix = `side:${SchedulerPane.part}`;
	const openIds =
		tabs?.views
			.filter((v) => v.closable && (v.pane === prefix || v.pane.startsWith(`${prefix}/`)))
			.map((v) => v.pane) ?? [];
	useCommand(CloseSchedulerPaneCommand, openIds.length > 0 ? () => tabs?.close(openIds) : undefined);

	const hold = useHeld(SchedulerService, {}, PANE_HOLD_READ);
	const closeHold = useHeld(SchedulerPaneClose, tabs ? { session } : undefined, CLOSE_READ);
	const readClose = closeHold.kind === "ready" ? closeHold.held.can.read : undefined;
	useEvents(readClose?.requested, () => {
		if (openIds.length > 0) tabs?.close(openIds);
	});

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-scheduler-pane="loading">
				<RowNote>{t("loading")}</RowNote>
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
			conversation={conversation}
			revision={hold.held.data.revision}
			session={session}
		/>
	);
}

export function SchedulerConnectedView({
	session,
	conversation,
	client,
	revision,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly client: Held<typeof SchedulerService, typeof PANE_HOLD_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [scope, setScope] = useState<ScopeFilter>("session");
	const [tasks, setTasks] = useState<readonly ScheduledTask[]>([]);
	const [runs, setRuns] = useState<readonly ScheduledTaskRun[]>([]);
	const [defaults, setDefaults] = useState<SchedulerSettings | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [creating, setCreating] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);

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

	const load = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const [res, nextSettings] = await Promise.all([
				client.list(scope === "session" ? { session } : {}, BACKGROUND_CONTEXT),
				client.settings({}, BACKGROUND_CONTEXT).catch(() => null),
			]);
			setTasks(res.tasks);
			setRuns(res.runs);
			if (nextSettings) setDefaults(nextSettings);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client, scope, session]);

	useEffect(() => {
		void revision;
		void load();
	}, [load, revision]);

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
			await load();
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
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const formOpen = creating || editingId !== null;

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-scheduler-pane="ready">
			<header className={styles.bar}>
				<SegmentedControl.Root<ScopeFilter>
					aria-label={t("paneTitle")}
					density="compact"
					onValueChange={([next]) => {
						if (next) setScope(next);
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
					<IconButton
						aria-label={t("refreshButton")}
						data-scheduler-refresh=""
						density="compact"
						disabled={busy}
						hierarchy="tertiary"
						onClick={() => void load()}
						title={t("refreshButton")}
					>
						<RefreshIcon />
					</IconButton>
					<span data-scheduler-new="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={busy}
							hierarchy="secondary"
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
									aria-label="Schedule kind"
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
								aria-label="Execution mode"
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
							<label className={styles.fieldLabel}>
								<span>Name</span>
								<input
									className={styles.input}
									data-scheduler-input="name"
									onChange={(e) => setName(e.target.value)}
									placeholder={t("namePlaceholder")}
									required
									value={name}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>{kind === "cron" ? "Cron (5-field)" : "Run at (ISO)"}</span>
								<input
									className={`${styles.input} ${styles.codeInput}`}
									data-scheduler-input="spec"
									onChange={(e) =>
										kind === "cron" ? setCronExpr(e.target.value) : setRunAtIso(e.target.value)
									}
									placeholder={kind === "cron" ? t("cronPlaceholder") : t("runAtPlaceholder")}
									required
									value={kind === "cron" ? cronExpr : runAtIso}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>IANA timezone</span>
								<input
									className={`${styles.input} ${styles.codeInput}`}
									data-scheduler-input="timezone"
									onChange={(e) => setTimezone(e.target.value)}
									placeholder={t("timezonePlaceholder")}
									value={timezone}
								/>
							</label>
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

								<label className={styles.fieldLabel}>
									<span>Prompt</span>
									<textarea
										className={styles.textarea}
										data-scheduler-input="prompt"
										onChange={(e) => setPrompt(e.target.value)}
										placeholder={t("promptPlaceholder")}
										required
										value={prompt}
									/>
								</label>

								<label className={styles.fieldLabel}>
									<span>Instructions override (optional)</span>
									<input
										className={styles.input}
										data-scheduler-input="system-prompt"
										onChange={(e) => setSystemPromptOverride(e.target.value)}
										placeholder={t("systemPromptOverridePlaceholder")}
										value={systemPromptOverride}
									/>
								</label>
							</>
						) : (
							<>
								<label className={styles.fieldLabel}>
									<span>Shell script / command</span>
									<textarea
										className={`${styles.textarea} ${styles.codeInput}`}
										data-scheduler-input="command"
										onChange={(e) => setPrompt(e.target.value)}
										placeholder={t("commandPlaceholder")}
										required
										value={prompt}
									/>
								</label>

								<div className={styles.fieldGrid}>
									<label className={styles.fieldLabel}>
										<span>Working directory (optional)</span>
										<input
											className={`${styles.input} ${styles.codeInput}`}
											data-scheduler-input="cwd"
											onChange={(e) => setCwd(e.target.value)}
											placeholder={t("cwdPlaceholder")}
											value={cwd}
										/>
									</label>
									<label className={styles.fieldLabel}>
										<span>Timeout (seconds)</span>
										<input
											className={`${styles.input} ${styles.codeInput}`}
											data-scheduler-input="timeout"
											min={1}
											max={3600}
											onChange={(e) => setTimeoutSecStr(e.target.value)}
											placeholder={String(defaults?.defaultTimeoutSec ?? DEFAULT_SCRIPT_TIMEOUT_SEC)}
											type="number"
											value={timeoutSecStr}
										/>
									</label>
								</div>
							</>
						)}

						<div className={styles.fieldGrid}>
							<label className={styles.fieldLabel}>
								<span>Quiet start (optional)</span>
								<input
									className={`${styles.input} ${styles.codeInput}`}
									onChange={(e) => setQuietStart(e.target.value)}
									placeholder={t("quietStartPlaceholder")}
									value={quietStart}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>Quiet end (optional)</span>
								<input
									className={`${styles.input} ${styles.codeInput}`}
									onChange={(e) => setQuietEnd(e.target.value)}
									placeholder={t("quietEndPlaceholder")}
									value={quietEnd}
								/>
							</label>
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

				{tasks.length === 0 ? (
					<p className={styles.empty} data-scheduler-empty="">
						{t("emptyTasks")}
					</p>
				) : (
					<ul className={styles.list} data-scheduler-tasks="">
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
									className={task.enabled ? styles.row : `${styles.row} ${styles.rowPaused}`}
									data-scheduler-task={task.id}
									key={task.id}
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
											<span data-scheduler-remove={task.id} style={{ display: "contents" }}>
												<Button
													className={styles.quiet}
													density="compact"
													disabled={busy}
													hierarchy="tertiary"
													onClick={() =>
														void runAction(() => client.remove({ id: task.id }, BACKGROUND_CONTEXT))
													}
												>
													{t("removeButton")}
												</Button>
											</span>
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
							{runs.slice(0, 12).map((run) => {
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
				<RowNote>{t("loadingSettings")}</RowNote>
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

					<div className={styles.fieldLabel}>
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

					<label className={styles.fieldLabel}>
						<span>{t("defaultPromptLabel")}</span>
						<textarea
							className={styles.textarea}
							data-scheduler-default-input="system-prompt"
							disabled={busy}
							maxLength={8192}
							onChange={(e) => {
								setSystemPrompt(e.target.value);
								setFieldsEdited(true);
							}}
							rows={3}
							value={systemPrompt}
						/>
					</label>

					<div className={styles.fieldGrid}>
						<label className={styles.fieldLabel}>
							<span>{t("defaultTimezoneLabel")}</span>
							<input
								className={`${styles.input} ${styles.codeInput}`}
								data-scheduler-default-input="timezone"
								disabled={busy}
								onChange={(e) => {
									setTimezone(e.target.value);
									setFieldsEdited(true);
								}}
								value={timezone}
							/>
						</label>
						<label className={styles.fieldLabel}>
							<span>{t("defaultTimeoutLabel")}</span>
							<input
								className={`${styles.input} ${styles.codeInput}`}
								data-scheduler-default-input="timeout"
								disabled={busy}
								max={3600}
								min={1}
								onChange={(e) => {
									setTimeoutStr(e.target.value);
									setFieldsEdited(true);
								}}
								type="number"
								value={timeoutStr}
							/>
						</label>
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
