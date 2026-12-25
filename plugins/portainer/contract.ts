// Shared schemas, workspace-inheritable `rcarmo.portainer.endpoint` Thing contract, secret-staging draft contract,
// session pane-close remote, and personal preferences for `rcarmo.portainer`.
// Plaintext API keys never enter `EndpointKind` inputs, state, worker memory, or preferences.

import {
	arr,
	bool,
	described,
	editor,
	type IdOf,
	int,
	type JsonValue,
	lit,
	map,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	type Schema,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	unknown,
	viewer,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_REFRESH_MINUTES,
	MAX_REFRESH_MINUTES,
	MIN_REFRESH_MINUTES,
	REFRESH_SCALES,
	type RefreshScale,
} from "../../shared/resource-dashboard/refresh.ts";
import { messages } from "./messages.ts";
import { portainerPlugin } from "./plugin.ts";
import { PORTAINER_WORKFLOW_FAMILIES, PORTAINER_WORKFLOW_IDS } from "./workflows.ts";

export { messages } from "./messages.ts";
export {
	buildPortainerCapabilitiesPayload,
	buildPortainerFamilySummaries,
	buildPortainerRecommendations,
	buildPortainerRequestHelpPayload,
	DEFAULT_PORTAINER_PORT,
	extractPortainerHostLabel,
	extractPortainerOrigin,
	formatCanonicalPortainerApiPath,
	getPortainerWorkflowEntries,
	getPortainerWorkflowHelp,
	isPortainerWorkflowName,
	maskPortainerKeyHint,
	normalizePortainerApiPath,
	normalizePortainerBaseUrl,
	PORTAINER_WORKFLOW_CAPABILITIES,
	PORTAINER_WORKFLOW_FAMILIES,
	PORTAINER_WORKFLOW_FAMILY_SUMMARIES,
	PORTAINER_WORKFLOW_IDS,
	type PortainerWorkflowFamily,
	type PortainerWorkflowName,
	parsePortainerApiKeyInput,
	tryNormalizePortainerBaseUrl,
	type WorkflowCapabilityEntry,
	type WorkflowCapabilitySpec,
	type WorkflowFamilySummary,
} from "./workflows.ts";

/** Schema matching any valid JSON value (`JsonValue`) for Code Mode structured outputs and API payloads. */
export const JsonAnySchema = unknown() as Schema<JsonValue>;

/** One-time opaque handle referencing an API key staged in server memory by a signed-in person. */
export const SecretHandle = str({ min: 16, max: 128 });
export type SecretHandle = Static<typeof SecretHandle>;

export const PortainerContainerFilterSchema = oneOf("all", "running", "standalone");
export type PortainerContainerFilter = Static<typeof PortainerContainerFilterSchema>;

export const PortainerWorkflowNameSchema = oneOf(...PORTAINER_WORKFLOW_IDS);
export const PortainerWorkflowFamilySchema = oneOf(...PORTAINER_WORKFLOW_FAMILIES);
export const PortainerApiMethodSchema = oneOf("GET", "POST", "PUT", "DELETE");
export type PortainerApiMethod = Static<typeof PortainerApiMethodSchema>;

export const PortainerBodyModeSchema = oneOf("json", "text");
export type PortainerBodyMode = Static<typeof PortainerBodyModeSchema>;

export const PortainerShellFamilySchema = oneOf("posix", "powershell", "direct");
export type PortainerShellFamily = Static<typeof PortainerShellFamilySchema>;

/** Personal preference toggling whether the Portainer viewer appears in session `+` menus and `Cmd+K`. */
export const PortainerPanePreference = portainerPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Personal preference for the initial container filter on the Portainer dashboard and session pane. */
export const PortainerDefaultFilterPreference = portainerPlugin.preference<PortainerContainerFilter>("default-filter", {
	version: 1,
	schema: PortainerContainerFilterSchema,
	default: "all",
});

/** Automatic dashboard reads while the pane or endpoint page is visible. */
export const PortainerAutoRefreshPreference = portainerPlugin.preference<boolean>("auto-refresh", {
	version: 1,
	schema: bool(),
	default: true,
});

export const PortainerRefreshMinutesPreference = portainerPlugin.preference<number>("refresh-minutes-per-hour", {
	version: 1,
	schema: int({ min: MIN_REFRESH_MINUTES, max: MAX_REFRESH_MINUTES }),
	default: DEFAULT_REFRESH_MINUTES,
});

/** Docker provides a snapshot; this scale chooses cadence, not a history window. */
export const PortainerRefreshScalePreference = portainerPlugin.preference<RefreshScale>("refresh-scale", {
	version: 1,
	schema: oneOf(...REFRESH_SCALES),
	default: "hour",
});

// Live request to close Portainer side-pane tabs in this session.
export const PortainerPaneCloseEvent = obj({ id: int({ min: 1 }) });
export const PortainerPaneClose = portainerPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: PortainerPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export const PortainerHealthStatusSchema = obj({
	state: oneOf("unconfigured", "unknown", "connected", "error"),
	checkedAt: union([int({ min: 0 }), nul()]),
	portainerVersion: union([str(), nul()]),
	environmentCount: int({ min: 0 }),
	onlineEnvironmentCount: int({ min: 0 }),
	stackCount: int({ min: 0 }),
	activeStackCount: int({ min: 0 }),
	containerCount: int({ min: 0 }),
	runningContainerCount: int({ min: 0 }),
	imageCount: int({ min: 0 }),
	volumeCount: int({ min: 0 }),
	lastError: union([str(), nul()]),
});
export type PortainerHealthStatus = Static<typeof PortainerHealthStatusSchema>;

export const EMPTY_PORTAINER_HEALTH_STATUS: PortainerHealthStatus = {
	state: "unconfigured",
	checkedAt: null,
	portainerVersion: null,
	environmentCount: 0,
	onlineEnvironmentCount: 0,
	stackCount: 0,
	activeStackCount: 0,
	containerCount: 0,
	runningContainerCount: 0,
	imageCount: 0,
	volumeCount: 0,
	lastError: null,
};

export const PortainerEndpointSummarySchema = obj({
	baseUrlHost: str(),
	keyConfigured: bool(),
	keyHint: union([str(), nul()]),
	allowInsecureTls: bool(),
	readOnly: bool(),
	allowDestructive: bool(),
	status: PortainerHealthStatusSchema,
});
export type PortainerEndpointSummary = Static<typeof PortainerEndpointSummarySchema>;

export const PortainerEndpointConfigSchema = obj({
	baseUrl: str(),
	origin: str(),
	keyConfigured: bool(),
	keyHint: union([str(), nul()]),
	allowInsecureTls: bool(),
	readOnly: bool(),
	allowDestructive: bool(),
});
export type PortainerEndpointConfig = Static<typeof PortainerEndpointConfigSchema>;

export const PortainerConnectionTestResultSchema = obj({
	ok: bool(),
	checkedAt: int({ min: 0 }),
	latencyMs: int({ min: 0 }),
	portainerVersion: union([str(), nul()]),
	environmentCount: int({ min: 0 }),
	onlineEnvironmentCount: int({ min: 0 }),
	stackCount: int({ min: 0 }),
	containerCount: int({ min: 0 }),
	error: union([str(), nul()]),
});
export type PortainerConnectionTestResult = Static<typeof PortainerConnectionTestResultSchema>;

export const PortainerEnvironmentSummarySchema = obj({
	id: int({ min: 1 }),
	name: str(),
	status: oneOf("online", "offline", "unknown"),
	url: union([str(), nul()]),
	dockerVersion: union([str(), nul()]),
	snapshotAt: opt(int({ min: 1 })),
	containerCountsKnown: opt(bool()),
	totalCpu: union([int({ min: 0 }), nul()]),
	totalMemBytes: union([int({ min: 0 }), nul()]),
	runningContainerCount: int({ min: 0 }),
	stoppedContainerCount: int({ min: 0 }),
	healthyContainerCount: int({ min: 0 }),
	unhealthyContainerCount: int({ min: 0 }),
	stackCount: int({ min: 0 }),
	imageCount: int({ min: 0 }),
	volumeCount: int({ min: 0 }),
});
export type PortainerEnvironmentSummary = Static<typeof PortainerEnvironmentSummarySchema>;

export const PortainerStackSummarySchema = obj({
	id: int({ min: 1 }),
	name: str(),
	endpointId: int({ min: 0 }),
	status: oneOf("active", "inactive", "unknown"),
	kind: oneOf("compose", "swarm", "kubernetes", "unknown"),
});
export type PortainerStackSummary = Static<typeof PortainerStackSummarySchema>;

export const PortainerContainerOverviewRowSchema = obj({
	id: str(),
	shortId: str(),
	name: str(),
	image: str(),
	state: str(),
	status: str(),
	ports: str(),
	stack: union([str(), nul()]),
});
export type PortainerContainerOverviewRow = Static<typeof PortainerContainerOverviewRowSchema>;

export const PortainerDiskUsageSummarySchema = obj({
	imagesCount: int({ min: 0 }),
	imagesSizeBytes: int({ min: 0 }),
	containersSizeBytes: int({ min: 0 }),
	volumesCount: int({ min: 0 }),
	volumesSizeBytes: int({ min: 0 }),
	buildCacheSizeBytes: int({ min: 0 }),
	unavailableCategories: opt(arr(oneOf("images", "volumes", "layers", "cache"))),
});
export type PortainerDiskUsageSummary = Static<typeof PortainerDiskUsageSummarySchema>;

export const PortainerOverviewSchema = obj({
	summary: PortainerEndpointSummarySchema,
	selectedEnvironmentId: union([int({ min: 1 }), nul()]),
	environments: arr(PortainerEnvironmentSummarySchema),
	stacks: arr(PortainerStackSummarySchema),
	containers: arr(PortainerContainerOverviewRowSchema),
	diskUsage: union([PortainerDiskUsageSummarySchema, nul()]),
	availability: opt(obj({ stacks: bool(), containers: bool() })),
	warnings: arr(str()),
});
export type PortainerOverview = Static<typeof PortainerOverviewSchema>;

/** Workflow call fields shared by `EndpointKind.methods.workflow` and the `workflow` Code Mode tool. */
export const PortainerWorkflowFieldsSchema = {
	workflow: described(
		PortainerWorkflowNameSchema,
		"Curated Portainer workflow identifier (from `capabilities`, `recommend`, or `workflow_help`).",
	),
	endpoint_id: opt(described(int({ min: 1 }), "Portainer Docker environment ID (from `endpoint.list`).")),
	stack_id: opt(described(int({ min: 1 }), "Portainer Compose stack ID (from `stack.list` or `stack.resolve`).")),
	container_id: opt(described(str({ min: 1, max: 128 }), "Container ID or 12+ character hex prefix.")),
	network_id: opt(described(str({ min: 1, max: 128 }), "Docker network ID or prefix.")),
	name: opt(
		described(
			str({ min: 1, max: 256 }),
			"Resource lookup or creation name (environment, container, network, stack, image, or volume).",
		),
	),
	image: opt(described(str({ min: 1, max: 512 }), "Docker image reference (such as `nginx:latest`).")),
	volume_name: opt(described(str({ min: 1, max: 256 }), "Docker volume name.")),
	stack_name: opt(described(str({ min: 1, max: 256 }), "Compose stack name.")),
	stack_file_content: opt(
		described(
			str({ min: 1, max: 1_048_576 }),
			"Docker Compose YAML content for `stack.create_standalone` or `stack.update`.",
		),
	),
	unmanaged: opt(described(bool(), "Only list standalone containers outside Compose stacks (`container.list`).")),
	force: opt(
		described(
			bool(),
			"Force removal (`container.delete`, `image.delete`, `volume.delete`, or `container.upgrade` backup cleanup).",
		),
	),
	all_unused: opt(described(bool(), "Prune all unused images rather than dangling images only (`image.prune`).")),
	tail: opt(described(int({ min: 1, max: 10_000 }), "Tail line count for `container.logs` (default `200`).")),
	timestamps: opt(described(bool(), "Include timestamps in `container.logs` output.")),
	timeout_sec: opt(described(int({ min: 1, max: 600 }), "Stop/restart timeout in seconds for container workflows.")),
	command: opt(described(str({ min: 1, max: 1024 }), "Executable for `container.exec`.")),
	command_args: opt(described(arr(str({ max: 2048 }), { max: 64 }), "Arguments for `container.exec`.")),
	shell_family: opt(
		described(
			PortainerShellFamilySchema,
			"Shell wrapper family for `container.exec` (`posix`, `powershell`, or `direct`).",
		),
	),
	driver: opt(described(str({ min: 1, max: 128 }), "Driver name for `network.create` or `volume.create`.")),
	internal: opt(described(bool(), "Create an internal Docker network (`network.create`).")),
	attachable: opt(described(bool(), "Create an attachable Docker network (`network.create`).")),
	enable_ipv6: opt(described(bool(), "Enable IPv6 on a created Docker network (`network.create`).")),
	labels: opt(described(map(str()), "Docker resource labels for `network.create` or `volume.create`.")),
	options: opt(described(map(str()), "Driver options for `network.create` or `volume.create`.")),
	names: opt(
		described(arr(str({ min: 1, max: 256 }), { min: 1, max: 50 }), "Container names for `container.upgrade_many`."),
	),
	timeout_ms: opt(described(int({ min: 1_000, max: 300_000 }), "Per-request timeout in milliseconds.")),
} as const;

export const PortainerWorkflowCallSchema = obj(PortainerWorkflowFieldsSchema);
export type PortainerWorkflowCall = Static<typeof PortainerWorkflowCallSchema>;

export const PortainerWorkflowResultSchema = obj({
	workflow: PortainerWorkflowNameSchema,
	endpointId: opt(int({ min: 1 })),
	summary: str(),
	result: JsonAnySchema,
});
export type PortainerWorkflowResult = Static<typeof PortainerWorkflowResultSchema>;

export const PortainerRawBatchItemSchema = obj({
	label: opt(str({ max: 128 })),
	method: opt(PortainerApiMethodSchema),
	path: str({ min: 1, max: 1024 }),
	query: opt(JsonAnySchema),
	body: opt(JsonAnySchema),
	body_mode: opt(PortainerBodyModeSchema),
});
export type PortainerRawBatchItem = Static<typeof PortainerRawBatchItemSchema>;

export const PortainerRequestFieldsSchema = {
	method: opt(described(PortainerApiMethodSchema, "HTTP method for a single request (default `GET`).")),
	path: opt(
		described(
			str({ min: 1, max: 1024 }),
			"Relative Portainer `/api` path (such as `/api/endpoints` or `/api/endpoints/1/docker/containers/json`).",
		),
	),
	query: opt(described(JsonAnySchema, "Query-string parameters object.")),
	body: opt(described(JsonAnySchema, "Request payload object or text.")),
	body_mode: opt(described(PortainerBodyModeSchema, "Payload encoding (`json` default, or `text`).")),
	requests: opt(
		described(
			arr(PortainerRawBatchItemSchema, { min: 1, max: 25 }),
			"Sequential batch of raw Portainer `/api` requests.",
		),
	),
	timeout_ms: opt(described(int({ min: 250, max: 120_000 }), "Per-request timeout in milliseconds.")),
	pause_ms: opt(described(int({ min: 0, max: 30_000 }), "Fixed pause between sequential batched requests.")),
	throttle_ms: opt(described(int({ min: 0, max: 30_000 }), "Minimum spacing between batched request attempts.")),
	retries: opt(
		described(int({ min: 0, max: 5 }), "Retries per batched GET request on transient HTTP/network failures."),
	),
	retry_delay_ms: opt(described(int({ min: 0, max: 30_000 }), "Initial delay in milliseconds before retrying.")),
	retry_backoff_factor: opt(described(num({ min: 1, max: 10 }), "Exponential backoff multiplier across retries.")),
	fail_fast: opt(described(bool(), "Stop a batch on the first non-retriable or exhausted failure (default `true`).")),
} as const;

export const PortainerRequestCallSchema = obj(PortainerRequestFieldsSchema);
export type PortainerRequestCall = Static<typeof PortainerRequestCallSchema>;

export const PortainerSingleResponseSchema = obj({
	status: int({ min: 100, max: 599 }),
	method: PortainerApiMethodSchema,
	path: str(),
	body: JsonAnySchema,
});
export type PortainerSingleResponse = Static<typeof PortainerSingleResponseSchema>;

export const PortainerBatchItemOutcomeSchema = obj({
	index: int({ min: 0 }),
	label: union([str(), nul()]),
	ok: bool(),
	method: PortainerApiMethodSchema,
	path: str(),
	attemptCount: int({ min: 1 }),
	durationMs: int({ min: 0 }),
	response: opt(PortainerSingleResponseSchema),
	error: opt(
		obj({
			message: str(),
			status: opt(int()),
			retriable: bool(),
		}),
	),
});
export type PortainerBatchItemOutcome = Static<typeof PortainerBatchItemOutcomeSchema>;

export const PortainerRequestOutcomeSchema = union([
	obj({
		mode: lit("single"),
		ok: lit(true),
		response: PortainerSingleResponseSchema,
	}),
	obj({
		mode: lit("batch"),
		ok: bool(),
		requestCount: int({ min: 1 }),
		attemptedCount: int({ min: 0 }),
		skippedCount: int({ min: 0 }),
		successCount: int({ min: 0 }),
		failureCount: int({ min: 0 }),
		stoppedEarly: bool(),
		results: arr(PortainerBatchItemOutcomeSchema),
	}),
]);
export type PortainerRequestOutcome = Static<typeof PortainerRequestOutcomeSchema>;

export const PortainerEndpointInputSchema = obj({
	baseUrl: str({ min: 1, max: 2048 }),
	allowInsecureTls: opt(bool()),
	readOnly: opt(bool()),
	allowDestructive: opt(bool()),
	keyHandle: opt(SecretHandle),
});
export type PortainerEndpointInput = Static<typeof PortainerEndpointInputSchema>;

export const SetPortainerConnectionSchema = obj({
	baseUrl: opt(str({ min: 1, max: 2048 })),
	allowInsecureTls: opt(bool()),
	keyHandle: opt(SecretHandle),
});
export type SetPortainerConnection = Static<typeof SetPortainerConnectionSchema>;

/** Main Portainer dashboard view (`rcarmo.portainer.endpoint`). */
export const EndpointView = portainerPlugin.view("endpoint");

/**
 * Workspace-inheritable Portainer endpoint (`rcarmo.portainer.endpoint`).
 * - `Use` (Viewer+, people and agents): redacted summary, live container/stack overview, curated workflows, and raw API requests.
 * - `Edit` (Editor+, people only): connection URL, TLS policy, `pi.secrets` API key replacement/clearing, guardrails, and Test connection.
 */
export const EndpointKind = portainerPlugin.thing("endpoint", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	state: {
		summary: PortainerEndpointSummarySchema,
		config: PortainerEndpointConfigSchema,
	},
	methods: {
		overview: method(
			obj({
				refresh: opt(bool()),
				environmentId: opt(int({ min: 1 })),
			}),
			PortainerOverviewSchema,
		),
		workflow: method(PortainerWorkflowCallSchema, PortainerWorkflowResultSchema),
		request: method(PortainerRequestCallSchema, PortainerRequestOutcomeSchema),
		setConnection: method(SetPortainerConnectionSchema, PortainerEndpointConfigSchema),
		setApiKey: method(
			obj({
				keyHandle: SecretHandle,
			}),
			PortainerEndpointConfigSchema,
		),
		clearApiKey: method(obj({}), PortainerEndpointConfigSchema),
		setSafety: method(
			obj({
				readOnly: opt(bool()),
				allowDestructive: opt(bool()),
			}),
			PortainerEndpointConfigSchema,
		),
		testConnection: method(obj({}), PortainerConnectionTestResultSchema),
	},
	ticks: {
		use: {
			label: messages.message("tickUse"),
			gives: ["summary", "overview", "workflow", "request"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["use", "config", "setConnection", "setApiKey", "clearApiKey", "setSafety", "testConnection"],
			atLeast: editor,
		},
	},
	input: PortainerEndpointInputSchema,
});

export type EndpointId = IdOf<typeof EndpointKind>;
export const EndpointId = str<EndpointId>();

/**
 * Person-only secret-staging & pre-make Test connection contract on the server.
 * Ensures plaintext API keys are staged under a short-lived one-time handle (`SecretHandle`)
 * and never enter `EndpointKind`'s make input, history, or worker processes.
 */
export const PortainerDraft = portainerPlugin.remote("draft", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		stageKey: method(
			obj({
				secret: str({ min: 1, max: 4096 }),
			}),
			obj({
				keyHandle: SecretHandle,
				keyHint: str(),
			}),
		),
		dropKey: method(obj({ keyHandle: SecretHandle }), obj({ dropped: bool() })),
		testDraft: method(
			obj({
				baseUrl: str({ min: 1, max: 2048 }),
				allowInsecureTls: bool(),
				keyHandle: SecretHandle,
			}),
			PortainerConnectionTestResultSchema,
		),
	},
});
