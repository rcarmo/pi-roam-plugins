// Worker facet for `rcarmo.subscriptions`: exposes `rcarmo__subscriptions__status` (redacted quota windows,
// pacing, and prepaid balances), `rcarmo__subscriptions__pane__open`, and `rcarmo__subscriptions__pane__close` in Code Mode.

import { arr, bool, contribute, defineFacet, lit, obj, opt, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { SubscriptionAccountSchema, SubscriptionsWorkerReader } from "./contract.ts";
import { SubscriptionsPaneCloseRequests, serveSubscriptionsPaneClose } from "./pane-close.worker.ts";
import { subscriptionsPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveSubscriptionsPaneClose(host);
	contribute(host, subscriptionsPlugin.id("tools"), (self) => {
		const _session = self.registry(WorkerRuntime).value.session;

		const statusTool = defineTool({
			name: "rcarmo__subscriptions__status",
			description:
				"Read this session’s available AI provider subscription quota windows, remaining percentages, reset times, and prepaid credit balances (redacted; zero credentials). For openai, usage is null: https://chatgpt.com/settings/usage shows the account signed in to your browser. Only openai-codex reports Codex limits.",
			parameters: obj({
				refresh: opt(bool()),
				providerId: opt(ProviderId),
			}),
			structuredOutputSchema: obj({ accounts: arr(SubscriptionAccountSchema) }),
			replay: "safe",
			execute: async ({ refresh, providerId }, _api, context) =>
				answered(
					await chord(
						async (ctx) =>
							(await ctx.get(SubscriptionsWorkerReader, {})).list(
								{
									...(refresh !== undefined ? { refresh } : {}),
									...(providerId !== undefined ? { providerId } : {}),
								},
								ctx,
							),
						context,
					),
				),
		});

		const openPaneTool = defineTool({
			name: "rcarmo__subscriptions__pane__open",
			description:
				"Open the Subscriptions quota & pacing side-pane beside the conversation for everyone viewing this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) =>
						(await ctx.get(Shows, {})).showPart({ part: subscriptionsPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: "rcarmo__subscriptions__pane__close",
			description: "Close any open Subscriptions side-pane tabs in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(SubscriptionsPaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: subscriptionsPlugin.id("extension"),
			namespace: {
				name: "rcarmo__subscriptions",
				description:
					"Provider subscription & credit meters: inspect quota windows, remaining percentages, and open or close the Subscriptions pane.",
			},
			tools: [statusTool, openPaneTool, closePaneTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
