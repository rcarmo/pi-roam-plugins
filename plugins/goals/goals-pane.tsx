// Splittable session Goals side-pane (`~side/rcarmo.goals.pane`) and
// `GoalsSettingsPanel` (`Your preferences -> Goals`) for `rcarmo.goals`.

import { Button } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, PI_WORKSPACE, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	type Access,
	ErrorLine,
	type Held,
	NotAvailable,
	RowList,
	RowNote,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import {
	formatGoalModelLabel,
	type GoalsConfigureInput,
	GoalsService,
	type GoalsSettings,
	SessionGoal,
	type SessionGoalSnapshot,
} from "./contract.ts";
import styles from "./goals.module.css";
import { messages } from "./messages.ts";

const GOAL_READ = ["goal"] as const;
const SETTINGS_READ = ["revision"] as const;
const WORKSPACE_INFO = ["info"] as const;

export function GoalsSidePane({ session }: SidePartProps<ConversationKey | undefined>) {
	return <GoalsSessionHost key={session} session={session} />;
}

function GoalsSessionHost({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(SessionGoal, { session }, GOAL_READ);
	const offeredModels = useSessionModels(session, "own");
	const sessionModels = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const settingsHold = useHeld(GoalsService, {}, SETTINGS_READ);
	const settingsClient = settingsHold.kind === "ready" ? settingsHold.held.plain : undefined;
	const settingsRevision = settingsHold.kind === "ready" ? settingsHold.held.data.revision : 0;
	const [defaultModel, setDefaultModel] = useState<ModelChoice | null>(null);

	useEffect(() => {
		if (!settingsClient) return;
		void settingsRevision;
		let alive = true;
		void settingsClient
			.settings({}, BACKGROUND_CONTEXT)
			.then((next) => {
				if (alive) setDefaultModel(next.defaultModel);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [settingsClient, settingsRevision]);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-goals-pane="loading">
				<RowNote>{t("loading")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-goals-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.view} data-goals-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return (
		<GoalsPaneView
			defaultModel={defaultModel}
			liveGoal={hold.held.data.goal}
			sessionModels={sessionModels}
			writer={hold.held.can.send}
		/>
	);
}

export function GoalsPaneView({
	liveGoal,
	writer,
	sessionModels,
	defaultModel = null,
}: {
	readonly liveGoal: SessionGoalSnapshot;
	readonly writer: Access<typeof SessionGoal, "send"> | undefined;
	readonly sessionModels?: readonly ProviderRows[] | undefined;
	readonly defaultModel?: ModelChoice | null | undefined;
}) {
	const { t } = useMessages(messages);
	const canWrite = writer !== undefined;

	const [editing, setEditing] = useState(false);
	const [objective, setObjective] = useState(liveGoal.objective);
	const [rubric, setRubric] = useState(liveGoal.rubric ?? "");
	const [modelOverride, setModelOverride] = useState<ModelChoice | null>(liveGoal.modelOverride);
	const [maxTurns, setMaxTurns] = useState(String(liveGoal.budgets.maxTurns ?? 12));
	const [maxTokens, setMaxTokens] = useState(
		liveGoal.budgets.maxTokens !== null ? String(liveGoal.budgets.maxTokens) : "",
	);
	const [maxMinutes, setMaxMinutes] = useState(
		liveGoal.budgets.maxDurationMinutes !== null ? String(liveGoal.budgets.maxDurationMinutes) : "",
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const openEditor = () => {
		setObjective(liveGoal.objective);
		setRubric(liveGoal.rubric ?? "");
		setModelOverride(liveGoal.modelOverride);
		setMaxTurns(String(liveGoal.budgets.maxTurns ?? 12));
		setMaxTokens(liveGoal.budgets.maxTokens !== null ? String(liveGoal.budgets.maxTokens) : "");
		setMaxMinutes(liveGoal.budgets.maxDurationMinutes !== null ? String(liveGoal.budgets.maxDurationMinutes) : "");
		setEditing(true);
	};

	const runWrite = async (fn: (w: Access<typeof SessionGoal, "send">) => Promise<unknown>) => {
		if (!writer) return;
		setBusy(true);
		setError(undefined);
		try {
			await fn(writer);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleSubmitGoal = async (e: FormEvent) => {
		e.preventDefault();
		if (!objective.trim()) return;
		await runWrite(async (w) => {
			await w.setGoal(
				{
					objective: objective.trim(),
					rubric: rubric.trim() || null,
					modelOverride,
					maxTurns: maxTurns.trim() ? Number(maxTurns) : null,
					maxTokens: maxTokens.trim() ? Number(maxTokens) : null,
					maxDurationMinutes: maxMinutes.trim() ? Number(maxMinutes) : null,
					activate: true,
				},
				BACKGROUND_CONTEXT,
			);
			setEditing(false);
		});
	};

	const badgeClass =
		liveGoal.status === "active" || liveGoal.status === "complete"
			? `${styles.statusBadge} ${styles.statusActive}`
			: liveGoal.status === "blocked" || liveGoal.status === "budget_limited"
				? `${styles.statusBadge} ${styles.statusWarn}`
				: liveGoal.status === "stopped"
					? `${styles.statusBadge} ${styles.statusErr}`
					: styles.statusBadge;

	const modelSummary = liveGoal.modelOverride
		? formatGoalModelLabel(liveGoal.modelOverride, sessionModels)
		: defaultModel
			? `${t("defaultModelPrefix")}${formatGoalModelLabel(defaultModel, sessionModels)}`
			: t("sessionModelLabel");

	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-goals-pane="ready">
			<header className={styles.bar}>
				<span className={badgeClass} data-goals-status={liveGoal.status}>
					{liveGoal.status}
				</span>

				{canWrite ? (
					<div className={styles.headTools} data-goals-toolbar="">
						{liveGoal.status === "active" ? (
							<span data-goals-pause="" style={{ display: "contents" }}>
								<Button
									className={styles.quiet}
									density="compact"
									disabled={busy}
									hierarchy="tertiary"
									onClick={() => void runWrite((w) => w.pause({}, BACKGROUND_CONTEXT))}
								>
									{t("pauseButton")}
								</Button>
							</span>
						) : liveGoal.objective ? (
							<span data-goals-resume="" style={{ display: "contents" }}>
								<Button
									className={styles.quiet}
									density="compact"
									disabled={busy}
									hierarchy="tertiary"
									onClick={() => void runWrite((w) => w.resume({}, BACKGROUND_CONTEXT))}
								>
									{t("resumeButton")}
								</Button>
							</span>
						) : null}

						{liveGoal.status === "active" || liveGoal.status === "paused" ? (
							<span data-goals-stop="" style={{ display: "contents" }}>
								<Button
									className={styles.quiet}
									density="compact"
									disabled={busy}
									hierarchy="tertiary"
									onClick={() => void runWrite((w) => w.stop({}, BACKGROUND_CONTEXT))}
								>
									{t("stopButton")}
								</Button>
							</span>
						) : null}

						<span data-goals-edit="" style={{ display: "contents" }}>
							<Button
								density="compact"
								disabled={busy}
								hierarchy="secondary"
								onClick={() => (editing ? setEditing(false) : openEditor())}
							>
								{editing ? t("cancelButton") : liveGoal.objective ? t("editGoalButton") : t("setGoalButton")}
							</Button>
						</span>
					</div>
				) : null}
			</header>

			<ErrorLine text={error} />

			<div className={styles.scrollBody}>
				{!canWrite ? (
					<div data-goals-readonly="">
						<RowNote>{t("readOnlyNotice")}</RowNote>
					</div>
				) : null}

				{editing ? (
					<form className={styles.formPanel} data-goals-form="" onSubmit={(e) => void handleSubmitGoal(e)}>
						<label className={styles.fieldLabel}>
							<span>Objective</span>
							<textarea
								className={styles.textarea}
								data-goals-input="objective"
								onChange={(e) => setObjective(e.target.value)}
								placeholder="Deliver verified feature with passing tests…"
								required
								value={objective}
							/>
						</label>
						<label className={styles.fieldLabel}>
							<span>Acceptance rubric (optional)</span>
							<input
								className={styles.input}
								data-goals-input="rubric"
								onChange={(e) => setRubric(e.target.value)}
								placeholder="All checks green and CHANGELOG updated"
								value={rubric}
							/>
						</label>
						<RowList data={{ "data-goals-model-rows": "" }}>
							<ModelPicker
								models={sessionModels}
								onChange={(choice) => setModelOverride(choice)}
								onNone={() => setModelOverride(null)}
								value={modelOverride}
								variant="rows"
							/>
						</RowList>
						<div className={styles.fieldGrid}>
							<label className={styles.fieldLabel}>
								<span>Max turns</span>
								<input
									className={styles.input}
									data-goals-input="maxTurns"
									min={1}
									onChange={(e) => setMaxTurns(e.target.value)}
									type="number"
									value={maxTurns}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>Max tokens</span>
								<input
									className={styles.input}
									data-goals-input="maxTokens"
									min={100}
									onChange={(e) => setMaxTokens(e.target.value)}
									placeholder="Unlimited"
									type="number"
									value={maxTokens}
								/>
							</label>
							<label className={styles.fieldLabel}>
								<span>Max minutes</span>
								<input
									className={styles.input}
									data-goals-input="maxMinutes"
									min={1}
									onChange={(e) => setMaxMinutes(e.target.value)}
									placeholder="Unlimited"
									type="number"
									value={maxMinutes}
								/>
							</label>
						</div>
						<div className={styles.formActions}>
							<Button
								className={styles.quiet}
								density="compact"
								hierarchy="tertiary"
								onClick={() => setEditing(false)}
								type="button"
							>
								{t("cancelButton")}
							</Button>
							<span data-goals-submit="" style={{ display: "contents" }}>
								<Button density="compact" disabled={busy || !objective.trim()} type="submit">
									{t("startGoalButton")}
								</Button>
							</span>
						</div>
					</form>
				) : null}

				{!liveGoal.objective ? (
					<p className={styles.empty} data-goals-empty="">
						{t("emptyGoal")}
					</p>
				) : (
					<>
						<div className={styles.objectiveBlock}>
							<p className={styles.objectiveText} data-goals-objective="">
								{liveGoal.objective}
							</p>
							{liveGoal.rubric ? <blockquote className={styles.rubricText}>{liveGoal.rubric}</blockquote> : null}
							{liveGoal.stopReason ? (
								<p className={styles.stopReason} data-goals-stop-reason="">
									{liveGoal.stopReason}
								</p>
							) : null}
						</div>

						<div className={styles.budgetGrid}>
							<div className={styles.budgetItem}>
								<span className={styles.budgetLabel}>Model</span>
								<span className={styles.budgetValue} data-goals-model="">
									{modelSummary}
								</span>
							</div>
							<div className={styles.budgetItem}>
								<span className={styles.budgetLabel}>Turns</span>
								<span className={styles.budgetValue} data-goals-turns="">
									{liveGoal.turnsUsed}
									{liveGoal.budgets.maxTurns !== null ? ` / ${liveGoal.budgets.maxTurns}` : ""}
								</span>
							</div>
							<div className={styles.budgetItem}>
								<span className={styles.budgetLabel}>Tokens</span>
								<span className={styles.budgetValue}>
									{liveGoal.tokensUsed.toLocaleString()}
									{liveGoal.budgets.maxTokens !== null
										? ` / ${liveGoal.budgets.maxTokens.toLocaleString()}`
										: ""}
								</span>
							</div>
							<div className={styles.budgetItem}>
								<span className={styles.budgetLabel}>No-progress strikes</span>
								<span className={styles.budgetValue} data-goals-strikes="">
									{liveGoal.consecutiveNoProgress} / {liveGoal.maxNoProgressStrikes}
								</span>
							</div>
							{liveGoal.linkedPlan?.adopted ? (
								<div className={styles.budgetItem}>
									<span className={styles.budgetLabel}>Linked Plan</span>
									<span className={styles.budgetValue} data-goals-plan="">
										{liveGoal.linkedPlan.completed}/{liveGoal.linkedPlan.total} ·{" "}
										{liveGoal.linkedPlan.percent}%
									</span>
								</div>
							) : null}
						</div>

						<div>
							<h3 className={styles.sectionHeading}>{t("checkpointsHeading")}</h3>
							{liveGoal.checkpoints.length === 0 ? (
								<p className={styles.empty}>{t("emptyCheckpoints")}</p>
							) : (
								<ul className={styles.list} data-goals-checkpoints="">
									{liveGoal.checkpoints.map((cp, idx) => (
										<li className={styles.cpRow} key={`${cp.timestampMs}-${idx}`}>
											<div className={styles.cpMeta}>
												<span>
													Turn {cp.turn} · {cp.status}
												</span>
												<span>{cp.progressMade ? "+progress" : "no-op"}</span>
											</div>
											<span>{cp.note}</span>
										</li>
									))}
								</ul>
							)}
						</div>
					</>
				)}
			</div>
		</section>
	);
}

/**
 * Owner-only Goals default continuation model panel rendered in `Your preferences -> Goals`.
 */
export function GoalsSettingsPanel() {
	const { t } = useMessages(messages);
	const hold = useHeld(GoalsService, {}, SETTINGS_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.settingsWrap} data-goals-settings-panel="loading">
				<RowNote>{t("loadingSettings")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<div className={styles.settingsWrap} data-goals-settings-panel="unavailable">
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}
	if (hold.kind === "failed") {
		return (
			<div className={styles.settingsWrap} data-goals-settings-panel="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	return <GoalsConnectedSettings client={hold.held.plain} revision={hold.held.data.revision} />;
}

function GoalsConnectedSettings({
	client,
	revision,
}: {
	readonly client: Held<typeof GoalsService, typeof SETTINGS_READ>["plain"];
	readonly revision: number;
}) {
	const { t } = useMessages(messages);
	const [settings, setSettings] = useState<GoalsSettings | null>(null);
	const [error, setError] = useState<string | undefined>(undefined);

	const rootHold = useWorkspace(PI_WORKSPACE, WORKSPACE_INFO);
	const fallbackPiWorkspace = rootHold.kind === "ready" ? rootHold.held.data.info.workspace : undefined;
	const offeredModels = useSessionModels(settings?.piWorkspace ?? fallbackPiWorkspace, "new");
	const models = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const loadSettings = useCallback(async () => {
		setError(undefined);
		try {
			const next = await client.settings({}, BACKGROUND_CONTEXT);
			setSettings(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [client]);

	useEffect(() => {
		void revision;
		void loadSettings();
	}, [loadSettings, revision]);

	const applyPatch = async (patch: GoalsConfigureInput) => {
		setError(undefined);
		try {
			const updated = await client.configure(patch, BACKGROUND_CONTEXT);
			setSettings(updated);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<div className={styles.settingsWrap} data-goals-settings-panel="ready">
			<ErrorLine text={error} />
			{settings ? (
				<div className={styles.settingsSection} data-goals-defaults-section="">
					<h3 className={styles.sectionHeading}>{t("defaultsHeading")}</h3>
					<RowList data={{ "data-goals-default-model-rows": "" }}>
						<ModelPicker
							models={models}
							onChange={(choice) => void applyPatch({ defaultModel: choice })}
							onNone={() => void applyPatch({ defaultModel: null })}
							value={settings.defaultModel}
							variant="rows"
						/>
					</RowList>
				</div>
			) : null}
		</div>
	);
}
