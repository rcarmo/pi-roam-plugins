import { Button, IconButton, Input } from "@earendil-works/elanor-react";
import { appendedPath, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
	CheckRow,
	ErrorLine,
	NotAvailable,
	PageConnection,
	PickRow,
	RefreshIcon,
	RowList,
	RowSheet,
	SearchField,
	SettingsIcon,
	useAction,
	useHeld,
	useMessages,
	usePageSlot,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { FolderPicker } from "@earendil-works/pi-roam/v1/web/files";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import { FlintVaultPreference } from "./contract.ts";
import { FlintPane, LocalGraphStartSlot } from "./contract.web.ts";
import styles from "./graph.module.css";
import { FlintGraph, type GraphNode, type GraphProjection, type GraphQueryInput } from "./graph-contract.ts";
import { GRAPH_GROUP_MAX, GRAPH_QUERY_MAX } from "./graph-query.ts";
import { DEFAULT_DISPLAY, type Display } from "./graph-render.ts";
import {
	DEFAULT_FILTERS,
	DEFAULT_FORCES,
	GROUP_COLOURS,
	type GraphFilters,
	type GraphForces,
	type Group,
	graphScene,
} from "./graph-scene.ts";
import { type GraphPose, GraphStage } from "./graph-stage.tsx";
import { messages as graphMessages } from "./messages.ts";

type Vault = { readonly machine: MachineId; readonly folder: string };
const TAKE = 40;
const REVISION = ["revision", "watching"] as const;
const CURRENT = ["current"] as const;
const kindLabel = {
	note: "noteKind",
	attachment: "attachmentKind",
	tag: "tagKind",
	missing: "missingKind",
	ambiguous: "ambiguousKind",
} as const;

export function FlintGraphSidePane({ session }: SidePartProps<undefined>) {
	const { t } = useMessages(graphMessages);
	const side = useSessionSide();
	const [intent, setIntent] = usePageSlot(LocalGraphStartSlot, side?.area ?? session);
	const prefHold = useHeld(MyPreferences, { key: FlintVaultPreference.name }, CURRENT);
	const preference =
		prefHold.kind === "ready" ? readPreferenceValue(FlintVaultPreference, prefHold.held.data.current) : undefined;
	const [chosen, setChosen] = useState<{ vault: Vault; center: string | null }>();
	const desired = chosen?.vault || preference || undefined;
	const [machine, setMachine] = useState<MachineId>();
	const machines = useMachines(session);
	const choices =
		machines.kind === "ready"
			? machines.rows
					.filter((row) => row.status !== "unavailable" && (row.access === "read" || row.access === "use"))
					.map(({ machine, name }) => ({ value: machine, label: name }))
			: [];
	const selected = choices.find((row) => row.value === (machine ?? desired?.machine))?.value;
	const admitted = desired && selected === desired.machine ? desired : undefined;
	const sheet = useSheet();
	const shown = usePaneShown();
	const connected = useRegistry(PageConnection) === "connected";
	const pickerKey = connected && shown && selected ? JSON.stringify([session, selected]) : null;
	const pickerLease = useRef<symbol | null>(null);
	const [pickerOpenFor, setPickerOpenFor] = useState<{ key: string; lease: symbol } | null>(null);
	const closePicker = () => {
		pickerLease.current = null;
		setPickerOpenFor(null);
		sheet.close();
	};
	useLayoutEffect(() => {
		if (pickerOpenFor && pickerOpenFor.key !== pickerKey) {
			pickerLease.current = null;
			setPickerOpenFor(null);
		}
	}, [pickerKey, pickerOpenFor]);
	useLayoutEffect(
		() => () => {
			pickerLease.current = null;
		},
		[],
	);

	useEffect(() => {
		if (!intent) return;
		setChosen({ vault: { machine: intent.machine, folder: intent.folder }, center: `note:${intent.path}` });
		setMachine(intent.machine);
		setIntent(undefined);
	}, [intent, setIntent]);
	return (
		<div className={styles.pane} data-flint-graph="">
			<div className={styles.toolbar}>
				<TargetPicker
					items={choices}
					label={t("chooseMachine")}
					placeholder={t("chooseMachine")}
					value={selected ?? null}
					onChange={(next) => {
						closePicker();
						setMachine(next);
					}}
				/>
				<Button
					density="compact"
					disabled={!pickerKey}
					onClick={() => {
						if (!pickerKey) return;
						const lease = Symbol();
						pickerLease.current = lease;
						setPickerOpenFor({ key: pickerKey, lease });
						sheet.open("graph-vault");
					}}
				>
					{t("graphChooseFolder")}
				</Button>
			</div>
			{selected && pickerKey && pickerOpenFor?.key === pickerKey && sheet.isOpen("graph-vault") && (
				<FolderPicker
					workspace={session}
					machine={selected}
					{...(desired?.machine === selected ? { start: desired.folder } : {})}
					onClose={closePicker}
					onPick={(folder) => {
						if (pickerLease.current !== pickerOpenFor.lease) return;
						closePicker();
						setChosen({ vault: { machine: selected, folder }, center: null });
					}}
				/>
			)}
			{!connected ? (
				<NotAvailable />
			) : admitted ? (
				<GraphScope
					key={JSON.stringify([session, admitted.machine, admitted.folder])}
					session={session}
					vault={admitted}
					startCenter={chosen?.center ?? null}
					shown={shown}
				/>
			) : desired && (machine === undefined || machine === desired.machine) ? (
				<ErrorLine text={t("graphUnavailable")} />
			) : (
				<p>{t("graphSelectVault")}</p>
			)}
		</div>
	);
}

function GraphScope({
	session,
	vault,
	startCenter,
	shown,
}: {
	session: SessionId;
	vault: Vault;
	startCenter: string | null;
	shown: boolean;
}) {
	const { t } = useMessages(graphMessages);
	const side = useSessionSide();
	const hold = useHeld(FlintGraph, { session, ...vault }, REVISION);
	const ready = shown && hold.kind === "ready" ? hold.held : undefined;
	const revision = ready?.data.revision;
	const active = revision !== undefined;
	const denied = hold.kind === "failed" || hold.kind === "unavailable";
	const pose = useRef<GraphPose>({ camera: null, layout: null });
	const loadAction = useAction(ready);
	const openAction = useAction(ready);
	const [query, setQuery] = useState("");
	const [exclude, setExclude] = useState("");
	const [groups, setGroups] = useState<(Group & { key: number })[]>([]);
	const groupId = useRef(0);
	const [filters, setFilters] = useState<GraphFilters>({ ...DEFAULT_FILTERS, center: startCenter });
	const [display, setDisplay] = useState<Display>(DEFAULT_DISPLAY);
	const [forces, setForces] = useState<GraphForces>(DEFAULT_FORCES);
	const [paused, setPaused] = useState(false);
	const [list, setList] = useState(false);
	const [nodeSearch, setNodeSearch] = useState("");
	const [page, setPage] = useState(0);
	const [selected, setSelected] = useState<string | null>(startCenter);
	const [reveal, setReveal] = useState<{ id: string; sequence: number } | null>(null);
	const [setting, setSetting] = useState(false);
	const [manual, setManual] = useState(0);
	const [poll, setPoll] = useState(0);
	const seenManual = useRef(0);
	const [response, setResponse] = useState<{ request: string; data: GraphProjection } | null>(null);
	const [failure, setFailure] = useState<{ request: string; syntax: boolean } | null>(null);
	const [cutoff, setCutoff] = useState<number | null>(null);
	const [playing, setPlaying] = useState(false);
	const animationTime = useRef(0);
	const [pageVisible, setPageVisible] = useState(() => !document.hidden);
	useEffect(() => {
		const update = () => setPageVisible(!document.hidden);
		document.addEventListener("visibilitychange", update);
		return () => document.removeEventListener("visibilitychange", update);
	}, []);
	const requestGroups = groups.map(({ query }) => query);
	const request = JSON.stringify([query, exclude, requestGroups, revision, manual, poll]);
	const latestRequest = useRef(request);
	useLayoutEffect(() => {
		latestRequest.current = request;
	}, [request]);
	const start = useEffectEvent((input: GraphQueryInput, key: string, manualId: number, signal: AbortSignal) => {
		if (!ready || signal.aborted) return;
		void loadAction.overlap(async (ctx) => {
			try {
				const data = await ready.plain.snapshot(input, withAbortSignal(signal, ctx));
				if (!signal.aborted && latestRequest.current === key) {
					seenManual.current = manualId;
					setResponse({ request: key, data });
					setFailure(null);
				}
			} catch (error) {
				if (!signal.aborted && latestRequest.current === key) {
					setResponse(null);
					setFailure({ request: key, syntax: error instanceof Error && error.message.includes("search") });
				}
			}
		});
	});
	useLayoutEffect(() => {
		if (denied) {
			pose.current = { camera: null, layout: null };
			setSelected(null);
			setReveal(null);
			setFilters((current) => (current.center ? { ...current, center: null } : current));
		}
		if (revision === undefined) {
			setResponse(null);
			setPlaying(false);
			return;
		}
		const abort = new AbortController();
		const [q, x, g] = JSON.parse(request) as [string, string, string[]];
		const timer = setTimeout(() => {
			const refresh = manual !== seenManual.current;
			start({ query: q, exclude: x, groups: g, refresh }, request, manual, abort.signal);
		}, 180);
		return () => {
			clearTimeout(timer);
			abort.abort();
		};
	}, [request, revision, manual, denied]);
	const fallbackRefresh = active && (!ready?.data.watching || !response?.data.watching);
	useEffect(() => {
		if (!fallbackRefresh) return;
		const timer = setInterval(() => {
			if (!document.hidden) setPoll((n) => n + 1);
		}, 31_000);
		return () => clearInterval(timer);
	}, [fallbackRefresh]);
	useEffect(() => {
		if (startCenter) {
			setFilters((f) => ({ ...f, center: startCenter }));
			setSelected(startCenter);
		}
	}, [startCenter]);
	const valid = ready && response && failure?.request !== request ? response.data : null;
	const dates = useMemo(() => {
		let min = Infinity,
			max = -Infinity;
		for (const { modified } of valid?.nodes ?? [])
			if (modified !== null) {
				min = Math.min(min, modified);
				max = Math.max(max, modified);
			}
		return Number.isFinite(min) ? { min, max } : null;
	}, [valid]);
	useEffect(() => {
		if (!playing || !dates || !shown || !pageVisible) return;
		let last = performance.now();
		const interval = setInterval(() => {
			const now = performance.now();
			animationTime.current += now - last;
			last = now;
			const progress = Math.min(1, animationTime.current / 8000);
			setCutoff(dates.min + (dates.max - dates.min) * progress);
			if (progress === 1) setPlaying(false);
		}, 200);
		return () => clearInterval(interval);
	}, [playing, dates, shown, pageVisible]);
	const scene = useMemo(() => (valid ? graphScene(valid, filters, cutoff) : null), [valid, filters, cutoff]);
	const nodes = useMemo(() => new Map(scene?.nodes.map((node) => [node.id, node]) ?? []), [scene]);
	const note = selected ? nodes.get(selected) : undefined;
	const results = useMemo(() => {
		const needle = nodeSearch.trim().toLowerCase();
		return scene?.nodes.filter((node) => (node.path ?? node.label).toLowerCase().includes(needle)) ?? [];
	}, [scene, nodeSearch]);
	const pages = Math.max(1, Math.ceil(results.length / TAKE));
	const pageHere = Math.min(page, pages - 1);
	const beginLocal = (id: string) => {
		if (nodes.get(id)?.kind !== "note") return;
		setSelected(id);
		setFilters((f) => ({ ...f, center: id }));
		setReveal((old) => ({ id, sequence: (old?.sequence ?? 0) + 1 }));
	};
	const centre = (id: string) => {
		setSelected(id);
		setReveal((old) => ({ id, sequence: (old?.sequence ?? 0) + 1 }));
		setList(false);
	};
	const scopeOpen = useRef<AbortController | null>(null);
	useLayoutEffect(() => {
		if (!ready) return;
		const controller = new AbortController();
		scopeOpen.current = controller;
		return () => controller.abort();
	}, [ready]);
	const open = (id: string) => {
		const node = nodes.get(id);
		const signal = scopeOpen.current?.signal;
		if (!ready || !side || node?.kind !== "note" || !node.path || !signal || signal.aborted) return;
		const path = node.path;
		void openAction.run(async (ctx) => {
			const approved = await ready.plain.note({ path }, withAbortSignal(signal, ctx));
			const full = appendedPath(vault.folder, approved.path);
			if (full && approved.path === path && !signal.aborted)
				side.open(FlintPane, { machine: vault.machine, path: full });
		});
	};
	if (!shown) return null;
	if (hold.kind === "loading") return <LoadingStatus label={t("graphLoading")} />;
	if (hold.kind === "failed") return <ErrorLine text={t("graphUnavailable")} />;
	if (hold.kind === "unavailable") return <NotAvailable />;
	const selectedLinks =
		note && scene
			? { incoming: scene.incoming.get(note.id) ?? [], outgoing: scene.outgoing.get(note.id) ?? [] }
			: null;
	const changing = response?.request !== request && failure?.request !== request;
	const groupCounts = groups.map(
		(_, i) => scene?.nodes.reduce((count, node) => count + (scene.groups.get(node.id) === i ? 1 : 0), 0) ?? 0,
	);
	const setFlag = <K extends keyof GraphFilters>(key: K, value: GraphFilters[K]) =>
		setFilters((old) => ({ ...old, [key]: value }));
	const reset = () => {
		setQuery("");
		setExclude("");
		setGroups([]);
		setForces(DEFAULT_FORCES);
		setDisplay(DEFAULT_DISPLAY);
		setFilters({ ...DEFAULT_FILTERS, center: filters.center });
		setPaused(false);
		setPlaying(false);
		setCutoff(null);
	};
	const dateLabel = cutoff === null ? undefined : new Date(cutoff).toLocaleDateString();
	return (
		<>
			<div className={styles.toolbar}>
				<Button density="compact" aria-pressed={filters.center === null} onClick={() => setFlag("center", null)}>
					{t("global")}
				</Button>
				<Button
					density="compact"
					aria-pressed={filters.center !== null}
					disabled={!note || note.kind !== "note"}
					onClick={() => {
						if (note) beginLocal(note.id);
					}}
				>
					{t("local")}
				</Button>
				<div className={styles.search}>
					<SearchField
						autoFocus={false}
						value={query}
						onChange={(next) => setQuery(next.slice(0, GRAPH_QUERY_MAX))}
						placeholder={t("search")}
						clearLabel={t("clearSearch")}
					/>
				</div>
				<Button density="compact" aria-pressed={list} onClick={() => setList(!list)}>
					{list ? t("canvas") : t("list")}
				</Button>
				<IconButton
					density="compact"
					aria-label={t("refresh")}
					title={t("refresh")}
					disabled={loadAction.pending}
					onClick={() => setManual((n) => n + 1)}
				>
					<RefreshIcon />
				</IconButton>
				<IconButton
					density="compact"
					aria-label={t("settings")}
					title={t("settings")}
					onClick={() => setSetting(true)}
				>
					<SettingsIcon />
				</IconButton>
			</div>
			{setting && (
				<RowSheet
					title={t("settings")}
					line={t("searchHelp")}
					Icon={SettingsIcon}
					onClose={() => setSetting(false)}
				>
					{() => (
						<div className={styles.settings}>
							<details open>
								<summary>{t("filters")}</summary>
								<p className={styles.help}>{t("searchHelp")}</p>
								<Input
									aria-label={t("exclude")}
									placeholder={t("exclude")}
									maxLength={GRAPH_QUERY_MAX}
									value={exclude}
									onChange={(e) => setExclude(e.currentTarget.value)}
								/>
								<RowList>
									{(["tags", "attachments", "existing", "orphans"] as const).map((key) => (
										<CheckRow
											key={key}
											label={t(key)}
											checked={filters[key]}
											onChange={(checked) => setFlag(key, checked)}
										/>
									))}
								</RowList>
							</details>
							<details>
								<summary>{t("groups")}</summary>
								{groups.map((group, index) => {
									const update = (next: Partial<Group>) =>
										setGroups((all) =>
											all.map((entry) => (entry.key === group.key ? { ...entry, ...next } : entry)),
										);
									const move = (step: number) =>
										setGroups((all) => {
											const next = [...all];
											const other = next[index + step];
											if (other) {
												next[index + step] = group;
												next[index] = other;
											}
											return next;
										});
									return (
										<div key={group.key} className={styles.group}>
											<Input
												aria-label={t("groupQuery", index + 1)}
												placeholder={t("groupQuery", index + 1)}
												maxLength={GRAPH_QUERY_MAX}
												value={group.query}
												onChange={(e) => update({ query: e.currentTarget.value })}
											/>
											<PickRow
												presentation="dropdown"
												label={t("groupColour", index + 1)}
												value={group.colour}
												options={GROUP_COLOURS.map((value) => ({ value, label: t(value) }))}
												onPick={(colour) => update({ colour })}
											/>
											<div className={styles.groupActions}>
												<Button
													density="compact"
													aria-label={t("graphMoveUp", index + 1)}
													disabled={!index}
													onClick={() => move(-1)}
												>
													↑
												</Button>
												<Button
													density="compact"
													aria-label={t("graphMoveDown", index + 1)}
													disabled={index === groups.length - 1}
													onClick={() => move(1)}
												>
													↓
												</Button>
												<Button
													density="compact"
													aria-label={t("removeGroup", index + 1)}
													onClick={() =>
														setGroups((all) => all.filter((entry) => entry.key !== group.key))
													}
												>
													×
												</Button>
											</div>
										</div>
									);
								})}
								<Button
									density="compact"
									disabled={groups.length >= GRAPH_GROUP_MAX}
									onClick={() => {
										const key = ++groupId.current;
										setGroups((all) => [
											...all,
											{ query: "", colour: GROUP_COLOURS[all.length % GROUP_COLOURS.length]!, key },
										]);
									}}
								>
									{t("addGroup")}
								</Button>
							</details>
							<details>
								<summary>{t("display")}</summary>
								<CheckRow
									label={t("arrows")}
									checked={display.arrows}
									onChange={(arrows) => setDisplay((old) => ({ ...old, arrows }))}
								/>
								{(["nodeSize", "linkSize", "fade"] as const).map((key) => (
									<Range
										key={key}
										label={t(key)}
										value={display[key]}
										min={0.2}
										max={4}
										step={0.1}
										onChange={(value) => setDisplay((old) => ({ ...old, [key]: value }))}
									/>
								))}
							</details>
							<details>
								<summary>{t("forces")}</summary>
								<CheckRow label={t("pause")} checked={paused} onChange={setPaused} />
								{(["center", "repel", "link", "distance"] as const).map((key) => (
									<Range
										key={key}
										label={t(key)}
										value={forces[key]}
										min={key === "distance" ? 16 : 0}
										max={key === "distance" ? 180 : 1}
										step={key === "distance" ? 1 : 0.05}
										onChange={(value) => setForces((old) => ({ ...old, [key]: value }))}
									/>
								))}
							</details>
							<Button density="compact" onClick={reset}>
								{t("defaults")}
							</Button>
						</div>
					)}
				</RowSheet>
			)}
			{filters.center && (
				<div className={styles.toolbar}>
					<Range
						label={t("depth")}
						value={filters.depth}
						min={1}
						max={5}
						step={1}
						onChange={(depth) => setFlag("depth", depth)}
					/>
					<PickRow
						presentation="dropdown"
						label={t("direction")}
						value={filters.direction}
						options={(["both", "incoming", "outgoing"] as const).map((value) => ({ value, label: t(value) }))}
						onPick={(value) => setFlag("direction", value)}
					/>
					<CheckRow
						label={t("neighbourLinks")}
						checked={filters.neighbourLinks}
						onChange={(value) => setFlag("neighbourLinks", value)}
					/>
				</div>
			)}
			{failure?.request === request && <ErrorLine text={failure.syntax ? t("searchHelp") : t("graphUnavailable")} />}
			<ErrorLine text={openAction.error ? t("graphUnavailable") : undefined} />
			{changing && <LoadingStatus label={valid ? t("pending") : t("graphLoading")} />}
			{valid && scene && (
				<>
					<p className={styles.path}>
						{t("vault")}: {vault.folder}
					</p>
					<div className={styles.actions}>
						<output className={styles.count}>{t("count", scene.nodes.length, scene.edges.length)}</output>
						{dates && (
							<>
								<Button
									density="compact"
									onClick={() => {
										if (playing) setPlaying(false);
										else if (matchMedia("(prefers-reduced-motion: reduce)").matches) setCutoff(dates.min);
										else {
											animationTime.current = 0;
											setCutoff(dates.min);
											setPlaying(true);
										}
									}}
								>
									{playing ? t("stop") : t("start")}
								</Button>
								{cutoff !== null && (
									<>
										<Range
											label={t("modified")}
											value={cutoff}
											min={dates.min}
											max={dates.max}
											step={Math.max(1, (dates.max - dates.min) / 200)}
											text={dateLabel}
											onChange={(value) => {
												setPlaying(false);
												setCutoff(value);
											}}
										/>
										<Button
											density="compact"
											onClick={() => {
												setPlaying(false);
												setCutoff(null);
											}}
										>
											{t("resetTime")}
										</Button>
									</>
								)}
							</>
						)}
					</div>
					{valid.partial.length > 0 && (
						<output className={styles.help}>
							{t("partial")} {valid.partial.map((reason) => t(reason)).join(", ")}.
						</output>
					)}
					<ul className={styles.legend} aria-label={t("legend")}>
						{(["note", "attachment", "tag", "missing"] as const)
							.filter((kind) =>
								scene.nodes.some(
									(node) => kind === node.kind || (kind === "missing" && node.kind === "ambiguous"),
								),
							)
							.map((kind) => (
								<li key={kind}>
									<i aria-hidden="true" className={styles.swatch} data-kind={kind} />
									{t(kindLabel[kind])}
								</li>
							))}
						{groups.map(({ key, query, colour }, index) =>
							query.trim() ? (
								<li key={key}>
									<i
										aria-hidden="true"
										className={styles.swatch}
										style={{ "--flint-swatch": `var(--flint-graph-${colour})` } as CSSProperties}
									/>
									{query} · {t(colour)} ({groupCounts[index]})
								</li>
							) : null,
						)}
					</ul>
					{!scene.nodes.length ? (
						<p>{scene.localMissing ? t("localMissing") : valid.nodes.length ? t("filtered") : t("empty")}</p>
					) : list ? (
						<>
							<SearchField
								value={nodeSearch}
								onChange={(value) => {
									setNodeSearch(value);
									setPage(0);
								}}
								placeholder={t("notes")}
								clearLabel={t("clearNodes")}
								autoFocus={false}
							/>
							<ul className={styles.rows} aria-label={t("list")}>
								{results.slice(pageHere * TAKE, (pageHere + 1) * TAKE).map((node) => (
									<li key={node.id}>
										<Button
											density="compact"
											hierarchy="tertiary"
											aria-pressed={selected === node.id}
											onClick={() => setSelected(node.id)}
										>
											{node.path ?? node.label}
										</Button>
										<span className={styles.path}>
											{t(kindLabel[node.kind])} ·{" "}
											{t(
												"neighbourCount",
												scene.incoming.get(node.id)?.length ?? 0,
												scene.outgoing.get(node.id)?.length ?? 0,
											)}
											{scene.groups.has(node.id)
												? ` · ${groups[scene.groups.get(node.id)!]?.query ?? ""}`
												: ""}
										</span>
									</li>
								))}
							</ul>
							<div className={styles.pages}>
								<Button density="compact" disabled={!pageHere} onClick={() => setPage(pageHere - 1)}>
									{t("prev")}
								</Button>
								<output>{t("page", pageHere + 1, pages)}</output>
								<Button
									density="compact"
									disabled={pageHere + 1 >= pages}
									onClick={() => setPage(pageHere + 1)}
								>
									{t("next")}
								</Button>
							</div>
						</>
					) : null}
					{scene.nodes.length > 0 && (
						<GraphStage
							pose={pose}
							scene={scene}
							hidden={list}
							groups={groups}
							forces={forces}
							display={display}
							paused={paused || playing}
							selected={selected}
							reveal={reveal}
							onSelect={setSelected}
							onOpen={open}
							onLocal={beginLocal}
						/>
					)}
					{note && selectedLinks && (
						<GraphDetails
							key={note.id}
							node={note}
							nodes={nodes}
							edges={selectedLinks}
							onOpen={open}
							onCentre={centre}
							onLocal={beginLocal}
							onClear={() => setSelected(null)}
						/>
					)}
				</>
			)}
		</>
	);
}
function Range({
	label,
	value,
	min,
	max,
	step,
	text,
	onChange,
}: {
	label: string;
	value: number;
	min: number;
	max: number;
	step: number;
	text?: string | undefined;
	onChange: (value: number) => void;
}) {
	return (
		<label className={styles.range}>
			<span>
				{label} · {text ?? Math.round(value * 100) / 100}
			</span>
			<input
				type="range"
				aria-label={label}
				aria-valuetext={text}
				{...{ value, min, max, step }}
				onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
			/>
		</label>
	);
}
function GraphDetails({
	node,
	nodes,
	edges,
	onOpen,
	onCentre,
	onLocal,
	onClear,
}: {
	node: GraphNode;
	nodes: Map<string, GraphNode>;
	edges: { incoming: string[]; outgoing: string[] };
	onOpen: (id: string) => void;
	onCentre: (id: string) => void;
	onLocal: (id: string) => void;
	onClear: () => void;
}) {
	const { t } = useMessages(graphMessages);
	const [page, setPage] = useState(0);
	const neighbours = [
		...edges.incoming.map((id) => ({ id, direction: "incoming" as const })),
		...edges.outgoing.map((id) => ({ id, direction: "outgoing" as const })),
	];
	const pages = Math.max(1, Math.ceil(neighbours.length / 12));
	const actual = Math.min(page, pages - 1);
	return (
		<section className={styles.detail} aria-label={node.path ?? node.label}>
			<h3>{node.path ?? node.label}</h3>
			<p>
				{t(kindLabel[node.kind])} · {t("neighbourCount", edges.incoming.length, edges.outgoing.length)}
			</p>
			<div className={styles.actions}>
				{node.kind === "note" && (
					<>
						<Button density="compact" onClick={() => onOpen(node.id)}>
							{t("openNote")}
						</Button>
						<Button density="compact" onClick={() => onLocal(node.id)}>
							{t("localHere")}
						</Button>
					</>
				)}
				<Button density="compact" onClick={() => onCentre(node.id)}>
					{t("centre")}
				</Button>
				<Button density="compact" onClick={onClear}>
					{t("closeSelection")}
				</Button>
			</div>
			<ul className={styles.rows}>
				{neighbours.slice(actual * 12, (actual + 1) * 12).map(({ id, direction }) => {
					const item = nodes.get(id);
					if (!item) return null;
					return (
						<li key={`${direction}:${id}`}>
							<span>
								{t(direction)}: {item.path ?? item.label}
							</span>{" "}
							<Button density="compact" onClick={() => onCentre(id)}>
								{t("centre")}
							</Button>
							{item.kind === "note" && (
								<Button density="compact" onClick={() => onOpen(id)}>
									{t("openNote")}
								</Button>
							)}
						</li>
					);
				})}
			</ul>
			{pages > 1 && (
				<div className={styles.pages}>
					<Button density="compact" disabled={!actual} onClick={() => setPage(actual - 1)}>
						{t("prev")}
					</Button>
					<output>{t("page", actual + 1, pages)}</output>
					<Button density="compact" disabled={actual + 1 >= pages} onClick={() => setPage(actual + 1)}>
						{t("next")}
					</Button>
				</div>
			)}
		</section>
	);
}
