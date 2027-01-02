// Read-only navigator for one CRM archive: browse and search contacts,
// organisations, pipelines and stored mail. Editing stays with agents/tools.
import { Button, EmptyState, Field, Input, Stack } from "@earendil-works/elanor-react";
import type { JsonValue } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	NotAvailable,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	type ThingViewProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import type { ArchiveKind } from "./contract.ts";
import { type BrowseHeader, MailBrowseList, MailThread, MailTitle, type OpenThread } from "./mail-navigator.tsx";
import type { ArchiveRead } from "./mail-request.ts";
import { messages } from "./messages.ts";
import styles from "./web.module.css";

const READ = [] as const;
type Section = "contacts" | "orgs" | "pipelines";
type Row = Record<string, JsonValue>;

export function CrmEmpty({ text }: { readonly text: string }) {
	return (
		<EmptyState.Root data-crm-empty="">
			<EmptyState.Body>
				<EmptyState.Copy>
					<EmptyState.Description>{text}</EmptyState.Description>
				</EmptyState.Copy>
			</EmptyState.Body>
		</EmptyState.Root>
	);
}

// Keep record rendering independent of the order and shape of database columns.
const RECORD_FIELDS = [
	["name", "recordName"],
	["title", "recordTitle"],
	["email", "recordEmail"],
	["role", "recordRole"],
	["domain", "recordDomain"],
	["kind", "recordKind"],
	["stage", "recordStage"],
	["status", "recordStatus"],
	["tier", "recordTier"],
	["org_name", "recordOrg"],
	["ref", "recordRef"],
	["notes", "recordNotes"],
	["snooze_until", "recordSnoozedUntil"],
	["source", "recordSource"],
	["opened_at", "recordOpened"],
	["created_at", "recordCreated"],
	["org_id", "recordOrgNumber"],
	["id", "rowId"],
] as const;

export function RecordValue({ value }: { readonly value: JsonValue }) {
	const { t } = useMessages(messages);
	const record = asRow(value);
	const fields = RECORD_FIELDS.flatMap(([field, label]) => {
		const item = record?.[field];
		return typeof item === "number" || (typeof item === "string" && item !== "") ? [{ field, label, item }] : [];
	});
	if (!fields.length) return <CrmEmpty text={t("noFields")} />;
	return (
		<>
			<RowHeading>{t("recordFields")}</RowHeading>
			<RowList data={{ "data-crm-record": "" }}>
				{fields.map(({ field, label, item }) => (
					<ValueRow
						key={field}
						data={{ "data-crm-record-field": "" }}
						label={t(label)}
						value={<span className={styles.recordValue}>{item}</span>}
					/>
				))}
			</RowList>
		</>
	);
}

function asRow(value: JsonValue | undefined): Row | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}
function asRows(value: JsonValue | undefined): Row[] {
	return Array.isArray(value)
		? value.flatMap((item) => {
				const row = asRow(item);
				return row ? [row] : [];
			})
		: [];
}
function text(row: Row, field: string): string {
	const value = row[field];
	return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
function rowId(row: Row): number | undefined {
	return typeof row.id === "number" ? row.id : undefined;
}

function rowTitle(section: Section, row: Row): string {
	return text(row, section === "pipelines" ? "title" : "name") || `#${rowId(row) ?? "?"}`;
}
function rowSubtitle(section: Section, row: Row): string {
	const parts =
		section === "contacts"
			? [text(row, "email"), text(row, "org_name"), text(row, "status"), text(row, "waiting_on")]
			: section === "orgs"
				? [text(row, "domain"), text(row, "kind"), text(row, "tier")]
				: [text(row, "kind"), text(row, "stage"), text(row, "org_name")];
	return parts.filter(Boolean).join(" · ");
}

export function ArchiveNavigator({ held, thing, workspace }: ThingViewProps<typeof ArchiveKind, typeof READ>) {
	const read = held.can.read;
	if (!read) return <NotAvailable />;
	// A separate mount per Thing: a pending read cannot repopulate a switched view.
	return <Navigator key={`${workspace}:${thing}`} read={read} />;
}

function Navigator({ read }: { readonly read: ArchiveRead }) {
	const { t } = useMessages(messages);
	const action = useAction(read);
	const [section, setSection] = useState<Section | "messages">("contacts");
	const [query, setQuery] = useState("");
	const [rows, setRows] = useState<Row[]>();
	const [detail, setDetail] = useState<JsonValue>();
	const [detailTitle, setDetailTitle] = useState("");
	const [stats, setStats] = useState<string>();
	const sequence = useRef(0);
	const [contactMail, setContactMail] = useState<BrowseHeader[]>([]);
	const [thread, setThread] = useState<BrowseHeader>();
	const threadTrigger = useRef<HTMLButtonElement>(null);
	const openThread: OpenThread = (header, trigger) => {
		threadTrigger.current = trigger;
		setThread(header);
	};
	useLayoutEffect(
		() => () => {
			sequence.current++;
		},
		[],
	);

	async function load(nextSection: Section, nextQuery: string) {
		const ticket = ++sequence.current;
		setDetail(undefined);
		setContactMail([]);
		setThread(undefined);
		const needle = nextQuery.trim();
		const answer = await action.overlap(async (ctx) => {
			if (stats === undefined) {
				const counts = await read.stats({}, ctx);
				if (ticket === sequence.current) {
					setStats(t("navigatorStats", counts.contacts, counts.orgs, counts.pipelines, counts.messages));
				}
			}
			if (nextSection === "contacts") {
				return read.roster({ ...(needle ? { query: needle } : {}), limit: 100 }, ctx);
			}
			if (nextSection === "orgs") {
				return read.findOrg({ ...(needle ? { query: needle } : {}), limit: 100 }, ctx);
			}
			return read.pipelines({ limit: 100 }, ctx);
		});
		if (ticket !== sequence.current) return;
		if (answer.kind === "done") {
			let found = asRows(answer.value.data);
			if (nextSection === "pipelines" && needle) {
				const lower = needle.toLowerCase();
				found = found.filter(
					(row) =>
						rowTitle(nextSection, row).toLowerCase().includes(lower) ||
						rowSubtitle(nextSection, row).toLowerCase().includes(lower),
				);
			}
			setRows(found);
		}
		if (answer.kind === "failed") setRows(undefined);
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: load once for this archive mount.
	useEffect(() => {
		void load("contacts", "");
	}, []);

	async function open(row: Row) {
		const id = rowId(row);
		if (id === undefined || section === "messages") return;
		const ticket = ++sequence.current;
		setThread(undefined);
		setDetail(undefined);
		setContactMail([]);
		setDetailTitle(rowTitle(section, row));
		if (section === "pipelines") {
			setDetail(row);
			return;
		}
		const answer = await action.overlap(async (ctx) =>
			section === "contacts"
				? await read.browseContactMail({ contactId: id }, ctx)
				: { ...(await read.orgRecord({ row: id }, ctx)), messages: [] },
		);
		if (ticket !== sequence.current) return;
		if (answer.kind === "done") {
			setDetail(answer.value.data);
			setContactMail(answer.value.messages);
		}
		if (answer.kind === "failed") setDetail(undefined);
	}

	const brief = section === "contacts" ? asRow(detail) : undefined;
	const briefContact = brief ? asRow(brief.contact) : undefined;
	const briefPipelines = brief ? asRows(brief.pipelines) : [];

	return (
		<Stack gap="small" align="stretch">
			<RowNote>{t("navigatorNote")}</RowNote>
			{stats && <RowNote data-crm-stats="">{stats}</RowNote>}
			<RowList>
				<PickRow<Section | "messages">
					label={t("navigatorSection")}
					value={section}
					options={[
						{ value: "contacts", label: t("navigatorContacts") },
						{ value: "orgs", label: t("navigatorOrgs") },
						{ value: "pipelines", label: t("navigatorPipelines") },
						{ value: "messages", label: t("mailMessages") },
					]}
					onPick={(next) => {
						if (next === section) return;
						sequence.current++;
						setSection(next);
						setRows(undefined);
						setDetail(undefined);
						setContactMail([]);
						setThread(undefined);
						if (next !== "messages") void load(next, query);
					}}
				/>
			</RowList>
			{section === "messages" ? (
				<MailBrowseList read={read} open={openThread} resetThread={() => setThread(undefined)} />
			) : (
				<>
					<Field.Root>
						<Field.Label>{t("navigatorSearch")}</Field.Label>
						<Input value={query} onValueChange={setQuery} data-crm-search="" />
					</Field.Root>
					<Button data-crm-search-button="" pending={action.pending} onClick={() => void load(section, query)}>
						{t("navigatorSearchButton")}
					</Button>
					<LoadingStatus label={action.pending ? t("navigatorLoading") : undefined} />
					<ErrorLine text={action.error ? t("navigatorFailed") : undefined} />
					{!action.pending && !action.error && rows !== undefined && rows.length === 0 && (
						<CrmEmpty text={t("navigatorEmpty")} />
					)}
					{rows !== undefined && rows.length > 0 && (
						<RowList data={{ "data-crm-navigator-rows": "" }}>
							{rows.map((row) => (
								<ValueRow
									key={rowId(row) ?? rowTitle(section, row)}
									data={{ "data-crm-navigator-row": "" }}
									label={rowTitle(section, row)}
									value={<span className={styles.recordValue}>{rowSubtitle(section, row)}</span>}
									control={
										<Button density="compact" hierarchy="secondary" onClick={() => void open(row)}>
											{t("navigatorOpen")}
										</Button>
									}
								/>
							))}
						</RowList>
					)}
					{detail !== undefined && (
						<Stack gap="small" align="stretch">
							<RowHeading>{detailTitle}</RowHeading>
							<RecordValue value={briefContact ?? detail} />
							{brief && asRow(brief.org) && (
								<>
									<RowHeading>{t("navigatorOrg")}</RowHeading>
									<RecordValue value={brief.org} />
								</>
							)}
							{briefPipelines.length > 0 && (
								<>
									<RowHeading>{t("navigatorPipelines")}</RowHeading>
									<RowList>
										{briefPipelines.map((pipeline) => (
											<ValueRow
												key={rowId(pipeline) ?? text(pipeline, "title")}
												label={text(pipeline, "title")}
												value={`${text(pipeline, "kind")} · ${text(pipeline, "stage")}`}
											/>
										))}
									</RowList>
								</>
							)}
							{contactMail.length > 0 && (
								<>
									<RowHeading>{t("navigatorRecentMail")}</RowHeading>
									<ul className={styles.mailList} data-crm-navigator-mail="">
										{contactMail.map((header) => (
											<MailTitle key={header.ref.revision} header={header} open={openThread} />
										))}
									</ul>
								</>
							)}
						</Stack>
					)}
				</>
			)}
			{thread && (
				<MailThread
					key={thread.ref.revision}
					read={read}
					seed={thread}
					close={() => {
						setThread(undefined);
						threadTrigger.current?.focus();
					}}
				/>
			)}
		</Stack>
	);
}
