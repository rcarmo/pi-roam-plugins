import { Button, SegmentedControl } from "@earendil-works/elanor-react";
import { type SessionId, type WorkspaceId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	NotAvailable,
	SettingsIcon,
	type ThingViewProps,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { DashboardAction } from "../../shared/resource-dashboard/dashboard-action.tsx";
import { Freshness } from "../../shared/resource-dashboard/freshness.tsx";
import { REFRESH_SCALES, type RefreshScale } from "../../shared/resource-dashboard/refresh.ts";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import dashboard from "../../shared/resource-dashboard/resource-dashboard.module.css";
import { ResourceCard, ResourceSection } from "../../shared/resource-dashboard/resource-section.tsx";
import { SparklineInspector } from "../../shared/sparkline/inspector.tsx";
import { sparklinePath } from "../../shared/sparkline/path.ts";
import { type MeterTone, Sparkline } from "../../shared/sparkline/sparkline.tsx";
import { Hydra, type HydraDashboard as HydraDashboardKind, type HydraId } from "./contract.ts";
import styles from "./dashboard.module.css";
import { messages } from "./messages.ts";
import { buckets, type Counter, counters, LinkMetrics, type Report, windows } from "./metrics.ts";
import { HydraTimeframePreference } from "./pane-contract.ts";

const READ = ["report"] as const;
const HEIGHT = 24;
const WIDTH = 180;
const shortClock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const longClock = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const tones: Record<Counter, MeterTone> = {
	rtt: "cpu",
	streams: "ram",
	rx: "io",
	tx: "io",
	rxPackets: "neutral",
	txPackets: "neutral",
	lost: "storage",
	window: "gpu",
};
const paired: Partial<Record<Counter, Counter>> = {
	rx: "tx",
	tx: "rx",
	rxPackets: "txPackets",
	txPackets: "rxPackets",
};

function History({ report, name, scale }: { report: Report; name: string; scale: RefreshScale }) {
	const { t } = useMessages(messages);
	const last = report.samples.at(-1)?.last;
	if (!last) return null;
	const clock = scale === "hour" ? shortClock : longClock;
	const { times, points } = buckets(report.samples, scale, Date.now() / 1000);
	const values = new Map(counters.map((key) => [key, points.map((point) => point?.[key] ?? null)]));
	return (
		<div className={styles.history}>
			<div className={`${styles.line} ${styles.meta}`}>
				<span className={styles.scale}>{t("irohHistory", `${windows[scale].step / 60}`)}</span>
				<span>{t("now")}</span>
				<span>{t("peak")}</span>
			</div>
			{counters.map((key) => {
				const readings = values.get(key) ?? [];
				const other = paired[key];
				const peak = (v: readonly (number | null)[]) =>
					v.reduce<number | null>((a, b) => (a === null ? b : b === null ? a : Math.max(a, b)), null);
				const high = peak(readings);
				const upper = Math.max(high ?? 0, other ? (peak(values.get(other) ?? []) ?? 0) : 0) || 1;
				const bytes = key === "rx" || key === "tx" || key === "window";
				const power = bytes ? Math.max(0, Math.min(4, Math.floor(Math.log(upper) / Math.log(1024)))) : 0;
				const unit = bytes
					? `${["B", "KiB", "MiB", "GiB", "TiB"][power]}${key === "window" ? "" : "/s"}`
					: key === "rtt"
						? "ms"
						: key === "streams"
							? ""
							: "/s";
				const format = (n: number | null | undefined) => (n == null ? "–" : decimal.format(n / 1024 ** power));
				const spoken = (n: number | null | undefined) =>
					n == null ? t("noSample") : `${format(n)} ${unit}`.trim();
				const now = readings[points.findLastIndex((point) => point !== undefined)];
				const label = t(key);
				const path = sparklinePath(readings, WIDTH, HEIGHT, {
					min: 0,
					max: upper,
					times,
					step: windows[scale].step,
				});
				return (
					<div key={key} className={styles.line} data-hydra-chart={key}>
						<span>
							{label}
							{unit ? <span className={styles.meta}> {unit}</span> : null}
						</span>
						{path ? (
							<SparklineInspector
								label={`${name} · ${label}`}
								times={times}
								values={readings}
								max={upper}
								height={HEIGHT}
								summary={t("rangeSummary", spoken(now), spoken(high), spoken(upper))}
								describe={(i) => {
									const at = clock.format((times[i] ?? last) * 1000);
									const reading = spoken(readings[i]);
									const point = points[i];
									const via = point ? ` · ${t(point.path)}` : "";
									return {
										valueText: `${at}${via} · ${reading}`,
										tooltip: (
											<>
												<span>
													{at}
													{via}
												</span>
												<span>
													{label} · {reading}
												</span>
											</>
										),
									};
								}}
							>
								<Sparkline width={WIDTH} height={HEIGHT} tone={tones[key]} strokePath={path} />
							</SparklineInspector>
						) : (
							<span role="img" className={styles.meta} aria-label={t("noSample")}>
								–
							</span>
						)}
						<span>{format(now)}</span>
						<span>{format(high)}</span>
					</div>
				);
			})}
			<div className={styles.meta}>
				{clock.format((times[0] ?? last) * 1000)} – {clock.format((times.at(-1) ?? last) * 1000)} ·{" "}
				<Freshness
					at={last * 1000}
					label={(age, stale) => (stale ? t("staleReading", age) : t("sampleAge", age))}
					staleAfterSeconds={50}
				/>
			</div>
		</div>
	);
}

function MachineCard({
	workspace,
	machine,
	name,
	scale,
	canEdit,
}: {
	scale: RefreshScale;
	workspace: WorkspaceId;
	machine: HydraId;
	name: string;
	canEdit: boolean;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const hold = useHeld(LinkMetrics, { workspace, machine, scale }, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const refresh = useAction(held);
	const report = held?.data.report;
	const status = report?.path ?? (hold.kind === "loading" ? "loading" : "unavailable");
	return (
		<ResourceCard data-hydra-status={status}>
			<div className={styles.head}>
				<strong>{name}</strong>
				{status === "loading" ? (
					<LoadingStatus label={t("readingLinks")} />
				) : (
					<span className={styles.status}>
						<span aria-hidden="true" className={styles.dot} data-path={status} />
						{t(status)}
					</span>
				)}
				<div className={styles.actions}>
					<RefreshAction
						label={t("refreshLink", name)}
						focusableWhenDisabled
						onClick={held ? () => void refresh.run((ctx) => held.plain.refresh(ctx)) : undefined}
						busy={refresh.pending}
						disabled={!held || status === "loading"}
					/>
					{canEdit ? (
						<DashboardAction
							label={t("machineSettings", name)}
							onClick={() => links.open({ kind: "thing", workspace, thing: machine }, { kind: "settings" })}
						>
							<SettingsIcon />
						</DashboardAction>
					) : null}
				</div>
			</div>
			<ErrorLine text={refresh.error} />
			{report && report.samples.length > 0 ? <History report={report} name={name} scale={scale} /> : null}
		</ResourceCard>
	);
}

type CardItem = { workspace: WorkspaceId; machine: HydraId; name: string; canEdit: boolean };

function MachineGrid({
	items,
	empty,
	controls,
	onQueryChange,
	searching,
}: {
	items: readonly CardItem[];
	empty: string;
	controls?: ReactNode;
	onQueryChange?: (query: string) => void;
	searching?: boolean;
}) {
	const { t } = useMessages(messages);
	const [initial] = usePreference(HydraTimeframePreference);
	const [choice, choose] = useState<RefreshScale>();
	const scale = choice ?? initial;
	return (
		<div className={`${styles.view} ${dashboard.compact}`} data-hydra-dashboard="">
			<div className={styles.head}>
				<SegmentedControl.Root<RefreshScale>
					density="compact"
					aria-label={t("historyWindow")}
					value={[scale]}
					onValueChange={([next]) => {
						if (next) choose(next);
					}}
				>
					{REFRESH_SCALES.map((value) => (
						<SegmentedControl.Item key={value} value={value}>
							{t(value)}
						</SegmentedControl.Item>
					))}
				</SegmentedControl.Root>
			</div>
			<ResourceSection
				title={t("machines")}
				items={items}
				labels={{
					collapse: t("collapseMachines"),
					expand: t("expandMachines"),
					next: t("nextMachines"),
					previous: t("previousMachines"),
					loading: t("readingLinks"),
					matchCount: (count, total) => t("matches", count, total),
				}}
				searchText={(item) => item.name}
				placeholder={t("findMachine")}
				clearLabel={t("clearMachineSearch")}
				controls={controls ? () => controls : undefined}
				onQueryChange={onQueryChange}
				empty={searching ? t("searchingMachines") : items.length ? t("noMatches") : empty}
				render={(item) => (
					<MachineCard
						scale={scale}
						key={item.machine}
						workspace={item.workspace}
						machine={item.machine}
						name={item.name}
						canEdit={item.canEdit}
					/>
				)}
			/>
		</div>
	);
}

/** Session pane: machines readable in this session (local + inherited). */
export function HydraDashboard({ session }: { session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useThings(session, { kind: Hydra });
	if (hold.kind === "loading") return <LoadingStatus label={t("readingLinks")} />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return <NotAvailable />;
	const items = hold.rows
		.filter((r) => !r.hidden && r.ticks.includes("read"))
		.map((r) => ({
			workspace: session as WorkspaceId,
			machine: r.thing as HydraId,
			name: r.name,
			canEdit: r.ticks.includes("pair"),
		}));
	return <MachineGrid items={items} empty={t("noMachines")} />;
}

/** Dashboard Thing view: only the rows its own, live Read facet grants. */
export function HydraDashboardView({
	held,
	workspace,
	thing,
}: ThingViewProps<typeof HydraDashboardKind, ["machines"]>) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(held);
	const { rows, moreAfter } = held.data.machines;
	const moreMachines = held.can.read?.moreMachines;
	const [query, setQuery] = useState("");
	const inFlight = useRef<AbortController | null>(null);
	const loadMore = useCallback(() => {
		if (!moreMachines || !moreAfter || inFlight.current) return;
		void run(async (ctx) => {
			const request = new AbortController();
			inFlight.current = request;
			try {
				await moreMachines(withAbortSignal(request.signal, ctx));
			} catch (error) {
				if (!request.signal.aborted) throw error;
			} finally {
				if (inFlight.current === request) inFlight.current = null;
			}
		});
	}, [moreMachines, moreAfter, run]);
	// Searching walks the native window a page at a time; it does not fetch another page on an empty search.
	const searching = query.trim() !== "" && moreAfter && !error;
	useEffect(() => {
		if (searching && !pending) loadMore();
	}, [loadMore, pending, searching]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the request belongs to this view's identity.
	useEffect(
		() => () => {
			inFlight.current?.abort();
			inFlight.current = null;
		},
		[thing, workspace],
	);
	const items = rows.map((r) => ({ workspace: r.workspace, machine: r.machine, name: r.name, canEdit: r.canPair }));
	return (
		<>
			<ErrorLine text={error} />
			<MachineGrid
				items={items}
				empty={t("noMachinesHere")}
				searching={searching}
				onQueryChange={(next) => {
					if (next.trim() === "") inFlight.current?.abort();
					setQuery(next);
				}}
				controls={
					<Button
						density="compact"
						hierarchy="secondary"
						disabled={!moreAfter}
						focusableWhenDisabled
						pending={pending}
						onClick={loadMore}
					>
						{t("loadMoreMachines")}
					</Button>
				}
			/>
		</>
	);
}
