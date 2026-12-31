import { Button, IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	PickRow,
	RowList,
	RowNote,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { BROWSE_MAX_PAGE, type BrowsePage, type BrowseQuery } from "./contract.ts";
import { type TrackerClient as Client, ItemInspector } from "./item-details.tsx";
import { messages } from "./messages.ts";
import styles from "./tracker.module.css";

type Kind = BrowseQuery["kind"];
type StateFilter = BrowseQuery["state"];
type Navigation = Pick<BrowsePage, "page" | "hasNext">;
type PageAction = "browse" | "previous" | "next";
type Result =
	| { kind: "idle" }
	| { kind: "loading"; from: Navigation | undefined; action: PageAction }
	| { kind: "failed" }
	| { kind: "ready"; page: BrowsePage };

const stamp = (time: number) =>
	new Date(time).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric" });
const rowStates = { open: "stateOpen", closed: "stateClosed", merged: "stateMerged", draft: "stateDraft" } as const;
const visibility = {
	public: "visibilityPublic",
	internal: "visibilityInternal",
	private: "visibilityPrivate",
	unknown: "visibilityUnknown",
} as const;

// Explicit, owner-only paging beyond the recent window. Nothing here polls:
// a page is read only when the owner chooses Browse, Previous or Next, and
// changing any picker discards the page instead of fetching a new one.
// Browsed items get no Send to Agent action; public sharing stays limited to
// the recent, anonymously rechecked rows in the dashboard above.
export function BrowseOlder({
	client,
	binding,
	origin,
	repos,
	rateLimited,
}: {
	client: Client;
	binding: string;
	origin: string;
	repos: readonly string[];
	rateLimited: boolean;
}) {
	const { t } = useMessages(messages);
	const id = useId();
	const [repo, setRepo] = useState(repos[0] ?? "");
	const [kind, setKind] = useState<Kind>("all");
	const [state, setState] = useState<StateFilter>("all");
	const [result, setResult] = useState<Result>({ kind: "idle" });
	const [detail, setDetail] = useState<string>();
	const request = useRef(0);
	const abort = useRef<AbortController>(undefined);

	const start = useRef<HTMLButtonElement>(null);
	const previous = useRef<HTMLButtonElement>(null);
	const next = useRef<HTMLButtonElement>(null);
	const focused = useRef<HTMLButtonElement>(undefined);

	useEffect(
		() => () => {
			request.current++;
			abort.current?.abort();
		},
		[],
	);

	const discard = () => {
		request.current++;
		abort.current?.abort();
		focused.current = undefined;
		setResult({ kind: "idle" });
		setDetail(undefined);
	};
	const loading = result.kind === "loading";
	const ready = result.kind === "ready" ? result.page : undefined;
	const navigation = result.kind === "loading" ? result.from : ready;
	useLayoutEffect(() => {
		if (result.kind === "loading") return;
		const source = focused.current;
		focused.current = undefined;
		if (!source || (source.isConnected && !source.disabled)) return;
		const active = source.ownerDocument.activeElement;
		if (active !== source && active !== source.ownerDocument.body) return;
		[previous.current, next.current, start.current].find((button) => button && !button.disabled)?.focus();
	}, [result]);

	const load = (page: number, action: PageAction, source: HTMLButtonElement) => {
		if (!repo || !binding || rateLimited || loading) return;
		const query: BrowseQuery = { binding, repo, kind, state, page };
		const ticket = ++request.current;
		abort.current?.abort();
		const controller = new AbortController();
		abort.current = controller;
		focused.current = source.ownerDocument.activeElement === source ? source : undefined;
		setDetail(undefined);
		setResult({ kind: "loading", action, from: ready && { page: ready.page, hasNext: ready.hasNext } });
		void client.browse(query, withAbortSignal(controller.signal, BACKGROUND_CONTEXT)).then(
			(pageData) => {
				if (request.current === ticket && !controller.signal.aborted) setResult({ kind: "ready", page: pageData });
			},
			() => {
				if (request.current === ticket && !controller.signal.aborted) setResult({ kind: "failed" });
			},
		);
	};

	const meta = ready
		? [
				t(visibility[ready.repo.visibility]),
				ready.repo.archived && t("archived"),
				ready.repo.defaultBranch && t("defaultBranch", ready.repo.defaultBranch),
				ready.repo.openIssues !== undefined && t("openIssues", ready.repo.openIssues),
				ready.repo.stars !== undefined && t("starCount", ready.repo.stars),
			]
				.filter(Boolean)
				.join(" · ")
		: "";
	return (
		<section className={styles.group} aria-labelledby={`${id}-browse`}>
			<div className={styles.heading}>
				<h2 id={`${id}-browse`}>{t("browseOlder")}</h2>
			</div>
			<RowNote>{t("browseNote")}</RowNote>
			<RowList>
				<PickRow
					label={t("repository")}
					presentation="dropdown"
					value={repo}
					options={repos.map((name) => ({ value: name, label: name }))}
					onPick={(value) => {
						setRepo(value);
						discard();
					}}
				/>
				<PickRow
					label={t("browseKind")}
					presentation="dropdown"
					value={kind}
					options={[
						{ value: "all", label: t("browseAllKinds") },
						{ value: "issues", label: t("browseIssuesOnly") },
						{ value: "pulls", label: t("browsePullsOnly") },
					]}
					onPick={(value) => {
						setKind(value as Kind);
						discard();
					}}
				/>
				<PickRow
					label={t("browseState")}
					presentation="dropdown"
					value={state}
					options={[
						{ value: "all", label: t("browseAllStates") },
						{ value: "open", label: t("browseOpenOnly") },
						{ value: "closed", label: t("browseClosedOnly") },
					]}
					onPick={(value) => {
						setState(value as StateFilter);
						discard();
					}}
				/>
			</RowList>
			<div className={styles.actions}>
				<Button
					density="compact"
					hierarchy="secondary"
					ref={start}
					disabled={!repo || !binding || rateLimited || loading}
					pending={loading && result.action === "browse"}
					onClick={(event) => load(1, "browse", event.currentTarget)}
				>
					{t("browseLoad")}
				</Button>
				<output aria-live="polite">
					{ready &&
						(ready.total === undefined
							? t("browsePage", ready.page)
							: t("browsePageTotal", ready.page, ready.total))}
				</output>
			</div>
			{loading && <LoadingStatus label={t("browseLoading")} />}
			{result.kind === "failed" && <ErrorLine text={t("browseFailed")} />}
			{ready ? (
				<>
					{meta && <small>{meta}</small>}
					{ready.repo.description && <p className={styles.browseDescription}>{ready.repo.description}</p>}
					{ready.items.length ? (
						<table className={styles.work} aria-label={t("browseList", ready.repo.name)}>
							{ready.items.map((item) => {
								const key = `${item.pr ? "pr" : "issue"}:${item.number}`;
								const open = detail === key;
								const inspector = `${id}-${key.replace(":", "-")}`;
								const itemKind = t(item.pr ? "pr" : "issue");
								const metadata = [
									item.state && t(rowStates[item.state]),
									item.comments !== undefined && t("comments", item.comments),
								]
									.filter(Boolean)
									.join(" · ");
								const url = `${origin}/${ready.repo.name.split("/").map(encodeURIComponent).join("/")}/${item.pr ? "pulls" : "issues"}/${item.number}`;
								return (
									<tbody key={key}>
										<tr>
											<td>
												<div className={styles.item}>
													<small className={styles.number} id={`${inspector}-number`}>
														{itemKind} #{item.number}
													</small>{" "}
													{metadata && (
														<small className={styles.meta} id={`${inspector}-meta`} title={metadata}>
															{metadata}
														</small>
													)}
													<a
														className={styles.title}
														href={url}
														aria-describedby={`${inspector}-number${metadata ? ` ${inspector}-meta` : ""}`}
														rel="noreferrer"
														target="_blank"
													>
														{item.title}
													</a>
												</div>
											</td>
											<td className={styles.slot}>
												<IconButton
													density="compact"
													hierarchy="tertiary"
													aria-label={t("detailsLabel", ready.repo.name, itemKind, item.number)}
													title={t(open ? "hideDetails" : "showDetails")}
													aria-expanded={open}
													aria-controls={open ? inspector : undefined}
													disabled={!open && rateLimited}
													onClick={() => setDetail(open ? undefined : key)}
												>
													{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
												</IconButton>
											</td>
											<td className={styles.browseAge}>
												<time
													title={t("updatedAt", stamp(item.updated))}
													dateTime={new Date(item.updated).toISOString()}
												>
													{stamp(item.updated)}
												</time>
											</td>
										</tr>
										{open && (
											<tr>
												<td colSpan={3}>
													<ItemInspector
														id={inspector}
														client={client}
														binding={binding}
														repo={ready.repo.name}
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
					) : (
						<RowNote>{t("browseEmpty")}</RowNote>
					)}
				</>
			) : null}
			{navigation && (
				<div className={styles.actions}>
					<Button
						ref={previous}
						density="compact"
						hierarchy="tertiary"
						disabled={navigation.page <= 1 || rateLimited || loading}
						pending={loading && result.action === "previous"}
						onClick={(event) => load(navigation.page - 1, "previous", event.currentTarget)}
					>
						{t("browsePrevious")}
					</Button>
					<Button
						ref={next}
						density="compact"
						hierarchy="tertiary"
						disabled={!navigation.hasNext || navigation.page >= BROWSE_MAX_PAGE || rateLimited || loading}
						pending={loading && result.action === "next"}
						onClick={(event) => load(navigation.page + 1, "next", event.currentTarget)}
					>
						{t("browseNext")}
					</Button>
				</div>
			)}
		</section>
	);
}
