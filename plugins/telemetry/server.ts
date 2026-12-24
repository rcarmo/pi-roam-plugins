// Server facet for `rcarmo.telemetry`: serves the owner-only `TelemetryAdmin` configuration/status
// contract and contributes the Graphite / VictoriaMetrics remote exporter into `rcarmo.usage.exporters`.

import { allow, constant, contribute, defineFacet, deny, plugin, type TableItem } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type { UsageExporter } from "../usage/contract.server.ts";
import {
	DEFAULT_CARBON_PORT,
	DEFAULT_INTERVAL_MINUTES,
	DEFAULT_METRIC_PREFIX,
	DEFAULT_QUERY_PORT,
	TelemetryAdmin,
	type TelemetryStatus,
	TelemetryWorkerReader,
	WEEKLY_WINDOW_DAYS,
} from "./contract.ts";
import { telemetryPlugin } from "./plugin.ts";
import { TokenTelemetryService } from "./service.ts";

// Bound by Chord registry name `"rcarmo.usage.exporters"` (v1) for loose coupling with `rcarmo.usage`.
const UsageExporters = plugin("rcarmo.usage").registry<
	readonly UsageExporter[],
	ReadonlyMap<string, TableItem<UsageExporter>>
>("exporters", { version: 1 });

const INITIAL_STATUS: TelemetryStatus = {
	config: {
		enabled: false,
		host: "",
		port: DEFAULT_CARBON_PORT,
		queryPort: DEFAULT_QUERY_PORT,
		prefix: DEFAULT_METRIC_PREFIX,
		instance: "piroam",
		intervalMinutes: DEFAULT_INTERVAL_MINUTES,
	},
	metricPrefix: `${DEFAULT_METRIC_PREFIX}.piroam.usage`,
	pendingSeries: 0,
	queuedBatches: 0,
	queuedBytes: 0,
	lastSuccess: null,
	lastError: null,
	droppedBatches: 0,
};

export default defineFacet((host) => {
	let activeService: TokenTelemetryService | undefined;
	const statusCell = {
		current: INITIAL_STATUS,
		listeners: new Set<() => void>(),
	};

	const refreshWatchables = async () => {
		if (!activeService) return;
		const status = await activeService.status();
		statusCell.current = status;
		for (const notify of statusCell.listeners) notify();
	};

	contribute(host, telemetryPlugin.id("service"), (self) => {
		const runtime = self.registry(ServerRuntime);

		const ensureService = (): TokenTelemetryService => {
			if (!activeService) {
				const { dataDir, machine } = runtime.value;
				activeService = new TokenTelemetryService({
					dataDir,
					defaultInstance: machine.hostname,
					onChange: () => {
						void refreshWatchables().catch(() => {});
					},
				});
			}
			return activeService;
		};

		const exporter: UsageExporter = {
			id: "rcarmo.telemetry",
			status: async () => {
				const st = await ensureService().status();
				const hostStr = st.config.host.trim();
				return {
					configured: Boolean(hostStr),
					label: hostStr ? `${hostStr}:${st.config.queryPort}` : "Host not configured",
				};
			},
			subscribe: (listener) => {
				statusCell.listeners.add(listener);
				return () => {
					statusCell.listeners.delete(listener);
				};
			},
			recordDeltas: async (records) => {
				await ensureService().recordUsageDeltas(records);
			},
			queryRemote: async ({ scope, windowDays }) => {
				const svc = ensureService();
				const cfg = await svc.config();
				if (!cfg.host.trim()) return null;
				const weekly = await svc.queryWeekly(scope, windowDays);
				if (weekly.backend === "unconfigured") return null;
				const backendTitle = weekly.backend === "victoriametrics" ? "VictoriaMetrics" : "Graphite";
				return {
					scope,
					windowDays,
					source: weekly.backend,
					remoteAvailable: true,
					remoteConfigured: true,
					remoteLabel: `${backendTitle} · ${cfg.host}:${cfg.queryPort}`,
					targetLabel: weekly.targetLabel,
					startDate: weekly.startDate,
					endDate: weekly.endDate,
					generatedAt: weekly.generatedAt,
					observedFirst: weekly.observedFirst,
					observedLast: weekly.observedLast,
					days: weekly.days,
					series: weekly.series,
					instances: weekly.instances,
					totals: weekly.totals,
					cacheRebills: [],
				};
			},
		};

		self.contribute(UsageExporters, [exporter]);

		self.open(
			async () => {
				const service = ensureService();
				await service.start();
				await refreshWatchables();
				return service;
			},
			async (service) => {
				if (activeService === service) activeService = undefined;
				await service.close();
			},
		);
	});

	host.serve(
		TelemetryAdmin,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const statusWatchable = self.writable(statusCell.current);
			const onUpdate = () => statusWatchable.set(statusCell.current);

			self.onLive(async (ctx) => {
				statusCell.listeners.add(onUpdate);
				statusWatchable.set(statusCell.current);
				try {
					await new Promise<void>((resolve) => {
						if (ctx.abortSignal?.aborted) {
							resolve();
							return;
						}
						ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
					});
				} finally {
					statusCell.listeners.delete(onUpdate);
				}
			});

			const requireService = (): TokenTelemetryService => {
				if (!activeService) {
					const { dataDir, machine } = runtime.value;
					activeService = new TokenTelemetryService({
						dataDir,
						defaultInstance: machine.hostname,
						onChange: () => {
							void refreshWatchables().catch(() => {});
						},
					});
				}
				return activeService;
			};

			return {
				status: self.derive([statusWatchable], ([value]) => value),
				configure: async (next) => {
					const status = await requireService().configure(next);
					await refreshWatchables();
					return status;
				},
				test: async (draft) => {
					const queryBackend = await requireService().test(draft);
					return { ok: true, queryBackend };
				},
				flushNow: async () => {
					const svc = requireService();
					const flushedBatches = await svc.flush(true);
					const status = await svc.status();
					await refreshWatchables();
					return { flushedBatches, status };
				},
				discard: async ({ confirmed }) => {
					const status = await requireService().discard(confirmed);
					await refreshWatchables();
					return status;
				},
				queryWeekly: async ({ scope, windowDays }) =>
					requireService().queryWeekly(scope, windowDays ?? WEEKLY_WINDOW_DAYS),
			};
		},
		{ admit: admitOwner },
	);

	host.serve(
		TelemetryWorkerReader,
		() => ({
			status: async () => (activeService ? activeService.status() : statusCell.current),
		}),
		{
			admit: (_params, principal) =>
				principal?.kind === "worker" || principal?.kind === "server"
					? constant(allow({}))
					: constant(deny("rcarmo.telemetry: worker reader only")),
		},
	);
});
