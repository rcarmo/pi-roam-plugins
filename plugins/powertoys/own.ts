// Internal worker <-> web contract and wire types for `rcarmo.powertoys` Timing pane.

import { int, method, obj, opt, Session, SessionId, unknown, whileFollowed } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { powertoysPlugin } from "./plugin.ts";

export const TIMING_ENTRIES_PAGE_MAX = 200;

export const TimingQuerySchema = obj({
	conversation: ConversationKey,
	before: opt(int({ min: 1 })),
	limit: int({ min: 1, max: TIMING_ENTRIES_PAGE_MAX }),
});

/**
 * Worker-hosted session timing reader (`rcarmo.powertoys.session-timing`).
 * Granted to any session reader (`ticks.read`) via `admitBySessionAccess`.
 */
export const SessionTiming = powertoysPlugin.remote("session-timing", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		/** Monotonic revision bumped whenever Durable's task graph or live streaming state changes. */
		pulse: whileFollowed(int()),
		/** Monotonic sequence bumped when an agent calls `rcarmo__powertoys__timing__close`. */
		timingCloseSeq: whileFollowed(int()),
	},
	methods: {
		/** Returns a `TimingPage` of turns (oldest first) before optional `before` entry ID. */
		timing: method(TimingQuerySchema, unknown()),
	},
	ticks: {
		read: { gives: ["pulse", "timingCloseSeq", "timing"] },
	},
});

export type TimingTokenUsage = {
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly reasoning: number | null;
	readonly cost: number;
};

export type TimingToolModelUsage = {
	readonly provider: string | null;
	readonly model: string | null;
	readonly usage: TimingTokenUsage;
};

export type TimingModelCall = {
	readonly index: number;
	readonly key: string;
	readonly entry: number | null;
	readonly start: number;
	readonly end: number | null;
	/** Epoch seconds of first streamed content chunk when observed live; `null` for unmeasured historical calls. */
	readonly firstToken: number | null;
	readonly placed: boolean;
	readonly live: boolean;
	readonly error: boolean;
	readonly provider: string;
	readonly model: string;
	readonly responseModel: string | null;
	readonly api: string;
	readonly thinkingLevel: string | null;
	readonly stopReason: string;
	readonly errorMessage: string | null;
	readonly requestBytes: number | null;
	readonly toolRequests: number;
	readonly textChars: number;
	readonly thinkingChars: number;
	readonly usage: TimingTokenUsage;
};

export type TimingNestedCall = {
	readonly key: string;
	readonly name: string;
	readonly server: string | null;
	readonly start: number;
	readonly end: number | null;
	/** `true` when placed sequentially from recorded `durationMs` because live `beforeTool` wasn't observed. */
	readonly estimatedPlacement: boolean;
	readonly status: "running" | "ok" | "error" | "unfinished";
	readonly subagentTarget?: string;
	readonly argsSummary?: string | null;
	readonly argsPreview: string | null;
	readonly error: string | null;
	readonly modelUsage: TimingToolModelUsage | null;
};

export type TimingWaitGate = {
	readonly index: number;
	readonly kind: "wait" | "retry";
	readonly label: string;
	readonly requested: number;
	readonly resolved: number | null;
	readonly status: "pending" | "resolved";
};

export type TimingToolCall = {
	readonly key: string;
	readonly name: string;
	readonly server: string | null;
	readonly call: number | null;
	readonly returnsTo: number | null;
	readonly requested: number | null;
	readonly start: number;
	readonly end: number | null;
	readonly success: boolean | null;
	readonly subagentTarget?: string;
	readonly argumentBytes: number | null;
	readonly argsSummary?: string | null;
	readonly argsPreview?: string | null;
	readonly resultChars: number | null;
	readonly resultImages: number;
	readonly modelUsage: TimingToolModelUsage | null;
	readonly waits: readonly number[];
	readonly nested: readonly TimingNestedCall[];
	readonly nestedComplete: boolean;
};

export type TimingCompaction = {
	readonly key: string;
	readonly start: number;
	readonly end: number | null;
	readonly measured: boolean;
	readonly trigger: string | null;
	readonly success: boolean;
};

export type TimingActivity = {
	readonly key: string;
	readonly kind: "prompt" | "reset" | "retry" | "deferred" | "entry";
	readonly label: string;
	readonly detail: string | null;
	readonly at: number | null;
	/** Ordering hint from preceding transcript work when the activity has no timestamp. Not a measured event time. */
	readonly sortAt?: number;
	readonly durationMs: number | null;
};

export type TimingTurnStatus = "done" | "running" | "error" | "aborted" | "unanswered";

export type TimingConversationOption = {
	readonly key: string;
	readonly name: string;
	readonly main: boolean;
	readonly archived: boolean;
	readonly live: boolean;
};

export type TimingSubagentRun = {
	readonly key: string;
	readonly conversation: string;
	readonly name: string;
	readonly archived: boolean;
	readonly parentToolKey: string | null;
	readonly parentNestedKey?: string;
	readonly turn: TimingTurn;
};

export type TimingTurn = {
	readonly id: string;
	readonly number: number;
	readonly entry: number | null;
	readonly kind: "prompt" | "compact";
	readonly status: TimingTurnStatus;
	readonly statusDetail: string | null;
	readonly prompt: string | null;
	/** A known input sender, null for a non-conversation input, or absent in legacy records. */
	readonly senderConversation?: string | null;
	readonly received: number | null;
	readonly start: number | null;
	readonly end: number | null;
	readonly calls: readonly TimingModelCall[];
	readonly tools: readonly TimingToolCall[];
	readonly compactions: readonly TimingCompaction[];
	readonly activities: readonly TimingActivity[];
	readonly waits: readonly TimingWaitGate[];
	readonly subagents?: readonly TimingSubagentRun[];
	readonly notes: readonly string[];
};

export type TimingPage = {
	readonly turns: readonly TimingTurn[];
	readonly more: boolean;
	readonly firstEntry: number | null;
	readonly live: boolean;
	readonly conversations?: readonly TimingConversationOption[];
};

/** Live observations persisted in `PowertoysTimingDoc` per conversation to enrich Durable's entries. */
export type RecordedModelObservation = {
	readonly timestampMs: number;
	readonly requestStartMs?: number;
	readonly firstTokenMs?: number;
	readonly responseEndMs?: number;
	readonly requestBytes?: number;
};

export type RecordedToolObservation = {
	readonly callId: string;
	readonly parentCallId?: string;
	readonly name: string;
	readonly startMs: number;
	readonly endMs?: number;
	readonly isError?: boolean;
	readonly subagentTarget?: string;
	readonly argsPreview?: string;
	readonly modelProvider?: string;
	readonly modelId?: string;
	readonly usage?: TimingTokenUsage;
};

export type RecordedCompactionObservation = {
	readonly taskId: string;
	readonly trigger: string;
	readonly startMs: number;
	readonly endMs?: number;
	readonly failed?: boolean;
};

export type RecordedWaitObservation = {
	readonly key: string;
	readonly kind: "wait" | "retry";
	readonly callId?: string;
	readonly label: string;
	readonly startMs: number;
	readonly endMs?: number;
};

export type RecordedTimingState = {
	models: Record<string, RecordedModelObservation>;
	tools: Record<string, RecordedToolObservation>;
	nestedByParent: Record<string, RecordedToolObservation[]>;
	compactions: RecordedCompactionObservation[];
	waits: RecordedWaitObservation[];
};
