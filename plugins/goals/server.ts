// Server facet for `rcarmo.goals`: registers `GoalsPanePreference` and serves `GoalsService`
// for global `defaultModel` preferences and `SessionModels` (`listOffers`) validation.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	allow,
	type Ctx,
	constant,
	defineFacet,
	forbidden,
	type Host,
	type PiRoamPrincipal,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { listOffers } from "@earendil-works/pi-roam/v1/server/providers";
import { GoalsPanePreference, GoalsService, type GoalsSettings } from "./contract.ts";

interface StoredGoalsConfig {
	readonly defaultModel: ModelChoice | null;
}

function readStoredConfig(dataDir: string): StoredGoalsConfig {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "rcarmo.goals.json"), "utf-8")) as {
			defaultModel?: unknown;
		};
		const dm = raw?.defaultModel;
		if (
			dm &&
			typeof dm === "object" &&
			typeof (dm as Record<string, unknown>).provider === "string" &&
			typeof (dm as Record<string, unknown>).model === "string" &&
			typeof (dm as Record<string, unknown>).thinking === "string"
		) {
			return { defaultModel: dm as ModelChoice };
		}
	} catch {
		// Default when absent or unreadable.
	}
	return { defaultModel: null };
}

function writeStoredConfig(dataDir: string, next: StoredGoalsConfig): void {
	mkdirSync(dataDir, { recursive: true });
	const target = join(dataDir, "rcarmo.goals.json");
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(next, null, 2), "utf-8");
	renameSync(tmp, target);
}

async function assertModelOfferedToWorkspace(
	serverHost: Host<PiRoamPrincipal>,
	workspace: WorkspaceId,
	agents: "own" | "new",
	model: ModelChoice,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const offered = await serverHost.root(
		async (root) => listOffers(await root.get(SessionModels, { workspace, agents }), model, root),
		ctx,
	);
	if (!offered) {
		throw forbidden(
			`rcarmo.goals: model ${model.model} (${model.provider}) is not offered at workspace ${workspace}`,
		);
	}
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [GoalsPanePreference]);

	let cached: StoredGoalsConfig | undefined;
	let revision = 1;
	const revisionListeners = new Set<(rev: number) => void>();

	const bumpRevision = () => {
		revision += 1;
		for (const fn of revisionListeners) fn(revision);
	};

	const ensureConfig = (dataDir: string): StoredGoalsConfig => {
		cached ??= readStoredConfig(dataDir);
		return cached;
	};

	host.serve(
		GoalsService,
		(_params, principal, _admitted, svcSelf) => {
			const runtime = svcSelf.registry(ServerRuntime);
			const things = svcSelf.get(Things, {});
			const isPerson = principal?.kind === "person";
			const revCell = svcSelf.writable(revision);

			svcSelf.onLive(async (ctx) => {
				revCell.set(revision);
				const listener = (r: number) => revCell.set(r);
				revisionListeners.add(listener);
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					revisionListeners.delete(listener);
				}
			});

			const readSettingsWithWorkspace = async (callCtx: Ctx<PiRoamPrincipal>): Promise<GoalsSettings> => {
				const cfg = ensureConfig(runtime.value.dataDir);
				const piWorkspace = isPerson ? await things.pi({}, callCtx).catch(() => undefined) : undefined;
				return {
					...(piWorkspace ? { piWorkspace } : {}),
					defaultModel: cfg.defaultModel,
				};
			};

			return {
				revision: svcSelf.derive([revCell], ([r]) => r),
				settings: async (_args, callCtx) => readSettingsWithWorkspace(callCtx),
				configure: async (patch, callCtx) => {
					// Persons are admitted by admitOwner; workers can read settings and check their own offers.
					if (callCtx.principal?.kind !== "person") {
						throw forbidden("rcarmo.goals: only the machine owner can change Goals defaults");
					}
					ensureConfig(runtime.value.dataDir);
					if (patch.defaultModel !== undefined) {
						if (patch.defaultModel !== null) {
							const piWs = await things.pi({}, callCtx);
							await assertModelOfferedToWorkspace(runtime.value.host, piWs, "new", patch.defaultModel, callCtx);
						}
						const next: StoredGoalsConfig = { defaultModel: patch.defaultModel };
						writeStoredConfig(runtime.value.dataDir, next);
						cached = next;
						bumpRevision();
					}
					return readSettingsWithWorkspace(callCtx);
				},
				validateSessionModel: async ({ session, model }, callCtx) => {
					if (callCtx.principal?.kind === "worker" && callCtx.principal.session !== session) {
						throw forbidden("rcarmo.goals: a worker can only check models for its own session");
					}
					await assertModelOfferedToWorkspace(runtime.value.host, session, "own", model, callCtx);
					return { ok: true };
				},
			};
		},
		{
			admit: (params, principal, admitSelf) =>
				principal?.kind === "worker" || principal?.kind === "server"
					? constant(allow({}))
					: admitOwner(params, principal, admitSelf),
		},
	);
});
