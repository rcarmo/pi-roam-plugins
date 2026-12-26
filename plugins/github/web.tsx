import { Button, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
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
	SearchField,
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
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	type SideTabNameProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useState } from "react";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import {
	DAY,
	GithubPaneClose,
	type Item,
	LIMIT,
	type Repo,
	recent,
	type Settings,
	type Snapshot,
	Tracker,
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
	if (hold.kind !== "ready") return <RowNote>{hold.kind === "loading" ? t("loading") : t("owner")}</RowNote>;
	const props = { client: hold.held.plain, state: hold.held.data.snapshot };
	return preferences ? <Preferences {...props} /> : <Dashboard {...props} target={target} />;
}
const stamp = (time: number) =>
	new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const PREVIEW = 5;
const VISIBILITY_MAX_AGE = 3_600_000;
const visibleItems = (row: Repo, expanded: boolean) => (expanded ? row.items : row.items.slice(0, PREVIEW));
const itemUrl = (repo: string, item: Item) =>
	`https://github.com/${repo}/${item.pr ? "pull" : "issues"}/${item.number}`;

export function Dashboard({ client, state, target }: Props & { target?: SendTarget | undefined }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [now, setNow] = useState(Date.now);
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	const [reference, setReference] = useState("");
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	const active = recent(state.rows, now);
	const sendHold = useHeld(AgentConversation, target, NO_READ);
	const mayShare = sendHold.kind === "ready" && !!sendHold.held.can.send;
	const shareOptions = mayShare
		? active.flatMap((row) =>
				row.public === true &&
				row.at + VISIBILITY_MAX_AGE > now &&
				state.settings.repos.includes(row.name) &&
				!state.failed.includes(row.name)
					? visibleItems(row, expanded.has(row.name))
							.map((item) => ({
								value: itemUrl(row.name, item),
								label: t("reference", row.name, t(item.pr ? "pr" : "issue"), item.number),
								expires: Math.min(row.at + VISIBILITY_MAX_AGE, item.updated + DAY, row.active + DAY),
							}))
							.filter(({ expires }) => expires > now)
					: [],
			)
		: [];
	const selection = shareOptions.find((option) => option.value === reference);
	const shareUrl = selection?.value ?? "";
	const expires = selection?.expires;
	useEffect(() => {
		// Removing or hiding an item also clears its selection; it must be chosen again if it returns.
		if (expires === undefined) {
			setReference("");
			return;
		}
		const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now()));
		return () => clearTimeout(timer);
	}, [expires]);
	useEffect(() => {
		setExpanded((current) => {
			const keep = [...current].filter((name) =>
				state.rows.some((row) => row.name === name && row.active >= now - DAY),
			);
			return keep.length === current.size ? current : new Set(keep);
		});
	}, [state.rows, now]);
	const changes = active.flatMap((row) => row.items);
	const pulls = changes.filter((item) => item.pr).length;
	const selected = state.settings.repos.length > 0;
	const pending = state.busy || action.pending;
	const empty = !selected
		? t("setup")
		: !state.last && !pending
			? t("waiting")
			: !active.length && !state.failed.length && !pending
				? t("quiet")
				: null;
	return (
		<div className={styles.view}>
			<div className={styles.bar}>
				<strong>{t("work")}</strong>
				{changes.length > 0 && <span>{t("totals", changes.length - pulls, pulls)}</span>}
				<output>
					{pending ? t("checking") : state.last ? t("checked", stamp(state.last)) : null}
					{!state.settings.enabled ? ` · ${t("paused")}` : null}
				</output>
				<IconButton
					aria-label={t("refresh")}
					disabled={!selected || pending}
					onClick={() => void action.run((ctx) => client.refresh({}, ctx))}
				>
					<RefreshIcon />
				</IconButton>
				<IconButton aria-label={t("settings")} onClick={() => openModalRoute(MeModalRoute, ["github"])}>
					<SettingsIcon />
				</IconButton>
			</div>
			{target && shareOptions.length > 0 && (
				<div className={styles.share}>
					<TargetPicker
						items={[{ value: "", label: t("chooseReference") }, ...shareOptions]}
						label={t("chooseReference")}
						onChange={setReference}
						value={shareUrl}
					/>
					<SendToAgent
						key={shareUrl}
						t={t}
						target={target}
						source={t("title")}
						context={() => (selection && selection.expires > Date.now() ? selection.value : null)}
						disabled={!shareUrl}
						compact
					/>
				</div>
			)}
			<ErrorLine text={action.error} />
			{state.failed.length > 0 && <ErrorLine text={t("failed", state.failed.join(", "))} />}
			<div data-selectable="" className={styles.body}>
				{empty && <RowNote>{empty}</RowNote>}
				{active.map((row) => (
					<Repository
						key={row.name}
						row={row}
						now={now}
						stale={state.failed.includes(row.name)}
						expanded={expanded.has(row.name)}
						onToggle={() =>
							setExpanded((current) => {
								const next = new Set(current);
								if (!next.delete(row.name)) next.add(row.name);
								return next;
							})
						}
					/>
				))}
			</div>
		</div>
	);
}
function Repository({
	row,
	now,
	stale,
	expanded,
	onToggle,
}: {
	row: Repo;
	now: number;
	stale: boolean;
	expanded: boolean;
	onToggle: () => void;
}) {
	const { t } = useMessages(messages);
	const age = (at: number) => {
		const minutes = Math.max(0, Math.floor((now - at) / 60_000));
		return minutes < 60 ? t("ageMinutes", minutes) : t("ageHours", Math.floor(minutes / 60));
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
			{row.items.length > 0 && (
				<table className={styles.work} aria-label={t("table", row.name)}>
					<tbody>
						{visibleItems(row, expanded).map((item) => (
							<tr key={item.number}>
								<td>
									<a href={itemUrl(row.name, item)} rel="noreferrer" target="_blank">
										<span className={styles.number}>
											{item.pr ? t("pr") : t("issue")} #{item.number}
										</span>
										<span className={styles.title}>{item.title}</span>
									</a>
								</td>
								<td>{item.created >= now - DAY && <small>{t("fresh")}</small>}</td>
								<td>
									<time dateTime={new Date(item.updated).toISOString()}>{age(item.updated)}</time>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{row.items.length > PREVIEW && (
				<div>
					<Button hierarchy="tertiary" density="compact" aria-expanded={expanded} onClick={onToggle}>
						{expanded ? t("less") : t("more", row.items.length - PREVIEW)}
					</Button>
				</div>
			)}
			<History row={row} />
		</section>
	);
}
const hours = Array.from({ length: 24 }, (_, n) => ({ value: String(n), label: `${String(n).padStart(2, "0")}:00` }));
function Preferences({ client, state }: Props) {
	const { t } = useMessages(messages);
	const { settings } = state;
	const [names, setNames] = useState<readonly string[]>([]);
	const { overlap, error, pending } = useAction();
	const save = useAction();
	const configure = (patch: Partial<Settings>) => save.run((ctx) => client.configure({ ...settings, ...patch }, ctx));
	const load = useCallback(
		async (force = false) => {
			const result = await overlap((ctx) => client.discover({ force }, ctx));
			if (result.kind === "done") setNames(result.value);
		},
		[client, overlap],
	);
	useEffect(() => {
		void load();
	}, [load]);
	return (
		<div className={styles.prefs}>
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
			<div className={styles.lists}>
				<RepoList
					names={names.filter((name) => !settings.repos.includes(name))}
					capacity={LIMIT - settings.repos.length}
					pending={save.pending || pending}
					transfer={(added) => configure({ repos: [...settings.repos, ...added].sort() })}
				/>
				<RepoList
					tracked
					names={settings.repos}
					capacity={LIMIT}
					pending={save.pending}
					transfer={(removed) => configure({ repos: settings.repos.filter((name) => !removed.includes(name)) })}
				/>
			</div>
		</div>
	);
}
function RepoList({
	tracked = false,
	names,
	capacity,
	pending,
	transfer,
}: {
	tracked?: boolean;
	names: readonly string[];
	capacity: number;
	pending: boolean;
	transfer: (names: string[]) => Promise<{ kind: string }>;
}) {
	const { t } = useMessages(messages);
	const [query, filter] = useState("");
	const [checked, select] = useState<string[]>([]);
	const selected = names.filter((name) => checked.includes(name));
	const visible = names.filter((name) => name.toLowerCase().includes(query.trim().toLowerCase()));
	const label = t(tracked ? "tracked" : "available");
	return (
		<section aria-label={label}>
			<strong>
				{label} ({names.length})
			</strong>
			<SearchField
				autoFocus={false}
				clearLabel={t("clear")}
				placeholder={t("filter", label)}
				value={query}
				onChange={filter}
			/>
			<div className={styles.options}>
				{visible.length ? (
					<RowList>
						{visible.map((name) => (
							<CheckRow
								key={name}
								label={name}
								checked={checked.includes(name)}
								disabled={pending}
								onChange={(on) =>
									select((prev) => (on ? [...prev, name] : prev.filter((item) => item !== name)))
								}
							/>
						))}
					</RowList>
				) : (
					<RowNote>{t(names.length ? "noMatches" : "empty")}</RowNote>
				)}
			</div>
			<Button
				disabled={pending || !selected.length || selected.length > capacity}
				onClick={async () => {
					if ((await transfer(selected)).kind === "done") select([]);
				}}
			>
				{t(tracked ? "remove" : "add")} ({selected.length})
			</Button>
			{selected.length > capacity && <RowNote>{t("tooMany")}</RowNote>}
		</section>
	);
}
