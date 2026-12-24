// Worker facet for `rcarmo.telemetry`: exposes `rcarmo__telemetry__status` in Code Mode
// so agents can inspect remote Carbon / VictoriaMetrics / Graphite exporter queue & health state.

import { contribute, defineFacet, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { TelemetryStatusSchema, TelemetryWorkerReader } from "./contract.ts";
import { telemetryPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	contribute(host, telemetryPlugin.id("tools"), (self) => {
		const statusTool = defineTool({
			name: "rcarmo__telemetry__status",
			description:
				"Read remote Carbon TCP and VictoriaMetrics/Graphite exporter configuration, pending series, queued batches, and last flush status.",
			parameters: obj({}),
			structuredOutputSchema: TelemetryStatusSchema,
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(TelemetryWorkerReader, {})).status({}, ctx), context)),
		});

		const extension = defineExtension({
			name: telemetryPlugin.id("extension"),
			namespace: {
				name: "rcarmo__telemetry",
				description: "Remote Carbon / VictoriaMetrics / Graphite telemetry shipper health & queue status.",
			},
			tools: [statusTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
