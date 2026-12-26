// Pure session Plan Markdown parser, 3-state checklist normaliser, atomic edit/patch/update engine,
// and prompt helpers for `rcarmo.plan`.

export const MAX_PLAN_BYTES = 65_536;

export type PlanItemStatus = "pending" | "in_progress" | "completed";

export type PlanItem = {
	step: string;
	status: PlanItemStatus;
};

export type UpdatePlanArgs = {
	explanation?: string;
	plan: PlanItem[];
};

export type SessionPlanSnapshot = {
	session: string;
	adopted: boolean;
	markdown: string;
	updatedAt: string | null;
	revision: number;
};

export type StructuredSessionPlan = SessionPlanSnapshot & {
	explanation: string | null;
	plan: PlanItem[];
};

export type PlanProgressSummary = {
	readonly total: number;
	readonly completed: number;
	readonly inProgress: number;
	readonly pending: number;
	readonly percent: number;
};

export type PlanEditOperation = "replace" | "delete" | "insert_after" | "insert_before" | "append" | "prepend";

export type PlanEditBlock = {
	readonly operation?: PlanEditOperation;
	readonly oldText?: string;
	readonly newText?: string;
	readonly anchorText?: string;
	readonly text?: string;
};

export type PlanPatchOperation = "add" | "update" | "remove";
export type PlanPatchPosition = "start" | "end";

export type PlanPatchBlock = {
	readonly operation: PlanPatchOperation;
	readonly index?: number;
	readonly match?: string;
	readonly step?: string;
	readonly status?: PlanItemStatus;
	readonly position?: PlanPatchPosition;
	readonly before?: string;
	readonly after?: string;
};

export type PlanAction = "read" | "write" | "edit" | "patch" | "update" | "reset";

export const DEFAULT_PLAN = [
	"- [ ] Update this plan thoroughly with ongoing work",
	"- [ ] Clarify the current objective",
	"- [ ] Do the next concrete step",
	"- [ ] Verify the result",
	"- [ ] Report progress and next step",
].join("\n");

const CHECKLIST_LINE_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX-])\](\s*)(.*)$/;
const ENCODER = new TextEncoder();

export function utf8ByteLength(value: string): number {
	return ENCODER.encode(value).byteLength;
}

export function assertPlanByteLimit(value: string): void {
	const bytes = utf8ByteLength(value);
	if (bytes > MAX_PLAN_BYTES) {
		throw new Error(`Plan exceeds maximum size (${bytes} bytes > ${MAX_PLAN_BYTES} bytes).`);
	}
}

function normalizeLineEndings(value: unknown): string {
	return typeof value === "string" ? value.replace(/\r\n/g, "\n") : "";
}

function normalizeText(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value.trim() : fallback;
}

export function statusFromMarkdownMarker(marker: string): PlanItemStatus {
	if (marker.toLowerCase() === "x") return "completed";
	if (marker === "-") return "in_progress";
	return "pending";
}

function markerForStatus(status: PlanItemStatus): string {
	switch (status) {
		case "completed":
			return "x";
		case "in_progress":
			return "-";
		case "pending":
			return " ";
	}
}

function normalizePlanStep(value: unknown): string {
	return normalizeText(value).replace(/\s+/g, " ");
}

export function normalizePlanStatus(value: unknown): PlanItemStatus {
	if (value === "pending" || value === "in_progress" || value === "completed") return value;
	throw new Error(`Invalid plan status ${JSON.stringify(value)}; expected pending, in_progress, or completed.`);
}

export function normalizeUpdatePlanArgs(input: unknown): UpdatePlanArgs {
	const raw = input && typeof input === "object" ? (input as { explanation?: unknown; plan?: unknown }) : {};
	if (!Array.isArray(raw.plan)) throw new Error("plan action=update requires a plan array.");
	let inProgressCount = 0;
	const plan = raw.plan.map((item, index): PlanItem => {
		const entry = item && typeof item === "object" ? (item as { step?: unknown; status?: unknown }) : {};
		const step = normalizePlanStep(entry.step);
		if (!step) throw new Error(`plan update item ${index + 1} requires a non-empty step.`);
		const status = normalizePlanStatus(entry.status);
		if (status === "in_progress") inProgressCount += 1;
		return { step, status };
	});
	if (inProgressCount > 1) throw new Error("plan update accepts at most one in_progress step.");
	const explanation = normalizeText(raw.explanation);
	return explanation ? { explanation, plan } : { plan };
}

export function parsePlanMarkdown(markdownInput: unknown): {
	readonly explanation: string | null;
	readonly plan: PlanItem[];
	readonly inProgressCount: number;
} {
	const lines = normalizeLineEndings(markdownInput).split("\n");
	const explanationLines: string[] = [];
	const plan: PlanItem[] = [];
	let inProgressCount = 0;
	let sawTask = false;
	for (const line of lines) {
		const match = CHECKLIST_LINE_RE.exec(line);
		if (match) {
			sawTask = true;
			const status = statusFromMarkdownMarker(match[2]!);
			const step = normalizePlanStep(match[4]);
			if (!step) continue;
			if (status === "in_progress") inProgressCount += 1;
			plan.push({ step, status });
			continue;
		}
		if (!sawTask && line.trim().startsWith(">")) {
			explanationLines.push(line.trim().replace(/^>\s?/, ""));
		}
	}
	const explanation = explanationLines.join("\n").trim() || null;
	return { explanation, plan, inProgressCount };
}

export function parsePlanChecklist(markdownInput: unknown): PlanItem[] {
	return parsePlanMarkdown(markdownInput).plan;
}

export function summarisePlan(items: readonly PlanItem[]): PlanProgressSummary {
	const total = items.length;
	let completed = 0;
	let inProgress = 0;
	for (const item of items) {
		if (item.status === "completed") completed += 1;
		else if (item.status === "in_progress") inProgress += 1;
	}
	const pending = total - completed - inProgress;
	const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
	return { total, completed, inProgress, pending, percent };
}

export function normalizeStoredPlanMarkdown(markdownInput: unknown): string {
	const lines = normalizeLineEndings(markdownInput).split("\n");
	let inProgressCount = 0;
	const next = lines
		.map((line) => {
			const match = CHECKLIST_LINE_RE.exec(line);
			if (!match) return line;
			const [, prefix, marker, spacing, text] = match;
			const status = statusFromMarkdownMarker(marker!);
			if (status === "in_progress") inProgressCount += 1;
			return `${prefix}[${markerForStatus(status)}]${spacing || " "}${text}`;
		})
		.join("\n");
	if (inProgressCount > 1) {
		throw new Error("Plan Markdown can contain at most one in-progress checklist item (`[-]`).");
	}
	assertPlanByteLimit(next);
	return next;
}

function quoteMarkdownNote(note: string): string[] {
	return normalizeLineEndings(note)
		.split("\n")
		.map((line) => `> ${line.trim()}`.trimEnd());
}

export function updatePlanArgsToMarkdown(input: unknown): string {
	const args = normalizeUpdatePlanArgs(input);
	const lines: string[] = [];
	if (args.explanation) lines.push(...quoteMarkdownNote(args.explanation), "");
	for (const item of args.plan) lines.push(`- [${markerForStatus(item.status)}] ${item.step}`);
	const next = lines.join("\n").trimEnd();
	assertPlanByteLimit(next);
	return next;
}

export function structuredPlanDetails(snapshot: SessionPlanSnapshot): StructuredSessionPlan {
	const parsed = parsePlanMarkdown(snapshot.markdown);
	return { ...snapshot, explanation: parsed.explanation, plan: parsed.plan };
}

/**
 * Cycles (or explicitly sets) the status of 0-based checklist item `itemIndex`.
 * Promoting an item to `in_progress` automatically demotes any prior `in_progress` item to `pending`
 * so interactive 1-click status toggling always maintains the single-`in_progress` invariant.
 */
export function toggleChecklistItemStatus(
	markdownInput: string,
	itemIndex: number,
	explicitStatus?: PlanItemStatus,
): string {
	const lines = normalizeLineEndings(markdownInput).split("\n");
	const checklistIndices: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = CHECKLIST_LINE_RE.exec(lines[i]!);
		if (m && normalizePlanStep(m[4])) checklistIndices.push(i);
	}
	if (itemIndex < 0 || itemIndex >= checklistIndices.length) {
		throw new Error(`Checklist item index ${itemIndex + 1} is out of range.`);
	}
	const targetLineIdx = checklistIndices[itemIndex]!;
	const targetMatch = CHECKLIST_LINE_RE.exec(lines[targetLineIdx]!)!;
	const currentStatus = statusFromMarkdownMarker(targetMatch[2]!);
	const nextStatus: PlanItemStatus =
		explicitStatus ??
		(currentStatus === "pending" ? "in_progress" : currentStatus === "in_progress" ? "completed" : "pending");

	const updated = lines.map((line, lineIdx) => {
		const match = CHECKLIST_LINE_RE.exec(line);
		if (!match) return line;
		const [, prefix, marker, spacing, text] = match;
		if (lineIdx === targetLineIdx) {
			return `${prefix}[${markerForStatus(nextStatus)}]${spacing || " "}${text}`;
		}
		if (nextStatus === "in_progress" && statusFromMarkdownMarker(marker!) === "in_progress") {
			return `${prefix}[ ]${spacing || " "}${text}`;
		}
		return `${prefix}[${markerForStatus(statusFromMarkdownMarker(marker!))}]${spacing || " "}${text}`;
	});

	return normalizeStoredPlanMarkdown(updated.join("\n"));
}

function countOccurrences(haystack: string, needle: string): number {
	if (!needle) return 0;
	let count = 0;
	let index = 0;
	while (true) {
		const found = haystack.indexOf(needle, index);
		if (found < 0) return count;
		count += 1;
		index = found + needle.length;
	}
}

function normalizePlanEditOperation(edit: Partial<PlanEditBlock>): PlanEditOperation {
	const operation = edit.operation;
	if (
		operation === "replace" ||
		operation === "delete" ||
		operation === "insert_after" ||
		operation === "insert_before" ||
		operation === "append" ||
		operation === "prepend"
	) {
		return operation;
	}
	if (typeof edit.oldText === "string" && typeof edit.newText === "string") return "replace";
	throw new Error("Each plan edit needs operation replace, delete, insert_after, insert_before, append, or prepend.");
}

function requireEditText(value: unknown, field: string): string {
	if (typeof value !== "string") throw new Error(`Each plan edit ${field} must be a string.`);
	if (!value && field !== "newText") throw new Error(`Each plan edit ${field} must not be empty.`);
	return value;
}

function findUniqueAnchor(markdown: string, anchor: string, label = "anchorText"): { from: number; to: number } {
	const occurrences = countOccurrences(markdown, anchor);
	if (occurrences !== 1) {
		throw new Error(
			`Plan edit ${label} must match exactly once; got ${occurrences} matches for ${JSON.stringify(anchor)}.`,
		);
	}
	const from = markdown.indexOf(anchor);
	return { from, to: from + anchor.length };
}

export function applyPlanEdits(markdownInput: unknown, editsInput: unknown): string {
	const markdown = normalizeLineEndings(markdownInput);
	const edits = Array.isArray(editsInput) ? editsInput : [];
	if (edits.length === 0) throw new Error("plan action=edit requires at least one edit block.");

	const ranges: { from: number; to: number; newText: string; order: number }[] = [];
	edits.forEach((raw, order) => {
		const edit = raw && typeof raw === "object" ? (raw as Partial<PlanEditBlock>) : {};
		const operation = normalizePlanEditOperation(edit);

		if (operation === "append") {
			ranges.push({
				from: markdown.length,
				to: markdown.length,
				newText: requireEditText(edit.text ?? edit.newText, "text"),
				order,
			});
			return;
		}
		if (operation === "prepend") {
			ranges.push({
				from: 0,
				to: 0,
				newText: requireEditText(edit.text ?? edit.newText, "text"),
				order,
			});
			return;
		}

		const label = operation === "replace" || operation === "delete" ? "oldText" : "anchorText";
		const anchor = requireEditText(edit.anchorText ?? edit.oldText, label);
		const range = findUniqueAnchor(markdown, anchor, label);
		if (operation === "replace") {
			ranges.push({ ...range, newText: requireEditText(edit.newText, "newText"), order });
		} else if (operation === "delete") {
			ranges.push({ ...range, newText: "", order });
		} else if (operation === "insert_before") {
			ranges.push({
				from: range.from,
				to: range.from,
				newText: requireEditText(edit.text ?? edit.newText, "text"),
				order,
			});
		} else {
			ranges.push({
				from: range.to,
				to: range.to,
				newText: requireEditText(edit.text ?? edit.newText, "text"),
				order,
			});
		}
	});

	ranges.sort((a, b) => a.from - b.from || a.order - b.order);
	for (let i = 1; i < ranges.length; i += 1) {
		if (ranges[i]!.from < ranges[i - 1]!.to) throw new Error("Plan edit blocks must not overlap.");
	}

	let next = "";
	let cursor = 0;
	for (const range of ranges) {
		next += markdown.slice(cursor, range.from) + range.newText;
		cursor = range.to;
	}
	return normalizeStoredPlanMarkdown(next + markdown.slice(cursor));
}

function normalizePatchOperation(value: unknown): PlanPatchOperation {
	if (value === "add" || value === "update" || value === "remove") return value;
	throw new Error("Each plan patch needs operation add, update, or remove.");
}

function normalizePatchPosition(value: unknown): PlanPatchPosition | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (value === "start" || value === "end") return value;
	throw new Error("Plan patch position must be start or end.");
}

function planPatchTargetIndex(items: PlanItem[], patch: Partial<PlanPatchBlock>, label = "patch"): number {
	if (typeof patch.index === "number" && Number.isInteger(patch.index)) {
		const index = patch.index - 1;
		if (index < 0 || index >= items.length) {
			throw new Error(`Plan ${label} index ${patch.index} is out of range.`);
		}
		return index;
	}
	const match = normalizePlanStep(patch.match);
	if (!match) throw new Error(`Plan ${label} needs index or match.`);
	const matches = items
		.map((item, index) => ({ index, item }))
		.filter(({ item }) => item.step === match || item.step.includes(match));
	if (matches.length !== 1) {
		throw new Error(
			`Plan ${label} match must identify exactly one item; got ${matches.length} matches for ${JSON.stringify(match)}.`,
		);
	}
	return matches[0]!.index;
}

function planPatchInsertIndex(items: PlanItem[], patch: Partial<PlanPatchBlock>): number {
	const position = normalizePatchPosition(patch.position);
	if (position === "start") return 0;
	if (position === "end") return items.length;
	const before = normalizePlanStep(patch.before);
	if (before) return planPatchTargetIndex(items, { match: before }, "patch before");
	const after = normalizePlanStep(patch.after);
	if (after) return planPatchTargetIndex(items, { match: after }, "patch after") + 1;
	return items.length;
}

export function applyPlanPatches(markdownInput: unknown, patchesInput: unknown): string {
	const patches = Array.isArray(patchesInput) ? patchesInput : [];
	if (patches.length === 0) throw new Error("plan action=patch requires at least one patch block.");
	const parsed = parsePlanMarkdown(markdownInput);
	const items: { step: string; status: PlanItemStatus }[] = parsed.plan.map((item) => ({ ...item }));

	patches.forEach((raw, order) => {
		const patch = raw && typeof raw === "object" ? (raw as Partial<PlanPatchBlock>) : {};
		const operation = normalizePatchOperation(patch.operation);
		if (operation === "add") {
			const step = normalizePlanStep(patch.step);
			if (!step) throw new Error(`Plan patch ${order + 1} add requires step.`);
			const status = patch.status === undefined ? "pending" : normalizePlanStatus(patch.status);
			items.splice(planPatchInsertIndex(items, patch), 0, { step, status });
			return;
		}
		const index = planPatchTargetIndex(items, patch, `patch ${order + 1}`);
		if (operation === "remove") {
			items.splice(index, 1);
			return;
		}
		const nextStep = patch.step === undefined ? items[index]!.step : normalizePlanStep(patch.step);
		if (!nextStep) throw new Error(`Plan patch ${order + 1} update step must not be empty.`);
		const nextStatus = patch.status === undefined ? items[index]!.status : normalizePlanStatus(patch.status);
		items[index] = { step: nextStep, status: nextStatus };
	});

	return updatePlanArgsToMarkdown({ explanation: parsed.explanation || undefined, plan: items });
}

/** Normalises aliases (`get -> read`, `set -> write`), inferred actions, and single-block edit shorthands. */
export function preparePlanArguments(args: unknown): Record<string, unknown> {
	if (!args || typeof args !== "object" || Array.isArray(args)) {
		throw new Error("Plan tool requires an arguments object.");
	}
	const input = { ...(args as Record<string, unknown>) };
	if (input.action === "get") input.action = "read";
	else if (input.action === "set") input.action = "write";
	else if (input.action === undefined) {
		if (Array.isArray(input.plan)) input.action = "update";
		else if (Array.isArray(input.patches)) input.action = "patch";
		else if (Array.isArray(input.edits)) input.action = "edit";
		else if (typeof input.markdown === "string") input.action = "write";
		else input.action = "read";
	}
	if (
		input.action === "edit" &&
		!Array.isArray(input.edits) &&
		typeof input.oldText === "string" &&
		typeof input.newText === "string"
	) {
		input.edits = [{ oldText: input.oldText, newText: input.newText }];
	}
	return input;
}

/** Builds the continuation prompt sent when a participant clicks Submit to model in the Plan pane. */
export function buildPlanSubmissionPrompt(markdown: string): string {
	return [
		"Use this `plan` checklist as the working session plan.",
		"",
		"- Continue with the next relevant item.",
		"- Update the plan as work changes or completes using the `rcarmo__plan` tools.",
		"- Prefer `rcarmo__plan__patch` (`action=patch`) for multi-item updates or `rcarmo__plan__update` (`action=update`) for full structured updates.",
		"- Use `rcarmo__plan__edit` (`action=edit`) for exact line replacements and `rcarmo__plan__write` (`action=write`) only for a full Markdown rewrite.",
		"- Keep at most one item in progress (`[-]`).",
		"- Report periodically on progress and next steps.",
		"",
		"```markdown",
		markdown,
		"```",
	].join("\n");
}

/** Static, prompt-cache-friendly system instructions for the `plan` section (never embeds mutable checklist text). */
export function buildPlanSystemInstructions(): string {
	return [
		"Sessions have a shared 3-state Plan checklist (`[ ]` pending, `[-]` in_progress, `[x]` completed) shown in the Plan pane and editable through Code Mode (`rcarmo__plan`).",
		"At most one item may be `[-]` (`in_progress`) at any time. Mutable checklist content is materialized into conversation context only when the checklist changes so prompt-cache prefixes stay intact.",
		'Prefer `rcarmo__plan__patch` (or `rcarmo__plan__plan` with `action: "patch"`) for multi-item `add | update | remove` changes by 1-based `index` or unique `match`, `rcarmo__plan__update` (`action: "update"`) for structured full-plan replacement, `rcarmo__plan__edit` (`action: "edit"`) for atomic text edits, and `rcarmo__plan__read` (`action: "read"`) to inspect the current checklist.',
	].join("\n");
}

/** Deterministic context snapshot string materialized into model context only when the checklist changes. */
export function renderPlanContextText(markdown: string): string {
	const trimmed = normalizeLineEndings(markdown).trim();
	return `Current session Plan checklist:\n\n${trimmed || "(empty)"}`;
}
