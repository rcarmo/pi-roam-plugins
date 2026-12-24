// Session Plan checklist side-pane (`~side/rcarmo.plan.pane`) for `rcarmo.plan`.
// Follows Pi Roam's native `markdown-documents` design language: top action bar with progress meter,
// flat borderless checklist rows (no item card bubbles), full-pane edge-to-edge Markdown editor with
// smart checklist `Enter` continuation + `Cmd/Ctrl+S` save + optimistic revision conflict protection,
// and `Submit to model` continuation.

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
const LIST_CONT_RE = /^(\s*[-*+]\s+\[[ xX-]\])\s*(.*)$/;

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

	const [draft, setDraft] = useState<string | null>(null);
	const [draftBaseRevision, setDraftBaseRevision] = useState<number>(livePlan.revision);
	const [conflictRemote, setConflictRemote] = useState<StructuredSessionPlan | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirmingReset, setConfirmingReset] = useState(false);
	const [status, setStatus] = useState<{ text: string; kind: PlanStatusKind }>(() => ({
		text: livePlan.adopted ? `v${livePlan.revision}` : t("statusDefault"),
		kind: "info",
	}));

	const editorRef = useRef<HTMLTextAreaElement | null>(null);
	const editing = draft !== null;
	const prevRevisionRef = useRef(livePlan.revision);

	useEffect(() => {
		if (editing) {
			editorRef.current?.focus();
		}
	}, [editing]);

	// Preserve local draft on remote concurrent updates without overwriting user typing.
	useEffect(() => {
		if (livePlan.revision === prevRevisionRef.current) return;
		prevRevisionRef.current = livePlan.revision;
		setConfirmingReset(false);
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
				applyMutationOutcome(res, `v${res.ok ? res.plan.revision : livePlan.revision}`);
			} catch (err) {
				setStatus({ text: err instanceof Error ? err.message : String(err), kind: "error" });
			} finally {
				setBusy(false);
			}
		},
		[applyMutationOutcome, busy, editing, livePlan.revision, writer],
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
			if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === "s" || e.key === "Enter")) {
				e.preventDefault();
				void saveDraft(false);
				return;
			}
			if (e.key === "Escape" && draft === livePlan.markdown && !conflictRemote) {
				e.preventDefault();
				cancelEditing();
				return;
			}
			// Smart Markdown checklist continuation on `Enter`: `- [ ] text` -> `\n- [ ] `, or empty `- [ ] ` -> plain newline.
			if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && draft !== null) {
				const el = e.currentTarget;
				const pos = el.selectionStart ?? draft.length;
				const end = el.selectionEnd ?? pos;
				if (pos !== end) return;
				const lineStart = draft.lastIndexOf("\n", pos - 1) + 1;
				const currentLine = draft.slice(lineStart, pos);
				const m = LIST_CONT_RE.exec(currentLine);
				if (!m) return;
				e.preventDefault();
				const itemText = m[2]!.trim();
				if (!itemText) {
					// Empty `- [ ] ` bullet: strip the empty bullet marker cleanly.
					const nextVal = `${draft.slice(0, lineStart)}${draft.slice(pos)}`;
					setDraft(nextVal);
					queueMicrotask(() => el.setSelectionRange(lineStart, lineStart));
					return;
				}
				const indent = /^(\s*)/.exec(currentLine)?.[1] ?? "";
				const insert = `\n${indent}- [ ] `;
				const nextVal = `${draft.slice(0, pos)}${insert}${draft.slice(pos)}`;
				const nextPos = pos + insert.length;
				setDraft(nextVal);
				queueMicrotask(() => el.setSelectionRange(nextPos, nextPos));
			}
		},
		[cancelEditing, conflictRemote, draft, livePlan.markdown, saveDraft],
	);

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

	const draftLineCount = editing ? draft.split("\n").length : 0;

	return (
		<section aria-label={t("paneTitle")} className={styles.pane} data-plan-pane="ready">
			<header className={styles.topBar}>
				<div className={styles.metaCluster}>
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
					<output className={statusClass} data-plan-footer="" data-plan-revision="">
						{status.text}
					</output>
				</div>

				{canWrite ? (
					<div className={styles.barActions} data-plan-toolbar="">
						{editing ? (
							<>
								<span data-plan-cancel="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} hierarchy="tertiary" onClick={cancelEditing}>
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
									<Button
										density="compact"
										disabled={busy}
										hierarchy="primary"
										onClick={() => void saveDraft(false)}
									>
										{t("saveButton")}
									</Button>
								</span>
							</>
						) : (
							<>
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
								<span data-plan-edit="" style={{ display: "contents" }}>
									<Button density="compact" disabled={busy} hierarchy="secondary" onClick={startEditing}>
										{t("editButton")}
									</Button>
								</span>
								<span data-plan-submit="" style={{ display: "contents" }}>
									<Button
										density="compact"
										disabled={busy || conflictRemote !== null}
										hierarchy="primary"
										onClick={() => void handleSubmitToModel()}
									>
										{t("submitButton")}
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
				<div className={styles.bodyEditing}>
					<textarea
						aria-label={t("markdownLabel")}
						className={styles.editor}
						data-plan-editor=""
						disabled={busy}
						onChange={(e) => setDraft(e.currentTarget.value)}
						onKeyDown={handleEditorKeyDown}
						placeholder="- [ ] First step&#10;- [-] Active step&#10;- [x] Completed step"
						ref={editorRef}
						spellCheck={false}
						value={draft}
					/>
					<div className={styles.editorHintBar}>
						<span>
							<code>[ ]</code> pending · <code>[-]</code> in progress (max 1) · <code>[x]</code> completed
						</span>
						<span>
							{draftLineCount} {draftLineCount === 1 ? "line" : "lines"} · Ctrl/Cmd+S to save
						</span>
					</div>
				</div>
			) : (
				<div className={styles.body}>
					{!canWrite ? (
						<div data-plan-readonly="">
							<RowNote>{t("readOnlyNotice")}</RowNote>
						</div>
					) : null}

					<div className={styles.readingMeasure}>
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
					</div>
				</div>
			)}
		</section>
	);
}
