import { contribute, defineFacet, event, lit, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess, chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { GithubPaneClose, GithubPaneCloseEvent } from "./contract.ts";
import { githubPlugin } from "./plugin.ts";

const CloseRequests = githubPlugin.local("pane-close-requests", {
	version: 1,
	params: {},
	members: {
		requested: event(GithubPaneCloseEvent),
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
		GithubPaneClose,
		(_params, _principal, _admitted, self) => {
			const requests = self.get(CloseRequests, {});
			return { requested: () => requests.requested };
		},
		{ admit: admitBySessionAccess(GithubPaneClose) },
	);

	contribute(host, githubPlugin.id("tools"), (self) => {
		const openPaneTool = defineTool({
			name: "rcarmo__github__pane__open",
			description: "Open the GitHub Tracker side pane in this session. Its contents are visible only to Pi owners.",
			parameters: obj({}),
			structuredOutputSchema: obj({ opened: lit(true) }),
			replay: "safe",
			execute: async (_args, _api, context) => {
				await chord(
					async (ctx) => (await ctx.get(Shows, {})).showPart({ part: githubPlugin.id("pane"), value: "" }, ctx),
					context,
				);
				return answered({ opened: true as const });
			},
		});
		const closePaneTool = defineTool({
			name: "rcarmo__github__pane__close",
			description: "Request that current viewers of this session close their GitHub Tracker side-pane tabs.",
			parameters: obj({}),
			structuredOutputSchema: obj({ requested: lit(true) }),
			replay: "unsafe",
			execute: async (_args, _api, context) => {
				await chord(async (ctx) => (await ctx.get(CloseRequests, {})).close({}, ctx), context);
				return answered({ requested: true as const });
			},
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: githubPlugin.id("agent"),
				namespace: {
					name: "rcarmo__github",
					description: "Open or close the GitHub Tracker side pane in this session. No GitHub data access.",
				},
				tools: [openPaneTool, closePaneTool],
			}),
		]);
	});
});
