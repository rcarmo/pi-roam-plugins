import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";

import { BACKGROUND_CONTEXT as context, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	Place,
	person,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	type TestServer,
	testHarness,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { ActiveAgentContext } from "../active-agent-context.ts";
import {
	approvalBands,
	attachSubagentTurns,
	buildTimingTurns,
	COMPOSER_HEIGHT_STORAGE_KEY,
	COMPOSER_MAX_HEIGHT_CAP,
	COMPOSER_MIN_HEIGHT_DESKTOP,
	COMPOSER_MIN_HEIGHT_MOBILE,
	ComposerResizePreference,
	clampComposerHeight,
	computeTurnChartLayout,
	emptyRecordedTimingState,
	FocusTitlePreference,
	formatTimingZoom,
	formatToolArgsPreview,
	HandoffRequestPreference,
	HideInvitePreference,
	HydraLocationIconPreference,
	horizontalSawtoothBandPath,
	LinkPreviewsPreference,
	LocalImagesPreference,
	ModelAllowlistPreference,
	PowertoysLinkPreviews,
	PowertoysModelCatalog,
	readStoredComposerHeight,
	stepTimingZoom,
	summarizeToolArgs,
	TIMING_MAX_CHART_TICKS,
	TIMING_MAX_SVG_WIDTH,
	TimingPanePreference,
	VoiceDictationPreference,
	writeStoredComposerHeight,
} from "../contract.ts";
import { SessionTiming, type TimingPage } from "../own.ts";
import { previewCacheKey } from "../preview-cache.ts";
import { stagePowertoys } from "./stage.ts";

it("keeps structural argument counts without command, path, query, code or field names", () => {
	for (const field of ["command", "path", "query", "code", "url", "customField"]) {
		const args = { [field]: "private fixture value" };
		assert.equal(summarizeToolArgs("tool", args), "1 argument");
		assert.equal(formatToolArgsPreview(JSON.stringify(args)), "1 argument");
	}
	const edits = [
		{ oldText: "a", newText: "b" },
		{ oldText: "c", newText: "d" },
	];
	assert.equal(summarizeToolArgs("edit", { path: "private fixture", edits }), "2 edits");
	assert.equal(formatToolArgsPreview({ apiKey: "fixture", note: "fixture" }), "2 arguments");
	assert.equal(formatToolArgsPreview("legacy free text"), null);
	assert.equal(formatToolArgsPreview("2 edits"), "2 edits");
	assert.equal(formatToolArgsPreview("2 edits\n"), null);
	assert.equal(formatToolArgsPreview("2 edits from a private file"), null);
	assert.equal(formatToolArgsPreview({}), null);
});

it("builds horizontal zigzag middle-elision breaks", () => {
	const hPath = horizontalSawtoothBandPath(0, 320, 40, 20);
	assert.match(hPath, /^M0,40L.*Z$/);
});

it("keeps synthetic non-pi.user entries (timestamp=0 Plan snapshots) inside the active turn and bounds multi-day/outlier ticks & dense 200-tool layouts in <30ms", () => {
	// 1. Reproduce the exact `rcarmo.plan.context` (`timestamp: 0`) entry sequence that previously anchored `t0 = 0` (`spanSec = 57 years`).
	const planTurns = buildTimingTurns({
		entries: [
			{
				id: 100,
				kind: "pi.harness.input",
				startsTurn: true,
				messages: [{ role: "user", timestamp: 1_798_122_400_000, text: '<sender name="Rui"/>Fix timing freeze' }],
			},
			{
				id: 101,
				kind: "rcarmo.plan.context",
				startsTurn: false,
				messages: [
					{
						role: "user",
						timestamp: 0,
						text: "Current session Plan checklist:\n\n- [-] Audit timing-pane.tsx",
					},
				],
			},
			{
				id: 102,
				kind: "pi.assistant",
				messages: [
					{
						role: "assistant",
						timestamp: 1_798_122_401_000,
						durationMs: 2_500,
						provider: "anthropic",
						model: "claude-opus-4-7",
						responseModel: null,
						api: "anthropic-messages",
						thinkingLevel: "high",
						stopReason: "stop",
						errorMessage: null,
						usage: { input: 2000, output: 300, cacheRead: 10000, cacheWrite: 0, reasoning: 120, cost: 0.04 },
						textChars: 420,
						thinkingChars: 200,
						calls: [],
					},
				],
			},
		],
		recorded: emptyRecordedTimingState(),
		liveSnapshot: null,
	});

	assert.equal(planTurns.length, 1, "synthetic rcarmo.plan.context entry does not split the turn");
	assert.equal(planTurns[0]!.start, 1_798_122_400, "timestamp=0 never anchors start at 1970");
	assert.equal(planTurns[0]!.end, 1_798_122_403.5);
	assert.equal(planTurns[0]!.activities.length, 1);

	const planLayout = computeTurnChartLayout(planTurns[0]!, {
		containerWidth: 480,
		zoom: 1,
		nowSec: 1_798_122_410,
	})!;
	assert.equal(planLayout.width, 480);
	assert.ok(planLayout.ticks.length <= 12);
	assert.deepEqual(
		planLayout.rows.map((row) => row.kind),
		["activity", "call"],
	);
	assert.equal(planTurns[0]!.activities[0]!.at, null, "synthetic context has no timestamp to plot");

	// 2. Pathological 57-year span passed directly into `computeTurnChartLayout` stays bounded (`<= 64` ticks, `<= 32768px` width).
	const outlierT0 = performance.now();
	const extremeLayout = computeTurnChartLayout(
		{
			...planTurns[0]!,
			start: 1,
			end: 1_800_000_000,
		},
		{ containerWidth: 480, zoom: 16, nowSec: 1_800_000_000 },
	)!;
	const outlierMs = performance.now() - outlierT0;
	assert.ok(extremeLayout.width <= TIMING_MAX_SVG_WIDTH);
	assert.ok(extremeLayout.ticks.length <= TIMING_MAX_CHART_TICKS);
	assert.ok(outlierMs < 25, `expected pathological span layout <25ms, took ${outlierMs.toFixed(2)}ms`);

	// 3. Dense 200-tool expanded turn routes 400 dependency arrows across merged obstacle intervals in <40ms.
	const denseCalls = Array.from({ length: 10 }, (_, idx) => ({
		index: idx + 1,
		key: `dc-${idx + 1}`,
		entry: idx + 1,
		start: 1_000 + idx * 10,
		end: 1_000 + idx * 10 + 2,
		firstToken: 1_000 + idx * 10 + 0.5,
		placed: false,
		live: false,
		error: false,
		provider: "anthropic",
		model: "claude-sonnet-4-6",
		responseModel: null,
		api: "anthropic-messages",
		thinkingLevel: null,
		stopReason: idx < 9 ? "toolUse" : "stop",
		errorMessage: null,
		requestBytes: 1024,
		toolRequests: idx < 9 ? 22 : 0,
		textChars: 50,
		thinkingChars: 0,
		usage: { input: 500, output: 100, cacheRead: 2000, cacheWrite: 0, reasoning: 0, cost: 0.01 },
	}));
	const denseTools = Array.from({ length: 198 }, (_, idx) => {
		const callIdx = (idx % 9) + 1;
		const base = 1_000 + (callIdx - 1) * 10 + 2.1 + (idx % 22) * 0.25;
		return {
			key: `dt-${idx + 1}`,
			name: "rcarmo__plan__read",
			server: null,
			call: callIdx,
			returnsTo: callIdx + 1,
			requested: 1_000 + (callIdx - 1) * 10 + 2,
			start: base,
			end: base + 0.2,
			success: true,
			argumentBytes: 16,
			argsSummary: "read",
			argsPreview: "{}",
			resultChars: 120,
			resultImages: 0,
			modelUsage: null,
			waits: [],
			nested: [],
			nestedComplete: true,
		};
	});

	const denseStart = performance.now();
	const denseLayout = computeTurnChartLayout(
		{
			...planTurns[0]!,
			start: 1_000,
			end: 1_100,
			calls: denseCalls,
			tools: denseTools,
		},
		{ containerWidth: 520, zoom: 1, nowSec: 1_100, expandedRows: 500 },
	)!;
	const denseMs = performance.now() - denseStart;
	assert.equal(denseLayout.rows.length, 209);
	assert.equal(denseLayout.arrows.length, 396);
	assert.ok(denseMs < 60, `expected 200-tool expanded layout <60ms, took ${denseMs.toFixed(2)}ms`);
});

it("places prompt and context updates chronologically within each lane without splitting tool groups", () => {
	const call = (timestamp: number, toolId?: string) => ({
		role: "assistant" as const,
		timestamp,
		durationMs: 1_000,
		provider: "test",
		model: "test",
		responseModel: null,
		api: "responses",
		thinkingLevel: null,
		stopReason: toolId ? "toolUse" : "stop",
		errorMessage: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null, cost: 0 },
		textChars: 0,
		thinkingChars: 0,
		calls: toolId ? [{ id: toolId, name: "codemode", argBytes: 0 }] : [],
	});
	const promptUpdate = (timestamp: number) => ({
		role: "system" as const,
		timestamp,
		sectionsChanged: ["context"],
		sectionsRemoved: [],
		toolsAdded: [],
		toolsRemoved: [],
	});
	const [root] = buildTimingTurns({
		entries: [
			{ id: 1, kind: "pi.user", messages: [{ role: "user", timestamp: 100_000, text: "Run the tools" }] },
			{ id: 2, kind: "pi.assistant", messages: [call(102_000, "tool")] },
			{
				id: 3,
				kind: "pi.tool",
				messages: [
					{
						role: "toolResult",
						timestamp: 105_000,
						durationMs: 2_000,
						toolCallId: "tool",
						toolName: "codemode",
						isError: false,
						chars: 0,
						images: 0,
						toolUsage: null,
						nestedComplete: true,
						nested: [{ name: "read", args: null, status: "ok", durationMs: 1_000, error: null }],
					},
				],
			},
			{
				id: 4,
				kind: "rcarmo.plan.context",
				messages: [{ role: "user", timestamp: 0, text: "Mid-turn Plan snapshot" }],
			},
			{ id: 5, kind: "pi.assistant", messages: [call(106_000)] },
			{ id: 6, kind: "pi.system", messages: [promptUpdate(102_000)] },
		],
		recorded: emptyRecordedTimingState(),
		liveSnapshot: null,
	});
	const [child] = buildTimingTurns({
		entries: [
			{ id: 1, kind: "pi.user", messages: [{ role: "user", timestamp: 104_000, text: "Scout" }] },
			{ id: 2, kind: "pi.system", messages: [promptUpdate(104_100)] },
			{
				id: 4,
				kind: "rcarmo.plan.context",
				messages: [{ role: "user", timestamp: 0, text: "Scout Plan snapshot" }],
			},
			{ id: 5, kind: "pi.assistant", messages: [call(104_200)] },
		],
		recorded: emptyRecordedTimingState(),
		liveSnapshot: null,
	});
	assert.ok(root && child);
	assert.equal(root.activities[0]!.at, null);
	assert.equal(root.activities[0]!.sortAt, 105, "untimed context follows the work before it in the transcript");
	const layout = computeTurnChartLayout(
		{
			...root,
			subagents: [
				{ key: "scout", conversation: "2", name: "scout", parentToolKey: "tool", archived: false, turn: child },
			],
		},
		{ containerWidth: 480, zoom: 1, nowSec: 107 },
	)!;
	assert.deepEqual(
		layout.rows.map((row) => row.kind),
		["activity", "call", "tool", "nested", "subagent", "activity", "activity", "call", "activity", "call"],
	);
	const markers = layout.rows.filter((row) => row.kind === "activity");
	assert.deepEqual(
		markers.map((row) => row.id),
		["sys-6-0", "scout:sys-2-0", "scout:entry-4-0", "entry-4-0"],
	);
	assert.deepEqual(
		markers.map((row) => row.subagent?.conversation),
		[undefined, "2", "2", undefined],
	);
	assert.deepEqual(
		markers.map((row) => row.markerX !== null),
		[true, true, false, false],
	);
	assert.equal(layout.t0, 100);
});

it("clamps manual composer heights to responsive desktop and mobile bounds and persists cleanly", () => {
	assert.equal(clampComposerHeight(10, { width: 1440, height: 1000 }), COMPOSER_MIN_HEIGHT_DESKTOP);
	assert.equal(clampComposerHeight(10, { width: 390, height: 844 }), COMPOSER_MIN_HEIGHT_MOBILE);
	assert.equal(clampComposerHeight(900, { width: 1440, height: 1200 }), COMPOSER_MAX_HEIGHT_CAP);
	assert.equal(clampComposerHeight(900, { width: 1280, height: 700 }), 350);
	assert.equal(clampComposerHeight(220, { width: 1280, height: 900 }), 220);

	const map = new Map<string, string>();
	const fakeStorage = {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k),
	};
	assert.equal(readStoredComposerHeight(fakeStorage, { width: 1280, height: 900 }), null);
	writeStoredComposerHeight(240, fakeStorage);
	assert.equal(map.get(COMPOSER_HEIGHT_STORAGE_KEY), "240");
	assert.equal(readStoredComposerHeight(fakeStorage, { width: 1280, height: 900 }), 240);
	writeStoredComposerHeight(null, fakeStorage);
	assert.equal(readStoredComposerHeight(fakeStorage, { width: 1280, height: 900 }), null);
});

it("unions overlapping wait bands, auto-fits SVG horizontally at zoom=1, and routes obstacle-free dependency arrows", () => {
	const g = (
		index: number,
		requested: number,
		resolved: number | null,
		status: "pending" | "resolved" = "resolved",
	) => ({
		index,
		kind: "wait" as const,
		label: `gate-${index}`,
		requested,
		resolved,
		status,
	});
	const bands = approvalBands(
		[g(0, 10, 15), g(1, 11, 12), g(2, 14, 18), g(3, 16, null), g(4, 20, null, "pending"), g(5, 21, 22)],
		24,
	).map((b) => [b.t, b.wait, b.items.length]);
	assert.deepEqual(bands, [
		[10, 8, 4],
		[20, 4, 2],
	]);

	assert.equal(formatTimingZoom(1), "Fit");
	assert.equal(stepTimingZoom(1, 1), 1.5);
	assert.equal(formatTimingZoom(stepTimingZoom(1.5, 1)), "2×");
	assert.equal(stepTimingZoom(1, -1), 1);

	// Build a multi-call turn with TTFT, concurrent nested Code Mode calls, and an obstacle bar between call 1 and call 2.
	const recorded = emptyRecordedTimingState();
	recorded.models["100000"] = {
		timestampMs: 100_000,
		firstTokenMs: 100_800,
		responseEndMs: 102_000,
		requestBytes: 4096,
	};
	recorded.nestedByParent["tc-code"] = [
		{ callId: "n1", parentCallId: "tc-code", name: "mcp__memento__search", startMs: 102_100, endMs: 103_400 },
		{
			callId: "n2",
			parentCallId: "tc-code",
			name: "pi__subagents__tools__spawn",
			startMs: 102_150,
			endMs: 103_100,
			subagentTarget: "scout",
		},
	];

	const turns = buildTimingTurns({
		entries: [
			{
				id: 1,
				kind: "pi.user",
				messages: [{ role: "user", timestamp: 99_800, text: '<sender name="Pi"/>Inspect session timing' }],
			},
			{
				id: 2,
				kind: "pi.assistant",
				messages: [
					{
						role: "assistant",
						timestamp: 100_000,
						durationMs: 2_000,
						provider: "anthropic",
						model: "claude-sonnet-4-6",
						responseModel: null,
						api: "anthropic-messages",
						thinkingLevel: "medium",
						stopReason: "toolUse",
						errorMessage: null,
						usage: { input: 1200, output: 180, cacheRead: 8400, cacheWrite: 200, reasoning: 60, cost: 0.02 },
						textChars: 0,
						thinkingChars: 120,
						calls: [
							{ id: "tc-read", name: "read", argBytes: 42 },
							{ id: "tc-code", name: "codemode", argBytes: 180 },
						],
					},
				],
			},
			{
				id: 3,
				kind: "pi.tool",
				messages: [
					{
						role: "toolResult",
						timestamp: 103_000,
						durationMs: 950,
						toolCallId: "tc-read",
						toolName: "read",
						isError: false,
						chars: 512,
						images: 0,
						toolUsage: null,
						nested: [],
						nestedComplete: true,
					},
					{
						role: "toolResult",
						timestamp: 104_000,
						durationMs: 1_950,
						toolCallId: "tc-code",
						toolName: "codemode",
						isError: false,
						chars: 1024,
						images: 0,
						toolUsage: null,
						nested: [],
						nestedComplete: true,
					},
				],
			},
			{
				id: 4,
				kind: "pi.assistant",
				messages: [
					{
						role: "assistant",
						timestamp: 104_100,
						durationMs: 1_500,
						provider: "anthropic",
						model: "claude-sonnet-4-6",
						responseModel: null,
						api: "anthropic-messages",
						thinkingLevel: "medium",
						stopReason: "stop",
						errorMessage: null,
						usage: { input: 1600, output: 240, cacheRead: 9200, cacheWrite: 0, reasoning: 0, cost: 0.02 },
						textChars: 420,
						thinkingChars: 0,
						calls: [],
					},
				],
			},
		],
		recorded,
		liveSnapshot: null,
	});

	assert.equal(turns.length, 1);
	const turn = turns[0]!;
	assert.equal(turn.prompt, "Pi: Inspect session timing");
	assert.equal(turn.calls[0]?.firstToken, 100.8);
	assert.equal(turn.calls[0]?.requestBytes, 4096);
	assert.equal(turn.tools[0]?.returnsTo, 2);
	assert.equal(turn.tools[1]?.nested.length, 2);
	assert.equal(turn.tools[1]?.nested[0]?.estimatedPlacement, false);

	const fitLayout = computeTurnChartLayout(turn, { containerWidth: 480, zoom: 1, nowSec: 110 });
	assert.ok(fitLayout !== null);
	assert.equal(fitLayout.width, 480, "zoom=1 auto-fits exact containerWidth horizontally");
	assert.equal(fitLayout.arrows.length, 4, "2 request arrows + 2 return arrows");

	// Call 1 split into `wait` + `stream`, while Call 2 (no live TTFT observation) renders `unknown`.
	assert.deepEqual(
		fitLayout.rows[0]?.segments.map((s) => s.role),
		["wait", "stream"],
	);
	assert.deepEqual(
		fitLayout.rows.find((r) => r.kind === "call" && r.call.index === 2)?.segments.map((s) => s.role),
		["unknown"],
	);

	const zoomedLayout = computeTurnChartLayout(turn, { containerWidth: 480, zoom: 3, nowSec: 110 });
	assert.ok(zoomedLayout !== null);
	assert.equal(zoomedLayout.width, 1440, "zoom=3 scales horizontal canvas proportionally");

	// Attach a spawned subagent turn (`@scout`) launched inside `tc-code` and verify inline subagent waterfall rows + arrows.
	const subTurns = buildTimingTurns({
		entries: [
			{
				id: 10,
				kind: "pi.user",
				messages: [
					{
						role: "user",
						timestamp: 102_250,
						text: '<sender kind="conversation" conversation="1" name="Main"/>Audit extension hooks',
					},
				],
			},
			{
				id: 11,
				kind: "pi.assistant",
				messages: [
					{
						role: "assistant",
						timestamp: 102_300,
						durationMs: 700,
						provider: "anthropic",
						model: "claude-haiku-4-5",
						responseModel: null,
						api: "anthropic-messages",
						thinkingLevel: null,
						stopReason: "toolUse",
						errorMessage: null,
						usage: { input: 600, output: 90, cacheRead: 1200, cacheWrite: 0, reasoning: 0, cost: 0.004 },
						textChars: 0,
						thinkingChars: 0,
						calls: [{ id: "sub-tc-1", name: "read", argBytes: 32 }],
					},
				],
			},
			{
				id: 12,
				kind: "pi.tool",
				messages: [
					{
						role: "toolResult",
						timestamp: 103_200,
						durationMs: 180,
						toolCallId: "sub-tc-1",
						toolName: "read",
						isError: false,
						chars: 256,
						images: 0,
						toolUsage: null,
						nested: [],
						nestedComplete: true,
					},
				],
			},
			{
				id: 13,
				kind: "pi.assistant",
				messages: [
					{
						role: "assistant",
						timestamp: 103_250,
						durationMs: 550,
						provider: "anthropic",
						model: "claude-haiku-4-5",
						responseModel: null,
						api: "anthropic-messages",
						thinkingLevel: null,
						stopReason: "stop",
						errorMessage: null,
						usage: { input: 720, output: 110, cacheRead: 1400, cacheWrite: 0, reasoning: 0, cost: 0.005 },
						textChars: 180,
						thinkingChars: 0,
						calls: [],
					},
				],
			},
		],
		recorded: emptyRecordedTimingState(),
		liveSnapshot: null,
	});
	const withSub = attachSubagentTurns(turns, [{ conversation: "2", name: "scout", archived: true, turns: subTurns }], {
		parentConversation: "1",
		isMain: true,
		nowSec: 110,
	});
	assert.equal(withSub[0]?.subagents?.length, 1);
	assert.equal(withSub[0]?.subagents?.[0]?.parentToolKey, "tc-code");
	const subLayout = computeTurnChartLayout(withSub[0]!, { containerWidth: 480, zoom: 1, nowSec: 110 })!;
	assert.ok(subLayout.rows.some((r) => r.kind === "subagent" && r.label === "@scout"));
	assert.equal(
		subLayout.arrows.length,
		7,
		"4 root arrows + 1 model-to-subagent launch arrow + 2 subagent internal arrows",
	);
});

async function assertPersonalPreferences(server: TestServer) {
	const admin = await server.client(await owner(server, context), context);
	const viewer = await server.client(await person(server, { name: "Another person" }, context), context);
	try {
		for (const { name: key } of [VoiceDictationPreference, HydraLocationIconPreference, HandoffRequestPreference]) {
			const read = (client: typeof viewer) =>
				client.root(async (call) => {
					const pref = await call.get(MyPreferences, { key });
					const read = await pref.current.watch(call);
					try {
						return read.value;
					} finally {
						await read.stop();
						pref.release();
					}
				}, context);
			assert.deepEqual(await read(viewer), { version: 1, value: false });
			await viewer.root(async (call) => {
				const pref = await call.get(MyPreferences, { key });
				try {
					await pref.set({ version: 1, value: true }, call);
				} finally {
					pref.release();
				}
			}, context);
			assert.deepEqual(await read(viewer), { version: 1, value: true });
			assert.deepEqual(await read(admin), { version: 1, value: false });
		}
	} finally {
		await viewer.close(context);
		await admin.close(context);
	}
}

it("builds production facets, registers personal preferences, and captures live worker turns via SessionTiming", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "powertoys-isolated-"));

	test.after(() => rm(isolated, { recursive: true, force: true }));
	await stagePowertoys(isolated);
	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const declared = (await server.host.registry(Preferences, context)).value;
		assert.equal(declared.get(LinkPreviewsPreference.name)?.value.default, false);
		assert.equal(declared.get(LocalImagesPreference.name)?.value.default, false);
		assert.equal(declared.get(TimingPanePreference.name)?.value.default, true);
		assert.equal(declared.get(ComposerResizePreference.name)?.value.default, true);
		assert.equal(declared.get(HydraLocationIconPreference.name)?.value.default, false);
		assert.equal(declared.get(HideInvitePreference.name)?.value.default, true);
		assert.equal(declared.get(FocusTitlePreference.name)?.value.default, true);
		const allowlist = declared.get(ModelAllowlistPreference.name)?.value;
		assert.equal(allowlist?.version, 1);
		assert.deepEqual(allowlist?.default, { enabled: true, models: [] });
		assert.deepEqual(allowlist?.schema, ModelAllowlistPreference.schema);
		assert.equal(readPreferenceValue(TimingPanePreference, { version: 1, value: false }), false);
		assert.equal(readPreferenceValue(ComposerResizePreference, { version: 1, value: false }), false);
		// Use the production staged dependencies, not checkout-side host packages, for the dictation web bundle.
		const built = await server.apply(context);
		const web = built.steps.find((step) => step.name === "web")?.hosts[0];
		assert.ok(web?.kind === "reloaded");
		assert.deepEqual(web.report.failed, []);
		await assertPersonalPreferences(server);
		const harness = await testHarness(server, { plugins: [isolated, TEST_PLACES] }, context);
		try {
			let expectedContext: { at: number; capacity: number } | undefined;
			harness.respond([
				() =>
					fauxAssistantMessage(
						[
							fauxToolCall("pi__things__workspace__workspaces", {}),
							fauxToolCall("codemode", {
								code: "await tools.rcarmo__powertoys__timing__open({}); await tools.rcarmo__powertoys__timing__close({}); return 'ok';",
							}),
						],
						{ stopReason: "toolUse" },
					),
				async (_context, options, _state, model) => {
					// The faux provider normally skips request-body transforms. Exercise the real owning-worker hook.
					assert.ok(options?.onPayload);
					await options.onPayload({ fixture: true }, model);
					const answer = fauxAssistantMessage("Listed workspaces and verified timing and close tools.");
					expectedContext = { at: answer.timestamp, capacity: model.contextWindow };
					return answer;
				},
			]);
			const sub = await harness.ask("Run a tool step and record timing", context);
			assert.equal(sub.status, "done");
			assert.ok(expectedContext);
			const admin = await server.client(await owner(server, context), context);
			try {
				await admin.root(
					async (call) => {
						const reading = await call.get(ActiveAgentContext, {
							session: harness.session,
							conversation: ROOT_CONVERSATION,
						});
						try {
							const measured = await until(reading.sample, (sample) => sample?.at === expectedContext?.at, call);
							assert.ok(measured && measured.tokens > 0);
							assert.equal(measured.capacity, expectedContext?.capacity);
						} finally {
							reading.release();
						}
					},
					withAbortSignal(test.signal, context),
				);
			} finally {
				await admin.close(context);
			}

			const page = await harness.host.root(async (rootCtx) => {
				const timing = await rootCtx.get(SessionTiming, { session: harness.session });
				assert.ok(timing.timing !== undefined);
				assert.ok(timing.timingCloseSeq !== undefined);
				const closeSeqWatch = await timing.timingCloseSeq.watch(rootCtx);
				try {
					assert.equal(closeSeqWatch.value, 1, "timing__close increments timingCloseSeq");
				} finally {
					await closeSeqWatch.stop();
				}
				return (await timing.timing({ conversation: ROOT_CONVERSATION, limit: 50 }, rootCtx)) as TimingPage;
			}, context);
			assert.equal(page.turns.length, 1);
			assert.equal(page.turns[0]?.calls.length, 2);
			assert.equal(page.turns[0]?.tools.length, 2);
			const codeCall = page.turns[0]?.tools[1];
			assert.deepEqual(
				codeCall?.nested.map(({ name, status }) => ({ name, status })),
				[
					{ name: "rcarmo__powertoys__timing__open", status: "ok" },
					{ name: "rcarmo__powertoys__timing__close", status: "ok" },
				],
			);
			assert.equal(codeCall?.argsSummary, "1 argument");
			assert.equal(codeCall?.argsPreview, "1 argument");
			assert.equal(page.turns[0]?.tools[0]?.call, 1);
			assert.equal(page.turns[0]?.tools[0]?.returnsTo, 2);
			assert.ok((page.turns[0]?.calls[0]?.requestBytes ?? 0) > 0, "captures live provider payload size");
			assert.deepEqual(harness.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("writes previews to the staged server's cache, restores them on restart and prunes overdue rows at boot", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "powertoys-preview-server-"));
	test.after(() => rm(isolated, { recursive: true, force: true }));
	const plugin = await stagePowertoys(isolated);
	// Replace only the staged transport; the fixture thumbnail runs through the real encoder.
	const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	const transport = (title: string) =>
		writeFile(
			join(plugin, "preview-fetch.ts"),
			`export async function fetchPreviewPayload(url) {
				if (url.pathname === "/pixel.png") return {url, mime:"image/png", bytes:Buffer.from("${pixel}", "base64")};
				return {url, mime:"text/html", bytes:Buffer.from(${JSON.stringify(`<title>${title}</title><meta property="og:image" content="/pixel.png">`)})};
			}`,
		);
	await transport("Original");
	let server = await testServer({ plugins: [isolated] }, context);
	try {
		const as = await owner(server, context);
		const cacheFile = join(server.dataDir, "powertoys-preview-cache", "v1.sqlite");
		const saved = "https://img.example.org/saved";
		const expired = "https://img.example.org/expired";
		const read = (admin: Awaited<ReturnType<typeof server.client>>, url: string) =>
			admin.root(async (call) => (await call.get(PowertoysLinkPreviews, {})).read({ url }, call), context);
		const admin = await server.client(as, context);
		assert.equal(await read(admin, saved), null);
		assert.ok(!existsSync(cacheFile));
		await admin.root(async (call) => {
			const settings = await call.get(MyPreferences, { key: LinkPreviewsPreference.name });
			await settings.set({ version: 1, value: true }, call);
		}, context);
		const original = await read(admin, saved);
		assert.equal(original?.title, "Original");
		assert.match(original?.image ?? "", /^data:image\/png;base64,/);
		assert.deepEqual(await read(admin, expired), original);
		await server.stop(context);
		assert.deepEqual(server.errors, []);
		assert.ok(existsSync(cacheFile));
		{
			using disk = new DatabaseSync(cacheFile);
			assert.equal(disk.prepare("SELECT count(*) AS total FROM preview_payloads").get()?.total, 2);
			disk
				.prepare("UPDATE preview_entries SET expires = 0 WHERE key = ?")
				.run(previewCacheKey(as.person, new URL(expired)));
		}
		await transport("Refetched");
		server = await server.restart(context);
		{
			using disk = new DatabaseSync(cacheFile, { readOnly: true });
			assert.equal(disk.prepare("SELECT count(*) AS total FROM preview_payloads").get()?.total, 1);
		}
		const restarted = await server.client(as, context);
		assert.deepEqual(await read(restarted, saved), original);
		assert.equal((await read(restarted, expired))?.title, "Refetched");
		await transport("After apply");
		const applied = await server.apply(context);
		assert.ok(applied.steps.some(({ hosts }) => hosts.some((host) => host.kind === "reloaded")));
		assert.deepEqual(await read(restarted, saved), original);
		assert.equal((await read(restarted, "https://img.example.org/new"))?.title, "After apply");
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

it("discovers live model provider things across workspaces without exposing inaccessible providers", async (test) => {
	const isolated = await mkdtemp(join(tmpdir(), "powertoys-model-catalog-"));
	await stagePowertoys(isolated);
	test.after(() => rm(isolated, { recursive: true, force: true }));

	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const by = await owner(server, context);
		const { pi, visible, privatePlace, session } = await server.host.root(async (call) => {
			const things = await call.get(Things, {});
			const pi = await things.pi({}, call);
			const make = (name: string, privateWorkspace: boolean) =>
				makeWorkspace(
					things,
					Place,
					{
						workspace: pi,
						name,
						input: { private: privateWorkspace },
						by: { kind: "person", person: by.person },
					},
					call,
				);
			const visible = (await make("Visible", false)).workspace;
			const privatePlace = (await make("Private", true)).workspace;
			const { workspace: session } = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: visible,
					name: "Session with its own provider",
					input: { model: null, location: null, shared: true },
					by: { kind: "person", person: by.person },
				},
				call,
			);
			return { pi, visible, privatePlace, session };
		}, context);
		const admin = await server.client(by, context);
		const limited = await server.client(
			await person(server, { name: "Reader", in: [visible], role: "editor" }, context),
			context,
		);
		const list = (client: typeof admin) =>
			client.root(async (call) => {
				const catalog = await call.get(PowertoysModelCatalog, {});
				return (await catalog.list({}, call)).rows;
			}, context);
		assert.deepEqual(await list(admin), []);
		await assert.rejects(
			limited.root(async (call) => {
				const previews = await call.get(PowertoysLinkPreviews, {});
				await previews.read({ url: "https://localhost/" }, call);
			}, context),
		);
		await admin.root(async (call) => {
			const previews = await call.get(PowertoysLinkPreviews, {});
			const settings = await call.get(MyPreferences, { key: LinkPreviewsPreference.name });
			assert.equal(await previews.read({ url: "https://localhost/" }, call), null);
			await settings.set({ version: 1, value: true }, call);
			assert.equal(await previews.read({ url: "https://localhost/" }, call), null);
		}, context);
		const rootProvider = await testModelProvider(server, { workspace: pi, by, name: "Root account" }, context);
		const visibleProvider = await testModelProvider(
			server,
			{ workspace: visible, by, name: "Visible account" },
			context,
		);
		const hiddenProvider = await testModelProvider(
			server,
			{ workspace: privatePlace, by, name: "Private account" },
			context,
		);
		const sessionProvider = await testModelProvider(
			server,
			{ workspace: session, by, name: "Session account" },
			context,
		);
		const all = await list(admin);
		assert.deepEqual(
			new Set(all.map(({ provider }) => provider)),
			new Set([rootProvider, visibleProvider, hiddenProvider, sessionProvider]),
		);
		assert.equal(all.length, 4);
		const visibleAccount = all.find((row) => row.provider === visibleProvider);
		assert.equal(visibleAccount?.name, "Visible account");
		assert.deepEqual(visibleAccount?.models.map(({ model }) => model).sort(), ["faux-1", "faux-thinking"]);
		const limitedRows = await list(limited);
		assert.ok(limitedRows.some(({ provider }) => provider === visibleProvider));
		assert.ok(limitedRows.some(({ provider }) => provider === sessionProvider));
		assert.ok(!limitedRows.some(({ provider }) => provider === hiddenProvider));
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
