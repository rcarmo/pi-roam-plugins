// Web contract for `rcarmo.telemetry`: exports the session `sidePart` token and stored scope page slot.

import { plugin } from "@earendil-works/pi-roam/v1/web";
import { type TelemetryQueryScope, TelemetryQueryScopeSchema } from "./contract.ts";

const telemetryWeb = plugin("rcarmo.telemetry");

/** The session-area Telemetry split/tab pane (`~side/rcarmo.telemetry.pane`). */
export const TelemetryPane = telemetryWeb.sidePart<undefined>("pane");

/** Persisted chart query scope (`"instance"` vs `"all"` compatible instances). */
export const TelemetryScopeSlot = telemetryWeb.pageSlot<TelemetryQueryScope>("scope", {
	initial: "instance",
	stored: {
		version: 1,
		schema: TelemetryQueryScopeSchema,
	},
});
