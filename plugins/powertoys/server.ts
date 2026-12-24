// Server facet for `rcarmo.powertoys`: registers personal PowerToys preferences and serves
// demand-driven host/process/storage/I/O/runtime/worker/GPU telemetry (`PowertoysSystemMetrics`).

import { allow, constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	HideInvitePreference,
	PowertoysSystemMetrics,
	SystemMetersPreference,
	TimingPanePreference,
} from "./contract.ts";
import { SystemMetricsSampler } from "./system-metrics.ts";

export default defineFacet((host, self) => {
	self.contribute(Preferences, [
		TimingPanePreference,
		SystemMetersPreference,
		ComposerResizePreference,
		HideInvitePreference,
		FocusTitlePreference,
	]);

	let sampler: SystemMetricsSampler | undefined;

	host.serve(
		PowertoysSystemMetrics,
		(_params, _principal, _admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);

			return {
				read: async (_args, ctx) => {
					sampler ??= new SystemMetricsSampler({
						storagePath: () => runtime.value.dataDir,
					});
					const runner = await runtime.value.runner(ctx).catch(() => undefined);
					return sampler.read(
						runtime.value.machine.hostname,
						runner ? { states: runner.state(), pids: runner.pids() } : undefined,
					);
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
