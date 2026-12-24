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
export const TIMING_DEFAULT_MAX_ROWS = 24;
export const TIMING_ELISION_HEAD_ROWS = 10;
export const TIMING_ELISION_TAIL_ROWS = 10;
export const TIMING_ELISION_EXPAND_STEP = 20;
export const TIMING_MAX_CHART_TICKS = 64;
export const TIMING_MAX_SVG_WIDTH = 32_768;

const USER_ENTRY_KIND = "pi.user";
const HARNESS_INPUT_ENTRY_KIND = "pi.harness.input";
const COMPACTION_ENTRY_KIND = "pi.compaction";
const RESET_ENTRY_KIND = "pi.reset";
const SENDER_RE = /^<sender ([^>]*?)\/>\s*/;
const SENDER_NAME_ATTR_RE = /\bname="([^"]*)"/;
const SENDER_CONV_ATTR_RE = /\bkind="conversation"\s+conversation="([^"]*)"/;
const MCP_TOOL_RE = /^mcp__([a-zA-Z0-9_-]+)__(.+)$/;
const SECRET_KEY_RE = /(?:token|secret|password|passwd|authorization|api[_-]?key|cookie|credential)/i;
const INLINE_SECRET_RE = /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,})\b/g;
const CODEMODE_TOOL_CALL_RE = /\btools\.([a-zA-Z0-9_]+)\s*\(/g;
const PRIORITY_ARG_KEYS = [
	"command",
	"path",
	"file",
	"query",
	"url",
	"action",
	"operation",
	"name",
	"title",
	"id",
	"session",
	"conversation",
	"prompt",
	"text",
] as const;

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

type ChartLaunchSource = {
	readonly call: TimingModelCall;
	readonly tool: TimingToolCall;
	readonly nested?: TimingNestedCall;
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
			readonly argHint: string | null;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barFallbackLabel: string | null;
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
			readonly argHint: string | null;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string | null;
			readonly barFallbackLabel: string | null;
			readonly barLabelX: number;
			readonly barLabelRoom: number;
			readonly segments: readonly ChartBarSegment[];
			readonly parentTool: TimingToolCall;
			readonly nested: TimingNestedCall;
			readonly subagent?: TimingSubagentRun;
	  }
	| {
			readonly id: string;
			readonly kind: "elision";
			readonly y: number;
			readonly label: string;
			readonly sublabel: string | null;
			readonly durationText: string;
			readonly barLabel: string;
			readonly segments: readonly ChartBarSegment[];
			readonly hiddenCount: number;
			readonly hiddenCalls: number;
			readonly hiddenTools: number;
			readonly hiddenSubagents: number;
			readonly expandStep: number;
			readonly spanStart: number | null;
			readonly spanEnd: number | null;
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
			readonly launch?: ChartLaunchSource;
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
			readonly subagent?: TimingSubagentRun;
	  };

export type ChartDependencyArrow = {
	readonly key: string;
	readonly path: string;
	readonly call: TimingModelCall;
	readonly tool: TimingToolCall;
} & (
	| { readonly kind: "request" | "return"; readonly subagent?: TimingSubagentRun }
	| { readonly kind: "launch"; readonly subagent: TimingSubagentRun; readonly nested?: TimingNestedCall }
);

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
	readonly totalRowCount: number;
	readonly elidedRowCount: number;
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
	if (rawName.startsWith("rcarmo__")) {
		const parts = rawName.slice("rcarmo__".length).split("__");
		if (parts.length >= 2) {
			return { label: `${parts[0]}.${parts.slice(1).join(".")}`, server: null };
		}
	}
	return { label: rawName, server: null };
}

function truncateClean(text: string, maxChars: number): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return "";
	return clean.length <= maxChars ? clean : `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function scrubSecretText(text: string): string {
	return text.replace(INLINE_SECRET_RE, "[redacted]");
}

function scrubSecretValue(value: unknown, depth = 0): unknown {
	if (value === null || value === undefined) return value;
	if (typeof value === "string") return scrubSecretText(value);
	if (typeof value !== "object") return value;
	if (depth >= 3) return "[…]";
	if (Array.isArray(value)) return value.slice(0, 8).map((item) => scrubSecretValue(item, depth + 1));
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 12)) {
		out[k] = SECRET_KEY_RE.test(k) ? "[redacted]" : scrubSecretValue(v, depth + 1);
	}
	return out;
}

function parseArgsObject(rawArgs: unknown): Record<string, unknown> | null {
	if (rawArgs === null || rawArgs === undefined) return null;
	if (typeof rawArgs === "string") {
		const trimmed = rawArgs.trim();
		if (!trimmed) return null;
		if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
			try {
				const parsed = JSON.parse(trimmed) as unknown;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					return parsed as Record<string, unknown>;
				}
			} catch {
				return null;
			}
		}
		return null;
	}
	if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
		return rawArgs as Record<string, unknown>;
	}
	return null;
}

function subagentToolAction(name: string): "spawn" | "send" | null {
	if (name === "pi__subagents__tools__spawn") return "spawn";
	if (name === "pi__subagents__tools__send") return "send";
	return null;
}

/** Keeps the destination separately from truncated argument previews. */
export function readSubagentToolTarget(toolName: string, args: unknown): string | undefined {
	const action = subagentToolAction(toolName);
	if (action === null) return undefined;
	const target = parseArgsObject(args)?.[action === "spawn" ? "name" : "to"];
	return typeof target === "string" && target.length > 0 && target.length <= 200 && scrubSecretText(target) === target
		? target
		: undefined;
}

/**
 * Produces a concise single-line argument summary for waterfall labels and bars (e.g. `git status -sb`,
 * `plugins/powertoys/timing.ts:200`, `rcarmo.plan.patch`, or `query="waterfall"`), scrubbing secret-like keys.
 */
export function summarizeToolArgs(toolName: string, rawArgs: unknown, maxChars = 72): string | null {
	if (rawArgs === null || rawArgs === undefined) return null;
	const parsed = parseArgsObject(rawArgs);
	if (parsed !== null) {
		const scrubbed = scrubSecretValue(parsed) as Record<string, unknown>;
		if (typeof scrubbed.command === "string" && scrubbed.command.trim()) {
			return truncateClean(scrubbed.command, maxChars) || null;
		}
		if (toolName === "codemode" && typeof scrubbed.code === "string" && scrubbed.code.trim()) {
			const stripped = scrubbed.code.replace(/^\s*\/\/\s*@options[^\n]*\n?/, "").trim();
			const called: string[] = [];
			for (const m of stripped.matchAll(CODEMODE_TOOL_CALL_RE)) {
				const disp = formatToolDisplay(m[1]!).label;
				if (!called.includes(disp)) called.push(disp);
				if (called.length >= 3) break;
			}
			if (called.length > 0) {
				return truncateClean(called.join(", "), maxChars) || null;
			}
			return truncateClean(stripped, maxChars) || null;
		}
		if (typeof scrubbed.path === "string" && scrubbed.path.trim()) {
			const lineSuffix =
				typeof scrubbed.offset === "number" && Number.isFinite(scrubbed.offset) ? `:${scrubbed.offset}` : "";
			const editsCount =
				Array.isArray(scrubbed.edits) && scrubbed.edits.length > 0 ? ` (${scrubbed.edits.length} edits)` : "";
			return truncateClean(`${scrubbed.path.trim()}${lineSuffix}${editsCount}`, maxChars) || null;
		}

		const picked: string[] = [];
		for (const key of PRIORITY_ARG_KEYS) {
			if (!(key in scrubbed)) continue;
			const val = scrubbed[key];
			if (val === undefined || val === null || val === "") continue;
			if (typeof val === "string") {
				picked.push(picked.length === 0 ? val : `${key}=${val}`);
			} else if (typeof val === "number" || typeof val === "boolean") {
				picked.push(`${key}=${String(val)}`);
			}
			if (picked.length >= 2) break;
		}
		if (picked.length > 0) {
			return truncateClean(picked.join(" · "), maxChars) || null;
		}

		const entries = Object.entries(scrubbed).filter(([, v]) => v !== undefined && v !== null && v !== "");
		if (entries.length === 0) return null;
		const compact = entries
			.slice(0, 3)
			.map(([k, v]) => {
				if (typeof v === "string") return `${k}=${truncateClean(v, 36)}`;
				if (typeof v === "number" || typeof v === "boolean") return `${k}=${String(v)}`;
				if (Array.isArray(v)) return `${k}=[${v.length}]`;
				return `${k}={…}`;
			})
			.join(", ");
		return truncateClean(compact, maxChars) || null;
	}

	if (typeof rawArgs === "string") {
		const clean = truncateClean(scrubSecretText(rawArgs), maxChars);
		return clean && clean !== "{}" ? clean : null;
	}
	return null;
}

/**
 * Produces a scrubbed, truncated argument preview block (up to `maxChars`, default `220`) for hover tooltips.
 */
export function formatToolArgsPreview(rawArgs: unknown, maxChars = 220): string | null {
	if (rawArgs === null || rawArgs === undefined) return null;
	const parsed = parseArgsObject(rawArgs);
	if (parsed !== null) {
		const scrubbed = scrubSecretValue(parsed) as Record<string, unknown>;
		if (Object.keys(scrubbed).length === 0) return null;
		if (typeof scrubbed.command === "string" && Object.keys(scrubbed).length <= 2) {
			const timeoutSuffix = typeof scrubbed.timeout === "number" ? `  # timeout=${scrubbed.timeout}s` : "";
			const text = `${scrubbed.command.trim()}${timeoutSuffix}`;
			return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
		}
		if (typeof scrubbed.code === "string") {
			const code = scrubbed.code.trim();
			return code.length <= maxChars ? code : `${code.slice(0, maxChars - 1)}…`;
		}
		try {
			const json = JSON.stringify(scrubbed);
			if (!json || json === "{}") return null;
			return json.length <= maxChars ? json : `${json.slice(0, maxChars - 1)}…`;
		} catch {
			return null;
		}
	}
	if (typeof rawArgs === "string") {
		const scrubbed = scrubSecretText(rawArgs.trim());
		if (!scrubbed || scrubbed === "{}") return null;
		return scrubbed.length <= maxChars ? scrubbed : `${scrubbed.slice(0, maxChars - 1)}…`;
	}
	return null;
}

/** Vertical sawtooth/zigzag band path for collapsed parked-wait intervals along the X time axis. */
export function sawtoothBandPath(x: number, w: number, y0: number, y1: number): string {
	const span = Math.max(0, y1 - y0);
	const step = Math.max(8, Math.ceil(span / 160));
	const amp = 3.5;
	let left = `M${r2(x)},${r2(y0)}`;
	let right = "";
	for (let y = y0, j = 0; y < y1; y += step, j++) {
		left += `L${r2(x + (j % 2 ? amp : 0))},${r2(Math.min(y1, y + step))}`;
	}
	for (let y = y1, j = 0; y > y0; y -= step, j++) {
		right += `L${r2(x + w - (j % 2 ? amp : 0))},${r2(Math.max(y0, y - step))}`;
	}
	return `${left}L${r2(x + w)},${r2(y1)}${right}Z`;
}

/**
 * Horizontal sawtooth/zigzag break band path for elided middle rows along the Y step axis —
 * geometric 90° twin of `sawtoothBandPath` so vertical wait breaks and horizontal step breaks share one visual language.
 */
export function horizontalSawtoothBandPath(x0: number, x1: number, y: number, h: number): string {
	const span = Math.max(0, x1 - x0);
	const step = Math.max(8, Math.ceil(span / 180));
	const amp = 3;
	let top = `M${r2(x0)},${r2(y)}`;
	let bottom = "";
	for (let x = x0, j = 0; x < x1; x += step, j++) {
		top += `L${r2(Math.min(x1, x + step))},${r2(y + (j % 2 ? amp : 0))}`;
	}
	for (let x = x1, j = 0; x > x0; x -= step, j++) {
		bottom += `L${r2(Math.max(x0, x - step))},${r2(y + h - (j % 2 ? amp : 0))}`;
	}
	return `${top}L${r2(x1)},${r2(y + h)}${bottom}Z`;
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

function mergeObstacleIntervals(obstacles: readonly (readonly [number, number])[]): [number, number][] {
	if (obstacles.length <= 1) return obstacles.map(([l, h]) => [l, h]);
	const sorted = [...obstacles].sort((a, b) => a[0] - b[0]);
	const merged: [number, number][] = [];
	for (const [l, h] of sorted) {
		const last = merged.at(-1);
		if (last && l <= last[1] + 6) {
			if (h > last[1]) last[1] = h;
		} else {
			merged.push([l, h]);
		}
	}
	return merged;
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
	const merged = mergeObstacleIntervals(obstacles);
	const stub = 7;
	const out = x1 + stub;
	const into = x2 - stub - 2;
	const candidates = [out, into, ...merged.flatMap(([l, h]) => [l - stub, h + stub])];
	const clear = candidates.filter((x) => x >= 1 && x < svgWidth && merged.every(([l, h]) => x <= l - 3 || x >= h + 3));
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

type SubagentTrigger = {
	readonly turn: TimingTurn;
	readonly tool: TimingToolCall;
	readonly nested?: TimingNestedCall;
	readonly action: "spawn" | "send";
	readonly target?: string;
};

const SAME_CLOCK_SLACK_SEC = 0.02;

function subagentTriggers(turns: readonly TimingTurn[]): SubagentTrigger[] {
	const triggers: SubagentTrigger[] = [];
	for (const turn of turns) {
		for (const tool of turn.tools) {
			const direct = subagentToolAction(tool.name);
			if (direct !== null && tool.success !== false) {
				const target = tool.subagentTarget ?? readSubagentToolTarget(tool.name, tool.argsPreview);
				triggers.push({ turn, tool, action: direct, ...(target !== undefined ? { target } : {}) });
			}
			for (const nested of tool.nested) {
				const action = subagentToolAction(nested.name);
				if (action === null || nested.status === "error") continue;
				const target = nested.subagentTarget ?? readSubagentToolTarget(nested.name, nested.argsPreview);
				triggers.push({ turn, tool, nested, action, ...(target !== undefined ? { target } : {}) });
			}
		}
	}
	return triggers;
}

/** Attribute launches by input receipt, not the time the subagent model eventually ran. */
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
	const triggers = subagentTriggers(parentTurns);

	const containingTurn = (at: number): TimingTurn | undefined => {
		const matches = parentTurns.filter((turn) => {
			const start = turn.start ?? turn.received;
			if (start === null) return false;
			const end = turn.status === "running" ? Math.max(nowSec, turn.end ?? start) : (turn.end ?? start);
			return at >= start - SAME_CLOCK_SLACK_SEC && at <= end + SAME_CLOCK_SLACK_SEC;
		});
		return matches.length === 1 ? matches[0] : undefined;
	};

	for (const sub of subagents) {
		if (sub.conversation === options.parentConversation) continue;
		const firstPrompt = sub.turns.find((turn) => turn.kind === "prompt" && turn.received !== null);
		for (const subTurn of sub.turns) {
			const sentByParent = subTurn.senderConversation === options.parentConversation;
			const unknownMainSender = options.isMain && subTurn.senderConversation === undefined;
			if (!sentByParent && !unknownMainSender) continue;

			const received = subTurn.received;
			const at = received ?? subTurn.start;
			if (at === null || !Number.isFinite(at)) continue;
			let bestScore = -1;
			let best: SubagentTrigger[] = [];
			if (received !== null) {
				for (const trigger of triggers) {
					if (trigger.action === "spawn" && subTurn !== firstPrompt) continue;
					const { tool, nested, target } = trigger;
					if (target !== undefined ? target !== sub.name : !sentByParent) continue;
					// Historical nested records report durations only. With a matching name, use the enclosing
					// tool interval; never use their synthetic sequential coordinates to attribute a launch.
					const measuredNested = nested !== undefined && !nested.estimatedPlacement;
					if (nested?.estimatedPlacement && target === undefined) continue;
					const start = measuredNested ? Math.max(tool.start, nested.start) : tool.start;
					const toolEnd = tool.end ?? (trigger.turn.status === "running" ? nowSec : tool.start);
					const end = measuredNested && nested.end !== null ? nested.end : toolEnd;
					if (received < start - SAME_CLOCK_SLACK_SEC || received > end + SAME_CLOCK_SLACK_SEC) continue;
					const score = (target !== undefined ? 2 : 0) + (nested === undefined || measuredNested ? 1 : 0);
					if (score > bestScore) {
						best = [];
						bestScore = score;
					}
					if (score === bestScore) best.push(trigger);
				}
			}

			const first = best[0];
			// Multiple eligible nested calls in the same tool still identify that tool, but not a specific nested call.
			const origin =
				first && best.every((match) => match.turn === first.turn && match.tool === first.tool) ? first : undefined;
			const bestTurn = first && best.every((match) => match.turn === first.turn) ? first.turn : undefined;
			const matchedTurn = bestTurn ?? (sentByParent ? containingTurn(at) : undefined);
			if (!matchedTurn) continue;

			const run: TimingSubagentRun = {
				key: `sub-${sub.conversation}-${subTurn.id}`,
				conversation: sub.conversation,
				name: sub.name,
				archived: sub.archived,
				parentToolKey: origin?.tool.key ?? null,
				...(best.length === 1 && origin?.nested ? { parentNestedKey: origin.nested.key } : {}),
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

function fitBarLabelText(roomPx: number, fullLabel: string | null, fallbackLabel?: string | null): string | null {
	if (!fullLabel || roomPx < 36) return null;
	const charPx = 5.9;
	const padPx = 10;
	if (fullLabel.length * charPx + padPx <= roomPx) return fullLabel;
	if (fallbackLabel && fallbackLabel !== fullLabel && fallbackLabel.length * charPx + padPx <= roomPx) {
		return fallbackLabel;
	}
	if (roomPx >= 64) {
		const base = fallbackLabel && fallbackLabel.length < fullLabel.length ? fullLabel : fullLabel;
		const budget = Math.max(4, Math.floor((roomPx - padPx) / charPx));
		return base.length <= budget ? base : `${base.slice(0, budget - 1)}…`;
	}
	return null;
}

function activityTime(at: number | null): number | null {
	return at !== null && Number.isFinite(at) && at > 0 ? at : null;
}

function formatAxisTickLabel(elapsedSec: number, tickStepSec: number): string {
	if (elapsedSec === 0) return "+0 s";
	if (tickStepSec < 0.1) return `+${elapsedSec.toFixed(2)} s`;
	if (tickStepSec < 1) return `+${elapsedSec.toFixed(2).replace(/0$/, "")} s`;
	if (elapsedSec < 120 || (tickStepSec < 60 && elapsedSec < 600)) return `+${Math.round(elapsedSec)} s`;
	if (elapsedSec < 3600) {
		const mins = Math.floor(elapsedSec / 60);
		const secs = Math.round(elapsedSec - mins * 60);
		return secs === 0 ? `+${mins}m` : `+${mins}m ${secs}s`;
	}
	if (elapsedSec < 86_400) {
		const hrs = Math.floor(elapsedSec / 3600);
		const mins = Math.round((elapsedSec % 3600) / 60);
		return mins === 0 ? `+${hrs}h` : `+${hrs}h ${mins}m`;
	}
	const days = Math.floor(elapsedSec / 86_400);
	const hrs = Math.round((elapsedSec % 86_400) / 3600);
	return hrs === 0 ? `+${days}d` : `+${days}d ${hrs}h`;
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
		readonly maxRows?: number;
		readonly expandedRows?: number;
	},
): TurnChartLayout | null {
	const zoom = normalizeTimingZoom(options.zoom);
	const baseWidth = Math.max(240, Math.floor(options.containerWidth || 420));
	const targetWidth = Math.min(TIMING_MAX_SVG_WIDTH, Math.max(240, Math.round(baseWidth * zoom)));
	const subRuns = turn.subagents ?? [];
	const subLive = subRuns.some((s) => s.turn.status === "running");
	const live = turn.status === "running" || subLive;
	const now = options.nowSec;

	const rawStart = turn.start !== null && turn.start > 0 ? turn.start : null;
	const rawReceived = turn.received !== null && turn.received > 0 ? turn.received : null;
	const baseT0 = rawStart ?? rawReceived;
	if (baseT0 === null || !Number.isFinite(baseT0)) return null;
	const subStarts = subRuns
		.map((s) => s.turn.start ?? s.turn.received)
		.filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v >= baseT0 - 2);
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
	const pxPerSec = Math.max(1e-9, (usablePx - totalBandPx) / activeSec);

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

	const width = Math.min(
		TIMING_MAX_SVG_WIDTH,
		Math.max(
			targetWidth,
			Math.ceil(Math.max(X(tEnd) + rightPadPx - 1e-6, ...bands.map((b) => b.x + b.w + 8 - 1e-6))),
		),
	);

	type ConcreteRowSeed =
		| { kind: "call"; call: TimingModelCall; subagent?: TimingSubagentRun }
		| { kind: "tool"; tool: TimingToolCall; subagent?: TimingSubagentRun }
		| { kind: "nested"; parentTool: TimingToolCall; nested: TimingNestedCall; subagent?: TimingSubagentRun }
		| { kind: "subagent"; subagent: TimingSubagentRun }
		| { kind: "compact"; compact: TimingCompaction; subagent?: TimingSubagentRun }
		| { kind: "activity"; activity: TimingActivity; subagent?: TimingSubagentRun };

	type RowSeed =
		| ConcreteRowSeed
		| {
				kind: "elision";
				hiddenSeeds: readonly ConcreteRowSeed[];
				expandStep: number;
		  };

	const allSeeds: ConcreteRowSeed[] = [];
	const emittedSubKeys = new Set<string>();
	const subsByParentTool = new Map<string, TimingSubagentRun[]>();
	for (const sub of subRuns) {
		if (sub.parentToolKey !== null) {
			const bucket = subsByParentTool.get(sub.parentToolKey) ?? [];
			bucket.push(sub);
			subsByParentTool.set(sub.parentToolKey, bucket);
		}
	}

	const groupToolsByCall = (calls: readonly TimingModelCall[], tools: readonly TimingToolCall[]) => {
		const validCallIndices = new Set(calls.map((c) => c.index));
		const byCall = new Map<number, TimingToolCall[]>();
		const orphans: TimingToolCall[] = [];
		for (const tool of tools) {
			if (tool.call !== null && validCallIndices.has(tool.call)) {
				const bucket = byCall.get(tool.call) ?? [];
				bucket.push(tool);
				byCall.set(tool.call, bucket);
			} else {
				orphans.push(tool);
			}
		}
		return { byCall, orphans };
	};

	const pushSubagentRun = (sub: TimingSubagentRun) => {
		if (emittedSubKeys.has(sub.key)) return;
		emittedSubKeys.add(sub.key);
		allSeeds.push({ kind: "subagent", subagent: sub });
		pushTurnRows(sub.turn, sub);
	};

	const pushTurnRows = (owner: TimingTurn, subagent?: TimingSubagentRun) => {
		const lane = subagent ? { subagent } : {};
		const { byCall, orphans } = groupToolsByCall(owner.calls, owner.tools);
		const activities = owner.activities
			.map((activity) => {
				const at = activityTime(activity.at);
				return {
					activity,
					start: at === null ? (activity.sortAt ?? -Infinity) : at - (activity.durationMs ?? 0) / 1000,
				};
			})
			.sort((a, b) => a.start - b.start);
		let nextActivity = 0;
		const pushActivitiesThrough = (start: number) => {
			while (nextActivity < activities.length && activities[nextActivity]!.start <= start) {
				allSeeds.push({ kind: "activity", activity: activities[nextActivity++]!.activity, ...lane });
			}
		};

		// Merge markers at sibling boundaries without detaching tools, nested calls, or launched agents from their owner.
		const pushTool = (tool: TimingToolCall) => {
			pushActivitiesThrough(tool.start);
			allSeeds.push({ kind: "tool", tool, ...lane });
			for (const nested of tool.nested) {
				allSeeds.push({ kind: "nested", parentTool: tool, nested, ...lane });
			}
			if (!subagent) for (const sub of subsByParentTool.get(tool.key) ?? []) pushSubagentRun(sub);
		};
		for (const call of owner.calls) {
			pushActivitiesThrough(call.start);
			allSeeds.push({ kind: "call", call, ...lane });
			for (const tool of byCall.get(call.index) ?? []) pushTool(tool);
		}
		for (const tool of orphans) pushTool(tool);
		if (!subagent) {
			for (const sub of subRuns) {
				if (emittedSubKeys.has(sub.key)) continue;
				pushActivitiesThrough(sub.turn.start ?? sub.turn.received ?? t0);
				pushSubagentRun(sub);
			}
		}
		for (const compact of owner.compactions) {
			pushActivitiesThrough(compact.start);
			allSeeds.push({ kind: "compact", compact, ...lane });
		}
		pushActivitiesThrough(Infinity);
	};
	pushTurnRows(turn);

	const totalRowCount = allSeeds.length;
	const maxRowsCap = options.maxRows !== undefined ? Math.max(4, options.maxRows) : TIMING_DEFAULT_MAX_ROWS;
	const extraRows = Math.max(0, Math.floor(options.expandedRows ?? 0));
	const baseHead = Math.min(TIMING_ELISION_HEAD_ROWS, Math.ceil((maxRowsCap - 1) / 2));
	const baseTail = Math.min(TIMING_ELISION_TAIL_ROWS, Math.max(1, Math.floor((maxRowsCap - 1) / 2)));
	const headKeep = baseHead + Math.ceil(extraRows / 2);
	const tailKeep = baseTail + Math.floor(extraRows / 2);
	const canElide =
		Number.isFinite(maxRowsCap) &&
		totalRowCount > maxRowsCap + extraRows &&
		totalRowCount - (headKeep + tailKeep) >= 3;

	let elidedRowCount = 0;
	let elisionRowIdx: number | undefined;
	const seeds: RowSeed[] = canElide
		? (() => {
				const hiddenSeeds = allSeeds.slice(headKeep, totalRowCount - tailKeep);
				elidedRowCount = hiddenSeeds.length;
				elisionRowIdx = headKeep;
				return [
					...allSeeds.slice(0, headKeep),
					{
						kind: "elision" as const,
						hiddenSeeds,
						expandStep: Math.min(hiddenSeeds.length, TIMING_ELISION_EXPAND_STEP),
					},
					...allSeeds.slice(totalRowCount - tailKeep),
				];
			})()
		: [...allSeeds];

	const height = TIMING_HEADER_HEIGHT + seeds.length * TIMING_ROW_HEIGHT;

	const spanSec = Math.max(0.02, tEnd - t0);
	const tickSteps = [
		0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600, 7200, 14400, 28800, 86400,
	];
	const minStepByPixels = 56 / pxPerSec;
	const minStepByCount = spanSec / (TIMING_MAX_CHART_TICKS - 1);
	const neededStep = Math.max(minStepByPixels, minStepByCount);
	const tickStep = tickSteps.find((s) => s >= neededStep) ?? Math.max(86_400, Math.ceil(neededStep / 86_400) * 86_400);
	const ticks: ChartTick[] = [];
	let lastTickX = -Infinity;
	for (
		let elapsed = 0;
		elapsed <= spanSec + tickStep * 0.25 && ticks.length < TIMING_MAX_CHART_TICKS;
		elapsed += tickStep
	) {
		const tx = X(t0 + elapsed);
		if (tx > width - 36) break;
		if (tx - lastTickX < 46) continue;
		lastTickX = tx;
		ticks.push({ x: r2(tx), label: formatAxisTickLabel(elapsed, tickStep) });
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

	const rootToolsByKey = new Map(turn.tools.map((tool) => [tool.key, tool]));
	const rootCallsByIndex = new Map(turn.calls.map((call) => [call.index, call]));
	const launchesBySubKey = new Map<string, ChartLaunchSource>();
	for (const sub of subRuns) {
		const tool = sub.parentToolKey !== null ? rootToolsByKey.get(sub.parentToolKey) : undefined;
		const call = tool?.call != null ? rootCallsByIndex.get(tool.call) : undefined;
		if (tool === undefined || call === undefined) continue;
		const nested = sub.parentNestedKey ? tool.nested.find((step) => step.key === sub.parentNestedKey) : undefined;
		launchesBySubKey.set(sub.key, { tool, call, ...(nested !== undefined ? { nested } : {}) });
	}

	const rows: ChartRowLayout[] = seeds.map((seed, idx) => {
		const y = TIMING_HEADER_HEIGHT + idx * TIMING_ROW_HEIGHT;
		if (seed.kind === "elision") {
			let hiddenCalls = 0;
			let hiddenTools = 0;
			let hiddenSubagents = 0;
			let minStart = Infinity;
			let maxEnd = -Infinity;
			for (const hs of seed.hiddenSeeds) {
				if (hs.kind === "call") {
					hiddenCalls += 1;
					minStart = Math.min(minStart, hs.call.start);
					maxEnd = Math.max(maxEnd, hs.call.end ?? hs.call.start);
				} else if (hs.kind === "tool") {
					hiddenTools += 1;
					minStart = Math.min(minStart, hs.tool.start);
					maxEnd = Math.max(maxEnd, hs.tool.end ?? hs.tool.start);
				} else if (hs.kind === "nested") {
					hiddenTools += 1;
					minStart = Math.min(minStart, hs.nested.start);
					maxEnd = Math.max(maxEnd, hs.nested.end ?? hs.nested.start);
				} else if (hs.kind === "subagent") {
					hiddenSubagents += 1;
					const s0 = hs.subagent.turn.start ?? hs.subagent.turn.received;
					if (s0 !== null) {
						minStart = Math.min(minStart, s0);
						maxEnd = Math.max(maxEnd, hs.subagent.turn.end ?? s0);
					}
				}
			}
			const hiddenCount = seed.hiddenSeeds.length;
			const parts: string[] = [];
			if (hiddenCalls > 0) parts.push(`${hiddenCalls}c`);
			if (hiddenTools > 0) parts.push(`${hiddenTools}t`);
			if (hiddenSubagents > 0) parts.push(`${hiddenSubagents} sub`);
			const breakdown = parts.length > 0 ? ` (${parts.join(" · ")})` : "";
			const morePhrase =
				seed.expandStep >= hiddenCount
					? `click to show all ${hiddenCount}`
					: `click to show ${seed.expandStep} more`;
			return {
				id: `elision-${idx}`,
				kind: "elision",
				y,
				label: `⋯ ${hiddenCount} steps elided`,
				sublabel: `+${seed.expandStep}`,
				durationText:
					Number.isFinite(minStart) && Number.isFinite(maxEnd) ? formatDurationSec(maxEnd - minStart) : "⋯",
				barLabel: `⋯ ${hiddenCount} middle steps elided${breakdown} — ${morePhrase} ⋯`,
				segments: [],
				hiddenCount,
				hiddenCalls,
				hiddenTools,
				hiddenSubagents,
				expandStep: seed.expandStep,
				spanStart: Number.isFinite(minStart) ? minStart : null,
				spanEnd: Number.isFinite(maxEnd) ? maxEnd : null,
			};
		}

		const scope = seed.subagent?.key ?? "root";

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
			const launch = launchesBySubKey.get(sub.key);
			const summarySub = `${sub.turn.calls.length}c · ${sub.turn.tools.length}t`;
			return {
				id: sub.key,
				kind: "subagent",
				y,
				label: `@${sub.name}`,
				sublabel: launch ? `Model call ${launch.call.index}` : summarySub,
				durationText: sLive ? "running" : formatDurationSec(sEnd - sStart),
				barLabel: fitBarLabelText(placement.room, `@${sub.name}`),
				barLabelX: placement.x,
				barLabelRoom: placement.room,
				segments,
				subagent: sub,
				...(launch ? { launch } : {}),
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
				barLabel: fitBarLabelText(placement.room, c.model),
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
			const argHint = t.argsSummary ?? summarizeToolArgs(t.name, t.argsPreview, 56);
			const placement = bestBarLabelPlacement(idx);
			const candidateFull = argHint ? `${display.label} · ${argHint}` : display.label;
			return {
				id: `${scope}:tool-${t.key}`,
				kind: "tool",
				y,
				label: display.label,
				argHint: argHint ?? null,
				sublabel: t.modelUsage?.model ?? null,
				durationText: t.end !== null ? formatDurationSec(t.end - t.start) : ownerLive ? "running" : "—",
				barLabel: fitBarLabelText(placement.room, candidateFull, display.label),
				barFallbackLabel: display.label,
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
			const argHint = n.argsSummary ?? summarizeToolArgs(n.name, n.argsPreview, 48);
			const placement = bestBarLabelPlacement(idx);
			const candidateFull = argHint ? `${display.label} · ${argHint}` : display.label;
			return {
				id: `${scope}:nested-${n.key}`,
				kind: "nested",
				y,
				label: display.label,
				argHint: argHint ?? null,
				sublabel: n.modelUsage?.model ?? null,
				durationText:
					n.end !== null ? formatDurationSec(n.end - n.start) : n.status === "running" ? "running" : "—",
				barLabel: fitBarLabelText(placement.room, candidateFull, display.label),
				barFallbackLabel: display.label,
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
				barLabel: segments.length > 0 ? fitBarLabelText(placement.room, "compaction") : null,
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
		const at = activityTime(a.at);
		if (at !== null) {
			markerX = r2(X(at));
			if (a.durationMs !== null && a.durationMs > 0) {
				const x0 = X(at - a.durationMs / 1000);
				segments.push(...paintSegments(idx, x0, Math.max(x0 + 2.5, markerX), "compact", false));
			}
		}
		return {
			id: seed.subagent ? `${scope}:${a.key}` : a.key,
			kind: "activity",
			y,
			label: a.label,
			sublabel: null,
			durationText: a.durationMs !== null ? formatDurationSec(a.durationMs / 1000) : "—",
			segments,
			markerX,
			activity: a,
			...(seed.subagent ? { subagent: seed.subagent } : {}),
		};
	});

	// Build request & return dependency arrows for root calls/tools, parent model -> subagent launch, and subagent calls/tools.
	const arrows: ChartDependencyArrow[] = [];
	const rowMidY = (idx: number) => TIMING_HEADER_HEIGHT + idx * TIMING_ROW_HEIGHT + TIMING_ROW_HEIGHT / 2;

	const crossesElision = (a: number, b: number) =>
		elisionRowIdx !== undefined && Math.min(a, b) < elisionRowIdx && Math.max(a, b) > elisionRowIdx;

	const emitScopeArrows = (
		scope: string,
		calls: readonly TimingModelCall[],
		tools: readonly TimingToolCall[],
		sub?: TimingSubagentRun,
	) => {
		const callsByIndex = new Map<number, TimingModelCall>();
		for (const c of calls) callsByIndex.set(c.index, c);

		for (const tool of tools) {
			const tIdx = toolRowIdx.get(scopeToolKey(scope, tool.key));
			if (tIdx === undefined || rowParts[tIdx]!.length === 0) continue;

			if (tool.call !== null && tool.requested !== null) {
				const cIdx = callRowIdx.get(scopeCallKey(scope, tool.call));
				const callObj = callsByIndex.get(tool.call);
				if (
					cIdx !== undefined &&
					callObj !== undefined &&
					rowParts[cIdx]!.length > 0 &&
					!crossesElision(cIdx, tIdx)
				) {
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
				const nextCall = callsByIndex.get(tool.returnsTo);
				if (
					nextIdx !== undefined &&
					nextCall !== undefined &&
					rowParts[nextIdx]!.length > 0 &&
					!crossesElision(tIdx, nextIdx)
				) {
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
		const launch = launchesBySubKey.get(sub.key);
		if (launch !== undefined) {
			const cIdx = callRowIdx.get(scopeCallKey("root", launch.call.index));
			const sIdx = subRowIdx.get(sub.key);
			if (
				cIdx !== undefined &&
				sIdx !== undefined &&
				rowParts[cIdx]!.length > 0 &&
				rowParts[sIdx]!.length > 0 &&
				!crossesElision(cIdx, sIdx)
			) {
				const x1 = rowParts[cIdx]!.at(-1)![1];
				const x2 = rowParts[sIdx]![0]![0];
				const obstacles = rowParts.slice(Math.min(cIdx, sIdx) + 1, Math.max(cIdx, sIdx)).flat();
				arrows.push({
					key: `launch-${launch.call.index}-${sub.key}`,
					kind: "launch",
					path: routeDependencyArrow({
						x1,
						y1: rowMidY(cIdx),
						x2,
						y2: rowMidY(sIdx),
						rowHeight: TIMING_ROW_HEIGHT,
						svgWidth: width,
						obstacles,
					}),
					...launch,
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
		totalRowCount,
		elidedRowCount,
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
	/** `true` when `entry` is a genuine user/harness/drawn input submission (`pi.user` or `inputAuthor(entry)`). */
	readonly startsTurn?: boolean;
	/** Structured harness author, when available. Null is a known non-conversation input. */
	readonly senderConversation?: string | null;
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
			readonly calls: readonly {
				readonly id: string;
				readonly name: string;
				readonly argBytes: number;
				readonly subagentTarget?: string;
				readonly argsSummary?: string | null;
				readonly argsPreview?: string | null;
			}[];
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
				readonly subagentTarget?: string;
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
			readonly calls: readonly {
				readonly id: string;
				readonly name: string;
				readonly argBytes: number;
				readonly argsSummary?: string | null;
				readonly argsPreview?: string | null;
			}[];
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
		readonly subagentTarget?: string;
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
	senderConversation?: string | null;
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
			subagentTarget?: string;
			argsSummary: string | null;
			argsPreview: string | null;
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
			const preview = formatToolArgsPreview(obs.argsPreview);
			const summary = summarizeToolArgs(obs.name, obs.argsPreview);
			const target = obs.subagentTarget;
			return {
				key: `${parentCallId}:obs:${idx}:${obs.callId}`,
				name: obs.name,
				server: display.server,
				start: obs.startMs / 1000,
				end: obs.endMs !== undefined ? obs.endMs / 1000 : null,
				estimatedPlacement: false,
				status: obs.endMs === undefined ? "running" : obs.isError ? "error" : "ok",
				...(target !== undefined ? { subagentTarget: target } : {}),
				argsSummary: summary,
				argsPreview: preview,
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
			...(n.subagentTarget !== undefined ? { subagentTarget: n.subagentTarget } : {}),
			argsSummary: summarizeToolArgs(n.name, n.args),
			argsPreview: formatToolArgsPreview(n.args),
			error: n.error,
			modelUsage: null,
		};
	});
}

function validTimestampSec(ms: number | null | undefined): number | null {
	return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms / 1000 : null;
}

function pushActivity(turn: MutableTurn, activity: TimingActivity): void {
	if (activity.at !== null) {
		turn.activities.push(activity);
		return;
	}
	// Synthetic model messages (e.g. Plan snapshots) deliberately have timestamp 0. Keep their position
	// relative to the preceding transcript work without making up a timestamp or extending the axis.
	const previous = turn.activities.at(-1);
	const call = turn.calls.at(-1);
	const tool = turn.tools.at(-1);
	const compact = turn.compactions.at(-1);
	const sortAt = Math.max(
		turn.received ?? 0,
		previous?.at ?? previous?.sortAt ?? 0,
		call?.end ?? call?.start ?? 0,
		tool?.end ?? tool?.start ?? 0,
		compact?.end ?? compact?.start ?? 0,
	);
	turn.activities.push(sortAt > 0 ? { ...activity, sortAt } : activity);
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
			const rawMs = entry.messages[0]?.timestamp ?? null;
			const atMs = rawMs !== null && rawMs > 0 ? rawMs : null;
			const atSec = validTimestampSec(atMs);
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
					received: matchedObs ? validTimestampSec(matchedObs.startMs) : atSec,
				});
				turns.push(target);
			}

			if (atSec !== null) {
				target.compactions.push({
					key: `compact-${entry.id}`,
					start: matchedObs ? (validTimestampSec(matchedObs.startMs) ?? atSec) : atSec,
					end: atSec,
					measured: matchedObs !== undefined,
					trigger: matchedObs?.trigger ?? null,
					success: true,
				});
			}
			continue;
		}

		if (entry.kind === RESET_ENTRY_KIND) {
			const atSec = validTimestampSec(entry.messages[0]?.timestamp);
			const turn = ensureCurrentTurn(entry.id, atSec);
			pushActivity(turn, {
				key: `reset-${entry.id}`,
				kind: "reset",
				label: "Context reset",
				detail: "Started a fresh model context window",
				at: atSec,
				durationMs: null,
			});
		}

		for (let mIdx = 0; mIdx < entry.messages.length; mIdx++) {
			const msg = entry.messages[mIdx]!;
			if (msg.role === "user") {
				if (entry.kind === RESET_ENTRY_KIND) continue;
				const msgAtSec = validTimestampSec(msg.timestamp);
				const startsPromptTurn =
					entry.startsTurn === true ||
					(entry.startsTurn === undefined &&
						(entry.kind === USER_ENTRY_KIND ||
							entry.kind === HARNESS_INPUT_ENTRY_KIND ||
							(msgAtSec !== null && SENDER_RE.test(msg.text.trimStart()))));
				if (!startsPromptTurn) {
					const turn = ensureCurrentTurn(entry.id, msgAtSec);
					pushActivity(turn, {
						key: `entry-${entry.id}-${mIdx}`,
						kind: "entry",
						label: `Context updated · ${entry.kind}`,
						detail: truncateClean(msg.text, 120) || null,
						at: msgAtSec,
						durationMs: null,
					});
					continue;
				}
				const sender =
					entry.senderConversation !== undefined
						? entry.senderConversation
						: (extractSenderConversation(msg.text) ?? undefined);
				const turn = makeMutableTurn({
					id: `turn-${entry.id}-${mIdx}`,
					entry: entry.id,
					kind: "prompt",
					prompt: formatPromptExcerpt(msg.text),
					...(sender !== undefined ? { senderConversation: sender } : {}),
					received: msgAtSec,
				});
				turns.push(turn);
				continue;
			}

			if (msg.role === "system") {
				const msgAtSec = validTimestampSec(msg.timestamp);
				const turn = ensureCurrentTurn(entry.id, msgAtSec);
				const parts: string[] = [];
				if (msg.sectionsChanged.length > 0) parts.push(`${msg.sectionsChanged.length} section(s)`);
				if (msg.toolsAdded.length > 0) parts.push(`+${msg.toolsAdded.length} tool(s)`);
				if (msg.toolsRemoved.length > 0) parts.push(`-${msg.toolsRemoved.length} tool(s)`);
				if (parts.length > 0 || turn.calls.length > 0) {
					pushActivity(turn, {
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
						at: msgAtSec,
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
						...(tc.subagentTarget !== undefined ? { subagentTarget: tc.subagentTarget } : {}),
						argsSummary: tc.argsSummary ?? summarizeToolArgs(tc.name, tc.argsPreview),
						argsPreview: tc.argsPreview ?? null,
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

				const target = obs?.subagentTarget ?? origin?.subagentTarget;
				const resolvedPreview = origin?.argsPreview ?? formatToolArgsPreview(obs?.argsPreview);
				const resolvedSummary =
					origin?.argsSummary ?? summarizeToolArgs(msg.toolName, obs?.argsPreview ?? resolvedPreview);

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
					...(target !== undefined ? { subagentTarget: target } : {}),
					argumentBytes: origin?.argBytes ?? null,
					argsSummary: resolvedSummary,
					argsPreview: resolvedPreview,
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
					const target = nObs?.subagentTarget ?? n.subagentTarget;
					return {
						key: `${slot.callId}:live:${idx}:${n.callId}`,
						name: n.name,
						server: nDisp.server,
						start: nStart,
						end: n.status === "done" ? (nEnd ?? nStart) : null,
						estimatedPlacement: nObs === undefined,
						status: n.status === "done" ? (n.isError ? "error" : "ok") : "running",
						...(target !== undefined ? { subagentTarget: target } : {}),
						argsSummary: summarizeToolArgs(n.name, n.argsPreview),
						argsPreview: formatToolArgsPreview(n.argsPreview),
						error: n.error,
						modelUsage: null,
					};
				});

			const target = obs?.subagentTarget ?? origin?.subagentTarget;
			const livePreview = origin?.argsPreview ?? formatToolArgsPreview(obs?.argsPreview);
			const liveSummary = origin?.argsSummary ?? summarizeToolArgs(slot.name, obs?.argsPreview ?? livePreview);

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
				argsSummary: liveSummary,
				argsPreview: livePreview,
				...(target !== undefined ? { subagentTarget: target } : {}),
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
			const pendingPreview = pending.argsPreview ?? formatToolArgsPreview(obs?.argsPreview);
			const pendingSummary =
				pending.argsSummary ?? summarizeToolArgs(pending.name, obs?.argsPreview ?? pendingPreview);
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
				argsSummary: pendingSummary,
				argsPreview: pendingPreview,
				...(obs?.subagentTarget !== undefined ? { subagentTarget: obs.subagentTarget } : {}),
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

		const stepStartCandidates: number[] = [];
		for (const c of turn.calls) if (c.start > 0) stepStartCandidates.push(c.start);
		for (const t of finalizedTools) if (t.start > 0) stepStartCandidates.push(t.start);
		for (const c of turn.compactions) if (c.start > 0) stepStartCandidates.push(c.start);
		for (const a of turn.activities) {
			if (a.at !== null && a.at > 0) stepStartCandidates.push(a.at - (a.durationMs ?? 0) / 1000);
		}
		const earliestStepStart = stepStartCandidates.length > 0 ? Math.min(...stepStartCandidates) : null;

		const startCandidates = [...stepStartCandidates];
		if (
			turn.received !== null &&
			turn.received > 0 &&
			(earliestStepStart === null || earliestStepStart - turn.received <= 86_400 * 7)
		) {
			startCandidates.push(turn.received);
		}

		const endCandidates: number[] = [];
		for (const c of turn.calls) if (c.end !== null && c.end > 0) endCandidates.push(c.end);
		for (const t of finalizedTools) if (t.end !== null && t.end > 0) endCandidates.push(t.end);
		for (const c of turn.compactions) if (c.end !== null && c.end > 0) endCandidates.push(c.end);
		for (const a of turn.activities) if (a.at !== null && a.at > 0) endCandidates.push(a.at);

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
			...(turn.senderConversation !== undefined ? { senderConversation: turn.senderConversation } : {}),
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
