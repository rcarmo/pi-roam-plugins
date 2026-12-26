// Shared schemas, workspace-inheritable `rcarmo.proxmox.cluster` Thing contract, secret-staging draft contract,
// and personal preferences for `rcarmo.proxmox`.
// Plaintext API token secrets never enter `ClusterKind` inputs, state, worker memory, or preferences.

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
} from "../../shared/resource-dashboard/refresh.ts";
import { messages } from "./messages.ts";
import { proxmoxPlugin } from "./plugin.ts";
import { PROXMOX_WORKFLOW_FAMILIES, PROXMOX_WORKFLOW_IDS } from "./workflows.ts";

export { messages } from "./messages.ts";
export {
	buildProxmoxCapabilitiesPayload,
	buildProxmoxFamilySummaries,
	buildProxmoxRecommendations,
	buildProxmoxRequestHelpPayload,
	DEFAULT_PROXMOX_PORT,
	extractProxmoxHostLabel,
	extractProxmoxOrigin,
	getProxmoxWorkflowEntries,
	getProxmoxWorkflowHelp,
	isProxmoxWorkflowName,
	maskProxmoxTokenHint,
	normalizeProxmoxApiPath,
	normalizeProxmoxBaseUrl,
	PROXMOX_WORKFLOW_CAPABILITIES,
	PROXMOX_WORKFLOW_FAMILIES,
	PROXMOX_WORKFLOW_FAMILY_SUMMARIES,
	PROXMOX_WORKFLOW_IDS,
	type ProxmoxWorkflowFamily,
	type ProxmoxWorkflowName,
	parseProxmoxTokenInput,
	tryNormalizeProxmoxBaseUrl,
	validateProxmoxTokenId,
	type WorkflowCapabilityEntry,
	type WorkflowCapabilitySpec,
	type WorkflowFamilySummary,
} from "./workflows.ts";

/** Schema matching any valid JSON value (`JsonValue`) for Code Mode structured outputs and API payloads. */
export const JsonAnySchema = unknown() as Schema<JsonValue>;

/** One-time opaque handle referencing an API token secret staged in server memory by a signed-in person. */
export const SecretHandle = str({ min: 16, max: 128 });
export type SecretHandle = Static<typeof SecretHandle>;

export const ProxmoxTimeframeSchema = oneOf("hour", "day", "week");
export type ProxmoxTimeframe = Static<typeof ProxmoxTimeframeSchema>;

export const ProxmoxWorkflowNameSchema = oneOf(...PROXMOX_WORKFLOW_IDS);
export const ProxmoxWorkflowFamilySchema = oneOf(...PROXMOX_WORKFLOW_FAMILIES);
export const ProxmoxApiMethodSchema = oneOf("GET", "POST", "PUT", "DELETE");
export type ProxmoxApiMethod = Static<typeof ProxmoxApiMethodSchema>;

export const ProxmoxBodyModeSchema = oneOf("form", "json");
export type ProxmoxBodyMode = Static<typeof ProxmoxBodyModeSchema>;

export const ProxmoxShellFamilySchema = oneOf("posix", "powershell", "direct");
export type ProxmoxShellFamily = Static<typeof ProxmoxShellFamilySchema>;

/** Personal preference toggling whether the Proxmox cluster viewer appears in session `+` menus and `Cmd+K`. */
export const ProxmoxPanePreference = proxmoxPlugin.preference<boolean>("pane", {
	version: 1,
	schema: bool(),
	default: true,
});

/** Personal preference for the dashboard's RRD metrics timeframe. */
export const ProxmoxDefaultTimeframePreference = proxmoxPlugin.preference<ProxmoxTimeframe>("default-timeframe", {
	version: 1,
	schema: ProxmoxTimeframeSchema,
	default: "day",
});

/** Automatic dashboard reads while the pane or endpoint page is visible. */
export const ProxmoxAutoRefreshPreference = proxmoxPlugin.preference<boolean>("auto-refresh", {
	version: 1,
	schema: bool(),
	default: true,
});

export const ProxmoxRefreshMinutesPreference = proxmoxPlugin.preference<number>("refresh-minutes-per-hour", {
	version: 1,
	schema: int({ min: MIN_REFRESH_MINUTES, max: MAX_REFRESH_MINUTES }),
	default: DEFAULT_REFRESH_MINUTES,
});

// A live request to close Proxmox tabs in this session, not a saved layout change.
export const ProxmoxPaneCloseEvent = obj({ id: int({ min: 1 }) });
export const ProxmoxPaneClose = proxmoxPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: ProxmoxPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export const ProxmoxHealthStatusSchema = obj({
	state: oneOf("unconfigured", "unknown", "connected", "error"),
	checkedAt: union([int({ min: 0 }), nul()]),
	pveVersion: union([str(), nul()]),
	release: union([str(), nul()]),
	clusterName: union([str(), nul()]),
	quorum: union([bool(), nul()]),
	nodeCount: int({ min: 0 }),
	onlineNodeCount: int({ min: 0 }),
	vmCount: int({ min: 0 }),
	runningVmCount: int({ min: 0 }),
	lxcCount: int({ min: 0 }),
	runningLxcCount: int({ min: 0 }),
	storageCount: int({ min: 0 }),
	lastError: union([str(), nul()]),
});
export type ProxmoxHealthStatus = Static<typeof ProxmoxHealthStatusSchema>;

export const EMPTY_PROXMOX_HEALTH_STATUS: ProxmoxHealthStatus = {
	state: "unconfigured",
	checkedAt: null,
	pveVersion: null,
	release: null,
	clusterName: null,
	quorum: null,
	nodeCount: 0,
	onlineNodeCount: 0,
	vmCount: 0,
	runningVmCount: 0,
	lxcCount: 0,
	runningLxcCount: 0,
	storageCount: 0,
	lastError: null,
};

/** Redacted summary visible to `Use` holders (viewers, participants, and session agents). */
export const ProxmoxClusterSummarySchema = obj({
	baseUrlHost: str(),
	tokenId: str(),
	tokenConfigured: bool(),
	tokenHint: union([str(), nul()]),
	allowInsecureTls: bool(),
	readOnly: bool(),
	allowDestructive: bool(),
	status: ProxmoxHealthStatusSchema,
});
export type ProxmoxClusterSummary = Static<typeof ProxmoxClusterSummarySchema>;

/** Configuration visible exclusively to people holding `Edit`. Never includes plaintext or ciphertext secrets. */
export const ProxmoxClusterConfigSchema = obj({
	baseUrl: str(),
	origin: str(),
	tokenId: str(),
	tokenConfigured: bool(),
	tokenHint: union([str(), nul()]),
	allowInsecureTls: bool(),
	readOnly: bool(),
	allowDestructive: bool(),
});
export type ProxmoxClusterConfig = Static<typeof ProxmoxClusterConfigSchema>;

export const ProxmoxConnectionTestResultSchema = obj({
	ok: bool(),
	checkedAt: int({ min: 0 }),
	latencyMs: int({ min: 0 }),
	pveVersion: union([str(), nul()]),
	release: union([str(), nul()]),
	clusterName: union([str(), nul()]),
	quorum: union([bool(), nul()]),
	nodeCount: int({ min: 0 }),
	guestCount: int({ min: 0 }),
	error: union([str(), nul()]),
});
export type ProxmoxConnectionTestResult = Static<typeof ProxmoxConnectionTestResultSchema>;

export const ProxmoxNodeSummarySchema = obj({
	node: str(),
	status: str(),
	cpuRatio: union([num(), nul()]),
	maxCpu: union([int({ min: 0 }), nul()]),
	memBytes: union([num(), nul()]),
	maxMemBytes: union([num(), nul()]),
	diskBytes: union([num(), nul()]),
	maxDiskBytes: union([num(), nul()]),
	uptimeSeconds: union([int({ min: 0 }), nul()]),
});
export type ProxmoxNodeSummary = Static<typeof ProxmoxNodeSummarySchema>;

export const ProxmoxGuestSummarySchema = obj({
	vmid: int({ min: 1 }),
	type: oneOf("qemu", "lxc"),
	name: str(),
	node: str(),
	status: str(),
	template: bool(),
	tags: union([str(), nul()]),
	cpuRatio: union([num(), nul()]),
	maxCpu: union([int({ min: 0 }), nul()]),
	memBytes: union([num(), nul()]),
	maxMemBytes: union([num(), nul()]),
	diskBytes: union([num(), nul()]),
	maxDiskBytes: union([num(), nul()]),
	uptimeSeconds: union([int({ min: 0 }), nul()]),
});
export type ProxmoxGuestSummary = Static<typeof ProxmoxGuestSummarySchema>;

export const ProxmoxStorageSummarySchema = obj({
	id: str(),
	storage: str(),
	node: union([str(), nul()]),
	plugintype: union([str(), nul()]),
	status: str(),
	shared: bool(),
	content: union([str(), nul()]),
	diskBytes: union([num(), nul()]),
	maxDiskBytes: union([num(), nul()]),
});
export type ProxmoxStorageSummary = Static<typeof ProxmoxStorageSummarySchema>;

export const ProxmoxClusterOverviewSchema = obj({
	summary: ProxmoxClusterSummarySchema,
	nodes: arr(ProxmoxNodeSummarySchema),
	guests: arr(ProxmoxGuestSummarySchema),
	storages: arr(ProxmoxStorageSummarySchema),
});
export type ProxmoxClusterOverview = Static<typeof ProxmoxClusterOverviewSchema>;

export const ProxmoxWorkflowTargetSchema = obj({
	status: opt(described(str({ max: 64 }), "Desired guest status (for example 'running' or 'stopped').")),
	qmpstatus: opt(described(str({ max: 64 }), "Desired QEMU QMP status (for example 'running').")),
});
export type ProxmoxWorkflowTarget = Static<typeof ProxmoxWorkflowTargetSchema>;

export const ProxmoxWorkflowFieldsSchema = {
	workflow: described(
		ProxmoxWorkflowNameSchema,
		"Curated Proxmox workflow identifier (from `capabilities`, `recommend`, or `workflow_help`).",
	),
	vmid: opt(described(int({ min: 1 }), "Target QEMU VM or LXC container numeric ID.")),
	node: opt(described(str({ min: 1, max: 255 }), "Proxmox cluster node name (auto-resolved when omitted on guests).")),
	storage: opt(described(str({ min: 1, max: 255 }), "Proxmox storage pool identifier.")),
	upid: opt(described(str({ min: 1, max: 512 }), "Proxmox task UPID identifier.")),
	backup_volid: opt(described(str({ min: 1, max: 1024 }), "Backup archive volume ID for `backup.restore`.")),
	storage_type: opt(
		described(str({ min: 1, max: 128 }), "Storage plugin type for `storage.create` (dir, nfs, zfspool)."),
	),
	timeout_ms: opt(described(int({ min: 100, max: 600_000 }), "Maximum wait time in milliseconds for async tasks.")),
	poll_ms: opt(described(int({ min: 50, max: 60_000 }), "Polling interval in milliseconds while waiting on tasks.")),
	force: opt(described(bool(), "Force stop or disk unlink when supported by the workflow.")),
	target: opt(ProxmoxWorkflowTargetSchema),
	timeframe: opt(
		described(str({ min: 1, max: 32 }), "RRD metrics timeframe (`hour`, `day`, `week`, `month`, `year`)."),
	),
	cf: opt(described(str({ min: 1, max: 32 }), "RRD consolidation function (`AVERAGE` or `MAX`).")),
	metric: opt(described(str({ min: 1, max: 128 }), "Single RRD metric key to keep in `metrics.*` results.")),
	metrics: opt(described(arr(str({ min: 1, max: 128 }), { max: 64 }), "Multiple RRD metric keys to keep.")),
	snapshot_name: opt(described(str({ min: 1, max: 128 }), "Snapshot identifier for `*.snapshot.*` workflows.")),
	description: opt(described(str({ max: 2048 }), "Optional snapshot or clone description.")),
	name: opt(described(str({ min: 1, max: 255 }), "VM name for `vm.create`.")),
	hostname: opt(described(str({ min: 1, max: 255 }), "Container hostname for `lxc.create`.")),
	memory: opt(described(int({ min: 16, max: 16_777_216 }), "Memory allocation in MiB for create workflows.")),
	cores: opt(described(int({ min: 1, max: 1024 }), "CPU core count for create workflows.")),
	sockets: opt(described(int({ min: 1, max: 64 }), "CPU socket count for `vm.create`.")),
	ostype: opt(described(str({ min: 1, max: 64 }), "Guest OS type for `vm.create` (for example `l26`).")),
	net0: opt(described(str({ min: 1, max: 1024 }), "Primary NIC spec for create workflows.")),
	ostemplate: opt(described(str({ min: 1, max: 1024 }), "Container template volume ID for `lxc.create`.")),
	rootfs: opt(described(str({ min: 1, max: 1024 }), "Root filesystem spec for `lxc.create` (such as `local-lvm:8`).")),
	password: opt(described(str({ min: 1, max: 512 }), "Optional initial root password for `lxc.create`.")),
	ssh_public_keys: opt(described(str({ min: 1, max: 16_384 }), "Authorized SSH public keys for `lxc.create`.")),
	unprivileged: opt(described(bool(), "Create an unprivileged LXC container (`lxc.create`).")),
	config: opt(
		described(
			map(JsonAnySchema),
			"Additional Proxmox form parameters merged into `vm.create`, `lxc.create`, or `storage.create`.",
		),
	),
	newid: opt(described(int({ min: 1 }), "Destination VMID for `vm.clone`.")),
	new_name: opt(described(str({ min: 1, max: 255 }), "Optional guest name for `vm.clone`.")),
	target_node: opt(described(str({ min: 1, max: 255 }), "Destination node for `vm.clone` or `vm.migrate`.")),
	target_storage: opt(
		described(str({ min: 1, max: 255 }), "Destination storage for `vm.clone`, `vm.migrate`, or `backup.restore`."),
	),
	full: opt(described(bool(), "Perform a full storage clone in `vm.clone`.")),
	online: opt(described(bool(), "Attempt live migration in `vm.migrate`.")),
	with_local_disks: opt(described(bool(), "Migrate local disks in `vm.migrate`.")),
	mode: opt(described(str({ min: 1, max: 64 }), "Backup mode for `backup.create` (`snapshot`, `suspend`, `stop`).")),
	compress: opt(
		described(str({ min: 1, max: 64 }), "Backup compression for `backup.create` (`zstd`, `lzo`, `gzip`)."),
	),
	slot: opt(described(str({ min: 1, max: 32 }), "VM CD-ROM bus slot for ISO attach/detach (default `ide2`).")),
	iso_volume: opt(described(str({ min: 1, max: 1024 }), "ISO volume ID for `vm.iso.attach` or `vm.create`.")),
	disk: opt(described(str({ min: 1, max: 64 }), "Disk slot identifier (`scsi0`, `virtio0`, `sata0`, `ide0`).")),
	size: opt(described(str({ min: 1, max: 64 }), "Target size or delta for `vm.disk.resize` (such as `+10G`).")),
	download_url: opt(described(str({ min: 1, max: 2048 }), "Public source URL for `storage.download_url`.")),
	filename: opt(described(str({ min: 1, max: 512 }), "Destination filename for `storage.download_url`.")),
	content: opt(
		described(
			str({ min: 1, max: 64 }),
			"Storage content filter or download type (`iso`, `vztmpl`, `import`, `backup`).",
		),
	),
	checksum: opt(described(str({ min: 1, max: 512 }), "Expected checksum for `storage.download_url`.")),
	checksum_algorithm: opt(described(str({ min: 1, max: 64 }), "Checksum algorithm (`sha256`, `sha512`).")),
	compression: opt(described(str({ min: 1, max: 64 }), "Optional decompression mode for `storage.download_url`.")),
	verify_certificates: opt(described(bool(), "Verify TLS certificates during `storage.download_url`.")),
	command: opt(described(str({ min: 1, max: 4096 }), "Executable or command for `vm.agent.exec`.")),
	command_args: opt(described(arr(str({ max: 4096 }), { max: 128 }), "Arguments passed to `vm.agent.exec`.")),
	input_data: opt(described(str({ max: 65_536 }), "Optional stdin text passed to `vm.agent.exec`.")),
	shell_family: opt(
		described(
			ProxmoxShellFamilySchema,
			"Wrapper shell for `vm.agent.exec` (`posix` default, `powershell`, or `direct`).",
		),
	),
	limit: opt(described(int({ min: 1, max: 1000 }), "Maximum entries returned by `task.list` or `node.log`.")),
	lines: opt(described(int({ min: 1, max: 5000 }), "Syslog line limit for `node.log`.")),
} as const;

export const ProxmoxWorkflowCallSchema = obj(ProxmoxWorkflowFieldsSchema);
export type ProxmoxWorkflowCall = Static<typeof ProxmoxWorkflowCallSchema>;

export const ProxmoxWorkflowResultSchema = obj({
	workflow: ProxmoxWorkflowNameSchema,
	vmid: opt(int({ min: 1 })),
	node: opt(str()),
	summary: str(),
	result: JsonAnySchema,
});
export type ProxmoxWorkflowResult = Static<typeof ProxmoxWorkflowResultSchema>;

export const ProxmoxBatchRequestItemSchema = obj({
	label: opt(described(str({ max: 120 }), "Optional caller label for correlating this batch item.")),
	method: opt(described(ProxmoxApiMethodSchema, "HTTP method (defaults to `GET`).")),
	path: described(
		str({ min: 1, max: 2048 }),
		"Relative Proxmox `/api2/json` path (for example `/cluster/resources`).",
	),
	query: opt(described(map(JsonAnySchema), "Optional query-string key/value parameters.")),
	body: opt(described(map(JsonAnySchema), "Optional form or JSON request body object.")),
	body_mode: opt(described(ProxmoxBodyModeSchema, "Body encoding (`form` default or `json`).")),
});
export type ProxmoxBatchRequestItem = Static<typeof ProxmoxBatchRequestItemSchema>;

export const ProxmoxRequestFieldsSchema = {
	method: opt(described(ProxmoxApiMethodSchema, "HTTP method for a single request (defaults to `GET`).")),
	path: opt(
		described(str({ min: 1, max: 2048 }), "Relative Proxmox `/api2/json` path when sending a single request."),
	),
	query: opt(described(map(JsonAnySchema), "Query-string parameters for a single request.")),
	body: opt(described(map(JsonAnySchema), "Request body object for a single request.")),
	body_mode: opt(described(ProxmoxBodyModeSchema, "Body encoding (`form` default or `json`).")),
	requests: opt(
		described(
			arr(ProxmoxBatchRequestItemSchema, { min: 1, max: 50 }),
			"Sequential batch of up to 50 Proxmox API requests.",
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

export const ProxmoxRequestCallSchema = obj(ProxmoxRequestFieldsSchema);
export type ProxmoxRequestCall = Static<typeof ProxmoxRequestCallSchema>;

export const ProxmoxSingleResponseSchema = obj({
	status: int({ min: 100, max: 599 }),
	method: ProxmoxApiMethodSchema,
	path: str(),
	body: JsonAnySchema,
});
export type ProxmoxSingleResponse = Static<typeof ProxmoxSingleResponseSchema>;

export const ProxmoxBatchItemOutcomeSchema = obj({
	index: int({ min: 0 }),
	label: union([str(), nul()]),
	ok: bool(),
	method: ProxmoxApiMethodSchema,
	path: str(),
	attemptCount: int({ min: 1 }),
	durationMs: int({ min: 0 }),
	response: opt(ProxmoxSingleResponseSchema),
	error: opt(
		obj({
			message: str(),
			status: opt(int()),
			retriable: bool(),
		}),
	),
});
export type ProxmoxBatchItemOutcome = Static<typeof ProxmoxBatchItemOutcomeSchema>;

export const ProxmoxRequestOutcomeSchema = union([
	obj({
		mode: lit("single"),
		ok: lit(true),
		response: ProxmoxSingleResponseSchema,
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
		results: arr(ProxmoxBatchItemOutcomeSchema),
	}),
]);
export type ProxmoxRequestOutcome = Static<typeof ProxmoxRequestOutcomeSchema>;

export const ProxmoxClusterInputSchema = obj({
	baseUrl: str({ min: 1, max: 2048 }),
	tokenId: str({ min: 3, max: 256 }),
	allowInsecureTls: opt(bool()),
	readOnly: opt(bool()),
	allowDestructive: opt(bool()),
	tokenHandle: opt(SecretHandle),
});
export type ProxmoxClusterInput = Static<typeof ProxmoxClusterInputSchema>;

export const SetProxmoxConnectionSchema = obj({
	baseUrl: opt(str({ min: 1, max: 2048 })),
	tokenId: opt(str({ min: 3, max: 256 })),
	allowInsecureTls: opt(bool()),
	tokenHandle: opt(SecretHandle),
});
export type SetProxmoxConnection = Static<typeof SetProxmoxConnectionSchema>;

/** Main cluster dashboard view (`rcarmo.proxmox.cluster`). */
export const ClusterView = proxmoxPlugin.view("cluster");

/**
 * Workspace-inheritable Proxmox VE cluster (`rcarmo.proxmox.cluster`).
 * - `Use` (Viewer+, people and agents): redacted summary, live cluster overview, curated workflows, and raw API requests.
 * - `Edit` (Editor+, people only): connection URL, TLS policy, `pi.secrets` token replacement/clearing, guardrails, and Test Connection.
 */
export const ClusterKind = proxmoxPlugin.thing("cluster", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	state: {
		summary: ProxmoxClusterSummarySchema,
		config: ProxmoxClusterConfigSchema,
	},
	methods: {
		overview: method(obj({ refresh: opt(bool()) }), ProxmoxClusterOverviewSchema),
		workflow: method(ProxmoxWorkflowCallSchema, ProxmoxWorkflowResultSchema),
		request: method(ProxmoxRequestCallSchema, ProxmoxRequestOutcomeSchema),
		setConnection: method(SetProxmoxConnectionSchema, ProxmoxClusterConfigSchema),
		setToken: method(
			obj({
				tokenId: opt(str({ min: 3, max: 256 })),
				tokenHandle: SecretHandle,
			}),
			ProxmoxClusterConfigSchema,
		),
		clearToken: method(obj({}), ProxmoxClusterConfigSchema),
		setSafety: method(
			obj({
				readOnly: opt(bool()),
				allowDestructive: opt(bool()),
			}),
			ProxmoxClusterConfigSchema,
		),
		testConnection: method(obj({}), ProxmoxConnectionTestResultSchema),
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
			gives: ["use", "config", "setConnection", "setToken", "clearToken", "setSafety", "testConnection"],
			atLeast: editor,
		},
	},
	input: ProxmoxClusterInputSchema,
});

export type ClusterId = IdOf<typeof ClusterKind>;
export const ClusterId = str<ClusterId>();

/**
 * Person-only secret-staging & pre-make Test Connection contract on the server.
 * Ensures plaintext API token secrets are staged under a short-lived one-time handle (`SecretHandle`)
 * and never enter `ClusterKind`'s make input, history, or worker processes.
 */
export const ProxmoxDraft = proxmoxPlugin.remote("draft", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		stageToken: method(
			obj({
				tokenId: opt(str({ max: 256 })),
				secret: str({ min: 1, max: 4096 }),
			}),
			obj({
				tokenHandle: SecretHandle,
				tokenId: str(),
				tokenHint: str(),
			}),
		),
		dropToken: method(obj({ tokenHandle: SecretHandle }), obj({ dropped: bool() })),
		testDraft: method(
			obj({
				baseUrl: str({ min: 1, max: 2048 }),
				tokenId: opt(str({ max: 256 })),
				allowInsecureTls: bool(),
				tokenHandle: SecretHandle,
			}),
			ProxmoxConnectionTestResultSchema,
		),
	},
});
