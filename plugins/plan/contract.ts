// Shared contract, schemas, preferences, and worker remote for `rcarmo.plan`.

import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { DEFAULT_PLAN, MAX_PLAN_BYTES, type SessionPlanSnapshot } from "./markdown.ts";
import { planPlugin } from "./plugin.ts";

export {
	applyPlanEdits,
	applyPlanPatches,
	assertPlanByteLimit,
	buildPlanSubmissionPrompt,
	buildPlanSystemInstructions,
	DEFAULT_PLAN,
	MAX_PLAN_BYTES,
	normalizePlanStatus,
	normalizeStoredPlanMarkdown,
	normalizeUpdatePlanArgs,
	type PlanAction,
	type PlanEditBlock,
	type PlanEditOperation,
	type PlanItem,
	type PlanItemStatus,
	type PlanPatchBlock,
	type PlanPatchOperation,
	type PlanPatchPosition,
	type PlanProgressSummary,
	parsePlanChecklist,
	parsePlanMarkdown,
	preparePlanArguments,
	renderPlanContextText,
	type SessionPlanSnapshot,
	type StructuredSessionPlan,
	structuredPlanDetails,
	summarisePlan,
	toggleChecklistItemStatus,
	type UpdatePlanArgs,
	updatePlanArgsToMarkdown,
	utf8ByteLength,
} from "./markdown.ts";
export { messages } from "./messages.ts";

/** Personal preference toggling whether Plan appears in session `+` menus and the command palette. */
export const PlanPanePreference = planPlugin.preference<boolean>("plan-pane", {
	version: 1,
	schema: bool(),
	default: true,
});

export type PlanContextEntryData = {
	readonly revision: number;
	readonly markdown: string;
};

/** Hidden Durable entry kind materialized into model context only when the session checklist changes. */
export const PlanContextEntry = planPlugin.entry<PlanContextEntryData>("context");

export const PlanItemStatusSchema = oneOf("pending", "in_progress", "completed");

export const PlanItemSchema = obj({
	step: str({ min: 1, max: 4_000 }),
	status: PlanItemStatusSchema,
});

export const PlanEditOperationSchema = oneOf("replace", "delete", "insert_after", "insert_before", "append", "prepend");

export const PlanEditBlockSchema = obj({
	operation: opt(PlanEditOperationSchema),
	oldText: opt(str({ max: MAX_PLAN_BYTES })),
	newText: opt(str({ max: MAX_PLAN_BYTES })),
	anchorText: opt(str({ max: MAX_PLAN_BYTES })),
	text: opt(str({ max: MAX_PLAN_BYTES })),
});

export const PlanPatchOperationSchema = oneOf("add", "update", "remove");
export const PlanPatchPositionSchema = oneOf("start", "end");

export const PlanPatchBlockSchema = obj({
	operation: PlanPatchOperationSchema,
	index: opt(int({ min: 1 })),
	match: opt(str({ min: 1, max: 4_000 })),
	step: opt(str({ min: 1, max: 4_000 })),
	status: opt(PlanItemStatusSchema),
	position: opt(PlanPatchPositionSchema),
	before: opt(str({ min: 1, max: 4_000 })),
	after: opt(str({ min: 1, max: 4_000 })),
});

export const StructuredSessionPlanSchema = obj({
	session: str({ min: 1, max: 200 }),
	adopted: bool(),
	markdown: str({ max: MAX_PLAN_BYTES }),
	updatedAt: union([str({ max: 120 }), nul()]),
	revision: int({ min: 0 }),
	explanation: union([str({ max: MAX_PLAN_BYTES }), nul()]),
	plan: arr(PlanItemSchema),
});

export const PlanMutationResultSchema = union([
	obj({
		ok: lit(true),
		plan: StructuredSessionPlanSchema,
	}),
	obj({
		ok: lit(false),
		conflict: lit(true),
		current: StructuredSessionPlanSchema,
		error: str(),
	}),
]);

export type PlanMutationResult = Static<typeof PlanMutationResultSchema>;

/**
 * Worker-hosted session Plan service (`rcarmo.plan.session-plan`).
 * Session readers (`ticks.read`) observe live checklist updates; participants with `send` (`ticks.send`)
 * can edit, patch, toggle items, or reset the session plan with optimistic `expectedRevision` guards.
 */
export const SessionPlan = planPlugin.remote("session-plan", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		plan: whileFollowed(StructuredSessionPlanSchema),
	},
	methods: {
		readPlan: method(obj({}), StructuredSessionPlanSchema),
		write: method(
			obj({
				markdown: str({ max: MAX_PLAN_BYTES }),
				expectedRevision: opt(int({ min: 0 })),
			}),
			PlanMutationResultSchema,
		),
		edit: method(
			obj({
				edits: arr(PlanEditBlockSchema, { min: 1 }),
				expectedRevision: opt(int({ min: 0 })),
			}),
			PlanMutationResultSchema,
		),
		patch: method(
			obj({
				patches: arr(PlanPatchBlockSchema, { min: 1 }),
				expectedRevision: opt(int({ min: 0 })),
			}),
			PlanMutationResultSchema,
		),
		update: method(
			obj({
				explanation: opt(str({ max: MAX_PLAN_BYTES })),
				plan: arr(PlanItemSchema),
				expectedRevision: opt(int({ min: 0 })),
			}),
			PlanMutationResultSchema,
		),
		toggle: method(
			obj({
				index: int({ min: 0 }),
				status: opt(PlanItemStatusSchema),
				expectedRevision: opt(int({ min: 0 })),
			}),
			PlanMutationResultSchema,
		),
		reset: method(
			obj({
				expectedRevision: opt(int({ min: 0 })),
			}),
			PlanMutationResultSchema,
		),
		// Use the shown revision for either a saved plan or an edited draft. A draft and the
		// conversation input land in one commit; when busy, the input steers at the next step.
		submit: method(
			obj({
				conversation: ConversationKey,
				markdown: opt(str({ max: MAX_PLAN_BYTES })),
				expectedRevision: opt(int({ min: 0 })),
				requestId: str({ min: 1, max: 200 }),
			}),
			PlanMutationResultSchema,
		),
	},
	ticks: {
		read: { gives: ["plan", "readPlan"] },
		send: { gives: ["write", "edit", "patch", "update", "toggle", "reset", "submit"] },
	},
});

// A live request, not saved layout state. Reopening later cannot replay a close.
export const PlanPaneCloseEvent = obj({});

export const PlanPaneClose = planPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: PlanPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export function defaultSessionPlanSnapshot(session: string): SessionPlanSnapshot {
	return {
		session,
		adopted: false,
		markdown: DEFAULT_PLAN,
		updatedAt: null,
		revision: 0,
	};
}
