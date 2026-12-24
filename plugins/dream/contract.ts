// Shared wire schemas, preferences, and server contract for `rcarmo.dream`.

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
	Session,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { dreamPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const DEFAULT_DREAM_PROMPT =
	"Consolidate these session turn signals into a concise, durable Markdown daily memory section. Group related work by theme or session, highlight decisions, completed outcomes, and open follow-ups, and omit transient noise. Output clean Markdown bullet points and subheadings without a top-level # H1 title.";

export const DreamLogFormatSchema = oneOf("markdown", "plain");
export type DreamLogFormat = Static<typeof DreamLogFormatSchema>;

export const DreamSynthesizerConfigSchema = obj({
	enabled: bool(),
	model: union([ModelChoice, nul()]),
	prompt: str({ min: 1, max: 4000 }),
});
export type DreamSynthesizerConfig = Static<typeof DreamSynthesizerConfigSchema>;

export const DEFAULT_DREAM_SYNTHESIZER: DreamSynthesizerConfig = {
	enabled: false,
	model: null,
	prompt: DEFAULT_DREAM_PROMPT,
};

export const DreamModelUsageSchema = obj({
	calls: int({ min: 0 }),
	inputTokens: int({ min: 0 }),
	outputTokens: int({ min: 0 }),
	cacheReadTokens: int({ min: 0 }),
	cacheWriteTokens: int({ min: 0 }),
	reasoningTokens: int({ min: 0 }),
	totalTokens: int({ min: 0 }),
	costUSD: num({ min: 0 }),
});
export type DreamModelUsage = Static<typeof DreamModelUsageSchema>;

export const EMPTY_DREAM_MODEL_USAGE: DreamModelUsage = {
	calls: 0,
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	reasoningTokens: 0,
	totalTokens: 0,
	costUSD: 0,
};

export const DreamChunkCitationSchema = obj({
	chunkId: str(),
	sourceRevision: str(),
	path: str(),
	startLine: int({ min: 1 }),
	endLine: int({ min: 1 }),
	text: str(),
});
export type DreamChunkCitation = Static<typeof DreamChunkCitationSchema>;

export const DreamRunStatusSchema = oneOf("consolidated", "skipped_no_activity", "failed");
export type DreamRunStatus = Static<typeof DreamRunStatusSchema>;

export const DreamRunRecordSchema = obj({
	runId: str(),
	trigger: oneOf("manual", "scheduled"),
	daysWindow: int({ min: 1 }),
	status: DreamRunStatusSchema,
	signalsProcessed: int({ min: 0 }),
	filesIndexed: int({ min: 0 }),
	chunksIndexed: int({ min: 0 }),
	journalPath: union([str(), nul()]),
	startedAtMs: int({ min: 0 }),
	finishedAtMs: int({ min: 0 }),
	error: union([str(), nul()]),
	synthesized: opt(bool()),
	dreamTokens: opt(int({ min: 0 })),
});
export type DreamRunRecord = Static<typeof DreamRunRecordSchema>;

export const DreamStatusSchema = obj({
	piWorkspace: opt(WorkspaceId),
	notesDir: str(),
	autoDreamEnabled: bool(),
	autoDreamCron: str(),
	synthesizer: DreamSynthesizerConfigSchema,
	synthesizerUsage: DreamModelUsageSchema,
	filesIndexed: int({ min: 0 }),
	chunksIndexed: int({ min: 0 }),
	pendingSignals: int({ min: 0 }),
	lastIndexedAtMs: union([int({ min: 0 }), nul()]),
	lastDreamAtMs: union([int({ min: 0 }), nul()]),
	recentRuns: arr(DreamRunRecordSchema),
});
export type DreamStatus = Static<typeof DreamStatusSchema>;

/** Personal preference toggling whether the Dream recall viewer appears in session `+` menus and `Cmd+K`. */
export const DreamPanePreference = dreamPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Personal preference choosing Markdown preview or raw plaintext in the Dream recall viewer pane. */
export const DreamLogFormatPreference = dreamPlugin.preference<DreamLogFormat>("log-format", {
	version: 1,
	schema: DreamLogFormatSchema,
	default: "markdown",
});

/** Personal preference toggling nightly AutoDream consolidation. */
export const DreamAutoEnabledPreference = dreamPlugin.preference<boolean>("auto-enabled", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Personal preference storing optional Dream consolidation model/provider and synthesis prompt (defaults to off). */
export const DreamSynthesizerPreference = dreamPlugin.preference<DreamSynthesizerConfig>("synthesizer", {
	version: 1,
	schema: DreamSynthesizerConfigSchema,
	default: DEFAULT_DREAM_SYNTHESIZER,
});

/** Server remote contract providing FTS5 note search, fail-closed revision-verified chunk reads, and Dream runs. */
export const DreamService = dreamPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		revision: int({ min: 0 }),
	},
	methods: {
		status: method(obj({}), DreamStatusSchema),
		configure: method(
			obj({
				notesDir: opt(str({ min: 1, max: 512 })),
				autoDreamEnabled: opt(bool()),
				autoDreamCron: opt(str({ min: 1, max: 120 })),
				synthesizer: opt(DreamSynthesizerConfigSchema),
			}),
			DreamStatusSchema,
		),
		rebuildIndex: method(obj({}), DreamStatusSchema),
		queryNotes: method(
			obj({
				query: str({ min: 1, max: 400 }),
				limit: opt(int({ min: 1, max: 50 })),
			}),
			obj({ results: arr(DreamChunkCitationSchema) }),
		),
		getNoteChunk: method(
			obj({
				chunkId: str({ min: 1, max: 200 }),
				expectedRevision: opt(str({ min: 1, max: 128 })),
			}),
			DreamChunkCitationSchema,
		),
		recordSignal: method(
			obj({
				session: SessionId,
				excerpt: str({ max: 2000 }),
				timestampMs: int({ min: 0 }),
			}),
			obj({ recorded: lit(true) }),
		),
		runDream: method(
			obj({
				days: opt(int({ min: 1, max: 30 })),
				force: opt(bool()),
				trigger: opt(oneOf("manual", "scheduled")),
			}),
			obj({ run: DreamRunRecordSchema, status: DreamStatusSchema }),
		),
	},
});

// A live request, not saved layout state. Reopening later cannot replay a close.
export const DreamPaneCloseEvent = obj({});

export const DreamPaneClose = dreamPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: DreamPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});
