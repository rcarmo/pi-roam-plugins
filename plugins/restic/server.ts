// Server facet for `rcarmo.restic`:
// - Serves `ResticDraft` (signed-in people only) for staging one-time credential handles.
// - Serves `RepositoryKind` (`rcarmo.restic.repository`), sealing credentials in `pi.secrets`
//   (`Secrets.put` / `withSecret` / `Secrets.keepOnly`) so they never enter worker memory,
//   browser responses, Thing input, or Thing state.
// - Runs restic on the repository's target machine through `pi.environments`
//   (`reachMachine` + the machine rule), one run per repository at a time, recording
//   structured run history on the Thing.

import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	arr,
	BACKGROUND_CONTEXT,
	type Caller,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	int,
	invalid,
	isChordError,
	type JsonValue,
	nul,
	obj,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	reportError,
	type Static,
	str,
	type ThingId,
	ThingPlace,
	union,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerOf, Gives, processLock, ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	machineAnswer,
	machineAvailable,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	type PrunePreview,
	RepositoryKind,
	type RepositorySummary,
	type RepositorySummaryV1,
	type RepositorySummaryV2,
	ResticDraft,
	type RestoreSelection,
	RetentionSchema,
	type RunProgress,
	RunRecordSchema,
	type ScheduleAudit,
	type ScheduleStatus,
	SnapshotRowSchema,
} from "./contract.ts";
import type { ScheduleAudit as ScheduleAuditV3, ScheduleStatus as ScheduleStatusV3 } from "./contract-v3.ts";
import type { ScheduleAudit as ScheduleAuditV4, ScheduleStatus as ScheduleStatusV4 } from "./contract-v4.ts";
import { RepositoryGate } from "./gate.ts";
import { resticPlugin } from "./plugin.ts";
import { PruneReviews } from "./prune-reviews.ts";
import { RestoreSelections } from "./restore-selections.ts";
import { ResticRunError, type RunKind, type RunOutcome, runRestic, type SnapshotScope } from "./runner.ts";
import { type Claim, type Schedule, ScheduleStore } from "./schedule.server.ts";
import { type FiringOutcome, ScheduledDelivery, scheduleLockName } from "./scheduled-delivery.ts";
import { CredentialStaging, credentialBytes, parseCredentialBytes } from "./staging.ts";
import {
	EMPTY_RETENTION,
	effectiveBackupPaths,
	retentionKeepsSomething,
	validateBackupOptions,
	validateBackupPaths,
	validateRepositoryUri,
	validateRestoreSelection,
	validateRetention,
	validateSnapshotId,
	validateSnapshotPath,
} from "./validate.ts";

const RecordSchema = obj({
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
});

type StoredRecord = Static<typeof RecordSchema>;

const EMPTY_RECORD: StoredRecord = {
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
};

/** Keep valid pre-release settings and their existing vault binding; active runs and raw-derived caches do not migrate. */
export function migrateRepositoryRecord(old: JsonValue, from = 1): StoredRecord {
	// v3 and v4 already have the same complete repository record. Keep all fields and the sealed token unchanged.
	if (from === 3 || from === 4) return old as unknown as StoredRecord;
	const stored = old as unknown as Omit<StoredRecord, "configRevision" | "excludes" | "tags"> & {
		readonly configRevision?: number;
	};
	if (from === 2) return { ...stored, configRevision: stored.configRevision ?? 0, excludes: [], tags: [] };
	let repository = "";
	let paths: string[] = [];
	try {
		repository = validateRepositoryUri(stored.repository);
	} catch {
		// An old URI may contain inline credentials; don't publish it or run commands with it.
	}
	try {
		paths = validateBackupPaths(stored.paths);
	} catch {
		// Ask the person to replace paths the current runner cannot use.
	}
	return {
		...EMPTY_RECORD,
		configRevision: stored.configRevision ?? 0,
		repository,
		machine: stored.machine,
		paths,
		retention: stored.retention,
		secretToken: stored.secretToken,
	};
}

const RepositoryRecord = resticPlugin.thingValue(RepositoryKind, "record", {
	version: 4,
	migrate: migrateRepositoryRecord,
	schema: RecordSchema,
	empty: EMPTY_RECORD,
});

type ActiveRun = { readonly kind: RunKind; readonly progress: RunProgress };

function toSummary(stored: StoredRecord, active: ActiveRun | null = null) {
	return {
		configRevision: stored.configRevision,
		repository: stored.repository,
		machine: stored.machine as MachineId,
		paths: [...stored.paths],
		retention: stored.retention,
		excludes: [...stored.excludes],
		tags: [...stored.tags],
		credentialConfigured: stored.secretToken !== null,
		running: active?.kind ?? null,
		progress: active?.progress ?? null,
		snapshots: stored.snapshots.map((row) => ({ ...row, paths: [...row.paths], tags: [...row.tags] })),
		snapshotsAt: stored.snapshotsAt,
		history: stored.history.map((row) => ({ ...row })),
	};
}

function toV2Summary(summary: RepositorySummary): RepositorySummaryV2 {
	return { ...summary, history: summary.history.map(({ trigger: _trigger, ...row }) => row) };
}

/** v1 also has neither backup options nor the transient inspect kinds. */
function toV1Summary(current: RepositorySummary): RepositorySummaryV1 {
	const { excludes: _excludes, tags: _tags, running, progress, ...summary } = toV2Summary(current);
	return running === "browse" || running === "diff"
		? { ...summary, running: null, progress: null }
		: { ...summary, running, progress };
}

// Rotation events did not exist in v3. Do not report them as backup outcomes.
function toV4Schedule(current: ScheduleStatus | null): ScheduleStatusV4 | null {
	if (!current) return null;
	const {
		rotationHost: _rotationHost,
		rotationMaxDeletes: _rotationMaxDeletes,
		rotationDisarmed: _rotationDisarmed,
		last,
		...status
	} = current;
	if (!last) return { ...status, autoRotate: false, last: null };
	const { at, outcome } = last;
	return {
		...status,
		autoRotate: false,
		last: outcome === "rotation-uncertain" ? { at, outcome: "rotation-failed" } : { at, outcome },
	};
}

function toV4ScheduleAudit(current: ScheduleAudit): ScheduleAuditV4 {
	return current.map(({ outcome, ...row }) => ({
		...row,
		outcome: outcome === "rotation-uncertain" ? "rotation-failed" : outcome,
	}));
}

function toV3Schedule(current: ScheduleStatus | null): ScheduleStatusV3 | null {
	const v4 = toV4Schedule(current);
	if (!v4) return null;
	const { autoRotate: _autoRotate, last, ...status } = v4;
	if (!last) return { ...status, last: null };
	const { at, outcome } = last;
	return { ...status, last: outcome === "rotated" || outcome === "rotation-failed" ? null : { at, outcome } };
}

function toV3ScheduleAudit(current: ScheduleAudit): ScheduleAuditV3 {
	return toV4ScheduleAudit(current).flatMap(({ at, outcome, authorizer }) =>
		outcome === "rotated" || outcome === "rotation-failed" ? [] : [{ at, outcome, authorizer }],
	);
}

async function putSecretWithRetry(
	secrets: Reference<typeof Secrets>,
	thing: ThingId,
	value: Uint8Array,
	ctx: Context,
): Promise<string> {
	for (let attempt = 0; ; attempt++) {
		ctx.abortSignal?.throwIfAborted();
		try {
			return await secrets.put({ thing, value }, ctx);
		} catch (err) {
			// On a cold Pi boot (`testServer`), `pi.secrets.file` provisions asynchronously during seed setup.
			if (
				err instanceof PluginError &&
				(err.code === "pi.secrets.key-missing" || err.code === "pi.secrets.vault-failed") &&
				attempt < 40
			) {
				await delay(50, undefined, { signal: ctx.abortSignal });
				continue;
			}
			throw err;
		}
	}
}

function userError(err: unknown): never {
	if (err instanceof PluginError) throw err;
	throw invalid("args", err instanceof Error ? err.message : String(err));
}

// A hot replacement must not open another operation while the old scheduled call drains.
const gateKey = Symbol.for("rcarmo.restic.repository-gate");
const serverProcess = process as typeof process & { [gateKey]?: RepositoryGate };
serverProcess[gateKey] ??= new RepositoryGate();
const repositoryGate = serverProcess[gateKey];

class ScheduleBlocked extends Error {}

async function checkScheduleAccess(
	things: Reference<typeof Things>,
	workspace: WorkspaceId,
	thing: ThingId,
	machine: ThingId,
	person: Extract<Caller, { kind: "person" }>,
	ctx: Context,
): Promise<void> {
	const [places, repo, target] = await Promise.all([
		things.archivedOf({ workspaces: [workspace] }, ctx),
		things.answerOf({ workspace, thing, callerKey: callerKeyOf(person) }, ctx),
		machineAnswer(things, workspace, machine, person, ctx),
	]);
	if (places[0]?.archived !== false || repo?.kind !== RepositoryKind.name || !repo.ticks.includes("edit")) {
		throw new ScheduleBlocked("restic: the schedule authorizer no longer has Edit in that workspace");
	}
	if (repo.depth !== 0)
		throw new ScheduleBlocked("restic: edit the backup schedule in the repository’s home workspace");
	if (!machineAvailable(person, target))
		throw new ScheduleBlocked("restic: the schedule authorizer no longer has Use on the target machine");
}

/** Read a live ThingPlace frame. An empty value is a denial, not the Pi workspace alias. */
async function watchScheduleHome(
	thing: ThingId,
	workspace: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
	watchCtx: Context,
	controller?: AbortController,
): Promise<() => void> {
	const home = await ctx.get(ThingPlace, { thing }, { readyTimeout: 15_000 });
	const watch = await home.workspace.watch(watchCtx);
	const requireHome = () => {
		if (!home.workspace.value || home.workspace.value !== workspace) {
			throw new ScheduleBlocked("restic: edit the backup schedule in the repository’s home workspace");
		}
	};
	if (controller) {
		const moved = () =>
			controller.abort(new ScheduleBlocked("restic: the repository left the schedule’s home workspace"));
		watch.start(async (frame) => {
			if (frame.kind !== "value" || frame.retired || !frame.value || frame.value !== workspace) moved();
		});
		void watch.closed.then(() => {
			if (!watchCtx.abortSignal?.aborted) moved();
		});
		requireHome();
		return requireHome;
	}
	try {
		requireHome();
		return requireHome;
	} finally {
		await watch.stop();
	}
}

export default defineFacet((host, self) => {
	const staging = new CredentialStaging();
	const gate = repositoryGate;
	const reviews = new PruneReviews();
	const selections = new RestoreSelections();
	const clearReviews = (thing: ThingId) => {
		reviews.clear(thing);
		selections.clear(thing);
	};
	const activeRuns = new Map<ThingId, ActiveRun>();
	const listeners = new Map<ThingId, Set<(run: ActiveRun | null) => void>>();
	const publish = (thing: ThingId, run: ActiveRun | null) => {
		if (run) activeRuns.set(thing, run);
		else activeRuns.delete(thing);
		for (const listener of listeners.get(thing) ?? []) listener(run);
	};

	contribute(host, resticPlugin.id("lifecycle"), (lifeSelf) => {
		lifeSelf.open(
			async () => null,
			async () => staging.close(),
		);
	});
	void self;

	let schedules: ScheduleStore | undefined;
	const scheduledRuns = new Map<ThingId, AbortController>();
	const delivery = new ScheduledDelivery();
	const scheduleListeners = new Map<ThingId, Set<(status: ScheduleStatus | null, audit: ScheduleAudit) => void>>();
	const publishSchedule = (thing: ThingId) => {
		const targets = scheduleListeners.get(thing);
		if (!targets?.size) return;
		const status = schedules?.status(thing) ?? null;
		const audit = schedules?.audit(thing) ?? [];
		for (const set of targets) {
			try {
				set(status, audit);
			} catch (error) {
				if (!isChordError(error, "released"))
					reportError("restic: could not publish schedule status", error, BACKGROUND_CONTEXT);
				targets.delete(set);
			}
		}
		if (!targets.size) scheduleListeners.delete(thing);
	};
	const scheduleStore = () => {
		if (!schedules)
			throw invalid("args", "restic: backup scheduling is unavailable; try again when the server is ready");
		return schedules;
	};
	contribute(host, resticPlugin.id("schedule-loop"), (loopSelf) => {
		const runtime = loopSelf.registry(ServerRuntime);
		loopSelf.onLive(async (ctx) => {
			const { dataDir, host: runtimeHost } = runtime.value;
			const lock = await processLock(scheduleLockName(dataDir), ctx);
			let active: Promise<void> | undefined;
			let store: ScheduleStore | undefined;
			const signal = ctx.abortSignal;
			try {
				signal?.throwIfAborted();
				const startedAt = Date.now();
				const opened = new ScheduleStore(join(dataDir, "restic", "schedules.sqlite"));
				store = opened;
				schedules = opened;
				for (;;) {
					const interrupted = opened.interrupt(startedAt);
					if (!interrupted.length) break;
					for (const thing of interrupted) publishSchedule(thing);
					await delay(5, undefined, { signal });
				}
				for (const thing of scheduleListeners.keys()) publishSchedule(thing);
				const dispatch = async (claim: Claim) => {
					const drain = delivery.offer(claim);
					let outcome: FiringOutcome = "failed";
					try {
						outcome = await runtimeHost.root(async (root) => {
							const things = await root.get(Things, {});
							const saved = opened.claimed(claim.thing, claim.workspace, claim.token);
							if (!saved) return "blocked";
							const answers = await things.answerOf(
								{
									workspace: saved.workspace,
									thing: saved.thing,
									callerKey: callerKeyOf({ kind: "person", person: saved.person }),
								},
								root,
							);
							if (
								answers?.kind !== RepositoryKind.name ||
								answers.depth !== 0 ||
								!answers.ticks.includes("edit")
							)
								return "blocked";
							const ref = await root.get(
								RepositoryKind.contract,
								{ workspace: claim.workspace, thing: claim.thing },
								{ readyTimeout: 15_000 },
							);
							return await ref.fireScheduledBackup!({ token: claim.token }, root);
						}, ctx);
					} catch {
						if (signal?.aborted) outcome = "interrupted";
					} finally {
						const settled = await drain(outcome);
						opened.finish(claim, Date.now(), settled);
						publishSchedule(claim.thing);
					}
				};
				while (!signal?.aborted) {
					const { touched, claim } = opened.tick(Date.now(), startedAt, active !== undefined);
					for (const thing of touched) publishSchedule(thing);
					if (claim) {
						active = dispatch(claim)
							.catch((error) =>
								reportError("restic: scheduled attempt could not settle", error, BACKGROUND_CONTEXT),
							)
							.finally(() => {
								active = undefined;
							});
					}
					await delay(5_000, undefined, { signal, ref: false });
				}
			} finally {
				try {
					await active;
					if (schedules === store) schedules = undefined;
					store?.close();
				} finally {
					await lock.release();
				}
			}
		});
	});

	// 1. Signed-in person credential staging.
	host.serve(
		ResticDraft,
		(_params, principal) => {
			if (principal?.kind !== "person") throw new Error("ResticDraft requires a person principal.");
			const person = principal.person;
			return {
				stageCredential: async ({ password, env }) => {
					try {
						return { credentialHandle: staging.stage(person, { password, ...(env ? { env } : {}) }) };
					} catch (err) {
						userError(err);
					}
				},
				dropCredential: async ({ credentialHandle }) => ({
					dropped: staging.drop(person, credentialHandle),
				}),
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal?.kind === "person"
						? allow({})
						: deny("Restic credential staging requires a signed-in person."),
				),
		},
	);

	// 2. The repository Thing.
	thingServer(host, RepositoryKind, {
		policy: { restrict: {} },
		values: [RepositoryRecord],
		accepts: {
			1: {
				state: { summary: toV1Summary },
				methods: {
					// An old restore is a whole-snapshot restore. An old edit omits excludes and tags,
					// so setRepository retains their stored values rather than resetting them.
					restore: { args: (old) => old },
					setRepository: { args: (old) => old, result: toV1Summary },
					setCredential: { result: toV1Summary },
					clearCredential: { result: toV1Summary },
				},
			},
			2: {
				state: { summary: toV2Summary },
				methods: {
					setRepository: { result: toV2Summary },
					setCredential: { result: toV2Summary },
					clearCredential: { result: toV2Summary },
				},
			},
			3: {
				state: { schedule: toV3Schedule, scheduleAudit: toV3ScheduleAudit },
				methods: { setSchedule: { args: (old) => old } },
			},
			4: {
				state: { schedule: toV4Schedule, scheduleAudit: toV4ScheduleAudit },
				methods: { setSchedule: { args: (old) => ({ ...old, autoRotate: undefined, rotation: undefined }) } },
			},
		},
		making: async ({ thing, workspace, input, by }, ctx) => {
			let repository: string;
			let paths: string[];
			let options: ReturnType<typeof validateBackupOptions>;
			try {
				repository = validateRepositoryUri(input.repository);
				paths = validateBackupPaths(input.paths);
				validateRetention(input.retention);
				options = validateBackupOptions(input.excludes, input.tags);
			} catch (err) {
				userError(err);
			}
			if (by.kind === "person") {
				const maker = callerOf(by);
				const machine = input.machine as ThingId;
				const things = await ctx.get(Things, {});
				checkMachine(machine, maker, await machineAnswer(things, workspace, machine, maker, ctx));
			}
			let secretToken: string | null = null;
			if (input.credentialHandle !== undefined) {
				if (by.kind !== "person") throw invalid("args", "Only a person may submit a staged restic credential.");
				const credential = staging.take(by.person, input.credentialHandle);
				const bytes = credentialBytes(credential);
				try {
					const secrets = await ctx.get(Secrets, {});
					secretToken = await putSecretWithRetry(secrets, thing, bytes, ctx);
				} finally {
					bytes.fill(0);
				}
			}
			await RepositoryRecord.start(
				thing,
				{
					...EMPTY_RECORD,
					repository: repository!,
					machine: input.machine,
					paths: paths!,
					...options!,
					retention: input.retention,
					secretToken,
				},
				ctx,
			);
		},
		deleted: async (thing, ctx) => {
			clearReviews(thing);
			scheduledRuns.get(thing)?.abort();
			// Missing store is possible during startup/shutdown; a stale row cannot pass admission.
			schedules?.remove(thing);
			publishSchedule(thing);
			const secrets = await ctx.get(Secrets, {});
			await secrets.keepOnly({ thing }, ctx);
		},
		implement: ({ thing, workspace, caller, self: objSelf }) => {
			const record = RepositoryRecord.at(objSelf, thing);
			const keep = objSelf.registry(MachineConnections);
			const active = objSelf.writable<ActiveRun | null>(null);
			const schedule = objSelf.writable<ScheduleStatus | null>(null);
			const scheduleAudit = objSelf.writable<ScheduleAudit>([]);
			objSelf.open(
				async () => {
					const set = (status: ScheduleStatus | null, audit: ScheduleAudit) => {
						schedule.set(status);
						scheduleAudit.set(audit);
					};
					const listeners = scheduleListeners.get(thing) ?? new Set<typeof set>();
					listeners.add(set);
					scheduleListeners.set(thing, listeners);
					set(schedules?.status(thing) ?? null, schedules?.audit(thing) ?? []);
					return set;
				},
				(set) => {
					const listeners = scheduleListeners.get(thing);
					listeners?.delete(set);
					if (!listeners?.size) scheduleListeners.delete(thing);
				},
			);
			objSelf.open(
				async () => {
					const subscribe = (run: ActiveRun | null) => active.set(run);
					const set = listeners.get(thing) ?? new Set<typeof subscribe>();
					set.add(subscribe);
					listeners.set(thing, set);
					subscribe(activeRuns.get(thing) ?? null);
					return subscribe;
				},
				(subscribe) => {
					const set = listeners.get(thing);
					set?.delete(subscribe);
					if (set?.size === 0) listeners.delete(thing);
				},
			);
			// Machine reach and the secret are requested only for a run.
			const person = caller.kind === "person" ? caller.person : undefined;

			const store = objSelf.get(RepositoryRecord["~owner"].Store, {});
			const readStored = async (ctx: Context): Promise<StoredRecord> => {
				const held = (await store.values.get(thing, ctx))?.value as StoredRecord | undefined;
				if (!held) throw invalid("args", "restic: repository settings are unavailable");
				return held;
			};
			const requireRepository = (stored: StoredRecord) => {
				if (!stored.repository) throw invalid("args", "restic: repository is not configured; update Settings");
			};

			const exclusive = <T>(act: () => Promise<T>) => gate.run(thing, act);
			const requirePerson = () => {
				if (person === undefined) throw forbidden("restic: this action requires a signed-in person");
				return person;
			};
			const reviewScope = (stored: StoredRecord) => ({
				person: requirePerson(),
				workspace,
				thing,
				machine: stored.machine,
				repository: stored.repository,
				configRevision: stored.configRevision,
			});
			const withMachineUse = async (machine: ThingId, ctx: Ctx<PiRoamPrincipal>) => {
				const things = await ctx.get(Things, {});
				checkMachine(machine, caller, await machineAnswer(things, workspace, machine, caller, ctx));
				return things;
			};
			const requireRevision = (actual: StoredRecord, expected: number) => {
				if (actual.configRevision !== expected)
					throw invalid("args", "restic: settings changed; reopen the review or settings and try again");
			};

			const run = async (
				kind: RunKind,
				ctx: Ctx<PiRoamPrincipal>,
				extra: {
					readonly snapshotId?: string;
					readonly otherSnapshotId?: string;
					readonly directory?: string;
					readonly selectionPaths?: readonly string[];
					readonly selectionId?: string;
					readonly target?: string;
					readonly expectedRevision?: number;
					readonly scheduled?: Schedule & { token: string; controller: AbortController };
					readonly prune?:
						| { readonly kind: "preview"; readonly scope?: SnapshotScope }
						| { readonly kind: "apply"; readonly previewId: string }
						| { readonly kind: "apply"; readonly snapshotIds: readonly string[] };
					/** The caller already holds the repository gate (scheduled backup + rotation). */
					readonly held?: boolean;
					/** Internal scope-check listing: no history or cache write. */
					readonly internal?: boolean;
					readonly snapshotScope?: SnapshotScope;
					readonly snapshotVerification?: { readonly backupId: string; readonly scope: SnapshotScope };
					readonly beforeExec?: () => Promise<void>;
					readonly historySummary?: string;
				} = {},
			): Promise<RunOutcome & { readonly review?: PrunePreview; readonly selection?: RestoreSelection }> => {
				const act = async () => {
					if (extra.scheduled && !extra.held && !scheduleStore().begin(thing, workspace, extra.scheduled.token)) {
						throw new ScheduleBlocked("restic: the scheduled backup claim is no longer available");
					}
					const stored = await readStored(ctx);
					if (extra.scheduled && stored.configRevision !== extra.scheduled.configRevision)
						throw new ScheduleBlocked("restic: settings changed; review the backup schedule again");
					if (extra.expectedRevision !== undefined) requireRevision(stored, extra.expectedRevision);
					requireRepository(stored);
					const previewing = extra.prune?.kind === "preview";
					const readOnly = previewing || kind === "browse" || kind === "diff";
					// Read live machine permissions before admitting the operation.
					const machine = stored.machine as ThingId;
					const scheduled = extra.scheduled;
					const trigger: "manual" | "scheduled" = scheduled ? "scheduled" : "manual";
					const authorizer = scheduled ? ({ kind: "person", person: scheduled.person } as const) : undefined;
					const opCtx = scheduled
						? withAbortSignal(
								AbortSignal.any([scheduled.controller.signal, AbortSignal.timeout(6 * 60 * 60_000 + 60_000)]),
								ctx,
							)
						: ctx;
					const things = authorizer ? await ctx.get(Things, {}) : await withMachineUse(machine, ctx);
					let requireHome: (() => void) | undefined;
					const verifyAccess = async () => {
						if (authorizer && scheduled) {
							if (scheduleStore().claimed(thing, workspace, scheduled.token)?.revision !== scheduled.revision) {
								throw new ScheduleBlocked("restic: backup schedule changed");
							}
							await checkScheduleAccess(things, workspace, thing, machine, authorizer, opCtx);
							requireHome?.();
						} else await withMachineUse(machine, ctx);
					};
					if (authorizer && scheduled) {
						await verifyAccess();
						requireHome = await watchScheduleHome(thing, workspace, ctx, opCtx, scheduled.controller);
						const gives = await ctx.get(
							Gives,
							{ workspace, callerKey: callerKeyOf(authorizer) },
							{ readyTimeout: 15_000 },
						);
						const watch = await gives.answers.watch(opCtx);
						const revoke = () =>
							scheduled.controller.abort(new ScheduleBlocked("restic: scheduled backup access was lost"));
						const permitted = (answers: typeof watch.value) => {
							const repo = answers[thing];
							const target = answers[machine];
							return (
								repo?.kind === RepositoryKind.name &&
								repo.depth === 0 &&
								repo.ticks.includes("edit") &&
								target?.implements === Machine.name &&
								machineAvailable(authorizer, target)
							);
						};
						if (!permitted(watch.value)) revoke();
						watch.start(async (frame) => {
							if (frame.kind !== "value" || frame.retired || !permitted(frame.value)) revoke();
						});
						void watch.closed.then(() => {
							if (!opCtx.abortSignal?.aborted) revoke();
						});
						opCtx.abortSignal?.throwIfAborted();
					}
					const forgetMode =
						extra.prune?.kind === "apply"
							? {
									kind: "apply" as const,
									snapshotIds:
										"snapshotIds" in extra.prune
											? extra.prune.snapshotIds
											: reviews.consume(reviewScope(stored), extra.prune.previewId),
								}
							: extra.prune;
					for (const id of [extra.snapshotId, extra.otherSnapshotId]) {
						if (id !== undefined && !stored.snapshots.some((row) => row.id === id))
							throw invalid(
								"args",
								"restic: this snapshot is no longer in the list; refresh and review it again",
							);
					}
					const selectionPaths =
						extra.selectionId && extra.snapshotId
							? selections.consume(reviewScope(stored), extra.snapshotId, extra.selectionId)
							: extra.selectionPaths;
					if (stored.secretToken === null) {
						throw invalid("args", "restic: no credential sealed for this repository; add one in Settings");
					}
					const hostMachine = await reachMachine(things, keep.value, workspace, machine, opCtx).catch(
						() => undefined,
					);
					if (!hostMachine) throw invalid("args", "restic: target machine cannot be reached from here");
					const secrets = await ctx.get(Secrets, {});

					const startedAt = Date.now();
					let lastProgress = 0;
					const onProgress = (value: Omit<RunProgress, "startedAt">) => {
						if (Date.now() - lastProgress < 1000) return;
						lastProgress = Date.now();
						publish(thing, { kind, progress: { startedAt, ...value } });
					};
					try {
						publish(thing, { kind, progress: { startedAt, percent: null, filesDone: null, totalFiles: null } });
						if (!previewing && (kind === "backup" || kind === "init" || kind === "forget")) {
							clearReviews(thing);
							await record.update((current) => ({ ...current, snapshots: [], snapshotsAt: null }), ctx);
						}
						await verifyAccess();
						opCtx.abortSignal?.throwIfAborted();
						const outcome = await withSecret(
							secrets,
							{ thing, token: stored.secretToken },
							(bytes) =>
								runRestic(
									hostMachine.env,
									kind,
									{
										repository: stored.repository,
										credential: parseCredentialBytes(bytes),
										paths: stored.paths,
										retention: stored.retention,
										excludes: stored.excludes,
										tags: stored.tags,
										otherSnapshotId: extra.otherSnapshotId,
										directory: extra.directory,
										selectionPaths,
										platform: hostMachine.platform,
										target: extra.target,
										snapshotId: extra.snapshotId,
										forgetMode,
										...(extra.snapshotScope
											? { snapshotScope: extra.snapshotScope, snapshotLimit: 5000 }
											: {}),
										...(extra.snapshotVerification
											? { snapshotVerification: extra.snapshotVerification, snapshotLimit: 5000 }
											: {}),
										beforeExec: extra.beforeExec
											? async () => {
													if (scheduled) {
														await verifyAccess();
														opCtx.abortSignal?.throwIfAborted();
													}
													await extra.beforeExec!();
												}
											: undefined,
										protectedPaths: [...hostMachine.hidden, hostMachine.uploads],
										machineRootPaths: [hostMachine.home, hostMachine.env.cwd],
										onProgress,
									},
									opCtx,
								),
							opCtx,
						);
						opCtx.abortSignal?.throwIfAborted();
						if (previewing) {
							if (!outcome.ok || !outcome.pruneIds)
								throw new ResticRunError("restic: could not preview pruning");
							// Automated rotation verifies the scoped IDs itself; no person review is issued.
							if (extra.prune?.kind === "preview" && extra.prune.scope) return outcome;
							return { ...outcome, review: reviews.issue(reviewScope(stored), outcome.pruneIds) };
						}
						if (kind === "browse" && extra.selectionPaths && extra.snapshotId) {
							const canRestore = new Set(
								outcome.listing?.entries
									.filter(({ kind }) => kind === "file" || kind === "directory")
									.map(({ path }) => path),
							);
							if (!outcome.ok || !extra.selectionPaths.every((path) => canRestore.has(path)))
								throw new ResticRunError(
									"restic: could not verify every selected file or folder in this snapshot",
								);
							return {
								...outcome,
								selection: selections.issue(reviewScope(stored), extra.snapshotId, extra.selectionPaths),
							};
						}
						if (readOnly || extra.internal) return outcome;
						await record.update((cur) => {
							const current = cur;
							return {
								...current,
								...(outcome.snapshots
									? {
											snapshots: outcome.snapshots.map((row) => ({
												...row,
												paths: [...row.paths],
												tags: [...row.tags],
											})),
											snapshotsAt: Date.now(),
										}
									: {}),
								history: [
									{
										kind,
										trigger,
										startedAt,
										finishedAt: Date.now(),
										ok: outcome.ok,
										exitCode: outcome.exitCode,
										summary: (outcome.ok && extra.historySummary
											? extra.historySummary
											: outcome.summary
										).slice(0, 512),
									},
									...current.history,
								].slice(0, 20),
							};
						}, ctx);
						return outcome;
					} catch (err) {
						if (scheduled && (err instanceof ScheduleBlocked || opCtx.abortSignal?.aborted)) throw err;
						const diagnostic = valueUnavailable(err)
							? "restic: the sealed credential can no longer be unlocked; replace it in Settings"
							: err instanceof ResticRunError
								? err.message
								: "restic: the operation could not complete";
						if (!readOnly && !extra.internal)
							await record
								.update((cur) => {
									const current = cur;
									return {
										...current,
										history: [
											{
												kind,
												trigger,
												startedAt,
												finishedAt: Date.now(),
												ok: false,
												exitCode: -1,
												summary: diagnostic,
											},
											...current.history,
										].slice(0, 20),
									};
								}, ctx)
								.catch(() => undefined);
						throw invalid("args", diagnostic);
					} finally {
						publish(thing, null);
					}
				};
				return extra.held ? act() : exclusive(act);
			};

			/**
			 * Automated rotation, only after a successful scheduled backup and only under the
			 * separate opt-in. The caller holds the repository gate, so manual operations
			 * serialize against the whole backup-plus-rotation sequence. Deletion is scoped
			 * to this Thing's snapshot group (the new snapshot's host, the configured paths
			 * and tags, matched exactly) and applied by exact ID after a scoped dry run;
			 * anything unverifiable removes nothing.
			 */
			const rotate = async (
				saved: Schedule,
				token: string,
				controller: AbortController,
				backup: RunOutcome,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<boolean> => {
				const scheduled = { ...saved, token, controller };
				const base = { scheduled, held: true, expectedRevision: saved.configRevision } as const;
				const optInBy = saved.autoRotateBy ?? saved.person;
				const claim = { thing, workspace, token };
				try {
					const current = scheduleStore().claimed(thing, workspace, token);
					if (
						!current?.autoRotate ||
						current.revision !== saved.revision ||
						!current.rotationHost ||
						current.rotationMaxDeletes !== 32 ||
						current.rotationConfigRevision !== saved.configRevision ||
						current.autoRotateBy !== optInBy
					)
						throw new ScheduleBlocked("restic: automated rotation approval changed");
					const stored = await readStored(ctx);
					if (stored.configRevision !== saved.configRevision)
						throw new ScheduleBlocked("restic: settings changed; review the backup schedule again");
					if (!retentionKeepsSomething(stored.retention))
						throw new ResticRunError("restic: set a retention policy before enabling automated rotation");
					if (!backup.snapshotId)
						throw new ResticRunError("restic: could not identify the new snapshot for rotation");
					const scope: SnapshotScope = {
						host: current.rotationHost,
						paths: effectiveBackupPaths(stored.paths),
						tags: [...stored.tags],
					};
					const listed = await run("snapshots", ctx, {
						...base,
						internal: true,
						snapshotVerification: { backupId: backup.snapshotId, scope },
					});
					if (!listed.ok || !listed.rotationEvidence)
						throw new ResticRunError("restic: could not verify complete snapshot evidence for rotation");
					const { freshId, inScopeIds } = listed.rotationEvidence;
					const inScope = new Set(inScopeIds);
					const preview = await run("forget", ctx, { ...base, prune: { kind: "preview", scope } });
					const ids = preview.pruneIds ?? [];
					if (!preview.ok || ids.some((id) => !inScope.has(id) || id === freshId))
						throw new ResticRunError("restic: rotation preview proposed snapshots outside its scope");
					if (ids.length > current.rotationMaxDeletes)
						throw new ResticRunError(
							`restic: rotation review proposed ${ids.length} deletions; the reviewed limit is ${current.rotationMaxDeletes}`,
						);
					if (!ids.length) return true;
					const short = ids.slice(0, 6).map((id) => id.slice(0, 8));
					const applied = await run("forget", ctx, {
						...base,
						prune: { kind: "apply", snapshotIds: ids },
						beforeExec: async () => {
							const active = scheduleStore().claimed(thing, workspace, token);
							if (
								!active?.autoRotate ||
								active.revision !== saved.revision ||
								active.configRevision !== saved.configRevision ||
								active.autoRotateBy !== optInBy ||
								active.rotationHost !== scope.host ||
								active.rotationMaxDeletes !== 32 ||
								active.rotationConfigRevision !== saved.configRevision ||
								controller.signal.aborted ||
								!scheduleStore().journalRotation(claim, saved, ids, optInBy, Date.now())
							)
								throw new ScheduleBlocked("restic: automated rotation approval changed before apply");
						},
						historySummary: `rotation removed ${ids.length} snapshot(s): ${short.join(", ")}${ids.length > short.length ? ", …" : ""}`,
					});
					if (scheduleStore().hasRotationJournal(thing, token)) {
						scheduleStore().settleRotation(
							claim,
							Date.now(),
							applied.ok ? "rotated" : "rotation-uncertain",
							applied.ok
								? "automated rotation completed"
								: "Restic returned a failure after apply began; outcome is uncertain",
						);
					}
					publishSchedule(thing);
					if (!applied.ok) return false;
					return true;
				} catch (error) {
					const store = scheduleStore();
					if (store.hasRotationJournal(thing, token)) {
						store.settleRotation(
							claim,
							Date.now(),
							"rotation-uncertain",
							error instanceof Error ? error.message : "Automated rotation was interrupted after apply began",
						);
						publishSchedule(thing);
						if (error instanceof ScheduleBlocked || controller.signal.reason instanceof ScheduleBlocked)
							throw error;
						return false;
					}
					if (error instanceof ScheduleBlocked || controller.signal.aborted) throw error;
					const detail =
						error instanceof ResticRunError ? error.message : "restic: automated rotation could not complete";
					store.refuseRotation(thing, Date.now(), detail, optInBy);
					publishSchedule(thing);
					return false;
				}
			};

			const fireScheduled = async (token: string, ctx: Ctx<PiRoamPrincipal>): Promise<FiringOutcome> => {
				if (caller.kind !== "server") throw forbidden("restic: only the schedule runner may dispatch a firing");
				// Register handler ownership before any await. The caller may already be unwinding.
				const finish = delivery.take(token, thing, workspace);
				if (!finish) return "blocked";
				const controller = new AbortController();
				let outcome: FiringOutcome = "failed";
				let tracked = false;
				try {
					ctx.abortSignal?.throwIfAborted();
					const saved = scheduleStore().claimed(thing, workspace, token);
					if (!saved) {
						outcome = "blocked";
						return outcome;
					}
					if (gate.busy(thing)) {
						outcome = "busy";
						return outcome;
					}
					scheduledRuns.set(thing, controller);
					tracked = true;
					// One gate hold for backup plus rotation: manual operations serialize
					// against both, and rotation only ever follows this firing's backup.
					outcome = await exclusive(async () => {
						if (!scheduleStore().begin(thing, workspace, token))
							throw new ScheduleBlocked("restic: the scheduled backup claim is no longer available");
						const ran = await run("backup", ctx, {
							scheduled: { ...saved, token, controller },
							held: true,
							expectedRevision: saved.configRevision,
						});
						if (!ran.ok) return "failed" as const;
						if (!saved.autoRotate) return "succeeded" as const;
						await rotate(saved, token, controller, ran, ctx);
						return "succeeded" as const;
					});
				} catch (error) {
					if (error instanceof Error && /already in progress/.test(error.message)) outcome = "busy";
					else if (ctx.abortSignal?.aborted) outcome = "interrupted";
					else if (error instanceof ScheduleBlocked || controller.signal.reason instanceof ScheduleBlocked)
						outcome = "blocked";
					else if (controller.signal.aborted) outcome = "interrupted";
				} finally {
					controller.abort();
					if (tracked) scheduledRuns.delete(thing);
					finish(outcome);
				}
				return outcome;
			};

			const resultOf = (outcome: RunOutcome) => {
				const { kind, ok, exitCode, summary, snapshotId } = outcome;
				if (kind === "browse" || kind === "diff") throw new Error("Inspection uses a separate result schema");
				return { kind, ok, exitCode, summary, ...(snapshotId ? { snapshotId } : {}) };
			};

			return {
				schedule: () => objSelf.derive([schedule], ([value]) => value),
				scheduleAudit: () => objSelf.derive([scheduleAudit], ([value]) => value),
				fireScheduledBackup: ({ token }, ctx) => fireScheduled(token, ctx),
				setSchedule: (args, ctx) =>
					exclusive(async () => {
						const author = requirePerson();
						const stored = await readStored(ctx);
						requireRevision(stored, args.expectedRevision);
						requireRepository(stored);
						if (stored.secretToken === null)
							throw invalid("args", "restic: set a repository credential before scheduling backups");
						if (args.rotation && !retentionKeepsSomething(stored.retention))
							throw invalid("args", "restic: set a retention policy before enabling automated rotation");
						if (args.rotation?.maxDeletes !== undefined && args.rotation.maxDeletes !== 32)
							throw invalid("args", "restic: automated rotation is fixed at 32 deletions per firing");
						if (args.rotation && args.rotation.host.trim() !== args.rotation.host)
							throw invalid("args", "restic: confirm an exact rotation host without leading or trailing spaces");
						if (args.rotation) {
							try {
								effectiveBackupPaths(stored.paths);
							} catch (error) {
								throw invalid(
									"args",
									error instanceof Error ? error.message : "restic: invalid rotation paths",
								);
							}
						}
						await checkScheduleAccess(
							await ctx.get(Things, {}),
							workspace,
							thing,
							stored.machine as ThingId,
							{ kind: "person", person: author },
							ctx,
						).catch(userError);
						const requireHome = await watchScheduleHome(thing, workspace, ctx, ctx).catch(userError);
						ctx.abortSignal?.throwIfAborted();
						try {
							requireHome();
							const revision = scheduleStore().save(
								{
									thing,
									workspace,
									person: author,
									configRevision: stored.configRevision,
									cron: args.cron.trim(),
									timezone: args.timezone.trim(),
									rotation: args.rotation
										? { host: args.rotation.host, maxDeletes: args.rotation.maxDeletes }
										: undefined,
								},
								args.expectedSchedule,
								Date.now(),
							);
							publishSchedule(thing);
							return revision;
						} catch (error) {
							userError(error);
						}
					}),
				pauseSchedule: async ({ expectedSchedule }, ctx) => {
					const person = requirePerson();
					const things = await ctx.get(Things, {});
					const answer = await things.answerOf(
						{ workspace, thing, callerKey: callerKeyOf({ kind: "person", person }) },
						ctx,
					);
					if (answer?.kind !== RepositoryKind.name || answer.depth !== 0 || !answer.ticks.includes("edit"))
						throw forbidden("restic: pausing requires Edit");
					ctx.abortSignal?.throwIfAborted();
					try {
						const revision = scheduleStore().pause(thing, expectedSchedule);
						scheduledRuns.get(thing)?.abort();
						publishSchedule(thing);
						return revision;
					} catch (error) {
						userError(error);
					}
				},
				summary: () =>
					objSelf.derive([record.value, active], ([stored, run]) =>
						toSummary(stored as unknown as StoredRecord, run),
					),

				listSnapshots: async (_args, ctx) => {
					const outcome = await run("snapshots", ctx);
					if (!outcome.ok) {
						throw invalid("args", `restic snapshots failed (exit ${outcome.exitCode})`);
					}
					return {
						snapshots: (outcome.snapshots ?? []).map((row) => ({
							...row,
							paths: [...row.paths],
							tags: [...row.tags],
						})),
					};
				},
				backup: async (_args, ctx) => resultOf(await run("backup", ctx)),
				check: async (_args, ctx) => resultOf(await run("check", ctx)),
				previewPrune: async ({ expectedRevision }, ctx) => {
					requirePerson();
					const { review } = await run("forget", ctx, { expectedRevision, prune: { kind: "preview" } });
					if (!review) throw invalid("args", "restic: could not create the pruning review");
					return review;
				},
				forgetPrune: async ({ confirm, expectedRevision, previewId }, ctx) => {
					requirePerson();
					if (confirm !== "prune")
						throw invalid("args", "restic: type prune to confirm removing the reviewed snapshots");
					return resultOf(await run("forget", ctx, { expectedRevision, prune: { kind: "apply", previewId } }));
				},
				browseSnapshot: async ({ snapshotId, directory, expectedRevision }, ctx) => {
					try {
						snapshotId = validateSnapshotId(snapshotId);
						directory = validateSnapshotPath(directory, true);
					} catch (err) {
						userError(err);
					}
					const { listing } = await run("browse", ctx, { snapshotId, directory, expectedRevision });
					if (!listing) throw invalid("args", "restic: could not list this snapshot folder");
					return listing;
				},
				diffSnapshots: async ({ snapshotId, otherSnapshotId, expectedRevision }, ctx) => {
					try {
						snapshotId = validateSnapshotId(snapshotId);
						otherSnapshotId = validateSnapshotId(otherSnapshotId);
					} catch (err) {
						userError(err);
					}
					if (snapshotId === otherSnapshotId) throw invalid("args", "restic: choose two different snapshots");
					const { diff } = await run("diff", ctx, { snapshotId, otherSnapshotId, expectedRevision });
					if (!diff) throw invalid("args", "restic: could not compare these snapshots");
					return diff;
				},
				previewRestore: async ({ snapshotId, paths, expectedRevision }, ctx) => {
					requirePerson();
					try {
						snapshotId = validateSnapshotId(snapshotId);
						paths = validateRestoreSelection(paths);
					} catch (err) {
						userError(err);
					}
					const { selection } = await run("browse", ctx, { snapshotId, selectionPaths: paths, expectedRevision });
					if (!selection) throw invalid("args", "restic: could not review these snapshot paths");
					return selection;
				},
				restore: async ({ snapshotId, target, confirm, expectedRevision, selectionId }, ctx) => {
					requirePerson();
					const id = validateSnapshotId(snapshotId);
					if (confirm.trim().toLowerCase() !== id.slice(0, 8))
						throw invalid("args", "restic: type the snapshot ID to confirm the restore");
					return resultOf(await run("restore", ctx, { snapshotId: id, target, expectedRevision, selectionId }));
				},
				init: async ({ confirm, expectedRevision }, ctx) => {
					requirePerson();
					if (confirm !== "init")
						throw invalid("args", "restic: type init to confirm initialising the repository");
					return resultOf(await run("init", ctx, { expectedRevision }));
				},
				setRepository: (input, ctx) =>
					exclusive(async () => {
						requirePerson();
						const stored = await readStored(ctx);
						requireRevision(stored, input.expectedRevision);
						let config: Pick<
							StoredRecord,
							"repository" | "machine" | "paths" | "retention" | "excludes" | "tags"
						>;
						try {
							config = {
								repository: validateRepositoryUri(input.repository ?? stored.repository),
								machine: input.machine ?? stored.machine,
								paths: validateBackupPaths(input.paths ?? stored.paths),
								...validateBackupOptions(input.excludes ?? stored.excludes, input.tags ?? stored.tags),
								retention:
									input.retention === undefined ? stored.retention : validateRetention(input.retention),
							};
						} catch (err) {
							userError(err);
						}
						await withMachineUse(config.machine as ThingId, ctx);
						const retargeted = config.repository !== stored.repository || config.machine !== stored.machine;
						const next = {
							...stored,
							...config,
							configRevision: stored.configRevision + 1,
							...(retargeted ? { secretToken: null, snapshots: [], snapshotsAt: null, history: [] } : {}),
						};
						clearReviews(thing);
						await record.update(() => next, ctx);
						if (retargeted && stored.secretToken !== null)
							await (await ctx.get(Secrets, {})).keepOnly({ thing }, ctx);
						return toSummary(next);
					}),
				setCredential: ({ credentialHandle, expectedRevision }, ctx) =>
					exclusive(async () => {
						const author = requirePerson();
						const stored = await readStored(ctx);
						requireRevision(stored, expectedRevision);
						requireRepository(stored);
						await withMachineUse(stored.machine as ThingId, ctx);
						const secrets = await ctx.get(Secrets, {});
						const bytes = credentialBytes(staging.take(author, credentialHandle));
						let token: string;
						try {
							token = await putSecretWithRetry(secrets, thing, bytes, ctx);
						} finally {
							bytes.fill(0);
						}
						const next = { ...stored, configRevision: stored.configRevision + 1, secretToken: token };
						clearReviews(thing);
						await record.update(() => next, ctx);
						await secrets.keepOnly({ thing, tokens: [token] }, ctx);
						return toSummary(next);
					}),
				clearCredential: ({ expectedRevision }, ctx) =>
					exclusive(async () => {
						requirePerson();
						const stored = await readStored(ctx);
						requireRevision(stored, expectedRevision);
						await withMachineUse(stored.machine as ThingId, ctx);
						const next = { ...stored, configRevision: stored.configRevision + 1, secretToken: null };
						clearReviews(thing);
						await record.update(() => next, ctx);
						await (await ctx.get(Secrets, {})).keepOnly({ thing }, ctx);
						return toSummary(next);
					}),
			};
		},
	});
});
