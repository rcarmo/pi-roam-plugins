import { Button } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type Held, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { CompactMarkdown } from "../../shared/compact-markdown/compact-markdown.tsx";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import {
	DIFF_BYTES,
	DIFF_LINES,
	type DiffTarget,
	type ItemDetails,
	type Selection,
	type TrackerV2,
} from "./contract.ts";
import { DiffText } from "./diff-text.tsx";
import { messages } from "./messages.ts";
import styles from "./tracker.module.css";

export type TrackerClient = Held<typeof TrackerV2, readonly ["snapshot"]>["plain"];

type Read<T> = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; value: T };
// Mounted only for the open disclosure. A changed target unmounts it, aborts the
// RPC, and cannot paint a late answer into a different item or instance.
function useSelectedRead<T>(request: (context: Context) => Promise<T>): Read<T> {
	const [read, setRead] = useState<Read<T>>({ kind: "loading" });
	useEffect(() => {
		const controller = new AbortController();
		setRead({ kind: "loading" });
		// A disclosure can be mounted and immediately cleaned up by React before
		// it is shown. Do not start a read for that discarded effect.
		queueMicrotask(() => {
			if (controller.signal.aborted) return;
			void request(withAbortSignal(controller.signal, BACKGROUND_CONTEXT)).then(
				(value) => {
					if (!controller.signal.aborted) setRead({ kind: "ready", value });
				},
				() => {
					if (!controller.signal.aborted) setRead({ kind: "failed" });
				},
			);
		});
		return () => controller.abort();
	}, [request]);
	return read;
}

const date = (value: number) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Section<T>({
	label,
	data,
	intro,
	children,
}: {
	label: string;
	data: { rows: T[]; total?: number | undefined } | undefined;
	intro?: ReactNode;
	children: ReactNode;
}) {
	const { t } = useMessages(messages);
	const count = data?.rows.length ?? 0;
	return (
		<section className={styles.detailSection}>
			<h4>{label}</h4>
			{intro}
			{!data ? (
				<RowNote>{t("sectionUnavailable")}</RowNote>
			) : count ? (
				<>
					{data.total !== count && (
						<small>
							{data.total === undefined ? t("pageCount", count) : t("subsetCount", count, data.total)}
						</small>
					)}
					{children}
				</>
			) : (
				<RowNote>{data.total ? t("subsetCount", 0, data.total) : t("noEntries")}</RowNote>
			)}
		</section>
	);
}

function Branch({ branch }: { branch: NonNullable<NonNullable<ItemDetails["pull"]>["head"]> }) {
	return (
		<>
			{[branch.repo, branch.ref].filter(Boolean).join(" · ")}
			{branch.sha && (
				<>
					{" "}
					<code title={branch.sha}>{branch.sha.slice(0, 10)}</code>
				</>
			)}
		</>
	);
}

const reviewLabels = new Map([
	["APPROVED", "approved"],
	["REQUEST_CHANGES", "changesRequested"],
	["CHANGES_REQUESTED", "changesRequested"],
	["COMMENT", "reviewComment"],
	["COMMENTED", "reviewComment"],
	["PENDING", "pendingReview"],
] as const);
const fileLabels = new Map([
	["added", "added"],
	["modified", "modified"],
	["removed", "deleted"],
	["deleted", "deleted"],
	["renamed", "renamed"],
] as const);

export function ItemInspector({
	client,
	binding,
	repo,
	number,
	pr,
	id,
}: Selection & { client: TrackerClient; id: string }) {
	const { t } = useMessages(messages);
	const request = useCallback(
		(ctx: Context) => client.details({ binding, repo, number, pr }, ctx),
		[client, binding, repo, number, pr],
	);
	const read = useSelectedRead(request);
	const diffId = useId();
	const [diff, setDiff] = useState(false);
	const label = t("detailsLabel", repo, t(pr ? "pr" : "issue"), number);
	return (
		<section className={styles.inspector} id={id} aria-label={label} data-selectable="">
			{read.kind === "loading" ? (
				<LoadingStatus label={t("loadingDetails")} />
			) : read.kind === "failed" ? (
				<ErrorLine text={t("detailsFailed")} />
			) : (
				<>
					<section className={styles.detailSection}>
						<h4>{t("repoDescription")}</h4>
						{read.value.description ? (
							<CompactMarkdown text={read.value.description} />
						) : (
							<RowNote>{t("noDescription")}</RowNote>
						)}
					</section>
					{pr && (
						<>
							<PullChanges details={read.value} />
							<div>
								<Button
									density="compact"
									hierarchy="secondary"
									aria-expanded={diff}
									aria-controls={diff ? diffId : undefined}
									onClick={() => setDiff(!diff)}
								>
									{t(diff ? "hideDiff" : "viewDiff")}
								</Button>
							</div>
							{diff && <DiffPreview client={client} binding={binding} repo={repo} pull={number} id={diffId} />}
						</>
					)}
					<Section label={t("conversationComments")} data={read.value.comments}>
						<ol className={styles.detailList}>
							{read.value.comments?.rows.map(({ id, author, at, body }) => (
								<li key={id}>
									<small>
										{author && `${author} · `}
										<time dateTime={new Date(at).toISOString()}>{date(at)}</time>
									</small>
									<CompactMarkdown text={body} />
								</li>
							))}
						</ol>
					</Section>
					{pr && (
						<Section label={t("reviews")} data={read.value.reviews}>
							<ul className={styles.detailList}>
								{read.value.reviews?.rows.map(({ id, author, at, state, comments, dismissed }) => {
									const known = reviewLabels.get(
										state.toUpperCase() as Parameters<typeof reviewLabels.get>[0],
									);
									return (
										<li key={id}>
											{author && `${author} · `}
											{dismissed ? t("dismissed") : known ? t(known) : state}
											{comments !== undefined && <small> · {t("reviewComments", comments)}</small>}
											{at !== undefined && (
												<small>
													{" "}
													· <time dateTime={new Date(at).toISOString()}>{date(at)}</time>
												</small>
											)}
										</li>
									);
								})}
							</ul>
						</Section>
					)}
				</>
			)}
		</section>
	);
}

function PullChanges({ details }: { details: ItemDetails }) {
	const { t } = useMessages(messages);
	const { pull, files } = details;
	return (
		<>
			{pull && (pull.base || pull.head || pull.mergeBase) && (
				<dl className={styles.refs}>
					{pull.base && (
						<>
							<dt>{t("baseRef")}</dt>
							<dd>
								<Branch branch={pull.base} />
							</dd>
						</>
					)}
					{pull.head && (
						<>
							<dt>{t("headRef")}</dt>
							<dd>
								<Branch branch={pull.head} />
							</dd>
						</>
					)}
					{pull.mergeBase && (
						<>
							<dt>{t("mergeBase")}</dt>
							<dd>
								<code title={pull.mergeBase}>{pull.mergeBase.slice(0, 10)}</code>
							</dd>
						</>
					)}
				</dl>
			)}
			<Section
				label={t("changedFiles")}
				data={files}
				intro={
					pull &&
					(pull.files !== undefined || pull.additions !== undefined || pull.deletions !== undefined) && (
						<small className={styles.fileTotals}>
							{pull.files !== undefined && <span>{t("fileCount", pull.files)}</span>}
							<LineCounts additions={pull.additions} deletions={pull.deletions} />
						</small>
					)
				}
			>
				<ul className={styles.detailList}>
					{files?.rows.map(({ name, status, additions, deletions }, index) => {
						const known = fileLabels.get(status as Parameters<typeof fileLabels.get>[0]);
						return (
							<li key={`${index}:${name}`} className={styles.file}>
								<code>{name}</code>
								<small className={styles.fileMeta}>
									{status && <span>{known ? t(known) : status}</span>}
									<LineCounts additions={additions} deletions={deletions} />
								</small>
							</li>
						);
					})}
				</ul>
			</Section>
		</>
	);
}

function LineCounts({ additions, deletions }: { additions?: number | undefined; deletions?: number | undefined }) {
	const { t } = useMessages(messages);
	return (
		<>
			{additions !== undefined && <span>{t("additions", additions)}</span>}
			{deletions !== undefined && <span>{t("deletions", deletions)}</span>}
		</>
	);
}

export function DiffPreview({
	client,
	binding,
	repo,
	id,
	...target
}: DiffTarget & { client: TrackerClient; id: string }) {
	const { t } = useMessages(messages);
	const pull = "pull" in target ? target.pull : undefined;
	const commit = "commit" in target ? target.commit : undefined;
	const request = useCallback(
		(ctx: Context) =>
			client.diff(pull !== undefined ? { binding, repo, pull } : { binding, repo, commit: commit! }, ctx),
		[client, binding, repo, pull, commit],
	);
	const read = useSelectedRead(request);
	return (
		<section id={id} className={styles.diff} aria-label={t("readOnlyDiff")}>
			{read.kind === "loading" ? (
				<LoadingStatus label={t("loadingDiff")} />
			) : read.kind === "failed" ? (
				<ErrorLine text={t("diffFailed", DIFF_BYTES / 1024, DIFF_LINES)} />
			) : read.value ? (
				// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users must be able to scroll the read-only code viewport.
				<section aria-label={t("diffCode")} tabIndex={0} data-selectable="" className={styles.diffCode}>
					<DiffText raw={read.value} />
				</section>
			) : (
				<RowNote>{t("emptyDiff")}</RowNote>
			)}
		</section>
	);
}
