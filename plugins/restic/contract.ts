// Restic v5: reviewed, bounded automated snapshot rotation.
import { arr, bool, int, nul, obj, oneOf, opt, PersonId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { RepositoryKind as KindV4 } from "./contract-v4.ts";

export * from "./contract-v4.ts";
export { RepositoryKind as RepositoryKindV4 } from "./contract-v4.ts";

const ConfigRevision = int({ min: 0 });

const ScheduleRevision = str({ min: 36, max: 36 });
const ScheduleTimestamp = int({ min: 0 });
const RotationCap = int({ min: 32, max: 32 });
const RotationApprovalSchema = obj({ host: str({ min: 1, max: 256 }), maxDeletes: RotationCap });
const ScheduleOutcomeSchema = oneOf(
	"missed",
	"interrupted",
	"busy",
	"blocked",
	"succeeded",
	"failed",
	"rotated",
	"rotation-failed",
	"rotation-uncertain",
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
	// Retained for read compatibility. Active v5 rotation also requires reviewed scope fields.
	autoRotate: opt(bool()),
	rotationHost: opt(str({ min: 1, max: 256 })),
	rotationMaxDeletes: opt(RotationCap),
	rotationDisarmed: opt(str({ max: 512 })),
	last: union([obj({ at: ScheduleTimestamp, outcome: ScheduleOutcomeSchema }), nul()]),
});
export type ScheduleStatus = Static<typeof ScheduleStatusSchema>;

export const RepositoryKind = KindV4.evolve((e) =>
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
				// A concrete reviewed scope is required for recurring deletion.
				rotation: opt(RotationApprovalSchema),
			}),
		),
);
