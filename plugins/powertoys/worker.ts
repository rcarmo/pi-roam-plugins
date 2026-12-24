// Worker facet for `rcarmo.powertoys`: records sub-step timing observations (provider request bytes,
// first-token arrival / TTFT, concurrent nested Code Mode calls, model-tool spend, compactions, and parked waits)
// and serves `SessionTiming` for the Timing waterfall pane.

import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	contribute,
	defineFacet,
	int,
	invalid,
	lit,
	nul,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	reportError,
	str,
	union,
	until,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, conversationId, conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type AssistantMessage,
	admitBySessionAccess,
	CODEMODE_TOOL_NAME,
	CompactionTask,
	type Conversation,
	type ConversationId,
	chord,
	defineDoc,
	defineExtension,
	type EntryId,
	type EntryRecord,
	GenerationTask,
	hook,
	type JsonObject,
	LiveDoc,
	type LiveState,
	type Message,
	type NestedToolCalls,
	type ToolResultMessage,
	ToolTask,
	type Usage,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	HeldThings,
	type Holding,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	Shows,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { PowertoysSystemMetrics, SystemMetricsSnapshotSchema } from "./contract.ts";
import {
	type RecordedCompactionObservation,
	type RecordedModelObservation,
	type RecordedTimingState,
	type RecordedToolObservation,
	type RecordedWaitObservation,
	SessionTiming,
	type TimingConversationOption,
	type TimingPage,
	type TimingTokenUsage,
	type TimingToolModelUsage,
} from "./own.ts";
import { powertoysPlugin } from "./plugin.ts";
import {
	attachSubagentTurns,
	buildTimingTurns,
	emptyRecordedTimingState,
	formatToolArgsPreview,
	type LiveTimingSnapshot,
	type RawStepEntry,
	type RawStepMessage,
	readSubagentToolTarget,
	summarizeToolArgs,
} from "./timing.ts";

const MAX_RECORDED_MODELS = 240;
const MAX_RECORDED_TOOLS = 400;
const MAX_RECORDED_PARENTS = 180;
const MAX_RECORDED_COMPACTIONS = 60;
const MAX_RECORDED_WAITS = 100;
const MAX_CACHED_STEP_ENTRIES = 2_000;
const SUBAGENT_ENTRIES_LIMIT = 80;
const ARGS_PREVIEW_LIMIT = 220;
const FLUSH_DEBOUNCE_MS = 300;
const PULSE_STRUCTURAL_THROTTLE_MS = 180;
const PULSE_STREAM_THROTTLE_MS = 1_200;

export const PowertoysTimingDoc = defineDoc<RecordedTimingState>({
	kind: "rcarmo.powertoys.timing",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	checkpointWhen: () => false,
	initial: emptyRecordedTimingState,
});

function subagentTargetField(name: string, args: unknown): { readonly subagentTarget?: string } {
	const target = readSubagentToolTarget(name, args);
	return target !== undefined ? { subagentTarget: target } : {};
}

function utf8Bytes(text: string): number {
	return typeof Buffer !== "undefined" ? Buffer.byteLength(text, "utf8") : new TextEncoder().encode(text).byteLength;
}

/** Zero-allocation structural JSON byte estimator (avoids stringifying multi-MB base64 payloads on every turn). */
function estimateJsonBytes(value: unknown, depth = 0): number {
	if (value === null || value === undefined) return 4;
	switch (typeof value) {
		case "string":
			return utf8Bytes(value) + 2;
		case "number":
			return Number.isFinite(value) ? String(value).length : 4;
		case "boolean":
			return value ? 4 : 5;
		case "object": {
			if (depth >= 10) return 2;
			if (Array.isArray(value)) {
				let sum = 2;
				for (let i = 0; i < value.length; i += 1) {
					if (i > 0) sum += 1;
					sum += estimateJsonBytes(value[i], depth + 1);
				}
				return sum;
			}
			let sum = 2;
			let first = true;
			for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
				if (v === undefined) continue;
				if (!first) sum += 1;
				first = false;
				sum += utf8Bytes(k) + 3 + estimateJsonBytes(v, depth + 1);
			}
			return sum;
		}
		default:
			return 4;
	}
}

function toTimingUsage(usage: Usage): TimingTokenUsage {
	return {
		input: usage.input,
		output: usage.output,
		cacheRead: usage.cacheRead,
		cacheWrite: usage.cacheWrite,
		reasoning: usage.reasoning ?? null,
		cost: usage.cost.total,
	};
}

function extractToolModelIdentity(
	args: JsonObject | undefined,
	structuredOutput: unknown,
): { provider: string; model: string } | null {
	if (args && typeof args.provider === "string" && typeof args.model === "string" && args.provider && args.model) {
		return { provider: args.provider, model: args.model };
	}
	if (
		structuredOutput !== null &&
		typeof structuredOutput === "object" &&
		!Array.isArray(structuredOutput) &&
		typeof (structuredOutput as Record<string, unknown>).provider === "string" &&
		typeof (structuredOutput as Record<string, unknown>).model === "string"
	) {
		const out = structuredOutput as { provider: string; model: string };
		if (out.provider && out.model) return { provider: out.provider, model: out.model };
	}
	return null;
}

function providerSlugFromKind(kind: string | undefined): string | undefined {
	if (!kind) return undefined;
	if (kind === "pi.radius.models") return "radius";
	if (kind.startsWith("pi.providers.")) {
		const rest = kind.slice("pi.providers.".length);
		if (rest.length > 0) return rest;
	}
	return undefined;
}

function buildProviderLabelMap(holding: Holding | undefined | null): ReadonlyMap<string, string> {
	const map = new Map<string, string>();
	if (!holding) return map;
	for (const list of holding.things.values()) {
		for (const item of list) {
			const slug = providerSlugFromKind(item.kind);
			if (slug) map.set(item.thing, slug);
		}
	}
	return map;
}

function trimObjectKeys<T>(record: Record<string, T>, maxKeys: number): void {
	const keys = Object.keys(record);
	while (keys.length > maxKeys) {
		const oldest = keys.shift();
		if (oldest !== undefined) delete record[oldest];
	}
}

/** Per-conversation in-memory staging merged synchronously on reads and flushed debounced into `PowertoysTimingDoc`. */
class TimingCollector {
	readonly #byConv = new Map<string, RecordedTimingState>();
	readonly #knownConvIds = new Set<ConversationId>();
	readonly #pendingPayloads = new Map<string, { atMs: number; bytes: number }>();
	readonly #openParkWaits = new Map<string, RecordedWaitObservation>();
	readonly #flushTimers = new Map<string, ReturnType<typeof setTimeout>>();
	readonly #pulseListeners = new Set<() => void>();
	readonly #timingCloseListeners = new Set<(seq: number) => void>();
	#pulseTimer: ReturnType<typeof setTimeout> | undefined;
	#pulseTimerDueMs = Infinity;
	#timingCloseSeq = 0;

	noteConversation(convId: ConversationId): void {
		this.#knownConvIds.add(convId);
	}

	knownConversations(): readonly ConversationId[] {
		return [...this.#knownConvIds];
	}

	subscribePulse(fn: () => void): () => void {
		this.#pulseListeners.add(fn);
		return () => {
			this.#pulseListeners.delete(fn);
		};
	}

	timingCloseSeq(): number {
		return this.#timingCloseSeq;
	}

	subscribeTimingClose(fn: (seq: number) => void): () => void {
		this.#timingCloseListeners.add(fn);
		return () => {
			this.#timingCloseListeners.delete(fn);
		};
	}

	bumpTimingClose(): number {
		this.#timingCloseSeq += 1;
		for (const fn of this.#timingCloseListeners) fn(this.#timingCloseSeq);
		return this.#timingCloseSeq;
	}

	bumpPulse(kind: "structural" | "stream" = "structural"): void {
		const delayMs = kind === "structural" ? PULSE_STRUCTURAL_THROTTLE_MS : PULSE_STREAM_THROTTLE_MS;
		const dueAt = Date.now() + delayMs;
		if (this.#pulseTimer !== undefined) {
			if (dueAt + 40 >= this.#pulseTimerDueMs) return;
			clearTimeout(this.#pulseTimer);
			this.#pulseTimer = undefined;
		}
		this.#pulseTimerDueMs = dueAt;
		this.#pulseTimer = setTimeout(() => {
			this.#pulseTimer = undefined;
			this.#pulseTimerDueMs = Infinity;
			for (const fn of this.#pulseListeners) fn();
		}, delayMs);
		this.#pulseTimer.unref?.();
	}

	#ensure(convKey: string): RecordedTimingState {
		let state = this.#byConv.get(convKey);
		if (!state) {
			state = emptyRecordedTimingState();
			this.#byConv.set(convKey, state);
		}
		return state;
	}

	recordPayload(convId: ConversationId, payload: unknown, nowMs: number): void {
		this.#knownConvIds.add(convId);
		const bytes = estimateJsonBytes(payload);
		this.#pendingPayloads.set(String(convId), { atMs: nowMs, bytes });
	}

	recordFirstTokenIfNew(
		convId: ConversationId,
		msgTimestampMs: number,
		nowMs: number,
		open: OpenHarness | undefined,
	): void {
		const convKey = String(convId);
		const state = this.#ensure(convKey);
		const key = String(msgTimestampMs);
		const existing = state.models[key];
		if (existing?.firstTokenMs !== undefined) return;
		const pending = this.#pendingPayloads.get(convKey);
		state.models[key] = {
			...(existing ?? {}),
			timestampMs: msgTimestampMs,
			firstTokenMs: Math.max(msgTimestampMs, nowMs),
			...(pending && Math.abs(pending.atMs - msgTimestampMs) < 15_000 ? { requestBytes: pending.bytes } : {}),
		};
		trimObjectKeys(state.models, MAX_RECORDED_MODELS);
		this.#scheduleFlush(convId, open);
		this.bumpPulse();
	}

	recordResponse(
		convId: ConversationId,
		message: AssistantMessage,
		nowMs: number,
		open: OpenHarness | undefined,
	): void {
		this.#knownConvIds.add(convId);
		const convKey = String(convId);
		const state = this.#ensure(convKey);
		const key = String(message.timestamp);
		const existing = state.models[key];
		const pending = this.#pendingPayloads.get(convKey);
		this.#pendingPayloads.delete(convKey);
		state.models[key] = {
			...(existing ?? {}),
			timestampMs: message.timestamp,
			responseEndMs: nowMs,
			...(pending && existing?.requestBytes === undefined ? { requestBytes: pending.bytes } : {}),
		};
		trimObjectKeys(state.models, MAX_RECORDED_MODELS);
		this.#scheduleFlush(convId, open);
		this.bumpPulse();
	}

	recordBeforeTool(
		convId: ConversationId,
		params: {
			callId: string;
			parentCallId?: string;
			name: string;
			args?: JsonObject;
			nowMs: number;
		},
	): void {
		this.#knownConvIds.add(convId);
		const convKey = String(convId);
		const state = this.#ensure(convKey);
		let argsPreview: string | undefined;
		if (params.args !== undefined) {
			argsPreview = formatToolArgsPreview(params.args, ARGS_PREVIEW_LIMIT) ?? undefined;
		}
		const obs: RecordedToolObservation = {
			callId: params.callId,
			...(params.parentCallId !== undefined ? { parentCallId: params.parentCallId } : {}),
			name: params.name,
			startMs: params.nowMs,
			...subagentTargetField(params.name, params.args),
			...(argsPreview !== undefined ? { argsPreview } : {}),
		};
		if (params.parentCallId !== undefined) {
			const list = state.nestedByParent[params.parentCallId] ?? [];
			const idx = list.findIndex((item) => item.callId === params.callId);
			if (idx >= 0) list[idx] = obs;
			else list.push(obs);
			state.nestedByParent[params.parentCallId] = list;
			trimObjectKeys(state.nestedByParent, MAX_RECORDED_PARENTS);
		} else {
			state.tools[params.callId] = obs;
			trimObjectKeys(state.tools, MAX_RECORDED_TOOLS);
		}
		this.bumpPulse();
	}

	recordAfterTool(
		convId: ConversationId,
		params: {
			callId: string;
			parentCallId?: string;
			name: string;
			args?: JsonObject;
			isError: boolean;
			structuredOutput: unknown;
			usage?: Usage;
			nowMs: number;
		},
		open: OpenHarness | undefined,
	): void {
		const convKey = String(convId);
		const state = this.#ensure(convKey);
		const identity = params.usage ? extractToolModelIdentity(params.args, params.structuredOutput) : null;
		const usageFields =
			params.usage !== undefined
				? {
						usage: toTimingUsage(params.usage),
						...(identity ? { modelProvider: identity.provider, modelId: identity.model } : {}),
					}
				: {};

		if (params.parentCallId !== undefined) {
			const list = state.nestedByParent[params.parentCallId] ?? [];
			const idx = list.findIndex((item) => item.callId === params.callId);
			const prev =
				idx >= 0
					? list[idx]!
					: { callId: params.callId, parentCallId: params.parentCallId, name: params.name, startMs: params.nowMs };
			const updated: RecordedToolObservation = {
				...prev,
				endMs: Math.max(prev.startMs, params.nowMs),
				isError: params.isError,
				...usageFields,
			};
			if (idx >= 0) list[idx] = updated;
			else list.push(updated);
			state.nestedByParent[params.parentCallId] = list;
			trimObjectKeys(state.nestedByParent, MAX_RECORDED_PARENTS);
		} else {
			const prev = state.tools[params.callId] ?? { callId: params.callId, name: params.name, startMs: params.nowMs };
			state.tools[params.callId] = {
				...prev,
				endMs: Math.max(prev.startMs, params.nowMs),
				isError: params.isError,
				...usageFields,
			};
			trimObjectKeys(state.tools, MAX_RECORDED_TOOLS);
		}

		// Close any parked wait on this call.
		const parkKey = `${convKey}:${params.callId}`;
		const openWait = this.#openParkWaits.get(parkKey);
		if (openWait) {
			this.#openParkWaits.delete(parkKey);
			this.#upsertWait(state, { ...openWait, endMs: params.nowMs });
		}

		this.#scheduleFlush(convId, open);
		this.bumpPulse();
	}

	recordBeforeCompact(
		convId: ConversationId,
		taskId: string,
		trigger: string,
		nowMs: number,
		open: OpenHarness | undefined,
	): void {
		const state = this.#ensure(String(convId));
		const existing = state.compactions.find((c) => c.taskId === taskId);
		if (!existing) {
			state.compactions.push({ taskId, trigger, startMs: nowMs });
			while (state.compactions.length > MAX_RECORDED_COMPACTIONS) state.compactions.shift();
			this.#scheduleFlush(convId, open);
		}
		this.bumpPulse();
	}

	inspectLiveState(
		convId: ConversationId,
		live: LiveState | undefined,
		nowMs: number,
		open: OpenHarness | undefined,
	): void {
		const convKey = String(convId);
		if (live?.generation?.message && live.generation.message.content.length > 0) {
			this.recordFirstTokenIfNew(convId, live.generation.message.timestamp, nowMs, open);
		}

		const activeParkedIds = new Set<string>();
		for (const slot of live?.tools ?? []) {
			if (slot.status === "sleeping" || slot.status === "waiting") {
				const parkKey = `${convKey}:${slot.callId}`;
				activeParkedIds.add(parkKey);
				if (!this.#openParkWaits.has(parkKey)) {
					const waitObs: RecordedWaitObservation = {
						key: parkKey,
						kind: "wait",
						callId: slot.callId,
						label: `${slot.name} (${slot.status})`,
						startMs: nowMs,
					};
					this.#openParkWaits.set(parkKey, waitObs);
					const state = this.#ensure(convKey);
					this.#upsertWait(state, waitObs);
					this.bumpPulse("structural");
				}
			}
		}

		for (const [parkKey, waitObs] of this.#openParkWaits) {
			if (parkKey.startsWith(`${convKey}:`) && !activeParkedIds.has(parkKey)) {
				this.#openParkWaits.delete(parkKey);
				const state = this.#ensure(convKey);
				this.#upsertWait(state, { ...waitObs, endMs: nowMs });
				this.#scheduleFlush(convId, open);
				this.bumpPulse("structural");
			}
		}
	}

	#upsertWait(state: RecordedTimingState, wait: RecordedWaitObservation): void {
		const idx = state.waits.findIndex((w) => w.key === wait.key && w.startMs === wait.startMs);
		if (idx >= 0) state.waits[idx] = wait;
		else state.waits.push(wait);
		while (state.waits.length > MAX_RECORDED_WAITS) state.waits.shift();
	}

	mergedState(convId: ConversationId, persisted: RecordedTimingState | undefined): RecordedTimingState {
		const base = persisted ?? emptyRecordedTimingState();
		const mem = this.#byConv.get(String(convId));
		if (!mem) return base;
		return mergeTimingStates(base, mem);
	}

	cancelPendingTimers(): void {
		for (const timer of this.#flushTimers.values()) clearTimeout(timer);
		this.#flushTimers.clear();
		if (this.#pulseTimer !== undefined) {
			clearTimeout(this.#pulseTimer);
			this.#pulseTimer = undefined;
			this.#pulseTimerDueMs = Infinity;
		}
	}

	#scheduleFlush(convId: ConversationId, open: OpenHarness | undefined): void {
		const convKey = String(convId);
		if (!open || open.closing || this.#flushTimers.has(convKey)) return;
		const timer = setTimeout(() => {
			this.#flushTimers.delete(convKey);
			const mem = this.#byConv.get(convKey);
			if (!mem || open.closing) return;
			try {
				void open.durable
					.commit(async (tx) => {
						const doc = await tx.doc(PowertoysTimingDoc, convId);
						const merged = mergeTimingStates(doc, mem);
						doc.models = merged.models;
						doc.tools = merged.tools;
						doc.nestedByParent = merged.nestedByParent;
						doc.compactions = merged.compactions;
						doc.waits = merged.waits;
					}, BACKGROUND_CONTEXT)
					.catch((err: unknown) => {
						if (!open.closing) reportError("powertoys: saving timing observations", err, BACKGROUND_CONTEXT);
					});
			} catch {
				// Harness closed between timer wakeup and durable getter access.
			}
		}, FLUSH_DEBOUNCE_MS);
		timer.unref?.();
		this.#flushTimers.set(convKey, timer);
	}
}

function mergeTimingStates(a: RecordedTimingState, b: RecordedTimingState): RecordedTimingState {
	const models: Record<string, RecordedModelObservation> = { ...a.models };
	for (const [k, v] of Object.entries(b.models)) {
		models[k] = { ...(models[k] ?? v), ...v };
	}
	trimObjectKeys(models, MAX_RECORDED_MODELS);

	const tools: Record<string, RecordedToolObservation> = { ...a.tools };
	for (const [k, v] of Object.entries(b.tools)) {
		tools[k] = { ...(tools[k] ?? v), ...v };
	}
	trimObjectKeys(tools, MAX_RECORDED_TOOLS);

	const nestedByParent: Record<string, RecordedToolObservation[]> = { ...a.nestedByParent };
	for (const [parentId, list] of Object.entries(b.nestedByParent)) {
		const combined = [...(nestedByParent[parentId] ?? [])];
		for (const item of list) {
			const idx = combined.findIndex((x) => x.callId === item.callId);
			if (idx >= 0) combined[idx] = { ...combined[idx]!, ...item };
			else combined.push(item);
		}
		nestedByParent[parentId] = combined;
	}
	trimObjectKeys(nestedByParent, MAX_RECORDED_PARENTS);

	const compMap = new Map<string, RecordedCompactionObservation>();
	for (const c of [...a.compactions, ...b.compactions]) {
		compMap.set(c.taskId, { ...(compMap.get(c.taskId) ?? c), ...c });
	}
	const compactions = [...compMap.values()].slice(-MAX_RECORDED_COMPACTIONS);

	const waitMap = new Map<string, RecordedWaitObservation>();
	for (const w of [...a.waits, ...b.waits]) {
		const k = `${w.key}@${w.startMs}`;
		waitMap.set(k, { ...(waitMap.get(k) ?? w), ...w });
	}
	const waits = [...waitMap.values()].slice(-MAX_RECORDED_WAITS);

	return { models, tools, nestedByParent, compactions, waits };
}

// --- Entry & LiveState Conversion ---

function stepMessageOf(message: Message, providerLabels: ReadonlyMap<string, string>): RawStepMessage {
	switch (message.role) {
		case "user": {
			const parts =
				typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
			const text = parts.map((p) => (p.type === "text" ? p.text : "")).join("");
			return { role: "user", timestamp: message.timestamp, text };
		}
		case "system": {
			const sections = Object.entries(message.sections ?? {});
			return {
				role: "system",
				timestamp: message.timestamp,
				sectionsChanged: sections.filter(([, text]) => text !== null).map(([k]) => k),
				sectionsRemoved: sections.filter(([, text]) => text === null).map(([k]) => k),
				toolsAdded: (message.toolsAdded ?? []).map((t) => t.name),
				toolsRemoved: (message.toolsRemoved ?? []).map((t) => t.name),
			};
		}
		case "assistant": {
			let textChars = 0;
			let thinkingChars = 0;
			const calls: {
				id: string;
				name: string;
				argBytes: number;
				subagentTarget?: string;
				argsSummary: string | null;
				argsPreview: string | null;
			}[] = [];
			for (const part of message.content) {
				if (part.type === "text") textChars += part.text.length;
				else if (part.type === "thinking") thinkingChars += part.thinking.length;
				else
					calls.push({
						id: part.id,
						name: part.name,
						argBytes: estimateJsonBytes(part.arguments),
						...subagentTargetField(part.name, part.arguments),
						argsSummary: summarizeToolArgs(part.name, part.arguments),
						argsPreview: formatToolArgsPreview(part.arguments, ARGS_PREVIEW_LIMIT),
					});
			}
			return {
				role: "assistant",
				timestamp: message.timestamp,
				durationMs: message.durationMs ?? null,
				provider: providerLabels.get(message.provider) ?? message.provider,
				model: message.model,
				responseModel: message.responseModel ?? null,
				api: message.api,
				thinkingLevel: message.thinkingLevel ?? null,
				stopReason: message.stopReason,
				errorMessage: message.errorMessage ?? null,
				usage: toTimingUsage(message.usage),
				textChars,
				thinkingChars,
				calls,
			};
		}
		case "toolResult": {
			let chars = 0;
			let images = 0;
			for (const part of message.content) {
				if (part.type === "text") chars += part.text.length;
				else if (part.type === "image") images += 1;
			}
			const nested =
				message.nestedCalls === undefined ? readCodemodeCalls(message) : readNestedCalls(message.nestedCalls);
			const toolUsage: TimingToolModelUsage | null =
				message.usage !== undefined
					? {
							provider: null,
							model: null,
							usage: toTimingUsage(message.usage),
						}
					: null;
			return {
				role: "toolResult",
				timestamp: message.timestamp,
				durationMs: message.durationMs ?? null,
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				isError: message.isError,
				chars,
				images,
				toolUsage,
				nested,
				nestedComplete: message.nestedCalls?.complete ?? true,
			};
		}
	}
}

function readNestedCalls(recorded: NestedToolCalls) {
	return recorded.calls.map((c) => ({
		name: c.name,
		...subagentTargetField(c.name, c.arguments),
		args: c.arguments === undefined ? null : formatToolArgsPreview(c.arguments, ARGS_PREVIEW_LIMIT),
		status: c.status,
		durationMs: c.durationMs ?? null,
		error: c.error ?? null,
	}));
}

type CodemodeCallRecord = {
	readonly name: string;
	readonly args: string;
	readonly status: "running" | "ok" | "error" | "cancelled";
	readonly durationMs?: number;
	readonly error?: string;
};

function readCodemodeCalls(message: ToolResultMessage) {
	if (message.toolName !== CODEMODE_TOOL_NAME) return [];
	const listed = (message.details as { calls?: readonly CodemodeCallRecord[] } | undefined)?.calls ?? [];
	return listed.map((c) => ({
		name: c.name,
		...subagentTargetField(c.name, c.args),
		args: c.args ? formatToolArgsPreview(c.args, ARGS_PREVIEW_LIMIT) : null,
		status: (c.status === "ok" || c.status === "error" ? c.status : "unfinished") as "ok" | "error" | "unfinished",
		durationMs: c.durationMs ?? null,
		error: c.error ?? null,
	}));
}

function isSubmissionEntry(entry: EntryRecord): boolean {
	return entry.kind === "pi.user" || inputAuthor(entry) !== undefined;
}

const stepEntryCache = new Map<string, RawStepEntry>();

function rawStepOfCached(
	convId: ConversationId,
	entry: EntryRecord,
	providerLabels: ReadonlyMap<string, string>,
): RawStepEntry {
	const cacheKey = `${String(convId)}:${entry.id}:${providerLabels.size}`;
	const hit = stepEntryCache.get(cacheKey);
	if (hit !== undefined) {
		stepEntryCache.delete(cacheKey);
		stepEntryCache.set(cacheKey, hit);
		return hit;
	}
	const author = inputAuthor(entry);
	const built: RawStepEntry = {
		id: entry.id,
		kind: entry.kind,
		startsTurn: entry.kind === "pi.user" || author !== undefined,
		...(author !== undefined
			? { senderConversation: author.kind === "conversation" ? author.conversation : null }
			: {}),
		messages: (entry.model ?? []).map((m) => stepMessageOf(m, providerLabels)),
	};
	stepEntryCache.set(cacheKey, built);
	while (stepEntryCache.size > MAX_CACHED_STEP_ENTRIES) {
		const oldest = stepEntryCache.keys().next().value;
		if (oldest === undefined) break;
		stepEntryCache.delete(oldest);
	}
	return built;
}

function liveSnapshotOf(
	live: LiveState | undefined,
	providerLabels: ReadonlyMap<string, string>,
): LiveTimingSnapshot | null {
	if (!live) return null;
	const partialMsg = live.generation?.message as AssistantMessage | undefined;
	let partial: NonNullable<LiveTimingSnapshot["generation"]>["partial"] = null;
	if (partialMsg) {
		let textChars = 0;
		let thinkingChars = 0;
		const calls: {
			id: string;
			name: string;
			argBytes: number;
			argsSummary: string | null;
			argsPreview: string | null;
		}[] = [];
		for (const part of partialMsg.content) {
			if (part.type === "text") textChars += part.text.length;
			else if (part.type === "thinking") thinkingChars += part.thinking.length;
			else
				calls.push({
					id: part.id,
					name: part.name,
					argBytes: estimateJsonBytes(part.arguments),
					argsSummary: summarizeToolArgs(part.name, part.arguments),
					argsPreview: formatToolArgsPreview(part.arguments, ARGS_PREVIEW_LIMIT),
				});
		}
		partial = {
			timestamp: partialMsg.timestamp,
			provider: providerLabels.get(partialMsg.provider) ?? partialMsg.provider,
			model: partialMsg.model,
			responseModel: partialMsg.responseModel ?? null,
			api: partialMsg.api,
			thinkingLevel: partialMsg.thinkingLevel ?? null,
			textChars,
			thinkingChars,
			calls,
			usage: toTimingUsage(partialMsg.usage),
		};
	}

	return {
		busy: live.run !== undefined,
		runFailure: live.runFailure ? { reason: live.runFailure.reason, detail: live.runFailure.detail } : null,
		generation: live.generation
			? {
					attempt: live.generation.attempt,
					partial,
					retry: live.generation.retry
						? {
								from: live.generation.retry.from,
								at: live.generation.retry.at,
								error: live.generation.retry.error,
							}
						: null,
				}
			: null,
		tools: (live.tools ?? []).map((s) => ({
			callId: s.callId,
			name: s.name,
			status: s.status,
		})),
		nestedTools: (live.nestedTools ?? []).map((n) => ({
			callId: n.callId,
			parentCallId: n.parentCallId,
			name: n.name,
			...subagentTargetField(n.name, n.arguments),
			status: n.status,
			argsPreview: formatToolArgsPreview(n.arguments, ARGS_PREVIEW_LIMIT),
			durationMs: n.summary?.durationMs ?? null,
			isError: n.summary?.isError ?? false,
			error: n.summary?.error ?? null,
		})),
		compactions: (live.compactions ?? []).map((c) => ({
			taskId: String(c.taskId),
			trigger: c.trigger,
		})),
	};
}

function entryStartsTurn(entry: EntryRecord): boolean {
	return entry.kind === "pi.compaction" || isSubmissionEntry(entry);
}

// --- `SessionTiming` Service ---

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	const collector = new TimingCollector();

	// 1. Install Durable hooks on `GenerationTask`, `ToolTask`, and `CompactionTask`, expose Code Mode tools, + LiveDoc observer.
	contribute(host, powertoysPlugin.id("timing-recorder"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const session = runtime.value.session;

		const systemMetricsTool = defineTool({
			name: "rcarmo__powertoys__system_metrics",
			description:
				"Read live host CPU, RAM, buffer/dirty cache, swap, disk storage, topology-resolved storage & process I/O throughput/IOPS/busy, Linux PSI (10s/60s/5m), Node/Bun runtime metrics (event loop lag/ELU, V8/JSC heap, GC, handles/FDs), session worker fleet RSS/I/O, and GPU metrics.",
			parameters: obj({}),
			structuredOutputSchema: SystemMetricsSnapshotSchema,
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const remote = await ctx.get(PowertoysSystemMetrics, {});
						return remote.read({}, ctx);
					}, context),
				),
		});

		const TimingTurnSummarySchema = obj({
			id: str(),
			number: int({ min: 1 }),
			status: str(),
			prompt: union([str(), nul()]),
			durationMs: union([num(), nul()]),
			modelCalls: int({ min: 0 }),
			toolCalls: int({ min: 0 }),
			subagentRuns: int({ min: 0 }),
		});

		const TimingConversationSummarySchema = obj({
			key: str(),
			name: str(),
			main: bool(),
			archived: bool(),
			live: bool(),
		});

		const TimingReadAnswerSchema = obj({
			turns: arr(TimingTurnSummarySchema),
			conversations: arr(TimingConversationSummarySchema),
			more: bool(),
			live: bool(),
			firstEntry: union([int(), nul()]),
		});

		const timingReadTool = defineTool({
			name: "rcarmo__powertoys__timing__read",
			description:
				"Read structured turn waterfall timing summaries (turn durations, model call counts, tool call counts, subagent runs, and conversation options) for this session.",
			parameters: obj({
				conversation: opt(ConversationKey),
				limit: opt(int({ min: 1, max: 100 })),
			}),
			structuredOutputSchema: TimingReadAnswerSchema,
			replay: "safe",
			execute: async ({ conversation, limit }, _api, context) =>
				answered(
					await chord(async (ctx) => {
						const st = settings.value;
						const targetConv = conversation ?? (st?.known ? st.main : ("1" as ConversationKey));
						const svc = await ctx.get(SessionTiming, { session });
						if (!svc.timing) {
							return { turns: [], conversations: [], more: false, live: false, firstEntry: null };
						}
						const page = (await svc.timing({ conversation: targetConv, limit: limit ?? 20 }, ctx)) as TimingPage;
						return {
							turns: page.turns.map((t) => ({
								id: t.id,
								number: t.number,
								status: t.status,
								prompt: t.prompt,
								durationMs:
									t.start !== null && t.end !== null ? Math.round(Math.max(0, t.end - t.start) * 1000) : null,
								modelCalls: t.calls.length,
								toolCalls: t.tools.length,
								subagentRuns: t.subagents?.length ?? 0,
							})),
							conversations: (page.conversations ?? []).map((c) => ({
								key: c.key,
								name: c.name,
								main: c.main,
								archived: c.archived,
								live: c.live,
							})),
							more: page.more,
							live: page.live,
							firstEntry: page.firstEntry,
						};
					}, context),
				),
		});

		const timingOpenTool = defineTool({
			name: "rcarmo__powertoys__timing__open",
			description:
				"Open the Timing waterfall side-pane beside the conversation (optionally targeting a subagent `conversation` key).",
			parameters: obj({ conversation: opt(ConversationKey) }),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async ({ conversation }, _api, context) => {
				await chord(
					async (ctx) =>
						(await ctx.get(Shows, {})).showPart(
							{ part: powertoysPlugin.id("timing"), value: conversation ?? "" },
							ctx,
						),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const timingCloseTool = defineTool({
			name: "rcarmo__powertoys__timing__close",
			description: "Close any open Timing waterfall side-pane in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "safe",
			execute: async () => {
				collector.bumpTimingClose();
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: powertoysPlugin.id("timing-hooks"),
			namespace: {
				name: "rcarmo__powertoys",
				description:
					"PowerToys diagnostics: read live host CPU/RAM/storage/I/O/RSS/GPU metrics, inspect session turn timing waterfalls, and open or close the Timing pane.",
			},
			tools: [systemMetricsTool, timingReadTool, timingOpenTool, timingCloseTool],
			hooks: [
				hook(GenerationTask, {
					beforeRequest(request, api) {
						collector.recordPayload(api.conversationId, request.messages, Date.now());
						return undefined;
					},
					beforeProviderRequest(request, api) {
						collector.recordPayload(api.conversationId, request.payload, Date.now());
						return undefined;
					},
					afterResponse(message, api) {
						collector.recordResponse(api.conversationId, message, Date.now(), harness.value);
					},
				}),
				hook(ToolTask, {
					beforeTool(call, api) {
						collector.recordBeforeTool(api.conversationId, {
							callId: call.id,
							parentCallId: call.parent?.callId,
							name: call.name,
							args: call.arguments,
							nowMs: Date.now(),
						});
						return undefined;
					},
					afterTool(call, result, api) {
						collector.recordAfterTool(
							api.conversationId,
							{
								callId: call.id,
								parentCallId: call.parent?.callId,
								name: call.name,
								args: call.arguments,
								isError: Boolean(result.isError),
								structuredOutput: result.structuredOutput,
								usage: result.usage,
								nowMs: Date.now(),
							},
							harness.value,
						);
						return undefined;
					},
				}),
				hook(CompactionTask, {
					beforeCompact(compaction, api) {
						collector.recordBeforeCompact(
							api.conversationId,
							String(api.taskId),
							compaction.reason,
							Date.now(),
							harness.value,
						);
						return undefined;
					},
				}),
			],
		});
		self.contribute(HarnessPlugins, [extension]);

		// Observe commits on the open harness so `pi.live` partial deltas record exact first-token arrival (TTFT) & park waits.
		self.onLive(async (ctx) => {
			let commitObs: { detach(): void } | undefined;
			const attach = (open: OpenHarness | undefined) => {
				commitObs?.detach();
				commitObs = undefined;
				if (!open || open.closing) return;
				commitObs = open.durable.observeCommits({
					advance: ({ changes }) => {
						const liveConvs = new Set<ConversationId>();
						let structural = false;
						let streamOnly = false;
						for (const ch of changes) {
							if (
								ch.type === "document" &&
								ch.kind === LiveDoc.definition.kind &&
								ch.conversationId !== undefined
							) {
								collector.noteConversation(ch.conversationId);
								liveConvs.add(ch.conversationId);
								streamOnly = true;
							} else if (ch.type === "conversation") {
								collector.noteConversation(ch.value.id);
								structural = true;
							} else if (ch.type === "entry") {
								collector.noteConversation(ch.value.conversationId);
								structural = true;
							} else if (ch.type === "task") {
								streamOnly = true;
							}
						}
						if (structural) collector.bumpPulse("structural");
						else if (streamOnly) collector.bumpPulse("stream");
						if (liveConvs.size > 0 && !open.closing) {
							const observedAt = Date.now();
							for (const convId of liveConvs) {
								void open.durable
									.snapshot(LiveDoc, convId, BACKGROUND_CONTEXT)
									.then((live) => {
										collector.inspectLiveState(convId, live, observedAt, open);
									})
									.catch(() => {});
							}
						}
					},
					end: () => {},
				});
			};

			const watch = await harness.watch(ctx);
			try {
				watch.start(async () => attach(harness.value));
				attach(harness.value);
				await new Promise<void>((resolve) => {
					if (ctx.abortSignal?.aborted) {
						resolve();
						return;
					}
					ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
				});
			} finally {
				collector.cancelPendingTimers();
				commitObs?.detach();
				await watch.stop();
			}
		});
	});

	// 2. Serve `SessionTiming` on the session worker (`admitBySessionAccess`: no linger so idle workers still exit).
	host.serve(
		SessionTiming,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const held = self.registry(HeldThings);
			const settings = self.registry(SessionSettings);
			const pulseCell = self.writable(0);
			const timingCloseCell = self.writable(collector.timingCloseSeq());

			self.on(settings, () => collector.bumpPulse());

			self.onLive(async (ctx) => {
				let seq = 0;
				const unsubPulse = collector.subscribePulse(() => {
					seq += 1;
					pulseCell.set(seq);
				});
				const unsubTimingClose = collector.subscribeTimingClose((nextSeq) => {
					timingCloseCell.set(nextSeq);
				});
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					unsubPulse();
					unsubTimingClose();
				}
			});

			const opened = async (ctx: Context): Promise<OpenHarness> =>
				(await until(harness, (found) => found !== undefined, ctx))!;

			const openConversation = async (
				key: ConversationKey,
				ctx: Context,
			): Promise<{ open: OpenHarness; conv: Conversation; convId: ConversationId }> => {
				const value = await opened(ctx);
				const convId = conversationId(key);
				const conv = await value.durable.conversation(convId, ctx);
				if (conv === undefined) throw invalid("args", `powertoys: no conversation ${key} in this session`);
				return { open: value, conv, convId };
			};

			const cachedIdleSubTurns = new Map<
				string,
				{
					readonly headEntryId: number | null;
					readonly providerCount: number;
					readonly turns: ReturnType<typeof buildTimingTurns>;
				}
			>();

			return {
				pulse: () => self.derive([pulseCell], ([n]) => n),
				timingCloseSeq: () => self.derive([timingCloseCell], ([n]) => n),
				timing: async ({ conversation, before, limit }, ctx): Promise<TimingPage> => {
					const { open, conv, convId } = await openConversation(conversation, ctx);
					const providerLabels = buildProviderLabelMap(held.value);

					const page = await conv.entries(
						{ ...(before === undefined ? {} : { maxEntryId: (before - 1) as EntryId }), order: "descending" },
						limit,
						undefined,
						ctx,
					);

					const ordered = [...page.items].reverse();
					let hasMore = page.next !== undefined;

					// Walk back up to 64 extra entries if the oldest entry landed mid-turn so the top turn isn't sliced in half.
					let guard = 0;
					while (hasMore && ordered.length > 0 && !entryStartsTurn(ordered[0]!) && guard < 2) {
						guard += 1;
						const oldestId = ordered[0]!.id;
						if (oldestId <= 1) break;
						const extra = await conv.entries(
							{ maxEntryId: (oldestId - 1) as EntryId, order: "descending" },
							32,
							undefined,
							ctx,
						);
						if (extra.items.length === 0) {
							hasMore = false;
							break;
						}
						hasMore = extra.next !== undefined;
						const extraAsc = [...extra.items].reverse();
						const cutIdx = extraAsc.findLastIndex(entryStartsTurn);
						if (cutIdx > 0) {
							ordered.unshift(...extraAsc.slice(cutIdx));
							hasMore = true;
							break;
						}
						ordered.unshift(...extraAsc);
						if (cutIdx === 0) break;
					}

					const knownSettings = settings.value?.known === true ? settings.value : undefined;
					const mainKey = knownSettings?.main ?? ("1" as ConversationKey);
					const isMainConv = conversation === mainKey;

					// For forked subagent conversations, keep only entries authored inside `convId` (excluding parent pre-fork history).
					const ownEntries = isMainConv ? ordered : ordered.filter((e) => e.conversationId === convId);
					if (!isMainConv && ordered.some((e) => e.conversationId !== convId)) {
						hasMore = false;
					}

					const [persistedDoc, liveDoc] = await Promise.all([
						open.durable.snapshot(PowertoysTimingDoc, convId, ctx),
						before === undefined ? open.durable.snapshot(LiveDoc, convId, ctx) : Promise.resolve(undefined),
					]);

					const mergedRecorded = collector.mergedState(convId, persistedDoc);
					const liveSnapshot = before === undefined ? liveSnapshotOf(liveDoc, providerLabels) : null;
					const stepEntries = ownEntries.map((entry) => rawStepOfCached(convId, entry, providerLabels));

					const baseTurns = buildTimingTurns({
						entries: stepEntries,
						recorded: mergedRecorded,
						liveSnapshot,
						resolveProviderLabel: (id) => providerLabels.get(id) ?? id,
					});

					// Discover all session conversations (active & archived one-shot subagents + live Durable conversations).
					const subMetaByKey = new Map<string, { name: string; archived: boolean }>();
					if (knownSettings) {
						for (const [key, meta] of knownSettings.conversations) {
							if (key === mainKey) continue;
							subMetaByKey.set(key, {
								name: meta.name?.trim() || `#${key}`,
								archived: meta.archived === true,
							});
						}
					}
					for (const seenConvId of collector.knownConversations()) {
						const seenKey = conversationKey(seenConvId);
						if (seenKey !== mainKey && !subMetaByKey.has(seenKey)) {
							subMetaByKey.set(seenKey, { name: `subagent-${seenKey}`, archived: false });
						}
					}

					const resolvedSubs = await Promise.all(
						[...subMetaByKey.entries()].map(async ([subKey, meta]) => {
							const subConvId = conversationId(subKey as ConversationKey);
							const subConv = await open.durable.conversation(subConvId, ctx);
							if (!subConv) return null;

							const cached = cachedIdleSubTurns.get(subKey);
							const [headCheck, subLive] = await Promise.all([
								cached
									? subConv.entries({ order: "descending" }, 1, undefined, ctx)
									: Promise.resolve(undefined),
								open.durable.snapshot(LiveDoc, subConvId, ctx),
							]);
							const subSnap = liveSnapshotOf(subLive, providerLabels);
							const isSubLive = Boolean(subSnap?.busy || (subSnap?.compactions.length ?? 0) > 0);

							if (
								cached &&
								!isSubLive &&
								headCheck !== undefined &&
								(headCheck.items[0]?.id ?? null) === cached.headEntryId &&
								cached.providerCount === providerLabels.size
							) {
								return {
									conversation: subKey,
									name: meta.name,
									archived: meta.archived,
									live: false,
									turns: cached.turns,
								};
							}

							const [subPage, subPersisted] = await Promise.all([
								subConv.entries({ order: "descending" }, SUBAGENT_ENTRIES_LIMIT, undefined, ctx),
								open.durable.snapshot(PowertoysTimingDoc, subConvId, ctx),
							]);
							const headEntryId = subPage.items[0]?.id ?? null;
							const subOwn = [...subPage.items].reverse().filter((e) => e.conversationId === subConvId);
							const subTurns = buildTimingTurns({
								entries: subOwn.map((e) => rawStepOfCached(subConvId, e, providerLabels)),
								recorded: collector.mergedState(subConvId, subPersisted),
								liveSnapshot: subSnap,
								resolveProviderLabel: (id) => providerLabels.get(id) ?? id,
							});
							if (!isSubLive) {
								cachedIdleSubTurns.set(subKey, {
									headEntryId,
									providerCount: providerLabels.size,
									turns: subTurns,
								});
							} else {
								cachedIdleSubTurns.delete(subKey);
							}
							return {
								conversation: subKey,
								name: meta.name,
								archived: meta.archived,
								live: isSubLive,
								turns: subTurns,
							};
						}),
					);
					const subEntriesList = resolvedSubs.filter((x): x is NonNullable<typeof x> => x !== null);

					let mainLive = Boolean(liveSnapshot?.busy || (liveSnapshot?.compactions.length ?? 0) > 0);
					if (!isMainConv) {
						const mainLiveDoc = await open.durable.snapshot(LiveDoc, conversationId(mainKey), ctx);
						mainLive = Boolean(mainLiveDoc?.run !== undefined || (mainLiveDoc?.compactions?.length ?? 0) > 0);
					}

					const conversations: TimingConversationOption[] = [
						{ key: mainKey, name: "Main", main: true, archived: false, live: mainLive },
						...subEntriesList.map((s) => ({
							key: s.conversation,
							name: s.name,
							main: false,
							archived: s.archived,
							live: s.live,
						})),
					];

					const turns = attachSubagentTurns(baseTurns, subEntriesList, {
						parentConversation: conversation,
						isMain: isMainConv,
					});

					const anySubLive = turns.some((tr) => (tr.subagents ?? []).some((s) => s.turn.status === "running"));

					return {
						turns,
						more: hasMore,
						firstEntry: ownEntries[0]?.id ?? null,
						live: Boolean(liveSnapshot?.busy || (liveSnapshot?.compactions.length ?? 0) > 0) || anySubLive,
						conversations,
					};
				},
			};
		},
		{ admit: admitBySessionAccess(SessionTiming) },
	);
});
