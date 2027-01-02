import { randomInt } from "node:crypto";
import { watch } from "node:fs";
import { join } from "node:path";
import {
	type AdmitSelf,
	allow,
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	int,
	type PersonId,
	type PiRoamPrincipal,
	str,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	callerOfPrincipal,
	Gives,
	OwnerAccess,
	ServerRuntime,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	MachineHosts,
	machineAvailable,
	machineGone,
	machineStatus,
	reconnectMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { broker, brokerBudgets } from "./broker.ts";
import { serveHydraDashboard } from "./catalog.server.ts";
import { connector } from "./connector.ts";
import { Hydra, type HydraId, LinkPath } from "./contract.ts";
import {
	forgetSlot,
	makeSlot,
	pairingPin,
	pinVersion,
	revokePairing,
	statePath,
	withStateDirectory,
} from "./grants.ts";
import {
	bonjourAdvertise,
	directory,
	invite,
	inviteRecord,
	machineLabels,
	setBonjourAdvertise,
	setupMode,
	slotOf,
} from "./invite.ts";
import { messages } from "./messages.ts";
import { emptyReport, reportFollowers } from "./metrics.server.ts";
import { LinkMetrics, type Report } from "./metrics.ts";
import { Targets } from "./own.ts";
import { HydraPanePreference, HydraTimeframePreference } from "./pane-contract.ts";
import { readPath } from "./path.server.ts";
import { hydraPlugin } from "./plugin.ts";
import { serveProvision } from "./provision.server.ts";
import { supervise } from "./supervisor.ts";

async function pairingAuthority(
	person: PersonId | undefined,
	workspace: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
	machine?: HydraId,
) {
	const ownerRequired = () => forbidden("Hydra pairing requires a Pi owner", { message: messages.message("owner") });
	ctx.abortSignal?.throwIfAborted();
	if (!person) throw ownerRequired();
	const key = callerKey({ kind: "person", person, name: "" });
	const access = await ctx.get(OwnerAccess, { callerKey: key });
	const things = await ctx.get(Things, {});
	const answer = await things.answerOf({ workspace, thing: machine ?? workspace, callerKey: key }, ctx);
	if (access.state.value.kind !== "live" || !access.owner.value) throw ownerRequired();
	if (
		machine
			? answer?.kind !== Hydra.name || answer.version !== Hydra.contract.version || !answer.ticks.includes("pair")
			: !answer?.makes?.includes(Hydra.name)
	)
		throw forbidden("Hydra pairing requires edit access here", { message: messages.message("denied") });
	ctx.abortSignal?.throwIfAborted();
}
const Parent = hydraPlugin.local("parent", { version: 1, params: {}, members: { path: str() } });
const Pairing = hydraPlugin.local("pairing", {
	version: 1,
	params: { machine: str() },
	members: {
		paired: bool(),
		setupMode: str(),
		linkPath: LinkPath,
		revision: int(),
		pin: str(),
		suggestedLabel: str(),
		orphanedLabel: str(),
		bonjourAdvertise: bool(),
	},
});
const allowed = allow({});
const denied = deny("Hydra access denied", messages.message("denied"));
// Read the actual worker principal's current answer, never a caller key supplied by the worker. A reference can
// retain its last answers while it loads or fails; those answers do not authorize a channel.
function targetWork(self: AdmitSelf, workspace: WorkspaceId, machine: string, principal: PiRoamPrincipal) {
	if (principal.kind !== "worker") return constant(false);
	const caller = callerOfPrincipal(principal);
	const gives = self.get(Gives, { workspace, callerKey: callerKey(principal) });
	return self.derive([gives.state, gives.answers], ([state, answers]) => {
		const answer = Object.hasOwn(answers, machine) ? answers[machine] : undefined;
		return state.kind === "live" && answer?.kind === Hydra.name && machineAvailable(caller, answer);
	});
}

export default defineFacet((host, self) => {
	serveProvision(host, self);
	// Close local streams under the same lock as owner revocation. Work can
	// remain granted, and the Rust parent's periodic sweep may be delayed.
	const brokers = new Map<string, Set<() => Promise<void>>>();
	const budgets = brokerBudgets();
	const followReports = reportFollowers();
	async function closeBrokers(machine: string) {
		const closed = await Promise.allSettled([...(brokers.get(machine) ?? [])].map((close) => close()));
		if (closed.some((result) => result.status === "rejected")) throw new Error("Hydra broker cleanup failed");
	}
	self.contribute(Preferences, [HydraPanePreference, HydraTimeframePreference]);
	contribute(host, hydraPlugin.id("supervisor"), (part) => {
		const runtime = part.registry(ServerRuntime);
		part.onLive(async (ctx) => {
			if (process.platform !== "linux" || !ctx.abortSignal) return;
			await supervise(directory(runtime.value.dataDir), ctx.abortSignal, (reason) =>
				console.warn(`Hydra: managed parent unavailable (${reason}); retrying.`),
			);
		});
	});
	host.serve(Parent, (_params, self) => ({
		path: self.derive([self.registry(ServerRuntime)], ([runtime]) => directory(runtime.dataDir)),
	}));
	host.serve(Pairing, ({ machine }, self) => {
		const parent = self.get(Parent, {});
		const snapshot = self.writable({ pin: "", revision: 0 });
		const path = self.writable<LinkPath>("loading");
		const mode = self.writable("");
		const labels = self.writable({ suggested: "", orphaned: "" });
		const bonjour = self.writable(false);
		self.open(
			async () => {
				const dir = parent.path.value;
				const life = new AbortController();
				let timer: ReturnType<typeof setTimeout>;
				let running = false;
				let changed = false;
				async function refresh() {
					if (life.signal.aborted) return;
					if (running) {
						changed = true;
						return;
					}
					clearTimeout(timer);
					running = true;
					try {
						const entry = await pairingPin(dir, machine);
						if (life.signal.aborted) return;
						const pin = entry?.generation ?? "";
						if (snapshot.value.pin !== pin) {
							snapshot.set({ pin, revision: pin ? randomInt(1, 2 ** 48 - 1) : 0 });
							path.set(entry ? (entry.usable ? "loading" : "unavailable") : "unpaired");
						}
						const [next, nextMode, nextLabels, nextBonjour] = await Promise.all([
							entry
								? entry.usable
									? readPath(dir, machine, life.signal)
									: ("unavailable" as const)
								: ("unpaired" as const),
							setupMode(dir),
							machineLabels(dir, machine),
							bonjourAdvertise(dir),
						]);
						const current = (await pairingPin(dir, machine))?.generation ?? "";
						if (life.signal.aborted) return;
						mode.set(nextMode);
						labels.set(nextLabels);
						bonjour.set(nextBonjour);
						if (current !== pin) changed = true;
						else path.set(next);
					} catch {
						if (!life.signal.aborted) {
							snapshot.set({ pin: "", revision: 0 });
							path.set("unavailable");
						}
					} finally {
						running = false;
						if (!life.signal.aborted) {
							const delay = changed ? 0 : 3000;
							changed = false;
							timer = setTimeout(() => void refresh(), delay);
						}
					}
				}
				let watcher: ReturnType<typeof watch> | undefined;
				try {
					await withStateDirectory(dir, (root) =>
						withStateDirectory(statePath(root, slotOf(machine)), async (folder) => {
							watcher = watch(statePath(folder, "."), (_event, file) => {
								if (!file || file === "peer" || file === "label" || file === "orphaned-label") void refresh();
							});
							watcher.on("error", () => watcher?.close());
						}),
					);
				} catch {
					/* polling still reports status */
				}
				void refresh();
				return () => {
					life.abort();
					clearTimeout(timer);
					watcher?.close();
				};
			},
			(stop) => stop(),
		);
		return {
			paired: self.derive([snapshot], ([value]) => !!value.pin),
			pin: self.derive([snapshot], ([value]) => value.pin),
			revision: self.derive([snapshot], ([value]) => value.revision),
			setupMode: self.derive([mode], ([value]) => value),
			linkPath: self.derive([path], ([value]) => value),
			suggestedLabel: self.derive([labels], ([value]) => value.suggested),
			orphanedLabel: self.derive([labels], ([value]) => value.orphaned),
			bonjourAdvertise: self.derive([bonjour], ([value]) => value),
		};
	});
	thingServer(host, Hydra, {
		policy: { restrict: {} },
		making: async ({ by, thing, workspace }, ctx) => {
			const authorize = () => pairingAuthority(by.kind === "person" ? by.person : undefined, workspace, ctx);
			await authorize();
			await makeSlot((await ctx.get(Parent, {})).path.value, thing, authorize);
		},
		implement: ({ thing, workspace, self, caller }) => {
			const parent = self.get(Parent, {});
			const runtime = self.registry(ServerRuntime);
			const authorize = (ctx: Ctx<PiRoamPrincipal>) =>
				pairingAuthority(caller.kind === "person" ? caller.person : undefined, workspace, ctx, thing);
			const {
				paired,
				setupMode: mode,
				linkPath,
				revision,
				pin,
				suggestedLabel,
				orphanedLabel,
				bonjourAdvertise: bonjour,
			} = self.get(Pairing, {
				machine: thing,
			});
			const access =
				caller.kind === "person"
					? self.get(OwnerAccess, { callerKey: callerKey({ ...caller, name: "" }) }).owner
					: constant(false);
			return {
				paired,
				setupMode: mode,
				linkPath: caller.kind === "person" ? linkPath : constant("unavailable" as const),
				pairingRevision: self.derive([access, revision], ([isOwner, value]) => (isOwner ? value : 0)),
				// Namespace labels are operator information: owners only, like
				// the revocation revision. Agents and non-owners see neither.
				suggestedLabel: self.derive([access, suggestedLabel], ([isOwner, value]) => (isOwner ? value : "")),
				orphanedLabel: self.derive([access, orphanedLabel], ([isOwner, value]) => (isOwner ? value : "")),
				// Instance configuration is operator information, like the
				// labels: owners only, and only an owner with the pair tick
				// can change it (setBonjourAdvertise below).
				bonjourAdvertise: self.derive([access, bonjour], ([isOwner, value]) => isOwner && value),
				status: self.derive([paired, machineStatus(self, thing)], ([ready, status]) =>
					ready ? status : ("unavailable" as const),
				),
				revoke: async (expected, ctx) => {
					await authorize(ctx);
					const pinAtConfirmation = pin.value;
					const stale = () => forbidden("Hydra pairing changed", { message: messages.message("pairingChanged") });
					if (!expected || expected !== revision.value || !pinAtConfirmation) throw stale();
					const revoked = await revokePairing(
						parent.path.value,
						thing,
						pinAtConfirmation,
						async () => {
							try {
								await closeBrokers(thing);
							} finally {
								await runtime.value.host.root(
									(cleanup) => reconnectMachine(thing, cleanup),
									BACKGROUND_CONTEXT,
								);
							}
						},
						() => authorize(ctx),
					).catch(() => {
						throw forbidden("Hydra revocation failed", { message: messages.message("revokeFailed") });
					});
					if (!revoked) throw stale();
					return null;
				},
				inviteWith: async (options, ctx) => {
					await authorize(ctx);
					return invite(parent.path.value, thing, options, () => authorize(ctx));
				},
				inviteRecord: async (options, ctx) => {
					await authorize(ctx);
					return inviteRecord(parent.path.value, thing, options, () => authorize(ctx));
				},
				invite: async (ctx) => {
					await authorize(ctx);
					return invite(parent.path.value, thing, undefined, () => authorize(ctx));
				},
				setBonjourAdvertise: async (enabled, ctx) => {
					await authorize(ctx);
					await setBonjourAdvertise(parent.path.value, enabled, () => authorize(ctx));
					return null;
				},
			};
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await forgetSlot((await ctx.get(Parent, {})).path.value, thing);
		},
	});
	contribute(host, hydraPlugin.id("connector"), (self) => {
		const parent = self.get(Parent, {});
		self.contribute(
			MachineHosts,
			connector(() => parent.path.value),
		);
	});
	serveHydraDashboard(host);
	host.serve(
		LinkMetrics,
		({ machine, scale }, _principal, _admitted, self) => {
			const parent = self.get(Parent, {});
			const report = self.writable<Report>(emptyReport("loading"));
			const reports = self.open(
				async (ctx) =>
					followReports(parent.path.value, machine, scale, (next) => report.set(next), ctx.abortSignal),
				(follower) => follower.stop(),
			);
			return { report: self.derive([report], ([value]) => value), refresh: () => reports.value.refresh() };
		},
		{
			admit: ({ machine, workspace }, principal, self) => {
				if (principal.kind === "worker") {
					if (workspace !== principal.session) return constant(denied);
					const work = targetWork(self, workspace, machine, principal);
					return self.derive([work], ([admitted]) => (admitted ? allowed : denied));
				}
				const caller = callerOfPrincipal(principal);
				if (caller.kind !== "person") return constant(denied);
				const gives = self.get(Gives, { workspace, callerKey: callerKey(principal) });
				return self.derive([gives.state, gives.answers], ([state, now]) => {
					if (state.kind !== "live") return denied;
					const answer = Object.hasOwn(now, machine) ? now[machine] : undefined;
					return answer?.kind === Hydra.name && answer.ticks.includes("read") ? allowed : denied;
				});
			},
		},
	);
	host.serve(
		Targets,
		({ workspace, machine }, principal, _admitted, self) => {
			const parent = self.get(Parent, {});
			const work = targetWork(self, workspace, machine, principal);
			const reserve = budgets(callerKey(principal), workspace, machine);
			// A fresh worker pool entry gets a distinct reference, never a new pin
			// on an old environment's reconnect. The binding is not authority.
			let boundPin: string | undefined;
			let retired = false;
			const current = () => {
				if (retired || !work.value) return false;
				const next = pinVersion(parent.path.value, machine);
				boundPin ??= next;
				return !!next && boundPin === next;
			};
			const channels = self.open(
				async (ctx) => {
					const dir = parent.path.value;
					if (!work.value) throw new Error("Hydra access denied");
					const opened = await broker(join(dir, "connect"), machine, current, reserve, ctx.abortSignal, () =>
						pinVersion(dir, machine),
					);
					const group = brokers.get(machine) ?? new Set<() => Promise<void>>();
					let closing: Promise<void> | undefined;
					const close = () => {
						retired = true;
						closing ??= opened.close().finally(() => {
							group.delete(close);
							if (group.size === 0) brokers.delete(machine);
						});
						return closing;
					};
					group.add(close);
					brokers.set(machine, group);
					return { open: opened.open, close };
				},
				(opened) => opened.close(),
			);
			self.onLive(async (ctx) => {
				const opened = channels.value;
				// Close on loss of Work or loss of the authority watch, including an attempt being sealed.
				await until(work, (value) => !value, ctx).catch(() => {});
				await opened.close();
			});
			return {
				open: (ctx) => channels.value.open(ctx.abortSignal),
				check: async () => current(),
			};
		},
		{
			admit: ({ workspace, machine }, principal, self) => {
				if (principal.kind !== "worker") return constant(denied);
				return self.derive([targetWork(self, workspace, machine, principal)], ([work]) =>
					work ? allowed : denied,
				);
			},
		},
	);
});
