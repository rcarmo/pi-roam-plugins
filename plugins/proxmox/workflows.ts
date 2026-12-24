// Pure URL/token normalization and progressive workflow discovery catalog for `rcarmo.proxmox`.
// Ported and extended from `@rcarmo/piclaw-addon-proxmox` with zero host-specific imports.

import type { JsonValue } from "@earendil-works/pi-roam/v1";

export const DEFAULT_PROXMOX_PORT = 8006;

export const PROXMOX_WORKFLOW_FAMILIES = [
	"backup",
	"cluster",
	"guest-agent",
	"lxc",
	"metrics",
	"node",
	"storage",
	"task",
	"vm",
] as const;

export type ProxmoxWorkflowFamily = (typeof PROXMOX_WORKFLOW_FAMILIES)[number];

export const PROXMOX_WORKFLOW_IDS = [
	"cluster.status",
	"node.list",
	"node.inspect",
	"node.log",
	"node.reboot",
	"node.shutdown",
	"storage.list",
	"storage.inspect",
	"storage.content.list",
	"storage.create",
	"storage.download_url",
	"backup.list",
	"backup.create",
	"backup.restore",
	"vm.resolve_node",
	"vm.status",
	"vm.inspect",
	"vm.create",
	"vm.start",
	"vm.stop",
	"vm.resume",
	"vm.restart",
	"vm.ip",
	"vm.migrate",
	"vm.iso.attach",
	"vm.iso.detach",
	"vm.disk.resize",
	"vm.disk.detach",
	"vm.disk.remove",
	"vm.wait_state",
	"vm.snapshot.list",
	"vm.snapshot.create",
	"vm.snapshot.rollback",
	"vm.snapshot.delete",
	"vm.clone",
	"vm.template.create",
	"vm.agent.exec",
	"vm.agent.osinfo",
	"vm.agent.fsinfo",
	"vm.agent.users",
	"lxc.resolve_node",
	"lxc.status",
	"lxc.inspect",
	"lxc.create",
	"lxc.start",
	"lxc.stop",
	"lxc.restart",
	"lxc.ip",
	"lxc.snapshot.list",
	"lxc.snapshot.create",
	"lxc.snapshot.rollback",
	"lxc.snapshot.delete",
	"task.list",
	"task.status",
	"task.log",
	"task.wait",
	"metrics.node",
	"metrics.vm",
	"metrics.storage",
] as const;

export type ProxmoxWorkflowName = (typeof PROXMOX_WORKFLOW_IDS)[number];

export interface WorkflowCapabilitySpec {
	readonly category: ProxmoxWorkflowFamily;
	readonly summary: string;
	readonly requiredFields: readonly string[];
	readonly optionalFields?: readonly string[];
	readonly mutating?: boolean;
	readonly destructive?: boolean;
	readonly recommendedFor?: readonly string[];
	readonly seeAlso?: readonly string[];
	readonly guidance?: readonly string[];
	readonly exampleFields?: Readonly<Record<string, unknown>>;
}

export const PROXMOX_WORKFLOW_FAMILY_SUMMARIES: Readonly<Record<ProxmoxWorkflowFamily, string>> = {
	backup: "Backup creation, restore, and storage backup inventory workflows.",
	cluster: "Cluster-wide quorum, node membership, and status inspection.",
	"guest-agent": "In-guest OS, filesystem, user inspection, and bounded command execution via QEMU guest agent.",
	lxc: "LXC container lifecycle, provisioning, snapshots, inspection, and interface IP workflows.",
	metrics: "RRD time-series metrics for nodes, VMs, and storage pools.",
	node: "Node inventory, status, syslog inspection, and maintenance power workflows.",
	storage: "Storage pool inventory, creation, content browsing, and server-side ISO/template URL pulls.",
	task: "Asynchronous UPID task listing, status, log inspection, and bounded completion waits.",
	vm: "QEMU VM lifecycle, provisioning, ISO media, disk resize/unlink, snapshots, migration, clone, and template workflows.",
};

export const PROXMOX_WORKFLOW_CAPABILITIES: Readonly<Record<ProxmoxWorkflowName, WorkflowCapabilitySpec>> = {
	"cluster.status": {
		category: "cluster",
		summary: "List cluster quorum and node membership entries.",
		requiredFields: [],
	},
	"node.list": {
		category: "node",
		summary: "List Proxmox cluster nodes.",
		requiredFields: [],
	},
	"node.inspect": {
		category: "node",
		summary: "Inspect a single Proxmox node status payload (CPU, memory, rootfs, PVE version, uptime).",
		requiredFields: ["node"],
	},
	"node.log": {
		category: "node",
		summary: "Read recent node syslog entries.",
		requiredFields: ["node"],
		optionalFields: ["lines", "limit"],
		recommendedFor: ["reading recent node logs", "debugging host-side Proxmox issues"],
	},
	"node.reboot": {
		category: "node",
		summary: "Request a node reboot.",
		requiredFields: ["node"],
		mutating: true,
		destructive: true,
		recommendedFor: ["planned node maintenance windows"],
		guidance: ["Disruptive operation: evacuate or stop guests before rebooting the host node."],
	},
	"node.shutdown": {
		category: "node",
		summary: "Request a node shutdown.",
		requiredFields: ["node"],
		mutating: true,
		destructive: true,
		recommendedFor: ["planned node shutdowns"],
		guidance: ["Disruptive operation: ensure workloads are evacuated or stopped first."],
	},
	"storage.list": {
		category: "storage",
		summary: "List storage pools cluster-wide or on a single node.",
		requiredFields: [],
		optionalFields: ["node"],
	},
	"storage.inspect": {
		category: "storage",
		summary: "Inspect a storage pool status payload on a node.",
		requiredFields: ["node", "storage"],
	},
	"storage.content.list": {
		category: "storage",
		summary: "List volumes, ISOs, templates, or backups inside a storage pool.",
		requiredFields: ["node", "storage"],
		optionalFields: ["content"],
		recommendedFor: ["finding ISOs, backups, or container templates on storage"],
	},
	"storage.create": {
		category: "storage",
		summary: "Create a cluster storage definition using a storage type and backend config.",
		requiredFields: ["storage", "storage_type"],
		optionalFields: ["config"],
		mutating: true,
		recommendedFor: ["adding new Proxmox storage definitions"],
		guidance: ["Pass backend-specific fields in config (path, server, export, pool, vgname, nodes, content)."],
	},
	"storage.download_url": {
		category: "storage",
		summary: "Pull a public URL directly into node storage as an ISO, container template, or import image.",
		requiredFields: ["node", "storage", "download_url", "filename"],
		optionalFields: [
			"content",
			"checksum",
			"checksum_algorithm",
			"compression",
			"verify_certificates",
			"timeout_ms",
			"poll_ms",
		],
		mutating: true,
		recommendedFor: ["pulling ISO media directly into storage without agent-side upload"],
	},
	"backup.list": {
		category: "backup",
		summary: "List vzdump backup archives in a storage pool.",
		requiredFields: ["node", "storage"],
		recommendedFor: ["verifying backup inventory before restore or maintenance"],
	},
	"backup.create": {
		category: "backup",
		summary: "Create a vzdump backup for a VM or LXC container.",
		requiredFields: ["node", "vmid", "storage"],
		optionalFields: ["mode", "compress", "timeout_ms", "poll_ms"],
		mutating: true,
		recommendedFor: ["pre-maintenance backups", "protecting a guest before risky changes"],
	},
	"backup.restore": {
		category: "backup",
		summary: "Restore a VM from a backup archive volid.",
		requiredFields: ["node", "storage", "backup_volid", "vmid"],
		optionalFields: ["target_storage", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
		recommendedFor: ["restoring a VM from backup", "recovering workloads onto a target node"],
		guidance: ["Run backup.list first to verify the exact backup_volid."],
	},
	"vm.resolve_node": {
		category: "vm",
		summary: "Resolve the cluster node hosting a QEMU VM by VMID.",
		requiredFields: ["vmid"],
		recommendedFor: ["finding current VM placement before raw API requests"],
	},
	"vm.status": {
		category: "vm",
		summary: "Read QEMU VM runtime status.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"vm.inspect": {
		category: "vm",
		summary: "Read QEMU VM runtime status alongside its full configuration.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"vm.create": {
		category: "vm",
		summary: "Create a new QEMU VM with common hardware fields and optional Proxmox config overrides.",
		requiredFields: ["node", "vmid"],
		optionalFields: [
			"name",
			"memory",
			"cores",
			"sockets",
			"ostype",
			"net0",
			"slot",
			"iso_volume",
			"config",
			"timeout_ms",
			"poll_ms",
		],
		mutating: true,
		recommendedFor: ["provisioning a new VM", "creating a VM with installer ISO attached"],
	},
	"vm.start": {
		category: "vm",
		summary: "Start a QEMU VM and wait until it reaches running state.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"vm.stop": {
		category: "vm",
		summary: "Gracefully shut down or force-stop a QEMU VM and wait for stopped state.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "force", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"vm.resume": {
		category: "vm",
		summary: "Resume a suspended QEMU VM (or start it if stopped).",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"vm.restart": {
		category: "vm",
		summary: "Restart a QEMU VM cleanly and wait for running state.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"vm.ip": {
		category: "vm",
		summary: "Read non-loopback IPv4/IPv6 addresses from the QEMU guest agent.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"vm.migrate": {
		category: "vm",
		summary: "Migrate a QEMU VM to another cluster node.",
		requiredFields: ["vmid", "target_node"],
		optionalFields: ["node", "target_storage", "online", "with_local_disks", "timeout_ms", "poll_ms"],
		mutating: true,
		recommendedFor: ["planned node evacuation", "balancing cluster workloads"],
	},
	"vm.iso.attach": {
		category: "vm",
		summary: "Attach an existing ISO volume to a VM CD-ROM slot.",
		requiredFields: ["vmid", "iso_volume"],
		optionalFields: ["node", "slot", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"vm.iso.detach": {
		category: "vm",
		summary: "Detach an ISO/CD-ROM slot from a VM.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "slot", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"vm.disk.resize": {
		category: "vm",
		summary: "Extend a QEMU VM disk volume (for example +10G or 64G).",
		requiredFields: ["vmid", "disk", "size"],
		optionalFields: ["node"],
		mutating: true,
	},
	"vm.disk.detach": {
		category: "vm",
		summary: "Detach a disk from the VM configuration without deleting the backing volume.",
		requiredFields: ["vmid", "disk"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"vm.disk.remove": {
		category: "vm",
		summary: "Unlink and remove a VM disk volume.",
		requiredFields: ["vmid", "disk"],
		optionalFields: ["node", "force", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"vm.wait_state": {
		category: "vm",
		summary: "Wait for a QEMU VM to reach a target status or qmpstatus.",
		requiredFields: ["vmid", "target"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
	},
	"vm.snapshot.list": {
		category: "vm",
		summary: "List snapshots of a QEMU VM.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"vm.snapshot.create": {
		category: "vm",
		summary: "Create a snapshot of a QEMU VM.",
		requiredFields: ["vmid", "snapshot_name"],
		optionalFields: ["node", "description", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"vm.snapshot.rollback": {
		category: "vm",
		summary: "Roll back a QEMU VM to an existing snapshot.",
		requiredFields: ["vmid", "snapshot_name"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"vm.snapshot.delete": {
		category: "vm",
		summary: "Delete a QEMU VM snapshot.",
		requiredFields: ["vmid", "snapshot_name"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"vm.clone": {
		category: "vm",
		summary: "Clone a QEMU VM or template to a new VMID.",
		requiredFields: ["vmid", "newid"],
		optionalFields: [
			"node",
			"new_name",
			"target_node",
			"target_storage",
			"full",
			"description",
			"timeout_ms",
			"poll_ms",
		],
		mutating: true,
	},
	"vm.template.create": {
		category: "vm",
		summary: "Convert a QEMU VM into an immutable template.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
		guidance: ["Convert to a template only when the source VM no longer needs to boot directly."],
	},
	"vm.agent.exec": {
		category: "guest-agent",
		summary: "Execute a bounded non-interactive command inside a VM via the QEMU guest agent.",
		requiredFields: ["vmid", "command"],
		optionalFields: ["node", "command_args", "input_data", "shell_family", "timeout_ms", "poll_ms"],
		mutating: true,
		recommendedFor: ["bounded in-guest diagnostics without SSH"],
		guidance: [
			"Keep commands short and non-interactive.",
			"Use shell_family='posix' for Linux/Unix, 'powershell' for Windows, or 'direct' for raw argv execution.",
		],
	},
	"vm.agent.osinfo": {
		category: "guest-agent",
		summary: "Read guest OS metadata via the QEMU guest agent.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"vm.agent.fsinfo": {
		category: "guest-agent",
		summary: "Read mounted guest filesystems via the QEMU guest agent.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"vm.agent.users": {
		category: "guest-agent",
		summary: "List active guest user sessions via the QEMU guest agent.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"lxc.resolve_node": {
		category: "lxc",
		summary: "Resolve the cluster node hosting an LXC container by VMID.",
		requiredFields: ["vmid"],
	},
	"lxc.status": {
		category: "lxc",
		summary: "Read LXC container runtime status.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"lxc.inspect": {
		category: "lxc",
		summary: "Read LXC container runtime status alongside its full configuration.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"lxc.create": {
		category: "lxc",
		summary: "Create a new LXC container with common fields and optional Proxmox config overrides.",
		requiredFields: ["node", "vmid"],
		optionalFields: [
			"hostname",
			"memory",
			"cores",
			"net0",
			"ostemplate",
			"rootfs",
			"password",
			"ssh_public_keys",
			"unprivileged",
			"config",
			"timeout_ms",
			"poll_ms",
		],
		mutating: true,
	},
	"lxc.start": {
		category: "lxc",
		summary: "Start an LXC container and wait for running state.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"lxc.stop": {
		category: "lxc",
		summary: "Shut down or force-stop an LXC container and wait for stopped state.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "force", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"lxc.restart": {
		category: "lxc",
		summary: "Restart an LXC container cleanly and wait for running state.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"lxc.ip": {
		category: "lxc",
		summary: "Read non-loopback IPv4/IPv6 addresses reported on LXC container interfaces.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"lxc.snapshot.list": {
		category: "lxc",
		summary: "List snapshots of an LXC container.",
		requiredFields: ["vmid"],
		optionalFields: ["node"],
	},
	"lxc.snapshot.create": {
		category: "lxc",
		summary: "Create a snapshot of an LXC container.",
		requiredFields: ["vmid", "snapshot_name"],
		optionalFields: ["node", "description", "timeout_ms", "poll_ms"],
		mutating: true,
	},
	"lxc.snapshot.rollback": {
		category: "lxc",
		summary: "Roll back an LXC container to an existing snapshot.",
		requiredFields: ["vmid", "snapshot_name"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"lxc.snapshot.delete": {
		category: "lxc",
		summary: "Delete an LXC container snapshot.",
		requiredFields: ["vmid", "snapshot_name"],
		optionalFields: ["node", "timeout_ms", "poll_ms"],
		mutating: true,
		destructive: true,
	},
	"task.list": {
		category: "task",
		summary: "List recent tasks on a node, optionally filtered by VMID.",
		requiredFields: ["node"],
		optionalFields: ["vmid", "limit"],
	},
	"task.status": {
		category: "task",
		summary: "Inspect a task UPID status payload.",
		requiredFields: ["node", "upid"],
	},
	"task.log": {
		category: "task",
		summary: "Read log lines emitted by a task UPID.",
		requiredFields: ["node", "upid"],
	},
	"task.wait": {
		category: "task",
		summary: "Poll a task UPID until it stops.",
		requiredFields: ["node", "upid"],
		optionalFields: ["timeout_ms", "poll_ms"],
	},
	"metrics.node": {
		category: "metrics",
		summary: "Read node RRD time-series metrics (CPU, load, memory, rootfs, network).",
		requiredFields: ["node"],
		optionalFields: ["timeframe", "cf", "metric", "metrics"],
	},
	"metrics.vm": {
		category: "metrics",
		summary: "Read QEMU VM RRD time-series metrics.",
		requiredFields: ["vmid"],
		optionalFields: ["node", "timeframe", "cf", "metric", "metrics"],
	},
	"metrics.storage": {
		category: "metrics",
		summary: "Read storage pool RRD time-series metrics.",
		requiredFields: ["node", "storage"],
		optionalFields: ["timeframe", "cf", "metric", "metrics"],
	},
};

export function isProxmoxWorkflowName(value: string): value is ProxmoxWorkflowName {
	return Object.hasOwn(PROXMOX_WORKFLOW_CAPABILITIES, value);
}

function hasControlOrWhitespace(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code <= 0x20 || code === 0x7f || /\s/.test(text[i]!)) return true;
	}
	return false;
}

/**
 * Normalizes a bare hostname/IP or full HTTP(S) URL to a canonical Proxmox `/api2/json` endpoint.
 * Rejects non-HTTP(S) schemes and embedded URL credentials.
 */
export function normalizeProxmoxBaseUrl(raw: string, defaultPort = DEFAULT_PROXMOX_PORT): string {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new Error("Proxmox host or API URL is required.");
	}
	if (hasControlOrWhitespace(trimmed) || trimmed.includes("\\")) {
		throw new Error("Proxmox URL must not contain backslashes, whitespace, or control characters.");
	}

	let candidate = trimmed;
	if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
		const cleanHost = candidate.replace(/^\/+/, "").replace(/\/+$/, "");
		if (!cleanHost || cleanHost.includes("/")) {
			throw new Error("Provide a bare host/IP (such as pve.lan) or a full https:// URL.");
		}
		// Bracketed IPv6 (`[::1]` or `[::1]:8006`) vs IPv4/hostname (`pve.lan` or `pve.lan:8006`)
		const hasExplicitPort = cleanHost.startsWith("[")
			? /\]:\d+$/.test(cleanHost)
			: /:\d+$/.test(cleanHost) && cleanHost.indexOf(":") === cleanHost.lastIndexOf(":");
		candidate = hasExplicitPort
			? `https://${cleanHost}/api2/json`
			: cleanHost.includes(":") && !cleanHost.startsWith("[")
				? `https://[${cleanHost}]:${defaultPort}/api2/json`
				: `https://${cleanHost}:${defaultPort}/api2/json`;
	}

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		// Invalid URLs may contain pasted credentials (including malformed userinfo).
		throw new Error("Invalid Proxmox URL.");
	}

	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error("Proxmox URL must use https:// (or http:// for a local proxy).");
	}
	if (parsed.username || parsed.password) {
		throw new Error("Proxmox URL must not embed credentials; seal the API token separately.");
	}
	if (!parsed.hostname) {
		throw new Error("Proxmox URL must include a hostname or IP address.");
	}

	let pathname = parsed.pathname.replace(/\/+$/, "");
	if (!pathname || pathname === "/" || pathname === "/api2") {
		pathname = "/api2/json";
	} else if (!pathname.endsWith("/api2/json")) {
		pathname = `${pathname}/api2/json`;
	}
	validateProxmoxPathSegments(pathname);
	parsed.pathname = pathname;
	parsed.search = "";
	parsed.hash = "";
	return parsed.toString().replace(/\/+$/, "");
}

export function tryNormalizeProxmoxBaseUrl(raw: string): string | null {
	try {
		return normalizeProxmoxBaseUrl(raw);
	} catch {
		return null;
	}
}

export function extractProxmoxOrigin(baseUrl: string): string {
	const normalized = normalizeProxmoxBaseUrl(baseUrl);
	return new URL(normalized).origin.toLowerCase();
}

export function extractProxmoxHostLabel(baseUrl: string): string {
	try {
		return new URL(baseUrl).host;
	} catch {
		return baseUrl
			.replace(/^https?:\/\//i, "")
			.replace(/\/api2\/json.*$/i, "")
			.trim();
	}
}

function validateProxmoxPathSegments(path: string): void {
	for (const segment of path.split("/")) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			throw new Error("Proxmox API path contains invalid percent encoding.");
		}
		if (decoded === "." || decoded === "..") {
			throw new Error("Proxmox API path must not contain dot or traversal segments.");
		}
		// Reject delimiters and nested encoding even if they would survive Node's URL parser:
		// a reverse proxy may decode or reinterpret them before forwarding the request.
		if (/[\\/?#%;]/.test(decoded) || hasControlOrWhitespace(decoded)) {
			throw new Error("Proxmox API path contains a forbidden delimiter, escape, whitespace, or control character.");
		}
	}
}

/**
 * Validates and normalizes a relative Proxmox API path (for example `cluster/resources` -> `/cluster/resources`).
 */
export function normalizeProxmoxApiPath(rawPath: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) {
		throw new Error("Proxmox API path is required.");
	}
	if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) {
		throw new Error("Use a relative Proxmox API path (such as /cluster/resources), not an absolute URL.");
	}
	let next = trimmed;
	if (next === "/api2/json") {
		next = "/";
	} else if (next.startsWith("/api2/json/")) {
		next = next.slice("/api2/json".length);
	}
	if (!next.startsWith("/")) {
		next = `/${next}`;
	}
	if (next.startsWith("//")) {
		throw new Error("Use a relative Proxmox API path with a single leading slash.");
	}
	validateProxmoxPathSegments(next);
	return next;
}

const TOKEN_ID_PATTERN = /^[^\s@!=]+@[^\s@!=]+![^\s@!=]+$/;

function isValidTokenId(candidate: string): boolean {
	return !hasControlOrWhitespace(candidate) && TOKEN_ID_PATTERN.test(candidate);
}

export function validateProxmoxTokenId(rawTokenId: string): string {
	const trimmed = rawTokenId.trim();
	if (!isValidTokenId(trimmed)) {
		throw new Error("Proxmox token ID must have the form user@realm!tokenid (for example root@pam!piroam).");
	}
	return trimmed;
}

/**
 * Parses a Proxmox API token from separate `(tokenId, secret)` fields, a combined
 * `PVEAPIToken=user@realm!id=secret` / `user@realm!id=secret` string, or a JSON `{ username, secret }` object.
 */
export function parseProxmoxTokenInput(
	tokenIdInput: string | undefined,
	secretInput: string,
): { readonly tokenId: string; readonly secret: string } {
	let rawSecret = secretInput.trim();
	let rawTokenId = (tokenIdInput ?? "").trim();

	if (!rawSecret) {
		throw new Error("Proxmox API token secret is required.");
	}

	if (rawSecret.startsWith("{")) {
		try {
			const parsed = JSON.parse(rawSecret) as { username?: unknown; tokenId?: unknown; secret?: unknown };
			const jsonUser =
				typeof parsed.tokenId === "string" && parsed.tokenId.trim()
					? parsed.tokenId.trim()
					: typeof parsed.username === "string" && parsed.username.trim()
						? parsed.username.trim()
						: "";
			if (jsonUser && !rawTokenId) rawTokenId = jsonUser;
			if (typeof parsed.secret === "string" && parsed.secret.trim()) {
				rawSecret = parsed.secret.trim();
			}
		} catch {
			// Fall back to string parsing.
		}
	}

	if (/^PVEAPIToken=/i.test(rawSecret)) {
		rawSecret = rawSecret.slice("PVEAPIToken=".length).trim();
	}

	const eqIndex = rawSecret.indexOf("=");
	if (eqIndex > 0) {
		const left = rawSecret.slice(0, eqIndex).trim();
		const right = rawSecret.slice(eqIndex + 1).trim();
		if (isValidTokenId(left) && right) {
			if (!rawTokenId) rawTokenId = left;
			rawSecret = right;
		}
	}

	if (hasControlOrWhitespace(rawSecret)) {
		throw new Error("Proxmox API token secret must not contain whitespace or control characters.");
	}

	const tokenId = validateProxmoxTokenId(rawTokenId);
	return { tokenId, secret: rawSecret };
}

export function maskProxmoxTokenHint(tokenId: string, secret: string): string {
	const cleanSecret = secret.trim();
	const tail = cleanSecret.length >= 6 ? `••••${cleanSecret.slice(-4)}` : "••••";
	return `${tokenId.trim()} · ${tail}`;
}

// ── Progressive discovery & recommendation helpers ───────────────────────────

export type WorkflowFamilySummary = {
	readonly name: ProxmoxWorkflowFamily;
	readonly summary: string;
	readonly workflowCount: number;
	readonly mutatingCount: number;
	readonly destructiveCount: number;
};

export type WorkflowCapabilityEntry = {
	name: ProxmoxWorkflowName;
	category: ProxmoxWorkflowFamily;
	summary: string;
	requiredFields: string[];
	optionalFields: string[];
	mutating: boolean;
	destructive: boolean;
};

function uniqueStrings(values: ReadonlyArray<string | undefined | null>): string[] {
	return [...new Set(values.filter((v): v is string => typeof v === "string" && v.trim().length > 0))];
}

export function getProxmoxWorkflowEntries(category?: string): WorkflowCapabilityEntry[] {
	const trimmed = category?.trim() || undefined;
	if (trimmed && !(PROXMOX_WORKFLOW_FAMILIES as readonly string[]).includes(trimmed)) {
		throw new Error(
			`Unknown Proxmox workflow category '${trimmed}'. Valid categories: ${PROXMOX_WORKFLOW_FAMILIES.join(", ")}.`,
		);
	}
	return PROXMOX_WORKFLOW_IDS.filter((name) => !trimmed || PROXMOX_WORKFLOW_CAPABILITIES[name].category === trimmed)
		.slice()
		.sort((a, b) => a.localeCompare(b))
		.map((name) => {
			const spec = PROXMOX_WORKFLOW_CAPABILITIES[name];
			return {
				name,
				category: spec.category,
				summary: spec.summary,
				requiredFields: [...spec.requiredFields],
				optionalFields: [...(spec.optionalFields ?? [])],
				mutating: spec.mutating === true,
				destructive: spec.destructive === true,
			};
		});
}

export function buildProxmoxFamilySummaries(): WorkflowFamilySummary[] {
	return PROXMOX_WORKFLOW_FAMILIES.map((name) => {
		const entries = getProxmoxWorkflowEntries(name);
		return {
			name,
			summary: PROXMOX_WORKFLOW_FAMILY_SUMMARIES[name],
			workflowCount: entries.length,
			mutatingCount: entries.filter((e) => e.mutating).length,
			destructiveCount: entries.filter((e) => e.destructive).length,
		};
	});
}

export function buildProxmoxCapabilitiesPayload(options?: {
	readonly category?: string;
	readonly includeWorkflows?: boolean;
}) {
	const category = options?.category?.trim() || undefined;
	const familySummaries = buildProxmoxFamilySummaries();
	if (category && !familySummaries.some((f) => f.name === category)) {
		throw new Error(
			`Unknown Proxmox workflow category '${category}'. Valid categories: ${PROXMOX_WORKFLOW_FAMILIES.join(", ")}.`,
		);
	}
	const includeWorkflows = options?.includeWorkflows === true || Boolean(category);
	const workflows = includeWorkflows ? getProxmoxWorkflowEntries(category) : [];
	return {
		workflowCount: PROXMOX_WORKFLOW_IDS.length,
		workflowFamilies: familySummaries.map((f) => f.name),
		familySummaries: category ? familySummaries.filter((f) => f.name === category) : familySummaries,
		...(category ? { category } : {}),
		includeWorkflows,
		...(includeWorkflows ? { matchingWorkflowCount: workflows.length, workflows } : {}),
		nextSteps: [
			"Pass `category` to inspect a single workflow family without loading all 59 workflow definitions.",
			"Call `rcarmo__proxmox__cluster__workflow_help` with `workflow` to inspect required fields, guardrails, and examples.",
			"Call `rcarmo__proxmox__cluster__request_help` for raw API calls or sequential request batches.",
		],
	};
}

function defaultSeeAlso(_workflow: ProxmoxWorkflowName, category: ProxmoxWorkflowFamily): string[] {
	switch (category) {
		case "vm":
			return ["vm.inspect", "vm.status", "vm.snapshot.create", "vm.disk.resize", "metrics.vm"];
		case "lxc":
			return ["lxc.inspect", "lxc.status", "lxc.snapshot.create", "lxc.ip", "task.list"];
		case "task":
			return ["task.list", "task.status", "task.log", "task.wait"];
		case "storage":
			return ["storage.list", "storage.inspect", "storage.content.list", "storage.download_url", "metrics.storage"];
		case "backup":
			return ["backup.list", "backup.create", "backup.restore", "task.log", "task.wait"];
		case "guest-agent":
			return ["vm.ip", "vm.agent.osinfo", "vm.agent.fsinfo", "vm.agent.users"];
		case "metrics":
			return ["metrics.node", "metrics.vm", "metrics.storage"];
		case "node":
			return ["node.list", "node.inspect", "node.log", "metrics.node"];
		case "cluster":
			return ["node.list", "storage.list"];
	}
}

function defaultGuidance(workflow: ProxmoxWorkflowName, spec: WorkflowCapabilitySpec): string[] {
	const guidance = [...(spec.guidance ?? [])];
	if (
		(spec.category === "vm" || spec.category === "lxc") &&
		spec.requiredFields.includes("vmid") &&
		spec.optionalFields?.includes("node")
	) {
		guidance.push(
			`Omit \`node\` when placement is unknown so \`${workflow}\` resolves the hosting node automatically.`,
		);
	}
	if (spec.category === "metrics") {
		guidance.push("Pass `metric` or `metrics` to filter RRD series keys and conserve context tokens.");
	}
	if (spec.mutating) {
		guidance.push("Inspect current state or create a snapshot/backup before mutating production guests.");
	}
	if (spec.destructive) {
		guidance.push(
			"Requires `allowDestructive: true` on the target cluster Thing and double-checked target identifiers.",
		);
	}
	return uniqueStrings(guidance);
}

function requiredFieldExample(field: string, workflow: ProxmoxWorkflowName): JsonValue {
	switch (field) {
		case "vmid":
			return workflow.startsWith("lxc.") ? 201 : 117;
		case "node":
			return "pve";
		case "storage":
			return workflow.startsWith("backup.") ? "pbs" : "local";
		case "upid":
			return "UPID:pve:00000001:00000001:00000001:qmstart:117:root@pam:";
		case "backup_volid":
			return "pbs:backup/vzdump-qemu-117.vma.zst";
		case "snapshot_name":
			return "pre-upgrade";
		case "storage_type":
			return "dir";
		case "iso_volume":
			return "local:iso/debian-12.iso";
		case "disk":
			return "scsi0";
		case "size":
			return "+10G";
		case "download_url":
			return "https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/debian-12.10.0-amd64-netinst.iso";
		case "filename":
			return "debian-12.10.0-amd64-netinst.iso";
		case "newid":
			return 2117;
		case "target_node":
			return "pve2";
		case "command":
			return "uname";
		case "target":
			return { status: "running" };
		default:
			return `<${field}>`;
	}
}

export function getProxmoxWorkflowHelp(rawWorkflow: string, options?: { readonly includeExamples?: boolean }) {
	const trimmed = rawWorkflow.trim();
	if (!isProxmoxWorkflowName(trimmed)) {
		throw new Error(
			`Unknown Proxmox workflow '${trimmed}'. Call rcarmo__proxmox__cluster__capabilities or rcarmo__proxmox__cluster__recommend first.`,
		);
	}
	const spec = PROXMOX_WORKFLOW_CAPABILITIES[trimmed];
	const seeAlso = uniqueStrings([...(spec.seeAlso ?? []), ...defaultSeeAlso(trimmed, spec.category)])
		.filter((w) => w !== trimmed)
		.slice(0, 5);
	const guidance = defaultGuidance(trimmed, spec);

	const baseExample: Record<string, JsonValue> = { workflow: trimmed };
	for (const field of spec.requiredFields) {
		baseExample[field] = requiredFieldExample(field, trimmed);
	}

	return {
		workflow: trimmed,
		category: spec.category,
		summary: spec.summary,
		requiredFields: [...spec.requiredFields],
		optionalFields: [...(spec.optionalFields ?? [])],
		mutating: spec.mutating === true,
		destructive: spec.destructive === true,
		recommendedFor: [...(spec.recommendedFor ?? [])],
		seeAlso,
		guidance,
		...(options?.includeExamples ? { examples: [baseExample] } : {}),
	};
}

function tokenizeIntent(value: string): string[] {
	return value
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2);
}

function scoreWorkflowForIntent(workflow: ProxmoxWorkflowName, spec: WorkflowCapabilitySpec, tokens: string[]): number {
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
	if (tokens.some((t) => ["restore", "recover", "backup"].includes(t)) && workflow === "backup.restore") score += 8;
	if (tokens.some((t) => ["log", "logs", "syslog"].includes(t)) && workflow === "node.log") score += 8;
	if (tokens.some((t) => ["reboot", "maintenance"].includes(t)) && workflow === "node.reboot") score += 8;
	if (tokens.some((t) => ["shutdown", "poweroff", "halt"].includes(t)) && workflow === "node.shutdown") score += 8;
	if (tokens.some((t) => ["migrate", "move"].includes(t)) && workflow === "vm.migrate") score += 6;
	if (tokens.some((t) => ["create", "provision", "new"].includes(t)) && workflow === "vm.create") score += 8;
	if (tokens.some((t) => ["create", "provision", "new"].includes(t)) && workflow === "lxc.create") score += 8;
	if (tokens.some((t) => ["iso", "download", "media"].includes(t)) && workflow === "storage.download_url") score += 8;
	if (tokens.some((t) => ["iso", "attach", "mount"].includes(t)) && workflow === "vm.iso.attach") score += 8;
	if (tokens.some((t) => ["resize", "grow"].includes(t)) && workflow === "vm.disk.resize") score += 8;
	if (tokens.some((t) => ["snapshot", "snap"].includes(t)) && workflow.includes(".snapshot.")) score += 6;
	if (tokens.some((t) => ["rrd", "metric", "metrics", "chart"].includes(t)) && spec.category === "metrics") score += 7;
	return score;
}

export function buildProxmoxRecommendations(
	intent: string,
	options?: { readonly category?: string; readonly maxRecommendations?: number },
) {
	const rawIntent = intent.trim();
	if (!rawIntent) {
		throw new Error("Provide a non-empty `intent` phrase for Proxmox workflow recommendations.");
	}
	const tokens = tokenizeIntent(rawIntent);
	const max = Math.min(Math.max(Math.trunc(options?.maxRecommendations ?? 4), 1), 10);
	const matches = getProxmoxWorkflowEntries(options?.category)
		.map((entry) => {
			const spec = PROXMOX_WORKFLOW_CAPABILITIES[entry.name];
			const help = getProxmoxWorkflowHelp(entry.name);
			return {
				workflow: entry.name,
				category: entry.category,
				summary: entry.summary,
				score: scoreWorkflowForIntent(entry.name, spec, tokens),
				requiredFields: [...entry.requiredFields],
				mutating: entry.mutating,
				destructive: entry.destructive,
				guidance: help.guidance.slice(0, 2),
			};
		})
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score || a.workflow.localeCompare(b.workflow))
		.slice(0, max);

	return {
		intent: rawIntent,
		...(options?.category?.trim() ? { category: options.category.trim() } : {}),
		recommendationCount: matches.length,
		recommendations: matches,
	};
}

export function buildProxmoxRequestHelpPayload(): {
	summary: string;
	defaults: Record<string, JsonValue>;
	rules: string[];
	examples: Record<string, JsonValue>[];
} {
	return {
		summary:
			"Execute one authenticated Proxmox VE `/api2/json` request (`path`) or a sequential `requests` batch on the server without exposing API tokens to the worker.",
		defaults: {
			method: "GET",
			body_mode: "form",
			fail_fast: true,
			retries: 2,
			retry_delay_ms: 1000,
			retry_backoff_factor: 2,
			throttle_ms: 250,
		},
		rules: [
			"`path` must be relative (for example `/cluster/resources` or `/nodes/pve/lxc/103/rrddata`).",
			"Proxmox VE mutation endpoints expect `body_mode: 'form'` (`application/x-www-form-urlencoded`) unless an endpoint explicitly documents JSON.",
			"Non-`GET` raw requests require `readOnly` off and `allowDestructive` on. A batch that contains one is refused in full unless both conditions hold.",
			"Only `GET` requests are retried in batches.",
		],
		examples: [
			{
				method: "GET",
				path: "/cluster/resources",
				query: { type: "vm" },
				purpose: "Resolve guest VMIDs, types (`qemu` | `lxc`), and hosting nodes.",
			},
			{
				requests: [
					{ label: "resources", method: "GET", path: "/cluster/resources", query: { type: "vm" } },
					{
						label: "rrd",
						method: "GET",
						path: "/nodes/pve/qemu/117/rrddata",
						query: { timeframe: "day", cf: "AVERAGE" },
					},
				],
				throttle_ms: 250,
				retries: 2,
				purpose: "Fetch inventory and 24-hour guest RRD metrics in one bounded sequential batch.",
			},
		],
	};
}
