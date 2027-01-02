import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	contribute,
	deny,
	type FacetHost,
	type FacetSelf,
	forbidden,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	type Static,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	callerKey,
	OwnerAccess,
	RemoteExecutionEnv,
	RequestOutcomeOf,
	raiseAsServer,
	ServerRuntime,
	serveRequestTypes,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { Hydra } from "./contract.ts";
import { pairingPin } from "./grants.ts";
import { listHandoffs, readHandoff, runHandoff } from "./handoff.server.ts";
import {
	directory,
	installationBlock,
	type ProvisionDistribution,
	provisionDistribution,
	provisionInvitation,
} from "./invite.ts";
import { hydraPlugin } from "./plugin.ts";
import { type Proposal, Provision, ProvisionReview, type ProvisionStatus, reviewMs } from "./provision-contract.ts";
import { type InstallTransport, machineInstaller } from "./provision-transport.server.ts";
import { suggestedNamespaceLabel, validExecutionUser, validNamespaceLabel } from "./setup.ts";

type Selection = Static<typeof Proposal>;
type Operation = Selection & {
	readonly session: SessionId;
	readonly expires: number;
	status: ProvisionStatus;
};

// Reserve the slot before dispatch, recheck admission before handing over the
// record, and retire only this attempt's ticket. Never retry a lost dispatch.
export async function executeInstall(
	dir: string,
	machine: Selection["machine"],
	setup: ProvisionDistribution,
	label: string,
	install: InstallTransport,
	authorise: () => Promise<void>,
	ctx: Context,
): Promise<ProvisionStatus> {
	let invitation: Awaited<ReturnType<typeof provisionInvitation>>;
	try {
		ctx.abortSignal?.throwIfAborted();
		invitation = await provisionInvitation(dir, machine, setup, label, authorise);
	} catch {
		return "refused";
	}
	let handedOff = false;
	let status: ProvisionStatus = "refused";
	try {
		await authorise();
		ctx.abortSignal?.throwIfAborted();
		status = "failed";
		const { base, x64, arm64 } = setup;
		const ok = await install(
			{ base, x64, arm64 },
			async () => {
				await invitation.validate();
				await authorise();
				ctx.abortSignal?.throwIfAborted();
				if (handedOff) throw refused();
				handedOff = true;
				return invitation.record;
			},
			ctx,
		);
		// An exit without parent confirmation does not establish a pairing.
		if (handedOff) {
			const pinned = (await pairingPin(dir, machine))?.usable === true;
			status = ok && pinned ? "paired" : ok || pinned ? "unknown" : "failed";
		}
	} catch {
		// Never forward transport errors or output. They can contain the record.
		if (handedOff) status = "unknown";
	}
	try {
		await invitation.retire();
	} catch {
		return "unknown";
	}
	return status;
}

function refused() {
	return forbidden("Hydra provisioning is not available for these machines in this session.");
}

export function serveProvision(host: FacetHost<PiRoamPrincipal>, self: FacetSelf): void {
	serveRequestTypes(self, [ProvisionReview]);
	let services: { runtime: () => ServerRuntime; keep: () => MachineKeep; lifetime: AbortSignal } | undefined;
	contribute(host, hydraPlugin.id("provision-lifetime"), (part) => {
		const runtime = part.registry(ServerRuntime);
		const keep = part.registry(MachineConnections);
		part.open(
			async () => {
				const life = new AbortController();
				services = { runtime: () => runtime.value, keep: () => keep.value, lifetime: life.signal };
				return life;
			},
			(stop) => {
				services = undefined;
				stop.abort();
			},
		);
	});
	const operations = new Map<string, Operation>();
	const active = new Set<string>();

	async function authority(operation: Selection & { session: SessionId }, owner: PersonId, ctx: Ctx<PiRoamPrincipal>) {
		const { session: workspace, machine, transport } = operation;
		const principal = { kind: "worker", session: workspace } as const;
		const personKey = callerKey({ kind: "person", person: owner, name: "" });
		const things = await ctx.get(Things, {});
		const ownerAccess = await ctx.get(OwnerAccess, { callerKey: personKey });
		const answer = (thing: typeof machine | NonNullable<typeof transport>, key: typeof personKey) =>
			things.answerOf({ workspace, thing, callerKey: key }, ctx);
		const [slot, target, workerSlot, workerTarget, places] = await Promise.all([
			answer(machine, personKey),
			transport === undefined ? undefined : answer(transport, personKey),
			answer(machine, callerKey(principal)),
			transport === undefined ? undefined : answer(transport, callerKey(principal)),
			things.archivedOf({ workspaces: [workspace] }, ctx),
		]);
		if (
			ownerAccess.state.value.kind !== "live" ||
			!ownerAccess.owner.value ||
			things.restoring.value ||
			places[0]?.workspace !== workspace ||
			places[0].archived ||
			slot?.kind !== Hydra.name ||
			slot.version !== Hydra.contract.version ||
			!slot.ticks.includes("pair") ||
			workerSlot?.kind !== Hydra.name ||
			workerSlot.version !== slot.version ||
			!workerSlot.ticks.includes("work")
		)
			throw refused();
		if (
			transport !== undefined &&
			(target?.implements !== Machine.name ||
				target.kind === ThisDevice.name ||
				!target.ticks.includes("use") ||
				workerTarget?.kind !== target.kind ||
				workerTarget.implements !== Machine.name ||
				workerTarget.version !== target.version ||
				!workerTarget.ticks.includes("work") ||
				String(machine) === String(transport))
		)
			throw refused();
		ctx.abortSignal?.throwIfAborted();
		return { target, slot };
	}

	host.serve(
		Provision,
		(_params, principal) => {
			return {
				handoffs: async (ctx) => {
					if (principal.kind !== "worker" || !services) throw refused();
					const dir = directory(services.runtime().dataDir);
					const handoffs = (await listHandoffs(dir))
						.filter((item) => item.workspace === principal.session)
						.map(({ id, label, delivery }) => ({ id, label, delivery }));
					ctx.abortSignal?.throwIfAborted();
					return { handoffs };
				},
				propose: async (input, ctx) => {
					if (principal.kind !== "worker" || !services) throw refused();
					const { transport, handoff } = input;
					if ((transport === undefined) === (handoff === undefined)) throw refused();
					const executionUser = input.execution_user === "pi-hydra" ? "" : (input.execution_user ?? "");
					if (!validExecutionUser(executionUser)) throw refused();
					if (input.namespace_label && !validNamespaceLabel(input.namespace_label)) throw refused();
					const { runtime, keep, lifetime } = services;
					const parentDir = () => directory(runtime().dataDir);
					const session = principal.session;
					const operation: Operation = {
						...input,
						session,
						status: "awaiting approval",
						expires: Date.now() + reviewMs,
					};
					const things = await ctx.get(Things, {});
					const owner = await things.owner({}, ctx);
					const { target, slot } = await authority(operation, owner, ctx);
					const dir = parentDir();
					const setup = await provisionDistribution(dir, input.machine).catch(() => {
						throw refused();
					});
					const label = input.namespace_label || suggestedNamespaceLabel(undefined, setup.peer);
					for (const [id, entry] of operations) {
						if (entry.expires + 15 * 60_000 < Date.now()) operations.delete(id);
					}
					const profile =
						handoff === undefined ? undefined : await readHandoff(dir, handoff).catch(() => undefined);
					if (handoff !== undefined && profile?.workspace !== session) throw refused();
					const lock = transport ?? `handoff:${profile?.id}`;
					if (active.has(input.machine) || active.has(lock) || operations.size >= 128) throw refused();
					active.add(input.machine);
					active.add(lock);
					const id = randomUUID();
					const release = () => {
						active.delete(input.machine);
						active.delete(lock);
					};
					// Profiles can wait for first boot. Leave time to retire the invitation before expiry.
					const installMs = profile ? 9 * 60_000 : 180_000;
					try {
						let checkTransport: (ctx: Context) => Promise<void>;
						let install: InstallTransport;
						const transportReview: {
							transport?: NonNullable<typeof transport>;
							handoff?: string;
							destination?: string;
							delivery?: "private-stdin" | "retained-payload";
							transportName: string;
							transportKind: string;
						} = profile
							? {
									handoff: profile.id,
									transportName: profile.label,
									transportKind: "handoff",
									destination: profile.destination,
									delivery: profile.delivery,
								}
							: {
									...(transport === undefined ? {} : { transport }),
									transportName: target?.name ?? "",
									transportKind: target?.kind ?? "",
								};
						if (profile) {
							checkTransport = async (c) => {
								const current = await readHandoff(dir, profile.id);
								if (current.revision !== profile.revision || current.workspace !== session) throw refused();
								c.abortSignal?.throwIfAborted();
							};
							install = async (archive, stdin, c) => {
								await checkTransport(c);
								const record = await stdin();
								await checkTransport(c);
								const result = await runHandoff(
									profile,
									`${installationBlock(archive, executionUser, label, record.trimEnd())}\n`,
									c,
								);
								// The runner may have submitted an irreversible remote operation even when it exits non-zero.
								if (!result) throw refused();
								if (profile.delivery === "retained-payload") {
									// A first-boot runner can report that it submitted the job before the guest comes up.
									while (!(await pairingPin(dir, input.machine))?.usable) {
										await delay(2_000, undefined, { signal: c.abortSignal });
									}
								}
								c.abortSignal?.throwIfAborted();
								return true;
							};
						} else {
							if (!transport || !target) throw refused();
							// A name and Thing ID survive an SSH address or credential change; the kept connection does not.
							const reach = async (c: Context) => {
								const remote = await keep().reach(transport, target.kind, c);
								if (remote?.platform !== "posix" || !(remote.env instanceof RemoteExecutionEnv))
									throw refused();
								return remote.env.connection;
							};
							const preflight = withAbortSignal(AbortSignal.timeout(15_000), ctx);
							const connection = await reach(preflight);
							const connectionSession = await awaitWithContext(connection.session(), preflight);
							checkTransport = async (c) => {
								if (
									(await reach(c)) !== connection ||
									(await awaitWithContext(connection.session(), c)) !== connectionSession
								)
									throw refused();
							};
							install = async (archive, stdin, c) => {
								await checkTransport(c);
								return machineInstaller(connection, executionUser, label)(
									archive,
									async () => {
										await checkTransport(c);
										return stdin();
									},
									c,
								);
							};
						}
						await authority(operation, owner, ctx);
						const { request } = await raiseAsServer(
							things,
							ProvisionReview,
							{
								workspace: session,
								input: {
									machine: input.machine,
									machineName: slot.name,
									...transportReview,
									...(executionUser ? { execution_user: executionUser } : {}),
									...(label ? { namespace_label: label } : {}),
								},
								by: { kind: "agent", session },
								to: [owner],
								why: "Install the verified Hydra release and pair this machine once.",
								key: id,
							},
							ctx,
						);
						operations.set(id, operation);
						const signal = AbortSignal.any([lifetime, AbortSignal.timeout(reviewMs)]);
						void runtime()
							.host.root(
								async (run) => {
									const review = withAbortSignal(signal, run);
									const ref = await run.get(RequestOutcomeOf, { request });
									const answer = await until(ref.outcome, (state) => state.kind !== "open", review);
									if (
										answer.kind !== "resolved" ||
										answer.answers.length !== 1 ||
										answer.answers[0]?.person !== owner ||
										answer.answers[0].answer === null ||
										typeof answer.answers[0].answer !== "object" ||
										!("allow" in answer.answers[0].answer) ||
										answer.answers[0].answer.allow !== true ||
										Date.now() >= operation.expires
									) {
										operation.status = "refused";
										return;
									}
									await runtime().host.root(
										async (installCtx) => {
											const check = async () => {
												const current = await authority(operation, owner, installCtx);
												if (
													current.target?.kind !== target?.kind ||
													current.target?.version !== target?.version ||
													current.target?.name !== target?.name ||
													current.slot.name !== slot.name ||
													parentDir() !== dir
												)
													throw refused();
											};
											await check();
											await checkTransport(installCtx);
											operation.status = "installing";
											operation.status = await executeInstall(
												dir,
												input.machine,
												setup,
												label,
												install,
												check,
												installCtx,
											);
										},
										withAbortSignal(AbortSignal.timeout(installMs), run),
									);
								},
								withAbortSignal(
									AbortSignal.any([lifetime, AbortSignal.timeout(reviewMs + installMs)]),
									BACKGROUND_CONTEXT,
								),
							)
							.catch(() => {
								operation.status = operation.status === "installing" ? "failed" : "refused";
							})
							.finally(release);
						return { operation: id };
					} catch {
						release();
						throw refused();
					}
				},
				status: async ({ operation }, ctx) => {
					const entry = operations.get(operation);
					if (principal.kind !== "worker" || !entry || entry.session !== principal.session) throw refused();
					const things = await ctx.get(Things, {});
					const visible = await things.answerOf(
						{ thing: entry.machine, workspace: entry.session, callerKey: callerKey(principal) },
						ctx,
					);
					if (visible?.kind !== Hydra.name || !visible.ticks.includes("work")) throw refused();
					return { status: entry.status };
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({}) : deny("Session worker required")),
		},
	);
}
