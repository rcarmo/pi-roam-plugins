// Web-only side-part token and page-slots for the `rcarmo.usage` session Usage pane.

import { plugin } from "@earendil-works/pi-roam/v1/web";
import { type UsageScope, UsageScopeSchema, type UsageWindowDays, UsageWindowDaysSchema } from "./contract.ts";

const usageWeb = plugin("rcarmo.usage");

/** Splittable session Usage charts pane (`~side/rcarmo.usage.pane`). */
export const UsagePane = usageWeb.sidePart<undefined>("pane");

export const UsageScopeSlot = usageWeb.pageSlot<UsageScope>("scope", {
	initial: "instance",
	stored: { version: 1, schema: UsageScopeSchema },
});

export const UsageWindowSlot = usageWeb.pageSlot<UsageWindowDays>("window", {
	initial: 7,
	stored: { version: 1, schema: UsageWindowDaysSchema },
});
