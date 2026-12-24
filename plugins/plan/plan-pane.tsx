// Session Plan checklist side-pane (`~side/rcarmo.plan.pane`) for `rcarmo.plan`.
// Provides completion progress meter, custom 3-state SVG status glyphs (`completed`, `in_progress`, `pending`),
// 1-click interactive status toggling, raw Markdown editing with optimistic revision conflict protection
// (preserving local drafts on conflict), and a `Submit to model` continuation action.

import { Button } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Access, ErrorLine, NotAvailable, RowNote, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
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

const PLAN_STATE_READ = ["plan"] as const;
const timeFmt = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
});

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
			<div className={styles.pane} data-plan-pane="loading">
				<div className={styles.body}>
					<RowNote>{t("loading")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "unavailable") {
		return (
			<div className={styles.pane} data-plan-pane="unavailable">
				<div className={styles.body}>
					<NotAvailable />
					<RowNote>{hold.why ?? t("unavailable")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.pane} data-plan-pane="failed">
				<div className={styles.body}>
					<ErrorLine text={hold.error} />
				</div>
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

	// Local Markdown draft + pinned revision from when editing started.
	const [draft, setDraft] = useState<string | null>(null);
	const [draftBaseRevision, setDraftBaseRevision] = useState<number>(livePlan.revision);
	const [conflictRemote, setConflictRemote] = useState<StructuredSessionPlan | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirmingReset, setConfirmingReset] = useState(false);
	const [status, setStatus] = useState<{ text: string; kind: PlanStatusKind }>(() => ({
		text: livePlan.adopted ? t("statusLoaded") : t("statusDefault"),
		kind: "info",
	}));

	const editing = draft !== null;
	const prevRevisionRef = useRef(livePlan.revision);

	// Detect background remote changes while editing (never overwrite local `draft`!).
	useEffect(() => {
		if (livePlan.revision === prevRevisionRef.current) return;
		prevRevisionRef.current = livePlan.revision;
		setConfirmingReset(false);
		if (editing && draft !== livePlan.markdown && livePlan.revision !== draftBaseRevision) {
			setConflictRemote(livePlan);
			setStatus({ text: t("statusConflict"), kind: "warning" });
		} else if (!editing) {
			setStatus({
				text: livePlan.adopted ? `${t("statusLoaded")} · v${livePlan.revision}` : t("statusDefault"),
				kind: "info",
			});
		}
	}, [draft, draftBaseRevision, editing, livePlan, t]);

	const parsed = useMemo(() => parsePlanMarkdown(livePlan.markdown), [livePlan.markdown]);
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
			setConfirmingReset(false);
			setStatus({ text: okText, kind: "ok" });
			return result.plan;
		},
		[t],
	);

	const startEditing = useCallback(() => {
		setDraft(livePlan.markdown);
		setDraftBaseRevision(livePlan.revision);
		setConflictRemote(null);
		setConfirmingReset(false);
	}, [livePlan.markdown, livePlan.revision]);

	const cancelEditing = useCallback(() => {
		setDraft(null);
		setConflictRemote(null);
		setStatus({ text: t("statusDiscarded"), kind: "info" });
	}, [t]);

	const saveDraft = useCallback(
		async (forceOverwrite = false): Promise<StructuredSessionPlan | null> => {
			if (!writer || draft === null) return null;
			setBusy(true);
			try {
				const expectedRevision = forceOverwrite
					? (conflictRemote?.revision ?? livePlan.revision)
					: draftBaseRevision;
				const res = await writer.write({ markdown: draft, expectedRevision }, BACKGROUND_CONTEXT);
				return applyMutationOutcome(res, t("statusSaved"));
			} catch (err) {
				setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
				return null;
			} finally {
				setBusy(false);
			}
		},
		[applyMutationOutcome, conflictRemote?.revision, draft, draftBaseRevision, livePlan.revision, t, writer],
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
				applyMutationOutcome(res, t("statusSaved"));
			} catch (err) {
				setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
			} finally {
				setBusy(false);
			}
		},
		[applyMutationOutcome, busy, editing, livePlan.revision, t, writer],
	);

	const handleReset = useCallback(async () => {
		if (!writer || busy) return;
		if (!confirmingReset) {
			setConfirmingReset(true);
			return;
		}
		setBusy(true);
		try {
			const res = await writer.reset({}, BACKGROUND_CONTEXT);
			applyMutationOutcome(res, t("statusReset"));
		} catch (err) {
			setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
		} finally {
			setBusy(false);
		}
	}, [applyMutationOutcome, busy, confirmingReset, t, writer]);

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

	const handleEditorKeyDown = useCallback(
		(e: KeyboardEvent<HTMLTextAreaElement>) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
				e.preventDefault();
				void saveDraft(false);
			}
		},
		[saveDraft],
	);

	const statusLabelFor = (s: PlanItemStatus): string =>
		s === "completed" ? t("statusCompleted") : s === "in_progress" ? t("statusInProgress") : t("statusPending");

	const footerTone =
		status.kind === "warning"
			? `${styles.footer} ${styles.footerWarning}`
			: status.kind === "error"
				? `${styles.footer} ${styles.footerError}`
				: status.kind === "ok"
					? `${styles.footer} ${styles.footerOk}`
					: styles.footer;

	return (
		<section aria-label={t("paneTitle")} className={styles.pane} data-plan-pane="ready">
			<header className={styles.header}>
				<div className={styles.titleGroup}>
					<h2 className={styles.title}>{t("paneTitle")}</h2>
					<span className={styles.revisionBadge} data-plan-revision="">
						{livePlan.adopted ? `v${livePlan.revision}` : "default"}
					</span>
				</div>

				<div className={styles.progress} data-plan-percent={summary.percent} data-plan-progress="">
					<meter
						aria-label={t("progressLabel")}
						max={100}
						min={0}
						style={{ display: "none" }}
						value={summary.percent}
					/>
					<span className={styles.progressTrack}>
						<span className={styles.progressFill} style={{ inlineSize: `${summary.percent}%` }} />
					</span>
					<span className={styles.progressText} data-plan-progress-text="">
						{summary.completed}/{summary.total} · {summary.percent}%
					</span>
				</div>
			</header>

			{conflictRemote ? (
				<div className={styles.conflictBanner} data-plan-conflict="" role="alert">
					{t("statusConflict")} (v{draftBaseRevision} → v{conflictRemote.revision})
				</div>
			) : null}

			<div className={styles.body}>
				{!canWrite ? (
					<div data-plan-readonly="">
						<RowNote>{t("readOnlyNotice")}</RowNote>
					</div>
				) : null}

				{editing ? (
					<textarea
						aria-label={t("markdownLabel")}
						className={styles.editor}
						data-plan-editor=""
						disabled={busy}
						onChange={(e) => setDraft(e.currentTarget.value)}
						onKeyDown={handleEditorKeyDown}
						spellCheck={false}
						value={draft}
					/>
				) : (
					<>
						{parsed.explanation ? (
							<blockquote className={styles.explanation} data-plan-explanation="">
								{parsed.explanation}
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
					</>
				)}
			</div>

			{canWrite ? (
				<div className={styles.toolbar} data-plan-toolbar="">
					{editing ? (
						<>
							<span data-plan-save="" style={{ display: "contents" }}>
								<Button
									density="compact"
									disabled={busy}
									hierarchy="primary"
									onClick={() => void saveDraft(false)}
								>
									{t("saveButton")}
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
							<span data-plan-cancel="" style={{ display: "contents" }}>
								<Button density="compact" disabled={busy} hierarchy="secondary" onClick={cancelEditing}>
									{t("cancelButton")}
								</Button>
							</span>
						</>
					) : (
						<>
							<span data-plan-edit="" style={{ display: "contents" }}>
								<Button density="compact" disabled={busy} hierarchy="secondary" onClick={startEditing}>
									{t("editButton")}
								</Button>
							</span>
							<span data-plan-reset="" style={{ display: "contents" }}>
								<Button
									density="compact"
									disabled={busy}
									hierarchy="tertiary"
									onClick={() => void handleReset()}
								>
									{confirmingReset ? t("confirmResetButton") : t("resetButton")}
								</Button>
							</span>
						</>
					)}

					<span className={styles.spacer} />

					<span data-plan-submit="" style={{ display: "contents" }}>
						<Button
							density="compact"
							disabled={!canWrite || busy || conflictRemote !== null}
							hierarchy="primary"
							onClick={() => void handleSubmitToModel()}
						>
							{t("submitButton")}
						</Button>
					</span>
				</div>
			) : null}

			<output className={footerTone} data-plan-footer="">
				<span>{status.text}</span>
				{livePlan.updatedAt && !editing ? <span>{timeFmt.format(new Date(livePlan.updatedAt))}</span> : null}
			</output>
		</section>
	);
}
