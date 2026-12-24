// Worker facet for `rcarmo.subscriptions`: exposes `rcarmo__subscriptions__status` (redacted quota windows,
// pacing, and prepaid balances) and `rcarmo__subscriptions__pane__open` (`Shows.showPart`) in Code Mode.

import { arr, bool, contribute, defineFacet, lit, obj, opt, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { SubscriptionAccountSchema, SubscriptionsWorkerReader } from "./contract.ts";
import { subscriptionsPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	contribute(host, subscriptionsPlugin.id("tools"), (self) => {
		const statusTool = defineTool({
			name: "rcarmo__subscriptions__status",
			description:
				"Read connected AI provider subscription quota windows, remaining percentages, reset times, and prepaid credit balances (redacted; zero credentials). For openai, usage is null: see https://chatgpt.com/settings/usage instead. Only openai-codex reports Codex limits.",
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

		const extension = defineExtension({
			name: subscriptionsPlugin.id("extension"),
			namespace: {
				name: "rcarmo__subscriptions",
				description:
					"Provider subscription & credit meters: inspect quota windows, remaining percentages, and open the Subscriptions pane.",
			},
			tools: [statusTool, openPaneTool],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
