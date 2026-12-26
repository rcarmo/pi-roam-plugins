// Session Plan checklist side-pane (`~side/rcarmo.plan.pane`) for `rcarmo.plan`.
// Uses a local Markdown draft and adheres to Elanor's side-pane bar and button hierarchy.

import { Button, Text } from "@earendil-works/elanor-react";
import { type Context, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Access,
	ConfirmSheet,
	ErrorLine,
	NotAvailable,
	RowNote,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useMemo, useState } from "react";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import {
	type PlanItemStatus,
	type PlanMutationResult,
	parsePlanMarkdown,
	SessionPlan,
	type StructuredSessionPlan,
	summarisePlan,
} from "./contract.ts";
import { PlanPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import styles from "./plan.module.css";
import { PlanSource } from "./plan-source.tsx";

const PLAN_STATE_READ = ["plan"] as const;

type Draft = {
	readonly base: StructuredSessionPlan;
	readonly markdown: string;
};

type Confirmation = {
	readonly kind: "reset" | "overwrite";
	readonly plan: StructuredSessionPlan;
};

// A revision with the same base text or the same intended result needs no overwrite.
function hasDraftConflict(draft: Draft, current: StructuredSessionPlan, markdown = draft.markdown): boolean {
	return (
		current.revision !== draft.base.revision &&
		current.markdown !== draft.base.markdown &&
		current.markdown !== markdown
	);
}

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

	const action = useAction(writer);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [responsePlan, setResponsePlan] = useState<StructuredSessionPlan | null>(null);
	const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
	const [confirmPending, setConfirmPending] = useState(false);
	useLayoutEffect(() => {
		if (!canWrite) setConfirmation(null);
	}, [canWrite]);
	const [feedback, setFeedback] = useState<{ revision: number; text: string; kind: "ok" | "warning" | "info" }>();

	// An RPC result may arrive before its state update, or after a newer revision has already arrived.
	const currentPlan = responsePlan && responsePlan.revision > livePlan.revision ? responsePlan : livePlan;
	const editing = draft !== null;
	const busy = action.pending || confirmPending;
	// The Plan entry has one tab per area even with a conversation in its route.
	usePaneCloseProtection(
		PlanPane.part,
		livePlan.session,
		draft !== null && (busy || (draft.markdown !== draft.base.markdown && draft.markdown !== currentPlan.markdown)),
	);
	const draftConflict = draft !== null && hasDraftConflict(draft, currentPlan);
	const activeMarkdown = draft?.markdown ?? currentPlan.markdown;
	const canSendPlan = !busy && !draftConflict && activeMarkdown.trim() !== "";
	const parsed = useMemo(() => parsePlanMarkdown(activeMarkdown), [activeMarkdown]);
	const summary = useMemo(() => summarisePlan(parsed.plan), [parsed.plan]);

	function applyMutationOutcome(result: PlanMutationResult, success: string) {
		const snapshot = result.ok ? result.plan : result.current;
		setResponsePlan((previous) => (previous && previous.revision > snapshot.revision ? previous : snapshot));
		if (result.ok) setDraft(null);
		setFeedback({
			revision: snapshot.revision,
			text: result.ok ? success : t("statusConflict"),
			kind: result.ok ? "ok" : "warning",
		});
	}

	function startEditing() {
		if (busy || !writer) return;
		setDraft({ base: currentPlan, markdown: currentPlan.markdown });
		setFeedback(undefined);
	}

	function cancelEditing() {
		if (busy) return;
		setDraft(null);
		setFeedback({ revision: currentPlan.revision, text: t("statusDiscarded"), kind: "info" });
	}

	function saveDraft(markdown: string) {
		if (!writer || busy || confirmation || !draft || hasDraftConflict(draft, currentPlan, markdown)) return;
		void action.run(async (ctx) => {
			if (markdown === currentPlan.markdown && currentPlan.adopted) {
				setDraft(null);
				return;
			}
			const result = await writer.write({ markdown, expectedRevision: currentPlan.revision }, ctx);
			applyMutationOutcome(result, t("statusSaved"));
		});
	}

	function handleToggleItem(index: number) {
		if (!writer || busy || confirmation || editing) return;
		void action.run(async (ctx) => {
			const result = await writer.toggle({ index, expectedRevision: currentPlan.revision }, ctx);
			applyMutationOutcome(result, result.ok ? `v${result.plan.revision}` : "");
		});
	}

	async function handleConfirm(ctx: Context) {
		if (!writer || action.pending || !confirmation) return;
		const { kind, plan } = confirmation;
		const { revision } = plan;
		const conflictMessage = t(kind === "reset" ? "resetConflict" : "overwriteConflict");
		if (revision !== currentPlan.revision || (kind === "overwrite" && !draft)) throw new Error(conflictMessage);
		setConfirmPending(true);
		try {
			const result =
				kind === "reset"
					? await writer.reset({ expectedRevision: revision }, ctx)
					: await writer.write({ markdown: draft!.markdown, expectedRevision: revision }, ctx);
			if (ctx.abortSignal?.aborted) return;
			if (!result.ok) {
				setResponsePlan((previous) =>
					previous && previous.revision > result.current.revision ? previous : result.current,
				);
				throw new Error(conflictMessage);
			}
			applyMutationOutcome(result, t(kind === "reset" ? "statusReset" : "statusSaved"));
		} finally {
			setConfirmPending(false);
		}
	}

	function handleSubmitToModel() {
		if (!writer || confirmation || !canSendPlan) return;
		void action.run(async (ctx) => {
			const result = await writer.submit(
				{
					conversation,
					expectedRevision: currentPlan.revision,
					...(activeMarkdown !== currentPlan.markdown ? { markdown: activeMarkdown } : {}),
					requestId: uuidv7(),
				},
				ctx,
			);
			applyMutationOutcome(result, t("statusSubmitted"));
		});
	}

	const statusLabelFor = (s: PlanItemStatus): string =>
		s === "completed" ? t("statusCompleted") : s === "in_progress" ? t("statusInProgress") : t("statusPending");

	const status = feedback?.revision === currentPlan.revision ? feedback : undefined;
	const statusClass =
		status?.kind === "warning"
			? `${styles.statusInline} ${styles.statusInlineWarning}`
			: status?.kind === "ok"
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
						{status?.text ?? (currentPlan.adopted ? `v${currentPlan.revision}` : t("statusDefault"))}
					</output>
				</div>

				{canWrite || editing ? (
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
								{canWrite ? (
									<>
										{draftConflict ? (
											<span data-plan-overwrite="" style={{ display: "contents" }}>
												<Button
													aria-haspopup="dialog"
													density="compact"
													disabled={busy}
													hierarchy="secondary"
													onClick={() => setConfirmation({ kind: "overwrite", plan: currentPlan })}
												>
													{t("overwriteButton")}
												</Button>
											</span>
										) : null}
										<span data-plan-save="" style={{ display: "contents" }}>
											<Button
												density="compact"
												disabled={busy || draftConflict}
												onClick={() => saveDraft(draft.markdown)}
											>
												{t("doneButton")}
											</Button>
										</span>
									</>
								) : null}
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
										onClick={() => setConfirmation({ kind: "reset", plan: currentPlan })}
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
							</>
						)}
						{canWrite ? (
							<span data-plan-submit="" style={{ display: "contents" }}>
								<Button
									density="compact"
									disabled={!canSendPlan}
									hierarchy="secondary"
									onClick={handleSubmitToModel}
								>
									{t(editing ? "saveAndSendButton" : "sendButton")}
								</Button>
							</span>
						) : null}
					</div>
				) : null}
			</header>

			<ErrorLine text={action.error} />
			{!canWrite ? (
				<div data-plan-readonly="">
					<RowNote>{t("readOnlyNotice")}</RowNote>
				</div>
			) : null}
			{draftConflict ? (
				<div className={styles.conflictBanner} data-plan-conflict="" role="alert">
					{t("statusDraftConflict", draft.base.revision, currentPlan.revision)}
				</div>
			) : null}

			{editing ? (
				<PlanSource
					className={styles.source}
					initialMarkdown={draft.markdown}
					label={t("markdownLabel")}
					onChange={(markdown) => setDraft((previous) => previous && { ...previous, markdown })}
					onSave={saveDraft}
					writable={canWrite && !busy && confirmation === null}
				/>
			) : (
				<div className={styles.scrollBody}>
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
			{canWrite && confirmation ? (
				<ConfirmSheet
					act={t(confirmation.kind === "reset" ? "confirmResetButton" : "confirmOverwriteButton")}
					onClose={() => setConfirmation(null)}
					onConfirm={handleConfirm}
					text={
						confirmation.kind === "reset"
							? t("resetConsequence")
							: t("overwriteConsequence", confirmation.plan.revision)
					}
					title={t(confirmation.kind === "reset" ? "resetQuestion" : "overwriteQuestion")}
				>
					{confirmation.kind === "overwrite" ? (
						<details>
							<summary>{t("reviewSharedPlan", confirmation.plan.revision)}</summary>
							<pre className={styles.overwritePreview}>{confirmation.plan.markdown}</pre>
						</details>
					) : null}
				</ConfirmSheet>
			) : null}
		</section>
	);
}
