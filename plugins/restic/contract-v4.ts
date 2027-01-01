// Frozen Restic v4: opt-in schedule rotation and agent snapshot inspection.
import {
	admin,
	arr,
	bool,
	int,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { RepositoryKind as KindV3 } from "./contract-v3.ts";
import { messages } from "./messages.ts";
import { resticPlugin } from "./plugin.ts";

export * from "./contract-v3.ts";
export { RepositoryKind as RepositoryKindV3 } from "./contract-v3.ts";

const ConfigRevision = int({ min: 0 });

const ScheduleRevision = str({ min: 36, max: 36 });
const ScheduleTimestamp = int({ min: 0 });
const ScheduleOutcomeSchema = oneOf(
	"missed",
	"interrupted",
	"busy",
	"blocked",
	"succeeded",
	"failed",
	"rotated",
	"rotation-failed",
);
const ScheduleAuditSchema = arr(
	obj({
		at: ScheduleTimestamp,
		outcome: ScheduleOutcomeSchema,
		authorizer: union([PersonId, nul()]),
		detail: opt(str({ max: 66_000 })),
	}),
	{ max: 20 },
);
export type ScheduleAudit = Static<typeof ScheduleAuditSchema>;
export const ScheduleStatusSchema = obj({
	cron: str({ min: 1, max: 128 }),
	timezone: str({ min: 1, max: 100 }),
	revision: ScheduleRevision,
	configRevision: ConfigRevision,
	nextAt: union([ScheduleTimestamp, nul()]),
	running: bool(),
	// Absent means off.
	autoRotate: opt(bool()),
	last: union([obj({ at: ScheduleTimestamp, outcome: ScheduleOutcomeSchema }), nul()]),
});
export type ScheduleStatus = Static<typeof ScheduleStatusSchema>;

export const SnapshotInspectorRole = resticPlugin.role("snapshotinspector", {
	label: messages.message("roleSnapshotInspector"),
});

export const RepositoryKind = KindV3.evolve(
	(e) =>
		e
			.state("schedule", union([ScheduleStatusSchema, nul()]))
			.state("scheduleAudit", ScheduleAuditSchema)
			.args(
				"setSchedule",
				obj({
					expectedRevision: ConfigRevision,
					expectedSchedule: union([ScheduleRevision, nul()]),
					cron: str({ min: 1, max: 128 }),
					timezone: str({ min: 1, max: 100 }),
					// Separate opt-in for automated rotation; absent means off.
					autoRotate: opt(bool()),
				}),
			)
			.addTick("agentInspect", {
				label: messages.message("tickAgentInspect"),
				gives: ["read", "browseSnapshot", "diffSnapshots"],
			}),
	{ for: { agentInspect: "agents" }, atLeast: { agentInspect: [admin, SnapshotInspectorRole] } },
);
