// Session Plan checklist side-pane (`~side/rcarmo.plan.pane`) for `rcarmo.plan`.
// Uses a local Markdown draft and adheres to Elanor's side-pane bar and button hierarchy.

import { Button, Text } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Access,
	ConfirmSheet,
	ErrorLine,
	NotAvailable,
	RowNote,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type PlanItemStatus,
	type PlanMutationResult,
	parsePlanMarkdown,
	SessionPlan,
	type StructuredSessionPlan,
	summarisePlan,
} from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./plan.module.css";
import { PlanSource } from "./plan-source.tsx";

const PLAN_STATE_READ = ["plan"] as const;

type PlanStatusKind = "info" | "ok" | "warning" | "error";

export function PlanStatusGlyph({ status }: { readonly status: PlanItemStatus }) {
	if (status === "completed") {
		return (
			<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16">
				<path
					d="M3.5 8.5l3 3 6-7"
					fill="none"
					stroke="currentColor"
					strokeLinecap="round"
					strokeLinejoin="round"
					strokeWidth={1.8}
				/>
			</svg>
		);
	}
	if (status === "in_progress") {
		return (
			<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16">
				<circle cx={8} cy={8} fill="none" r={5.5} stroke="currentColor" strokeWidth={1.5} />
				<path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" />
			</svg>
		);
	}
	return (
		<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16">
			<circle cx={8} cy={8} fill="none" r={5.5} stroke="currentColor" strokeWidth={1.5} />
		</svg>
	);
}

export function PlanSidePane({ session, conversation, route }: SidePartProps<ConversationKey | undefined>) {
	const targetConversation = route.value ?? conversation;
	return <PlanSessionHost conversation={targetConversation} key={session} session={session} />;
}

function PlanSessionHost({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(SessionPlan, { session }, PLAN_STATE_READ);

	if (hold.kind === "loading") {
		return (
			<div className={styles.view} data-plan-pane="loading">
				<RowNote>{t("loading")}</RowNote>
			</div>
		);
	}

	if (hold.kind === "unavailable") {
		return (
			<div className={styles.view} data-plan-pane="unavailable">
				<NotAvailable />
				<RowNote>{hold.why ?? t("unavailable")}</RowNote>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.view} data-plan-pane="failed">
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	const writer = hold.held.can.send;

	return <PlanChecklistView conversation={conversation} livePlan={hold.held.data.plan} writer={writer} />;
}

export function PlanChecklistView({
	conversation,
	livePlan,
	writer,
}: {
	readonly conversation: ConversationKey;
	readonly livePlan: StructuredSessionPlan;
	readonly writer: Access<typeof SessionPlan, "send"> | undefined;
}) {
	const { t } = useMessages(messages);
	const canWrite = writer !== undefined;

	const [draft, setDraft] = useState<string | null>(null);
	const [draftBaseRevision, setDraftBaseRevision] = useState<number>(livePlan.revision);
	const [conflictRemote, setConflictRemote] = useState<StructuredSessionPlan | null>(null);
	const [busy, setBusy] = useState(false);
	// Confirmation and any retries apply only to the revision visible when Reset was pressed.
	const [resetRevision, setResetRevision] = useState<number | null>(null);
	const [status, setStatus] = useState<{ text: string; kind: PlanStatusKind }>(() => ({
		text: livePlan.adopted ? `v${livePlan.revision}` : t("statusDefault"),
		kind: "info",
	}));

	const editing = draft !== null;
	const prevRevisionRef = useRef(livePlan.revision);

	// Preserve local CodeMirror draft on remote concurrent updates without overwriting user typing.
	useEffect(() => {
		if (livePlan.revision === prevRevisionRef.current) return;
		prevRevisionRef.current = livePlan.revision;
		if (editing && draft !== livePlan.markdown && livePlan.revision !== draftBaseRevision) {
			setConflictRemote(livePlan);
			setStatus({ text: t("statusConflict"), kind: "warning" });
		} else if (!editing) {
			setStatus({
				text: livePlan.adopted ? `v${livePlan.revision}` : t("statusDefault"),
				kind: "info",
			});
		}
	}, [draft, draftBaseRevision, editing, livePlan, t]);

	const activeMarkdown = editing ? draft : livePlan.markdown;
	const parsed = useMemo(() => parsePlanMarkdown(activeMarkdown), [activeMarkdown]);
	const summary = useMemo(() => summarisePlan(parsed.plan), [parsed.plan]);

	const applyMutationOutcome = useCallback(
		(result: PlanMutationResult, okText: string): StructuredSessionPlan | null => {
			if (!result.ok) {
				setConflictRemote(result.current);
				setStatus({ text: t("statusConflict"), kind: "warning" });
				return null;
			}
			prevRevisionRef.current = result.plan.revision;
			setConflictRemote(null);
			setDraft(null);
			setStatus({ text: okText, kind: "ok" });
			return result.plan;
		},
		[t],
	);

	const startEditing = useCallback(() => {
		setDraft(livePlan.markdown);
		setDraftBaseRevision(livePlan.revision);
		setConflictRemote(null);
	}, [livePlan.markdown, livePlan.revision]);

	const cancelEditing = useCallback(() => {
		setDraft(null);
		setConflictRemote(null);
		setStatus({ text: t("statusDiscarded"), kind: "info" });
	}, [t]);

	const saveDraft = useCallback(
		async (forceOverwrite = false, markdown = draft): Promise<StructuredSessionPlan | null> => {
			if (!writer || busy || markdown === null) return null;
			setBusy(true);
			try {
				const expectedRevision = forceOverwrite
					? (conflictRemote?.revision ?? livePlan.revision)
					: draftBaseRevision;
				const res = await writer.write({ markdown, expectedRevision }, BACKGROUND_CONTEXT);
				return applyMutationOutcome(res, t("statusSaved"));
			} catch (err) {
				setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
				return null;
			} finally {
				setBusy(false);
			}
		},
		[applyMutationOutcome, busy, conflictRemote?.revision, draft, draftBaseRevision, livePlan.revision, t, writer],
	);

	const handleToggleItem = useCallback(
		async (itemIndex: number) => {
			if (!writer || busy || editing) return;
			setBusy(true);
			try {
				const res = await writer.toggle(
					{ index: itemIndex, expectedRevision: livePlan.revision },
					BACKGROUND_CONTEXT,
				);
				applyMutationOutcome(res, `v${res.ok ? res.plan.revision : livePlan.revision}`);
			} catch (err) {
				setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
			} finally {
				setBusy(false);
			}
		},
		[applyMutationOutcome, busy, editing, livePlan.revision, writer],
	);

	const handleReset = async (ctx: Context) => {
		if (!writer || busy || resetRevision === null) return;
		if (resetRevision !== livePlan.revision) throw new Error(t("resetConflict"));
		setBusy(true);
		try {
			const res = await writer.reset({ expectedRevision: resetRevision }, ctx);
			if (ctx.abortSignal?.aborted) return;
			if (!res.ok) throw new Error(t("resetConflict"));
			applyMutationOutcome(res, t("statusReset"));
		} finally {
			setBusy(false);
		}
	};

	const handleSubmitToModel = useCallback(async () => {
		if (!writer || busy) return;
		const markdownCandidate = editing ? (draft ?? "") : livePlan.markdown;
		if (!markdownCandidate.trim()) {
			setStatus({ text: t("statusEmptyError"), kind: "error" });
			return;
		}
		setBusy(true);
		try {
			const res = await writer.submit(
				{
					conversation,
					...(editing ? { markdown: markdownCandidate, expectedRevision: draftBaseRevision } : {}),
					requestId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				},
				BACKGROUND_CONTEXT,
			);
			applyMutationOutcome(res, t("statusSubmitted"));
		} catch (err) {
			setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
		} finally {
			setBusy(false);
		}
	}, [applyMutationOutcome, busy, conversation, draft, draftBaseRevision, editing, livePlan.markdown, t, writer]);

	const statusLabelFor = (s: PlanItemStatus): string =>
		s === "completed" ? t("statusCompleted") : s === "in_progress" ? t("statusInProgress") : t("statusPending");

	const statusClass =
		status.kind === "warning"
			? `${styles.statusInline} ${styles.statusInlineWarning}`
			: status.kind === "error"
				? `${styles.statusInline} ${styles.statusInlineError}`
				: status.kind === "ok"
					? `${styles.statusInline} ${styles.statusInlineOk}`
					: styles.statusInline;

	return (
		<section
			aria-label={t("paneTitle")}
			className={styles.view}
			data-plan-editing={editing ? "" : undefined}
			data-plan-pane="ready"
		>
			<header className={styles.bar}>
				<div className={styles.metaCluster}>
					<div className={styles.progress} data-plan-percent={summary.percent} data-plan-progress="">
						<progress
							aria-description={t("progressCount", summary.completed, summary.total)}
							aria-label={t("progressLabel")}
							className={styles.progressBar}
							max={Math.max(summary.total, 1)}
							value={summary.completed}
						/>
						<span aria-hidden="true" className={styles.progressText} data-plan-progress-text="">
							{t("progressText", summary.completed, summary.total, summary.percent)}
						</span>
					</div>
					<output className={statusClass} data-plan-footer="" data-plan-revision="">
						{status.text}
					</output>
				</div>

				{canWrite ? (
					<div className={styles.headTools} data-plan-toolbar="">
						{editing ? (
							<>
								<span data-plan-cancel="" style={{ display: "contents" }}>
									<Button
										className={styles.quiet}
										density="compact"
										disabled={busy}
										hierarchy="tertiary"
										onClick={cancelEditing}
									>
										{t("cancelButton")}
									</Button>
								</span>
								{conflictRemote ? (
									<span data-plan-overwrite="" style={{ display: "contents" }}>
										<Button
											density="compact"
											disabled={busy}
											hierarchy="secondary"
											onClick={() => void saveDraft(true)}
										>
											{t("overwriteButton")}
										</Button>
									</span>
								) : null}
								<span data-plan-save="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} onClick={() => void saveDraft(false)}>
										{t("doneButton")}
									</Button>
								</span>
							</>
						) : (
							<>
								<span data-plan-reset="" style={{ display: "contents" }}>
									<Button
										aria-haspopup="dialog"
										className={styles.quiet}
										density="compact"
										disabled={busy}
										hierarchy="tertiary"
										onClick={() => setResetRevision(livePlan.revision)}
										type="button"
									>
										{t("resetButton")}
									</Button>
								</span>
								<span data-plan-edit="" style={{ display: "contents" }}>
									<Button
										className={styles.quiet}
										density="compact"
										disabled={busy}
										hierarchy="tertiary"
										onClick={startEditing}
									>
										{t("editButton")}
									</Button>
								</span>
								<span data-plan-submit="" style={{ display: "contents" }}>
									<Button
										density="compact"
										disabled={busy || conflictRemote !== null}
										hierarchy="secondary"
										onClick={() => void handleSubmitToModel()}
									>
										{t("sendButton")}
									</Button>
								</span>
							</>
						)}
					</div>
				) : null}
			</header>

			{conflictRemote ? (
				<div className={styles.conflictBanner} data-plan-conflict="" role="alert">
					{t("statusConflict")} (v{draftBaseRevision} → v{conflictRemote.revision})
				</div>
			) : null}

			{editing ? (
				<PlanSource
					className={styles.source}
					initialMarkdown={draft}
					label={t("markdownLabel")}
					onChange={setDraft}
					onSave={(markdown) => void saveDraft(false, markdown)}
					writable={canWrite && !busy}
				/>
			) : (
				<div className={styles.scrollBody}>
					{!canWrite ? (
						<div data-plan-readonly="">
							<RowNote>{t("readOnlyNotice")}</RowNote>
						</div>
					) : null}

					<div className={styles.readingMeasure}>
						{parsed.explanation ? (
							<blockquote className={styles.quote} data-plan-explanation="">
								<Text>{parsed.explanation}</Text>
							</blockquote>
						) : null}

						{parsed.plan.length === 0 ? (
							<p className={styles.empty} data-plan-empty="">
								{t("emptyItems")}
							</p>
						) : (
							<ol className={styles.list} data-plan-items="">
								{parsed.plan.map((item, idx) => {
									const itemClass =
										item.status === "in_progress"
											? `${styles.item} ${styles.itemInProgress}`
											: item.status === "completed"
												? `${styles.item} ${styles.itemCompleted}`
												: styles.item;
									const iconClass =
										item.status === "completed"
											? `${styles.statusBtn} ${styles.iconCompleted}`
											: item.status === "in_progress"
												? `${styles.statusBtn} ${styles.iconInProgress}`
												: `${styles.statusBtn} ${styles.iconPending}`;

									return (
										<li
											className={itemClass}
											data-plan-item={idx}
											data-plan-status={item.status}
											key={`${idx}-${item.step}`}
										>
											<button
												aria-label={`${statusLabelFor(item.status)}: ${item.step}`}
												className={iconClass}
												data-plan-toggle={idx}
												disabled={!canWrite || busy}
												onClick={() => void handleToggleItem(idx)}
												title={statusLabelFor(item.status)}
												type="button"
											>
												<PlanStatusGlyph status={item.status} />
											</button>
											<span
												className={
													item.status === "completed"
														? `${styles.stepText} ${styles.stepTextCompleted}`
														: styles.stepText
												}
											>
												{item.step}
											</span>
										</li>
									);
								})}
							</ol>
						)}
					</div>
				</div>
			)}
			{canWrite && !editing && resetRevision !== null ? (
				<ConfirmSheet
					act={t("confirmResetButton")}
					onClose={() => setResetRevision(null)}
					onConfirm={handleReset}
					text={t("resetConsequence")}
					title={t("resetQuestion")}
				/>
			) : null}
		</section>
	);
}
