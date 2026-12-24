// Personal preferences, system metrics schemas, and helper exports for `rcarmo.powertoys`.

import { arr, bool, int, method, nul, num, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { powertoysPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";
export {
	buildNullableSparklinePath,
	buildSparklineAreaPath,
	buildSparklinePath,
	clampPercentSeries,
	classifyUsageSeverity,
	formatBytesCompact,
	formatPercentCompact,
	MAX_METER_SAMPLES,
	type MeterSeverity,
	type ResolvedMeterRow,
	resolveCurrentRssBytes,
	resolveSystemMeterRows,
	SPARKLINE_HEIGHT,
	SPARKLINE_WIDTH,
	sanitizeFiniteSeries,
} from "./meters-math.ts";
export type {
	RecordedTimingState,
	TimingActivity,
	TimingCompaction,
	TimingConversationOption,
	TimingModelCall,
	TimingNestedCall,
	TimingPage,
	TimingSubagentRun,
	TimingTokenUsage,
	TimingToolCall,
	TimingTurn,
	TimingTurnStatus,
	TimingWaitGate,
} from "./own.ts";
export {
	COMPOSER_HEIGHT_STORAGE_KEY,
	COMPOSER_MAX_HEIGHT_CAP,
	COMPOSER_MIN_HEIGHT_DESKTOP,
	COMPOSER_MIN_HEIGHT_MOBILE,
	clampComposerHeight,
	readStoredComposerHeight,
	writeStoredComposerHeight,
} from "./resize.ts";
export {
	approvalBands,
	attachSubagentTurns,
	buildTimingTurns,
	computeTurnChartLayout,
	emptyRecordedTimingState,
	extractSenderConversation,
	formatDurationSec,
	formatPromptExcerpt,
	formatTimingZoom,
	formatToolDisplay,
	normalizeTimingZoom,
	routeDependencyArrow,
	stepTimingZoom,
	TIMING_HEADER_HEIGHT,
	TIMING_ROW_HEIGHT,
	TIMING_ZOOMS,
	type TimingZoom,
	type TurnChartLayout,
} from "./timing.ts";
export {
	formatFocusDocumentTitle,
	readFocusedPaneTitle,
	readModalTitle,
	readMountedSessionId,
	readScreenTitle,
	type SessionTitleFacts,
	type SessionTurnStatus,
} from "./title.ts";

export const ProcessMemorySnapshotSchema = obj({
	rssBytes: num(),
	heapTotalBytes: num(),
	heapUsedBytes: num(),
	externalBytes: num(),
	arrayBuffersBytes: num(),
	vmRssBytes: union([num(), nul()]),
	vmHwmBytes: union([num(), nul()]),
	pssBytes: union([num(), nul()]),
	cgroupMemoryBytes: union([num(), nul()]),
	threads: union([int({ min: 0 }), nul()]),
});

export type ProcessMemorySnapshot = Static<typeof ProcessMemorySnapshotSchema>;

export const GpuEngineSnapshotSchema = obj({
	name: str(),
	busyPercent: union([num(), nul()]),
});

export type GpuEngineSnapshot = Static<typeof GpuEngineSnapshotSchema>;

export const GpuDeviceSnapshotSchema = obj({
	id: str(),
	name: str(),
	driver: str(),
	busyPercent: union([num(), nul()]),
	busySeries: arr(union([num(), nul()])),
	memoryUsedBytes: union([num(), nul()]),
	memoryTotalBytes: union([num(), nul()]),
	memorySeries: arr(union([num(), nul()])),
	clockCurMhz: union([num(), nul()]),
	clockMaxMhz: union([num(), nul()]),
	engines: arr(GpuEngineSnapshotSchema),
});

export type GpuDeviceSnapshot = Static<typeof GpuDeviceSnapshotSchema>;

export const SystemMetricsSnapshotSchema = obj({
	hostname: str(),
	platform: str(),
	arch: str(),
	logicalCores: int({ min: 1 }),
	loadAvg: arr(num()),
	sampleIntervalMs: int({ min: 250 }),
	cpuPercent: union([num(), nul()]),
	cpuSeries: arr(union([num(), nul()])),
	ramPercent: num(),
	ramUsedBytes: num(),
	ramTotalBytes: num(),
	ramSeries: arr(num()),
	bufferCacheBytes: union([num(), nul()]),
	bufferCacheSeriesBytes: arr(num()),
	swapPercent: union([num(), nul()]),
	swapUsedBytes: num(),
	swapTotalBytes: num(),
	swapSeries: arr(num()),
	storageAvailableBytes: union([num(), nul()]),
	storageTotalBytes: union([num(), nul()]),
	storageAvailablePercentSeries: arr(num()),
	ioPressureSomePercent: union([num(), nul()]),
	ioPressureFullPercent: union([num(), nul()]),
	ioPressureSomeSeries: arr(num()),
	ioPressureFullSeries: arr(num()),
	processMemory: ProcessMemorySnapshotSchema,
	processRssSeriesBytes: arr(num()),
	gpus: arr(GpuDeviceSnapshotSchema),
});

export type SystemMetricsSnapshot = Static<typeof SystemMetricsSnapshotSchema>;

/** Server remote contract providing demand-driven host & process telemetry for the sidebar HUD and Code Mode tools. */
export const PowertoysSystemMetrics = powertoysPlugin.remote("system-metrics", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		read: method(obj({}), SystemMetricsSnapshotSchema),
	},
});

/** Shows or hides the Timing waterfall pane in the session `+` menu and command palette. */
export const TimingPanePreference = powertoysPlugin.preference<boolean>("timing-pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Shows or hides live CPU/RAM/storage/I/O/RSS/GPU sparklines under Subscriptions in the left sidebar. */
export const SystemMetersPreference = powertoysPlugin.preference<boolean>("system-meters", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Enables the vertical thumb dragger on Pi Roam compose boxes when `rcarmo.powertoys` is active. */
export const ComposerResizePreference = powertoysPlugin.preference<boolean>("composer-resize", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Hides the solo "Invite people to this session" chip above the compose box while keeping active collaborator chips visible. */
export const HideInvitePreference = powertoysPlugin.preference<boolean>("hide-invite", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Updates `document.title` with the current session, focused pane, live turn status, and modal/view context. */
export const FocusTitlePreference = powertoysPlugin.preference<boolean>("focus-title", {
	version: 1,
	schema: bool(),
	default: true,
});
