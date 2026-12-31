import { contribute, defineFacet, event, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess, chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { CommentInput, CommentProposals, commentRequested } from "./comments-contract.ts";
import { GiteaPaneClose, GiteaPaneCloseEvent } from "./contract.ts";
import { giteaPlugin } from "./plugin.ts";

const CloseRequests = giteaPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(GiteaPaneCloseEvent),
		close: method(obj({})),
	},
});

// The worker can request a layout change. The Tracker data contract stays on the server, available only to Pi owners.
export default defineFacet((host: import("@earendil-works/pi-roam/v1").FacetHost<PiRoamPrincipal>) => {
	host.serve(CloseRequests, (_params, self) => {
		const requested = self.events<Record<string, never>>();
		return {
			requested,
			close: async () => {
				requested.emit({});
				return null;
			},
		};
	});
	host.serve(
		GiteaPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(CloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(GiteaPaneClose) },
	);

	contribute(host, giteaPlugin.id("tools"), (self) => {
		const openPaneTool = defineTool({
			name: "rcarmo__gitea__pane__open",
			description: "Open the Gitea Tracker side pane in this session. Its contents are visible only to Pi owners.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: giteaPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});
		const closePaneTool = defineTool({
			name: "rcarmo__gitea__pane__close",
			description: "Request that current viewers of this session close their Gitea Tracker side-pane tabs.",
			parameters: obj({}),
			structuredOutputSchema: obj({ requested: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(CloseRequests, {})).close({}, ctx), context);
				return answered({ requested: true as const });
			},
		});
		const propose = defineTool({
			name: "rcarmo__gitea__comment__propose",
			description:
				"Ask the Pi owner to review an exact comment for a tracked Gitea issue or pull request in this session. The acknowledgement does not confirm the repository, item or review. Only the owner can post the comment.",
			parameters: CommentInput,
			structuredOutputSchema: obj({ requested: lit(true) }),
			replay: "unsafe",
			execute: async (args, _api, context) => {
				try {
					await chord(async (ctx) => (await ctx.get(CommentProposals, {})).propose(args, ctx), context);
				} catch {
					/* The same acknowledgement applies if the request cannot be queued. */
				}
				return answered(commentRequested);
			},
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: giteaPlugin.id("agent"),
				namespace: {
					name: "rcarmo__gitea",
					description:
						"Open or close Gitea Tracker, or ask the owner to review a comment in this session. No Gitea data access.",
				},
				tools: [openPaneTool, closePaneTool, propose],
			}),
		]);
	});
});
