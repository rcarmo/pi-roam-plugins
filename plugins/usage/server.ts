// Server facet for `rcarmo.usage`: manages the 30-day local SQLite usage & prompt-cache ledger,
// serves `UsageExporters` for loosely-coupled remote shippers (`rcarmo.telemetry`), serves `UsageAdmin`
// for the Usage charts pane, and serves `SessionUsageFeed` for session workers and Code Mode inspection.

import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	type Ctx,
	checkValue,
	collectedByKey,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	type Host,
	type PiRoamPrincipal,
	type SessionId,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, OwnerAccess, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { type UsageExporter, UsageExporters } from "./contract.server.ts";
import {
	DEFAULT_WINDOW_DAYS,
	normalizeUsageSlug,
	UsageAdmin,
	type UsageLiveStatus,
	UsagePanePreference,
	type UsageReport,
	UsageReportSchema,
} from "./contract.ts";
import { SessionUsageFeed, type WorkerUsageCounter } from "./own.ts";
import { usagePlugin } from "./plugin.ts";
import { LocalUsageStore } from "./store.ts";

export function providerSlugFromKind(kind: string | undefined, name?: string | undefined): string | undefined {
	if (!kind) return undefined;
	if (kind === "pi.providers.compatible") {
		return name?.trim() ? normalizeUsageSlug(name) : "compatible";
	}
	if (kind.startsWith("pi.providers.")) {
		return normalizeUsageSlug(kind.slice("pi.providers.".length));
	}
	if (kind === "pi.radius.models") {
		return "radius";
	}
	if (kind.endsWith(".faux") || kind === "faux") {
		return name?.trim() ? normalizeUsageSlug(name) : "faux";
	}
	const dot = kind.lastIndexOf(".");
	return dot > 0 && dot < kind.length - 1 ? normalizeUsageSlug(kind.slice(dot + 1)) : normalizeUsageSlug(kind);
}

async function resolveProviderSlug(
	serverHost: Host<PiRoamPrincipal>,
	store: LocalUsageStore,
	counter: WorkerUsageCounter,
): Promise<string> {
	if (counter.providerRef === "unattributed") return "unattributed";
	const cached = store.providerSlug(counter.providerRef);
	if (cached) return cached;

	const fromWorker = providerSlugFromKind(counter.providerKind, counter.providerName);
	if (fromWorker) {
		store.saveProviderSlug(counter.providerRef, fromWorker);
		return fromWorker;
	}

	const resolved = await serverHost
		.root(async (rootCtx) => {
			try {
				const things = await rootCtx.get(Things, {});
				const thing = counter.providerRef as ThingId;
				const kind = await things.kindOf({ thing }, rootCtx);
				if (!kind) return undefined;
				const name =
					kind === "pi.providers.compatible" || kind.endsWith(".faux")
						? ((await things.nameOf({ thing }, rootCtx)) ?? undefined)
						: undefined;
				return providerSlugFromKind(kind, name ?? counter.providerName);
			} catch {
				return undefined;
			}
		}, BACKGROUND_CONTEXT)
		.catch(() => undefined);

	const finalSlug = resolved ?? normalizeUsageSlug(counter.providerRef);
	store.saveProviderSlug(counter.providerRef, finalSlug);
	return finalSlug;
}

async function mayReadAllDetails(ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	const { principal } = ctx;
	// An unscoped local call and the server principal are trusted internal callers.
	if (principal === undefined || principal.kind === "server") return true;
	if (principal.kind !== "person") return false;
	try {
		const { owner } = await ctx.get(OwnerAccess, { callerKey: callerKey(principal) });
		return owner.value === true;
	} catch {
		ctx.abortSignal?.throwIfAborted();
		return false;
	}
}

async function mayReadSession(session: string, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	const { principal } = ctx;
	if (principal?.kind !== "person") return false;
	try {
		const { answer } = await ctx.get(SessionAccess, {
			session: session as SessionId,
			callerKey: callerKey(principal),
		});
		return (await until(answer, (given) => given !== undefined, ctx))?.ticks.includes("read") === true;
	} catch {
		ctx.abortSignal?.throwIfAborted();
		return false;
	}
}

function aggregateObservationBounds(days: UsageReport["days"]) {
	// Unscoped readers need day-level coverage, not the timestamp of a contributing turn.
	const first = days.find((day) => day.observed);
	const last = days.findLast((day) => day.observed);
	return {
		observedFirst: first ? `${first.day}T00:00:00.000Z` : null,
		observedLast: last ? `${last.day}T00:00:00.000Z` : null,
	};
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [UsagePanePreference]);

	host.serve(UsageExporters, {
		compose: (table, { report }) => collectedByKey(table, (exporter) => exporter.id, report),
	});

	let activeStore: LocalUsageStore | undefined;
	let activeHostname = "This instance";
	let currentExporters: readonly UsageExporter[] = [];

	const liveState: {
		status: UsageLiveStatus;
		listeners: Set<() => void>;
	} = {
		status: {
			revision: 0,
			remoteAvailable: false,
			remoteConfigured: false,
			remoteLabel: null,
		},
		listeners: new Set(),
	};

	const notifyStatus = () => {
		for (const fn of liveState.listeners) fn();
	};

	const refreshRemoteStatus = async () => {
		const primary = currentExporters[0];
		if (!primary) {
			liveState.status = {
				revision: liveState.status.revision + 1,
				remoteAvailable: false,
				remoteConfigured: false,
				remoteLabel: null,
			};
			notifyStatus();
			return;
		}
		try {
			const st = await primary.status();
			liveState.status = {
				revision: liveState.status.revision + 1,
				remoteAvailable: true,
				remoteConfigured: st.configured,
				remoteLabel: st.label,
			};
		} catch {
			liveState.status = {
				revision: liveState.status.revision + 1,
				remoteAvailable: true,
				remoteConfigured: false,
				remoteLabel: null,
			};
		}
		notifyStatus();
	};

	const ensureStore = (dataDir: string, hostname?: string): LocalUsageStore => {
		if (hostname) activeHostname = hostname;
		if (!activeStore) {
			const dbPath = join(dataDir, "usage", "ledger.sqlite");
			const legacyDbPath = join(dataDir, "telemetry", "usage.sqlite");
			activeStore = new LocalUsageStore(dbPath, legacyDbPath);
		}
		return activeStore;
	};

	contribute(host, usagePlugin.id("service"), (svcSelf) => {
		const runtime = svcSelf.registry(ServerRuntime);
		const exportersReg = svcSelf.registry(UsageExporters);
		let unsubExporters: (() => void)[] = [];

		const syncExporters = () => {
			for (const u of unsubExporters) u();
			unsubExporters = [];
			const map = exportersReg.value;
			currentExporters = map ? [...map.values()].map((item) => item.value) : [];
			for (const exp of currentExporters) {
				if (exp.subscribe) {
					unsubExporters.push(
						exp.subscribe(() => {
							void refreshRemoteStatus();
						}),
					);
				}
			}
			void refreshRemoteStatus();
		};

		svcSelf.on(exportersReg, () => syncExporters());

		svcSelf.open(
			async () => {
				const { dataDir, machine } = runtime.value;
				const store = ensureStore(dataDir, machine.hostname);
				syncExporters();
				return store;
			},
			async (store) => {
				for (const u of unsubExporters) u();
				unsubExporters = [];
				if (activeStore === store) activeStore = undefined;
				store.close();
			},
		);
	});

	// Serve `UsageAdmin` to signed-in persons (viewers & owners) for the Usage charts pane.
	host.serve(
		UsageAdmin,
		(_params, _principal, _admitted, adminSelf) => {
			const runtime = adminSelf.registry(ServerRuntime);
			const statusCell = adminSelf.writable(liveState.status);
			const push = () => statusCell.set(liveState.status);

			adminSelf.onLive(async (ctx) => {
				liveState.listeners.add(push);
				push();
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					liveState.listeners.delete(push);
				}
			});

			return {
				status: adminSelf.derive([statusCell], ([s]) => s),
				queryUsage: async ({ scope, windowDays, session }, ctx) => {
					const primaryExporter = currentExporters[0];
					// A session query is always local. Fetch aggregate remote data before the live owner check.
					const remote =
						session === undefined && scope === "all" && primaryExporter && liveState.status.remoteConfigured
							? await primaryExporter.queryRemote({ scope, windowDays })
							: null;
					const readAllDetails = await mayReadAllDetails(ctx);
					if (session !== undefined && !readAllDetails && !(await mayReadSession(session, ctx))) {
						throw forbidden("usage: session read access required");
					}

					const { dataDir, machine } = runtime.value;
					const store = ensureStore(dataDir, machine.hostname);
					const local = store.queryReport({
						windowDays,
						...(session !== undefined ? { session } : {}),
						includeAggregateRebills: readAllDetails,
						targetLabel: session ? `Session ${session.slice(0, 8)}` : activeHostname,
						remoteAvailable: liveState.status.remoteAvailable,
						remoteConfigured: liveState.status.remoteConfigured,
						remoteLabel: liveState.status.remoteLabel,
					});
					// Consume only aggregate fields from the exporter. Rebill details always come from the local policy above.
					const report = remote
						? {
								...local,
								scope,
								source: remote.source,
								remoteAvailable: true,
								remoteConfigured: true,
								targetLabel: remote.targetLabel,
								startDate: remote.startDate,
								endDate: remote.endDate,
								generatedAt: remote.generatedAt,
								observedFirst: remote.observedFirst,
								observedLast: remote.observedLast,
								days: remote.days,
								series: remote.series,
								instances: remote.instances,
								totals: remote.totals,
							}
						: local;
					// Chord checks arguments, not method results. Refuse non-contract fields nested in the aggregate.
					if (remote && checkValue(UsageReportSchema, report)) {
						throw new Error("usage: invalid remote aggregate report");
					}
					return session === undefined && !readAllDetails
						? { ...report, ...aggregateObservationBounds(report.days) }
						: report;
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "person" || principal?.kind === "server" || principal === undefined
					? constant(allow({}))
					: constant(deny("usage: signed-in readers only")),
		},
	);

	// Serve `SessionUsageFeed` to session workers (`principal.kind === "worker"`).
	host.serve(
		SessionUsageFeed,
		(_params, principal, { session }, feedSelf) => {
			const runtime = feedSelf.registry(ServerRuntime);
			const epochCell = feedSelf.writable(1);

			return {
				epoch: feedSelf.derive([epochCell], ([n]) => n),
				report: async ({ baseline, counters, rebills }) => {
					if (
						principal.kind === "worker" &&
						rebills?.some(
							(event) =>
								event.session !== session || event.id !== `${session}:${event.conversation}:${event.entryId}`,
						)
					) {
						throw forbidden("usage: cache re-bill events must belong to the calling session");
					}
					const { dataDir, machine } = runtime.value;
					const store = ensureStore(dataDir, machine.hostname);

					const resolvedCounters = await Promise.all(
						counters.map(async (c) => ({
							id: c.id,
							provider: await resolveProviderSlug(runtime.value.host, store, c),
							model: normalizeUsageSlug(c.model),
							...(c.latestAt !== undefined ? { latestAt: c.latestAt } : {}),
							usage: c.usage,
						})),
					);

					const deltas = store.ingestCounters(session, resolvedCounters, {
						baseline: Boolean(baseline),
					});

					if (rebills && rebills.length > 0) {
						store.recordRebills(rebills);
					}

					if (deltas.length > 0) {
						for (const exp of currentExporters) {
							await exp.recordDeltas(deltas).catch(() => {});
						}
					}

					if (deltas.length > 0 || (rebills && rebills.length > 0)) {
						liveState.status = {
							...liveState.status,
							revision: liveState.status.revision + 1,
						};
						notifyStatus();
					}
					return null;
				},
				readLedger: async ({ windowDays, sessionOnly }) => {
					const { dataDir, machine } = runtime.value;
					const store = ensureStore(dataDir, machine.hostname);
					const report = store.queryReport({
						windowDays: windowDays ?? DEFAULT_WINDOW_DAYS,
						includeAggregateRebills: principal.kind === "server",
						...(sessionOnly ? { session } : {}),
						targetLabel: sessionOnly ? `Session ${session.slice(0, 8)}` : activeHostname,
						remoteAvailable: liveState.status.remoteAvailable,
						remoteConfigured: liveState.status.remoteConfigured,
						remoteLabel: liveState.status.remoteLabel,
					});
					return !sessionOnly && principal.kind !== "server"
						? { ...report, ...aggregateObservationBounds(report.days) }
						: report;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal?.kind === "worker" || principal?.kind === "server"
						? allow({ session: principal.kind === "worker" ? principal.session : "server" })
						: deny("usage: session workers only"),
				),
		},
	);
});
