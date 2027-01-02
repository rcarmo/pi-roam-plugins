import { Button, Field, IconButton, Input, TextArea } from "@earendil-works/elanor-react";
import { type Context, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	type Command,
	ConfirmSheet,
	command,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	Menu,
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
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	type SideTabNameProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { unprotectedSidePaneIds } from "../../shared/pane-close/protection.ts";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type SendTarget, usePaneSend } from "../../shared/send-to-agent/send-to-agent.tsx";
import { usePaneSendDeadline } from "../../shared/send-to-agent/use-deadline.ts";
import { TransferPicker } from "../../shared/transfer-picker/transfer-picker.tsx";
import { BrowseOlder } from "./browse.tsx";
import { CommentReviewPane, commentCloseKey } from "./comments.web.tsx";
import {
	DAY,
	type Feed,
	GiteaPaneClose,
	type Item,
	LIMIT,
	type Pushes,
	type Repo,
	recent,
	type Settings,
	type Snapshot,
	TrackerV2,
} from "./contract.ts";
import { GiteaPane } from "./contract.web.ts";
import { type ActivityDisplay, DisplayPreferences, useActivityDisplay } from "./display.tsx";
import { History } from "./history.tsx";
import { GiteaIcon } from "./icon.tsx";
import { type TrackerClient as Client, DiffPreview, ItemInspector } from "./item-details.tsx";
import { messages } from "./messages.ts";
import { giteaPlugin } from "./plugin.ts";
import styles from "./tracker.module.css";

const openCommand: Command = { id: giteaPlugin.id("open"), title: messages.message("open"), icon: GiteaIcon };
function Commands({ open }: SideCommandsProps<undefined>) {
	const me = useMe();
	useCommand(openCommand, me?.kind === "person" && me.owner ? () => open() : undefined);
	return null;
}

const NO_READ = [] as const;
// Tab name reporters run for background tabs without mounting the Tracker dashboard.
function PaneCloseWatcher({ session }: SideTabNameProps<undefined>) {
	const tabs = useSessionTabs();
	const hold = useHeld(GiteaPaneClose, tabs ? { session } : undefined, NO_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	useEvents(read?.requested, () => {
		if (!tabs) return;
		const ids = unprotectedSidePaneIds(
			tabs.area,
			closableSidePaneIds(tabs.views, GiteaPane.part),
			GiteaPane.part,
			(piece) => (piece.length === 0 ? commentCloseKey : undefined),
		);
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
			token: GiteaPane,
			title: messages.message("title"),
			icon: GiteaIcon,
			component: TrackerSidePane,
			keepMounted: true,
			tabName: PaneCloseWatcher,
			commands: Commands,
			route: { parse: () => ({ value: undefined, inner: [] }), format: () => [] },
		}),
	]);
	preferenceSection(self, {
		name: "gitea",
		title: messages.message("title"),
		icon: GiteaIcon,
		component: () => <TrackerPane preferences />,
	});
});
const read = ["snapshot"] as const;
type Props = { client: Client; state: Snapshot };
export function TrackerPane({ preferences = false, target }: { preferences?: boolean; target?: SendTarget }) {
	const { t } = useMessages(messages);
	const hold = useHeld(TrackerV2, {}, read);
	if (hold.kind === "loading") return <LoadingStatus label={t("loading")} />;
	if (hold.kind !== "ready") return <RowNote>{t("owner")}</RowNote>;
	const props = { client: hold.held.plain, state: hold.held.data.snapshot };
	const key = props.state.binding;
	return preferences ? <Preferences key={key} {...props} /> : <Dashboard key={key} {...props} target={target} />;
}
const stamp = (time: number) =>
	new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const PREVIEW = 5;
const VISIBILITY_MAX_AGE = 3_600_000;
const rowStates = { open: "stateOpen", closed: "stateClosed", merged: "stateMerged", draft: "stateDraft" } as const;
const issueKey = (name: string, item: Item) => `${name}:${item.pr}:${item.number}`;
const commitKey = (name: string, sha: string) => `${name}:commit:${sha}`;
const enabledItems = (row: Repo, display: ActivityDisplay) =>
	row.items.filter((item) => (item.pr ? display.pulls : display.issues));
const visibleItems = (items: Item[], expanded: boolean) => (expanded ? items : items.slice(0, PREVIEW));
function httpsOrigin(value: string) {
	if (!/^https:\/\/[^/?#\\\s]+\/?$/i.test(value)) return null;
	const url = URL.parse(value);
	return url && url.protocol === "https:" && !url.username && !url.password && !value.includes("@")
		? url.origin
		: null;
}
const validSegment = (value: string) => value !== "." && value !== ".." && /^[a-z0-9._-]{1,100}$/i.test(value);
function repoParts(value: string): [string, string] | null {
	const [owner, name, extra] = value.split("/");
	return owner && name && extra === undefined && validSegment(owner) && validSegment(name) ? [owner, name] : null;
}
const itemUrl = (repoUrl: string, item: Item) =>
	Number.isSafeInteger(item.number) && item.number > 0
		? `${repoUrl}/${item.pr ? "pulls" : "issues"}/${item.number}`
		: null;

export function Dashboard({ client, state, target }: Props & { target?: SendTarget | undefined }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [now, setNow] = useState(Date.now);
	const display = useActivityDisplay();
	const [detail, setDetail] = useState<string>();
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	const origin = httpsOrigin(state.origin);
	const rows = useMemo(() => recent(origin ? state.rows : [], now), [origin, state.rows, now]);
	const toggle = useCallback((name: string) => {
		setExpanded((current) => {
			const next = new Set(current);
			if (!next.delete(name)) next.add(name);
			return next;
		});
	}, []);
	const toggleDetail = useCallback((key: string) => setDetail((current) => (current === key ? undefined : key)), []);
	const send = usePaneSend(target);
	useEffect(() => {
		setExpanded((current) => {
			const keep = [...current].filter((name) =>
				state.rows.some((row) => row.name === name && row.active >= now - DAY),
			);
			return keep.length === current.size ? current : new Set(keep);
		});
	}, [state.rows, now]);
	useEffect(() => {
		if (
			detail &&
			!rows.some(
				(row) =>
					state.settings.repos.includes(row.name) &&
					!state.failed.includes(row.name) &&
					(visibleItems(enabledItems(row, display), expanded.has(row.name)).some(
						(item) => issueKey(row.name, item) === detail,
					) ||
						(display.commits && row.commits?.rows.some(({ sha }) => commitKey(row.name, sha) === detail))),
			)
		) {
			setDetail(undefined);
		}
	}, [rows, detail, expanded, state.settings.repos, state.failed, display]);
	const changes = rows.flatMap((row) => enabledItems(row, display));
	const pulls = changes.filter((item) => item.pr).length;
	const issues = changes.length - pulls;
	// GitHub Tracker's totals: both counts, zeros included, for each kind the person shows.
	const totals = changes.length
		? [display.issues ? t("issueCount", issues) : null, display.pulls ? t("pullCount", pulls) : null]
				.filter(Boolean)
				.join(" · ")
		: "";
	const selected = state.settings.repos.length > 0;
	const failed = new Set(state.failed.map((name) => name.toLowerCase()));
	const browseRepos = state.settings.repos.filter((name) => !failed.has(name.toLowerCase()));
	const pending = state.busy || action.pending;
	const rateLimited = now < state.rateUntil;
	const empty = !origin
		? t("connectFirst")
		: !selected
			? t("setup")
			: !state.last && !pending
				? t("waiting")
				: !rows.length && !state.failed.length && !pending
					? t("quiet")
					: null;
	return (
		<div className={styles.view}>
			<div className={styles.bar}>
				<strong>{t("work")}</strong>
				{totals && <span>{totals}</span>}
				<output>
					{pending ? t("checking") : state.last ? t("checked", stamp(state.last)) : null}
					{origin && !state.settings.enabled ? `${pending || state.last ? " · " : ""}${t("paused")}` : null}
				</output>
				<RefreshAction
					label={t("refresh")}
					onClick={() =>
						void action.run(async (ctx) => {
							try {
								if (await client.refresh({}, ctx)) return;
							} catch {
								/* Do not show the upstream response. */
							}
							throw new Error(t("refreshFailed"));
						})
					}
					busy={pending}
					disabled={!origin || !selected || rateLimited}
				/>
				<DashboardAction
					label={t("settings")}
					tooltip={t("settingsTooltip")}
					onClick={() => openModalRoute(MeModalRoute, ["gitea"])}
				>
					<SettingsIcon />
				</DashboardAction>
			</div>
			<ErrorLine text={action.error} />
			{!state.last && pending && <LoadingStatus label={t("loading")} />}
			{rateLimited && <RowNote>{t("rateLimit", stamp(state.rateUntil))}</RowNote>}
			{origin && state.failed.length > 0 && <ErrorLine text={t("failed", state.failed.join(", "))} />}
			<div data-selectable="" className={styles.body}>
				{target && <CommentReviewPane session={target.session} />}
				{empty && <RowNote>{empty}</RowNote>}
				{origin && selected && !Object.values(display).some(Boolean) && <RowNote>{t("allHidden")}</RowNote>}
				{origin &&
					rows.map((row) => (
						<Repository
							key={row.name}
							row={row}
							display={display}
							origin={origin}
							binding={state.binding}
							client={client}
							now={now}
							stale={state.failed.includes(row.name)}
							send={
								target && state.binding && row.public === true && state.settings.repos.includes(row.name)
									? send
									: undefined
							}
							expanded={expanded.has(row.name)}
							onToggle={toggle}
							canRead={
								Boolean(state.binding) &&
								state.settings.repos.includes(row.name) &&
								!state.failed.includes(row.name)
							}
							detail={detail}
							onDetail={toggleDetail}
							rateLimited={rateLimited}
						/>
					))}
				{origin && browseRepos.length > 0 && (
					<BrowseOlder
						key={JSON.stringify([state.selectionRevision, browseRepos])}
						client={client}
						binding={state.binding}
						origin={origin}
						repos={browseRepos}
						rateLimited={rateLimited}
					/>
				)}
			</div>
		</div>
	);
}
const Repository = memo(function Repository({
	row,
	display,
	origin,
	binding,
	client,
	now,
	stale,
	send,
	expanded,
	onToggle,
	canRead,
	detail,
	onDetail,
	rateLimited,
}: {
	row: Repo;
	display: ActivityDisplay;
	origin: string;
	binding: string;
	client: Client;
	now: number;
	stale: boolean;
	send: ReturnType<typeof usePaneSend> | undefined;
	expanded: boolean;
	onToggle: (name: string) => void;
	canRead: boolean;
	detail: string | undefined;
	onDetail: (key: string) => void;
	rateLimited: boolean;
}) {
	const { t } = useMessages(messages);
	const id = useId();
	const enabled = enabledItems(row, display);
	const items = visibleItems(enabled, expanded);
	const parts = repoParts(row.name);
	const repoUrl = parts ? `${origin}/${parts.map(encodeURIComponent).join("/")}` : null;
	const checkedAt = Date.now();
	const repoExpiry = send && !stale ? Math.min(row.at + VISIBILITY_MAX_AGE, row.active + DAY) : 0;
	let nextExpiry = Infinity;
	const expiry = (item: Item) => Math.min(repoExpiry, item.updated + DAY);
	for (const item of items) {
		const end = expiry(item);
		if (end > checkedAt) nextExpiry = Math.min(nextExpiry, end);
	}
	usePaneSendDeadline(nextExpiry);
	const age = (at: number) => {
		const minutes = Math.max(0, Math.floor((now - at) / 60_000));
		return minutes < 60 ? t("ageMinutes", minutes) : t("ageHours", Math.floor(minutes / 60));
	};
	return (
		<section className={styles.group} aria-label={row.name}>
			<div className={styles.heading}>
				<h2>
					{repoUrl ? (
						<a href={repoUrl} target="_blank" rel="noreferrer">
							{row.name}
						</a>
					) : (
						row.name
					)}
				</h2>
				{stale && (
					<small>
						{t("stale")} · {stamp(row.at)}
					</small>
				)}
				{!row.items.length && row.active >= now - DAY && <small>{t("activity", age(row.active))}</small>}
				{(display.issues || display.pulls) && row.partial && <small>{t("partial")}</small>}
				{(display.issues || display.pulls) && row.clipped && <small>{t("clipped")}</small>}
			</div>
			{row.active >= now - DAY && <History name={row.name} days={row.days} display={display} />}
			{items.length > 0 && (
				// GitHub Tracker's table: number and title, then fixed columns, so ages and actions line up across rows.
				<table className={styles.work} aria-label={t("itemList", row.name)}>
					{items.map((item) => {
						const url = repoUrl && itemUrl(repoUrl, item);
						const expiresAt = expiry(item);
						const kind = t(item.pr ? "pr" : "issue");
						const key = issueKey(row.name, item);
						const open = canRead && detail === key;
						const inspector = `${id}-${item.pr ? "pr" : "issue"}-${item.number}`;
						const metadata = [
							item.state && t(rowStates[item.state]),
							item.comments !== undefined && t("comments", item.comments),
							item.created >= now - DAY && t("fresh"),
						]
							.filter(Boolean)
							.join(" · ");
						return (
							<tbody key={key}>
								<tr>
									<td>
										<div className={styles.item}>
											<small className={styles.number} id={`${inspector}-number`}>
												{kind} #{item.number}
											</small>{" "}
											{metadata && (
												<small className={styles.meta} id={`${inspector}-meta`} title={metadata}>
													{metadata}
												</small>
											)}
											{url ? (
												<a
													className={styles.title}
													href={url}
													aria-describedby={`${inspector}-number${metadata ? ` ${inspector}-meta` : ""}`}
													rel="noreferrer"
													target="_blank"
												>
													{item.title}
												</a>
											) : (
												<span className={styles.title}>{item.title}</span>
											)}
										</div>
									</td>
									<td className={styles.slot}>
										{url && canRead && (
											<IconButton
												density="compact"
												hierarchy="tertiary"
												aria-label={t("detailsLabel", row.name, kind, item.number)}
												title={t(open ? "hideDetails" : "showDetails")}
												aria-expanded={open}
												aria-controls={open ? inspector : undefined}
												disabled={!open && rateLimited}
												onClick={() => onDetail(key)}
											>
												{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
											</IconButton>
										)}
									</td>
									<td className={styles.age}>
										<time title={stamp(item.updated)} dateTime={new Date(item.updated).toISOString()}>
											{age(item.updated)}
										</time>
									</td>
									<td className={`${styles.slot} ${styles.shareSlot}`}>
										{url &&
											expiresAt > checkedAt &&
											send?.({
												t,
												source: t("title"),
												context: url,
												allowNote: false,
												guard: {
													authorize: (ctx) =>
														client.checkPublic(
															{ binding, repo: row.name, number: item.number, pr: item.pr },
															ctx,
														),
													denied: t("shareDenied"),
												},
												expiresAt,
												compact: true,
												triggerLabel: t("sendReference", row.name, kind, item.number),
											})}
									</td>
								</tr>
								{open && (
									<tr>
										<td colSpan={4}>
											<ItemInspector
												id={inspector}
												client={client}
												binding={binding}
												repo={row.name}
												number={item.number}
												pr={item.pr}
											/>
										</td>
									</tr>
								)}
							</tbody>
						);
					})}
				</table>
			)}
			{enabled.length > PREVIEW && (
				<div>
					<Button
						hierarchy="tertiary"
						density="compact"
						aria-expanded={expanded}
						onClick={() => onToggle(row.name)}
					>
						{expanded ? t("less") : t("more", enabled.length - PREVIEW)}
					</Button>
				</div>
			)}
			<div className={styles.codeActivity}>
				{display.commits && (
					<section className={styles.activityList} aria-labelledby={`${id}-commits`}>
						<h3 id={`${id}-commits`}>{row.commits ? t("commitsOn", row.commits.branch) : t("commits")}</h3>
						<FeedNote
							kind="commits"
							state={row.code?.commits}
							stale={stale}
							now={now}
							count={row.commits?.rows.length ?? 0}
						/>
						{row.commits && row.commits.rows.length > 0 && (
							<table
								className={`${styles.activityTable} ${styles.commitTable}`}
								aria-labelledby={`${id}-commits`}
							>
								<thead>
									<tr>
										<th scope="col" colSpan={2}>
											{t("commitColumn")}
										</th>
										<th scope="col" className={styles.commitAuthor}>
											{t("commitAuthor")}
										</th>
										<th scope="col" className={styles.activityNumber}>
											{t("pushAge")}
										</th>
									</tr>
								</thead>
								{row.commits.rows.map(({ sha, title, author, at }) => {
									const short = sha.slice(0, 10);
									const key = commitKey(row.name, sha);
									const open = canRead && detail === key;
									const inspector = `${id}-${sha}`;
									const link =
										repoUrl && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)
											? `${repoUrl}/commit/${sha}`
											: null;
									const subject = title || t("unnamedCommit");
									// The message keeps its own column beside the hash at every width.
									const label = (
										<>
											<code className={styles.revision}>{short}</code>{" "}
											<span className={styles.message}>{subject}</span>
										</>
									);
									return (
										<tbody key={sha}>
											<tr>
												<td>
													<div className={styles.commit}>
														{link ? (
															<a
																className={styles.commitLink}
																href={link}
																title={subject}
																rel="noreferrer"
																target="_blank"
															>
																{label}
															</a>
														) : (
															<span className={styles.commitLink} title={subject}>
																{label}
															</span>
														)}
														{author && <small className={styles.foldedAuthor}>{author}</small>}
													</div>
												</td>
												<td className={styles.slot}>
													{link && canRead && (
														<IconButton
															density="compact"
															hierarchy="tertiary"
															aria-label={t("commitDiff", short)}
															title={t(open ? "hideDiff" : "viewDiff")}
															aria-expanded={open}
															aria-controls={open ? inspector : undefined}
															disabled={!open && rateLimited}
															onClick={() => onDetail(key)}
														>
															<svg
																aria-hidden="true"
																width="24"
																height="24"
																viewBox="0 0 24 24"
																fill="none"
																stroke="currentColor"
																strokeWidth="1.8"
																strokeLinecap="round"
																strokeLinejoin="round"
																focusable="false"
															>
																<path d="M6 3.5h8l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" />
																<path d="M14 3.5v4h4M8 11h5m-2.5-2.5v5M8 17h5" />
															</svg>
														</IconButton>
													)}
												</td>
												<td className={styles.commitAuthor}>
													<span className={styles.cellText} title={author || undefined}>
														{author || "—"}
													</span>
												</td>
												<td className={styles.activityNumber}>
													<time title={t("committedAt", stamp(at))} dateTime={new Date(at).toISOString()}>
														{age(at)}
													</time>
												</td>
											</tr>
											{open && (
												<tr>
													<td colSpan={4}>
														<DiffPreview
															client={client}
															binding={binding}
															repo={row.name}
															commit={sha}
															id={inspector}
														/>
													</td>
												</tr>
											)}
										</tbody>
									);
								})}
							</table>
						)}
					</section>
				)}
				<section className={styles.activityList} aria-labelledby={`${id}-pushes`}>
					<h3 id={`${id}-pushes`}>{t("pushes")}</h3>
					<FeedNote
						kind="pushes"
						state={row.code?.pushes}
						stale={stale}
						now={now}
						count={row.pushes?.rows.length ?? 0}
						limited={row.pushes?.limited}
					/>
					{row.pushes && row.pushes.rows.length > 0 && (
						<PushTable rows={row.pushes.rows} heading={`${id}-pushes`} age={age} />
					)}
				</section>
			</div>
			{row.releases && row.releases.length > 0 && (
				<section className={styles.activityList} aria-labelledby={`${id}-releases`}>
					<h3 id={`${id}-releases`}>
						{repoUrl ? (
							<a href={`${repoUrl}/releases`} rel="noreferrer" target="_blank">
								{t("releases")}
							</a>
						) : (
							t("releases")
						)}
					</h3>
					<table className={styles.activityTable} aria-labelledby={`${id}-releases`}>
						<tbody>
							{row.releases.map(({ id, tag, title, at }) => (
								<tr key={id}>
									<td className={styles.releaseTag}>
										<code className={styles.revision}>{tag}</code>
									</td>
									<td>
										{title && title !== tag && (
											<span className={styles.cellText} title={title}>
												{title}
											</span>
										)}
									</td>
									<td className={styles.activityNumber}>
										<time dateTime={new Date(at).toISOString()}>{age(at)}</time>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			)}
		</section>
	);
});
function PushTable({ rows, heading, age }: { rows: Pushes["rows"]; heading: string; age: (at: number) => string }) {
	const { t } = useMessages(messages);
	const groups = new Map<string, Pushes["rows"]>();
	// Sort before grouping so insertion order also puts the newest branch group first.
	for (const push of rows.toSorted((a, b) => b.at - a.at)) {
		const group = groups.get(push.branch);
		if (group) group.push(push);
		else groups.set(push.branch, [push]);
	}
	return (
		<div className={styles.pushTableScroll}>
			<table className={styles.pushTable} aria-labelledby={heading}>
				<thead>
					<tr>
						<th scope="col" className={styles.pushBranch}>
							{t("pushBranch")}
						</th>
						<th scope="col">{t("pushActor")}</th>
						<th scope="col" className={styles.pushNumber} title={t("pushCountsNote")}>
							{t("pushCommits")}
						</th>
						<th scope="col" className={styles.pushNumber}>
							{t("pushAge")}
						</th>
					</tr>
				</thead>
				{Array.from(groups, ([branch, events]) => (
					<tbody key={branch}>
						{events.map(({ id, at, author, count }, index) => (
							<tr key={id}>
								{index === 0 && (
									<th scope="rowgroup" rowSpan={events.length}>
										<code className={styles.pushText} title={branch}>
											{branch}
										</code>
									</th>
								)}
								<td>
									<span className={styles.pushText} title={author || t("pushActorUnknown")}>
										{author || "—"}
									</span>
								</td>
								<td className={styles.pushNumber}>{count}</td>
								<td className={styles.pushNumber}>
									<time title={t("pushedAt", stamp(at))} dateTime={new Date(at).toISOString()}>
										{age(at)}
									</time>
								</td>
							</tr>
						))}
					</tbody>
				))}
			</table>
		</div>
	);
}
function FeedNote({
	kind,
	state,
	stale,
	now,
	count,
	limited,
}: {
	kind: "commits" | "pushes";
	state: Feed | undefined;
	stale: boolean;
	now: number;
	count: number;
	limited?: boolean | undefined;
}) {
	const { t } = useMessages(messages);
	if (!state) return <small>{t("feedWaiting")}</small>;
	if (state.at !== undefined && (stale || state.status === "failed" || state.at < now - DAY)) {
		return (
			<small>
				{t("feedStale", stamp(state.at))}
				{count === 0 && ` · ${t("feedStaleEmpty")}`}
			</small>
		);
	}
	switch (state.status) {
		case "ready":
			return limited ? (
				<small>{t("feedPushLimit")}</small>
			) : count === 0 ? (
				<small>{t(kind === "commits" ? "feedNoCommits" : "feedNoPushes")}</small>
			) : null;
		case "failed":
			return <small>{t("feedFailed")}</small>;
		case "no-code":
			return <small>{t("feedDisabled")}</small>;
		case "no-branch":
			return <small>{t("feedNoBranch")}</small>;
		case "empty":
			return <small>{t("feedEmptyRepo")}</small>;
		case "unavailable":
			return <small>{t("feedUnavailable")}</small>;
	}
}

const hours = Array.from({ length: 24 }, (_, n) => ({ value: String(n), label: `${String(n).padStart(2, "0")}:00` }));
const fullName = (name: string) => name;
function owners(repos: readonly string[]) {
	return [...Map.groupBy(repos, (name) => name.slice(0, name.indexOf("/")))].map(([owner, items]) => ({
		key: owner,
		label: owner,
		items,
	}));
}
function TrackingPreferences({ client, state }: Props) {
	const { t } = useMessages(messages);
	const { settings } = state;
	const [names, setNames] = useState<readonly string[]>([]);
	const { run, error, pending } = useAction(client);
	const listed = useRef<Client>(undefined);
	const save = useAction();
	const available = useMemo(() => {
		const trackedNames = new Set(settings.repos.map((name) => name.toLowerCase()));
		return owners(names.filter((name) => !trackedNames.has(name.toLowerCase())));
	}, [names, settings.repos]);
	const tracked = useMemo(() => owners(settings.repos), [settings.repos]);
	const configure = (patch: Partial<Settings>) =>
		save.run(async (ctx) => {
			try {
				if (
					await client.configure(
						{ ...settings, ...patch, binding: state.binding, revision: state.settingsRevision },
						ctx,
					)
				)
					return;
			} catch {
				/* Do not show the upstream response. */
			}
			throw new Error(t("saveFailed"));
		});
	const load = useCallback(
		async (force = false) => {
			const result = await run(async (ctx) => {
				try {
					return await client.discover({ force }, ctx);
				} catch {
					throw new Error(t("discoverFailed"));
				}
			});
			if (result.kind === "done" && listed.current === client) setNames(result.value);
		},
		[client, run, t],
	);
	useEffect(() => {
		if (listed.current === client) return;
		listed.current = client;
		void load();
	}, [client, load]);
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
			<LoadingStatus label={pending ? t("loading") : undefined} />
			<ErrorLine text={error} />
			<ErrorLine text={save.error} />
			{/* A newer server selection invalidates pending local selections, not just the next RPC. */}
			<TransferPicker<string>
				key={state.settingsRevision}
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

type WriteKind = "create" | "fork" | "edit";
type Proposal = {
	kind: WriteKind;
	binding: string;
	owner: string;
	name: string;
	source?: string;
	description?: string;
	website?: string;
	expectedDescription?: string;
	expectedWebsite?: string;
};
const writeLabels = { create: "createRepo", fork: "forkRepo", edit: "editRepo" } as const;
const writeConsequences = { create: "createConsequence", fork: "forkConsequence", edit: "editConsequence" } as const;

function RepositoryActions({ client, state, origin }: Props & { origin: string }) {
	const { t } = useMessages(messages);
	const [kind, setKind] = useState<WriteKind>();
	const [owner, setOwner] = useState(state.account);
	const [name, setName] = useState("");
	const [source, setSource] = useState("");
	const [description, setDescription] = useState("");
	const [website, setWebsite] = useState("");
	const [baseline, setBaseline] = useState<Repo>();
	const [proposal, setProposal] = useState<Proposal>();
	const [notice, setNotice] = useState<{ failed: boolean; text: string }>();
	const [formError, setFormError] = useState<string>();
	const tried = useRef<Proposal>(undefined);
	const writeAction = useAction(client);
	const tracked = state.settings.repos.filter((repo) => repoParts(repo));
	const edits = state.rows.filter(
		(row) => state.settings.repos.includes(row.name) && !state.failed.includes(row.name) && repoParts(row.name),
	);
	const trigger = useRef<HTMLButtonElement>(null);
	const chosenAction = useRef<WriteKind>(undefined);
	const formHeading = useRef<HTMLHeadingElement>(null);
	const wasEditing = useRef(false);
	useLayoutEffect(() => {
		if (kind) formHeading.current?.focus();
		else if (wasEditing.current) trigger.current?.focus();
		wasEditing.current = Boolean(kind);
	}, [kind]);
	const closeDraft = () => {
		setKind(undefined);
		setBaseline(undefined);
		setProposal(undefined);
		setFormError(undefined);
	};
	const start = (next: WriteKind) => {
		setOwner(state.account);
		setName("");
		setSource("");
		setDescription("");
		setWebsite("");
		setNotice(undefined);
		setKind(next);
	};
	const review = () => {
		if (!kind || proposal || !state.binding) return;
		setFormError(undefined);
		const editTarget = baseline && edits.some((row) => row.name === baseline.name) ? repoParts(baseline.name) : null;
		const target = kind === "edit" ? editTarget : repoParts(`${owner.trim()}/${name.trim()}`);
		if (!target) return setFormError(t(kind === "edit" ? "chooseEdit" : "invalidTarget"));
		const next: Proposal = { binding: state.binding, kind, owner: target[0], name: target[1] };
		if (kind === "fork") {
			if (!tracked.includes(source)) return setFormError(t("invalidSource"));
			next.source = source;
		} else if (kind === "create") {
			if (description) next.description = description;
		} else {
			const site = website.trim();
			if (website !== baseline?.website) {
				const url = site ? URL.parse(site) : null;
				if (site && (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password))
					return setFormError(t("invalidWebsite"));
				next.website = site;
				next.expectedWebsite = baseline?.website ?? "";
			}
			if (description !== baseline?.description) {
				next.description = description;
				next.expectedDescription = baseline?.description ?? "";
			}
			if (next.website === undefined && next.description === undefined) return setFormError(t("noChanges"));
		}
		setProposal(next);
	};
	const confirm = async (ctx: Context) => {
		if (!proposal || tried.current === proposal || proposal.binding !== state.binding) return;
		if (proposal.kind === "edit" && !edits.some((row) => row.name === `${proposal.owner}/${proposal.name}`)) {
			setFormError(t("chooseEdit"));
			return;
		}
		if (proposal.kind === "fork" && !tracked.includes(proposal.source ?? "")) {
			setFormError(t("invalidSource"));
			return;
		}
		tried.current = proposal;
		const result = await writeAction.run(() => client.write(proposal, ctx));
		if (result.kind === "done" && result.value) {
			setNotice({
				failed: false,
				text: t(proposal.kind === "fork" ? "forkAccepted" : "writeDone", `${proposal.owner}/${proposal.name}`),
			});
			closeDraft();
		} else {
			// The server sends only allowlisted write refusals, never upstream bodies. No automatic retry.
			setNotice({ failed: true, text: result.kind === "failed" ? result.error : t("writeFailed") });
		}
	};
	if (!state.binding) return null;
	return (
		<section className={styles.form} aria-label={t("repositoryActions")}>
			<RowNote>{t("repositoryActionsNote", state.account)}</RowNote>
			<div className={styles.actions} hidden={Boolean(kind)}>
				<Menu.Root
					onOpenChangeComplete={(open) => {
						if (open || !chosenAction.current) return;
						const next = chosenAction.current;
						chosenAction.current = undefined;
						start(next);
					}}
				>
					<Menu.Trigger
						render={<Button ref={trigger} density="compact" hierarchy="secondary" iconEnd={<ExpandMoreIcon />} />}
					>
						{t("repositoryActions")}
					</Menu.Trigger>
					<Menu.Portal>
						<Menu.Positioner sideOffset={4} align="start">
							<Menu.Popup>
								{(Object.keys(writeLabels) as WriteKind[]).map((next) => (
									<Menu.Item
										key={next}
										disabled={(next === "edit" && !edits.length) || (next === "fork" && !tracked.length)}
										onClick={() => {
											chosenAction.current = next;
										}}
									>
										{t(writeLabels[next])}
									</Menu.Item>
								))}
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			</div>
			{notice && (notice.failed ? <ErrorLine text={notice.text} /> : <output>{notice.text}</output>)}
			{kind && (
				<form
					className={styles.form}
					onSubmit={(event) => {
						event.preventDefault();
						review();
					}}
				>
					<h3 tabIndex={-1} ref={formHeading}>
						{t(writeLabels[kind])}
					</h3>
					{kind === "edit" ? (
						<RowList>
							<PickRow
								label={t("repository")}
								presentation="dropdown"
								value={baseline?.name ?? ""}
								options={[
									{ value: "", label: t("chooseRepository") },
									...edits.map((row) => ({ value: row.name, label: row.name })),
								]}
								onPick={(selected) => {
									const repo = edits.find((row) => row.name === selected);
									setBaseline(repo);
									setDescription(repo?.description ?? "");
									setWebsite(repo?.website ?? "");
								}}
							/>
						</RowList>
					) : (
						<>
							{kind === "fork" && (
								<RowList>
									<PickRow
										label={t("sourceRepo")}
										presentation="dropdown"
										value={source}
										options={[
											{ value: "", label: t("chooseRepository") },
											...tracked.map((repo) => ({ value: repo, label: repo })),
										]}
										onPick={setSource}
									/>
								</RowList>
							)}
							<div className={styles.fields}>
								<Field.Root>
									<Field.Label>{t("destinationOwner")}</Field.Label>
									<Input required value={owner} onValueChange={setOwner} maxLength={100} />
								</Field.Root>
								<Field.Root>
									<Field.Label>{t("repoName")}</Field.Label>
									<Input required value={name} onValueChange={setName} maxLength={100} />
								</Field.Root>
							</div>
						</>
					)}
					{(kind === "create" || (kind === "edit" && baseline)) && (
						<>
							<Field.Root>
								<Field.Label>{t("repoDescription")}</Field.Label>
								<TextArea value={description} onValueChange={setDescription} maxLength={255} />
							</Field.Root>
							{kind === "edit" && (
								<Field.Root>
									<Field.Label>{t("repoWebsite")}</Field.Label>
									<Input value={website} onValueChange={setWebsite} maxLength={2048} />
								</Field.Root>
							)}
						</>
					)}
					{kind === "create" && <RowNote>{t("createConsequence")}</RowNote>}
					<ErrorLine text={formError} />
					<div className={styles.actions}>
						<Button type="button" hierarchy="secondary" onClick={closeDraft}>
							{t("cancel")}
						</Button>
						<Button
							type="submit"
							aria-haspopup="dialog"
							disabled={(kind === "edit" && !baseline) || (kind === "fork" && !tracked.includes(source))}
						>
							{t("review")}
						</Button>
					</div>
				</form>
			)}
			{proposal && (
				<ConfirmSheet
					title={t(writeLabels[proposal.kind])}
					text={t(writeConsequences[proposal.kind])}
					act={t("confirmWrite", t(writeLabels[proposal.kind]))}
					danger={false}
					onConfirm={confirm}
					onClose={() => setProposal(undefined)}
				>
					<dl className={styles.summary}>
						<dt>{t("origin")}</dt>
						<dd>{origin}</dd>
						<dt>{t("account")}</dt>
						<dd>{state.account}</dd>
						<dt>{t("destination")}</dt>
						<dd>
							{proposal.owner}/{proposal.name}
						</dd>
						{proposal.source !== undefined && (
							<>
								<dt>{t("sourceRepo")}</dt>
								<dd>{proposal.source}</dd>
							</>
						)}
						{proposal.description !== undefined && (
							<>
								<dt>{t("repoDescription")}</dt>
								<dd>{proposal.description || t("emptyValue")}</dd>
							</>
						)}
						{proposal.website !== undefined && (
							<>
								<dt>{t("repoWebsite")}</dt>
								<dd>{proposal.website || t("emptyValue")}</dd>
							</>
						)}
					</dl>
				</ConfirmSheet>
			)}
		</section>
	);
}

function Preferences({ client, state }: Props) {
	const { t } = useMessages(messages);
	const origin = httpsOrigin(state.origin);
	const [value, setValue] = useState(origin ?? "");
	const draftOrigin = httpsOrigin(value.trim());
	const [token, setToken] = useState("");
	const [allowInsecureTls, setAllowInsecureTls] = useState(false);
	const [error, setError] = useState<string>();
	const [confirmDisconnect, setConfirmDisconnect] = useState(false);
	const [replacement, setReplacement] = useState<{
		origin: string;
		token: string;
		allowInsecureTls: boolean;
		binding: string;
	}>();
	const action = useAction(client);
	const connect = (request: NonNullable<typeof replacement>) => {
		setToken("");
		return action.run(async (ctx) => {
			try {
				if (await client.connect(request, ctx)) return;
			} catch {
				/* Never display submitted credentials or the upstream response. */
			}
			throw new Error(t("connectFailed"));
		});
	};
	const reviewConnect = () => {
		if (action.pending || replacement || !token.trim()) return;
		if (!draftOrigin) return setError(t("invalidOrigin"));
		setError(undefined);
		const request = { origin: draftOrigin, token: token.trim(), allowInsecureTls, binding: state.binding };
		if (origin) setReplacement(request);
		else void connect(request);
	};
	return (
		<div className={styles.prefs}>
			<DisplayPreferences />
			<form
				className={styles.form}
				onSubmit={(event) => {
					event.preventDefault();
					reviewConnect();
				}}
			>
				{origin && <RowNote>{t("connected", state.account, origin)}</RowNote>}
				<Field.Root disabled={action.pending}>
					<Field.Label>{t("origin")}</Field.Label>
					<Input
						required
						value={value}
						onValueChange={(next) => {
							setValue(next);
							setAllowInsecureTls(false);
						}}
						maxLength={300}
						autoComplete="off"
						placeholder="https://git.example.com"
					/>
				</Field.Root>
				<Field.Root disabled={action.pending}>
					<Field.Label>{t("accessToken")}</Field.Label>
					<Input
						required
						type="password"
						autoComplete="new-password"
						value={token}
						onValueChange={setToken}
						maxLength={4096}
					/>
				</Field.Root>
				<RowNote>{t("tokenNote")}</RowNote>
				{draftOrigin && (
					<>
						<RowList>
							<CheckRow
								label={t("allowInsecureTlsLabel")}
								description={t("allowInsecureTlsDescription")}
								checked={allowInsecureTls}
								disabled={action.pending}
								onChange={setAllowInsecureTls}
							/>
						</RowList>
						<RowNote>{t("allowInsecureTlsNote")}</RowNote>
					</>
				)}
				{origin && state.customCa && <RowNote>{t("customCa")}</RowNote>}
				<ErrorLine text={error ?? action.error} />
				<div className={styles.actions}>
					<Button type="submit" pending={action.pending} aria-haspopup={origin ? "dialog" : undefined}>
						{t(origin ? "reconnect" : "connect")}
					</Button>
					{origin && (
						<Button
							type="button"
							hierarchy="secondary"
							disabled={action.pending}
							aria-haspopup="dialog"
							onClick={() => setConfirmDisconnect(true)}
						>
							{t("disconnect")}
						</Button>
					)}
				</div>
			</form>
			{origin && <RepositoryActions client={client} state={state} origin={origin} />}
			{origin && <TrackingPreferences client={client} state={state} />}
			{origin && replacement && (
				<ConfirmSheet
					title={t("reconnectQuestion")}
					text={t("reconnectNote", replacement.origin)}
					act={t("reconnect")}
					onClose={() => setReplacement(undefined)}
					onConfirm={async () => {
						await connect(replacement);
					}}
				/>
			)}
			{origin && confirmDisconnect && (
				<ConfirmSheet
					title={t("disconnectQuestion")}
					text={t("disconnectNote", origin)}
					act={t("disconnect")}
					onClose={() => setConfirmDisconnect(false)}
					onConfirm={async (ctx) => {
						try {
							if (await client.disconnect({ binding: state.binding }, ctx)) return;
						} catch {
							/* Never display the upstream response. */
						}
						throw new Error(t("disconnectFailed"));
					}}
				/>
			)}
		</div>
	);
}
