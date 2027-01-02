// Portainer workflow capability catalog (42 workflows across 6 families), progressive discovery helpers,
// URL/path normalization with strict segment confinement, and API key parsing/masking for `rcarmo.portainer`.

import type { JsonValue } from "@earendil-works/pi-roam/v1";

export const DEFAULT_PORTAINER_PORT = 9443;

export const PORTAINER_WORKFLOW_FAMILIES = ["container", "endpoint", "image", "network", "stack", "volume"] as const;

export type PortainerWorkflowFamily = (typeof PORTAINER_WORKFLOW_FAMILIES)[number];

export const PORTAINER_WORKFLOW_IDS = [
	"endpoint.list",
	"endpoint.resolve",
	"endpoint.inspect",
	"endpoint.ping",
	"endpoint.docker_info",
	"endpoint.docker_version",
	"endpoint.system_df",
	"stack.list",
	"stack.resolve",
	"stack.file",
	"stack.create_standalone",
	"stack.update",
	"stack.pull_and_update",
	"stack.delete",
	"container.list",
	"container.resolve",
	"container.inspect",
	"container.compose",
	"container.start",
	"container.stop",
	"container.restart",
	"container.logs",
	"container.mounts",
	"container.exec",
	"container.upgrade",
	"container.upgrade_many",
	"container.delete",
	"image.list",
	"image.inspect",
	"image.pull",
	"image.delete",
	"image.prune",
	"image.update_check",
	"network.list",
	"network.inspect",
	"network.create",
	"network.delete",
	"volume.list",
	"volume.inspect",
	"volume.create",
	"volume.delete",
	"volume.prune",
] as const;

export type PortainerWorkflowName = (typeof PORTAINER_WORKFLOW_IDS)[number];

const WORKFLOW_ID_SET: ReadonlySet<string> = new Set(PORTAINER_WORKFLOW_IDS);

export function isPortainerWorkflowName(value: string): value is PortainerWorkflowName {
	return WORKFLOW_ID_SET.has(value);
}

export type WorkflowCapabilitySpec = {
	readonly category: PortainerWorkflowFamily;
	readonly summary: string;
	readonly requiredFields: readonly string[];
	readonly optionalFields?: readonly string[];
	readonly mutating?: boolean;
	readonly destructive?: boolean;
	readonly recommendedFor?: readonly string[];
	readonly seeAlso?: readonly PortainerWorkflowName[];
	readonly guidance?: readonly string[];
	readonly exampleFields?: Readonly<Record<string, JsonValue>>;
};

export const PORTAINER_WORKFLOW_FAMILY_SUMMARIES: Readonly<Record<PortainerWorkflowFamily, string>> = {
	container: "Container lifecycle, logs, bounded exec, Compose export, and standalone upgrade workflows.",
	endpoint: "Portainer environment discovery and Docker daemon inspection workflows.",
	image: "Image inventory, pull, cleanup, and digest update-check workflows.",
	network: "Docker network inventory, creation, and deletion workflows.",
	stack: "Compose stack lookup, file inspection, creation, update, and pull-update workflows.",
	volume: "Docker volume inventory, creation, deletion, and prune workflows.",
};

export const PORTAINER_WORKFLOW_CAPABILITIES: Readonly<Record<PortainerWorkflowName, WorkflowCapabilitySpec>> = {
	"endpoint.list": {
		category: "endpoint",
		summary: "List Portainer Docker environments.",
		requiredFields: [],
	},
	"endpoint.resolve": {
		category: "endpoint",
		summary: "Resolve a Portainer environment by numeric ID or name.",
		requiredFields: [],
		optionalFields: ["endpoint_id", "name"],
		recommendedFor: ["finding an endpoint_id before container, stack, image, network, or volume workflows"],
	},
	"endpoint.inspect": {
		category: "endpoint",
		summary: "Inspect one Portainer environment.",
		requiredFields: ["endpoint_id"],
	},
	"endpoint.ping": {
		category: "endpoint",
		summary: "Ping the Docker daemon behind a Portainer environment.",
		requiredFields: ["endpoint_id"],
	},
	"endpoint.docker_info": {
		category: "endpoint",
		summary: "Read Docker daemon system information for an environment.",
		requiredFields: ["endpoint_id"],
	},
	"endpoint.docker_version": {
		category: "endpoint",
		summary: "Read Docker Engine version details for an environment.",
		requiredFields: ["endpoint_id"],
	},
	"endpoint.system_df": {
		category: "endpoint",
		summary: "Read Docker disk-usage summary (images, containers, volumes, build cache).",
		requiredFields: ["endpoint_id"],
		recommendedFor: ["checking host storage pressure before cleanup or image pulls"],
	},

	"stack.list": {
		category: "stack",
		summary: "List Compose stacks, optionally filtered to one environment. Environment values are withheld.",
		requiredFields: [],
		optionalFields: ["endpoint_id"],
	},
	"stack.resolve": {
		category: "stack",
		summary: "Resolve a Compose stack by ID or name. Environment values are withheld.",
		requiredFields: [],
		optionalFields: ["endpoint_id", "stack_id", "stack_name", "name"],
		recommendedFor: ["finding a stack_id before updating or deleting"],
	},
	"stack.file": {
		category: "stack",
		summary: "Identify a stack. Authored Compose content is withheld because it can contain environment values.",
		requiredFields: [],
		optionalFields: ["endpoint_id", "stack_id", "stack_name", "name"],
	},
	"stack.create_standalone": {
		category: "stack",
		summary: "Create a standalone Compose stack from YAML content.",
		requiredFields: ["endpoint_id", "stack_name", "stack_file_content"],
		mutating: true,
	},
	"stack.update": {
		category: "stack",
		summary: "Update an existing Compose stack with supplied YAML content.",
		requiredFields: ["endpoint_id", "stack_id", "stack_file_content"],
		mutating: true,
	},
	"stack.pull_and_update": {
		category: "stack",
		summary: "Resolve a stack, re-read its Compose file, and redeploy with image pull enabled.",
		requiredFields: [],
		optionalFields: ["endpoint_id", "stack_id", "stack_name", "name"],
		mutating: true,
		recommendedFor: ["refreshing stack-managed workloads", "safe Compose image updates"],
		guidance: ["Prefer this over container.upgrade for stack-managed containers."],
	},
	"stack.delete": {
		category: "stack",
		summary: "Delete a Compose stack from an environment.",
		requiredFields: ["endpoint_id", "stack_id"],
		mutating: true,
		destructive: true,
	},

	"container.list": {
		category: "container",
		summary: "List containers on an environment with Compose stack ownership.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["unmanaged"],
	},
	"container.resolve": {
		category: "container",
		summary: "Resolve a container by exact/12+ char ID prefix or name.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name"],
		recommendedFor: ["finding a precise container ID and stack ownership before inspect, upgrade, or delete"],
	},
	"container.inspect": {
		category: "container",
		summary: "Inspect Docker configuration and state. Environment values are withheld.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name"],
	},
	"container.compose": {
		category: "container",
		summary: "Show a diagnostic Compose preview with the environment omitted. Do not deploy it.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name"],
	},
	"container.start": {
		category: "container",
		summary: "Start a stopped container.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name"],
		mutating: true,
	},
	"container.stop": {
		category: "container",
		summary: "Stop a running container.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name", "timeout_sec"],
		mutating: true,
	},
	"container.restart": {
		category: "container",
		summary: "Restart a container.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name", "timeout_sec"],
		mutating: true,
	},
	"container.logs": {
		category: "container",
		summary: "Read bounded stdout/stderr logs from a container.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name", "tail", "timestamps"],
	},
	"container.mounts": {
		category: "container",
		summary: "Inspect bind and volume mount attachments on a container.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name"],
	},
	"container.exec": {
		category: "container",
		summary: "Run a bounded non-interactive command inside a running container.",
		requiredFields: ["endpoint_id", "command"],
		optionalFields: ["container_id", "name", "command_args", "shell_family"],
		mutating: true,
		destructive: true,
		recommendedFor: ["one-off diagnostics inside a container without opening an interactive shell"],
		guidance: [
			"Keep commands short and non-interactive; streaming attach is not supported.",
			"Use shell_family='posix' for Linux/Unix containers, 'powershell' for Windows containers, or 'direct' for raw argv.",
			"Arbitrary in-container command execution is destructive-tier: it requires Allow destructive workflows as well as read-only mode off.",
		],
	},
	"container.upgrade": {
		category: "container",
		summary: "Upgrade a standalone container, verifying its mounts and readiness before removing the original.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name", "image", "timeout_sec", "force"],
		mutating: true,
		recommendedFor: ["refreshing standalone containers safely"],
		guidance: [
			"Prefer stack.pull_and_update for Compose stack-managed workloads.",
			"If the outcome is needs_review, inspect the exact containers and intended backup name before retrying. The workflow has not confirmed backup removal.",
			"Upgrades never force removal or delete volumes. The legacy force flag still requires Allow destructive workflows.",
		],
	},
	"container.upgrade_many": {
		category: "container",
		summary: "Upgrade multiple standalone containers in order, stopping the batch if an upgrade needs review.",
		requiredFields: ["endpoint_id", "names"],
		optionalFields: ["image", "timeout_sec", "force"],
		mutating: true,
		recommendedFor: ["batch refreshing standalone containers"],
		guidance: [
			"Prefer stack.pull_and_update for Compose stack-managed workloads.",
			"Passing force=true requires Allow destructive workflows.",
		],
	},
	"container.delete": {
		category: "container",
		summary: "Delete a container (optionally forcing removal and anonymous volumes).",
		requiredFields: ["endpoint_id"],
		optionalFields: ["container_id", "name", "force"],
		mutating: true,
		destructive: true,
	},

	"image.list": {
		category: "image",
		summary: "List Docker images on an environment.",
		requiredFields: ["endpoint_id"],
	},
	"image.inspect": {
		category: "image",
		summary: "Inspect one Docker image on an environment.",
		requiredFields: ["endpoint_id", "image"],
	},
	"image.pull": {
		category: "image",
		summary: "Pull an image tag from its registry on an environment.",
		requiredFields: ["endpoint_id", "image"],
		mutating: true,
	},
	"image.delete": {
		category: "image",
		summary: "Delete an image from an environment.",
		requiredFields: ["endpoint_id", "image"],
		optionalFields: ["force"],
		mutating: true,
		destructive: true,
	},
	"image.prune": {
		category: "image",
		summary: "Prune unused or dangling Docker images on an environment.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["all_unused"],
		mutating: true,
		destructive: true,
	},
	"image.update_check": {
		category: "image",
		summary: "Compare local RepoDigests against the upstream registry digest.",
		requiredFields: ["endpoint_id", "image"],
		recommendedFor: ["update planning", "digest drift checks before pull or upgrade"],
	},

	"network.list": {
		category: "network",
		summary: "List Docker networks on an environment.",
		requiredFields: ["endpoint_id"],
	},
	"network.inspect": {
		category: "network",
		summary: "Inspect a Docker network by ID prefix or name.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["network_id", "name"],
	},
	"network.create": {
		category: "network",
		summary: "Create a Docker network on an environment.",
		requiredFields: ["endpoint_id", "name"],
		optionalFields: ["driver", "internal", "attachable", "enable_ipv6", "labels", "options"],
		mutating: true,
	},
	"network.delete": {
		category: "network",
		summary: "Delete a Docker network from an environment.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["network_id", "name"],
		mutating: true,
		destructive: true,
	},

	"volume.list": {
		category: "volume",
		summary: "List Docker volumes on an environment.",
		requiredFields: ["endpoint_id"],
	},
	"volume.inspect": {
		category: "volume",
		summary: "Inspect a Docker volume on an environment.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["volume_name", "name"],
	},
	"volume.create": {
		category: "volume",
		summary: "Create a Docker volume on an environment.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["volume_name", "name", "driver", "labels", "options"],
		mutating: true,
	},
	"volume.delete": {
		category: "volume",
		summary: "Delete a Docker volume from an environment.",
		requiredFields: ["endpoint_id"],
		optionalFields: ["volume_name", "name", "force"],
		mutating: true,
		destructive: true,
	},
	"volume.prune": {
		category: "volume",
		summary: "Prune unused Docker volumes on an environment.",
		requiredFields: ["endpoint_id"],
		mutating: true,
		destructive: true,
	},
};

function hasControlOrWhitespace(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x20 || code === 0x7f) return true;
	}
	return false;
}

/**
 * Normalizes a bare hostname/IP or full HTTP(S) URL to a canonical Portainer `/api` endpoint.
 * Defaults bare hosts to `https://<host>:9443/api` and rejects non-HTTP(S) schemes or embedded URL credentials.
 */
export function normalizePortainerBaseUrl(raw: string, defaultPort = DEFAULT_PORTAINER_PORT): string {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new Error("Portainer host or API URL is required.");
	}

	let candidate = trimmed;
	if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
		const cleanHost = candidate.replace(/^\/+/, "").replace(/\/+$/, "");
		if (!cleanHost || cleanHost.includes("/")) {
			throw new Error("Provide a bare host/IP (such as portainer.lan) or a full https:// URL.");
		}
		const hasExplicitPort = cleanHost.startsWith("[")
			? /\]:\d+$/.test(cleanHost)
			: /:\d+$/.test(cleanHost) && cleanHost.indexOf(":") === cleanHost.lastIndexOf(":");
		candidate = hasExplicitPort
			? `https://${cleanHost}/api`
			: cleanHost.includes(":") && !cleanHost.startsWith("[")
				? `https://[${cleanHost}]:${defaultPort}/api`
				: `https://${cleanHost}:${defaultPort}/api`;
	}

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		throw new Error("Invalid Portainer URL.");
	}

	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error("Portainer URL must use https:// (or http:// for a local proxy).");
	}
	if (parsed.username || parsed.password) {
		throw new Error("Portainer URL must not embed credentials; seal the API key separately.");
	}
	if (!parsed.hostname) {
		throw new Error("Portainer URL must include a hostname or IP address.");
	}

	let pathname = parsed.pathname.replace(/\/+$/, "");
	if (!pathname || pathname === "/") {
		pathname = "/api";
	} else if (!pathname.endsWith("/api")) {
		pathname = `${pathname}/api`;
	}
	parsed.pathname = pathname;
	parsed.search = "";
	parsed.hash = "";
	return parsed.toString().replace(/\/+$/, "");
}

export function tryNormalizePortainerBaseUrl(raw: string): string | null {
	try {
		return normalizePortainerBaseUrl(raw);
	} catch {
		return null;
	}
}

export function extractPortainerOrigin(baseUrl: string): string {
	const normalized = normalizePortainerBaseUrl(baseUrl);
	return new URL(normalized).origin.toLowerCase();
}

export function extractPortainerHostLabel(baseUrl: string): string {
	try {
		return new URL(baseUrl).host;
	} catch {
		return baseUrl
			.replace(/^https?:\/\//i, "")
			.replace(/\/api.*$/i, "")
			.trim();
	}
}

function validatePortainerPathSegments(path: string): void {
	for (const segment of path.split("/")) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			throw new Error("Portainer API path contains invalid percent encoding.");
		}
		if (decoded === "." || decoded === "..") {
			throw new Error("Portainer API path must not contain dot or traversal segments.");
		}
		// Docker image references may contain encoded slashes. Validate their decoded subsegments too.
		if (/[\\?#%;]/.test(decoded) || hasControlOrWhitespace(decoded)) {
			throw new Error(
				"Portainer API path contains a forbidden delimiter, escape, whitespace, or control character.",
			);
		}
		if (decoded.includes("/")) {
			for (const inner of decoded.split("/")) {
				if (inner === "." || inner === "..") {
					throw new Error("Portainer API path must not contain encoded traversal segments.");
				}
			}
		}
	}
}

/**
 * Validates and normalizes a relative Portainer API path into a sub-path under `/api`.
 * Accepts `/api/endpoints`, `api/endpoints`, `/endpoints`, or `endpoints` -> `"/endpoints"`.
 */
export function normalizePortainerApiPath(rawPath: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) {
		throw new Error("Portainer API path is required.");
	}
	if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) {
		throw new Error("Use a relative Portainer API path (such as /api/endpoints), not an absolute URL.");
	}
	let next = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
	if (next.startsWith("//")) {
		throw new Error("Use a relative Portainer API path with a single leading slash.");
	}
	if (next === "/api") {
		next = "/";
	} else if (next.startsWith("/api/")) {
		next = next.slice("/api".length);
	}
	if (next.startsWith("//")) {
		throw new Error("Use a relative Portainer API path without duplicate slashes.");
	}
	validatePortainerPathSegments(next);
	return next;
}

export function formatCanonicalPortainerApiPath(normalizedSubPath: string): string {
	return normalizedSubPath === "/" ? "/api" : `/api${normalizedSubPath}`;
}

/**
 * Parses a Portainer API key from raw input, `X-API-Key: ...` header copy-paste,
 * or a JSON `{ secret | token | api_token | api_key }` payload.
 */
export function parsePortainerApiKeyInput(secretInput: string): { readonly apiKey: string } {
	let raw = secretInput.trim();
	if (!raw) {
		throw new Error("Portainer API key is required.");
	}

	if (raw.startsWith("{")) {
		try {
			const parsed = JSON.parse(raw) as {
				secret?: unknown;
				token?: unknown;
				api_token?: unknown;
				api_key?: unknown;
			};
			const candidate = [parsed.secret, parsed.token, parsed.api_token, parsed.api_key].find(
				(v): v is string => typeof v === "string" && v.trim().length > 0,
			);
			if (candidate) {
				raw = candidate.trim();
			}
		} catch {
			// Fall back to string parsing.
		}
	}

	if (/^x-api-key\s*[:=]/i.test(raw)) {
		raw = raw.replace(/^x-api-key\s*[:=]\s*/i, "").trim();
	}

	if (!raw) {
		throw new Error("Portainer API key is required.");
	}
	if (hasControlOrWhitespace(raw)) {
		throw new Error("Portainer API key must not contain whitespace or control characters.");
	}
	return { apiKey: raw };
}

export function maskPortainerKeyHint(apiKey: string): string {
	const clean = apiKey.trim();
	if (clean.startsWith("ptr_") && clean.length >= 10) {
		return `ptr_••••${clean.slice(-4)}`;
	}
	if (clean.length >= 8) {
		return `••••${clean.slice(-4)}`;
	}
	return "••••";
}

// ── Progressive discovery & recommendation helpers ───────────────────────────

export type WorkflowFamilySummary = {
	readonly name: PortainerWorkflowFamily;
	readonly summary: string;
	readonly workflowCount: number;
	readonly mutatingCount: number;
	readonly destructiveCount: number;
};

export type WorkflowCapabilityEntry = {
	name: PortainerWorkflowName;
	category: PortainerWorkflowFamily;
	summary: string;
	requiredFields: string[];
	optionalFields: string[];
	mutating: boolean;
	destructive: boolean;
};

function uniqueStrings(values: ReadonlyArray<string | undefined | null>): string[] {
	return [...new Set(values.filter((v): v is string => typeof v === "string" && v.trim().length > 0))];
}

export function getPortainerWorkflowEntries(category?: string): WorkflowCapabilityEntry[] {
	const normalized = category?.trim();
	if (normalized && !(normalized in PORTAINER_WORKFLOW_FAMILY_SUMMARIES)) {
		throw new Error(
			`Unknown Portainer workflow family: ${normalized}. Valid families: ${PORTAINER_WORKFLOW_FAMILIES.join(", ")}.`,
		);
	}
	return PORTAINER_WORKFLOW_IDS.filter(
		(name) => !normalized || PORTAINER_WORKFLOW_CAPABILITIES[name].category === normalized,
	)
		.map((name) => {
			const spec = PORTAINER_WORKFLOW_CAPABILITIES[name];
			return {
				name,
				category: spec.category,
				summary: spec.summary,
				requiredFields: [...spec.requiredFields],
				optionalFields: [...(spec.optionalFields ?? [])],
				mutating: spec.mutating === true,
				destructive: spec.destructive === true,
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

export function buildPortainerFamilySummaries(): WorkflowFamilySummary[] {
	return PORTAINER_WORKFLOW_FAMILIES.map((name) => {
		const entries = getPortainerWorkflowEntries(name);
		return {
			name,
			summary: PORTAINER_WORKFLOW_FAMILY_SUMMARIES[name],
			workflowCount: entries.length,
			mutatingCount: entries.filter((e) => e.mutating).length,
			destructiveCount: entries.filter((e) => e.destructive).length,
		};
	});
}

export function buildPortainerCapabilitiesPayload(options?: {
	readonly category?: string;
	readonly includeWorkflows?: boolean;
}) {
	const category = options?.category?.trim() || undefined;
	const familySummaries = buildPortainerFamilySummaries();
	if (category && !familySummaries.some((entry) => entry.name === category)) {
		throw new Error(
			`Unknown Portainer workflow family: ${category}. Valid families: ${PORTAINER_WORKFLOW_FAMILIES.join(", ")}.`,
		);
	}
	const includeWorkflows = options?.includeWorkflows === true || Boolean(category);
	const workflows = includeWorkflows ? getPortainerWorkflowEntries(category) : undefined;
	return {
		workflowCount: PORTAINER_WORKFLOW_IDS.length,
		workflowFamilies: [...PORTAINER_WORKFLOW_FAMILIES],
		familySummaries: category ? familySummaries.filter((e) => e.name === category) : familySummaries,
		...(category ? { category } : {}),
		includeWorkflows,
		...(workflows ? { matchingWorkflowCount: workflows.length, workflows } : {}),
		nextSteps: [
			"Pass `category` to inspect one workflow family without loading all 42 workflow definitions.",
			"Call `workflow_help` with a single `workflow` name for required fields, guardrails, and optional examples.",
			"Call `request_help` when you need raw `/api/*` or Docker Engine proxy calls or sequential batches.",
		],
	};
}

function defaultRecommendedFor(category: PortainerWorkflowFamily): string[] {
	switch (category) {
		case "container":
		case "stack":
			return ["day-2 container and Compose operations", "safe rollouts and diagnostics"];
		case "endpoint":
			return ["environment discovery", "Docker daemon and disk inspection"];
		case "image":
			return ["image hygiene", "digest drift and update planning"];
		case "network":
		case "volume":
			return ["Docker resource inspection", "network and storage configuration"];
	}
}

function defaultSeeAlso(category: PortainerWorkflowFamily): PortainerWorkflowName[] {
	switch (category) {
		case "endpoint":
			return ["endpoint.list", "endpoint.resolve", "endpoint.inspect", "endpoint.docker_info", "endpoint.system_df"];
		case "stack":
			return ["stack.list", "stack.resolve", "stack.file", "stack.pull_and_update", "stack.update"];
		case "container":
			return ["container.list", "container.resolve", "container.inspect", "container.logs", "container.upgrade"];
		case "image":
			return ["image.list", "image.inspect", "image.update_check", "image.pull", "image.prune"];
		case "network":
			return ["network.list", "network.inspect", "network.create", "network.delete"];
		case "volume":
			return ["volume.list", "volume.inspect", "volume.create", "volume.delete"];
	}
}

function defaultGuidance(workflow: PortainerWorkflowName, spec: WorkflowCapabilitySpec): string[] {
	const guidance = [...(spec.guidance ?? [])];
	if (spec.category === "endpoint" && spec.requiredFields.includes("endpoint_id") && workflow !== "endpoint.resolve") {
		guidance.push("Call `endpoint.list` or `endpoint.resolve` first if you only know the environment name.");
	}
	if (
		spec.category === "stack" &&
		(spec.optionalFields?.includes("stack_name") || spec.optionalFields?.includes("name"))
	) {
		guidance.push("Call `stack.resolve` first when starting from a stack name.");
	}
	if (spec.category === "container" && spec.optionalFields?.includes("name")) {
		guidance.push("Call `container.resolve` first when a container name could be ambiguous or stack-managed.");
	}
	if (workflow === "container.logs") {
		guidance.push("Set `tail` (default 200) to keep log output bounded.");
	}
	if (workflow === "image.update_check") {
		guidance.push(
			"Run this before `image.pull` or `container.upgrade` to check whether the registry digest changed.",
		);
	}
	if (spec.mutating) {
		guidance.push("Blocked when `readOnly` is enabled on the target Portainer endpoint Thing.");
	}
	if (spec.destructive) {
		guidance.push(
			"Requires `allowDestructive: true` on the target Portainer endpoint Thing and verified identifiers.",
		);
	}
	return uniqueStrings(guidance);
}

function exampleFieldValue(field: string, workflow: PortainerWorkflowName): JsonValue {
	switch (field) {
		case "endpoint_id":
			return 1;
		case "stack_id":
			return 7;
		case "container_id":
			return "e90e34656806";
		case "network_id":
			return "frontend-net";
		case "name":
			return workflow.startsWith("endpoint.")
				? "local"
				: workflow.startsWith("network.")
					? "frontend"
					: workflow.startsWith("volume.")
						? "gitea-data"
						: "gitea";
		case "image":
			return "gitea/gitea:latest";
		case "volume_name":
			return "gitea-data";
		case "stack_name":
			return "gitea";
		case "stack_file_content":
			return "services:\n  app:\n    image: nginx:latest\n";
		case "command":
			return "uname";
		case "command_args":
			return ["-sr"];
		case "driver":
			return workflow.startsWith("volume.") ? "local" : "bridge";
		case "timeout_sec":
			return 20;
		case "names":
			return ["gitea", "registry"];
		default:
			return `<${field}>`;
	}
}

function commonOptionalExample(workflow: PortainerWorkflowName): Record<string, JsonValue> {
	switch (workflow) {
		case "endpoint.resolve":
			return { name: "local" };
		case "stack.resolve":
		case "stack.file":
		case "stack.pull_and_update":
			return { endpoint_id: 1, stack_name: "gitea" };
		case "container.inspect":
		case "container.compose":
		case "container.mounts":
		case "container.start":
		case "container.stop":
		case "container.restart":
		case "container.delete":
		case "container.upgrade":
			return { name: "gitea" };
		case "container.logs":
			return { name: "gitea", tail: 200, timestamps: true };
		case "container.exec":
			return { name: "gitea", command_args: ["-sr"], shell_family: "posix" };
		case "container.upgrade_many":
			return { timeout_sec: 20 };
		case "image.prune":
			return { all_unused: true };
		case "network.inspect":
		case "network.delete":
			return { name: "frontend" };
		case "network.create":
			return { driver: "bridge", attachable: true };
		case "volume.inspect":
		case "volume.delete":
			return { volume_name: "gitea-data" };
		case "volume.create":
			return { volume_name: "gitea-data", driver: "local" };
		default:
			return {};
	}
}

function buildWorkflowExamples(
	workflow: PortainerWorkflowName,
	spec: WorkflowCapabilitySpec,
): Array<Record<string, JsonValue>> {
	const base: Record<string, JsonValue> = { workflow };
	for (const field of spec.requiredFields) {
		base[field] = exampleFieldValue(field, workflow);
	}
	const extended = {
		...base,
		...commonOptionalExample(workflow),
		...(spec.exampleFields ?? {}),
	};
	return JSON.stringify(base) === JSON.stringify(extended) ? [base] : [base, extended];
}

export function getPortainerWorkflowHelp(rawWorkflow: string, options?: { readonly includeExamples?: boolean }) {
	const trimmed = rawWorkflow.trim();
	if (!isPortainerWorkflowName(trimmed)) {
		throw new Error(`Unknown Portainer workflow: ${trimmed || "<empty>"}. Call capabilities or recommend first.`);
	}
	const spec = PORTAINER_WORKFLOW_CAPABILITIES[trimmed];
	const recommendedFor = uniqueStrings([...(spec.recommendedFor ?? []), ...defaultRecommendedFor(spec.category)]);
	const seeAlso = uniqueStrings([...(spec.seeAlso ?? []), ...defaultSeeAlso(spec.category)])
		.filter((w) => w !== trimmed)
		.slice(0, 5);
	const guidance = defaultGuidance(trimmed, spec);

	return {
		workflow: trimmed,
		category: spec.category,
		summary: spec.summary,
		requiredFields: [...spec.requiredFields],
		optionalFields: [...(spec.optionalFields ?? [])],
		mutating: spec.mutating === true,
		destructive: spec.destructive === true,
		recommendedFor,
		seeAlso,
		guidance,
		...(options?.includeExamples ? { examples: buildWorkflowExamples(trimmed, spec) } : {}),
	};
}

function tokenizeIntent(intent: string): string[] {
	return intent
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2);
}

function scoreWorkflow(
	workflow: PortainerWorkflowName,
	spec: WorkflowCapabilitySpec,
	tokens: readonly string[],
): number {
	if (tokens.length === 0) return 0;
	const haystack = [
		workflow,
		spec.category,
		spec.summary,
		...(spec.recommendedFor ?? []),
		...(spec.guidance ?? []),
		...(spec.seeAlso ?? []),
	]
		.join(" ")
		.toLowerCase();

	let score = 0;
	for (const token of tokens) {
		if (workflow.toLowerCase().includes(token)) score += 5;
		if (spec.category.toLowerCase().includes(token)) score += 3;
		if (haystack.includes(token)) score += 2;
	}
	if (
		tokens.some((t) => ["update", "upgrade", "refresh", "redeploy"].includes(t)) &&
		workflow === "stack.pull_and_update"
	) {
		score += 8;
	}
	if (tokens.some((t) => ["update", "upgrade", "refresh"].includes(t)) && workflow === "container.upgrade") {
		score += 6;
	}
	if (tokens.some((t) => ["logs", "log", "stdout", "stderr"].includes(t)) && workflow === "container.logs") {
		score += 8;
	}
	if (tokens.some((t) => ["exec", "command", "diagnostic", "shell"].includes(t)) && workflow === "container.exec") {
		score += 8;
	}
	if (tokens.some((t) => ["compose", "stackfile", "yaml"].includes(t)) && workflow === "stack.file") {
		score += 8;
	}
	return score;
}

export function buildPortainerRecommendations(
	intent: string,
	options?: { readonly category?: string; readonly maxRecommendations?: number },
) {
	const rawIntent = intent.trim();
	if (!rawIntent) {
		throw new Error("Provide a non-empty `intent` phrase for `recommend`.");
	}
	const category = options?.category?.trim() || undefined;
	const tokens = tokenizeIntent(rawIntent);
	const max = Math.min(Math.max(Math.trunc(options?.maxRecommendations ?? 4), 1), 10);

	const ranked = getPortainerWorkflowEntries(category)
		.map((entry) => {
			const spec = PORTAINER_WORKFLOW_CAPABILITIES[entry.name];
			const help = getPortainerWorkflowHelp(entry.name);
			return {
				workflow: entry.name,
				category: entry.category,
				summary: entry.summary,
				score: scoreWorkflow(entry.name, spec, tokens),
				requiredFields: entry.requiredFields,
				mutating: entry.mutating,
				destructive: entry.destructive,
				recommendedFor: help.recommendedFor,
				guidance: help.guidance.slice(0, 2),
			};
		})
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score || a.workflow.localeCompare(b.workflow))
		.slice(0, max);

	return {
		intent: rawIntent,
		...(category ? { category } : {}),
		recommendationCount: ranked.length,
		recommendations: ranked,
		nextSteps:
			ranked.length > 0
				? [
						"Call `workflow_help` for the chosen workflow to inspect required fields and guardrails.",
						"Pass `include_examples: true` to `workflow_help` only if you need example arguments.",
					]
				: ["Try a broader `intent` or omit `category`, or call `capabilities` to browse workflow families."],
	};
}

export function buildPortainerRequestHelpPayload() {
	const examples: JsonValue[] = [
		{
			method: "GET",
			path: "/api/endpoints",
		},
		{
			method: "GET",
			path: "/api/endpoints/1/docker/containers/04572d64c639/stats",
			query: { stream: false },
		},
		{
			requests: [
				{ label: "environments", method: "GET", path: "/api/endpoints" },
				{
					label: "containers",
					method: "GET",
					path: "/api/endpoints/1/docker/containers/json",
					query: { all: 1 },
				},
			],
			throttle_ms: 250,
			retries: 2,
		},
	];
	return {
		summary:
			"Execute one authenticated Portainer `/api` call (`path`) or a sequential `requests` batch on the server. All requests run on the Pi Roam server using the endpoint Thing's vault-sealed `X-API-Key`.",
		requiredFields: ["path (single) or requests (batch)"],
		optionalFields: [
			"endpoint",
			"method",
			"query",
			"body",
			"body_mode",
			"timeout_ms",
			"pause_ms",
			"throttle_ms",
			"retries",
			"retry_delay_ms",
			"retry_backoff_factor",
			"fail_fast",
		],
		defaults: {
			method: "GET",
			body_mode: "json",
			timeout_ms: 30_000,
			retries: 2,
			retry_delay_ms: 1_000,
			retry_backoff_factor: 2,
			throttle_ms: 250,
		},
		rules: [
			"`path` must be relative (for example `/api/endpoints`, `/api/stacks`, or `/api/endpoints/1/docker/containers/json`).",
			"Use `query: { stream: false }` when reading `/docker/containers/{id}/stats` so the snapshot is bounded.",
			"Non-`GET` raw requests require both `readOnly: false` and `allowDestructive: true` on the target Portainer endpoint Thing.",
			"Sequential batches preflight all items before sending any request and retry only `GET` requests on transient failures.",
			"Batches are bounded overall: 32 MiB of aggregate response bodies, a 5-minute overall deadline, and retry waits capped at 30s each, regardless of per-item retry settings.",
			"Query objects are limited to 16 KiB and request bodies to 1 MiB (serialized), with bounded nesting.",
			"Structured environment values and authored stack files are withheld. Other raw content and command output can contain secrets.",
		],
		examples,
	};
}
