import { contribute, type FacetHost, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { hydraPlugin } from "./plugin.ts";
import { Handoffs, Proposal, Provision, ProvisionReceipt, ProvisionStatus } from "./provision-contract.ts";

export function contributeProvisionTools(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, hydraPlugin.id("provision-tools"), (self) => {
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: hydraPlugin.id("provision-extension"),
				namespace: {
					name: "rcarmo__hydra__provision",
					description: "Install Hydra on one trusted remote Linux machine after owner approval.",
				},
				tools: [
					defineTool({
						name: "rcarmo__hydra__provision__handoffs",
						description:
							"List approved delivery profiles configured for this session, including those for SSH, guest exec or first boot. Read rcarmo.hydra:hydra-provision in Pi Docs before picking a route. No credentials or commands are returned.",
						parameters: obj({}),
						structuredOutputSchema: Handoffs,
						replay: "safe",
						execute: async (_args, _api, ctx) =>
							answered(await chord(async (c) => (await c.get(Provision, {})).handoffs(c), ctx)),
					}),
					defineTool({
						name: "rcarmo__hydra__provision__request",
						description:
							"Provision and pair the unpaired Hydra Machine Thing after one owner approval in Inbox. Supply exactly one of transport (a trusted native root Machine Thing ID) or handoff (a configured delivery profile from the handoffs tool). Optionally set execution_user to an existing non-root Linux account and namespace_label to name this instance's namespace on a machine that may have other masters (all masters share one home). Read rcarmo.hydra:hydra-provision in Pi Docs for route selection. Hydra generates and delivers the private bootstrap; do not ask the owner to run it. No invitation is returned.",
						parameters: Proposal,
						structuredOutputSchema: ProvisionReceipt,
						replay: "unsafe",
						execute: async (args, _api, ctx) =>
							answered(await chord(async (c) => (await c.get(Provision, {})).propose(args, c), ctx)),
					}),
					defineTool({
						name: "rcarmo__hydra__provision__status",
						description:
							"Read the status of an operation requested in this session. Use the operation ID from request. Check the target before requesting a fresh approval after a failed, unknown or interrupted operation.",
						parameters: ProvisionReceipt,
						structuredOutputSchema: obj({ status: ProvisionStatus }),
						replay: "safe",
						execute: async (args, _api, ctx) =>
							answered(await chord(async (c) => (await c.get(Provision, {})).status(args, c), ctx)),
					}),
				],
			}),
		]);
	});
}
