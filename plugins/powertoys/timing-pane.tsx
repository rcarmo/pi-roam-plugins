// Session Timing waterfall pane (`~side/rcarmo.powertoys.timing[/<conversation>]`) for `rcarmo.powertoys`.
// Models each turn as a collapsible waterfall card with per-chart horizontal auto-fit (`Fit`) + multi-step zoom,
// inline subagent lanes, TTFT wait vs streaming split bars, nested Code Mode calls, unioned wait bands,
// obstacle-avoiding orthogonal request/return dependency arrows, and pure `--semantic-color-*` theme colours.

import { Button, Dropdown } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Access,
	CloseIcon,
	type Command,
	ErrorLine,
	NotAvailable,
	RowNote,
	useCommand,
	useHeld,
	useMessages,
	usePopup,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type CSSProperties,
	memo,
	type SVGProps,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { closableSidePaneIds } from "../../shared/pane-close/pane-close.ts";
import { PaneReadCache } from "../../shared/pane-read-cache/cache.ts";
import { RefreshAction } from "../../shared/resource-dashboard/refresh-action.tsx";
import { type SendTarget, SendToAgent } from "../../shared/send-to-agent/send-to-agent.tsx";
import { TimingPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import {
	SessionTiming,
	type TimingActivity,
	type TimingCompaction,
	type TimingConversationOption,
	type TimingModelCall,
	type TimingNestedCall,
	type TimingPage,
	type TimingSubagentRun,
	type TimingToolCall,
	type TimingTurn,
} from "./own.ts";
import { powertoysPlugin } from "./plugin.ts";
import styles from "./timing.module.css";
import {
	type ChartBarRole,
	type ChartDependencyArrow,
	type ChartRowLayout,
	computeTurnChartLayout,
	formatDurationSec,
	formatTimingZoom,
	formatToolArgsPreview,
	formatToolDisplay,
	horizontalSawtoothBandPath,
	normalizeTimingZoom,
	sawtoothBandPath,
	stepTimingZoom,
	TIMING_ELISION_EXPAND_STEP,
	TIMING_HEADER_HEIGHT,
	TIMING_ROW_HEIGHT,
	TIMING_ZOOMS,
	type WaitBand,
} from "./timing.ts";

const PULSE_READ = ["pulse", "timingCloseSeq"] as const;
const AGENT_CONVERSATIONS_READ = ["main", "conversations"] as const;
const INITIAL_ENTRIES_LIMIT = 60;
const EARLIER_ENTRIES_LIMIT = 100;

export const CloseTimingCommand: Command = {
	id: powertoysPlugin.id("close-timing"),
	title: messages.message("commandCloseTiming"),
	icon: CloseIcon,
};
/** In long sessions (`> 4` turns), keep the newest 3 turns expanded on initial load so cold open paints in `<8ms`. */
const AUTO_COLLAPSE_THRESHOLD_TURNS = 4;
const DEFAULT_EXPANDED_RECENT_TURNS = 3;

const THEME_SURFACE = "var(--semantic-color-background-surface, Canvas)";
const ROLE_SEEDS: Readonly<Record<Exclude<ChartBarRole, "unknown">, string>> = {
	wait: "var(--timing-seed-wait, var(--semantic-color-background-fill-data-viz-100, var(--semantic-color-background-fill-primary, AccentColor)))",
	stream:
		"var(--timing-seed-stream, var(--semantic-color-background-fill-data-viz-300, var(--semantic-color-text-warning, AccentColor)))",
	tool: "var(--timing-seed-tool, var(--semantic-color-background-fill-data-viz-200, var(--semantic-color-text-positive, AccentColor)))",
	nested:
		"var(--timing-seed-nested, oklch(from var(--semantic-color-background-fill-data-viz-200, var(--semantic-color-text-positive, AccentColor)) l c calc(h + 48)))",
	subagent:
		"var(--timing-seed-subagent, oklch(from var(--semantic-color-background-fill-data-viz-500, var(--semantic-color-text-code-keyword, AccentColor)) l c calc(h - 36)))",
	fail: "var(--timing-seed-fail, var(--semantic-color-background-fill-data-viz-400, var(--semantic-color-text-negative, AccentColor)))",
	compact:
		"var(--timing-seed-compact, var(--semantic-color-background-fill-data-viz-500, var(--semantic-color-text-code-keyword, AccentColor)))",
};

/** Pure theme-derived OKLCH bar fills (zero `#hex` or `rgb(...)` literals). */
export const TIMING_ROLE_COLORS: Readonly<Record<ChartBarRole, string>> = {
	wait: `color-mix(in oklch, ${ROLE_SEEDS.wait} 56%, ${THEME_SURFACE})`,
	stream: `color-mix(in oklch, ${ROLE_SEEDS.stream} 56%, ${THEME_SURFACE})`,
	tool: `color-mix(in oklch, ${ROLE_SEEDS.tool} 56%, ${THEME_SURFACE})`,
	nested: `color-mix(in oklch, ${ROLE_SEEDS.nested} 56%, ${THEME_SURFACE})`,
	subagent: `color-mix(in oklch, ${ROLE_SEEDS.subagent} 46%, ${THEME_SURFACE})`,
	fail: `color-mix(in oklch, ${ROLE_SEEDS.fail} 56%, ${THEME_SURFACE})`,
	compact: `color-mix(in oklch, ${ROLE_SEEDS.compact} 56%, ${THEME_SURFACE})`,
	unknown: `color-mix(in oklch, var(--semantic-color-text-secondary, GrayText) 38%, ${THEME_SURFACE})`,
};

/** Theme-derived OKLCH bar strokes for crisp segment definition on both light and dark surfaces. */
export const TIMING_ROLE_STROKES: Readonly<Record<ChartBarRole, string>> = {
	wait: `color-mix(in oklch, ${ROLE_SEEDS.wait} 86%, ${THEME_SURFACE})`,
	stream: `color-mix(in oklch, ${ROLE_SEEDS.stream} 86%, ${THEME_SURFACE})`,
	tool: `color-mix(in oklch, ${ROLE_SEEDS.tool} 86%, ${THEME_SURFACE})`,
	nested: `color-mix(in oklch, ${ROLE_SEEDS.nested} 86%, ${THEME_SURFACE})`,
	subagent: `color-mix(in oklch, ${ROLE_SEEDS.subagent} 84%, ${THEME_SURFACE})`,
	fail: `color-mix(in oklch, ${ROLE_SEEDS.fail} 86%, ${THEME_SURFACE})`,
	compact: `color-mix(in oklch, ${ROLE_SEEDS.compact} 86%, ${THEME_SURFACE})`,
	unknown: `color-mix(in oklch, var(--semantic-color-text-secondary, GrayText) 64%, ${THEME_SURFACE})`,
};

/** Pre-allocated immutable segment style objects (zero per-rect allocations during render). */
const ROLE_SEGMENT_STYLES: Readonly<Record<ChartBarRole, CSSProperties>> = {
	wait: Object.freeze({ fill: TIMING_ROLE_COLORS.wait, stroke: TIMING_ROLE_STROKES.wait }),
	stream: Object.freeze({ fill: TIMING_ROLE_COLORS.stream, stroke: TIMING_ROLE_STROKES.stream }),
	tool: Object.freeze({ fill: TIMING_ROLE_COLORS.tool, stroke: TIMING_ROLE_STROKES.tool }),
	nested: Object.freeze({ fill: TIMING_ROLE_COLORS.nested, stroke: TIMING_ROLE_STROKES.nested }),
	subagent: Object.freeze({ fill: TIMING_ROLE_COLORS.subagent, stroke: TIMING_ROLE_STROKES.subagent }),
	fail: Object.freeze({ fill: TIMING_ROLE_COLORS.fail, stroke: TIMING_ROLE_STROKES.fail }),
	compact: Object.freeze({ fill: TIMING_ROLE_COLORS.compact, stroke: TIMING_ROLE_STROKES.compact }),
	unknown: Object.freeze({ fill: TIMING_ROLE_COLORS.unknown, stroke: TIMING_ROLE_STROKES.unknown }),
};

/** Vivid theme-derived legend swatches matching `telemetry/charts.tsx` (`82%` seed blend). */
export const TIMING_LEGEND_SWATCHES: Readonly<Record<ChartBarRole, string>> = {
	wait: `color-mix(in oklch, ${ROLE_SEEDS.wait} 82%, ${THEME_SURFACE})`,
	stream: `color-mix(in oklch, ${ROLE_SEEDS.stream} 82%, ${THEME_SURFACE})`,
	tool: `color-mix(in oklch, ${ROLE_SEEDS.tool} 82%, ${THEME_SURFACE})`,
	nested: `color-mix(in oklch, ${ROLE_SEEDS.nested} 82%, ${THEME_SURFACE})`,
	subagent: `color-mix(in oklch, ${ROLE_SEEDS.subagent} 82%, ${THEME_SURFACE})`,
	fail: `color-mix(in oklch, ${ROLE_SEEDS.fail} 82%, ${THEME_SURFACE})`,
	compact: `color-mix(in oklch, ${ROLE_SEEDS.compact} 82%, ${THEME_SURFACE})`,
	unknown: `color-mix(in oklch, var(--semantic-color-text-secondary, GrayText) 54%, ${THEME_SURFACE})`,
};

const clockFmt = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
});
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

function formatClock(epochSec: number | null | undefined): string {
	if (epochSec === null || epochSec === undefined || !Number.isFinite(epochSec)) return "—";
	return clockFmt.format(new Date(epochSec * 1000));
}

function formatBytes(bytes: number | null | undefined): string | null {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return null;
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUsd(cost: number): string | null {
	if (!Number.isFinite(cost) || cost <= 0) return null;
	if (cost < 0.01) return "<$0.01";
	return usdFmt.format(cost);
}

function pctString(part: number, whole: number): string | null {
	if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
	return `${Math.round((100 * part) / whole)}%`;
}

export function TimingWaterfallIcon(props: SVGProps<SVGSVGElement>) {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			focusable="false"
			height="1em"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth={1.8}
			viewBox="0 0 24 24"
			width="1em"
			xmlns="http://www.w3.org/2000/svg"
			{...props}
		>
			<path d="M3.5 3.5v17h17" />
			<rect
				className={styles.iconTime}
				fill="currentColor"
				height="3"
				rx="1"
				stroke="none"
				width="7"
				x="6.5"
				y="5.5"
			/>
			<rect
				className={styles.iconData}
				fill="currentColor"
				height="3"
				rx="1"
				stroke="none"
				width="9"
				x="10.5"
				y="10.5"
			/>
			<rect
				className={styles.iconFlow}
				fill="currentColor"
				height="3"
				rx="1"
				stroke="none"
				width="5.5"
				x="8.5"
				y="15.5"
			/>
		</svg>
	);
}

type TooltipTarget =
	| { readonly kind: "turn"; readonly turn: TimingTurn; readonly bands: readonly WaitBand[]; readonly nowSec: number }
	| {
			readonly kind: "idle";
			readonly prevEnd: number;
			readonly nextStart: number;
			readonly nextReceived: number | null;
	  }
	| {
			readonly kind: "call";
			readonly call: TimingModelCall;
			readonly turn: TimingTurn;
			readonly t0: number;
			readonly seg?: "wait" | "stream";
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly kind: "tool";
			readonly tool: TimingToolCall;
			readonly t0: number;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly kind: "nested";
			readonly nested: TimingNestedCall;
			readonly parentTool: TimingToolCall;
			readonly t0: number;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly kind: "subagent";
			readonly subagent: TimingSubagentRun;
			readonly launch?: Extract<ChartRowLayout, { readonly kind: "subagent" }>["launch"];
			readonly t0: number;
			readonly nowSec: number;
	  }
	| { readonly kind: "arrow"; readonly arrow: ChartDependencyArrow; readonly t0: number }
	| { readonly kind: "band"; readonly band: WaitBand }
	| {
			readonly kind: "elision";
			readonly row: Extract<ChartRowLayout, { readonly kind: "elision" }>;
			readonly t0: number;
	  }
	| {
			readonly kind: "compact";
			readonly compact: TimingCompaction;
			readonly t0: number;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly kind: "activity";
			readonly activity: TimingActivity;
			readonly t0: number;
			readonly subagent?: TimingSubagentRun;
	  };

/**
 * Isolated tooltip coordinator: keeps high-frequency `pointermove` events completely off `TimingWaterfallView`
 * and `TurnWaterfallCard` React state. Moving within the same `key` updates `translate3d(...)` directly on the DOM.
 */
class TimingTooltipController {
	#key: string | null = null;
	#target: TooltipTarget | null = null;
	#x = 0;
	#y = 0;
	#targetListeners = new Set<() => void>();
	#moveListeners = new Set<() => void>();

	get target(): TooltipTarget | null {
		return this.#target;
	}

	get x(): number {
		return this.#x;
	}

	get y(): number {
		return this.#y;
	}

	show(key: string, target: TooltipTarget, x: number, y: number): void {
		this.#x = x;
		this.#y = y;
		if (this.#key === key && this.#target !== null) {
			for (const fn of this.#moveListeners) fn();
			return;
		}
		this.#key = key;
		this.#target = target;
		for (const fn of this.#targetListeners) fn();
	}

	hide(): void {
		if (this.#key === null && this.#target === null) return;
		this.#key = null;
		this.#target = null;
		for (const fn of this.#targetListeners) fn();
	}

	subscribeTarget(fn: () => void): () => void {
		this.#targetListeners.add(fn);
		return () => {
			this.#targetListeners.delete(fn);
		};
	}

	subscribeMove(fn: () => void): () => void {
		this.#moveListeners.add(fn);
		return () => {
			this.#moveListeners.delete(fn);
		};
	}
}

function isTurnRunning(turn: TimingTurn): boolean {
	return turn.status === "running" || (turn.subagents ?? []).some((s) => s.turn.status === "running");
}

function isSameCompletedTurn(prev: TimingTurn, next: TimingTurn): boolean {
	if (isTurnRunning(prev) || isTurnRunning(next)) return false;
	const prevRuns = prev.subagents ?? [];
	const nextRuns = next.subagents ?? [];
	return (
		prev.id === next.id &&
		prev.number === next.number &&
		prev.status === next.status &&
		prev.start === next.start &&
		prev.end === next.end &&
		prev.calls.length === next.calls.length &&
		prev.tools.length === next.tools.length &&
		prev.compactions.length === next.compactions.length &&
		prev.activities.length === next.activities.length &&
		prev.waits.length === next.waits.length &&
		prevRuns.length === nextRuns.length &&
		prevRuns.every((run, i) => {
			const nextRun = nextRuns[i]!;
			return (
				run.key === nextRun.key &&
				run.parentToolKey === nextRun.parentToolKey &&
				run.parentNestedKey === nextRun.parentNestedKey &&
				run.turn.end === nextRun.turn.end
			);
		})
	);
}

type TimingReader = Access<typeof SessionTiming, "read">;

export function TimingSidePane({ session, conversation, route }: SidePartProps<ConversationKey | undefined>) {
	return <TimingSessionHost bound={conversation} key={session} route={route} session={session} />;
}

function TimingSessionHost({
	session,
	bound,
	route,
}: {
	readonly session: SessionId;
	readonly bound: ConversationKey;
	readonly route: ViewRoute<ConversationKey | undefined>;
}) {
	const { t } = useMessages(messages);
	const tabs = useSessionTabs();
	const openTimingIds = tabs ? closableSidePaneIds(tabs.views, TimingPane.part) : [];
	useCommand(CloseTimingCommand, openTimingIds.length > 0 ? () => tabs?.close(openTimingIds) : undefined);

	const hold = useHeld(SessionTiming, { session }, PULSE_READ);
	const closeSeq = hold.kind === "ready" ? hold.held.data.timingCloseSeq : undefined;
	const closeBaselineRef = useRef<number | undefined>(undefined);

	useEffect(() => {
		if (closeSeq === undefined) return;
		if (closeBaselineRef.current === undefined) {
			closeBaselineRef.current = closeSeq;
			return;
		}
		if (closeSeq > closeBaselineRef.current) {
			closeBaselineRef.current = closeSeq;
			if (openTimingIds.length > 0) tabs?.close(openTimingIds);
		}
	}, [closeSeq, openTimingIds, tabs]);

	if (hold.kind === "loading") {
		return (
			<div className={styles.pane} data-timing-pane="loading">
				<div className={styles.scroll}>
					<LoadingStatus label={t("timingLoading")} />
				</div>
			</div>
		);
	}

	if (hold.kind === "unavailable") {
		return (
			<div className={styles.pane} data-timing-pane="unavailable">
				<div className={styles.scroll}>
					<NotAvailable />
					<RowNote>{hold.why ?? t("timingUnavailable")}</RowNote>
				</div>
			</div>
		);
	}

	if (hold.kind === "failed") {
		return (
			<div className={styles.pane} data-timing-pane="failed">
				<div className={styles.scroll}>
					<ErrorLine text={hold.error} />
				</div>
			</div>
		);
	}

	const reader = hold.held.can.read;
	if (reader === undefined) {
		return (
			<div className={styles.pane} data-timing-pane="unavailable">
				<div className={styles.scroll}>
					<RowNote>{t("timingUnavailable")}</RowNote>
				</div>
			</div>
		);
	}

	const activeConversation = route.value ?? bound;
	return (
		<TimingWaterfallView
			conversation={activeConversation}
			key={activeConversation}
			onPickConversation={(picked) => route.replace(picked === bound ? undefined : picked)}
			pulse={hold.held.data.pulse}
			reader={reader}
			sendTarget={{ session, conversation: bound }}
			session={session}
		/>
	);
}

const timingReads = new PaneReadCache<TimingPage>(16);
const timingExpiry = (at: number) => at + 10_000;

export function TimingWaterfallView({
	session,
	conversation,
	pulse,
	reader,
	onPickConversation,
	sendTarget,
}: {
	readonly sendTarget?: SendTarget;
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly pulse: number;
	readonly reader: TimingReader;
	readonly onPickConversation: (conversation: ConversationKey) => void;
}) {
	const { t } = useMessages(messages);
	const tipCtrl = useMemo(() => new TimingTooltipController(), []);
	const [chartZooms, setChartZooms] = useState<Readonly<Record<string, number>>>({});
	const [manualRefresh, setManualRefresh] = useState(0);
	const [refreshing, setRefreshing] = useState(false);
	const manualPending = useRef(false);
	const refresh = () => {
		if (manualPending.current) return;
		manualPending.current = true;
		setRefreshing(true);
		setManualRefresh((n) => n + 1);
	};
	const [latestPage, setLatestPage] = useState<TimingPage | null>(null);
	const [olderTurns, setOlderTurns] = useState<readonly TimingTurn[]>([]);
	const [earliestEntry, setEarliestEntry] = useState<number | null>(null);
	const [hasMoreOlder, setHasMoreOlder] = useState(false);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	/** Explicit user overrides (`true` = open, `false` = collapsed); `undefined` follows recent-turns default. */
	const [openOverrides, setOpenOverrides] = useState<Readonly<Record<string, boolean>>>({});
	const [expandedByTurn, setExpandedByTurn] = useState<Readonly<Record<string, number>>>({});
	const [atBottom, setAtBottom] = useState(true);
	const [nowSec, setNowSec] = useState(() => Date.now() / 1000);
	const [paneWidth, setPaneWidth] = useState(640);

	const scrollRef = useRef<HTMLDivElement | null>(null);
	const olderRead = useRef<AbortController | null>(null);
	const lastManual = useRef(manualRefresh);
	// biome-ignore lint/correctness/useExhaustiveDependencies: retire paging when its authorised source changes.
	useEffect(() => () => olderRead.current?.abort(), [conversation, reader, session]);
	const hasLoadedRef = useRef(false);
	const prevTurnsByIdRef = useRef<Map<string, TimingTurn>>(new Map());

	// Track `.scroll` width with rAF-coalesced `ResizeObserver` + 1px hysteresis so scrollbar/splitter jitter never thrash layout.
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		let rafId = 0;
		const applyWidth = () => {
			rafId = 0;
			const w = el.clientWidth;
			if (w > 0) {
				setPaneWidth((prev) => (Math.abs(prev - w) <= 1 ? prev : w));
			}
		};
		const w0 = el.clientWidth;
		if (w0 > 0) setPaneWidth(w0);
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => {
			if (rafId === 0) {
				rafId = requestAnimationFrame(applyWidth);
			}
		});
		ro.observe(el);
		return () => {
			if (rafId !== 0) cancelAnimationFrame(rafId);
			ro.disconnect();
		};
	}, []);

	// Load latest page whenever `pulse` or `manualRefresh` advances.
	useEffect(() => {
		const force = lastManual.current !== manualRefresh;
		lastManual.current = manualRefresh;
		const controller = new AbortController();

		const scrollEl = scrollRef.current;
		const stickToBottom =
			!scrollEl || !hasLoadedRef.current || scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 44;

		void timingReads
			.consume(
				reader,
				JSON.stringify([session, conversation, pulse, INITIAL_ENTRIES_LIMIT]),
				async (signal) =>
					(await reader.timing(
						{ conversation, limit: INITIAL_ENTRIES_LIMIT },
						withAbortSignal(signal, BACKGROUND_CONTEXT),
					)) as TimingPage,
				{ expiresAt: timingExpiry, force },
				controller.signal,
			)
			.then(
				(raw) => {
					if (controller.signal.aborted) return;
					const page = raw as TimingPage;
					hasLoadedRef.current = true;
					setLoadError(null);
					setNowSec(Date.now() / 1000);
					setLatestPage((prev) => {
						if (prev === null) {
							setEarliestEntry(page.firstEntry);
							setHasMoreOlder(page.more);
						}
						return page;
					});
					if (stickToBottom) {
						queueMicrotask(() => {
							const s = scrollRef.current;
							if (s) s.scrollTop = s.scrollHeight;
						});
					}
				},
				(err: unknown) => {
					if (controller.signal.aborted) return;
					setLoadError(err instanceof Error ? err.message : String(err));
				},
			)
			.finally(() => {
				if (controller.signal.aborted || !manualPending.current) return;
				manualPending.current = false;
				setRefreshing(false);
			});

		return () => controller.abort();
	}, [conversation, manualRefresh, pulse, reader, session]);

	// Advance `nowSec` smoothly every 1s only while a turn (or subagent run) is live.
	const isLive = Boolean(latestPage?.live || latestPage?.turns.some(isTurnRunning));
	useEffect(() => {
		if (!isLive) return;
		const id = setInterval(() => setNowSec(Date.now() / 1000), 1000);
		return () => clearInterval(id);
	}, [isLive]);

	const loadEarlier = useCallback(() => {
		if (loadingOlder || !hasMoreOlder || earliestEntry === null || earliestEntry <= 1) return;
		setLoadingOlder(true);
		const scrollEl = scrollRef.current;
		const prevFromBottom = scrollEl ? scrollEl.scrollHeight - scrollEl.scrollTop : 0;

		olderRead.current?.abort();
		const controller = new AbortController();
		olderRead.current = controller;
		void timingReads
			.consume(
				reader,
				JSON.stringify([session, conversation, pulse, EARLIER_ENTRIES_LIMIT, earliestEntry]),
				async (signal) =>
					(await reader.timing(
						{ conversation, before: earliestEntry, limit: EARLIER_ENTRIES_LIMIT },
						withAbortSignal(signal, BACKGROUND_CONTEXT),
					)) as TimingPage,
				{ expiresAt: timingExpiry },
				controller.signal,
			)
			.then(
				(raw) => {
					if (controller.signal.aborted) return;
					const page = raw as TimingPage;
					setOlderTurns((prev) => {
						const existingIds = new Set(prev.map((x) => x.id));
						return [...page.turns.filter((x) => !existingIds.has(x.id)), ...prev];
					});
					setEarliestEntry(page.firstEntry);
					setHasMoreOlder(page.more);
					setLoadingOlder(false);
					queueMicrotask(() => {
						const s = scrollRef.current;
						if (s && prevFromBottom > 0) s.scrollTop = Math.max(0, s.scrollHeight - prevFromBottom);
					});
				},
				(err: unknown) => {
					if (controller.signal.aborted) return;
					setLoadError(err instanceof Error ? err.message : String(err));
					setLoadingOlder(false);
				},
			);
	}, [conversation, earliestEntry, hasMoreOlder, loadingOlder, pulse, reader, session]);

	// Preserve completed `TimingTurn` object identity across live updates so `React.memo(TurnWaterfallCard)` skips them in O(1).
	const turns = useMemo(() => {
		const latest = latestPage?.turns ?? [];
		const latestIds = new Set(latest.map((x) => x.id));
		const merged = [...olderTurns.filter((x) => !latestIds.has(x.id)), ...latest];
		const prevMap = prevTurnsByIdRef.current;
		const nextMap = new Map<string, TimingTurn>();
		const out = merged.map((tr, idx) => {
			const numbered = tr.number === idx + 1 ? tr : { ...tr, number: idx + 1 };
			const prev = prevMap.get(numbered.id);
			const kept = prev && isSameCompletedTurn(prev, numbered) ? prev : numbered;
			nextMap.set(kept.id, kept);
			return kept;
		});
		prevTurnsByIdRef.current = nextMap;
		return out;
	}, [latestPage?.turns, olderTurns]);

	const totalCalls = useMemo(
		() =>
			turns.reduce(
				(acc, tr) => acc + tr.calls.length + (tr.subagents ?? []).reduce((sa, s) => sa + s.turn.calls.length, 0),
				0,
			),
		[turns],
	);
	const totalTools = useMemo(
		() =>
			turns.reduce(
				(acc, tr) => acc + tr.tools.length + (tr.subagents ?? []).reduce((sa, s) => sa + s.turn.tools.length, 0),
				0,
			),
		[turns],
	);
	const totalSubagents = useMemo(() => turns.reduce((acc, tr) => acc + (tr.subagents?.length ?? 0), 0), [turns]);

	// Compute the `.chartWrap` column width from `.turnBody`'s `minmax(156px, min(236px, 38%)) minmax(0, 1fr)` grid.
	const innerCardWidth = Math.max(300, paneWidth - 30);
	const labelColWidth = Math.max(156, Math.min(236, Math.floor(innerCardWidth * 0.38)));
	const chartViewportWidth = Math.max(200, innerCardWidth - labelColWidth - 2);

	const defaultCollapsedCutoff =
		turns.length > AUTO_COLLAPSE_THRESHOLD_TURNS ? turns.length - DEFAULT_EXPANDED_RECENT_TURNS : 0;

	const isTurnCollapsed = useCallback(
		(turnId: string, idx: number): boolean => {
			const explicit = openOverrides[turnId];
			if (explicit !== undefined) return !explicit;
			return idx < defaultCollapsedCutoff;
		},
		[defaultCollapsedCutoff, openOverrides],
	);

	const turnsRef = useRef(turns);
	turnsRef.current = turns;
	const cutoffRef = useRef(defaultCollapsedCutoff);
	cutoffRef.current = defaultCollapsedCutoff;

	const toggleTurnCollapsed = useCallback((turnId: string) => {
		setOpenOverrides((prev) => {
			const idx = turnsRef.current.findIndex((x) => x.id === turnId);
			const defaultOpen = idx < 0 || idx >= cutoffRef.current;
			const currentlyOpen = prev[turnId] ?? defaultOpen;
			return { ...prev, [turnId]: !currentlyOpen };
		});
	}, []);

	const setTurnZoom = useCallback((turnId: string, nextZoom: number) => {
		const norm = normalizeTimingZoom(nextZoom);
		setChartZooms((prev) => {
			if ((prev[turnId] ?? 1) === norm) return prev;
			if (norm === 1) {
				const { [turnId]: _, ...rest } = prev;
				return rest;
			}
			return { ...prev, [turnId]: norm };
		});
	}, []);

	const expandTurnElision = useCallback((turnId: string, delta: number) => {
		setExpandedByTurn((prev) => {
			const cur = prev[turnId] ?? 0;
			const next = !Number.isFinite(delta) ? 100_000 : cur + Math.max(1, delta);
			return { ...prev, [turnId]: next };
		});
	}, []);

	const handlePickSubagent = useCallback(
		(subKey: string) => {
			onPickConversation(subKey as ConversationKey);
		},
		[onPickConversation],
	);

	const allCollapsed = turns.length > 0 && turns.every((tr, idx) => isTurnCollapsed(tr.id, idx));
	const toggleAllCollapsed = useCallback(() => {
		setOpenOverrides((prev) => {
			const list = turnsRef.current;
			const cut = cutoffRef.current;
			const everyCollapsed = list.length > 0 && list.every((tr, idx) => !(prev[tr.id] ?? idx >= cut));
			const targetOpen = everyCollapsed;
			const next: Record<string, boolean> = {};
			for (const tr of list) next[tr.id] = targetOpen;
			return next;
		});
	}, []);

	const handlePaneScroll = useCallback(() => {
		tipCtrl.hide();
		const el = scrollRef.current;
		if (!el) return;
		const nextBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 56;
		setAtBottom((prev) => (prev === nextBottom ? prev : nextBottom));
	}, [tipCtrl]);

	const jumpToLatest = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
		setAtBottom(true);
	}, []);

	const hasAnySubagents = totalSubagents > 0 || (latestPage?.conversations?.some((c) => !c.main) ?? false);

	// Describe the waterfall being viewed, not its transcript, tool arguments, or conversation names.
	const latestTurn = turns.at(-1);
	const snapshot = () => {
		if (!sendTarget || !latestTurn || loadError) return null;
		const duration =
			latestTurn.start !== null && latestTurn.end !== null
				? formatDurationSec(Math.max(0, latestTurn.end - latestTurn.start))
				: "";
		return [
			t(sendTarget.conversation === conversation ? "sendTimingScope" : "sendTimingOtherScope"),
			t("sendTimingTotals", turns.length, totalCalls, totalTools, totalSubagents),
			t("sendTimingLatest", latestTurn.number, duration),
		].join("\n");
	};

	return (
		<section aria-label={t("timingPaneTitle")} className={styles.pane} data-timing-pane="ready">
			<header className={styles.toolbar}>
				<span className={styles.summary} data-timing-summary="">
					{isLive ? <span aria-hidden="true" className={styles.liveDot} data-timing-live="" /> : null}
					{t("timingSummary", turns.length, totalCalls, totalTools, totalSubagents)}
				</span>

				<div className={styles.controls}>
					{turns.length > 1 ? (
						<Button data-timing-toggle-all="" density="compact" hierarchy="tertiary" onClick={toggleAllCollapsed}>
							{allCollapsed ? t("timingExpandAll") : t("timingCollapseAll")}
						</Button>
					) : null}

					<ConversationSelector
						onPick={onPickConversation}
						reported={latestPage?.conversations}
						session={session}
						value={conversation}
					/>

					{sendTarget ? (
						<SendToAgent
							compact
							context={snapshot}
							disabled={!latestTurn || Boolean(loadError)}
							source={t("timingPaneTitle")}
							t={t}
							target={sendTarget}
						/>
					) : null}

					<RefreshAction
						label={t("timingRefresh")}
						data={{ "data-timing-refresh": "" }}
						onClick={refresh}
						busy={refreshing}
					/>
				</div>
			</header>

			<div className={styles.scroll} onScroll={handlePaneScroll} ref={scrollRef}>
				{loadError ? <ErrorLine text={loadError} /> : null}

				{latestPage === null && !loadError ? (
					<LoadingStatus className={styles.centerNote} label={t("timingLoading")} />
				) : null}

				{hasMoreOlder ? (
					<div className={styles.olderWrap}>
						<Button
							data-timing-older=""
							density="compact"
							pending={loadingOlder}
							hierarchy="secondary"
							onClick={loadEarlier}
						>
							{t("timingLoadEarlier")}
						</Button>
					</div>
				) : turns.length > 0 ? (
					<p className={styles.centerNote}>{t("timingStartOfSession")}</p>
				) : latestPage !== null ? (
					<p className={styles.centerNote} data-timing-empty="">
						{t("timingEmpty")}
					</p>
				) : null}

				<div className={styles.turnsList} onPointerLeave={() => tipCtrl.hide()}>
					{turns.map((turn, idx) => {
						const prev = idx > 0 ? turns[idx - 1] : undefined;
						const gapSec =
							prev?.end !== null && prev?.end !== undefined && turn.start !== null && turn.start - prev.end > 1
								? turn.start - prev.end
								: null;
						const turnZoom = normalizeTimingZoom(chartZooms[turn.id] ?? 1);
						const collapsed = isTurnCollapsed(turn.id, idx);
						const liveNowSec = isTurnRunning(turn) ? nowSec : 0;

						return (
							<div key={turn.id} style={{ display: "contents" }}>
								{gapSec !== null && prev?.end !== null && prev?.end !== undefined && turn.start !== null ? (
									<button
										className={styles.idleGap}
										data-timing-gap=""
										onBlur={() => tipCtrl.hide()}
										onFocus={(e) => {
											const r = e.currentTarget.getBoundingClientRect();
											tipCtrl.show(
												`gap:${turn.id}`,
												{
													kind: "idle",
													prevEnd: prev.end!,
													nextStart: turn.start!,
													nextReceived: turn.received,
												},
												r.left,
												r.bottom,
											);
										}}
										onPointerMove={(e) =>
											tipCtrl.show(
												`gap:${turn.id}`,
												{
													kind: "idle",
													prevEnd: prev.end!,
													nextStart: turn.start!,
													nextReceived: turn.received,
												},
												e.clientX,
												e.clientY,
											)
										}
										type="button"
									>
										gap · {formatDurationSec(gapSec)}
									</button>
								) : null}

								<TurnWaterfallCard
									chartViewportWidth={chartViewportWidth}
									collapsed={collapsed}
									expandedRows={expandedByTurn[turn.id] ?? 0}
									liveNowSec={liveNowSec}
									onExpandTurnElision={expandTurnElision}
									onPickSubagent={handlePickSubagent}
									onToggleTurn={toggleTurnCollapsed}
									onZoomTurn={setTurnZoom}
									tipCtrl={tipCtrl}
									turn={turn}
									zoom={turnZoom}
								/>
							</div>
						);
					})}
				</div>

				{!atBottom && turns.length > 1 ? (
					<div className={styles.jumpLatestWrap}>
						<button
							className={styles.jumpLatestBtn}
							data-timing-jump-latest=""
							onClick={jumpToLatest}
							type="button"
						>
							{t("timingJumpLatest")}
						</button>
					</div>
				) : null}
			</div>

			<footer className={styles.legend} data-timing-legend="">
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.wait }} />
					{t("timingLegendWait")}
				</span>
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.stream }} />
					{t("timingLegendStream")}
				</span>
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.tool }} />
					{t("timingLegendTool")}
				</span>
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.nested }} />
					{t("timingLegendNested")}
				</span>
				{hasAnySubagents ? (
					<span className={styles.legendItem}>
						<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.subagent }} />
						{t("timingLegendSubagent")}
					</span>
				) : null}
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.fail }} />
					{t("timingLegendFail")}
				</span>
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.compact }} />
					{t("timingLegendCompact")}
				</span>
				<span className={styles.legendItem}>
					<i className={styles.legendSwatch} style={{ background: TIMING_LEGEND_SWATCHES.unknown }} />
					{t("timingLegendUnknown")}
				</span>
				<span className={styles.legendItem}>{t("timingLegendArrow")}</span>
			</footer>

			<TimingTooltipHost controller={tipCtrl} />
		</section>
	);
}

function ConversationSelector({
	session,
	value,
	reported,
	onPick,
}: {
	readonly session: SessionId;
	readonly value: ConversationKey;
	readonly reported?: readonly TimingConversationOption[];
	readonly onPick: (picked: ConversationKey) => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const agent = useSessionAgent(session, AGENT_CONVERSATIONS_READ);
	const rows = agent.kind === "ready" ? agent.held.data.conversations.rows : [];
	const main = agent.kind === "ready" ? agent.held.data.main : reported?.find((c) => c.main)?.key;

	const items = useMemo(() => {
		const map = new Map<string, { value: string; label: string; isMain: boolean }>();
		for (const item of reported ?? []) {
			const label = item.main
				? t("timingMainConversation")
				: `@${item.name}${item.live ? " · live" : item.archived ? " · done" : ""}`;
			map.set(item.key, { value: item.key, label, isMain: item.main });
		}
		for (const row of rows) {
			if (!map.has(row.conversation)) {
				const isMain = row.conversation === main;
				map.set(row.conversation, {
					value: row.conversation,
					label: isMain ? t("timingMainConversation") : `@${row.name || row.conversation}`,
					isMain,
				});
			}
		}
		if (!map.has(value)) {
			const isMain = value === main;
			map.set(value, {
				value: value,
				label: isMain ? t("timingMainConversation") : `@${value}`,
				isMain,
			});
		}
		return [...map.values()].sort((a, b) => (a.isMain ? -1 : b.isMain ? 1 : 0));
	}, [main, reported, rows, t, value]);

	if (items.length <= 1) return null;

	return (
		<Dropdown.Root<string>
			items={items}
			onOpenChange={popup.onOpenChange}
			onValueChange={(next) => {
				if (next !== null && next !== value) onPick(next as ConversationKey);
			}}
			open={popup.open}
			value={value}
		>
			<Dropdown.Trigger
				aria-label={t("timingConversationLabel")}
				className={styles.conversationTrigger}
				data-timing-conversation=""
				density="compact"
			>
				<Dropdown.Value className={styles.conversationValue} />
				<Dropdown.Icon className={styles.conversationIcon} />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

function statusDisplay(status: TimingTurn["status"]): string {
	switch (status) {
		case "done":
			return "Done";
		case "running":
			return "Running";
		case "aborted":
			return "Stopped";
		case "error":
			return "Error";
		case "unanswered":
			return "Unanswered";
	}
}

const TurnWaterfallCard = memo(function TurnWaterfallCard({
	turn,
	collapsed,
	expandedRows,
	chartViewportWidth,
	zoom,
	liveNowSec,
	tipCtrl,
	onToggleTurn,
	onExpandTurnElision,
	onZoomTurn,
	onPickSubagent,
}: {
	readonly turn: TimingTurn;
	readonly collapsed: boolean;
	readonly expandedRows: number;
	readonly chartViewportWidth: number;
	readonly zoom: number;
	/** Non-zero only while this turn (or one of its subagents) is actively running. */
	readonly liveNowSec: number;
	readonly tipCtrl: TimingTooltipController;
	readonly onToggleTurn: (turnId: string) => void;
	readonly onExpandTurnElision: (turnId: string, delta: number) => void;
	readonly onZoomTurn: (turnId: string, next: number) => void;
	readonly onPickSubagent: (conversation: string) => void;
}) {
	const { t } = useMessages(messages);
	const markerId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
	const cardRef = useRef<HTMLElement | null>(null);
	const headBarRef = useRef<HTMLDivElement | null>(null);
	const svgRef = useRef<SVGSVGElement | null>(null);
	const chartScrollRef = useRef<HTMLDivElement | null>(null);
	const axisScrollRef = useRef<HTMLDivElement | null>(null);
	const elisionTextRef = useRef<SVGTextElement | null>(null);

	useEffect(() => {
		if (collapsed) return;
		const card = cardRef.current;
		const head = headBarRef.current;
		if (!card || !head || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver((entries) => {
			const h = entries[0]?.borderBoxSize?.[0]?.blockSize ?? head.offsetHeight;
			if (h > 0) card.style.setProperty("--timing-head-sticky-offset", `${Math.round(h)}px`);
		});
		ro.observe(head);
		return () => ro.disconnect();
	}, [collapsed]);

	const effectiveNowSec = liveNowSec > 0 ? liveNowSec : (turn.end ?? turn.start ?? turn.received ?? 0);

	// Skip layout & arrow routing completely while the card is collapsed!
	const layout = useMemo(
		() =>
			collapsed
				? null
				: computeTurnChartLayout(turn, {
						containerWidth: chartViewportWidth,
						zoom,
						nowSec: effectiveNowSec,
						expandedRows,
					}),
		[chartViewportWidth, collapsed, effectiveNowSec, expandedRows, turn, zoom],
	);

	const chartWidth = layout?.width;
	const syncChartViewport = useCallback(() => {
		const chart = chartScrollRef.current;
		if (!chart || chartWidth === undefined) return;
		const scrollLeft = chart.scrollLeft;
		if (axisScrollRef.current) axisScrollRef.current.scrollLeft = scrollLeft;
		const label = elisionTextRef.current;
		if (label) {
			const viewportWidth = chart.clientWidth;
			const left = Math.max(0, Math.min(scrollLeft, chartWidth - viewportWidth));
			label.setAttribute("x", String(left + Math.min(viewportWidth, chartWidth) / 2));
		}
	}, [chartWidth]);

	// Zooming or changing rows can move or remount the label without firing scroll.
	useLayoutEffect(() => {
		if (layout) syncChartViewport();
	}, [layout, syncChartViewport]);

	// The actual grid column can resize even when the estimated chart width doesn't change.
	useEffect(() => {
		const chart = chartScrollRef.current;
		if (!chart || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(syncChartViewport);
		ro.observe(chart);
		return () => ro.disconnect();
	}, [syncChartViewport]);

	const handleChartWheel = useCallback(
		(e: React.WheelEvent) => {
			if (!(e.ctrlKey || e.metaKey)) return;
			e.preventDefault();
			const dir = e.deltaY < 0 ? 1 : -1;
			onZoomTurn(turn.id, stepTimingZoom(zoom, dir));
		},
		[onZoomTurn, turn.id, zoom],
	);

	const tipRegistry = useMemo(() => {
		const map = new Map<string, TooltipTarget>();
		if (!layout) return map;
		for (const band of layout.bands) {
			map.set(`band:${band.t}`, { kind: "band", band });
		}
		for (const arrow of layout.arrows) {
			map.set(`arrow:${arrow.key}`, { kind: "arrow", arrow, t0: layout.t0 });
		}
		for (const row of layout.rows) {
			if (row.kind === "subagent") {
				map.set(`row:${row.id}`, {
					kind: "subagent",
					subagent: row.subagent,
					...(row.launch ? { launch: row.launch } : {}),
					t0: layout.t0,
					nowSec: effectiveNowSec,
				});
			} else if (row.kind === "call") {
				const ownerTurn = row.subagent ? row.subagent.turn : turn;
				map.set(`row:${row.id}`, {
					kind: "call",
					call: row.call,
					turn: ownerTurn,
					t0: layout.t0,
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
				map.set(`row:${row.id}:wait`, {
					kind: "call",
					call: row.call,
					turn: ownerTurn,
					t0: layout.t0,
					seg: "wait",
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
				map.set(`row:${row.id}:stream`, {
					kind: "call",
					call: row.call,
					turn: ownerTurn,
					t0: layout.t0,
					seg: "stream",
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
			} else if (row.kind === "tool") {
				map.set(`row:${row.id}`, {
					kind: "tool",
					tool: row.tool,
					t0: layout.t0,
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
			} else if (row.kind === "nested") {
				map.set(`row:${row.id}`, {
					kind: "nested",
					nested: row.nested,
					parentTool: row.parentTool,
					t0: layout.t0,
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
			} else if (row.kind === "elision") {
				map.set(`row:${row.id}`, { kind: "elision", row, t0: layout.t0 });
			} else if (row.kind === "compact") {
				map.set(`row:${row.id}`, {
					kind: "compact",
					compact: row.compact,
					t0: layout.t0,
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
			} else {
				map.set(`row:${row.id}`, {
					kind: "activity",
					activity: row.activity,
					t0: layout.t0,
					...(row.subagent ? { subagent: row.subagent } : {}),
				});
			}
		}
		return map;
	}, [effectiveNowSec, layout, turn]);

	const handleSvgPointerMove = useCallback(
		(e: React.PointerEvent<SVGSVGElement>) => {
			const el = (e.target as Element | null)?.closest?.("[data-tip-key]");
			if (!el) {
				tipCtrl.hide();
				return;
			}
			const key = el.getAttribute("data-tip-key");
			const found = key ? tipRegistry.get(key) : undefined;
			if (key && found) tipCtrl.show(`${turn.id}:${key}`, found, e.clientX, e.clientY);
			else tipCtrl.hide();
		},
		[tipCtrl, tipRegistry, turn.id],
	);

	useEffect(() => {
		const svg = svgRef.current;
		if (!svg || collapsed) return;
		const onClick = (e: MouseEvent) => {
			const el = (e.target as Element | null)?.closest?.("[data-timing-elision]");
			if (!el) return;
			onExpandTurnElision(turn.id, e.shiftKey ? Number.POSITIVE_INFINITY : TIMING_ELISION_EXPAND_STEP);
		};
		svg.addEventListener("click", onClick);
		return () => svg.removeEventListener("click", onClick);
	}, [collapsed, onExpandTurnElision, turn.id]);

	const headerSummary = useMemo(() => {
		const subRuns = turn.subagents ?? [];
		let callCount = turn.calls.length;
		let toolCount = turn.tools.length;
		let totalInput = 0;
		let totalCacheRead = 0;
		let totalCost = 0;
		let nestedCount = 0;

		for (const c of turn.calls) {
			totalInput += c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
			totalCacheRead += c.usage.cacheRead;
			totalCost += c.usage.cost;
		}
		for (const tl of turn.tools) {
			nestedCount += tl.nested.length;
			totalCost += tl.modelUsage?.usage.cost ?? 0;
		}
		for (const s of subRuns) {
			for (const c of s.turn.calls) {
				callCount += 1;
				totalInput += c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
				totalCacheRead += c.usage.cacheRead;
				totalCost += c.usage.cost;
			}
			for (const tl of s.turn.tools) {
				toolCount += 1;
				nestedCount += tl.nested.length;
				totalCost += tl.modelUsage?.usage.cost ?? 0;
			}
		}
		void callCount;
		void toolCount;

		return { subRuns, totalInput, totalCacheRead, totalCost, nestedCount };
	}, [turn]);

	const t0 = layout?.t0 ?? turn.start ?? turn.received;
	const tEnd =
		layout?.tEnd ??
		(turn.status === "running" ? Math.max(effectiveNowSec, turn.end ?? t0 ?? effectiveNowSec) : (turn.end ?? t0));

	const metaParts: string[] = [formatClock(t0), statusDisplay(turn.status)];
	if (t0 !== null && tEnd !== null && Number.isFinite(tEnd - t0)) {
		metaParts.push(formatDurationSec(tEnd - t0));
	}
	metaParts.push(`${turn.calls.length} model ${turn.calls.length === 1 ? "call" : "calls"}`);
	metaParts.push(
		`${turn.tools.length} ${turn.tools.length === 1 ? "tool" : "tools"}${headerSummary.nestedCount > 0 ? ` (+${headerSummary.nestedCount} nested)` : ""}`,
	);
	if (headerSummary.subRuns.length > 0) {
		const names = [...new Set(headerSummary.subRuns.map((s) => `@${s.name}`))].join(", ");
		metaParts.push(
			`${headerSummary.subRuns.length} ${headerSummary.subRuns.length === 1 ? "subagent" : "subagents"} (${names})`,
		);
	}
	if (headerSummary.totalInput > 0) {
		const hit = pctString(headerSummary.totalCacheRead, headerSummary.totalInput);
		metaParts.push(`${compactFmt.format(headerSummary.totalInput)} in${hit ? ` (${hit} cached)` : ""}`);
	}
	const costStr = formatUsd(headerSummary.totalCost);
	if (costStr) metaParts.push(costStr);

	const turnTitle = `Turn ${turn.number}${turn.kind === "compact" ? " · compaction" : ""}`;
	const bands = layout?.bands ?? [];
	const hasAnyTimestamps = (turn.start !== null && turn.start > 0) || (turn.received !== null && turn.received > 0);

	return (
		<article
			className={styles.turnCard}
			data-collapsed={collapsed ? "true" : undefined}
			data-timing-turn={turn.id}
			ref={cardRef}
		>
			<div className={styles.turnHeadBar} ref={headBarRef}>
				<button
					aria-expanded={!collapsed}
					className={styles.turnHead}
					data-timing-turn-head=""
					onBlur={() => tipCtrl.hide()}
					onClick={() => onToggleTurn(turn.id)}
					onFocus={(e) => {
						const r = e.currentTarget.getBoundingClientRect();
						tipCtrl.show(
							`turn:${turn.id}`,
							{ kind: "turn", turn, bands, nowSec: effectiveNowSec },
							r.left,
							r.bottom,
						);
					}}
					onPointerMove={(e) =>
						tipCtrl.show(
							`turn:${turn.id}`,
							{ kind: "turn", turn, bands, nowSec: effectiveNowSec },
							e.clientX,
							e.clientY,
						)
					}
					type="button"
				>
					<span className={styles.turnPromptRow}>
						<span aria-hidden="true" className={styles.caret}>
							{collapsed ? "▸" : "▾"}
						</span>
						<strong className={styles.turnTitle}>{turnTitle}</strong>
						{turn.kind !== "compact" && turn.prompt ? (
							<span className={styles.turnExcerpt}>{turn.prompt}</span>
						) : null}
					</span>
					<span className={styles.turnMeta}>{metaParts.join(" · ")}</span>
				</button>

				{!collapsed && layout !== null ? (
					<fieldset
						aria-label={`${turnTitle} time scale`}
						className={styles.zoomGroup}
						data-timing-chart-zoom={turn.id}
					>
						<button
							aria-label={`${turnTitle}: ${t("timingZoomOut")}`}
							className={styles.zoomStep}
							data-timing-zoom-out=""
							disabled={zoom <= TIMING_ZOOMS[0]}
							onClick={() => onZoomTurn(turn.id, stepTimingZoom(zoom, -1))}
							title={t("timingZoomOut")}
							type="button"
						>
							−
						</button>
						<button
							className={styles.zoomScale}
							data-timing-scale=""
							disabled={zoom === 1}
							onClick={() => onZoomTurn(turn.id, 1)}
							title={t("timingZoomFitTitle")}
							type="button"
						>
							{formatTimingZoom(zoom)}
						</button>
						<button
							aria-label={`${turnTitle}: ${t("timingZoomIn")}`}
							className={styles.zoomStep}
							data-timing-zoom-in=""
							disabled={zoom >= TIMING_ZOOMS[TIMING_ZOOMS.length - 1]!}
							onClick={() => onZoomTurn(turn.id, stepTimingZoom(zoom, 1))}
							title={t("timingZoomIn")}
							type="button"
						>
							+
						</button>
					</fieldset>
				) : null}
			</div>

			{collapsed ? null : !hasAnyTimestamps || layout === null ? (
				<p className={styles.turnNote}>No timing timestamps were recorded for this turn.</p>
			) : (
				<div className={styles.turnBody}>
					<div className={styles.stickyAxisOverlay} data-timing-sticky-axis="">
						<div className={styles.labelHeader}>Elapsed from {formatClock(layout.t0)}</div>
						<div className={styles.axisRulerWrap} ref={axisScrollRef}>
							<svg
								aria-hidden="true"
								className={styles.svg}
								data-timing-axis-svg=""
								height={TIMING_HEADER_HEIGHT}
								viewBox={`0 0 ${layout.width} ${TIMING_HEADER_HEIGHT}`}
								width={layout.width}
							>
								{layout.ticks.map((tick) => (
									<g key={`sticky-${tick.label}`}>
										<line
											className={styles.gridLine}
											x1={tick.x}
											x2={tick.x}
											y1={0}
											y2={TIMING_HEADER_HEIGHT}
										/>
										<text className={styles.tickText} x={tick.x + 3} y={15}>
											{tick.label}
										</text>
									</g>
								))}
							</svg>
						</div>
					</div>

					<div className={styles.labels}>
						<div aria-hidden="true" className={styles.labelHeaderSpacer} />
						{layout.rows.map((row) => {
							const tipKey = `row:${row.id}`;
							const tipTarget = tipRegistry.get(tipKey);
							if (row.kind === "elision") {
								return (
									<button
										className={`${styles.labelRow} ${styles.elisionLabelRow}`}
										data-timing-elision-row=""
										data-timing-row="elision"
										key={row.id}
										onBlur={() => tipCtrl.hide()}
										onClick={(e) =>
											onExpandTurnElision(
												turn.id,
												e.shiftKey ? Number.POSITIVE_INFINITY : TIMING_ELISION_EXPAND_STEP,
											)
										}
										onFocus={(e) => {
											if (!tipTarget) return;
											const r = e.currentTarget.getBoundingClientRect();
											tipCtrl.show(`${turn.id}:${tipKey}`, tipTarget, r.left, r.bottom);
										}}
										onPointerMove={(e) => {
											if (tipTarget) tipCtrl.show(`${turn.id}:${tipKey}`, tipTarget, e.clientX, e.clientY);
										}}
										type="button"
									>
										<span className={styles.elisionLabelText}>{row.label}</span>
										{row.sublabel ? <span className={styles.elisionPill}>{row.sublabel}</span> : null}
										<span className={styles.rowDur}>{row.durationText}</span>
									</button>
								);
							}

							const inSub = "subagent" in row && row.subagent !== undefined && row.kind !== "subagent";
							const argHint = row.kind === "tool" || row.kind === "nested" ? row.argHint : null;

							const nameClass =
								row.kind === "subagent"
									? `${styles.rowName} ${styles.rowNameSubagent}`
									: inSub
										? row.kind === "call" || row.kind === "compact" || row.kind === "activity"
											? `${styles.rowName} ${styles.rowNameSubChild}`
											: `${styles.rowName} ${styles.rowNameSubDeep}`
										: row.kind === "tool"
											? `${styles.rowName} ${styles.rowNameTool}`
											: row.kind === "nested"
												? `${styles.rowName} ${styles.rowNameNested}`
												: styles.rowName;

							const showNestedGlyph =
								row.kind === "nested" ||
								row.kind === "subagent" ||
								(inSub && (row.kind === "call" || row.kind === "tool"));

							const rowTitle = argHint ? `${row.label} — ${argHint}` : row.label;

							return (
								<button
									className={
										row.kind === "subagent"
											? `${styles.labelRow} ${styles.labelRowInteractive}`
											: styles.labelRow
									}
									data-timing-row={row.kind}
									key={row.id}
									onBlur={() => tipCtrl.hide()}
									onClick={
										row.kind === "subagent" ? () => onPickSubagent(row.subagent.conversation) : undefined
									}
									onFocus={(e) => {
										if (!tipTarget) return;
										const r = e.currentTarget.getBoundingClientRect();
										tipCtrl.show(`${turn.id}:${tipKey}`, tipTarget, r.left, r.bottom);
									}}
									onPointerMove={(e) => {
										if (tipTarget) tipCtrl.show(`${turn.id}:${tipKey}`, tipTarget, e.clientX, e.clientY);
									}}
									type="button"
								>
									<span
										className={argHint ? `${nameClass} ${styles.rowNameWithArgs}` : nameClass}
										title={rowTitle}
									>
										{showNestedGlyph ? (
											<span aria-hidden="true" className={styles.nestedGlyph}>
												↳
											</span>
										) : null}
										{row.label}
									</span>
									{argHint ? (
										<span className={styles.rowArgHint} data-timing-arg-hint="" title={argHint}>
											{argHint}
										</span>
									) : null}
									{row.sublabel ? <span className={styles.rowSub}>{row.sublabel}</span> : null}
									<span className={styles.rowDur}>{row.durationText}</span>
								</button>
							);
						})}
					</div>

					<div
						className={styles.chartWrap}
						data-timing-chart-wrap=""
						onScroll={syncChartViewport}
						onWheel={handleChartWheel}
						ref={chartScrollRef}
					>
						<svg
							aria-label={`${turnTitle} timing waterfall`}
							className={styles.svg}
							data-timing-svg=""
							height={layout.height}
							onPointerLeave={() => tipCtrl.hide()}
							onPointerMove={handleSvgPointerMove}
							ref={svgRef}
							role="img"
							viewBox={`0 0 ${layout.width} ${layout.height}`}
							width={layout.width}
						>
							<defs>
								<marker
									id={`arw-${markerId}`}
									markerHeight={6}
									markerWidth={6}
									orient="auto"
									refX={6}
									refY={3}
									viewBox="0 0 6 6"
								>
									<path className={styles.arrowHead} d="M0,0L6,3L0,6z" />
								</marker>
							</defs>

							{layout.ticks.map((tick) => (
								<g key={tick.label}>
									<line className={styles.gridLine} x1={tick.x} x2={tick.x} y1={0} y2={layout.height} />
									<text className={styles.tickText} x={tick.x + 3} y={15}>
										{tick.label}
									</text>
								</g>
							))}

							{layout.rows.map((row) => (
								<line
									className={styles.rowRule}
									key={`rule-${row.id}`}
									x1={0}
									x2={layout.width}
									y1={row.y}
									y2={row.y}
								/>
							))}

							{layout.bands.map((band) => {
								const y0 = TIMING_HEADER_HEIGHT;
								const y1 = layout.height;
								return (
									<g
										className={styles.barGroup}
										data-timing-band=""
										data-tip-key={`band:${band.t}`}
										key={`band-${band.t}`}
									>
										<path className={styles.bandPath} d={sawtoothBandPath(band.x, band.w, y0, y1)} />
									</g>
								);
							})}

							<g data-timing-deps="">
								{layout.arrows.map((arrow) => (
									<g
										aria-label={
											arrow.kind === "launch"
												? `Model call ${arrow.call.index} → @${arrow.subagent.name}`
												: undefined
										}
										className={styles.linkGroup}
										data-timing-dep={arrow.kind}
										data-tip-key={`arrow:${arrow.key}`}
										key={arrow.key}
									>
										<path className={styles.depHit} d={arrow.path} />
										<path className={styles.depLine} d={arrow.path} markerEnd={`url(#arw-${markerId})`} />
									</g>
								))}
							</g>

							<g data-timing-bars="">
								{layout.rows.map((row) => {
									const midY = row.y + TIMING_ROW_HEIGHT / 2;
									if (row.kind === "elision") {
										const bandY = row.y + 3;
										const bandH = TIMING_ROW_HEIGHT - 6;
										return (
											<g
												aria-label={row.barLabel}
												className={styles.elisionBandGroup}
												data-timing-bar="elision"
												data-timing-elision=""
												data-tip-key={`row:${row.id}`}
												key={`bar-${row.id}`}
											>
												<path
													className={styles.elisionBandPath}
													d={horizontalSawtoothBandPath(0, layout.width, bandY, bandH)}
												/>
												<text className={styles.bandText} ref={elisionTextRef} y={midY + 3.5}>
													<tspan className={styles.elisionCaption}>{row.barLabel}</tspan>
													<tspan className={styles.elisionCaptionShort}>
														{row.expandStep === row.hiddenCount
															? `Show all ${row.hiddenCount}`
															: `Show ${row.expandStep} more`}
													</tspan>
												</text>
											</g>
										);
									}

									const barY = row.y + 5;
									const barH = TIMING_ROW_HEIGHT - 10;

									return (
										<g
											className={styles.barGroup}
											data-timing-bar={row.kind}
											data-tip-key={`row:${row.id}`}
											key={`bar-${row.id}`}
										>
											{row.segments.map((seg, sIdx) => (
												<rect
													className={seg.live ? styles.liveSegment : undefined}
													data-role={seg.role}
													data-seg={seg.seg}
													data-tip-key={seg.seg ? `row:${row.id}:${seg.seg}` : `row:${row.id}`}
													height={barH}
													key={`${row.id}-s-${sIdx}`}
													rx={2}
													strokeWidth={0.75}
													style={ROLE_SEGMENT_STYLES[seg.role]}
													width={seg.width}
													x={seg.x}
													y={barY}
												/>
											))}

											{(row.kind === "activity" || row.kind === "compact") && row.markerX !== null ? (
												<path
													d={`M${row.markerX},${midY - 4}l4,4l-4,4l-4,-4z`}
													data-role="compact"
													strokeWidth={0.75}
													style={ROLE_SEGMENT_STYLES.compact}
												/>
											) : null}

											{"barLabel" in row && row.barLabel ? (
												<text className={styles.inBarLabel} x={row.barLabelX} y={row.y + 17}>
													{row.barLabel}
												</text>
											) : null}
										</g>
									);
								})}
							</g>

							{layout.bands.map((band) => {
								const y0 = TIMING_HEADER_HEIGHT;
								const y1 = layout.height;
								const label = `wait${band.wait !== null ? ` · ${formatDurationSec(band.wait)}` : ""}`;
								return (
									<text
										className={styles.bandText}
										key={`band-lbl-${band.t}`}
										transform={`translate(${band.x + band.w / 2 + 3.5},${(y0 + y1) / 2}) rotate(-90)`}
									>
										{label}
									</text>
								);
							})}
						</svg>
					</div>

					{turn.notes.map((note) => (
						<p className={styles.turnNote} key={note}>
							{note}
						</p>
					))}
				</div>
			)}
		</article>
	);
});

function TimingTooltipHost({ controller }: { readonly controller: TimingTooltipController }) {
	const [target, setTarget] = useState<TooltipTarget | null>(() => controller.target);
	const boxRef = useRef<HTMLDivElement | null>(null);
	const sizeRef = useRef<{ width: number; height: number }>({ width: 280, height: 140 });

	const applyTransform = useCallback(() => {
		const el = boxRef.current;
		if (!el) return;
		const { width, height } = sizeRef.current;
		const vw = window.innerWidth || 1024;
		const vh = window.innerHeight || 768;
		const left = Math.max(8, Math.min(controller.x + 14, vw - width - 8));
		const top = controller.y + 16 + height > vh - 8 ? Math.max(8, controller.y - height - 12) : controller.y + 16;
		el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
	}, [controller]);

	useEffect(() => controller.subscribeTarget(() => setTarget(controller.target)), [controller]);

	useLayoutEffect(() => {
		const el = boxRef.current;
		if (!el || !target) return;
		const r = el.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) {
			sizeRef.current = { width: r.width, height: r.height };
		}
		applyTransform();
		return controller.subscribeMove(applyTransform);
	}, [applyTransform, controller, target]);

	const rendered = useMemo(() => (target ? renderTooltipData(target) : null), [target]);
	if (!rendered) return null;

	const { title, leadNote, rows, footNote } = rendered;

	return (
		<div className={styles.tooltip} data-timing-tooltip="" ref={boxRef} role="tooltip">
			{leadNote ? <p className={styles.tipNote}>{leadNote}</p> : null}
			<h3 className={styles.tipTitle}>{title}</h3>
			<dl className={styles.tipGrid}>
				{rows.map(([k, v]) =>
					v !== null && v !== undefined && v !== "" && v !== "—" ? (
						<div key={k} style={{ display: "contents" }}>
							<dt>{k}</dt>
							<dd>{v}</dd>
						</div>
					) : null,
				)}
			</dl>
			{footNote ? <p className={styles.tipNote}>{footNote}</p> : null}
		</div>
	);
}

function renderTooltipData(target: TooltipTarget): {
	title: string;
	leadNote?: string;
	rows: readonly [string, string | null | undefined][];
	footNote?: string | null;
} {
	const atWithOffset = (sec: number | null | undefined, t0: number): string | null => {
		if (sec === null || sec === undefined || !Number.isFinite(sec)) return null;
		return `${formatClock(sec)} (+${formatDurationSec(Math.max(0, sec - t0))})`;
	};

	if (target.kind === "subagent") {
		const { subagent: sub, launch, t0, nowSec } = target;
		const st = sub.turn;
		const sStart = st.start ?? st.received;
		const sEnd = st.status === "running" ? Math.max(nowSec, st.end ?? sStart ?? nowSec) : (st.end ?? sStart);
		const models = [...new Set(st.calls.map((c) => `${c.provider}/${c.model}`))];
		const promptTotal = st.calls.reduce((acc, c) => acc + c.usage.input + c.usage.cacheRead + c.usage.cacheWrite, 0);
		const outTok = st.calls.reduce((acc, c) => acc + c.usage.output, 0);
		const cost =
			st.calls.reduce((acc, c) => acc + c.usage.cost, 0) +
			st.tools.reduce((acc, tl) => acc + (tl.modelUsage?.usage.cost ?? 0), 0);
		return {
			title: `Subagent @${sub.name}`,
			rows: [
				["Conversation", `#${sub.conversation}${sub.archived ? " (archived)" : ""}`],
				[
					"Triggered by",
					launch
						? `Model call ${launch.call.index} · ${formatToolDisplay((launch.nested ?? launch.tool).name).label}`
						: null,
				],
				["Input received", atWithOffset(st.received, t0)],
				["First model call", atWithOffset(st.calls[0]?.start, t0)],
				["Started", atWithOffset(sStart, t0)],
				["Finished", st.status === "running" ? null : atWithOffset(st.end, t0)],
				["Duration", sStart !== null && sEnd !== null ? formatDurationSec(sEnd - sStart) : null],
				["Models", models.join(", ") || null],
				["Model calls", String(st.calls.length)],
				["Tools", String(st.tools.length)],
				["Prompt tokens", promptTotal > 0 ? intFmt.format(promptTotal) : null],
				["Output tokens", outTok > 0 ? intFmt.format(outTok) : null],
				["Estimated cost", formatUsd(cost)],
				["Status", statusDisplay(st.status)],
			],
			footNote: st.prompt ?? "Click the subagent label row to inspect its standalone conversation.",
		};
	}

	if (target.kind === "turn") {
		const { turn, bands, nowSec } = target;
		const subRuns = turn.subagents ?? [];
		const allCalls = [...turn.calls, ...subRuns.flatMap((s) => s.turn.calls)];
		const allTools = [...turn.tools, ...subRuns.flatMap((s) => s.turn.tools)];
		const t0 = turn.start ?? turn.received;
		const tEnd = turn.status === "running" ? Math.max(nowSec, turn.end ?? t0 ?? nowSec) : (turn.end ?? t0);
		const models = [...new Set(allCalls.map((c) => `${c.provider}/${c.model}`))];
		const modelTimeSec = allCalls.reduce((acc, c) => acc + (c.end !== null ? c.end - c.start : 0), 0);
		const completedTools = allTools.filter((tl) => tl.end !== null);
		const toolTimeSec = completedTools.reduce((acc, tl) => acc + (tl.end! - tl.start), 0);
		const longestTool = completedTools.reduce<TimingToolCall | null>(
			(best, tl) => (!best || tl.end! - tl.start > best.end! - best.start ? tl : best),
			null,
		);
		const failedTools = allTools.filter((tl) => tl.success === false).length;
		const nestedCount = allTools.reduce((acc, tl) => acc + tl.nested.length, 0);
		const waitedSec = bands.reduce((acc, b) => acc + (b.wait ?? 0), 0);

		const freshIn = allCalls.reduce((acc, c) => acc + c.usage.input, 0);
		const cacheRead = allCalls.reduce((acc, c) => acc + c.usage.cacheRead, 0);
		const cacheWrite = allCalls.reduce((acc, c) => acc + c.usage.cacheWrite, 0);
		const promptTotal = freshIn + cacheRead + cacheWrite;
		const outTok = allCalls.reduce((acc, c) => acc + c.usage.output, 0);
		const reasonTok = allCalls.reduce((acc, c) => acc + (c.usage.reasoning ?? 0), 0);
		const totalCost =
			allCalls.reduce((acc, c) => acc + c.usage.cost, 0) +
			allTools.reduce((acc, tl) => acc + (tl.modelUsage?.usage.cost ?? 0), 0);

		return {
			title: `Turn ${turn.number}${turn.status === "running" ? " · in progress" : ""}`,
			rows: [
				["Received", turn.received !== null ? formatClock(turn.received) : null],
				["First activity", t0 !== null ? formatClock(t0) : null],
				["Last activity", turn.end !== null && t0 !== null ? atWithOffset(turn.end, t0) : null],
				["Elapsed", t0 !== null && tEnd !== null ? formatDurationSec(tEnd - t0) : null],
				["Models", models.join(", ") || null],
				[
					"Model requests",
					allCalls.length > 0 ? `${allCalls.length} · ${formatDurationSec(modelTimeSec)} summed` : "0",
				],
				[
					"Tools",
					allTools.length > 0
						? `${allTools.length}${nestedCount > 0 ? ` (+${nestedCount} nested)` : ""} · ${formatDurationSec(toolTimeSec)} summed${failedTools > 0 ? ` · ${failedTools} failed` : ""}`
						: null,
				],
				[
					"Subagents",
					subRuns.length > 0 ? `${subRuns.length} (${subRuns.map((s) => `@${s.name}`).join(", ")})` : null,
				],
				[
					"Longest tool",
					longestTool
						? `${formatToolDisplay(longestTool.name).label} · ${formatDurationSec(longestTool.end! - longestTool.start)}`
						: null,
				],
				["Recorded wait", bands.length > 0 ? `${bands.length} · ${formatDurationSec(waitedSec)}` : null],
				[
					"Prompt tokens",
					promptTotal > 0
						? `${intFmt.format(promptTotal)}${cacheRead > 0 ? ` (${pctString(cacheRead, promptTotal)} cached)` : ""}`
						: null,
				],
				[
					"Output tokens",
					outTok > 0
						? `${intFmt.format(outTok)}${reasonTok > 0 ? ` (${intFmt.format(reasonTok)} reasoning)` : ""}`
						: null,
				],
				["Estimated cost", formatUsd(totalCost)],
				[
					"Status",
					turn.statusDetail ? `${statusDisplay(turn.status)} · ${turn.statusDetail}` : statusDisplay(turn.status),
				],
			],
			footNote: turn.prompt,
		};
	}

	if (target.kind === "idle") {
		return {
			title: "Gap between turns",
			rows: [
				["Previous turn ended", formatClock(target.prevEnd)],
				["Next turn started", formatClock(target.nextStart)],
				["Gap", formatDurationSec(target.nextStart - target.prevEnd)],
				["Next prompt received", target.nextReceived !== null ? formatClock(target.nextReceived) : null],
			],
		};
	}

	if (target.kind === "call") {
		const { call: c, t0, seg, subagent } = target;
		const promptTotal = c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
		const ttftSec = c.firstToken !== null ? Math.max(0, c.firstToken - c.start) : null;
		const streamSec = c.firstToken !== null && c.end !== null ? Math.max(0, c.end - c.firstToken) : null;
		const tokRate =
			streamSec !== null && streamSec > 0.02 && c.usage.output > 0
				? `${Math.round(c.usage.output / streamSec)} tokens/s`
				: null;
		const phaseNote = seg === "wait" ? "First-token wait" : seg === "stream" ? "Streaming" : undefined;
		const subNote = subagent ? `@${subagent.name}` : undefined;

		return {
			title: `Model call ${c.index} · ${c.model}`,
			leadNote: [subNote, phaseNote].filter(Boolean).join(" · ") || undefined,
			rows: [
				["Provider", `${c.provider} · ${c.api}`],
				["Response model", c.responseModel && c.responseModel !== c.model ? c.responseModel : null],
				["Thinking level", c.thinkingLevel],
				["Request start", atWithOffset(c.start, t0)],
				["Time to first token", ttftSec !== null ? formatDurationSec(ttftSec) : null],
				["Streaming", streamSec !== null ? formatDurationSec(streamSec) : null],
				["Request duration", c.end !== null ? formatDurationSec(c.end - c.start) : "Running"],
				["Output rate", tokRate],
				["Request payload", formatBytes(c.requestBytes)],
				[
					"Input tokens",
					promptTotal > 0
						? `${intFmt.format(promptTotal)}${c.usage.cacheRead > 0 ? ` (${intFmt.format(c.usage.cacheRead)} cached)` : ""}${c.usage.cacheWrite > 0 ? ` · ${intFmt.format(c.usage.cacheWrite)} written` : ""}`
						: null,
				],
				[
					"Output tokens",
					c.usage.output > 0
						? `${intFmt.format(c.usage.output)}${c.usage.reasoning ? ` (${intFmt.format(c.usage.reasoning)} reasoning)` : ""}`
						: null,
				],
				["Cached share", pctString(c.usage.cacheRead, promptTotal)],
				["Estimated cost", formatUsd(c.usage.cost)],
				["Tools requested", c.toolRequests > 0 ? String(c.toolRequests) : null],
				["Stop reason", c.errorMessage ? `${c.stopReason} · ${c.errorMessage}` : c.stopReason],
			],
			footNote:
				c.firstToken === null && !c.live
					? "First-token timestamp was not observed live (phase split unavailable)."
					: null,
		};
	}

	if (target.kind === "tool") {
		const { tool: tl, t0, subagent } = target;
		const mu = tl.modelUsage;
		return {
			title: tl.name,
			leadNote: subagent ? `@${subagent.name}` : undefined,
			rows: [
				["MCP server", tl.server],
				["Requested by", tl.call !== null ? `Model call ${tl.call}` : null],
				["Next model call", tl.returnsTo !== null ? `Model call ${tl.returnsTo}` : null],
				["Requested", atWithOffset(tl.requested, t0)],
				["Start delay", tl.requested !== null ? formatDurationSec(Math.max(0, tl.start - tl.requested)) : null],
				["Started", atWithOffset(tl.start, t0)],
				["Finished", atWithOffset(tl.end, t0)],
				["Duration", tl.end !== null ? formatDurationSec(tl.end - tl.start) : "Running"],
				["Result", tl.success === null ? "Running" : tl.success ? "Succeeded" : "Failed"],
				["Arguments", formatToolArgsPreview(tl.argsPreview) ?? formatToolArgsPreview(tl.argsSummary)],
				["Input size", formatBytes(tl.argumentBytes)],
				[
					"Result size",
					tl.resultChars !== null
						? `${intFmt.format(tl.resultChars)} chars${tl.resultImages > 0 ? ` · ${tl.resultImages} image(s)` : ""}`
						: null,
				],
				["Nested calls", tl.nested.length > 0 ? String(tl.nested.length) : null],
				[
					"Model tool",
					mu
						? `${[mu.provider, mu.model].filter(Boolean).join("/") || "model"} · ${intFmt.format(mu.usage.input + mu.usage.output)} tok${formatUsd(mu.usage.cost) ? ` · ${formatUsd(mu.usage.cost)}` : ""}`
						: null,
				],
			],
		};
	}

	if (target.kind === "nested") {
		const { nested: n, parentTool, t0, subagent } = target;
		const mu = n.modelUsage;
		return {
			title: `↳ ${n.name}`,
			leadNote: subagent ? `@${subagent.name}` : undefined,
			rows: [
				["Parent tool", parentTool.name],
				["Arguments", formatToolArgsPreview(n.argsPreview) ?? formatToolArgsPreview(n.argsSummary)],
				["MCP server", n.server],
				["Started", atWithOffset(n.start, t0)],
				["Finished", atWithOffset(n.end, t0)],
				["Duration", n.end !== null ? formatDurationSec(n.end - n.start) : "Running"],
				["Status", n.status === "ok" ? "Succeeded" : n.status === "error" ? "Failed" : "Running"],
				[
					"Model tool",
					mu
						? `${[mu.provider, mu.model].filter(Boolean).join("/") || "model"} · ${intFmt.format(mu.usage.input + mu.usage.output)} tok`
						: null,
				],
			],
			footNote: n.estimatedPlacement
				? "Sequential placement inside parent tool (historical nested record kept duration only)."
				: null,
		};
	}

	if (target.kind === "arrow") {
		const { arrow, t0 } = target;
		if (arrow.kind === "launch") {
			const { call, tool, nested, subagent: sub } = arrow;
			const observedStart = nested ? (nested.estimatedPlacement ? null : nested.start) : tool.start;
			return {
				title: `Model call ${call.index} → @${sub.name}`,
				rows: [
					["Parent tool", formatToolDisplay(tool.name).label],
					["Nested tool", nested ? formatToolDisplay(nested.name).label : null],
					["Model call finished", atWithOffset(call.end, t0)],
					["Trigger started", atWithOffset(observedStart, t0)],
					["Input received", atWithOffset(sub.turn.received, t0)],
					["First subagent model call", atWithOffset(sub.turn.calls[0]?.start, t0)],
				],
			};
		}
		if (arrow.kind === "request") {
			return {
				title: `Model call ${arrow.call.index} → ${formatToolDisplay(arrow.tool.name).label}`,
				leadNote: arrow.subagent ? `@${arrow.subagent.name}` : undefined,
				rows: [
					["Requested", atWithOffset(arrow.tool.requested, t0)],
					["Tool started", atWithOffset(arrow.tool.start, t0)],
					[
						"Dispatch delay",
						arrow.tool.requested !== null
							? formatDurationSec(Math.max(0, arrow.tool.start - arrow.tool.requested))
							: null,
					],
				],
			};
		}
		if (arrow.kind === "return") {
			return {
				title: `${formatToolDisplay(arrow.tool.name).label} → Model call ${arrow.call.index}`,
				leadNote: arrow.subagent ? `@${arrow.subagent.name}` : undefined,
				rows: [
					["Tool finished", atWithOffset(arrow.tool.end, t0)],
					["Next model call", atWithOffset(arrow.call.start, t0)],
					[
						"Turnaround delay",
						arrow.tool.end !== null ? formatDurationSec(Math.max(0, arrow.call.start - arrow.tool.end)) : null,
					],
				],
			};
		}
		return { title: "Dependency", rows: [] };
	}

	if (target.kind === "band") {
		const { band } = target;
		return {
			title: `${band.items.length} parked ${band.items.length === 1 ? "wait" : "waits"}`,
			rows: band.items.map((g) => [
				g.label,
				g.resolved !== null ? `Resolved after ${formatDurationSec(g.resolved - g.requested)}` : "Waiting",
			]),
			footNote:
				band.wait === null
					? "Wait duration unknown."
					: `${formatDurationSec(band.wait)} unioned wait collapsed on axis.`,
		};
	}

	if (target.kind === "elision") {
		const { row, t0 } = target;
		return {
			title: `${row.hiddenCount} middle steps elided`,
			rows: [
				["Model calls", row.hiddenCalls > 0 ? String(row.hiddenCalls) : null],
				["Tool / nested calls", row.hiddenTools > 0 ? String(row.hiddenTools) : null],
				["Subagent lanes", row.hiddenSubagents > 0 ? String(row.hiddenSubagents) : null],
				["Span start", atWithOffset(row.spanStart, t0)],
				["Span end", atWithOffset(row.spanEnd, t0)],
				[
					"Elided span",
					row.spanStart !== null && row.spanEnd !== null ? formatDurationSec(row.spanEnd - row.spanStart) : null,
				],
			],
			footNote: `Click to reveal ${row.expandStep} more steps (Shift-click to reveal all ${row.hiddenCount}).`,
		};
	}

	if (target.kind === "compact") {
		const { compact: c, t0, subagent } = target;
		return {
			title: "Compaction",
			leadNote: subagent ? `@${subagent.name}` : undefined,
			rows: [
				["Trigger", c.trigger],
				["Started", c.measured ? atWithOffset(c.start, t0) : null],
				["Finished", atWithOffset(c.end, t0)],
				[
					"Duration",
					c.end !== null && c.measured
						? formatDurationSec(c.end - c.start)
						: c.end === null
							? "Running"
							: "Not measured",
				],
			],
		};
	}

	const { activity: a, t0, subagent } = target;
	return {
		title: a.label,
		leadNote: subagent ? `@${subagent.name}` : undefined,
		rows: [
			["At", atWithOffset(a.at, t0)],
			["Duration", a.durationMs !== null ? formatDurationSec(a.durationMs / 1000) : "Point event"],
			["Details", a.detail],
		],
	};
}
