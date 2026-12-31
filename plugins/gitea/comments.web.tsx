import { Button } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	ConfirmSheet,
	ErrorLine,
	type Held,
	RowNote,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { usePaneCloseProtection } from "../../shared/pane-close/protection.ts";
import { type CommentOutcome, type CommentPreview, CommentReviews, type PendingComment } from "./comments-contract.ts";
import { GiteaPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import styles from "./tracker.module.css";

export const commentCloseKey = "comment-review";
const read = ["pending"] as const;
const outcomes = {
	posted: "commentPosted",
	refused: "commentRefused",
	uncertain: "commentUncertain",
	dismissed: "commentDismissed",
	expired: "commentExpired",
} as const;
const date = (value: string | number) =>
	new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function CommentReviewPane({ session }: { session: SessionId }) {
	const hold = useHeld(CommentReviews, { session }, read);
	if (hold.kind !== "ready") return null;
	return <CommentReviewList client={hold.held.plain} pending={hold.held.data.pending} />;
}

function CommentReviewList({
	client,
	pending,
}: {
	client: Held<typeof CommentReviews, typeof read>["plain"];
	pending: readonly PendingComment[];
}) {
	const { t } = useMessages(messages);
	const id = useId();
	const heading = useRef<HTMLHeadingElement>(null);
	const action = useAction();
	const [selected, setSelected] = useState<string>();
	const [review, setReview] = useState<{ id: string; preview: CommentPreview }>();
	const [posting, setPosting] = useState(false);
	const [outcome, setOutcome] = useState<CommentOutcome | "dismissed" | "expired">();
	const submitted = useRef(false);
	const current = useRef(pending);
	const previews = useRef<AbortController>(undefined);
	usePaneCloseProtection(GiteaPane.part, commentCloseKey, Boolean(review || posting));
	useLayoutEffect(() => {
		current.current = pending;
		if (review && !posting && !submitted.current && !pending.some((row) => row.id === review.id)) {
			setOutcome("expired");
			setReview(undefined);
		}
	}, [pending, review, posting]);
	useEffect(() => () => previews.current?.abort(), []);

	const focusFallback = () => {
		requestAnimationFrame(() => {
			const node = heading.current;
			if (node && node.ownerDocument.activeElement === node.ownerDocument.body) node.focus();
		});
	};
	const open = (proposal: string) => {
		if (action.pending || review) return;
		setOutcome(undefined);
		submitted.current = false;
		setSelected(proposal);
		const abort = new AbortController();
		previews.current?.abort();
		previews.current = abort;
		void action.run(async (ctx) => {
			try {
				const preview = await client.preview({ id: proposal }, withAbortSignal(abort.signal, ctx));
				if (abort.signal.aborted) return;
				if (!preview || !current.current.some((row) => row.id === proposal))
					throw new Error(t("commentUnavailable"));
				setReview({ id: proposal, preview });
			} finally {
				if (!abort.signal.aborted) setSelected(undefined);
			}
		});
	};
	const dismiss = async (proposal: string) => {
		try {
			setOutcome((await client.cancel({ id: proposal }, BACKGROUND_CONTEXT)) ? "dismissed" : "expired");
		} catch {
			setOutcome("refused");
		} finally {
			focusFallback();
		}
	};
	if (!pending.length && !review && !outcome && !action.error) return null;
	return (
		<section className={styles.group} aria-labelledby={id}>
			<div className={styles.heading}>
				<h2 id={id} tabIndex={-1} ref={heading}>
					{t("commentReviews")}
				</h2>
			</div>
			{pending.length > 0 && <RowNote>{t("commentPendingNote")}</RowNote>}
			{pending.map((row) => (
				<div key={row.id} className={styles.actions}>
					<span>{t("commentFrom", row.requester, date(row.expires))}</span>
					<Button
						aria-haspopup="dialog"
						disabled={action.pending || Boolean(review)}
						pending={selected === row.id}
						onClick={() => open(row.id)}
					>
						{t("commentReview")}
					</Button>
					<Button
						hierarchy="secondary"
						disabled={action.pending || Boolean(review)}
						onClick={() => void dismiss(row.id)}
					>
						{t("commentDismiss")}
					</Button>
				</div>
			))}
			<ErrorLine text={action.error} />
			{outcome && <output aria-live="polite">{t(outcomes[outcome])}</output>}
			{review && (
				<ConfirmSheet
					title={t("commentReviewTitle")}
					text={t("commentConsequence")}
					act={t("commentPost")}
					danger={false}
					onConfirm={async (ctx) => {
						if (submitted.current) return;
						submitted.current = true;
						setPosting(true);
						try {
							setOutcome(await client.approve({ ticket: review.preview.ticket }, ctx));
						} catch {
							setOutcome("uncertain");
						} finally {
							setPosting(false);
						}
					}}
					onClose={() => {
						setReview(undefined);
						if (!submitted.current && current.current.some((row) => row.id === review.id))
							void dismiss(review.id);
						focusFallback();
					}}
				>
					<dl className={styles.summary}>
						<dt>{t("commentRequester")}</dt>
						<dd>{review.preview.requester}</dd>
						<dt>{t("commentSession")}</dt>
						<dd>{review.preview.session}</dd>
						<dt>{t("origin")}</dt>
						<dd>{review.preview.origin}</dd>
						<dt>{t("account")}</dt>
						<dd>{review.preview.account}</dd>
						<dt>{t("repository")}</dt>
						<dd>{review.preview.repo}</dd>
						<dt>{t("commentVisibility")}</dt>
						<dd>{t(commentVisibility[review.preview.visibility])}</dd>
						<dt>
							{t(review.preview.pr ? "pr" : "issue")} #{review.preview.number}
						</dt>
						<dd>{review.preview.title}</dd>
						<dt>{t("browseState")}</dt>
						<dd>{t(commentStates[review.preview.state])}</dd>
						<dt>{t("commentUpdated")}</dt>
						<dd>{date(review.preview.updatedAt)}</dd>
						<dt>{t("commentExpires")}</dt>
						<dd>{date(review.preview.expires)}</dd>
					</dl>
					{/* biome-ignore lint/a11y/noNoninteractiveTabindex: long literal text must scroll with the keyboard. */}
					<section aria-label={t("commentBody")} className={styles.commentBody} tabIndex={0}>
						<pre data-selectable="">{review.preview.body}</pre>
					</section>
					{posting && <LoadingStatus label={t("commentPosting")} />}
				</ConfirmSheet>
			)}
		</section>
	);
}
const commentStates = {
	open: "stateOpen",
	closed: "stateClosed",
	draft: "stateDraft",
	merged: "stateMerged",
} as const;

const commentVisibility = {
	public: "commentReportedPublic",
	private: "visibilityPrivate",
	internal: "visibilityInternal",
	"private-internal": "commentPrivateInternal",
	unknown: "visibilityUnknown",
} as const;
