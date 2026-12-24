// Splittable session Scheduler side-pane (`~side/rcarmo.scheduler.pane`) for `rcarmo.scheduler`.

import { Button, IconButton, SegmentedControl } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	type Held,
	NotAvailable,
	RefreshIcon,
	RowNote,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import {
	defaultSystemTimezone,
	type ScheduledTask,
	type ScheduledTaskRun,
	type ScheduleKind,
	SchedulerService,
} from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./scheduler.module.css";

const REVISION_READ = ["revision"] as const;
type ScopeFilter = "session" | "all";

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
	const hold = useHeld(SchedulerService, {}, REVISION_READ);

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
	readonly client: Held<typeof SchedulerService, typeof REVISION_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [scope, setScope] = useState<ScopeFilter>("session");
	const [tasks, setTasks] = useState<readonly ScheduledTask[]>([]);
	const [runs, setRuns] = useState<readonly ScheduledTaskRun[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [creating, setCreating] = useState(false);

	// New task form state
	const [kind, setKind] = useState<ScheduleKind>("cron");
	const [name, setName] = useState("");
	const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
	const [runAtIso, setRunAtIso] = useState(() => `${new Date(Date.now() + 3600_000).toISOString().slice(0, 16)}:00Z`);
	const [timezone, setTimezone] = useState(() => defaultSystemTimezone());
	const [quietStart, setQuietStart] = useState("");
	const [quietEnd, setQuietEnd] = useState("");
	const [prompt, setPrompt] = useState("");

	const load = useCallback(async () => {
		setBusy(true);
		setError(undefined);
		try {
			const res = await client.list(scope === "session" ? { session } : {}, BACKGROUND_CONTEXT);
			setTasks(res.tasks);
			setRuns(res.runs);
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

	const handleCreate = async (e: FormEvent) => {
		e.preventDefault();
		if (!name.trim() || !prompt.trim()) return;
		setBusy(true);
		setError(undefined);
		try {
			const quietHours =
				quietStart.trim() && quietEnd.trim() ? { start: quietStart.trim(), end: quietEnd.trim() } : null;
			await client.make(
				{
					name: name.trim(),
					session,
					conversation,
					kind,
					...(kind === "cron" ? { cron: cronExpr.trim() } : { runAt: runAtIso.trim() }),
					timezone: timezone.trim() || "UTC",
					prompt: prompt.trim(),
					quietHours,
				},
				BACKGROUND_CONTEXT,
			);
			setName("");
			setPrompt("");
			setCreating(false);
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
							onClick={() => setCreating((v) => !v)}
						>
							{creating ? t("cancelButton") : t("newTaskButton")}
						</Button>
					</span>
				</div>
			</header>

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				{creating ? (
					<form className={styles.formPanel} data-scheduler-form="" onSubmit={(e) => void handleCreate(e)}>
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

						<div className={styles.formActions}>
							<Button
								className={styles.quiet}
								density="compact"
								hierarchy="tertiary"
								onClick={() => setCreating(false)}
								type="button"
							>
								{t("cancelButton")}
							</Button>
							<span data-scheduler-submit="" style={{ display: "contents" }}>
								<Button density="compact" disabled={busy || !name.trim() || !prompt.trim()} type="submit">
									{t("createButton")}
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
						{tasks.map((task) => (
							<li
								className={task.enabled ? styles.row : `${styles.row} ${styles.rowPaused}`}
								data-scheduler-task={task.id}
								key={task.id}
							>
								<div className={styles.rowHead}>
									<span className={styles.taskName}>{task.name}</span>
									<span className={styles.specBadge}>
										{task.kind === "cron" ? task.cron : formatTimestamp(task.runAtMs)} · {task.timezone}
									</span>
									<div className={styles.rowActions}>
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
									{task.quietHours ? (
										<span>
											Quiet {task.quietHours.start}–{task.quietHours.end}
										</span>
									) : null}
									{task.lastRunMs ? <span>Last: {formatTimestamp(task.lastRunMs)}</span> : null}
								</div>
								<p className={styles.promptExcerpt}>{task.prompt}</p>
							</li>
						))}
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
									run.status === "dispatched"
										? styles.statusOk
										: run.status === "failed"
											? styles.statusErr
											: styles.statusWarn;
								return (
									<li className={styles.runRow} data-scheduler-run={run.runId} key={run.runId}>
										<span>
											{run.taskName} · <span className={statusClass}>{run.status}</span>
										</span>
										<span>{formatTimestamp(run.startedAtMs)}</span>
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
