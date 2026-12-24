// Server & cross-plugin composition surface for `rcarmo.plan` (used by `rcarmo.goals` #3 to inspect
// and coordinate with the active session's Plan checklist).

import type { Ctx, PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import {
	type PlanItem,
	type PlanItemStatus,
	type PlanMutationResult,
	type PlanProgressSummary,
	SessionPlan,
	type SessionPlanSnapshot,
	type StructuredSessionPlan,
	summarisePlan,
} from "./contract.ts";

export {
	type PlanItem,
	type PlanItemStatus,
	type PlanMutationResult,
	type PlanProgressSummary,
	SessionPlan,
	type SessionPlanSnapshot,
	type StructuredSessionPlan,
	summarisePlan,
};

/** Reads the current structured session Plan from the session worker via `SessionPlan`. */
export async function readActiveSessionPlan(
	ctx: Ctx<PiRoamPrincipal>,
	session: SessionId,
): Promise<StructuredSessionPlan> {
	const remote = await ctx.get(SessionPlan, { session });
	if (!remote.readPlan) {
		throw new Error(`rcarmo.plan: caller lacks read access to session ${session}`);
	}
	return remote.readPlan({}, ctx);
}

/** Returns `true` when the session has adopted a Plan with at least one `pending` or `in_progress` step. */
export function hasIncompletePlanWork(plan: Pick<StructuredSessionPlan, "adopted" | "plan">): boolean {
	if (!plan.adopted) return false;
	return plan.plan.some((item) => item.status !== "completed");
}

/** Returns the active `in_progress` step if one exists, otherwise the first `pending` step. */
export function nextActivePlanItem(plan: Pick<StructuredSessionPlan, "plan">): PlanItem | null {
	return (
		plan.plan.find((item) => item.status === "in_progress") ??
		plan.plan.find((item) => item.status === "pending") ??
		null
	);
}
