import assert from "node:assert/strict";
import { it } from "node:test";
import type { TimingTurn } from "../own.ts";
import {
	attachSubagentTurns,
	buildTimingTurns,
	computeTurnChartLayout,
	emptyRecordedTimingState,
	formatToolArgsPreview,
	type RawStepMessage,
	readSubagentToolTarget,
	TIMING_ROW_HEIGHT,
} from "../timing.ts";

const spawn = "pi__subagents__tools__spawn";
const call = (timestamp: number, tool?: string): Extract<RawStepMessage, { role: "assistant" }> => ({
	role: "assistant",
	timestamp,
	durationMs: 1_000,
	provider: "test",
	model: "test-model",
	responseModel: null,
	api: "test-api",
	thinkingLevel: null,
	stopReason: tool ? "toolUse" : "stop",
	errorMessage: null,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null, cost: 0 },
	textChars: 0,
	thinkingChars: 0,
	calls: tool ? [{ id: tool, name: "codemode", argBytes: 120 }] : [],
});
const result = (timestamp: number, toolCallId: string): RawStepMessage => ({
	role: "toolResult",
	timestamp,
	durationMs: 500,
	toolCallId,
	toolName: "codemode",
	isError: false,
	chars: 0,
	images: 0,
	toolUsage: null,
	nested: [],
	nestedComplete: true,
});

function fixture() {
	const args = { task: "Inspect the input. ".repeat(30), name: "scout" };
	const target = readSubagentToolTarget(spawn, args);
	assert.equal(target, "scout");
	const preview = formatToolArgsPreview(args)!;
	assert.equal(preview, "2 arguments", "attribution is independent of preview text");
	const recorded = emptyRecordedTimingState();
	recorded.nestedByParent["launch-code"] = [
		{
			callId: "spawn-scout",
			parentCallId: "launch-code",
			name: spawn,
			startMs: 102_550,
			endMs: 102_700,
			argsPreview: JSON.stringify(args), // Legacy observation, before count-only storage.
			...(target !== undefined ? { subagentTarget: target } : {}),
		},
	];
	const [parent] = buildTimingTurns({
		entries: [
			{
				id: 1,
				kind: "pi.harness.input",
				senderConversation: null,
				messages: [{ role: "user", timestamp: 99_900, text: "Run the audit" }],
			},
			{ id: 2, kind: "pi.assistant", messages: [call(100_000, "earlier-code")] },
			{ id: 3, kind: "pi.tool", messages: [result(101_500, "earlier-code")] },
			{ id: 4, kind: "pi.assistant", messages: [call(101_500, "launch-code")] },
			{ id: 5, kind: "pi.tool", messages: [result(103_000, "launch-code")] },
			{ id: 6, kind: "pi.assistant", messages: [call(103_000, "later-code")] },
			{ id: 7, kind: "pi.tool", messages: [result(104_500, "later-code")] },
		],
		recorded,
		liveSnapshot: null,
	});
	assert.ok(parent);
	assert.equal(parent.tools[1]?.nested[0]?.argsPreview, "2 arguments");
	assert.ok(!JSON.stringify(parent.tools).includes("Inspect the input"));
	const [child] = buildTimingTurns({
		entries: [
			{
				id: 10,
				kind: "pi.harness.input",
				senderConversation: "1",
				messages: [{ role: "user", timestamp: 102_600, text: "Audit this condition" }],
			},
			{ id: 11, kind: "pi.assistant", messages: [call(104_200)] },
		],
		recorded: emptyRecordedTimingState(),
		liveSnapshot: null,
	});
	assert.ok(parent && child);
	assert.equal(child.senderConversation, "1", "structured input authors work even without the sender tag");
	// The child's execution timestamp can land during a later model call's tool work.
	return { parent, child: { ...child, start: child.calls[0]!.start } };
}

it("reduces legacy arguments for live and queued calls without changing nested status or timing", () => {
	const recorded = emptyRecordedTimingState();
	recorded.tools.live = { callId: "live", name: "codemode", startMs: 102_000 };
	recorded.nestedByParent.live = [
		{ callId: "nested", parentCallId: "live", name: "edit", startMs: 102_100, endMs: 102_400 },
	];
	const [turn] = buildTimingTurns({
		entries: [
			{ id: 1, kind: "pi.user", messages: [{ role: "user", timestamp: 99_900, text: "Run the steps" }] },
			{
				id: 2,
				kind: "pi.assistant",
				messages: [
					{
						...call(100_000),
						calls: [
							{
								id: "live",
								name: "codemode",
								argBytes: 120,
								argsPreview: '{"code":"fixture private source"}',
								argsSummary: "fixture private source",
							},
							{
								id: "queued",
								name: "read",
								argBytes: 90,
								argsPreview: "fixture private path",
								argsSummary: "fixture private path",
							},
						],
					},
				],
			},
		],
		recorded,
		liveSnapshot: {
			busy: true,
			runFailure: null,
			generation: null,
			tools: [{ callId: "live", name: "codemode", status: "running" }],
			nestedTools: [
				{
					callId: "nested",
					parentCallId: "live",
					name: "edit",
					status: "done",
					durationMs: 300,
					isError: true,
					error: "fixture private path",
					argsPreview: '{"path":"fixture private path","edits":[{},{}]}',
				},
			],
			compactions: [],
		},
	});
	const [live, queued] = turn?.tools ?? [];
	assert.equal(live?.name, "codemode");
	assert.equal(live?.argsSummary, "1 argument");
	assert.equal(live?.end, null);
	assert.equal(queued?.name, "read");
	assert.equal(queued?.argsSummary, null);
	const nested = live?.nested[0];
	assert.equal(nested?.argsPreview, "2 edits");
	assert.equal(nested?.status, "error");
	assert.equal(nested?.start, 102.1);
	assert.equal(nested?.end, 102.4);
	assert.ok(!JSON.stringify(turn?.tools).includes("fixture private"));
});

function chartFor(parent: TimingTurn, child: TimingTurn) {
	const attached = attachSubagentTurns(
		[parent],
		[{ name: "scout", conversation: "2", archived: false, turns: [child] }],
		{
			parentConversation: "1",
			isMain: true,
			nowSec: 110,
		},
	)[0]!;
	return computeTurnChartLayout(attached, { containerWidth: 480, zoom: 1, nowSec: 110 })!;
}

it("links an async subagent to the model that invoked its launch tool, not the later work it starts during", () => {
	const { parent, child } = fixture();
	const chart = chartFor(parent, child);
	const launchArrows = chart.arrows.filter((arrow) => arrow.kind === "launch");
	assert.equal(launchArrows.length, 1);
	const [arrow] = launchArrows;
	assert.ok(arrow);
	assert.equal(arrow.call.index, 2);
	assert.equal(arrow.tool.key, "launch-code");
	assert.equal(arrow.nested?.subagentTarget, "scout");
	const callRow = chart.rows.find((row) => row.kind === "call" && row.subagent === undefined && row.call.index === 2)!;
	const subRow = chart.rows.find((row) => row.kind === "subagent")!;
	assert.equal(subRow.sublabel, "Model call 2");
	assert.match(arrow.path, new RegExp(`^M[^,]+,${callRow.y + TIMING_ROW_HEIGHT / 2}H`));
	assert.match(arrow.path, new RegExp(`V${subRow.y + TIMING_ROW_HEIGHT / 2}H[^,]+$`));
	assert.ok(chart.arrows.some((edge) => edge.kind === "request" && edge.tool.key === "launch-code"));
});

it("keeps inline work unlinked when launch evidence is ambiguous, unrelated, or lacks a receipt", () => {
	const { parent, child } = fixture();
	const [earlier, trigger, later] = parent.tools;
	assert.ok(earlier && trigger && later);
	const firstNested = trigger.nested[0]!;
	const overlap = { ...earlier, end: 102.8, nested: [{ ...firstNested, key: "other-launch" }] };
	const ambiguousParent = { ...parent, tools: [overlap, trigger, later] };
	const namedParent = {
		...parent,
		tools: [{ ...overlap, nested: [{ ...overlap.nested[0]!, subagentTarget: "other" }] }, trigger, later],
	};
	assert.equal(chartFor(namedParent, child).arrows.find((arrow) => arrow.kind === "launch")?.call.index, 2);
	for (const chart of [
		chartFor(ambiguousParent, child),
		chartFor({ ...parent, tools: [earlier, { ...trigger, nested: [] }, later] }, child),
		chartFor({ ...parent, tools: [earlier, { ...trigger, call: null }, later] }, child),
		chartFor(parent, { ...child, received: null }),
	]) {
		assert.ok(chart.rows.some((row) => row.kind === "subagent" && row.sublabel !== "Model call 2"));
		assert.ok(chart.arrows.every((arrow) => arrow.kind !== "launch"));
	}
	assert.ok(chartFor(parent, { ...child, senderConversation: "other" }).rows.every((row) => row.kind !== "subagent"));
	assert.ok(chartFor(parent, { ...child, senderConversation: null }).rows.every((row) => row.kind !== "subagent"));
});
