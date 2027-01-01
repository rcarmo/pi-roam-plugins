// Minimal v4 seed server. It persists the exact released v4 repository record shape
// so the upgrade test can prove the v5 wire migration preserves stored data.
import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	arr,
	constant,
	defineFacet,
	int,
	invalid,
	nul,
	obj,
	PluginError,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { RepositoryKind, ResticDraft, RetentionSchema, RunRecordSchema, SnapshotRowSchema } from "../../contract-v4.ts";
import { resticPlugin } from "../../plugin.ts";
import { CredentialStaging, credentialBytes } from "../../staging.ts";
import { EMPTY_RETENTION } from "../../validate.ts";

const record = resticPlugin.thingValue(RepositoryKind, "record", {
	version: 4,
	schema: obj({
		configRevision: int({ min: 0 }),
		repository: str(),
		machine: str(),
		paths: arr(str()),
		retention: RetentionSchema,
		excludes: arr(str()),
		tags: arr(str()),
		secretToken: union([str(), nul()]),
		snapshots: arr(SnapshotRowSchema),
		snapshotsAt: union([int({ min: 0 }), nul()]),
		history: arr(RunRecordSchema),
	}),
	empty: {
		configRevision: 0,
		repository: "",
		machine: "",
		paths: [],
		retention: EMPTY_RETENTION,
		excludes: [],
		tags: [],
		secretToken: null,
		snapshots: [],
		snapshotsAt: null,
		history: [],
	},
	migrate: () => {
		throw new Error("The v4 fixture only creates v4 records");
	},
});

export default defineFacet((host) => {
	const staging = new CredentialStaging();
	host.serve(
		ResticDraft,
		(_args, principal) => {
			if (principal?.kind !== "person") throw new Error("A person must stage the fixture credential");
			return {
				stageCredential: async (draft) => ({ credentialHandle: staging.stage(principal.person, draft) }),
				dropCredential: async ({ credentialHandle }) => ({
					dropped: staging.drop(principal.person, credentialHandle),
				}),
			};
		},
		{ admit: () => constant(allow({})) },
	);
	thingServer(host, RepositoryKind, {
		values: [record],
		making: async ({ thing, input, by }, ctx) => {
			if (by.kind !== "person" || !input.credentialHandle) throw invalid("args", "Fixture credential required");
			const bytes = credentialBytes(staging.take(by.person, input.credentialHandle));
			const secrets = await ctx.get(Secrets, {});
			try {
				let secretToken: string;
				for (let attempts = 0; ; attempts++) {
					try {
						secretToken = await secrets.put({ thing, value: bytes }, ctx);
						break;
					} catch (error) {
						if (
							!(error instanceof PluginError) ||
							!["pi.secrets.key-missing", "pi.secrets.vault-failed"].includes(error.code) ||
							attempts === 40
						)
							throw error;
						await delay(50, undefined, { signal: ctx.abortSignal });
					}
				}
				await record.start(
					thing,
					{
						configRevision: 17,
						repository: input.repository,
						machine: input.machine,
						paths: input.paths,
						retention: input.retention,
						excludes: input.excludes ?? [],
						tags: input.tags ?? [],
						secretToken,
						snapshots: [
							{
								id: "1".repeat(64),
								shortId: "11111111",
								time: "2026-12-31T00:00:00Z",
								hostname: "v4-build-box",
								paths: input.paths,
								tags: input.tags ?? [],
							},
						],
						snapshotsAt: 1234,
						history: [
							{
								kind: "backup",
								trigger: "scheduled",
								startedAt: 1000,
								finishedAt: 1100,
								ok: true,
								exitCode: 0,
								summary: "v4 backup complete",
							},
						],
					},
					ctx,
				);
			} finally {
				bytes.fill(0);
			}
		},
		implement: ({ thing, self }) => {
			const value = record.at(self, thing);
			const unavailable = async () => {
				throw invalid("args", "Not implemented in the v4 seed fixture");
			};
			return {
				summary: () =>
					self.derive([value.value], ([{ secretToken, ...stored }]) => ({
						...stored,
						machine: stored.machine as MachineId,
						credentialConfigured: secretToken !== null,
						running: null,
						progress: null,
					})),
				listSnapshots: unavailable,
				backup: unavailable,
				check: unavailable,
				previewPrune: unavailable,
				forgetPrune: unavailable,
				browseSnapshot: unavailable,
				diffSnapshots: unavailable,
				previewRestore: unavailable,
				restore: unavailable,
				init: unavailable,
				setRepository: unavailable,
				setCredential: unavailable,
				clearCredential: unavailable,
				schedule: () => constant(null),
				scheduleAudit: () => constant([]),
				setSchedule: unavailable,
				pauseSchedule: unavailable,
				fireScheduledBackup: unavailable,
			};
		},
	});
});
