// Pure timing data builder, subagent turn attachment, wait-band interval union, per-chart auto-fit + zoom math,
// and obstacle-avoiding orthogonal dependency router for `rcarmo.powertoys` (inspired by `rcarmo/ms-durable`).

import type {
	RecordedTimingState,
	RecordedToolObservation,
	TimingActivity,
	TimingCompaction,
	TimingModelCall,
	TimingNestedCall,
	TimingSubagentRun,
	TimingTokenUsage,
	TimingToolCall,
	TimingToolModelUsage,
	TimingTurn,
	TimingTurnStatus,
	TimingWaitGate,
} from "./own.ts";

export const TIMING_ZOOMS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16] as const;
export type TimingZoom = (typeof TIMING_ZOOMS)[number];

export const TIMING_HEADER_HEIGHT = 24;
export const TIMING_ROW_HEIGHT = 26;

const COMPACTION_ENTRY_KIND = "pi.compaction";
const RESET_ENTRY_KIND = "pi.reset";
const SENDER_RE = /^<sender ([^>]*?)\/>\s*/;
const SENDER_NAME_ATTR_RE = /\bname="([^"]*)"/;
const SENDER_CONV_ATTR_RE = /\bkind="conversation"\s+conversation="([^"]*)"/;
const MCP_TOOL_RE = /^mcp__([a-zA-Z0-9_-]+)__(.+)$/;

export type WaitBand = {
	readonly t: number;
	readonly end: number | null;
	readonly wait: number | null;
	readonly items: readonly TimingWaitGate[];
	readonly x: number;
	readonly w: number;
};

export type ChartBarRole = "wait" | "stream" | "unknown" | "tool" | "nested" | "subagent" | "fail" | "compact";

export type ChartBarSegment = {
	readonly x: number;
	readonly width: number;
	readonly role: ChartBarRole;
	readonly live: boolean;
	readonly seg?: "wait" | "stream";
};

export type ChartRowLayout =
	| {
			readonly id: string;
			readonly kind: "call";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barLabelX: number;
			readonly barLabelRoom: number;
			readonly segments: readonly ChartBarSegment[];
			readonly call: TimingModelCall;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly id: string;
			readonly kind: "tool";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barLabelX: number;
			readonly barLabelRoom: number;
			readonly segments: readonly ChartBarSegment[];
			readonly tool: TimingToolCall;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly id: string;
			readonly kind: "nested";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barLabelX: number;
			readonly barLabelRoom: number;
			readonly segments: readonly ChartBarSegment[];
			readonly parentTool: TimingToolCall;
			readonly nested: TimingNestedCall;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly id: string;
			readonly kind: "subagent";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barLabelX: number;
			readonly barLabelRoom: number;
			readonly segments: readonly ChartBarSegment[];
			readonly subagent: TimingSubagentRun;
	  }
	| {
			readonly id: string;
			readonly kind: "compact";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barLabelX: number;
			readonly barLabelRoom: number;
			readonly segments: readonly ChartBarSegment[];
			readonly markerX: number | null;
			readonly compact: TimingCompaction;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly id: string;
			readonly kind: "activity";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly segments: readonly ChartBarSegment[];
			readonly markerX: number | null;
			readonly activity: TimingActivity;
	  };

export type ChartDependencyArrow = {
	readonly key: string;
	readonly kind: "request" | "return";
	readonly path: string;
	readonly call?: TimingModelCall;
	readonly tool?: TimingToolCall;
	readonly subagent?: TimingSubagentRun;
};

export type ChartTick = {
	readonly x: number;
	readonly label: string;
};

export type TurnChartLayout = {
	readonly width: number;
	readonly height: number;
	readonly pxPerSec: number;
	readonly t0: number;
	readonly tEnd: number;
	readonly live: boolean;
	readonly ticks: readonly ChartTick[];
	readonly bands: readonly WaitBand[];
	readonly rows: readonly ChartRowLayout[];
	readonly arrows: readonly ChartDependencyArrow[];
};

/** Normalises any numeric zoom into the nearest supported `TIMING_ZOOMS` step (`1` = auto-fit horizontally). */
export function normalizeTimingZoom(value: number): TimingZoom {
	if (!Number.isFinite(value) || value <= 1) return 1;
	let best: TimingZoom = 1;
	let bestDist = Infinity;
	for (const z of TIMING_ZOOMS) {
		const dist = Math.abs(z - value);
		if (dist < bestDist) {
			best = z;
			bestDist = dist;
		}
	}
	return best;
}

/** Steps up (`+1`) or down (`-1`) through `TIMING_ZOOMS`. */
export function stepTimingZoom(current: number, delta: -1 | 1): TimingZoom {
	const norm = normalizeTimingZoom(current);
	const idx = TIMING_ZOOMS.indexOf(norm);
	const nextIdx = Math.max(0, Math.min(TIMING_ZOOMS.length - 1, idx + delta));
	return TIMING_ZOOMS[nextIdx] ?? 1;
}

/** Human-readable zoom label (`"Fit"` at `1`, `"2×"`, `"1.5×"`, etc.). */
export function formatTimingZoom(zoom: number): string {
	const norm = normalizeTimingZoom(zoom);
	return norm === 1 ? "Fit" : `${norm}×`;
}

/** Formats a duration in seconds (`"12 ms"`, `"1.42 s"`, `"2m 04s"`). */
export function formatDurationSec(seconds: number | null | undefined): string {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
	const clamped = Math.max(0, seconds);
	if (clamped < 0.001) return "<1 ms";
	if (clamped < 1) return `${Math.round(clamped * 1000)} ms`;
	if (clamped < 10) return `${clamped.toFixed(2)} s`;
	if (clamped < 60) return `${clamped.toFixed(1)} s`;
	const mins = Math.floor(clamped / 60);
	const rem = Math.round(clamped - mins * 60);
	if (mins < 60) return `${mins}m ${String(rem).padStart(2, "0")}s`;
	const hrs = Math.floor(mins / 60);
	const remMins = mins % 60;
	return `${hrs}h ${String(remMins).padStart(2, "0")}m`;
}

/** Parses `mcp__<server>__<tool>` or `pi__<plugin>__...` into a concise display label + optional MCP server name. */
export function formatToolDisplay(rawName: string): { readonly label: string; readonly server: string | null } {
	const mcp = MCP_TOOL_RE.exec(rawName);
	if (mcp) {
		return { label: `${mcp[1]}/${mcp[2]}`, server: mcp[1]! };
	}
	if (rawName.startsWith("pi__")) {
		const parts = rawName.slice(4).split("__");
		if (parts.length >= 2) {
			return { label: `${parts[0]}.${parts.slice(1).join(".")}`, server: null };
		}
	}
	return { label: rawName, server: null };
}

function unescapeXmlAttr(value: string): string {
	return value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/** Extracts `<sender kind="conversation" conversation="..."/>` provenance when an agent sent the input. */
export function extractSenderConversation(rawText: string): string | null {
	const normalized = rawText.trimStart();
	const match = SENDER_RE.exec(normalized);
	if (!match) return null;
	const convMatch = SENDER_CONV_ATTR_RE.exec(match[1]!);
	return convMatch ? unescapeXmlAttr(convMatch[1]!) : null;
}

/** Decodes Pi Roam `<sender name="..."/>` prefix into `Name: <excerpt>` and trims whitespace. */
export function formatPromptExcerpt(rawText: string, maxChars = 88): string {
	const normalized = rawText.replace(/\s+/g, " ").trim();
	const match = SENDER_RE.exec(normalized);
	let clean = normalized;
	if (match !== null) {
		const nameMatch = SENDER_NAME_ATTR_RE.exec(match[1]!);
		const sender = nameMatch ? unescapeXmlAttr(nameMatch[1]!) : "";
		const body = normalized.slice(match[0].length).trim();
		clean = sender ? (body ? `${sender}: ${body}` : sender) : body;
	}
	return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1)}…`;
}

/**
 * Union of recorded wait intervals (`rcarmo/ms-durable` `approvalBands` semantics):
 * overlapping or nested waits merge into a single band so elapsed wait is never double-counted.
 */
export function approvalBands(
	gates: readonly Pick<TimingWaitGate, "index" | "kind" | "label" | "requested" | "resolved" | "status">[],
	nowSec: number,
): Omit<WaitBand, "x" | "w">[] {
	const bands: {
		t: number;
		end: number | null;
		wait: number | null;
		items: TimingWaitGate[];
	}[] = [];

	const sorted = [...gates].sort((a, b) => a.requested - b.requested);
	for (const g of sorted) {
		const t = g.requested;
		const end =
			g.resolved !== null && Number.isFinite(g.resolved)
				? Math.max(t, g.resolved)
				: g.status === "pending"
					? Math.max(t, nowSec)
					: null;

		let band = bands.at(-1);
		const nearbyUnknown = band !== undefined && band.end === null && end === null && t - band.t < 0.5;
		if (!band || (!nearbyUnknown && t !== band.t && t >= (band.end ?? band.t))) {
			band = { t, end: null, wait: null, items: [] };
			bands.push(band);
		}
		band.items.push(g);
		if (end !== null) {
			band.end = Math.max(end, band.end ?? t);
			band.wait = band.end - band.t;
		}
	}

	return bands;
}

/**
 * Routes an orthogonal connector from `(x1, y1)` to `(x2, y2)` around intermediate row bar obstacles,
 * sharing clear vertical trunks so shafts never pass behind unrelated bars (`rcarmo/ms-durable` `arrow()`).
 */
export function routeDependencyArrow(options: {
	readonly x1: number;
	readonly y1: number;
	readonly x2: number;
	readonly y2: number;
	readonly rowHeight: number;
	readonly svgWidth: number;
	readonly obstacles: readonly (readonly [number, number])[];
}): string {
	const { x1, y1, x2, y2, rowHeight, svgWidth, obstacles } = options;
	const stub = 7;
	const out = x1 + stub;
	const into = x2 - stub - 2;
	const candidates = [out, into, ...obstacles.flatMap(([l, h]) => [l - stub, h + stub])];
	const clear = candidates.filter(
		(x) => x >= 1 && x < svgWidth && obstacles.every(([l, h]) => x <= l - 3 || x >= h + 3),
	);
	const trunk =
		clear.sort((a, b) => Math.abs(a - out) + Math.abs(a - into) - (Math.abs(b - out) + Math.abs(b - into)))[0] ?? out;
	const direction = y2 >= y1 ? 1 : -1;
	const lane1 = y1 + direction * (rowHeight / 2 - 2);
	const lane2 = y2 - direction * (rowHeight / 2 - 2);
	return `M${r2(x1)},${r2(y1)}H${r2(out)}V${r2(lane1)}H${r2(trunk)}V${r2(lane2)}H${r2(into)}V${r2(y2)}H${r2(x2)}`;
}

function r2(n: number): number {
	return Math.round(n * 100) / 100;
}

/**
 * Attaches subagent turns onto the parent turns that spawned, messaged, or overlapped them.
 * Both awaited (`once` / `wait: true`) and background fire-and-forget subagent runs are matched
 * to the launching parent turn (and launching `codemode` / subagent tool call when one overlaps).
 */
export function attachSubagentTurns(
	parentTurns: readonly TimingTurn[],
	subagents: readonly {
		readonly conversation: string;
		readonly name: string;
		readonly archived: boolean;
		readonly turns: readonly TimingTurn[];
	}[],
	options: {
		readonly parentConversation: string;
		readonly isMain: boolean;
		readonly nowSec?: number;
	},
): TimingTurn[] {
	if (parentTurns.length === 0 || subagents.length === 0) return [...parentTurns];
	const nowSec = options.nowSec ?? Date.now() / 1000;
	const attached = new Map<string, TimingSubagentRun[]>();

	for (const sub of subagents) {
		if (sub.conversation === options.parentConversation) continue;
		for (const subTurn of sub.turns) {
			const subStart = subTurn.start ?? subTurn.received;
			if (subStart === null || !Number.isFinite(subStart)) continue;

			const sentByParent =
				subTurn.senderConversation === options.parentConversation ||
				(options.isMain && (subTurn.senderConversation === null || subTurn.senderConversation === undefined));

			if (!sentByParent) continue;

			// Prefer strict `[pStart, pEnd]` containment first so back-to-back turns (<0.5s apart) never steal an earlier turn's subagent.
			let matchedTurn: TimingTurn | undefined;
			for (let i = parentTurns.length - 1; i >= 0; i--) {
				const candidate = parentTurns[i]!;
				const pStart = candidate.start ?? candidate.received;
				if (pStart === null) continue;
				const pEnd =
					candidate.status === "running" ? Math.max(nowSec, candidate.end ?? pStart) : (candidate.end ?? pStart);
				if (subStart >= pStart - 0.02 && subStart <= pEnd + 0.02) {
					matchedTurn = candidate;
					break;
				}
			}
			if (!matchedTurn) {
				for (let i = parentTurns.length - 1; i >= 0; i--) {
					const candidate = parentTurns[i]!;
					const pStart = candidate.start ?? candidate.received;
					if (pStart === null) continue;
					const pEnd =
						candidate.status === "running"
							? Math.max(nowSec, candidate.end ?? pStart)
							: (candidate.end ?? pStart);
					if (subStart >= pStart - 0.5 && subStart <= pEnd + 2.0) {
						matchedTurn = candidate;
						break;
					}
				}
			}
			if (!matchedTurn && subTurn.senderConversation === options.parentConversation) {
				for (let i = parentTurns.length - 1; i >= 0; i--) {
					const candidate = parentTurns[i]!;
					const pStart = candidate.start ?? candidate.received;
					if (pStart !== null && pStart <= subStart + 0.5) {
						matchedTurn = candidate;
						break;
					}
				}
			}
			if (!matchedTurn) continue;

			// Match the launching tool call inside `matchedTurn` (prefer `codemode` / `subagent*` overlapping `subStart`).
			let parentToolKey: string | null = null;
			const subCapableTools = matchedTurn.tools.filter(
				(tl) =>
					tl.name === "codemode" ||
					tl.name.includes("subagent") ||
					tl.nested.some((n) => n.name.includes("subagent")),
			);
			const candidateTools = subCapableTools.length > 0 ? subCapableTools : matchedTurn.tools;
			for (const tl of candidateTools) {
				const tlEnd = tl.end ?? (matchedTurn.status === "running" ? Math.max(tl.start, nowSec) : tl.start);
				if (subStart >= tl.start - 0.35 && subStart <= tlEnd + 1.0) {
					parentToolKey = tl.key;
					break;
				}
			}

			const run: TimingSubagentRun = {
				key: `sub-${sub.conversation}-${subTurn.id}`,
				conversation: sub.conversation,
				name: sub.name,
				archived: sub.archived,
				parentToolKey,
				turn: subTurn,
			};
			const list = attached.get(matchedTurn.id) ?? [];
			list.push(run);
			attached.set(matchedTurn.id, list);
		}
	}

	if (attached.size === 0) return [...parentTurns];
	return parentTurns.map((turn) => {
		const runs = attached.get(turn.id);
		if (!runs || runs.length === 0) return turn;
		const sorted = [...runs].sort(
			(a, b) => (a.turn.start ?? a.turn.received ?? 0) - (b.turn.start ?? b.turn.received ?? 0),
		);
		return { ...turn, subagents: sorted };
	});
}

/**
 * Computes the complete SVG waterfall layout for one `TimingTurn` (including any spawned `subagents` lanes).
 * At `zoom === 1` (`Fit`), `width` equals `Math.max(240, Math.floor(containerWidth))` so the chart auto-fits
 * horizontally without scrolling; higher zoom factors (`1.5× .. 16×`) widen that chart's time axis proportionally.
 */
export function computeTurnChartLayout(
	turn: TimingTurn,
	options: {
		readonly containerWidth: number;
		readonly zoom: number;
		readonly nowSec: number;
	},
): TurnChartLayout | null {
	const zoom = normalizeTimingZoom(options.zoom);
	const baseWidth = Math.max(240, Math.floor(options.containerWidth || 420));
	const targetWidth = Math.max(240, Math.round(baseWidth * zoom));
	const subRuns = turn.subagents ?? [];
	const subLive = subRuns.some((s) => s.turn.status === "running");
	const live = turn.status === "running" || subLive;
	const now = options.nowSec;

	const baseT0 = turn.start ?? turn.received;
	if (baseT0 === null || !Number.isFinite(baseT0)) return null;
	const subStarts = subRuns
		.map((s) => s.turn.start ?? s.turn.received)
		.filter((v): v is number => v !== null && Number.isFinite(v) && v >= baseT0 - 2);
	const t0 = subStarts.length > 0 ? Math.min(baseT0, ...subStarts) : baseT0;

	const subEnds = subRuns.map((s) =>
		s.turn.status === "running"
			? Math.max(now, s.turn.end ?? s.turn.start ?? t0)
			: (s.turn.end ?? s.turn.start ?? t0),
	);
	const rawEnd = Math.max(live ? now : t0, turn.end ?? t0, ...subEnds);
	const tEnd = Math.max(t0 + 0.02, rawEnd);

	// Combine parent wait gates + any subagent wait gates (with distinct gate indices).
	const combinedGates: TimingWaitGate[] = [...turn.waits];
	const subWaitOffsetByKey = new Map<string, number>();
	for (const sub of subRuns) {
		const offset = combinedGates.length;
		subWaitOffsetByKey.set(sub.key, offset);
		for (const w of sub.turn.waits) {
			combinedGates.push({ ...w, index: offset + w.index, label: `@${sub.name}: ${w.label}` });
		}
	}

	const rawBands = approvalBands(combinedGates, now);
	const leftPadPx = 12;
	const rightPadPx = 18;
	const usablePx = Math.max(120, targetWidth - leftPadPx - rightPadPx);

	const unscaledWidths = rawBands.map((b) =>
		b.wait === null ? 30 : Math.min(110, 28 + 13 * Math.log2(Math.max(1, b.wait))),
	);
	const rawBandTotalPx = unscaledWidths.reduce((acc, w) => acc + w, 0);
	const maxBandBudget = usablePx * 0.42;
	const bandScale = rawBandTotalPx > maxBandBudget && rawBandTotalPx > 0 ? maxBandBudget / rawBandTotalPx : 1;
	const bandWidths = unscaledWidths.map((w) => Math.max(18, Math.round(w * bandScale)));
	const totalBandPx = bandWidths.reduce((acc, w) => acc + w, 0);

	const collapsedSec = rawBands.reduce((acc, b) => {
		if (b.wait === null || b.wait <= 0) return acc;
		const overlapStart = Math.max(t0, b.t);
		const overlapEnd = Math.min(tEnd, b.t + b.wait);
		return acc + Math.max(0, overlapEnd - overlapStart);
	}, 0);

	const activeSec = Math.max(0.02, tEnd - t0 - collapsedSec);
	const pxPerSec = Math.max(0.05, (usablePx - totalBandPx) / activeSec);

	const shift = (t: number): number => {
		let delta = 0;
		for (let i = 0; i < rawBands.length; i++) {
			const b = rawBands[i]!;
			const bw = bandWidths[i]!;
			if (b.t <= t0 - leftPadPx / pxPerSec || b.t >= t) continue;
			const w = b.wait ?? 0;
			if (t >= b.t + w) {
				delta += bw - w * pxPerSec;
			} else {
				delta += (w > 0 ? ((t - b.t) / w) * bw : 0) - (t - b.t) * pxPerSec;
			}
		}
		return delta;
	};

	const X = (t: number): number => leftPadPx + (t - t0) * pxPerSec + shift(t);

	const bands: WaitBand[] = rawBands.map((b, i) => ({
		...b,
		x: X(b.t),
		w: bandWidths[i]!,
	}));

	const width = Math.max(
		targetWidth,
		Math.ceil(Math.max(X(tEnd) + rightPadPx - 1e-6, ...bands.map((b) => b.x + b.w + 8 - 1e-6))),
	);

	type RowSeed =
		| { kind: "call"; call: TimingModelCall; subagent?: TimingSubagentRun }
		| { kind: "tool"; tool: TimingToolCall; subagent?: TimingSubagentRun }
		| { kind: "nested"; parentTool: TimingToolCall; nested: TimingNestedCall; subagent?: TimingSubagentRun }
		| { kind: "subagent"; subagent: TimingSubagentRun }
		| { kind: "compact"; compact: TimingCompaction; subagent?: TimingSubagentRun }
		| { kind: "activity"; activity: TimingActivity };

	const seeds: RowSeed[] = [];
	const emittedSubKeys = new Set<string>();

	const pushSubagentRun = (sub: TimingSubagentRun) => {
		if (emittedSubKeys.has(sub.key)) return;
		emittedSubKeys.add(sub.key);
		seeds.push({ kind: "subagent", subagent: sub });
		const st = sub.turn;
		const pushSubTool = (tool: TimingToolCall) => {
			seeds.push({ kind: "tool", tool, subagent: sub });
			for (const nested of tool.nested) {
				seeds.push({ kind: "nested", parentTool: tool, nested, subagent: sub });
			}
		};
		for (const call of st.calls) {
			seeds.push({ kind: "call", call, subagent: sub });
			for (const tool of st.tools) {
				if (tool.call === call.index) pushSubTool(tool);
			}
		}
		for (const tool of st.tools) {
			if (tool.call === null || !st.calls.some((c) => c.index === tool.call)) {
				pushSubTool(tool);
			}
		}
		for (const compact of st.compactions) {
			seeds.push({ kind: "compact", compact, subagent: sub });
		}
	};

	const pushToolAndNested = (tool: TimingToolCall) => {
		seeds.push({ kind: "tool", tool });
		for (const nested of tool.nested) {
			seeds.push({ kind: "nested", parentTool: tool, nested });
		}
		for (const sub of subRuns) {
			if (sub.parentToolKey === tool.key) pushSubagentRun(sub);
		}
	};

	for (const call of turn.calls) {
		seeds.push({ kind: "call", call });
		for (const tool of turn.tools) {
			if (tool.call === call.index) pushToolAndNested(tool);
		}
	}
	for (const tool of turn.tools) {
		if (tool.call === null || !turn.calls.some((c) => c.index === tool.call)) {
			pushToolAndNested(tool);
		}
	}
	for (const sub of subRuns) {
		if (!emittedSubKeys.has(sub.key)) pushSubagentRun(sub);
	}
	for (const compact of turn.compactions) {
		seeds.push({ kind: "compact", compact });
	}
	for (const activity of turn.activities) {
		seeds.push({ kind: "activity", activity });
	}

	const height = TIMING_HEADER_HEIGHT + seeds.length * TIMING_ROW_HEIGHT;

	const spanSec = tEnd - t0;
	const tickSteps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
	const tickStep = tickSteps.find((s) => s * pxPerSec >= 56) ?? 3600;
	const ticks: ChartTick[] = [];
	let lastTickX = -Infinity;
	for (let elapsed = 0; elapsed <= spanSec + tickStep * 0.25; elapsed += tickStep) {
		const tx = X(t0 + elapsed);
		if (tx > width - 36) break;
		if (tx - lastTickX < 46) continue;
		lastTickX = tx;
		const formatted =
			elapsed === 0
				? "+0 s"
				: tickStep < 0.1
					? `+${elapsed.toFixed(2)} s`
					: tickStep < 1
						? `+${elapsed.toFixed(2).replace(/0$/, "")} s`
						: `+${Math.round(elapsed)} s`;
		ticks.push({ x: r2(tx), label: formatted });
	}

	const rowParts: [number, number][][] = seeds.map(() => []);
	const callRowIdx = new Map<string, number>();
	const toolRowIdx = new Map<string, number>();
	const subRowIdx = new Map<string, number>();

	const scopeCallKey = (scope: string, callIndex: number) => `${scope}:call:${callIndex}`;
	const scopeToolKey = (scope: string, toolKey: string) => `${scope}:tool:${toolKey}`;

	const paintSegments = (
		rowIdx: number,
		xStart: number,
		xRight: number,
		role: ChartBarRole,
		isLive: boolean,
		ownWaitIndices?: readonly number[],
		seg?: "wait" | "stream",
	): ChartBarSegment[] => {
		if (!(xRight > xStart)) return [];
		const out: ChartBarSegment[] = [];
		const emit = (l: number, h: number) => {
			if (!(h > l)) return;
			const rx = r2(l);
			const rw = r2(Math.max(1.5, h - l));
			rowParts[rowIdx]!.push([rx, rx + rw]);
			out.push({ x: rx, width: rw, role, live: isLive, ...(seg ? { seg } : {}) });
		};

		let cursor = xStart;
		if (ownWaitIndices && ownWaitIndices.length > 0) {
			for (const band of bands) {
				if (band.x >= xRight) break;
				if (band.wait !== null && band.wait > 0) {
					for (const gate of band.items) {
						if (!ownWaitIndices.includes(gate.index)) continue;
						const until = gate.resolved ?? (gate.status === "pending" ? now : gate.requested);
						const l = X(gate.requested);
						const h = X(until);
						if (h <= cursor || l >= xRight || h <= l) continue;
						emit(cursor, l);
						cursor = Math.max(cursor, h);
					}
				}
			}
		}
		emit(cursor, xRight);
		return out;
	};

	const bestBarLabelPlacement = (rowIdx: number): { x: number; room: number } => {
		const parts = rowParts[rowIdx]!;
		if (parts.length === 0) return { x: 0, room: 0 };
		const merged: [number, number][] = [];
		for (const [a, b] of parts) {
			const prev = merged.at(-1);
			if (prev && Math.abs(prev[1] - a) <= 0.5) prev[1] = b;
			else merged.push([a, b]);
		}
		const best = merged.reduce((acc, cur) => (cur[1] - cur[0] > acc[1] - acc[0] ? cur : acc));
		return { x: r2(best[0] + 5), room: r2(best[1] - best[0]) };
	};

	const rows: ChartRowLayout[] = seeds.map((seed, idx) => {
		const y = TIMING_HEADER_HEIGHT + idx * TIMING_ROW_HEIGHT;
		const scope = seed.kind !== "activity" && "subagent" in seed && seed.subagent ? seed.subagent.key : "root";

		if (seed.kind === "subagent") {
			const sub = seed.subagent;
			subRowIdx.set(sub.key, idx);
			const sStart = sub.turn.start ?? sub.turn.received ?? t0;
			const sLive = sub.turn.status === "running";
			const sEnd = sLive ? Math.max(sStart, now) : (sub.turn.end ?? sStart);
			const x = X(sStart);
			const right = Math.max(x + 4, X(sEnd));
			const role: ChartBarRole = sub.turn.status === "error" ? "fail" : "subagent";
			const segments = paintSegments(idx, x, right, role, sLive);
			const placement = bestBarLabelPlacement(idx);
			const summarySub = `${sub.turn.calls.length}c · ${sub.turn.tools.length}t`;
			return {
				id: sub.key,
				kind: "subagent",
				y,
				label: `@${sub.name}`,
				sublabel: summarySub,
				durationText: sLive ? "running" : formatDurationSec(sEnd - sStart),
				barLabel: `@${sub.name}`,
				barLabelX: placement.x,
				barLabelRoom: placement.room,
				segments,
				subagent: sub,
			};
		}

		if (seed.kind === "call") {
			const c = seed.call;
			const ownerLive = seed.subagent ? seed.subagent.turn.status === "running" : turn.status === "running";
			callRowIdx.set(scopeCallKey(scope, c.index), idx);
			const cEnd = c.end ?? (ownerLive || c.live ? Math.max(c.start, now) : c.start);
			const x = X(c.start);
			const right = Math.max(x + 3, X(cEnd));
			const segments: ChartBarSegment[] = [];

			if (c.error) {
				segments.push(...paintSegments(idx, x, right, "fail", c.live));
			} else if (c.firstToken !== null && c.firstToken >= c.start && c.firstToken <= cEnd) {
				const split = Math.min(right, Math.max(x + 1.5, X(c.firstToken)));
				segments.push(...paintSegments(idx, x, split, "wait", c.live, undefined, "wait"));
				if (right > split) {
					segments.push(...paintSegments(idx, split, right, "stream", c.live, undefined, "stream"));
				}
			} else {
				segments.push(...paintSegments(idx, x, right, "unknown", c.live));
			}

			const placement = bestBarLabelPlacement(idx);
			return {
				id: `${scope}:${c.key}`,
				kind: "call",
				y,
				label: `Model call ${c.index}`,
				sublabel:
					c.index === 1 && (seed.subagent ? seed.subagent.turn.kind : turn.kind) === "prompt" ? "prompt" : null,
				durationText: c.end !== null ? formatDurationSec(c.end - c.start) : c.live || ownerLive ? "running" : "—",
				barLabel: c.model,
				barLabelX: placement.x,
				barLabelRoom: placement.room,
				segments,
				call: c,
				...(seed.subagent ? { subagent: seed.subagent } : {}),
			};
		}

		if (seed.kind === "tool") {
			const t = seed.tool;
			const ownerLive = seed.subagent ? seed.subagent.turn.status === "running" : turn.status === "running";
			toolRowIdx.set(scopeToolKey(scope, t.key), idx);
			const tFinish = t.end ?? (ownerLive ? Math.max(t.start, now) : t.start);
			const x = X(t.start);
			const right = Math.max(x + 3, X(tFinish));
			const role: ChartBarRole = t.success === false ? "fail" : "tool";
			const waitOffset = seed.subagent ? (subWaitOffsetByKey.get(seed.subagent.key) ?? 0) : 0;
			const mappedWaits = waitOffset > 0 ? t.waits.map((w) => w + waitOffset) : t.waits;
			const segments = paintSegments(idx, x, right, role, t.end === null, mappedWaits);
			const display = formatToolDisplay(t.name);
			const placement = bestBarLabelPlacement(idx);
			return {
				id: `${scope}:tool-${t.key}`,
				kind: "tool",
				y,
				label: display.label,
				sublabel: t.modelUsage?.model ?? null,
				durationText: t.end !== null ? formatDurationSec(t.end - t.start) : ownerLive ? "running" : "—",
				barLabel: display.label,
				barLabelX: placement.x,
				barLabelRoom: placement.room,
				segments,
				tool: t,
				...(seed.subagent ? { subagent: seed.subagent } : {}),
			};
		}

		if (seed.kind === "nested") {
			const n = seed.nested;
			const ownerLive = seed.subagent ? seed.subagent.turn.status === "running" : turn.status === "running";
			const nFinish = n.end ?? (ownerLive && n.status === "running" ? Math.max(n.start, now) : n.start);
			const x = X(n.start);
			const right = Math.max(x + 2.5, X(nFinish));
			const role: ChartBarRole = n.status === "error" ? "fail" : "nested";
			const segments = paintSegments(idx, x, right, role, n.end === null && n.status === "running");
			const display = formatToolDisplay(n.name);
			const placement = bestBarLabelPlacement(idx);
			return {
				id: `${scope}:nested-${n.key}`,
				kind: "nested",
				y,
				label: display.label,
				sublabel: n.modelUsage?.model ?? null,
				durationText:
					n.end !== null ? formatDurationSec(n.end - n.start) : n.status === "running" ? "running" : "—",
				barLabel: display.label,
				barLabelX: placement.x,
				barLabelRoom: placement.room,
				segments,
				parentTool: seed.parentTool,
				nested: n,
				...(seed.subagent ? { subagent: seed.subagent } : {}),
			};
		}

		if (seed.kind === "compact") {
			const c = seed.compact;
			const ownerLive = seed.subagent ? seed.subagent.turn.status === "running" : turn.status === "running";
			const cFinish = c.end ?? (ownerLive ? Math.max(c.start, now) : c.start);
			const segments: ChartBarSegment[] = [];
			let markerX: number | null = null;
			if (c.measured || c.end === null) {
				const x = X(c.start);
				const right = Math.max(x + 3, X(cFinish));
				segments.push(...paintSegments(idx, x, right, c.success ? "compact" : "fail", c.end === null));
			} else {
				markerX = r2(X(c.start));
			}
			const placement = bestBarLabelPlacement(idx);
			return {
				id: `${scope}:${c.key}`,
				kind: "compact",
				y,
				label: "Compaction",
				sublabel: c.trigger,
				durationText: c.end !== null ? (c.measured ? formatDurationSec(c.end - c.start) : "recorded") : "running",
				barLabel: segments.length > 0 ? "compaction" : null,
				barLabelX: placement.x,
				barLabelRoom: placement.room,
				segments,
				markerX,
				compact: c,
				...(seed.subagent ? { subagent: seed.subagent } : {}),
			};
		}

		const a = seed.activity;
		const segments: ChartBarSegment[] = [];
		let markerX: number | null = null;
		if (a.at !== null && Number.isFinite(a.at)) {
			markerX = r2(X(a.at));
			if (a.durationMs !== null && a.durationMs > 0) {
				const x0 = X(a.at - a.durationMs / 1000);
				segments.push(...paintSegments(idx, x0, Math.max(x0 + 2.5, markerX), "compact", false));
			}
		}
		return {
			id: a.key,
			kind: "activity",
			y,
			label: a.label,
			sublabel: null,
			durationText: a.durationMs !== null ? formatDurationSec(a.durationMs / 1000) : "—",
			segments,
			markerX,
			activity: a,
		};
	});

	// Build request & return dependency arrows for root calls/tools, launching tool -> subagent, and subagent calls/tools.
	const arrows: ChartDependencyArrow[] = [];
	const rowMidY = (idx: number) => TIMING_HEADER_HEIGHT + idx * TIMING_ROW_HEIGHT + TIMING_ROW_HEIGHT / 2;

	const emitScopeArrows = (
		scope: string,
		calls: readonly TimingModelCall[],
		tools: readonly TimingToolCall[],
		sub?: TimingSubagentRun,
	) => {
		for (const tool of tools) {
			const tIdx = toolRowIdx.get(scopeToolKey(scope, tool.key));
			if (tIdx === undefined || rowParts[tIdx]!.length === 0) continue;

			if (tool.call !== null && tool.requested !== null) {
				const cIdx = callRowIdx.get(scopeCallKey(scope, tool.call));
				const callObj = calls.find((c) => c.index === tool.call);
				if (cIdx !== undefined && callObj !== undefined && rowParts[cIdx]!.length > 0) {
					const x1 = rowParts[cIdx]!.at(-1)![1];
					const x2 = rowParts[tIdx]![0]![0];
					const minRow = Math.min(cIdx, tIdx);
					const maxRow = Math.max(cIdx, tIdx);
					const obstacles = rowParts.slice(minRow + 1, maxRow).flat();
					arrows.push({
						key: `${scope}:req-${callObj.index}-${tool.key}`,
						kind: "request",
						path: routeDependencyArrow({
							x1,
							y1: rowMidY(cIdx),
							x2,
							y2: rowMidY(tIdx),
							rowHeight: TIMING_ROW_HEIGHT,
							svgWidth: width,
							obstacles,
						}),
						call: callObj,
						tool,
						...(sub ? { subagent: sub } : {}),
					});
				}
			}

			if (tool.returnsTo !== null && tool.end !== null) {
				const nextIdx = callRowIdx.get(scopeCallKey(scope, tool.returnsTo));
				const nextCall = calls.find((c) => c.index === tool.returnsTo);
				if (nextIdx !== undefined && nextCall !== undefined && rowParts[nextIdx]!.length > 0) {
					const x1 = rowParts[tIdx]!.at(-1)![1];
					const x2 = rowParts[nextIdx]![0]![0];
					const minRow = Math.min(tIdx, nextIdx);
					const maxRow = Math.max(tIdx, nextIdx);
					const obstacles = rowParts.slice(minRow + 1, maxRow).flat();
					arrows.push({
						key: `${scope}:ret-${tool.key}-${nextCall.index}`,
						kind: "return",
						path: routeDependencyArrow({
							x1,
							y1: rowMidY(tIdx),
							x2,
							y2: rowMidY(nextIdx),
							rowHeight: TIMING_ROW_HEIGHT,
							svgWidth: width,
							obstacles,
						}),
						call: nextCall,
						tool,
						...(sub ? { subagent: sub } : {}),
					});
				}
			}
		}
	};

	emitScopeArrows("root", turn.calls, turn.tools);
	for (const sub of subRuns) {
		if (sub.parentToolKey !== null) {
			const pIdx = toolRowIdx.get(scopeToolKey("root", sub.parentToolKey));
			const sIdx = subRowIdx.get(sub.key);
			const parentTool = turn.tools.find((tl) => tl.key === sub.parentToolKey);
			if (pIdx !== undefined && sIdx !== undefined && rowParts[pIdx]!.length > 0 && rowParts[sIdx]!.length > 0) {
				const x1 = rowParts[pIdx]![0]![0];
				const x2 = rowParts[sIdx]![0]![0];
				const minRow = Math.min(pIdx, sIdx);
				const maxRow = Math.max(pIdx, sIdx);
				const obstacles = rowParts.slice(minRow + 1, maxRow).flat();
				arrows.push({
					key: `spawn-${sub.parentToolKey}-${sub.key}`,
					kind: "request",
					path: routeDependencyArrow({
						x1,
						y1: rowMidY(pIdx),
						x2,
						y2: rowMidY(sIdx),
						rowHeight: TIMING_ROW_HEIGHT,
						svgWidth: width,
						obstacles,
					}),
					...(parentTool ? { tool: parentTool } : {}),
					subagent: sub,
				});
			}
		}
		emitScopeArrows(sub.key, sub.turn.calls, sub.turn.tools, sub);
	}

	return {
		width,
		height,
		pxPerSec,
		t0,
		tEnd,
		live,
		ticks,
		bands,
		rows,
		arrows,
	};
}

// --- Durable Entry + Live State -> `TimingTurn[]` Builder ---

export type RawStepEntry = {
	readonly id: number;
	readonly kind: string;
	readonly messages: readonly RawStepMessage[];
};

export type RawStepMessage =
	| {
			readonly role: "user";
			readonly timestamp: number;
			readonly text: string;
	  }
	| {
			readonly role: "system";
			readonly timestamp: number;
			readonly sectionsChanged: readonly string[];
			readonly sectionsRemoved: readonly string[];
			readonly toolsAdded: readonly string[];
			readonly toolsRemoved: readonly string[];
	  }
	| {
			readonly role: "assistant";
			readonly timestamp: number;
			readonly durationMs: number | null;
			readonly provider: string;
			readonly model: string;
			readonly responseModel: string | null;
			readonly api: string;
			readonly thinkingLevel: string | null;
			readonly stopReason: string;
			readonly errorMessage: string | null;
			readonly usage: TimingTokenUsage;
			readonly textChars: number;
			readonly thinkingChars: number;
			readonly calls: readonly { readonly id: string; readonly name: string; readonly argBytes: number }[];
	  }
	| {
			readonly role: "toolResult";
			readonly timestamp: number;
			readonly durationMs: number | null;
			readonly toolCallId: string;
			readonly toolName: string;
			readonly isError: boolean;
			readonly chars: number;
			readonly images: number;
			readonly toolUsage: TimingToolModelUsage | null;
			readonly nested: readonly {
				readonly name: string;
				readonly args: string | null;
				readonly status: "ok" | "error" | "unfinished";
				readonly durationMs: number | null;
				readonly error: string | null;
			}[];
			readonly nestedComplete: boolean;
	  };

export type LiveTimingSnapshot = {
	readonly busy: boolean;
	readonly runFailure: { readonly reason: string; readonly detail?: string } | null;
	readonly generation: {
		readonly attempt: number;
		readonly partial: {
			readonly timestamp: number;
			readonly provider: string;
			readonly model: string;
			readonly responseModel: string | null;
			readonly api: string;
			readonly thinkingLevel: string | null;
			readonly textChars: number;
			readonly thinkingChars: number;
			readonly calls: readonly { readonly id: string; readonly name: string; readonly argBytes: number }[];
			readonly usage: TimingTokenUsage;
		} | null;
		readonly retry: { readonly from: number; readonly at: number; readonly error: string } | null;
	} | null;
	readonly tools: readonly {
		readonly callId: string;
		readonly name: string;
		readonly status: "pending" | "running" | "sleeping" | "waiting" | "done";
	}[];
	readonly nestedTools: readonly {
		readonly callId: string;
		readonly parentCallId: string;
		readonly name: string;
		readonly status: "pending" | "running" | "sleeping" | "waiting" | "done";
		readonly argsPreview: string | null;
		readonly durationMs: number | null;
		readonly isError: boolean;
		readonly error: string | null;
	}[];
	readonly compactions: readonly {
		readonly taskId: string;
		readonly trigger: string;
	}[];
};

type MutableTurn = {
	id: string;
	entry: number | null;
	kind: "prompt" | "compact";
	prompt: string | null;
	senderConversation: string | null;
	received: number | null;
	calls: TimingModelCall[];
	tools: TimingToolCall[];
	compactions: TimingCompaction[];
	activities: TimingActivity[];
	waits: TimingWaitGate[];
	notes: Set<string>;
	pendingCalls: Map<
		string,
		{
			callIndex: number;
			requestedSec: number;
			name: string;
			argBytes: number;
		}
	>;
};

export function emptyRecordedTimingState(): RecordedTimingState {
	return {
		models: {},
		tools: {},
		nestedByParent: {},
		compactions: [],
		waits: [],
	};
}

function makeMutableTurn(params: {
	id: string;
	entry: number | null;
	kind: "prompt" | "compact";
	prompt: string | null;
	senderConversation?: string | null;
	received: number | null;
}): MutableTurn {
	return {
		...params,
		senderConversation: params.senderConversation ?? null,
		calls: [],
		tools: [],
		compactions: [],
		activities: [],
		waits: [],
		notes: new Set(),
		pendingCalls: new Map(),
	};
}

function buildNestedCallsForTool(
	parentCallId: string,
	parentStartSec: number,
	storedNested: Extract<RawStepMessage, { role: "toolResult" }>["nested"],
	recorded: readonly RecordedToolObservation[] | undefined,
): TimingNestedCall[] {
	if (recorded && recorded.length > 0) {
		return recorded.map((obs, idx) => {
			const display = formatToolDisplay(obs.name);
			return {
				key: `${parentCallId}:obs:${idx}:${obs.callId}`,
				name: obs.name,
				server: display.server,
				start: obs.startMs / 1000,
				end: obs.endMs !== undefined ? obs.endMs / 1000 : null,
				estimatedPlacement: false,
				status: obs.endMs === undefined ? "running" : obs.isError ? "error" : "ok",
				argsPreview: obs.argsPreview ?? null,
				error: null,
				modelUsage:
					obs.usage !== undefined
						? {
								provider: obs.modelProvider ?? null,
								model: obs.modelId ?? null,
								usage: obs.usage,
							}
						: null,
			};
		});
	}

	let cursor = parentStartSec;
	return storedNested.map((n, idx) => {
		const durSec = n.durationMs !== null ? Math.max(0, n.durationMs / 1000) : 0;
		const start = cursor;
		const end = n.durationMs !== null ? start + durSec : null;
		cursor = end ?? start;
		const display = formatToolDisplay(n.name);
		return {
			key: `${parentCallId}:seq:${idx}`,
			name: n.name,
			server: display.server,
			start,
			end,
			estimatedPlacement: true,
			status: n.status,
			argsPreview: n.args,
			error: n.error,
			modelUsage: null,
		};
	});
}

/**
 * Converts committed Durable entries + live `RecordedTimingState` + optional `LiveTimingSnapshot`
 * into chronologically ordered `TimingTurn[]` (oldest first).
 */
export function buildTimingTurns(options: {
	readonly entries: readonly RawStepEntry[];
	readonly recorded: RecordedTimingState;
	readonly liveSnapshot: LiveTimingSnapshot | null;
	readonly resolveProviderLabel?: (providerId: string) => string;
}): TimingTurn[] {
	const { entries, recorded, liveSnapshot } = options;
	const providerLabel = options.resolveProviderLabel ?? ((id: string) => id);

	const turns: MutableTurn[] = [];
	const usedCompactionTasks = new Set<string>();

	const ensureCurrentTurn = (fallbackEntry: number, atSec: number | null): MutableTurn => {
		const existing = turns.at(-1);
		if (existing !== undefined) return existing;
		const created = makeMutableTurn({
			id: `turn-pre-${fallbackEntry}`,
			entry: null,
			kind: "prompt",
			prompt: null,
			received: atSec,
		});
		turns.push(created);
		return created;
	};

	for (const entry of entries) {
		if (entry.kind === COMPACTION_ENTRY_KIND) {
			const atMs = entry.messages[0]?.timestamp ?? null;
			const atSec = atMs !== null ? atMs / 1000 : null;
			const matchedObs =
				atMs !== null
					? [...recorded.compactions]
							.reverse()
							.find(
								(c) =>
									!usedCompactionTasks.has(c.taskId) &&
									c.startMs <= atMs + 1_000 &&
									atMs - c.startMs <= 600_000,
							)
					: undefined;
			if (matchedObs) usedCompactionTasks.add(matchedObs.taskId);

			let target = turns.at(-1);
			if (!target) {
				target = makeMutableTurn({
					id: `compact-${entry.id}`,
					entry: entry.id,
					kind: "compact",
					prompt: null,
					received: matchedObs ? matchedObs.startMs / 1000 : atSec,
				});
				turns.push(target);
			}

			if (atSec !== null) {
				target.compactions.push({
					key: `compact-${entry.id}`,
					start: matchedObs ? matchedObs.startMs / 1000 : atSec,
					end: atSec,
					measured: matchedObs !== undefined,
					trigger: matchedObs?.trigger ?? null,
					success: true,
				});
			}
			continue;
		}

		if (entry.kind === RESET_ENTRY_KIND) {
			const atMs = entry.messages[0]?.timestamp ?? null;
			const turn = ensureCurrentTurn(entry.id, atMs !== null ? atMs / 1000 : null);
			turn.activities.push({
				key: `reset-${entry.id}`,
				kind: "reset",
				label: "Context reset",
				detail: "Started a fresh model context window",
				at: atMs !== null ? atMs / 1000 : null,
				durationMs: null,
			});
		}

		for (let mIdx = 0; mIdx < entry.messages.length; mIdx++) {
			const msg = entry.messages[mIdx]!;
			if (msg.role === "user") {
				if (entry.kind === RESET_ENTRY_KIND) continue;
				const turn = makeMutableTurn({
					id: `turn-${entry.id}-${mIdx}`,
					entry: entry.id,
					kind: "prompt",
					prompt: formatPromptExcerpt(msg.text),
					senderConversation: extractSenderConversation(msg.text),
					received: msg.timestamp / 1000,
				});
				turns.push(turn);
				continue;
			}

			if (msg.role === "system") {
				const turn = ensureCurrentTurn(entry.id, msg.timestamp / 1000);
				const parts: string[] = [];
				if (msg.sectionsChanged.length > 0) parts.push(`${msg.sectionsChanged.length} section(s)`);
				if (msg.toolsAdded.length > 0) parts.push(`+${msg.toolsAdded.length} tool(s)`);
				if (msg.toolsRemoved.length > 0) parts.push(`-${msg.toolsRemoved.length} tool(s)`);
				if (parts.length > 0 || turn.calls.length > 0) {
					turn.activities.push({
						key: `sys-${entry.id}-${mIdx}`,
						kind: "prompt",
						label: parts.length > 0 ? `Prompt updated · ${parts.join(", ")}` : "System prompt initialized",
						detail:
							[
								msg.sectionsChanged.length > 0 ? `Sections: ${msg.sectionsChanged.join(", ")}` : "",
								msg.toolsAdded.length > 0 ? `Added tools: ${msg.toolsAdded.join(", ")}` : "",
								msg.toolsRemoved.length > 0 ? `Removed tools: ${msg.toolsRemoved.join(", ")}` : "",
							]
								.filter(Boolean)
								.join(" · ") || null,
						at: msg.timestamp / 1000,
						durationMs: null,
					});
				}
				continue;
			}

			if (msg.role === "assistant") {
				const turn = ensureCurrentTurn(entry.id, msg.timestamp / 1000);
				const callIndex = turn.calls.length + 1;
				const obs = recorded.models[String(msg.timestamp)];
				const startSec = msg.timestamp / 1000;
				const endSec =
					msg.durationMs !== null
						? (msg.timestamp + msg.durationMs) / 1000
						: obs?.responseEndMs !== undefined
							? obs.responseEndMs / 1000
							: startSec;
				const firstTokenSec =
					obs?.firstTokenMs !== undefined && obs.firstTokenMs >= msg.timestamp
						? Math.min(endSec, obs.firstTokenMs / 1000)
						: null;
				const isError = msg.stopReason === "error" || msg.errorMessage !== null;

				for (const tc of msg.calls) {
					turn.pendingCalls.set(tc.id, {
						callIndex,
						requestedSec: endSec,
						name: tc.name,
						argBytes: tc.argBytes,
					});
				}

				turn.calls.push({
					index: callIndex,
					key: `call-${entry.id}-${mIdx}`,
					entry: entry.id,
					start: startSec,
					end: endSec,
					firstToken: firstTokenSec,
					placed: msg.durationMs === null && obs?.responseEndMs === undefined,
					live: false,
					error: isError,
					provider: providerLabel(msg.provider),
					model: msg.model,
					responseModel: msg.responseModel,
					api: msg.api,
					thinkingLevel: msg.thinkingLevel,
					stopReason: msg.stopReason,
					errorMessage: msg.errorMessage,
					requestBytes: obs?.requestBytes ?? null,
					toolRequests: msg.calls.length,
					textChars: msg.textChars,
					thinkingChars: msg.thinkingChars,
					usage: msg.usage,
				});
				if (msg.durationMs === null && obs?.responseEndMs === undefined) {
					turn.notes.add("One or more legacy model calls lacked durationMs and were anchored at timestamp.");
				}
				continue;
			}

			if (msg.role === "toolResult") {
				const obs = recorded.tools[msg.toolCallId];
				const endMs = obs?.endMs ?? msg.timestamp;
				const startMs =
					obs?.startMs ?? (msg.durationMs !== null ? Math.max(0, msg.timestamp - msg.durationMs) : endMs);
				const startSec = startMs / 1000;
				const endSec = Math.max(startSec, endMs / 1000);

				let ownerTurn = [...turns].reverse().find((t) => t.pendingCalls.has(msg.toolCallId));
				if (!ownerTurn) ownerTurn = ensureCurrentTurn(entry.id, startSec);
				const origin = ownerTurn.pendingCalls.get(msg.toolCallId);
				ownerTurn.pendingCalls.delete(msg.toolCallId);

				const display = formatToolDisplay(msg.toolName);
				const nestedObs = recorded.nestedByParent[msg.toolCallId];
				const nested = buildNestedCallsForTool(msg.toolCallId, startSec, msg.nested, nestedObs);

				const modelUsage: TimingToolModelUsage | null =
					msg.toolUsage ??
					(obs?.usage !== undefined
						? {
								provider: obs.modelProvider ? providerLabel(obs.modelProvider) : null,
								model: obs.modelId ?? null,
								usage: obs.usage,
							}
						: null);

				ownerTurn.tools.push({
					key: msg.toolCallId,
					name: msg.toolName,
					server: display.server,
					call: origin?.callIndex ?? null,
					returnsTo: null,
					requested: origin?.requestedSec ?? null,
					start: startSec,
					end: endSec,
					success: !msg.isError,
					argumentBytes: origin?.argBytes ?? null,
					resultChars: msg.chars,
					resultImages: msg.images,
					modelUsage,
					waits: [],
					nested,
					nestedComplete: msg.nestedComplete,
				});
			}
		}
	}

	if (liveSnapshot && (liveSnapshot.busy || liveSnapshot.compactions.length > 0)) {
		const activeTurn =
			turns.at(-1) ??
			(() => {
				const t = makeMutableTurn({
					id: "turn-live",
					entry: null,
					kind: liveSnapshot.compactions.length > 0 && !liveSnapshot.busy ? "compact" : "prompt",
					prompt: null,
					received: Date.now() / 1000,
				});
				turns.push(t);
				return t;
			})();

		if (liveSnapshot.generation?.partial) {
			const p = liveSnapshot.generation.partial;
			const alreadyCommitted = activeTurn.calls.some((c) => Math.abs(c.start * 1000 - p.timestamp) < 2);
			if (!alreadyCommitted) {
				const obs = recorded.models[String(p.timestamp)];
				const startSec = p.timestamp / 1000;
				const firstTokenSec =
					obs?.firstTokenMs !== undefined && obs.firstTokenMs >= p.timestamp ? obs.firstTokenMs / 1000 : null;
				activeTurn.calls.push({
					index: activeTurn.calls.length + 1,
					key: `call-live-${p.timestamp}`,
					entry: null,
					start: startSec,
					end: null,
					firstToken: firstTokenSec,
					placed: false,
					live: true,
					error: false,
					provider: providerLabel(p.provider),
					model: p.model,
					responseModel: p.responseModel,
					api: p.api,
					thinkingLevel: p.thinkingLevel,
					stopReason: "pending",
					errorMessage: null,
					requestBytes: obs?.requestBytes ?? null,
					toolRequests: p.calls.length,
					textChars: p.textChars,
					thinkingChars: p.thinkingChars,
					usage: p.usage,
				});
			}
		}

		if (liveSnapshot.generation?.retry) {
			const r = liveSnapshot.generation.retry;
			activeTurn.activities.push({
				key: `retry-${r.from}`,
				kind: "retry",
				label: `Retry backoff · attempt ${liveSnapshot.generation.attempt}`,
				detail: r.error,
				at: r.at / 1000,
				durationMs: Math.max(0, r.at - r.from),
			});
		}

		const completedToolKeys = new Set(activeTurn.tools.map((t) => t.key));
		for (const slot of liveSnapshot.tools) {
			if (slot.status === "done" || completedToolKeys.has(slot.callId)) continue;
			const origin = activeTurn.pendingCalls.get(slot.callId);
			const obs = recorded.tools[slot.callId];
			const startSec = obs ? obs.startMs / 1000 : (origin?.requestedSec ?? Date.now() / 1000);
			const display = formatToolDisplay(slot.name);

			const liveNestedFromSlots: TimingNestedCall[] = liveSnapshot.nestedTools
				.filter((n) => n.parentCallId === slot.callId)
				.map((n, idx) => {
					const nObs = (recorded.nestedByParent[slot.callId] ?? []).find((o) => o.callId === n.callId);
					const nStart = nObs ? nObs.startMs / 1000 : startSec;
					const nEnd =
						nObs?.endMs !== undefined
							? nObs.endMs / 1000
							: n.durationMs !== null
								? nStart + n.durationMs / 1000
								: null;
					const nDisp = formatToolDisplay(n.name);
					return {
						key: `${slot.callId}:live:${idx}:${n.callId}`,
						name: n.name,
						server: nDisp.server,
						start: nStart,
						end: n.status === "done" ? (nEnd ?? nStart) : null,
						estimatedPlacement: nObs === undefined,
						status: n.status === "done" ? (n.isError ? "error" : "ok") : "running",
						argsPreview: n.argsPreview,
						error: n.error,
						modelUsage: null,
					};
				});

			completedToolKeys.add(slot.callId);
			activeTurn.tools.push({
				key: slot.callId,
				name: slot.name,
				server: display.server,
				call: origin?.callIndex ?? null,
				returnsTo: null,
				requested: origin?.requestedSec ?? null,
				start: startSec,
				end: null,
				success: null,
				argumentBytes: origin?.argBytes ?? null,
				resultChars: null,
				resultImages: 0,
				modelUsage: null,
				waits: [],
				nested: liveNestedFromSlots,
				nestedComplete: true,
			});
		}

		for (const [callId, pending] of activeTurn.pendingCalls) {
			if (completedToolKeys.has(callId)) continue;
			const obs = recorded.tools[callId];
			const display = formatToolDisplay(pending.name);
			activeTurn.tools.push({
				key: callId,
				name: pending.name,
				server: display.server,
				call: pending.callIndex,
				returnsTo: null,
				requested: pending.requestedSec,
				start: obs ? obs.startMs / 1000 : pending.requestedSec,
				end: null,
				success: null,
				argumentBytes: pending.argBytes,
				resultChars: null,
				resultImages: 0,
				modelUsage: null,
				waits: [],
				nested: [],
				nestedComplete: true,
			});
		}

		for (const comp of liveSnapshot.compactions) {
			const obs = recorded.compactions.find((c) => c.taskId === comp.taskId);
			activeTurn.compactions.push({
				key: `compact-live-${comp.taskId}`,
				start: obs ? obs.startMs / 1000 : Date.now() / 1000,
				end: null,
				measured: true,
				trigger: comp.trigger,
				success: true,
			});
		}
	}

	return turns.map((turn, idx): TimingTurn => {
		const isLastTurn = idx === turns.length - 1;
		const isLiveTurn = Boolean(isLastTurn && liveSnapshot?.busy);

		const turnToolIds = new Set(turn.tools.map((t) => t.key));
		const toolWaitMap = new Map<string, number[]>();
		for (const w of recorded.waits) {
			const durMs = (w.endMs ?? Date.now()) - w.startMs;
			if (durMs < 750) continue;
			if (w.callId && turnToolIds.has(w.callId)) {
				const gateIndex = turn.waits.length;
				turn.waits.push({
					index: gateIndex,
					kind: w.kind,
					label: w.label,
					requested: w.startMs / 1000,
					resolved: w.endMs !== undefined ? w.endMs / 1000 : null,
					status: w.endMs !== undefined ? "resolved" : "pending",
				});
				const arr = toolWaitMap.get(w.callId) ?? [];
				arr.push(gateIndex);
				toolWaitMap.set(w.callId, arr);
			}
		}

		const finalizedTools: TimingToolCall[] = turn.tools.map((t) => {
			let returnsTo: number | null = null;
			if (t.end !== null) {
				const nextCall =
					turn.calls.find((c) => c.index > (t.call ?? 0) && c.start >= t.end! - 0.05) ??
					(t.call !== null ? turn.calls.find((c) => c.index > t.call!) : undefined);
				returnsTo = nextCall ? nextCall.index : null;
			}
			const waits = toolWaitMap.get(t.key) ?? t.waits;
			return { ...t, returnsTo, waits };
		});

		const startCandidates: number[] = [];
		if (turn.received !== null) startCandidates.push(turn.received);
		for (const c of turn.calls) startCandidates.push(c.start);
		for (const t of finalizedTools) startCandidates.push(t.start);
		for (const c of turn.compactions) startCandidates.push(c.start);
		for (const a of turn.activities) {
			if (a.at !== null) startCandidates.push(a.at - (a.durationMs ?? 0) / 1000);
		}

		const endCandidates: number[] = [];
		for (const c of turn.calls) if (c.end !== null) endCandidates.push(c.end);
		for (const t of finalizedTools) if (t.end !== null) endCandidates.push(t.end);
		for (const c of turn.compactions) if (c.end !== null) endCandidates.push(c.end);
		for (const a of turn.activities) if (a.at !== null) endCandidates.push(a.at);

		const start = startCandidates.length > 0 ? Math.min(...startCandidates) : null;
		const end = endCandidates.length > 0 ? Math.max(...endCandidates) : start;

		let status: TimingTurnStatus = "done";
		let statusDetail: string | null = null;
		if (isLiveTurn) {
			status = "running";
		} else if (isLastTurn && liveSnapshot?.runFailure) {
			status = liveSnapshot.runFailure.reason === "aborted" ? "aborted" : "unanswered";
			statusDetail = liveSnapshot.runFailure.detail ?? liveSnapshot.runFailure.reason;
		} else {
			const lastCall = turn.calls.at(-1);
			if (lastCall?.stopReason === "aborted") status = "aborted";
			else if (lastCall?.error) {
				status = "error";
				statusDetail = lastCall.errorMessage;
			} else if (turn.pendingCalls.size > 0) {
				status = "unanswered";
			}
		}

		return {
			id: turn.id,
			number: idx + 1,
			entry: turn.entry,
			kind: turn.kind,
			status,
			statusDetail,
			prompt: turn.prompt,
			...(turn.senderConversation ? { senderConversation: turn.senderConversation } : {}),
			received: turn.received,
			start,
			end,
			calls: turn.calls,
			tools: finalizedTools,
			compactions: turn.compactions,
			activities: turn.activities,
			waits: turn.waits,
			notes: [...turn.notes],
		};
	});
}
