// Worker facet for `rcarmo.portainer`: registers progressive Code Mode tools on `EndpointKind`
// (`rcarmo__portainer__endpoint__discover`, `capabilities`, `recommend`, `workflow_help`, `request_help`,
// `overview`, `workflow`, `request`, `open_pane`, and `close_pane`).
// Workers never hold `Secrets` or `PortainerDraft`; all Portainer HTTP traffic executes on the server.

import {
	agentTool,
	arr,
	bool,
	type Ctx,
	defineFacet,
	described,
	int,
	invalid,
	lit,
	nul,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	str,
	ThingsList,
	union,
	type Watchable,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	Shows,
	thingHarness,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	buildPortainerCapabilitiesPayload,
	buildPortainerRecommendations,
	buildPortainerRequestHelpPayload,
	EndpointId,
	EndpointKind,
	getPortainerWorkflowHelp,
	JsonAnySchema,
	type PortainerEndpointSummary,
	PortainerEndpointSummarySchema,
	PortainerOverviewSchema,
	PortainerRequestFieldsSchema,
	PortainerRequestOutcomeSchema,
	PortainerWorkflowFamilySchema,
	PortainerWorkflowFieldsSchema,
	PortainerWorkflowNameSchema,
	PortainerWorkflowResultSchema,
} from "./contract.ts";
import { PortainerPaneCloseRequests, servePortainerPaneClose } from "./pane-close.worker.ts";
import { portainerPlugin } from "./plugin.ts";

const ENDPOINT_FROM = `\`endpoint\` from \`rcarmo__portainer__endpoint__discover\` or ${agentTool(Workspace.name, "things")}; optional when only one Portainer endpoint applies to this session`;

const INSTRUCTIONS = [
	"Progressive discovery flow for Portainer endpoints:",
	"1. Call `discover` to see Portainer endpoints inherited into or configured in your session (`defaultEndpoint` is set when unambiguous).",
	"2. Call `capabilities` (optionally with `category`) or `recommend` (with `intent`) to shortlist curated workflows without bloating context.",
	"3. Call `workflow_help` for a single workflow's required fields, guardrails, and optional examples (`include_examples: true`).",
	"4. Call `workflow` for environment (`endpoint.*`), Compose stack (`stack.*`), container (`container.*` including `container.upgrade` with rollback), image (`image.*`), network (`network.*`), or volume (`volume.*`) operations, or `request` (`request_help`) for raw `/api` and Docker Engine proxy requests.",
	"All Portainer API keys stay sealed in `pi.secrets` on the server; workers never see credentials.",
].join("\n");

const DiscoveredEndpointSchema = obj({
	endpoint: described(EndpointId, "Portainer endpoint thing ID to pass as `endpoint`."),
	name: described(str(), "Display name of the Portainer endpoint thing."),
	workspace: described(WorkspaceId, "Workspace where this endpoint thing is stored."),
	from: described(
		oneOf("here", "above"),
		"Whether the endpoint lives in the queried place or is inherited from above.",
	),
	may: described(arr(str()), "Granted ticks on this endpoint (such as `use`)."),
	summary: opt(PortainerEndpointSummarySchema),
});

const DiscoverOutputSchema = obj({
	defaultEndpoint: union([EndpointId, nul()]),
	endpoints: arr(DiscoveredEndpointSchema),
});

const WorkflowFamilySummarySchema = obj({
	name: PortainerWorkflowFamilySchema,
	summary: str(),
	workflowCount: int({ min: 0 }),
	mutatingCount: int({ min: 0 }),
	destructiveCount: int({ min: 0 }),
});

const WorkflowEntrySchema = obj({
	name: PortainerWorkflowNameSchema,
	category: PortainerWorkflowFamilySchema,
	summary: str(),
	requiredFields: arr(str()),
	optionalFields: arr(str()),
	mutating: bool(),
	destructive: bool(),
});

const CapabilitiesOutputSchema = obj({
	workflowCount: int({ min: 0 }),
	workflowFamilies: arr(PortainerWorkflowFamilySchema),
	familySummaries: arr(WorkflowFamilySummarySchema),
	category: opt(str()),
	includeWorkflows: bool(),
	matchingWorkflowCount: opt(int({ min: 0 })),
	workflows: opt(arr(WorkflowEntrySchema)),
	nextSteps: arr(str()),
});

const RecommendItemSchema = obj({
	workflow: PortainerWorkflowNameSchema,
	category: PortainerWorkflowFamilySchema,
	summary: str(),
	score: int({ min: 0 }),
	requiredFields: arr(str()),
	mutating: bool(),
	destructive: bool(),
	recommendedFor: arr(str()),
	guidance: arr(str()),
});

const RecommendOutputSchema = obj({
	intent: str(),
	category: opt(str()),
	recommendationCount: int({ min: 0 }),
	recommendations: arr(RecommendItemSchema),
	nextSteps: arr(str()),
});

const WorkflowHelpOutputSchema = obj({
	workflow: PortainerWorkflowNameSchema,
	category: PortainerWorkflowFamilySchema,
	summary: str(),
	requiredFields: arr(str()),
	optionalFields: arr(str()),
	mutating: bool(),
	destructive: bool(),
	recommendedFor: arr(str()),
	seeAlso: arr(str()),
	guidance: arr(str()),
	examples: opt(arr(JsonAnySchema)),
});

const RequestHelpOutputSchema = obj({
	summary: str(),
	requiredFields: arr(str()),
	optionalFields: arr(str()),
	defaults: JsonAnySchema,
	rules: arr(str()),
	examples: arr(JsonAnySchema),
});

async function readWatchableOnce<T>(watchable: Watchable<T>, ctx: Ctx<PiRoamPrincipal>): Promise<T> {
	const watched = await watchable.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

async function listVisibleEndpoints(atWorkspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) {
	const listRef = await ctx.get(ThingsList, { workspace: atWorkspace, kind: EndpointKind.name, from: "" });
	const { rows } = await readWatchableOnce(listRef.list, ctx);
	const visible = rows.filter((row) => !row.hidden);

	const out = [];
	for (const row of visible) {
		const endpointId = row.thing as EndpointId;
		let summary: PortainerEndpointSummary | undefined;
		if (row.ticks.includes("use")) {
			try {
				const ref = await getThingWith(EndpointKind, endpointId, "use", ctx);
				summary = await readWatchableOnce(ref.summary, ctx);
			} catch {
				// Leave summary omitted if access changed mid-read.
			}
		}
		out.push({
			endpoint: endpointId,
			name: row.name,
			workspace: row.from ?? atWorkspace,
			from: (row.from === null ? "here" : "above") as "here" | "above",
			may: [...row.ticks],
			...(summary !== undefined ? { summary } : {}),
		});
	}

	const usable = out.filter((e) => e.may.includes("use"));
	const defaultEndpoint: EndpointId | null = usable.length === 1 ? usable[0]!.endpoint : null;
	return { defaultEndpoint, endpoints: out };
}

async function resolveTargetEndpointId(
	explicitEndpoint: EndpointId | undefined,
	sessionWorkspace: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<EndpointId> {
	if (explicitEndpoint !== undefined) return explicitEndpoint;
	const { defaultEndpoint, endpoints } = await listVisibleEndpoints(sessionWorkspace, ctx);
	if (defaultEndpoint !== null) return defaultEndpoint;
	const usable = endpoints.filter((e) => e.may.includes("use"));
	if (usable.length === 0) {
		throw invalid(
			"args",
			"No Portainer endpoint applies to this session. Ask a person to add a Portainer endpoint in Settings → Things, or pass `endpoint` explicitly.",
		);
	}
	const choices = usable.map((e) => `${e.name} (${e.endpoint})`).join(", ");
	throw invalid(
		"args",
		`Multiple Portainer endpoints apply to this session (${choices}). Pass \`endpoint\` explicitly to select one.`,
	);
}

export default defineFacet((host, self) => {
	servePortainerPaneClose(host);
	thingHarness(self, EndpointKind);

	thingTools(self, EndpointKind, {
		description:
			"Portainer endpoints: discover servers, inspect live environments/Compose stacks/containers, run curated stack/container/upgrade/image/network/volume workflows, or send raw `/api` requests.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => {
			const sessionWorkspace = () => here.info.value.workspace;

			const discoverTool = defineTool({
				name: "discover",
				description: `Lists Portainer endpoints in your session or a workspace (${WORKSPACE_FROM}), with \`defaultEndpoint\` when a single endpoint applies.`,
				parameters: obj({
					workspace: opt(
						described(
							WorkspaceId,
							"Workspace to inspect (from `pi__things__workspace__workspaces`); defaults to your session.",
						),
					),
				}),
				structuredOutputSchema: DiscoverOutputSchema,
				replay: "safe",
				execute: async ({ workspace }, _api, context) =>
					answered(
						await chord(async (ctx) => listVisibleEndpoints(workspace ?? sessionWorkspace(), ctx), context),
					),
			});

			const capabilitiesTool = defineTool({
				name: "capabilities",
				description:
					"Lists Portainer workflow families and counts, or drills into one `category` (`container`, `endpoint`, `image`, `network`, `stack`, `volume`).",
				parameters: obj({
					category: opt(described(PortainerWorkflowFamilySchema, "Optional workflow family to expand.")),
					include_workflows: opt(
						described(bool(), "Include all workflow entries even when `category` is omitted (default `false`)."),
					),
				}),
				structuredOutputSchema: CapabilitiesOutputSchema,
				replay: "safe",
				execute: async ({ category, include_workflows }) => {
					try {
						return answered(
							buildPortainerCapabilitiesPayload({
								...(category !== undefined ? { category } : {}),
								...(include_workflows !== undefined ? { includeWorkflows: include_workflows } : {}),
							}),
						);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
			});

			const recommendTool = defineTool({
				name: "recommend",
				description:
					"Recommends the best-matching curated Portainer workflows for a plain-language `intent` (for example `'upgrade standalone container'` or `'redeploy compose stack'`).",
				parameters: obj({
					intent: described(str({ min: 1, max: 256 }), "Goal description in plain language."),
					category: opt(described(PortainerWorkflowFamilySchema, "Optional workflow family filter.")),
					max_recommendations: opt(
						described(int({ min: 1, max: 10 }), "Maximum recommendations to return (default `4`)."),
					),
				}),
				structuredOutputSchema: RecommendOutputSchema,
				replay: "safe",
				execute: async ({ intent, category, max_recommendations }) => {
					try {
						return answered(
							buildPortainerRecommendations(intent, {
								...(category !== undefined ? { category } : {}),
								...(max_recommendations !== undefined ? { maxRecommendations: max_recommendations } : {}),
							}),
						);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
			});

			const workflowHelpTool = defineTool({
				name: "workflow-help",
				description:
					"Returns required fields, optional fields, guardrails, and optional example arguments for one Portainer `workflow`.",
				parameters: obj({
					workflow: described(PortainerWorkflowNameSchema, "Workflow identifier to inspect."),
					include_examples: opt(described(bool(), "Include example argument payloads (default `false`).")),
				}),
				structuredOutputSchema: WorkflowHelpOutputSchema,
				replay: "safe",
				execute: async ({ workflow, include_examples }) => {
					try {
						return answered(
							getPortainerWorkflowHelp(workflow, {
								...(include_examples !== undefined ? { includeExamples: include_examples } : {}),
							}),
						);
					} catch (err) {
						throw invalid("args", err instanceof Error ? err.message : String(err));
					}
				},
			});

			const requestHelpTool = defineTool({
				name: "request-help",
				description:
					"Explains parameters, guardrails, and Docker-proxy examples for raw `request` calls and sequential batches.",
				parameters: obj({}),
				structuredOutputSchema: RequestHelpOutputSchema,
				replay: "safe",
				execute: async () => answered(buildPortainerRequestHelpPayload()),
			});

			const overviewTool = defineTool({
				name: "overview",
				description: `Reads live Portainer environments, Compose stacks, containers, and disk usage (${ENDPOINT_FROM}).`,
				parameters: obj({
					endpoint: opt(described(EndpointId, ENDPOINT_FROM)),
					environment_id: opt(described(int({ min: 1 }), "Optional Portainer Docker environment ID to inspect.")),
					refresh: opt(described(bool(), "Bypass the 5-second server overview cache.")),
				}),
				structuredOutputSchema: PortainerOverviewSchema,
				replay: "safe",
				execute: async ({ endpoint, environment_id, refresh }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const id = await resolveTargetEndpointId(endpoint, sessionWorkspace(), ctx);
							const ref = await getThingWith(EndpointKind, id, "use", ctx);
							return ref.overview(
								{
									...(refresh !== undefined ? { refresh } : {}),
									...(environment_id !== undefined ? { environmentId: environment_id } : {}),
								},
								ctx,
							);
						}, context),
					),
			});

			const workflowTool = defineTool({
				name: "workflow",
				description: `Executes a curated Portainer workflow on the server (${ENDPOINT_FROM}).`,
				parameters: obj({
					endpoint: opt(described(EndpointId, ENDPOINT_FROM)),
					...PortainerWorkflowFieldsSchema,
				}),
				structuredOutputSchema: PortainerWorkflowResultSchema,
				execute: async ({ endpoint, ...workflowArgs }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const id = await resolveTargetEndpointId(endpoint, sessionWorkspace(), ctx);
							const ref = await getThingWith(EndpointKind, id, "use", ctx);
							return ref.workflow(workflowArgs, ctx);
						}, context),
					),
			});

			const requestTool = defineTool({
				name: "request",
				description: `Executes one authenticated Portainer \`/api\` request (\`path\`) or a sequential \`requests\` batch on the server (${ENDPOINT_FROM}).`,
				parameters: obj({
					endpoint: opt(described(EndpointId, ENDPOINT_FROM)),
					...PortainerRequestFieldsSchema,
				}),
				structuredOutputSchema: PortainerRequestOutcomeSchema,
				execute: async ({ endpoint, ...requestArgs }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const id = await resolveTargetEndpointId(endpoint, sessionWorkspace(), ctx);
							const ref = await getThingWith(EndpointKind, id, "use", ctx);
							return ref.request(requestArgs, ctx);
						}, context),
					),
			});

			const openPaneTool = defineTool({
				name: "open-pane",
				description: "Opens the Portainer container & stack viewer side-pane beside the conversation.",
				parameters: obj({}),
				structuredOutputSchema: obj({ opened: lit(true) }),
				replay: "safe",
				execute: async (_args, _api, context) => {
					await chord(
						async (ctx) =>
							(await ctx.get(Shows, {})).showPart({ part: portainerPlugin.id("pane"), value: "" }, ctx),
						context,
					);
					return answered({ opened: true as const });
				},
			});

			const closePaneTool = defineTool({
				name: "close-pane",
				description: "Asks the browser to close all open Portainer tabs in this session.",
				parameters: obj({}),
				structuredOutputSchema: obj({ closed: lit(true) }),
				replay: "unsafe",
				execute: async (_args, _api, context) =>
					answered(
						await chord(async (ctx) => (await ctx.get(PortainerPaneCloseRequests, {})).close({}, ctx), context),
					),
			});

			return [
				discoverTool,
				capabilitiesTool,
				recommendTool,
				workflowHelpTool,
				requestHelpTool,
				overviewTool,
				workflowTool,
				requestTool,
				openPaneTool,
				closePaneTool,
			];
		},
	});
});
