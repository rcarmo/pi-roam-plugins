import { Button, IconButton, SegmentedControl, Tooltip } from "@earendil-works/elanor-react";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	type Access,
	ChevronLeftIcon,
	ChevronRightIcon,
	ErrorLine,
	ExpandMoreIcon,
	SearchField,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type PointerEvent, type ReactNode, useEffect, useId, useState } from "react";
import { type MeterTone, Sparkline } from "../../shared/sparkline/sparkline.tsx";
import {
	type ClusterKind,
	messages,
	type ProxmoxClusterOverview,
	ProxmoxDefaultTimeframePreference,
	type ProxmoxGuestSummary,
	type ProxmoxNodeSummary,
	type ProxmoxTimeframe,
} from "./contract.ts";
import { buildHistory, fraction, GUEST_KEYS, HEIGHT, NODE_KEYS, nearestBucket, WIDTH } from "./history.ts";
import styles from "./proxmox.module.css";

const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

const rateFmt = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const ratioFmt = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

function formatBytesCompact(bytes: number | null): string {
	if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "–";
	const units = ["B", "KiB", "MiB", "GiB", "TiB"];
	let val = bytes;
	let idx = 0;
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024;
		idx += 1;
	}
	return `${val >= 100 || idx === 0 ? intFmt.format(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatUptime(seconds: number | null): string {
	if (seconds === null || seconds <= 0) return "–";
	const days = Math.floor(seconds / 86_400);
	const hours = Math.floor((seconds % 86_400) / 3600);
	const mins = Math.floor((seconds % 3600) / 60);
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${mins}m`;
	return `${Math.max(1, mins)}m`;
}

function meterLevel(pct: number): "ok" | "warn" | "high" {
	if (pct >= 88) return "high";
	if (pct >= 72) return "warn";
	return "ok";
}

function UsageBar({ usedRatio }: { readonly usedRatio: number | null }) {
	if (usedRatio === null || !Number.isFinite(usedRatio)) return null;
	const pct = Math.max(0, Math.min(100, usedRatio * 100));
	return (
		<span aria-hidden="true" className={styles.meterTrack}>
			<span className={styles.meterFill} data-level={meterLevel(pct)} style={{ width: `${pct.toFixed(1)}%` }} />
		</span>
	);
}

type ClusterUse = Access<typeof ClusterKind.contract, "use">;
const relativeTime = new Intl.RelativeTimeFormat(undefined, { style: "short" });
export function Age({ at, history = false }: { at: number; history?: boolean }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 10000);
		return () => clearInterval(timer);
	}, []);
	const seconds = Math.max(0, Math.floor((now - at) / 1000));
	const age =
		seconds < 60
			? relativeTime.format(-seconds, "second")
			: seconds < 3600
				? relativeTime.format(-Math.floor(seconds / 60), "minute")
				: seconds < 86400
					? relativeTime.format(-Math.floor(seconds / 3600), "hour")
					: relativeTime.format(-Math.floor(seconds / 86400), "day");
	const stale = !history && seconds >= 300;
	const date = new Date(at);
	return (
		<time
			dateTime={date.toISOString()}
			title={date.toLocaleString()}
			className={stale ? styles.warnBadge : styles.meta}
		>
			{t(history ? "historySample" : stale ? "staleAge" : "sampleAge", age)}
		</time>
	);
}

const bucketTime = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
	timeZone: "UTC",
	timeZoneName: "short",
});

type HistoryLine = ReturnType<typeof buildHistory>["usage"][number];

const chartTones = {
	cpu: "cpu",
	ram: "ram",
	rootDisk: "storage",
	ioWait: "io",
	diskRead: "io",
	diskWrite: "io",
	netIn: "neutral",
	netOut: "neutral",
} as const satisfies Record<HistoryLine["label"], MeterTone>;

// A native range provides keyboard, touch and AT access to the same readings as pointer hover.
function HistoryInspector({
	line,
	times,
	format,
	summary,
}: {
	line: HistoryLine;
	times: readonly number[];
	format: (value: number) => string;
	summary: string;
}) {
	const { t } = useMessages(messages);
	const id = useId();
	const [bucket, setBucket] = useState(() =>
		Math.max(
			0,
			line.values.findLastIndex((v) => v !== null),
		),
	);
	const [open, setOpen] = useState(false);
	const [hovering, setHovering] = useState(false);
	const time = times[bucket] ?? times[0] ?? 0;
	const reading = line.values[bucket];
	const date = new Date(time * 1000);
	const stamp = bucketTime.format(date);
	const value = reading == null ? t("chartNoSample") : format(reading);
	const first = times[0] ?? time;
	const span = (times.at(-1) ?? time) - first;
	const position = span ? (time - first) / span : 0;
	// Use the sparkline's 1px vertical inset and clamp to its displayed scale.
	const y = reading == null ? null : (1 + (HEIGHT - 2) * (1 - Math.min(1, reading / line.max))) / HEIGHT;
	const pointAt = (event: PointerEvent<HTMLElement>) => {
		const { left, width } = event.currentTarget.getBoundingClientRect();
		if (width > 0) setBucket(nearestBucket(times, (event.clientX - left) / width));
	};
	return (
		<span className={styles.chartTrack} data-proxmox-chart="">
			<Sparkline tone={chartTones[line.label]} width={WIDTH} height={HEIGHT} strokePath={line.path} />
			{hovering || open ? (
				<span
					aria-hidden="true"
					className={styles.chartCrosshair}
					data-proxmox-crosshair=""
					style={{ left: `${position * 100}%` }}
				>
					{y === null ? null : (
						<span className={styles.chartPoint} data-proxmox-chart-point="" style={{ top: `${y * 100}%` }} />
					)}
				</span>
			) : null}
			<Tooltip.Root onOpenChange={setOpen} open={open} triggerId={id}>
				<Tooltip.Trigger
					id={id}
					closeOnClick={false}
					delay={200}
					render={
						<input
							aria-label={t("chartInspect", t(line.label))}
							aria-description={summary}
							aria-valuetext={t("chartBucket", stamp, value)}
							className={styles.chartInput}
							min={0}
							max={times.length - 1}
							onChange={(event) => {
								setBucket(event.currentTarget.valueAsNumber);
								setOpen(true);
							}}
							onPointerEnter={(event) => {
								if (event.pointerType === "touch") return;
								pointAt(event);
								setHovering(true);
							}}
							onPointerLeave={() => setHovering(false)}
							onPointerCancel={() => setHovering(false)}
							onPointerMove={(event) => {
								if (event.pointerType !== "touch") pointAt(event);
							}}
							onPointerUp={(event) => {
								pointAt(event);
								setOpen(true);
							}}
							type="range"
							value={bucket}
						/>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup className={styles.chartTooltip} role="tooltip">
							<time dateTime={date.toISOString()}>{stamp}</time>
							<span>{`${t(line.label)} · ${value}`}</span>
						</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
		</span>
	);
}

type HistoryProps = { access: ClusterUse; node: string; timeframe: ProxmoxTimeframe; guest?: ProxmoxGuestSummary };
function ResourceHistory({ access, node, timeframe, guest }: HistoryProps) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(access);
	const [data, setData] = useState<ReturnType<typeof buildHistory>>();
	const [error, setError] = useState<string>();
	const type = guest?.type,
		vmid = guest?.vmid;
	useEffect(() => {
		let current = true;
		const abort = new AbortController();
		// Avoid starting new reads for every intermediate result during typeahead.
		const timer = setTimeout(() => {
			void overlap(async (context) => {
				const ctx = withAbortSignal(abort.signal, context);
				if (type === "lxc") {
					// metrics.vm targets QEMU only. Use the same read-only API as the LXC workflow examples.
					const response = await access.request(
						{
							method: "GET",
							path: `/nodes/${encodeURIComponent(node)}/lxc/${vmid}/rrddata`,
							query: { timeframe, cf: "AVERAGE" },
						},
						ctx,
					);
					const body = response.mode === "single" ? response.response.body : null;
					return buildHistory(body && typeof body === "object" && "data" in body ? body.data : null, true);
				}
				const { result } = await access.workflow(
					{
						node,
						timeframe,
						cf: "AVERAGE",
						...(vmid
							? { workflow: "metrics.vm", vmid, metrics: GUEST_KEYS }
							: { workflow: "metrics.node", metrics: NODE_KEYS }),
					},
					ctx,
				);
				return buildHistory(
					result && typeof result === "object" && "points" in result ? result.points : null,
					!!vmid,
				);
			}).then((res) => {
				if (!current) return;
				if (res.kind === "done") setData(res.value);
				else setError(res.error);
			});
		}, 150);
		return () => {
			current = false;
			clearTimeout(timer);
			abort.abort();
		};
	}, [access, node, type, vmid, timeframe, overlap]);
	if (error) return <ErrorLine text={t("historyFailed", error)} />;
	if (!data || !data.last) return <p className={styles.emptyText}>{t(data ? "historyEmpty" : "historyLoading")}</p>;
	const stamp = (sec: number) =>
		new Date(sec * 1000)
			.toISOString()
			.slice(timeframe === "hour" ? 11 : 5, 16)
			.replace("T", " ");
	const step = data.step % 60 === 0 ? `${data.step / 60} min` : `${data.step} s`;
	const row = (line: (typeof data.usage)[number]) => {
		// Keep the paired rates on one scale, with units in the heading instead of each cell.
		const power = Math.min(3, Math.floor(Math.log2(line.max) / 10));
		const unit = ["B", "KiB", "MiB", "GiB"][power];
		const divisor = 1024 ** power;
		const scaleLabel = line.label === "diskRead" ? t("diskRate") : line.label === "netIn" ? t("networkRate") : null;
		const format = (value: number | null) =>
			value === null ? "–" : line.rate ? rateFmt.format(value / divisor) : ratioFmt.format(value);
		const spoken = (value: number | null) => (line.rate ? `${format(value)} ${unit}/s` : format(value));
		const accessible = line.path
			? t("chartReading", t(line.label), spoken(line.mean), spoken(line.peak))
			: t("chartMissing", t(line.label));
		return (
			<div key={line.label} className={styles.series} data-proxmox-series={line.label}>
				{scaleLabel ? (
					<span className={styles.rateLabel}>
						{t("historyScaleRate", scaleLabel, `${rateFmt.format(line.max / divisor)} ${unit}/s`)}
					</span>
				) : null}
				<span>{t(line.label)}</span>
				{line.path ? (
					<HistoryInspector line={line} times={data.times} format={spoken} summary={accessible} />
				) : (
					<span role="img" aria-label={accessible}>
						–
					</span>
				)}
				<span aria-hidden="true">{format(line.mean)}</span>
				<span aria-hidden="true">{format(line.peak)}</span>
			</div>
		);
	};
	return (
		<div className={styles.history} data-proxmox-history={node}>
			<div className={`${styles.series} ${styles.meta}`}>
				<span className={styles.scale}>{t("historyScale")}</span>
				<span>{t("mean")}</span>
				<span>{t("peak")}</span>
			</div>
			{data.usage.map(row)}
			{guest ? (
				data.extra.map(row)
			) : (
				<details>
					<summary>{t("moreHistory")}</summary>
					{data.extra.map(row)}
				</details>
			)}
			<div className={styles.meta}>
				{data.step ? t("historyWindow", stamp(data.first), stamp(data.end), step) : `${stamp(data.last)} UTC`} ·{" "}
				<Age at={data.last * 1000} history />
			</div>
		</div>
	);
}

function ResourceSection<T>({
	kind,
	title,
	placeholder,
	clearLabel,
	items,
	searchText,
	empty,
	render,
	controls,
	total,
	loading,
}: {
	kind: "node" | "guest" | "storage";
	title: string;
	placeholder: string;
	clearLabel: string;
	items: readonly T[];
	searchText: (item: T) => string;
	empty: string;
	render: (item: T) => ReactNode;
	controls?: (resetPage: () => void) => ReactNode;
	total?: number;
	loading: boolean;
}) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [page, setPage] = useState(0);
	const [collapsed, setCollapsed] = useState(false);
	const size = kind === "node" ? 6 : 12;
	const words = query.trim().toLowerCase().split(/\s+/);
	const matches = items.filter((item) => {
		const text = searchText(item).toLowerCase();
		return words.every((word) => text.includes(word));
	});
	const pages = Math.ceil(matches.length / size);
	const current = Math.max(0, Math.min(page, pages - 1));
	const start = current * size;
	const count = total ?? items.length;
	return (
		<section className={styles.section}>
			<div className={styles.filterRow}>
				<IconButton
					density="compact"
					hierarchy="tertiary"
					aria-label={t(collapsed ? "expandSection" : "collapseSection", title)}
					aria-expanded={!collapsed}
					onClick={() => setCollapsed(!collapsed)}
				>
					{collapsed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
				</IconButton>
				<h3 className={styles.sectionHeading}>
					{title}{" "}
					<span className={styles.mutedBadge} aria-live="polite">
						{loading
							? "…"
							: matches.length === count
								? count
								: t("matches", String(matches.length), String(count))}
					</span>
				</h3>
				{collapsed ? null : (
					<>
						{controls?.(() => setPage(0))}
						<div className={styles.searchSlot}>
							<SearchField
								autoFocus={false}
								clearLabel={clearLabel}
								data={{ [`data-proxmox-${kind}-search`]: "" }}
								onChange={(value) => {
									setQuery(value);
									setPage(0);
								}}
								placeholder={placeholder}
								value={query}
							/>
						</div>
					</>
				)}
			</div>
			{collapsed ? null : (
				<>
					{pages > 1 ? (
						<div className={styles.pager}>
							<IconButton
								density="compact"
								hierarchy="tertiary"
								aria-label={t("previousPage", title)}
								disabled={!current}
								onClick={() => setPage(current - 1)}
							>
								<ChevronLeftIcon />
							</IconButton>
							<span>
								{start + 1}–{Math.min(start + size, matches.length)} / {matches.length}
							</span>
							<IconButton
								density="compact"
								hierarchy="tertiary"
								aria-label={t("nextPage", title)}
								disabled={current === pages - 1}
								onClick={() => setPage(current + 1)}
							>
								<ChevronRightIcon />
							</IconButton>
						</div>
					) : null}
					{matches.length ? (
						<ul className={styles.cards} {...{ [`data-proxmox-${kind}s`]: "" }}>
							{matches.slice(start, start + size).map(render)}
						</ul>
					) : (
						<p className={styles.emptyText}>{loading ? t("loading") : empty}</p>
					)}
				</>
			)}
		</section>
	);
}

function ResourceName({ name, status }: { name: string; status: string }) {
	return (
		<div className={styles.itemHead}>
			<strong>{name}</strong>
			<span className={styles.meta}>
				<span aria-hidden="true" className={styles.dot} data-state={status} />
				{status}
			</span>
		</div>
	);
}

export function Resources({
	overview,
	access,
	refresh,
	busy,
}: {
	overview: ProxmoxClusterOverview | null;
	access: ClusterUse;
	refresh: number;
	busy: boolean;
}) {
	const { t } = useMessages(messages);
	const [prefTimeframe, setPrefTimeframe] = usePreference(ProxmoxDefaultTimeframePreference);
	const [localTimeframe, setLocalTimeframe] = useState<ProxmoxTimeframe | null>(null);
	const tfAction = useAction();
	const timeframe = localTimeframe ?? prefTimeframe;
	const windowPicker = (
		<SegmentedControl.Root<ProxmoxTimeframe>
			aria-label={t("historyTimeframeLabel")}
			data-proxmox-timeframe=""
			density="compact"
			disabled={tfAction.pending}
			onValueChange={([next]) => {
				if (!next) return;
				setLocalTimeframe(next);
				void tfAction.run((ctx) => setPrefTimeframe(next, ctx)).then(() => setLocalTimeframe(null));
			}}
			value={[timeframe]}
		>
			{(["hour", "day", "week"] as const).map((value) => (
				<SegmentedControl.Item key={value} data-proxmox-tf={value} value={value}>
					{t(value === "hour" ? "timeframeHour" : value === "day" ? "timeframeDay" : "timeframeWeek")}
				</SegmentedControl.Item>
			))}
		</SegmentedControl.Root>
	);
	const [guestType, setGuestType] = useState<"all" | "qemu" | "lxc">("all");
	const [expanded, setExpanded] = useState<number>();
	const nodes = overview?.nodes ?? [],
		guests = overview?.guests ?? [],
		storages = overview?.storages ?? [];
	const loading = !overview && busy;
	const capacity = (used: number | null, max: number | null) =>
		`${formatBytesCompact(used)} / ${formatBytesCompact(max)}`;
	const cpu = (n: ProxmoxNodeSummary | ProxmoxGuestSummary) =>
		`${t("cpu")} ${n.cpuRatio === null ? "–" : ratioFmt.format(n.cpuRatio)}`;
	const history = (node: string, guest?: ProxmoxGuestSummary) => (
		<ResourceHistory
			key={JSON.stringify([node, timeframe, refresh, guest?.type, guest?.vmid])}
			access={access}
			node={node}
			timeframe={timeframe}
			{...(guest ? { guest } : {})}
		/>
	);
	return (
		<>
			<ErrorLine text={tfAction.error} />
			<ResourceSection
				kind="node"
				title={t("nodesHeading")}
				placeholder={t("searchNodesPlaceholder")}
				clearLabel={t("clearNodeSearch")}
				items={nodes}
				loading={loading}
				searchText={(n) => `${n.node} ${n.status}`}
				empty={t(nodes.length ? "noNodes" : "emptyNodes")}
				controls={() => windowPicker}
				render={(n) => (
					<li className={styles.card} key={n.node} data-proxmox-node={n.node}>
						<ResourceName name={n.node} status={n.status} />
						<div className={styles.itemMeta}>
							{n.maxCpu ? <span>{t("cores", String(n.maxCpu))}</span> : null}
							{n.uptimeSeconds ? <span>{t("uptime", formatUptime(n.uptimeSeconds))}</span> : null}
						</div>
						<div className={styles.itemMeta}>
							<span>{cpu(n)}</span>
							<span>
								{t("ram")} {capacity(n.memBytes, n.maxMemBytes)}
							</span>
							<span>
								{t("rootDisk")} {capacity(n.diskBytes, n.maxDiskBytes)}
							</span>
						</div>
						{n.status === "online" ? history(n.node) : null}
					</li>
				)}
			/>
			<ResourceSection
				kind="guest"
				title={t("guestsHeading")}
				placeholder={t("searchGuestsPlaceholder")}
				clearLabel={t("clearGuestSearch")}
				items={guests.filter((g) => guestType === "all" || g.type === guestType)}
				total={guests.length}
				loading={loading}
				searchText={(g) =>
					`${g.name} #${g.vmid} ${g.type} ${g.node} ${g.status} ${g.tags ?? ""} ${g.template ? t("template") : ""}`
				}
				empty={t("emptyGuests")}
				controls={(resetPage) => (
					<SegmentedControl.Root<"all" | "qemu" | "lxc">
						aria-label={t("guestsHeading")}
						density="compact"
						onValueChange={([next]) => {
							if (next) {
								setGuestType(next);
								resetPage();
							}
						}}
						value={[guestType]}
					>
						{(["all", "qemu", "lxc"] as const).map((value) => (
							<SegmentedControl.Item key={value} data-proxmox-guest-filter={value} value={value}>
								{t(value === "all" ? "filterAll" : value === "qemu" ? "filterQemu" : "filterLxc")}
							</SegmentedControl.Item>
						))}
					</SegmentedControl.Root>
				)}
				render={(g) => {
					const open = expanded === g.vmid;
					return (
						<li className={styles.card} key={`${g.type}-${g.vmid}`} data-proxmox-guest={g.vmid}>
							<ResourceName name={g.name} status={g.status} />
							<div className={styles.itemMeta}>
								<span className={styles.kindPill}>{g.type}</span>
								<span>#{g.vmid}</span>
								<span>{g.node}</span>
								{g.template ? <span>{t("template")}</span> : null}
								{g.tags ? <span>{g.tags}</span> : null}
							</div>
							<div className={styles.itemMeta}>
								<span>{cpu(g)}</span>
								<span>
									{t("ram")} {capacity(g.memBytes, g.maxMemBytes)}
								</span>
							</div>
							<div className={styles.itemHead}>
								<span className={styles.meta}>
									{g.uptimeSeconds ? t("uptime", formatUptime(g.uptimeSeconds)) : null}
								</span>
								<Button
									density="compact"
									hierarchy="tertiary"
									aria-expanded={open}
									aria-label={t(open ? "hideGuest" : "showGuest", `${g.name} #${g.vmid}`)}
									onClick={() => setExpanded(open ? undefined : g.vmid)}
								>
									{t(open ? "hideDetails" : "guestDetails")}
								</Button>
							</div>
							{open ? (
								<>
									<div className={styles.itemMeta}>
										{g.maxCpu ? <span>{t("cores", String(g.maxCpu))}</span> : null}
										<span>
											{t("diskCapacity")} {formatBytesCompact(g.maxDiskBytes)}
										</span>
										{windowPicker}
									</div>
									{history(g.node, g)}
								</>
							) : null}
						</li>
					);
				}}
			/>
			<ResourceSection
				kind="storage"
				title={t("storagesHeading")}
				placeholder={t("searchStoragePlaceholder")}
				clearLabel={t("clearStorageSearch")}
				items={storages}
				loading={loading}
				searchText={(s) =>
					`${s.id} ${s.storage} ${s.node ?? ""} ${s.status} ${s.plugintype ?? ""} ${s.content ?? ""} ${s.shared ? t("shared") : ""}`
				}
				empty={t(storages.length ? "noStorage" : "emptyStorages")}
				render={(s) => {
					const ratio = fraction(s.diskBytes, s.maxDiskBytes);
					return (
						<li className={styles.card} key={s.id} data-proxmox-storage={s.id}>
							<ResourceName name={s.storage} status={s.status} />
							<div className={styles.itemMeta}>
								<span>{s.node ?? t("metricCluster")}</span>
								{s.plugintype ? <span className={styles.kindPill}>{s.plugintype}</span> : null}
								{s.shared ? <span>{t("shared")}</span> : null}
							</div>
							<div className={styles.itemHead}>
								<span>{capacity(s.diskBytes, s.maxDiskBytes)}</span>
								<strong>{ratio !== null ? ratioFmt.format(ratio) : "–"}</strong>
							</div>
							<UsageBar usedRatio={ratio} />
							{s.content ? <span className={styles.meta}>{s.content}</span> : null}
						</li>
					);
				}}
			/>
		</>
	);
}
