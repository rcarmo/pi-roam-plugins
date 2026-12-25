// Worker facet for `rcarmo.notify`: exposes `rcarmo__notify__push__send`, `rcarmo__notify__status`,
// `rcarmo__notify__pane__open`, and `rcarmo__notify__pane__close` in Code Mode, and watches session turn completion / failure transitions.

import {
	BACKGROUND_CONTEXT,
	bool,
	contribute,
	defineFacet,
	lit,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { chord, defineExtension, GenerationTask, hook, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	NotifyDeliveryRecordSchema,
	NotifyPrioritySchema,
	NotifyPublicStatusSchema,
	NotifyWorkerGateway,
} from "./contract.ts";
import { NotifyPaneCloseRequests, serveNotifyPaneClose } from "./pane-close.worker.ts";
import { notifyPlugin } from "./plugin.ts";

export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	serveNotifyPaneClose(host);
	contribute(host, notifyPlugin.id("harness"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const session = runtime.value.session;

		const pushSendTool = defineTool({
			name: "rcarmo__notify__push__send",
			description:
				"Send an operator notification via configured Pushover and HTTPS Web Push / webhook channels (`priority`: `'low' | 'normal' | 'high'`, `force: true` bypasses quiet hours).",
			parameters: obj({
				title: opt(str({ min: 1, max: 160 })),
				message: str({ min: 1, max: 2000 }),
				priority: opt(NotifyPrioritySchema),
				force: opt(bool()),
			}),
			structuredOutputSchema: obj({ delivery: NotifyDeliveryRecordSchema }),
			execute: async ({ title, message, priority, force }, _api, context) =>
				answered(
					await chord(
						async (ctx) =>
							(await ctx.get(NotifyWorkerGateway, {})).sendPush(
								{
									session,
									...(title !== undefined ? { title } : {}),
									message,
									...(priority !== undefined ? { priority } : {}),
									...(force !== undefined ? { force } : {}),
								},
								ctx,
							),
						context,
					),
				),
		});

		const statusTool = defineTool({
			name: "rcarmo__notify__status",
			description:
				"Read configured notification channels (boolean flags & masked hints), trigger rules, Markdown stripping, quiet hours, and recent deliveries for this session.",
			parameters: obj({}),
			structuredOutputSchema: NotifyPublicStatusSchema,
			replay: "safe",
			execute: async (_args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(NotifyWorkerGateway, {})).status({}, ctx), context)),
		});

		const openPaneTool = defineTool({
			name: "rcarmo__notify__pane__open",
			description:
				"Open the Notify viewer side-pane beside the conversation to inspect recent notification deliveries.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: notifyPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});

		const closePaneTool = defineTool({
			name: "rcarmo__notify__pane__close",
			description: "Close any open Notify viewer side-pane tabs in this session.",
			parameters: obj({}),
			structuredOutputSchema: obj({ closed: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(NotifyPaneCloseRequests, {})).close({}, ctx), context);
				return answered({ closed: true as const });
			},
		});

		const extension = defineExtension({
			name: notifyPlugin.id("extension"),
			namespace: {
				name: "rcarmo__notify",
				description:
					"Operator notifications (Pushover & Web Push / webhooks): send nudges, inspect channel/quiet-hour status, and open or close the Notify pane.",
			},
			tools: [pushSendTool, statusTool, openPaneTool, closePaneTool],
			hooks: [
				hook(GenerationTask, {
					afterResponse(message) {
						if (message.stopReason === "error") {
							void runtime.value.host
								.root(
									async (ctx) =>
										(await ctx.get(NotifyWorkerGateway, {})).reportTransition(
											{
												session,
												kind: "failed",
												summary: message.errorMessage?.slice(0, 300) || "Generation failed.",
											},
											ctx,
										),
									BACKGROUND_CONTEXT,
								)
								.catch(() => {});
						} else if (message.stopReason === "stop") {
							const text = message.content
								.filter((b): b is { type: "text"; text: string } => b.type === "text")
								.map((b) => b.text.trim())
								.join(" ")
								.slice(0, 240);
							void runtime.value.host
								.root(
									async (ctx) =>
										(await ctx.get(NotifyWorkerGateway, {})).reportTransition(
											{
												session,
												kind: "completed",
												summary: text || "Turn completed.",
											},
											ctx,
										),
									BACKGROUND_CONTEXT,
								)
								.catch(() => {});
						}
					},
				}),
			],
		});

		self.contribute(HarnessPlugins, [extension]);
	});
});
