// Personal preferences, system metrics schemas, and helper exports for `rcarmo.powertoys`.

import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ModelId, ProviderId, ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	DEFAULT_MODEL_ALLOWLIST_CONFIG,
	MAX_MODEL_ALLOWLIST_ITEMS,
	MAX_MODEL_LABEL_LENGTH,
	type ModelAllowlistConfig,
} from "../../shared/model-allowlist/model-allowlist.ts";
import { messages } from "./messages.ts";
import { powertoysPlugin } from "./plugin.ts";
import { MAX_TERMINAL_UPLOAD_BASE64_LENGTH, MAX_TERMINAL_UPLOAD_FILES } from "./terminal-upload.ts";

export type { ModelAllowlistConfig, ModelAllowlistItem } from "../../shared/model-allowlist/model-allowlist.ts";
export { messages } from "./messages.ts";
export {
	buildNullableSparklinePath,
	buildSparklineAreaPath,
	buildSparklinePath,
	clampPercentSeries,
	classifyUsageSeverity,
	formatBytesCompact,
	formatDurationCompact,
	formatPercentCompact,
	formatRateCompact,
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
export { isShiftModEnter, LAYOUT_COMMANDS, type PaneMoveDirection } from "./pane-controls-math.ts";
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
	MAX_TERMINAL_UPLOAD_BYTES,
	MAX_TERMINAL_UPLOAD_FILES,
	quoteShellPath,
	quoteTerminalUploadPaths,
	sanitizeUploadFilename,
	type TerminalUploadPayloadFile,
} from "./terminal-upload.ts";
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
	formatToolArgsPreview,
	formatToolDisplay,
	horizontalSawtoothBandPath,
	normalizeTimingZoom,
	routeDependencyArrow,
	sawtoothBandPath,
	stepTimingZoom,
	summarizeToolArgs,
	TIMING_DEFAULT_MAX_ROWS,
	TIMING_ELISION_EXPAND_STEP,
	TIMING_ELISION_HEAD_ROWS,
	TIMING_ELISION_TAIL_ROWS,
	TIMING_HEADER_HEIGHT,
	TIMING_MAX_CHART_TICKS,
	TIMING_MAX_SVG_WIDTH,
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

export const LinuxPsiWindowSchema = obj({
	someAvg10: num(),
	someAvg60: union([num(), nul()]),
	someAvg300: union([num(), nul()]),
	fullAvg10: union([num(), nul()]),
	fullAvg60: union([num(), nul()]),
	fullAvg300: union([num(), nul()]),
	windowStallPercent: union([num(), nul()]),
});

export type LinuxPsiWindow = Static<typeof LinuxPsiWindowSchema>;

export const IoMetricsSourceSchema = union([lit("block"), lit("cgroup"), lit("process"), lit("rusage"), nul()]);

export type IoMetricsSource = Static<typeof IoMetricsSourceSchema>;

export const IoMetricsSnapshotSchema = obj({
	source: IoMetricsSourceSchema,
	deviceCount: int({ min: 0 }),
	readBytesPerSec: union([num(), nul()]),
	writeBytesPerSec: union([num(), nul()]),
	totalBytesPerSec: union([num(), nul()]),
	totalBytesPerSecSeries: arr(union([num(), nul()])),
	readIops: union([num(), nul()]),
	writeIops: union([num(), nul()]),
	busyPercent: union([num(), nul()]),
	busySeries: arr(union([num(), nul()])),
	dirtyBytes: union([num(), nul()]),
	writebackBytes: union([num(), nul()]),
	processReadBytes: union([num(), nul()]),
	processWriteBytes: union([num(), nul()]),
	processReadChars: union([num(), nul()]),
	processWriteChars: union([num(), nul()]),
	processFsReads: union([num(), nul()]),
	processFsWrites: union([num(), nul()]),
});

export type IoMetricsSnapshot = Static<typeof IoMetricsSnapshotSchema>;

/** Primary network interface only (Linux `/proc/net/route` + `/proc/net/dev`); absent off Linux. */
export const NetworkMetricsSnapshotSchema = obj({
	interface: union([str(), nul()]),
	/** Counters for the primary interface are readable (rates may still be sampling). */
	available: bool(),
	rxBytesPerSec: union([num(), nul()]),
	txBytesPerSec: union([num(), nul()]),
	totalBytesPerSec: union([num(), nul()]),
	rxBytesPerSecSeries: arr(union([num(), nul()])),
	txBytesPerSecSeries: arr(union([num(), nul()])),
});

export type NetworkMetricsSnapshot = Static<typeof NetworkMetricsSnapshotSchema>;

export const RuntimeMetricsSnapshotSchema = obj({
	engine: union([lit("node"), lit("bun")]),
	runtimeVersion: str(),
	vmName: union([lit("V8"), lit("JavaScriptCore")]),
	vmVersion: union([str(), nul()]),
	allocatorName: union([str(), nul()]),
	sqliteVersion: union([str(), nul()]),
	uptimeSec: num(),
	cpuPercent: union([num(), nul()]),
	cpuUserPercent: union([num(), nul()]),
	cpuSysPercent: union([num(), nul()]),
	eventLoopUtilizationPercent: union([num(), nul()]),
	eventLoopLagP50Ms: union([num(), nul()]),
	eventLoopLagP95Ms: union([num(), nul()]),
	eventLoopLagP99Ms: union([num(), nul()]),
	eventLoopLagMaxMs: union([num(), nul()]),
	heapLimitBytes: union([num(), nul()]),
	mallocedBytes: union([num(), nul()]),
	peakMallocedBytes: union([num(), nul()]),
	allocRateBytesPerSec: union([num(), nul()]),
	nativeContexts: union([int({ min: 0 }), nul()]),
	detachedContexts: union([int({ min: 0 }), nul()]),
	heapOldUsedBytes: union([num(), nul()]),
	heapNewUsedBytes: union([num(), nul()]),
	heapCodeBytes: union([num(), nul()]),
	jscObjectCount: union([int({ min: 0 }), nul()]),
	jscProtectedObjectCount: union([int({ min: 0 }), nul()]),
	mimallocCommittedBytes: union([num(), nul()]),
	mimallocAbandonedPages: union([int({ min: 0 }), nul()]),
	availableMemoryBytes: union([num(), nul()]),
	constrainedMemoryBytes: union([num(), nul()]),
	gcCountDelta: union([int({ min: 0 }), nul()]),
	gcMajorCountDelta: union([int({ min: 0 }), nul()]),
	gcPauseMsDelta: union([num(), nul()]),
	gcMaxPauseMs: union([num(), nul()]),
	majorPageFaults: union([int({ min: 0 }), nul()]),
	majorPageFaultsDelta: union([int({ min: 0 }), nul()]),
	minorPageFaultsDelta: union([int({ min: 0 }), nul()]),
	voluntaryCtxSwitchesDelta: union([int({ min: 0 }), nul()]),
	involuntaryCtxSwitchesDelta: union([int({ min: 0 }), nul()]),
	openFds: union([int({ min: 0 }), nul()]),
	maxFds: union([int({ min: 0 }), nul()]),
	activeResourcesTotal: union([int({ min: 0 }), nul()]),
	activeResourcesSummary: union([str(), nul()]),
});

export type RuntimeMetricsSnapshot = Static<typeof RuntimeMetricsSnapshotSchema>;

export const WorkerFleetSnapshotSchema = obj({
	running: int({ min: 0 }),
	starting: int({ min: 0 }),
	stopping: int({ min: 0 }),
	failed: int({ min: 0 }),
	rssBytes: union([num(), nul()]),
	threads: union([int({ min: 0 }), nul()]),
	readBytes: union([num(), nul()]),
	writeBytes: union([num(), nul()]),
	readChars: union([num(), nul()]),
	writeChars: union([num(), nul()]),
});

export type WorkerFleetSnapshot = Static<typeof WorkerFleetSnapshotSchema>;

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
	cpuPsi: opt(union([LinuxPsiWindowSchema, nul()])),
	memoryPsi: opt(union([LinuxPsiWindowSchema, nul()])),
	ioPsi: opt(union([LinuxPsiWindowSchema, nul()])),
	io: opt(IoMetricsSnapshotSchema),
	network: opt(NetworkMetricsSnapshotSchema),
	processMemory: ProcessMemorySnapshotSchema,
	processRssSeriesBytes: arr(num()),
	runtime: opt(RuntimeMetricsSnapshotSchema),
	workers: opt(WorkerFleetSnapshotSchema),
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

/** The seeded Global settings Thing for PowerToys (`Settings -> PowerToys`). */
export const PowertoysSettingsKind = powertoysPlugin.thing("settings", {
	version: 1,
	seed: { name: "PowerToys", input: {} },
	input: obj({}),
	ticks: {
		view: { label: messages.message("sectionTitle"), atLeast: viewer, for: "people", gives: [] },
	},
});

export const LinkPreviewsPreference = powertoysPlugin.preference<boolean>("link-previews", {
	version: 1,
	schema: bool(),
	default: false,
});
export const LocalImagesPreference = powertoysPlugin.preference<boolean>("local-images", {
	version: 1,
	schema: bool(),
	default: false,
});
const PreviewImageMetadataSchema = obj({
	mime: oneOf("image/png", "image/jpeg", "image/webp"),
	width: int({ min: 1, max: 8192 }),
	height: int({ min: 1, max: 8192 }),
	bytes: int({ min: 1, max: 5 * 1024 * 1024 }),
});
export type PreviewImageMetadata = Static<typeof PreviewImageMetadataSchema>;
const LinkPreviewSchema = obj({
	title: str({ max: 512 }),
	description: str({ max: 2048 }),
	image: union([str({ max: 700000 }), nul()]),
	imageMetadata: opt(PreviewImageMetadataSchema),
	cover: opt(lit(true)),
});
export type LinkPreview = Static<typeof LinkPreviewSchema>;
export const PowertoysLinkPreviews = powertoysPlugin.remote("link-previews-service", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { read: method(obj({ url: str({ min: 1, max: 2048 }) }), union([LinkPreviewSchema, nul()])) },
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

/** Opts this person into showing active agent chats in the Coding rail footer. */
export const ActiveAgentsPreference = powertoysPlugin.preference<boolean>("active-agents", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Opts this person into a reminder under the composer when the chat is waiting for an answer to a Question. */
export const QuestionReminderPreference = powertoysPlugin.preference<boolean>("question-reminder", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Shows an explicit, person-only action to draft a context handoff request. */
export const HandoffRequestPreference = powertoysPlugin.preference<boolean>("handoff-request", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Enables the vertical thumb dragger on Pi Roam compose boxes when `rcarmo.powertoys` is active. */
export const ComposerResizePreference = powertoysPlugin.preference<boolean>("composer-resize", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Opts this person into the conversation composer microphone. */
export const VoiceDictationPreference = powertoysPlugin.preference<boolean>("voice-dictation", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Opts this person into the native iPad Scribble workaround for plain composer drafts. */
export const IPadScribblePreference = powertoysPlugin.preference<boolean>("ipad-scribble", {
	version: 1,
	schema: bool(),
	default: false,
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

/** Adds 1-click Zoom/Restore, Split right/down, and Move pane controls to desktop pane tab bars (+ Shift+Mod+Enter). */
export const PaneControlsPreference = powertoysPlugin.preference<boolean>("pane-controls", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Enables drag-and-drop and clipboard image upload into built-in session terminals (`[data-terminal]`). */
export const TerminalDropPastePreference = powertoysPlugin.preference<boolean>("terminal-drop-paste", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Show terminal window lists across the top on desktop rather than beside the terminal. */
export const HorizontalTerminalTabsPreference = powertoysPlugin.preference<boolean>("horizontal-terminal-tabs", {
	version: 1,
	schema: bool(),
	default: false,
});

/** Keep the original key and version so the personal setting survives upgrades. */
export const MachineLocationIconPreference = powertoysPlugin.preference<boolean>("hydra-location-icon", {
	version: 1,
	schema: bool(),
	default: false,
});

/** @deprecated Use MachineLocationIconPreference. */
export const HydraLocationIconPreference = MachineLocationIconPreference;

export const ModelAllowlistItemSchema = obj({
	provider: ProviderId,
	model: ModelId,
	modelName: opt(str({ max: MAX_MODEL_LABEL_LENGTH })),
	providerLabel: opt(str({ max: MAX_MODEL_LABEL_LENGTH })),
});

export const ModelAllowlistPreferenceSchema = obj({
	enabled: bool(),
	models: arr(ModelAllowlistItemSchema, { max: MAX_MODEL_ALLOWLIST_ITEMS }),
});

/** Personal active-model allowlist filtering `ModelPicker` options when enabled and non-empty. */
export const ModelAllowlistPreference = powertoysPlugin.preference<ModelAllowlistConfig>("model-allowlist", {
	version: 1,
	schema: ModelAllowlistPreferenceSchema,
	default: DEFAULT_MODEL_ALLOWLIST_CONFIG,
});

/** Discovers all `ModelProvider` rows the signed-in person is admitted to read across reachable workspaces. */
export const PowertoysModelCatalog = powertoysPlugin.remote("model-catalog", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		list: method(obj({}), obj({ rows: arr(ProviderRows) })),
	},
});

export const TerminalUploadItemSchema = obj({
	name: str({ min: 1, max: 255 }),
	mime: str({ max: 128 }),
	base64: str({ max: MAX_TERMINAL_UPLOAD_BASE64_LENGTH }),
});

export const PowertoysTerminalUpload = powertoysPlugin.remote("terminal-upload", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		uploadFiles: method(
			obj({
				session: SessionId,
				machine: MachineId,
				files: arr(TerminalUploadItemSchema, { min: 1, max: MAX_TERMINAL_UPLOAD_FILES }),
			}),
			obj({
				machine: MachineId,
				paths: arr(str()),
				quotedText: str(),
			}),
		),
	},
});
