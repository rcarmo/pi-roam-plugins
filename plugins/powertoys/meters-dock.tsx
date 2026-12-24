// Frameless bottom-sidebar System resource meters dock for `rcarmo.powertoys`.
// Mounts in `[data-rcarmo-rail-slot="powertoys-meters"]` (`order: 20`), directly below Subscriptions (`order: 10`).

import { IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Popover, RefreshIcon, useHeld, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	formatBytesCompact,
	formatPercentCompact,
	PowertoysSystemMetrics,
	type ResolvedMeterRow,
	resolveCurrentRssBytes,
	resolveSystemMeterRows,
	SPARKLINE_HEIGHT,
	SPARKLINE_WIDTH,
	type SystemMetricsSnapshot,
} from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./meters.module.css";

const EMPTY_READ = [] as const;
/** Shared bottom-dock ordering: Subscriptions sits at 10; System meters sits at 20 directly underneath it. */
export const POWERTOYS_METERS_DOCK_ORDER = 20;
export const METERS_COLLAPSED_STORAGE_KEY = "rcarmo.powertoys.meters.collapsed";
const DEFAULT_POLL_MS = 2_000;

interface MetersDockMount {
	readonly id: string;
	readonly dockSlot: HTMLElement;
	readonly collapsedRail: boolean;
}

let dockSlotSeq = 0;
const dockSlotIds = new WeakMap<HTMLElement, string>();

function slotKeyOf(el: HTMLElement): string {
	let id = dockSlotIds.get(el);
	if (!id) {
		dockSlotSeq += 1;
		id = `powertoys-meters-slot-${dockSlotSeq}`;
		dockSlotIds.set(el, id);
	}
	return id;
}

/** Ensures `[data-rcarmo-rail-dock]` exists immediately before `footEl` and mounts `powertoys-meters` at order 20. */
export function ensurePowertoysDockSlot(footEl: HTMLElement): HTMLElement | null {
	const parent = footEl.parentElement;
	if (!parent) return null;
	let dock = parent.querySelector<HTMLElement>(":scope > [data-rcarmo-rail-dock]");
	if (!dock) {
		dock = document.createElement("div");
		dock.setAttribute("data-rcarmo-rail-dock", "");
		parent.insertBefore(dock, footEl);
	} else if (dock.nextElementSibling !== footEl) {
		parent.insertBefore(dock, footEl);
	}
	let slot = dock.querySelector<HTMLElement>(':scope > [data-rcarmo-rail-slot="powertoys-meters"]');
	if (!slot) {
		slot = document.createElement("div");
		slot.setAttribute("data-rcarmo-rail-slot", "powertoys-meters");
		slot.style.order = String(POWERTOYS_METERS_DOCK_ORDER);
		dock.append(slot);
	}
	return slot;
}

function useMetersBottomDockSlots(): readonly MetersDockMount[] {
	const [mounts, setMounts] = useState<readonly MetersDockMount[]>([]);

	useEffect(() => {
		const createdSlots = new Set<HTMLElement>();

		const sync = () => {
			const foots = [...document.querySelectorAll<HTMLElement>("[data-coding-rail-foot]")];
			const next: MetersDockMount[] = [];
			const seen = new Set<HTMLElement>();

			for (const foot of foots) {
				const dockSlot = ensurePowertoysDockSlot(foot);
				if (!dockSlot) continue;
				createdSlots.add(dockSlot);
				seen.add(dockSlot);
				const sidebar = foot.closest<HTMLElement>("[data-coding-sidebar]");
				const collapsedRail = sidebar?.hasAttribute("data-collapsed") ?? false;
				next.push({
					id: slotKeyOf(dockSlot),
					dockSlot,
					collapsedRail,
				});
			}

			for (const stale of [...createdSlots]) {
				if (!seen.has(stale) || !stale.isConnected) {
					const parentDock = stale.parentElement;
					stale.remove();
					if (parentDock?.hasAttribute("data-rcarmo-rail-dock") && parentDock.childElementCount === 0) {
						parentDock.remove();
					}
					createdSlots.delete(stale);
				}
			}

			setMounts((prev) => {
				if (
					prev.length === next.length &&
					prev.every((p, i) => p.dockSlot === next[i]?.dockSlot && p.collapsedRail === next[i]?.collapsedRail)
				) {
					return prev;
				}
				return next;
			});
		};

		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["data-collapsed", "data-coding-rail-foot"],
		});

		return () => {
			observer.disconnect();
			for (const slot of createdSlots) {
				const parentDock = slot.parentElement;
				slot.remove();
				if (parentDock?.hasAttribute("data-rcarmo-rail-dock") && parentDock.childElementCount === 0) {
					parentDock.remove();
				}
			}
		};
	}, []);

	return mounts;
}

function readStoredCollapsed(): boolean {
	try {
		return window.localStorage.getItem(METERS_COLLAPSED_STORAGE_KEY) === "true";
	} catch {
		return false;
	}
}

function writeStoredCollapsed(collapsed: boolean): void {
	try {
		window.localStorage.setItem(METERS_COLLAPSED_STORAGE_KEY, collapsed ? "true" : "false");
	} catch {
		// Ignore private-mode storage quotas.
	}
}

function DisclosureChevron({ open }: { readonly open: boolean }) {
	return (
		<span aria-hidden="true" className={open ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron}>
			<svg aria-hidden="true" fill="none" height="10" viewBox="0 0 12 12" width="10">
				<path
					d="M4.25 2.5L7.75 6L4.25 9.5"
					stroke="currentColor"
					strokeLinecap="round"
					strokeLinejoin="round"
					strokeWidth="1.5"
				/>
			</svg>
		</span>
	);
}

export function SystemMetersDockController() {
	const mounts = useMetersBottomDockSlots();
	const activeMounts = mounts.filter((m) => !m.collapsedRail);
	const hold = useHeld(PowertoysSystemMetrics, activeMounts.length > 0 ? {} : undefined, EMPTY_READ);
	const client = hold.kind === "ready" ? hold.held.plain : undefined;
	const clientRef = useRef(client);
	clientRef.current = client;

	const [collapsed, setCollapsed] = useState<boolean>(() => readStoredCollapsed());
	const [snapshot, setSnapshot] = useState<SystemMetricsSnapshot | null>(null);
	const [loading, setLoading] = useState(false);

	const toggleCollapsed = useCallback(() => {
		setCollapsed((prev) => {
			const next = !prev;
			writeStoredCollapsed(next);
			return next;
		});
	}, []);

	const shouldPoll = activeMounts.length > 0 && !collapsed && client !== undefined;

	const refreshNow = useCallback(async (signal?: AbortSignal) => {
		const remote = clientRef.current;
		if (!remote) return;
		setLoading(true);
		try {
			const ctx = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
			const next = await remote.read({}, ctx);
			if (!signal?.aborted) {
				setSnapshot(next);
			}
		} catch {
			// Keep previous reading on transient reconnects.
		} finally {
			if (!signal?.aborted) {
				setLoading(false);
			}
		}
	}, []);

	// Fetch at least one snapshot when mounted & ready (even if collapsed, so the summary line shows live numbers),
	// and poll every `sampleIntervalMs` while expanded & visible.
	useEffect(() => {
		if (activeMounts.length === 0 || client === undefined) return;
		const abort = new AbortController();
		const intervalMs = snapshot?.sampleIntervalMs ?? DEFAULT_POLL_MS;
		let inFlight = false;

		const tick = async () => {
			if (inFlight || abort.signal.aborted || document.visibilityState === "hidden") return;
			inFlight = true;
			try {
				await refreshNow(abort.signal);
			} finally {
				inFlight = false;
			}
		};

		void tick();
		if (!shouldPoll) {
			return () => abort.abort();
		}

		const timer = window.setInterval(() => {
			void tick();
		}, intervalMs);
		const onVis = () => {
			if (document.visibilityState !== "hidden") void tick();
		};
		document.addEventListener("visibilitychange", onVis, { signal: abort.signal });

		return () => {
			window.clearInterval(timer);
			abort.abort();
		};
	}, [activeMounts.length, client, refreshNow, shouldPoll, snapshot?.sampleIntervalMs]);

	if (activeMounts.length === 0) return null;

	return (
		<>
			{activeMounts.map((mount) =>
				createPortal(
					<SystemMetersRailSection
						collapsed={collapsed}
						loading={loading}
						onRefresh={() => void refreshNow()}
						onToggleCollapsed={toggleCollapsed}
						snapshot={snapshot}
					/>,
					mount.dockSlot,
					mount.id,
				),
			)}
		</>
	);
}

export function SystemMetersRailSection({
	snapshot,
	collapsed,
	loading,
	onToggleCollapsed,
	onRefresh,
}: {
	readonly snapshot: SystemMetricsSnapshot | null;
	readonly collapsed: boolean;
	readonly loading: boolean;
	readonly onToggleCollapsed: () => void;
	readonly onRefresh: () => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();

	const rows = useMemo(() => (snapshot ? resolveSystemMeterRows(snapshot) : []), [snapshot]);

	const compactHeadline = useMemo(() => {
		if (!snapshot) return "";
		const parts: string[] = [];
		if (snapshot.cpuPercent !== null) parts.push(`CPU ${formatPercentCompact(snapshot.cpuPercent)}`);
		parts.push(`RAM ${formatPercentCompact(snapshot.ramPercent)}`);
		if (snapshot.storageAvailableBytes !== null) {
			parts.push(`${formatBytesCompact(snapshot.storageAvailableBytes)} free`);
		}
		return parts.join(" · ");
	}, [snapshot]);

	return (
		<section aria-label={t("metersTitle")} className={styles.railPane} data-powertoys-meters="">
			<header className={styles.header}>
				<button
					aria-expanded={!collapsed}
					className={styles.toggleBtn}
					data-powertoys-meters-toggle=""
					onClick={onToggleCollapsed}
					type="button"
				>
					<DisclosureChevron open={!collapsed} />
					<span>{t("metersTitle")}</span>
				</button>

				{collapsed && compactHeadline ? (
					<span className={styles.collapsedSummary} data-powertoys-meters-summary="">
						{compactHeadline}
					</span>
				) : null}

				<div className={styles.actions}>
					<IconButton
						aria-label={t("metersRefresh")}
						data-powertoys-meters-refresh=""
						density="compact"
						disabled={loading}
						hierarchy="tertiary"
						onClick={onRefresh}
						title={t("metersRefresh")}
					>
						<RefreshIcon />
					</IconButton>
				</div>
			</header>

			{!collapsed && rows.length > 0 ? (
				<Popover.Root {...popup}>
					<Popover.Trigger
						render={
							<button
								aria-label={t("metersInspectDetails")}
								className={styles.rowsTrigger}
								data-powertoys-meters-rows=""
								type="button"
							/>
						}
					>
						{rows.map((row) => (
							<MeterSparklineRow key={row.id} row={row} />
						))}
					</Popover.Trigger>
					<Popover.Portal>
						<Popover.Positioner align="start" side="right" sideOffset={8}>
							<Popover.Popup>
								{snapshot ? <SystemMetersPopoverContent snapshot={snapshot} /> : null}
							</Popover.Popup>
						</Popover.Positioner>
					</Popover.Portal>
				</Popover.Root>
			) : null}
		</section>
	);
}

function MeterSparklineRow({ row }: { readonly row: ResolvedMeterRow }) {
	const midY = (SPARKLINE_HEIGHT - 1).toFixed(1);
	return (
		<div
			className={styles.row}
			data-kind={row.kind}
			data-powertoys-meter-row={row.id}
			data-severity={row.severity}
			title={row.subtitle}
		>
			<span className={styles.label}>{row.label}</span>
			<svg
				aria-hidden="true"
				className={styles.spark}
				preserveAspectRatio="none"
				viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
			>
				<line
					className={styles.sparkBaseline}
					vectorEffect="non-scaling-stroke"
					x1={0}
					x2={SPARKLINE_WIDTH}
					y1={midY}
					y2={midY}
				/>
				{row.areaPath ? <path className={styles.sparkArea} d={row.areaPath} /> : null}
				{row.strokePath ? (
					<path className={styles.sparkLine} d={row.strokePath} vectorEffect="non-scaling-stroke" />
				) : null}
				{row.secondaryDashedPath ? (
					<path
						className={styles.sparkLineSecondary}
						d={row.secondaryDashedPath}
						vectorEffect="non-scaling-stroke"
					/>
				) : null}
			</svg>
			<span className={styles.value} data-powertoys-meter-value={row.id}>
				{row.value}
			</span>
		</div>
	);
}

export function SystemMetersPopoverContent({ snapshot }: { readonly snapshot: SystemMetricsSnapshot }) {
	const currentRss = resolveCurrentRssBytes(snapshot);
	const freePct =
		snapshot.storageAvailableBytes !== null && snapshot.storageTotalBytes && snapshot.storageTotalBytes > 0
			? ((snapshot.storageAvailableBytes / snapshot.storageTotalBytes) * 100).toFixed(1)
			: null;

	return (
		<div className={styles.popBody} data-powertoys-meters-popover="">
			<div className={styles.popSection}>
				<div className={styles.popHead}>
					<span className={styles.popTitle}>{snapshot.hostname}</span>
					<span className={styles.popSub}>
						{snapshot.platform}/{snapshot.arch} · {snapshot.logicalCores} cores
					</span>
				</div>
				<div className={styles.popRow}>
					<span className={styles.popKey}>CPU utilisation</span>
					<span className={styles.popVal}>
						{snapshot.cpuPercent === null ? "Sampling…" : `${snapshot.cpuPercent.toFixed(1)}%`}
					</span>
				</div>
				<div className={styles.popRow}>
					<span className={styles.popKey}>Load average (1m / 5m / 15m)</span>
					<span className={styles.popVal}>{snapshot.loadAvg.map((v) => v.toFixed(2)).join(" / ")}</span>
				</div>
			</div>

			<div className={styles.popSection}>
				<div className={styles.popHead}>
					<span className={styles.popTitle}>Memory & storage</span>
					<span className={styles.popSub}>{snapshot.ramPercent.toFixed(1)}% RAM</span>
				</div>
				<div className={styles.popRow}>
					<span className={styles.popKey}>Host RAM</span>
					<span className={styles.popVal}>
						{formatBytesCompact(snapshot.ramUsedBytes)} / {formatBytesCompact(snapshot.ramTotalBytes)}
					</span>
				</div>
				{snapshot.bufferCacheBytes !== null && snapshot.bufferCacheBytes > 0 ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>Buffer / page cache</span>
						<span className={styles.popVal}>{formatBytesCompact(snapshot.bufferCacheBytes)}</span>
					</div>
				) : null}
				{snapshot.swapTotalBytes > 0 ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>Swap</span>
						<span className={styles.popVal}>
							{formatBytesCompact(snapshot.swapUsedBytes)} / {formatBytesCompact(snapshot.swapTotalBytes)}
						</span>
					</div>
				) : null}
				{snapshot.storageAvailableBytes !== null && snapshot.storageTotalBytes !== null ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>Disk available</span>
						<span className={styles.popVal}>
							{formatBytesCompact(snapshot.storageAvailableBytes)} /{" "}
							{formatBytesCompact(snapshot.storageTotalBytes)} ({freePct}%)
						</span>
					</div>
				) : null}
				{snapshot.ioPressureSomePercent !== null ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>I/O pressure (PSI 10s)</span>
						<span className={styles.popVal}>
							some {snapshot.ioPressureSomePercent.toFixed(2)}%
							{snapshot.ioPressureFullPercent !== null
								? ` · full ${snapshot.ioPressureFullPercent.toFixed(2)}%`
								: ""}
						</span>
					</div>
				) : null}
			</div>

			<div className={styles.popSection}>
				<div className={styles.popHead}>
					<span className={styles.popTitle}>Pi Roam server process</span>
					<span className={styles.popSub}>{formatBytesCompact(currentRss)} RSS</span>
				</div>
				<div className={styles.popRow}>
					<span className={styles.popKey}>JS heap (used / total)</span>
					<span className={styles.popVal}>
						{formatBytesCompact(snapshot.processMemory.heapUsedBytes)} /{" "}
						{formatBytesCompact(snapshot.processMemory.heapTotalBytes)}
					</span>
				</div>
				{snapshot.processMemory.pssBytes !== null ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>Proportional set (PSS)</span>
						<span className={styles.popVal}>{formatBytesCompact(snapshot.processMemory.pssBytes)}</span>
					</div>
				) : null}
				{snapshot.processMemory.cgroupMemoryBytes !== null ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>Cgroup memory</span>
						<span className={styles.popVal}>{formatBytesCompact(snapshot.processMemory.cgroupMemoryBytes)}</span>
					</div>
				) : null}
				{snapshot.processMemory.threads !== null ? (
					<div className={styles.popRow}>
						<span className={styles.popKey}>OS threads</span>
						<span className={styles.popVal}>{snapshot.processMemory.threads}</span>
					</div>
				) : null}
			</div>

			{snapshot.gpus.length > 0 ? (
				<div className={styles.popSection}>
					{snapshot.gpus.map((gpu) => (
						<div key={gpu.id} style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
							<div className={styles.popHead}>
								<span className={styles.popTitle}>{gpu.name}</span>
								<span className={styles.popSub}>{gpu.driver}</span>
							</div>
							<div className={styles.popRow}>
								<span className={styles.popKey}>Engine busy</span>
								<span className={styles.popVal}>
									{gpu.busyPercent === null ? "—" : `${gpu.busyPercent.toFixed(1)}%`}
								</span>
							</div>
							{gpu.clockCurMhz !== null ? (
								<div className={styles.popRow}>
									<span className={styles.popKey}>Graphics clock</span>
									<span className={styles.popVal}>
										{Math.round(gpu.clockCurMhz)}
										{gpu.clockMaxMhz !== null ? ` / ${Math.round(gpu.clockMaxMhz)}` : ""} MHz
									</span>
								</div>
							) : null}
							{gpu.memoryUsedBytes !== null ? (
								<div className={styles.popRow}>
									<span className={styles.popKey}>{gpu.memoryTotalBytes ? "VRAM" : "DRM resident"}</span>
									<span className={styles.popVal}>
										{formatBytesCompact(gpu.memoryUsedBytes)}
										{gpu.memoryTotalBytes ? ` / ${formatBytesCompact(gpu.memoryTotalBytes)}` : ""}
									</span>
								</div>
							) : null}
							{gpu.engines.map((eng) => (
								<div className={styles.popRow} key={eng.name}>
									<span className={styles.popKey}>Engine · {eng.name}</span>
									<span className={styles.popVal}>
										{eng.busyPercent === null ? "—" : `${eng.busyPercent.toFixed(1)}%`}
									</span>
								</div>
							))}
						</div>
					))}
				</div>
			) : null}
		</div>
	);
}
