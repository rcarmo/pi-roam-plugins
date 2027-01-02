import { Button, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	type Command,
	command,
	ErrorLine,
	type Held,
	PickRow,
	RefreshIcon,
	RowList,
	RowNote,
	SettingsIcon,
	useAction,
	useCommand,
	useEvents,
	useHeld,
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	type SideTabNameProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type SendTarget, usePaneSend } from "../../shared/send-to-agent/send-to-agent.tsx";
import { usePaneSendDeadline } from "../../shared/send-to-agent/use-deadline.ts";
import { TransferPicker } from "../../shared/transfer-picker/transfer-picker.tsx";
import {
	DAY,
	DEFAULT_FRESHNESS,
	type Freshness,
	FreshnessPreference,
	freshness,
	GithubPaneClose,
	type Item,
	LIMIT,
	type Repo,
	recent,
	type Settings,
	type Snapshot,
	Tracker,
	TrackerHistory,
} from "./contract.ts";
import { GithubPane } from "./contract.web.ts";
import { History } from "./history.tsx";
import { GithubIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { githubPlugin } from "./plugin.ts";
import styles from "./tracker.module.css";

const openCommand: Command = { id: githubPlugin.id("open"), title: messages.message("open"), icon: GithubIcon };
function Commands({ open }: SideCommandsProps<undefined>) {
	const me = useMe();
	useCommand(openCommand, me?.kind === "person" && me.owner ? () => open() : undefined);
	return null;
}

const NO_READ = [] as const;
// Tab name reporters run for background tabs without mounting the Tracker dashboard.
function PaneCloseWatcher({ session }: SideTabNameProps<undefined>) {
	const tabs = useSessionTabs();
	const hold = useHeld(GithubPaneClose, tabs ? { session } : undefined, NO_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = closableSidePaneIds(tabs.views, GithubPane.part);
		if (ids.length > 0) tabs.close(ids);
	});
	return null;
}

function TrackerSidePane({ session, conversation }: SidePartProps<undefined>) {
	return <TrackerPane key={`${session}:${conversation}`} target={{ session, conversation }} />;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, openCommand);
	self.contribute(SessionParts, [
		sidePart({
			token: GithubPane,
			title: messages.message("title"),
			icon: GithubIcon,
			component: TrackerSidePane,
			tabName: PaneCloseWatcher,
			commands: Commands,
			route: { parse: () => ({ value: undefined, inner: [] }), format: () => [] },
		}),
	]);
	preferenceSection(self, {
		name: "github",
		title: messages.message("title"),
		icon: GithubIcon,
		component: () => <TrackerPane preferences />,
	});
});
const read = ["snapshot"] as const;
type Client = Held<typeof Tracker, typeof read>["plain"];
type Props = { client: Client; state: Snapshot };
export function TrackerPane({ preferences = false, target }: { preferences?: boolean; target?: SendTarget }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Tracker, {}, read);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "loading") return <LoadingStatus label={t("loading")} />;
	if (hold.kind !== "ready") return <RowNote>{t("owner")}</RowNote>;
	const props = { client: hold.held.plain, state: hold.held.data.snapshot };
	return preferences ? <Preferences {...props} /> : <Dashboard {...props} target={target} />;
}
const stamp = (time: number) =>
	new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const PREVIEW = 5;
const historyMembers = ["rows"] as const;
const freshnessLabels = {
	"1h": "lastHour",
	"6h": "lastSixHours",
	"12h": "lastTwelveHours",
	"24h": "lastDay",
	"3d": "lastThreeDays",
	"7d": "lastWeek",
} as const satisfies Record<Freshness, string>;
const VISIBILITY_MAX_AGE = 3_600_000;
const visibleItems = (row: Repo, expanded: boolean) => (expanded ? row.items : row.items.slice(0, PREVIEW));
const itemUrl = (repo: string, item: Item) =>
	`https://github.com/${repo}/${item.pr ? "pull" : "issues"}/${item.number}`;

export function Dashboard({ client, state, target }: Props & { target?: SendTarget | undefined }) {
	const { t } = useMessages(messages);
	const [window] = usePreference(FreshnessPreference);
	const longer = window === "3d" || window === "7d";
	const history = useHeld(
		TrackerHistory,
		longer && state.settings.repos.length ? { window } : undefined,
		historyMembers,
	);
	const extended = longer && history.kind === "ready";
	const displayedWindow = longer && !extended ? DEFAULT_FRESHNESS : window;
	const duration = freshness[displayedWindow];
	const label = t(freshnessLabels[displayedWindow]);
	const rows = extended ? history.held.data.rows : state.rows;
	const loadingHistory = longer && state.settings.repos.length > 0 && history.kind === "loading";
	const missingHistory = longer && (history.kind === "failed" || history.kind === "unavailable");
	const action = useAction();
	const [now, setNow] = useState(Date.now);
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	const active = useMemo(
		() => recent(extended ? rows.filter((row) => state.settings.repos.includes(row.name)) : rows, now, duration),
		[extended, rows, state.settings.repos, now, duration],
	);
	const toggle = useCallback((name: string) => {
		setExpanded((current) => {
			const next = new Set(current);
			if (!next.delete(name)) next.add(name);
			return next;
		});
	}, []);
	const send = usePaneSend(target);
	// History can lag a refresh. Only the live 24-hour snapshot can establish sharing eligibility.
	const verifiedRows = useMemo(
		() =>
			new Map(
				state.rows
					.filter(
						(row) =>
							row.public === true && state.settings.repos.includes(row.name) && !state.failed.includes(row.name),
					)
					.map((row) => [row.name, row]),
			),
		[state.rows, state.settings.repos, state.failed],
	);
	useEffect(() => {
		if (loadingHistory) return;
		setExpanded((current) => {
			const keep = [...current].filter((name) => active.some((row) => row.name === name));
			return keep.length === current.size ? current : new Set(keep);
		});
	}, [active, loadingHistory]);
	const changes = active.flatMap((row) => row.items);
	const pulls = changes.filter((item) => item.pr).length;
	const selected = state.settings.repos.length > 0;
	const pending = state.busy || action.pending;
	const empty = !selected
		? t("setup")
		: !state.last && !pending
			? t("waiting")
			: !active.length && !state.failed.length && !pending && !loadingHistory && !missingHistory
				? t("quiet", label)
				: null;
	return (
		<div className={styles.view}>
			<div className={styles.bar}>
				<strong>{label}</strong>
				{changes.length > 0 && <span>{t("totals", changes.length - pulls, pulls)}</span>}
				<output>
					{pending ? t("checking") : state.last ? t("checked", stamp(state.last)) : null}
					{!state.settings.enabled ? ` · ${t("paused")}` : null}
				</output>
				<RefreshAction
					label={t("refresh")}
					onClick={() => void action.run((ctx) => client.refresh({}, ctx))}
					busy={pending}
					disabled={!selected}
				/>
				<DashboardAction label={t("settings")} onClick={() => openModalRoute(MeModalRoute, ["github"])}>
					<SettingsIcon />
				</DashboardAction>
			</div>
			<ErrorLine text={action.error} />
			<LoadingStatus
				label={loadingHistory ? t("loadingHistory") : !state.last && pending ? t("loading") : undefined}
			/>
			{missingHistory && <ErrorLine text={t("historyUnavailable")} />}
			{state.failed.length > 0 && <ErrorLine text={t("failed", state.failed.join(", "))} />}
			<div data-selectable="" className={styles.body}>
				{empty && <RowNote>{empty}</RowNote>}
				{active.map((row) => (
					<Repository
						key={row.name}
						row={row}
						now={now}
						duration={duration}
						label={label}
						stale={state.failed.includes(row.name)}
						verified={target ? verifiedRows.get(row.name) : undefined}
						send={send}
						expanded={expanded.has(row.name)}
						onToggle={toggle}
					/>
				))}
			</div>
		</div>
	);
}
const Repository = memo(function Repository({
	row,
	now,
	duration,
	label,
	stale,
	verified,
	send,
	expanded,
	onToggle,
}: {
	row: Repo;
	now: number;
	duration: number;
	label: string;
	stale: boolean;
	verified: Repo | undefined;
	send: ReturnType<typeof usePaneSend>;
	expanded: boolean;
	onToggle: (name: string) => void;
}) {
	const { t } = useMessages(messages);
	const checkedAt = Date.now();
	const shareDuration = Math.min(duration, DAY);
	const shareRepo =
		verified && row.at === verified.at && row.active === verified.active && row.public === verified.public
			? verified
			: undefined;
	const shareItems = useMemo(
		() => shareRepo && new Map(shareRepo.items.map((item) => [item.number, item])),
		[shareRepo],
	);
	const repoExpiry = shareRepo ? Math.min(shareRepo.at + VISIBILITY_MAX_AGE, shareRepo.active + shareDuration) : 0;
	let nextExpiry = Infinity;
	const items = visibleItems(row, expanded).map((item) => {
		const proof = shareItems?.get(item.number);
		const expiresAt =
			proof && proof.pr === item.pr && proof.created === item.created && proof.updated === item.updated
				? Math.min(repoExpiry, proof.updated + shareDuration)
				: 0;
		if (expiresAt > checkedAt) nextExpiry = Math.min(nextExpiry, expiresAt);
		return { item, expiresAt };
	});
	usePaneSendDeadline(nextExpiry);
	const age = (at: number) => {
		const minutes = Math.max(0, Math.floor((now - at) / 60_000));
		if (minutes < 60) return t("ageMinutes", minutes);
		return minutes < 1440 ? t("ageHours", Math.floor(minutes / 60)) : t("ageDays", Math.floor(minutes / 1440));
	};
	return (
		<section className={styles.group} aria-label={row.name}>
			<div className={styles.heading}>
				<h2>
					<a href={`https://github.com/${row.name}`} target="_blank" rel="noreferrer">
						{row.name}
					</a>
				</h2>
				{stale && (
					<small>
						{t("stale")} · {stamp(row.at)}
					</small>
				)}
				{!row.items.length && <small>{t("activity", age(row.active))}</small>}
				{row.partial && <small>{t("partial")}</small>}
			</div>
			<History name={row.name} days={row.days} />
			{row.items.length > 0 && (
				<table className={styles.work} aria-label={t("table", row.name, label)}>
					<tbody>
						{items.map(({ item, expiresAt }) => {
							const url = itemUrl(row.name, item);
							const kind = t(item.pr ? "pr" : "issue");
							return (
								<tr key={url}>
									<td>
										<a href={url} rel="noreferrer" target="_blank">
											<span className={styles.number}>
												{kind} #{item.number}
											</span>
											<span className={styles.title}>{item.title}</span>
										</a>
									</td>
									<td>{item.created >= now - duration && <small>{t("fresh")}</small>}</td>
									<td className={styles.age}>
										<time dateTime={new Date(item.updated).toISOString()}>{age(item.updated)}</time>
									</td>
									<td className={styles.shareSlot}>
										{expiresAt > checkedAt &&
											send({
												t,
												source: t("title"),
												context: url,
												expiresAt,
												compact: true,
												triggerLabel: t("sendReference", row.name, kind, item.number),
											})}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			)}
			{row.items.length > PREVIEW && (
				<div>
					<Button
						hierarchy="tertiary"
						density="compact"
						aria-expanded={expanded}
						onClick={() => onToggle(row.name)}
					>
						{expanded ? t("less") : t("more", row.items.length - PREVIEW)}
					</Button>
				</div>
			)}
		</section>
	);
});
const hours = Array.from({ length: 24 }, (_, n) => ({ value: String(n), label: `${String(n).padStart(2, "0")}:00` }));
function FreshnessPicker() {
	const { t } = useMessages(messages);
	const [window, setWindow] = usePreference(FreshnessPreference);
	const save = useAction();
	return (
		<>
			<RowList>
				<PickRow
					label={t("freshness")}
					presentation="dropdown"
					pending={save.pending}
					value={window}
					options={Object.keys(freshnessLabels).map((value) => ({
						value,
						label: t(freshnessLabels[value as Freshness]),
					}))}
					onPick={(value) => {
						if (Object.hasOwn(freshnessLabels, value)) void save.run((ctx) => setWindow(value as Freshness, ctx));
					}}
				/>
			</RowList>
			<RowNote>{t("freshnessNote")}</RowNote>
			<ErrorLine text={save.error} />
		</>
	);
}
const fullName = (name: string) => name;
function owners(repos: readonly string[]) {
	return [...Map.groupBy(repos, (name) => name.slice(0, name.indexOf("/")))].map(([owner, items]) => ({
		key: owner,
		label: owner,
		items,
	}));
}
function Preferences({ client, state }: Props) {
	const { t } = useMessages(messages);
	const { settings } = state;
	const [names, setNames] = useState<readonly string[]>([]);
	const { run, error, pending } = useAction(client);
	const listed = useRef<Client>(undefined);
	const save = useAction();
	const available = useMemo(
		() => owners(names.filter((name) => !settings.repos.includes(name))),
		[names, settings.repos],
	);
	const tracked = useMemo(() => owners(settings.repos), [settings.repos]);
	const configure = (patch: Partial<Settings>) => save.run((ctx) => client.configure({ ...settings, ...patch }, ctx));
	const load = useCallback(
		async (force = false) => {
			const result = await run((ctx) => client.discover({ force }, ctx));
			if (result.kind === "done" && listed.current === client) setNames(result.value);
		},
		[client, run],
	);
	useEffect(() => {
		if (listed.current === client) return;
		listed.current = client;
		void load();
	}, [client, load]);
	return (
		<div className={styles.prefs}>
			<FreshnessPicker />
			<RowList>
				<CheckRow
					label={t("schedule")}
					checked={settings.enabled}
					disabled={save.pending}
					onChange={(enabled) => void configure({ enabled })}
				/>
				{(["start", "end"] as const).map((field) => (
					<PickRow
						key={field}
						label={t(field)}
						presentation="dropdown"
						pending={save.pending}
						value={String(settings[field])}
						options={hours}
						onPick={(value) => void configure({ [field]: Number(value) })}
					/>
				))}
			</RowList>
			<RowNote>{t("scheduleNote", state.zone)}</RowNote>
			<div className={styles.bar}>
				<span>{t("limit", LIMIT)}</span>
				<IconButton aria-label={t("reload")} disabled={pending} onClick={() => void load(true)}>
					<RefreshIcon />
				</IconButton>
			</div>
			<ErrorLine text={error} />
			<ErrorLine text={save.error} />
			<TransferPicker<string>
				available={{
					groups: available,
					title: t("available"),
					search: t("searchAvailable"),
					empty: pending ? t("loading") : t("empty"),
				}}
				allowed={{ groups: tracked, title: t("tracked"), search: t("searchTracked"), empty: t("emptyTracked") }}
				labels={{
					selectVisible: t("selectVisible"),
					clearSelection: t("clearSelection"),
					noMatches: t("noMatches"),
					add: t("add"),
					remove: t("remove"),
					limit: t("tooMany", LIMIT),
				}}
				pending={save.pending || pending}
				remaining={LIMIT - settings.repos.length}
				itemKey={fullName}
				itemLabel={fullName}
				onAdd={async (added) => (await configure({ repos: [...settings.repos, ...added].sort() })).kind === "done"}
				onRemove={async (removed) =>
					(await configure({ repos: settings.repos.filter((name) => !removed.includes(name)) })).kind === "done"
				}
			/>
		</div>
	);
}
