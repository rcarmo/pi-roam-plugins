import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { collectedByKey, BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testPlugin,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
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
	HideInvitePreference,
	horizontalSawtoothBandPath,
	readStoredComposerHeight,
	stepTimingZoom,
	summarizeToolArgs,
	TimingPanePreference,
	writeStoredComposerHeight,
} from "../contract.ts";
import { SessionTiming, type TimingPage } from "../own.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const preferencesStub = defineFacet((host) => {
	host.serve(Preferences, {
		compose: (entries, { report }) => collectedByKey(entries, ({ name }) => name, report),
	});
});

it("summarizes and scrubs tool arguments and builds horizontal zigzag middle-elision breaks", () => {
	assert.equal(
		summarizeToolArgs("bash", { command: "git status -sb\n&& bun run check" }),
		"git status -sb && bun run check",
	);
	assert.equal(
		summarizeToolArgs("read", { path: "plugins/powertoys/timing.ts", offset: 120 }),
		"plugins/powertoys/timing.ts:120",
	);
	assert.equal(
		summarizeToolArgs("edit", {
			path: "plugins/powertoys/timing.ts",
			edits: [
				{ oldText: "a", newText: "b" },
				{ oldText: "c", newText: "d" },
			],
		}),
		"plugins/powertoys/timing.ts (2 edits)",
	);
	assert.equal(
		summarizeToolArgs("codemode", { code: "// @options: {}\nawait tools.rcarmo__plan__patch({ patches: [] });" }),
		"plan.patch",
	);
	const scrubbed = formatToolArgsPreview({ apiKey: "sk-supersecret1234567890", note: "Bearer tok_abcdef1234567890" })!;
	assert.ok(!scrubbed.includes("sk-supersecret"));
	assert.ok(!scrubbed.includes("tok_abcdef"));
	assert.ok(scrubbed.includes("[redacted]"));

	const hPath = horizontalSawtoothBandPath(0, 320, 40, 20);
	assert.match(hPath, /^M0,40L.*Z$/);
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
		{ callId: "n2", parentCallId: "tc-code", name: "pi__docs__tools__read", startMs: 102_150, endMs: 103_100 },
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
		"4 root arrows + 1 parent-tool->subagent spawn arrow + 2 subagent internal arrows",
	);
});

it("builds server & worker facets, registers all four preferences, and captures live worker turns via SessionTiming", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "powertoys-isolated-"));
	await cp(ROOT, join(isolated, "powertoys"), { recursive: true });
	const pluginDir = join(isolated, "powertoys");

	const tested = await testPlugin(
		pluginDir,
		{ kind: "server", stubs: [{ name: "pi.preferences", facet: preferencesStub }] },
		context,
	);
	try {
		const declared = (await tested.host.registry(Preferences, context)).value;
		assert.equal(declared.get(TimingPanePreference.name)?.value.default, true);
		assert.equal(declared.get(ComposerResizePreference.name)?.value.default, true);
		assert.equal(declared.get(HideInvitePreference.name)?.value.default, true);
		assert.equal(declared.get(FocusTitlePreference.name)?.value.default, true);
		assert.equal(readPreferenceValue(TimingPanePreference, { version: 1, value: false }), false);
		assert.equal(readPreferenceValue(ComposerResizePreference, { version: 1, value: false }), false);
	} finally {
		await tested.close(context);
	}

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const harness = await testHarness(server, { plugins: [pluginDir, TEST_PLACES] }, context);
		try {
			harness.respond([
				() =>
					fauxAssistantMessage(
						[
							fauxToolCall("pi__things__workspace__workspaces", {}),
							fauxToolCall("codemode", {
								code: "await tools.rcarmo__powertoys__timing__close({}); return 'ok';",
							}),
						],
						{ stopReason: "toolUse" },
					),
				() => fauxAssistantMessage("Listed workspaces and verified timing and close tools."),
			]);
			const sub = await harness.ask("Run a tool step and record timing", context);
			assert.equal(sub.status, "done");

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
			assert.equal(page.turns[0]?.tools[1]?.nested.length, 1, "records nested timing__close call inside codemode");
			assert.ok(
				(page.turns[0]?.tools[1]?.argsSummary ?? "").includes("powertoys.timing.close"),
				"summarizes codemode tool call targets cleanly",
			);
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
		await rm(isolated, { recursive: true, force: true });
	}
});
