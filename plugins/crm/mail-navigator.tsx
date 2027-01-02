import { Button, Field, Input, Stack } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { CheckRow, ErrorLine, PickRow, RowList, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import type { MailHeader, MailSearchInput, MailSearchPage, MailThreadPage } from "./mail-browse-contract.ts";
import { MailMessage } from "./mail-message.tsx";
import { MailPager } from "./mail-pager.tsx";
import { type ArchiveRead, useMailRequest } from "./mail-request.ts";
import { messages } from "./messages.ts";
import styles from "./web.module.css";

export type BrowseHeader = Static<typeof MailHeader>;
export type OpenThread = (header: BrowseHeader, trigger: HTMLButtonElement) => void;
type Search = Static<typeof MailSearchInput>;
type ResultPage = Static<typeof MailSearchPage>;
type ThreadPage = Static<typeof MailThreadPage>;
type Cursor = NonNullable<Search["cursor"]>;

export function MailHeaderLine({ header }: { readonly header: BrowseHeader }) {
	const { t } = useMessages(messages);
	const from =
		header.fromName && header.from && header.from !== header.fromName
			? `${header.fromName} <${header.from}>`
			: header.fromName || header.from || t("mailUnknownSender");
	return (
		<span className={styles.mailMeta} dir="auto">
			{from} · {header.date || t("mailUndated")} ·{" "}
			{t(
				header.direction === "in"
					? "mailIncoming"
					: header.direction === "out"
						? "mailOutgoing"
						: "mailUnknownDirection",
			)}
			{header.hasAttachments && (
				<>
					{" "}
					· <span data-crm-has-attachments="">{t("mailHasAttachments")}</span>
				</>
			)}
		</span>
	);
}

export function MailTitle({
	header,
	open,
	selected,
	snippet,
}: {
	readonly header: BrowseHeader;
	readonly open: OpenThread;
	readonly selected?: boolean;
	readonly snippet?: string;
}) {
	const { t } = useMessages(messages);
	return (
		<li className={styles.mailRow} data-crm-mail-row="">
			<Button
				hierarchy="secondary"
				density="compact"
				className={styles.mailTitle}
				data-crm-mail-title=""
				aria-pressed={selected}
				onClick={(event) => open(header, event.currentTarget)}
			>
				<bdi>{header.subject || t("navigatorNoSubject")}</bdi>
			</Button>
			<MailHeaderLine header={header} />
			{snippet && (
				<span className={styles.mailMeta} dir="auto">
					{snippet}
				</span>
			)}
		</li>
	);
}

export function MailBrowseList({
	read,
	open,
	resetThread,
}: {
	readonly read: ArchiveRead;
	readonly open: OpenThread;
	readonly resetThread: () => void;
}) {
	const { t } = useMessages(messages);
	const request = useMailRequest(read);
	const [query, setQuery] = useState("");
	const [field, setField] = useState<Search["field"]>("all");
	const [includeBulk, setIncludeBulk] = useState(false);
	const [result, setResult] = useState<ResultPage>();
	const [active, setActive] = useState<Search>({ query: "", field: "all", includeBulk: true });
	const [cursors, setCursors] = useState<(Cursor | undefined)[]>([]);
	const pending = request.status === "pending";

	function load(options: Search, history: (Cursor | undefined)[]) {
		void request.run(
			(ctx) => read.browseMessages(options, ctx),
			(answer) => {
				setResult(answer);
				setActive(options);
				setCursors(history);
			},
		);
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: only the initial mount reads recent mail.
	useEffect(() => load(active, []), []);
	return (
		<Stack gap="small" align="stretch">
			<form
				className={styles.mailForm}
				onSubmit={(event) => {
					event.preventDefault();
					resetThread();
					setResult(undefined);
					load({ query: query.trim(), field, includeBulk: includeBulk || !query.trim() }, []);
				}}
			>
				<Field.Root>
					<Field.Label>{t("mailQuery")}</Field.Label>
					<Input data-crm-mail-search="" value={query} onValueChange={setQuery} maxLength={512} />
				</Field.Root>
				<RowList>
					<PickRow<Search["field"]>
						label={t("mailField")}
						value={field}
						onPick={setField}
						options={[
							{ value: "all", label: t("mailAll") },
							{ value: "subject", label: t("mailSubject") },
							{ value: "body", label: t("mailBody") },
							{ value: "participants", label: t("mailParticipants") },
						]}
					/>
					<CheckRow label={t("mailBulk")} checked={includeBulk} onChange={setIncludeBulk} />
				</RowList>
				<div className={styles.mailActions}>
					<Button type="submit" data-crm-mail-submit="">
						{t("navigatorSearchButton")}
					</Button>
				</div>
			</form>
			<RowNote>{t("mailSearchHint")}</RowNote>
			<LoadingStatus label={pending ? t("mailLoading") : undefined} />
			<ErrorLine text={request.status === "failed" ? t("mailFailed") : undefined} />
			{result && (
				<section data-crm-mail-results="" aria-label={t(active.query ? "mailResults" : "mailRecent")}>
					<h2 className={styles.mailHeading}>{t(active.query ? "mailResults" : "mailRecent")}</h2>
					{result.items.length ? (
						<ul className={styles.mailList}>
							{result.items.map(({ header, snippet }) => (
								<MailTitle key={header.ref.revision} header={header} open={open} snippet={snippet} />
							))}
						</ul>
					) : (
						<output>{t(active.query ? "mailSearchEmpty" : "mailRecentEmpty")}</output>
					)}
					<MailPager
						page={cursors.length + 1}
						pending={pending}
						more={!result.items.length && active.query ? t("mailContinue") : undefined}
						previous={
							cursors.length
								? () => {
										resetThread();
										load({ ...active, cursor: cursors.at(-1) }, cursors.slice(0, -1));
									}
								: undefined
						}
						next={
							result.next
								? () => {
										resetThread();
										load({ ...active, cursor: result.next }, [...cursors, active.cursor]);
									}
								: undefined
						}
					/>
				</section>
			)}
		</Stack>
	);
}

export function MailThread({
	read,
	seed,
	close,
}: {
	readonly read: ArchiveRead;
	readonly seed: BrowseHeader;
	readonly close: () => void;
}) {
	const { t } = useMessages(messages);
	const thread = useMailRequest(read);
	const [page, setPage] = useState<ThreadPage>();
	const [cursor, setCursor] = useState<Cursor>();
	const [previous, setPrevious] = useState<(Cursor | undefined)[]>([]);
	const [selected, setSelected] = useState(seed);
	const heading = useRef<HTMLHeadingElement>(null);
	const messageHeading = useRef<HTMLHeadingElement>(null);
	const focusMessage = useRef(false);
	function load(next: Cursor | undefined, history: (Cursor | undefined)[]) {
		void thread.run(
			(ctx) => read.browseThread({ seed: seed.ref, cursor: next }, ctx),
			(answer) => {
				setPage(answer);
				setCursor(next);
				setPrevious(history);
			},
		);
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the exact mail seed.
	useLayoutEffect(() => {
		heading.current?.focus();
		load(undefined, []);
	}, []);
	useLayoutEffect(() => {
		if (selected && focusMessage.current) {
			focusMessage.current = false;
			messageHeading.current?.focus();
		}
	}, [selected]);
	return (
		<section data-crm-thread="" aria-label={t("mailThread")} className={styles.mailSection}>
			<h2 className={styles.mailHeading} tabIndex={-1} ref={heading}>
				{t("mailThread")}
			</h2>
			<Button hierarchy="secondary" onClick={close}>
				{t("mailCloseThread")}
			</Button>
			<RowNote>{t("mailThreadHint")}</RowNote>
			<LoadingStatus label={thread.status === "pending" ? t("mailLoading") : undefined} />
			<ErrorLine text={thread.status === "failed" ? t("mailFailed") : undefined} />
			{page && (
				<>
					<ul className={styles.mailList}>
						{page.items.map((header) => (
							<MailTitle
								key={header.ref.revision}
								header={header}
								selected={selected.ref.revision === header.ref.revision}
								open={(choice) => {
									if (selected.ref.revision === choice.ref.revision) messageHeading.current?.focus();
									else {
										focusMessage.current = true;
										setSelected(choice);
									}
								}}
							/>
						))}
					</ul>
					<MailPager
						page={previous.length + 1}
						pending={thread.status === "pending"}
						previous={previous.length ? () => load(previous.at(-1), previous.slice(0, -1)) : undefined}
						next={page.next ? () => load(page.next, [...previous, cursor]) : undefined}
					/>
					<div data-crm-selected-message="" className={styles.mailSection}>
						<h3 className={styles.mailHeading} ref={messageHeading} tabIndex={-1}>
							{t("mailSelected")}: <bdi>{selected.subject || t("navigatorNoSubject")}</bdi>
						</h3>
						<MailHeaderLine header={selected} />
						{selected.to && <RowNote>{t("mailTo", selected.to)}</RowNote>}
						<MailMessage key={selected.ref.revision} read={read} header={selected} />
					</div>
				</>
			)}
		</section>
	);
}
