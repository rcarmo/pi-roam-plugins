// Worker facet for `rcarmo.proxmox`: registers progressive Code Mode tools on `ClusterKind`
// (`rcarmo__proxmox__cluster__discover`, `capabilities`, `recommend`, `workflow_help`, `request_help`,
// `overview`, `workflow`, `request`, `open_pane`, and `close_pane`).
// Workers never hold `Secrets` or `ProxmoxDraft`; all Proxmox HTTP traffic executes on the server.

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
	buildProxmoxCapabilitiesPayload,
	buildProxmoxRecommendations,
	buildProxmoxRequestHelpPayload,
	ClusterId,
	ClusterKind,
	getProxmoxWorkflowHelp,
	JsonAnySchema,
	ProxmoxClusterOverviewSchema,
	ProxmoxClusterSummarySchema,
	ProxmoxRequestFieldsSchema,
	ProxmoxRequestOutcomeSchema,
	ProxmoxWorkflowFamilySchema,
	ProxmoxWorkflowFieldsSchema,
	ProxmoxWorkflowNameSchema,
	ProxmoxWorkflowResultSchema,
} from "./contract.ts";
import { ProxmoxPaneCloseRequests, serveProxmoxPaneClose } from "./pane-close.worker.ts";
import { proxmoxPlugin } from "./plugin.ts";

const CLUSTER_FROM = `\`cluster\` from \`rcarmo__proxmox__cluster__discover\` or ${agentTool(Workspace.name, "things")}; optional when only one Proxmox cluster applies to this session`;

const INSTRUCTIONS = [
	"Progressive discovery flow for Proxmox VE clusters:",
	"1. Call `discover` to see Proxmox clusters inherited into or configured in your session (`defaultCluster` is set when unambiguous).",
	"2. Call `capabilities` (optionally with `category`) or `recommend` (with `intent`) to shortlist curated workflows without bloating context.",
	"3. Call `workflow_help` for a single workflow's required fields, guardrails, and optional examples (`include_examples: true`).",
	"4. Call `workflow` for VM, LXC, node, storage, snapshot, backup, task, guest-agent, or RRD metrics orchestration, or `request` (`request_help`) for raw `/api2/json` calls and sequential batches.",
	"All Proxmox API tokens stay sealed in `pi.secrets` on the server; workers never see credentials.",
].join("\n");

const DiscoveredClusterSchema = obj({
	cluster: described(ClusterId, "Cluster thing ID to pass as `cluster`."),
	name: described(str(), "Display name of the Proxmox cluster thing."),
	workspace: described(WorkspaceId, "Workspace where this cluster thing is stored."),
	from: described(
		oneOf("here", "above"),
		"Whether the cluster lives in the queried place or is inherited from above.",
	),
	may: described(arr(str()), "Granted ticks on this cluster (such as `use`)."),
	summary: opt(ProxmoxClusterSummarySchema),
});

const DiscoverOutputSchema = obj({
	defaultCluster: union([ClusterId, nul()]),
	clusters: arr(DiscoveredClusterSchema),
});

const WorkflowFamilySummarySchema = obj({
	name: ProxmoxWorkflowFamilySchema,
	summary: str(),
	workflowCount: int({ min: 0 }),
	mutatingCount: int({ min: 0 }),
	destructiveCount: int({ min: 0 }),
});

const WorkflowEntrySchema = obj({
	name: ProxmoxWorkflowNameSchema,
	category: ProxmoxWorkflowFamilySchema,
	summary: str(),
	requiredFields: arr(str()),
	optionalFields: arr(str()),
	mutating: bool(),
	destructive: bool(),
});

const CapabilitiesOutputSchema = obj({
	workflowCount: int({ min: 0 }),
	workflowFamilies: arr(ProxmoxWorkflowFamilySchema),
	familySummaries: arr(WorkflowFamilySummarySchema),
	category: opt(str()),
	includeWorkflows: bool(),
	matchingWorkflowCount: opt(int({ min: 0 })),
	workflows: opt(arr(WorkflowEntrySchema)),
	nextSteps: arr(str()),
});

const RecommendItemSchema = obj({
	workflow: ProxmoxWorkflowNameSchema,
	category: ProxmoxWorkflowFamilySchema,
	summary: str(),
	score: int({ min: 0 }),
	requiredFields: arr(str()),
	mutating: bool(),
	destructive: bool(),
	guidance: arr(str()),
});

const RecommendOutputSchema = obj({
	intent: str(),
	category: opt(str()),
	recommendationCount: int({ min: 0 }),
	recommendations: arr(RecommendItemSchema),
});

const WorkflowHelpOutputSchema = obj({
	workflow: ProxmoxWorkflowNameSchema,
	category: ProxmoxWorkflowFamilySchema,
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

async function listVisibleClusters(atWorkspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) {
	const listRef = await ctx.get(ThingsList, { workspace: atWorkspace, kind: ClusterKind.name, from: "" });
	const { rows } = await readWatchableOnce(listRef.list, ctx);
	const visible = rows.filter((row) => !row.hidden);

	const out = [];
	for (const row of visible) {
		const clusterId = row.thing as ClusterId;
		let summary: import("./contract.ts").ProxmoxClusterSummary | undefined;
		if (row.ticks.includes("use")) {
			try {
				const ref = await getThingWith(ClusterKind, clusterId, "use", ctx);
				summary = await readWatchableOnce(ref.summary, ctx);
			} catch {
				// Leave summary omitted if access changed mid-read.
			}
		}
		out.push({
			cluster: clusterId,
			name: row.name,
			workspace: row.from ?? atWorkspace,
			from: (row.from === null ? "here" : "above") as "here" | "above",
			may: [...row.ticks],
			...(summary !== undefined ? { summary } : {}),
		});
	}

	const usable = out.filter((c) => c.may.includes("use"));
	const defaultCluster: ClusterId | null = usable.length === 1 ? usable[0]!.cluster : null;
	return { defaultCluster, clusters: out };
}

async function resolveTargetClusterId(
	explicitCluster: ClusterId | undefined,
	sessionWorkspace: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<ClusterId> {
	if (explicitCluster !== undefined) return explicitCluster;
	const { defaultCluster, clusters } = await listVisibleClusters(sessionWorkspace, ctx);
	if (defaultCluster !== null) return defaultCluster;
	const usable = clusters.filter((c) => c.may.includes("use"));
	if (usable.length === 0) {
		throw invalid(
			"args",
			"No Proxmox cluster applies to this session. Ask a person to add a Proxmox cluster in Settings → Things, or pass `cluster` explicitly.",
		);
	}
	const choices = usable.map((c) => `${c.name} (${c.cluster})`).join(", ");
	throw invalid(
		"args",
		`Multiple Proxmox clusters apply to this session (${choices}). Pass \`cluster\` explicitly to select one.`,
	);
}

export default defineFacet((host, self) => {
	serveProxmoxPaneClose(host);
	thingHarness(self, ClusterKind);

	thingTools(self, ClusterKind, {
		description:
			"Proxmox VE clusters: discover clusters, inspect live nodes/VMs/LXCs/storage, run curated VM/LXC/snapshot/backup/guest-agent/RRD workflows, or send raw `/api2/json` requests.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => {
			const sessionWorkspace = () => here.info.value.workspace;

			const discoverTool = defineTool({
				name: "discover",
				description: `Lists Proxmox clusters in your session or a workspace (${WORKSPACE_FROM}), with \`defaultCluster\` when a single cluster applies.`,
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
					answered(await chord(async (ctx) => listVisibleClusters(workspace ?? sessionWorkspace(), ctx), context)),
			});

			const capabilitiesTool = defineTool({
				name: "capabilities",
				description:
					"Lists Proxmox workflow families and counts, or drills into one `category` (`backup`, `cluster`, `guest-agent`, `lxc`, `metrics`, `node`, `storage`, `task`, `vm`).",
				parameters: obj({
					category: opt(described(ProxmoxWorkflowFamilySchema, "Optional workflow family to expand.")),
					include_workflows: opt(
						described(bool(), "Include all workflow entries even when `category` is omitted (default `false`)."),
					),
				}),
				structuredOutputSchema: CapabilitiesOutputSchema,
				replay: "safe",
				execute: async ({ category, include_workflows }) => {
					try {
						return answered(
							buildProxmoxCapabilitiesPayload({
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
					"Recommends the best-matching curated Proxmox workflows for a plain-language `intent` (for example `'snapshot VM before upgrade'` or `'restore backup'`).",
				parameters: obj({
					intent: described(str({ min: 2, max: 400 }), "Short description of what you want to accomplish."),
					category: opt(described(ProxmoxWorkflowFamilySchema, "Optional workflow family filter.")),
					max_recommendations: opt(
						described(int({ min: 1, max: 10 }), "Maximum matches to return (default `4`)."),
					),
				}),
				structuredOutputSchema: RecommendOutputSchema,
				replay: "safe",
				execute: async ({ intent, category, max_recommendations }) => {
					try {
						return answered(
							buildProxmoxRecommendations(intent, {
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
					"Returns required/optional fields, mutating/destructive flags, operational guidance, and optional example calls for one Proxmox `workflow`.",
				parameters: obj({
					workflow: described(
						ProxmoxWorkflowNameSchema,
						"Workflow name to inspect (for example `vm.snapshot.create`).",
					),
					include_examples: opt(described(bool(), "Include example call arguments (default `false`).")),
				}),
				structuredOutputSchema: WorkflowHelpOutputSchema,
				replay: "safe",
				execute: async ({ workflow, include_examples }) => {
					try {
						return answered(
							getProxmoxWorkflowHelp(workflow, {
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
					"Describes the raw `request` escape hatch, sequential `requests` batch controls, retry/throttle defaults, and example `/api2/json` calls.",
				parameters: obj({}),
				structuredOutputSchema: RequestHelpOutputSchema,
				replay: "safe",
				execute: async () => answered(buildProxmoxRequestHelpPayload()),
			});

			const overviewTool = defineTool({
				name: "overview",
				description: `Fetches live node, QEMU VM, LXC container, and storage inventory for a Proxmox cluster (${CLUSTER_FROM}).`,
				parameters: obj({
					cluster: opt(described(ClusterId, CLUSTER_FROM)),
					refresh: opt(described(bool(), "Bypass the 5-second server overview cache when `true`.")),
				}),
				structuredOutputSchema: ProxmoxClusterOverviewSchema,
				replay: "safe",
				execute: async ({ cluster, refresh }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const id = await resolveTargetClusterId(cluster, sessionWorkspace(), ctx);
							const ref = await getThingWith(ClusterKind, id, "use", ctx);
							return ref.overview({ ...(refresh !== undefined ? { refresh } : {}) }, ctx);
						}, context),
					),
			});

			const workflowTool = defineTool({
				name: "workflow",
				description: `Executes a curated Proxmox VE workflow on the server (${CLUSTER_FROM}). Check \`workflow_help\` before mutating guests or storage.`,
				parameters: obj({
					cluster: opt(described(ClusterId, CLUSTER_FROM)),
					...ProxmoxWorkflowFieldsSchema,
				}),
				structuredOutputSchema: ProxmoxWorkflowResultSchema,
				execute: async ({ cluster, ...workflowArgs }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const id = await resolveTargetClusterId(cluster, sessionWorkspace(), ctx);
							const ref = await getThingWith(ClusterKind, id, "use", ctx);
							return ref.workflow(workflowArgs, ctx);
						}, context),
					),
			});

			const requestTool = defineTool({
				name: "request",
				description: `Executes one authenticated Proxmox \`/api2/json\` request (\`path\`) or a sequential \`requests\` batch on the server (${CLUSTER_FROM}).`,
				parameters: obj({
					cluster: opt(described(ClusterId, CLUSTER_FROM)),
					...ProxmoxRequestFieldsSchema,
				}),
				structuredOutputSchema: ProxmoxRequestOutcomeSchema,
				execute: async ({ cluster, ...requestArgs }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const id = await resolveTargetClusterId(cluster, sessionWorkspace(), ctx);
							const ref = await getThingWith(ClusterKind, id, "use", ctx);
							return ref.request(requestArgs, ctx);
						}, context),
					),
			});

			const openPaneTool = defineTool({
				name: "open-pane",
				description: "Opens the Proxmox cluster viewer side-pane beside the conversation.",
				parameters: obj({}),
				structuredOutputSchema: obj({ opened: lit(true) }),
				replay: "safe",
				execute: async (_args, _api, context) => {
					await chord(
						async (ctx) =>
							(await ctx.get(Shows, {})).showPart({ part: proxmoxPlugin.id("pane"), value: "" }, ctx),
						context,
					);
					return answered({ opened: true as const });
				},
			});

			const closePaneTool = defineTool({
				name: "close-pane",
				description: "Asks the browser to close all open Proxmox tabs in this session.",
				parameters: obj({}),
				structuredOutputSchema: obj({ closed: lit(true) }),
				replay: "unsafe",
				execute: async (_args, _api, context) =>
					answered(
						await chord(async (ctx) => (await ctx.get(ProxmoxPaneCloseRequests, {})).close({}, ctx), context),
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
