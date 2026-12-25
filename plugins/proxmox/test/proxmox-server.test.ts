import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, Workspace } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
	executeProxmoxRequestCall,
	type ProxmoxLowLevelRequest,
	probeProxmoxConnection,
	runProxmoxWorkflow,
	setProxmoxTransportForTests,
} from "../client.ts";
import {
	buildProxmoxCapabilitiesPayload,
	buildProxmoxRecommendations,
	type ClusterId,
	ClusterKind,
	ClusterView,
	extractProxmoxOrigin,
	getProxmoxWorkflowHelp,
	maskProxmoxTokenHint,
	normalizeProxmoxApiPath,
	normalizeProxmoxBaseUrl,
	ProxmoxDraft,
	ProxmoxPaneClose,
	parseProxmoxTokenInput,
} from "../contract.ts";
import { ProxmoxSecretStaging } from "../staging.ts";

afterEach(() => {
	setProxmoxTransportForTests(null);
});

function handleMockPveRequest(
	method: string,
	rawUrl: string,
	authHeader: string | undefined,
	expectedTokenHeader: string,
): { status: number; bodyText: string } {
	if (authHeader !== expectedTokenHeader) {
		return { status: 401, bodyText: JSON.stringify({ errors: { auth: "invalid token" } }) };
	}
	const url = new URL(rawUrl, "http://127.0.0.1");
	const apiPath = url.pathname.replace(/^\/api2\/json/, "") || "/";

	if (method === "GET" && apiPath === "/version") {
		return {
			status: 200,
			bodyText: JSON.stringify({ data: { version: "8.3.2", release: "8.3", repoid: "abc123" } }),
		};
	}
	if (method === "GET" && apiPath === "/cluster/status") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				data: [
					{ type: "cluster", name: "homelab", quorate: 1 },
					{ type: "node", name: "pve1", online: 1 },
				],
			}),
		};
	}
	if (method === "GET" && apiPath === "/cluster/resources") {
		const filterType = url.searchParams.get("type");
		const all = [
			{
				type: "node",
				node: "pve1",
				status: "online",
				cpu: 0.14,
				maxcpu: 16,
				mem: 8 * 1024 ** 3,
				maxmem: 64 * 1024 ** 3,
				disk: 24 * 1024 ** 3,
				maxdisk: 512 * 1024 ** 3,
				uptime: 432_000,
			},
			{
				type: "qemu",
				vmid: 117,
				name: "k3s-worker",
				node: "pve1",
				status: "running",
				cpu: 0.22,
				maxcpu: 4,
				mem: 2 * 1024 ** 3,
				maxmem: 8 * 1024 ** 3,
				uptime: 86_400,
				tags: "prod;k3s",
			},
			{
				type: "lxc",
				vmid: 201,
				name: "dns-cache",
				node: "pve1",
				status: "running",
				cpu: 0.03,
				maxcpu: 2,
				mem: 256 * 1024 ** 2,
				maxmem: 1024 ** 3,
				uptime: 172_800,
			},
			{
				type: "storage",
				id: "storage/pve1/local-zfs",
				storage: "local-zfs",
				node: "pve1",
				plugintype: "zfspool",
				status: "available",
				shared: 0,
				content: "images,rootdir",
				disk: 120 * 1024 ** 3,
				maxdisk: 1024 ** 4,
			},
		];
		const filtered =
			filterType === "vm"
				? all.filter((r) => r.type === "qemu" || r.type === "lxc")
				: filterType
					? all.filter((r) => r.type === filterType)
					: all;
		return { status: 200, bodyText: JSON.stringify({ data: filtered }) };
	}
	if (method === "POST" && apiPath === "/nodes/pve1/qemu/117/snapshot") {
		return {
			status: 200,
			bodyText: JSON.stringify({ data: "UPID:pve1:0001:0002:0003:qmsnap:117:root@pam:" }),
		};
	}
	if (
		method === "GET" &&
		apiPath === `/nodes/pve1/tasks/${encodeURIComponent("UPID:pve1:0001:0002:0003:qmsnap:117:root@pam:")}/status`
	) {
		return {
			status: 200,
			bodyText: JSON.stringify({ data: { status: "stopped", exitstatus: "OK" } }),
		};
	}
	if (method === "POST" && apiPath === "/nodes/pve1/qemu/117/agent/exec") {
		return { status: 200, bodyText: JSON.stringify({ data: { pid: 4242 } }) };
	}
	if (method === "GET" && apiPath === "/nodes/pve1/qemu/117/agent/exec-status") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				data: {
					exited: 1,
					exitcode: 0,
					"out-data": Buffer.from("Linux k3s-worker 6.8\n", "utf8").toString("base64"),
					"err-data": "",
				},
			}),
		};
	}
	if (method === "GET" && apiPath === "/nodes/pve1/lxc/201/interfaces") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				data: [
					{ name: "lo", inet: "127.0.0.1/8" },
					{ name: "eth0", inet: "192.168.10.53/24", inet6: "fd00::53/64" },
				],
			}),
		};
	}
	if (method === "GET" && apiPath === "/nodes/pve1/rrddata") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				data: [
					{
						time: 1_700_000_000,
						cpu: 0.18,
						memused: 3,
						memtotal: 4,
						rootused: 1,
						roottotal: 2,
						iowait: 0.02,
						netin: 100,
					},
					{
						time: 1_700_000_060,
						cpu: 0,
						memused: 2,
						memtotal: 4,
						rootused: 1,
						roottotal: 2,
						iowait: 0.1,
						netin: 200,
					},
					{ time: 1_700_000_180, cpu: 0.42 },
				],
			}),
		};
	}
	if (method === "GET" && apiPath === "/nodes/pve1/qemu/117/rrddata") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				data: [
					{ time: 1_700_000_000, cpu: 0.18, mem: 2_100_000_000, netin: 1200 },
					{ time: 1_700_000_060, cpu: 0.24, mem: 2_150_000_000, netin: 1450 },
				],
			}),
		};
	}
	if (method === "GET" && apiPath === "/nodes/pve1/lxc/201/rrddata") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				data: [{ time: 1_700_000_000, cpu: 0.03, mem: 268_435_456 }],
			}),
		};
	}
	return { status: 404, bodyText: JSON.stringify({ errors: { path: apiPath } }) };
}

function installMockPveTransport(expectedTokenHeader: string, recordedRequests: ProxmoxLowLevelRequest[] = []) {
	setProxmoxTransportForTests(async (req) => {
		recordedRequests.push(req);
		return handleMockPveRequest(req.method, req.url, req.headers.Authorization, expectedTokenHeader);
	});
}

async function startLocalMockPveServer(expectedTokenHeader: string) {
	const seenUrls: string[] = [];
	const srv = http.createServer((req, res) => {
		req.resume();
		const url = req.url ?? "/";
		seenUrls.push(`${req.method ?? "GET"} ${url}`);
		const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
		const out = handleMockPveRequest(req.method ?? "GET", url, auth, expectedTokenHeader);
		res.statusCode = out.status;
		res.setHeader("Content-Type", "application/json");
		res.end(out.bodyText);
	});
	await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
	const port = (srv.address() as AddressInfo).port;
	return {
		baseUrl: `http://127.0.0.1:${port}/api2/json`,
		hostLabel: `127.0.0.1:${port}`,
		seenUrls,
		close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
	};
}

it("normalizes Proxmox URLs, API paths, token formats, progressive discovery, and per-person secret staging", () => {
	assert.equal(normalizeProxmoxBaseUrl("pve.lan"), "https://pve.lan:8006/api2/json");
	assert.equal(normalizeProxmoxBaseUrl("192.168.1.10:8006"), "https://192.168.1.10:8006/api2/json");
	assert.equal(normalizeProxmoxBaseUrl("fd00::10"), "https://[fd00::10]:8006/api2/json");
	assert.equal(normalizeProxmoxBaseUrl("https://pve.example.com/"), "https://pve.example.com/api2/json");
	assert.equal(extractProxmoxOrigin("https://PVE.LAN:8006/api2/json"), "https://pve.lan:8006");

	assert.throws(() => normalizeProxmoxBaseUrl("ftp://pve.lan"), /https:\/\//);
	assert.throws(() => normalizeProxmoxBaseUrl("https://root:secret@pve.lan:8006"), /embed credentials/);

	assert.equal(normalizeProxmoxApiPath("cluster/resources"), "/cluster/resources");
	assert.equal(normalizeProxmoxApiPath("/api2/json/nodes/pve1/status"), "/nodes/pve1/status");
	assert.throws(() => normalizeProxmoxApiPath("https://evil.example/steal"), /relative Proxmox API path/);
	assert.throws(() => normalizeProxmoxApiPath("/nodes/../etc/passwd"), /traversal/);

	const split = parseProxmoxTokenInput("root@pam!piroam", "11111111-2222-3333-4444-555555559988");
	assert.deepEqual(split, { tokenId: "root@pam!piroam", secret: "11111111-2222-3333-4444-555555559988" });
	assert.equal(maskProxmoxTokenHint(split.tokenId, split.secret), "root@pam!piroam · ••••9988");

	const combined = parseProxmoxTokenInput("", "PVEAPIToken=ops@pve!automation=abcdef-123456");
	assert.deepEqual(combined, { tokenId: "ops@pve!automation", secret: "abcdef-123456" });

	const jsonCombined = parseProxmoxTokenInput("", JSON.stringify({ username: "root@pam!json", secret: "sec-7777" }));
	assert.deepEqual(jsonCombined, { tokenId: "root@pam!json", secret: "sec-7777" });

	// Progressive discovery catalog checks
	const caps = buildProxmoxCapabilitiesPayload();
	assert.equal(caps.workflowCount, 59);
	assert.equal(caps.includeWorkflows, false);
	const vmCaps = buildProxmoxCapabilitiesPayload({ category: "vm" });
	assert.equal(vmCaps.includeWorkflows, true);
	assert.ok((vmCaps.matchingWorkflowCount ?? 0) >= 22);

	const help = getProxmoxWorkflowHelp("vm.snapshot.create", { includeExamples: true });
	assert.equal(help.mutating, true);
	assert.equal(help.destructive, false);
	assert.equal(help.examples?.length, 1);

	const rec = buildProxmoxRecommendations("restore VM from backup");
	assert.equal(rec.recommendations[0]?.workflow, "backup.restore");

	// Per-person staging isolation, cap, and zeroing
	const staging = new ProxmoxSecretStaging({ maxPerPerson: 2, ttlMs: 60_000 });
	try {
		const alice = "person-alice" as never;
		const bob = "person-bob" as never;
		const s1 = staging.stage(alice, { secret: "root@pam!t1=secret-alpha-1111" });
		assert.equal(s1.tokenId, "root@pam!t1");
		assert.equal(s1.tokenHint, "root@pam!t1 · ••••1111");

		// Bob cannot peek or take Alice's handle
		assert.throws(() => staging.peek(bob, s1.tokenHandle), /expired or belongs to another person/);
		assert.throws(() => staging.take(bob, s1.tokenHandle), /expired or belongs to another person/);
		assert.throws(() => staging.peek(undefined as never, s1.tokenHandle), /expired or belongs to another person/);
		assert.throws(() => staging.take(undefined as never, s1.tokenHandle), /expired or belongs to another person/);

		const s2 = staging.stage(alice, { tokenId: "root@pam!t2", secret: "secret-beta-2222" });
		assert.throws(
			() => staging.stage(alice, { tokenId: "root@pam!t3", secret: "secret-gamma-3333" }),
			/too many staged tokens/,
		);

		const consumed = staging.take(alice, s1.tokenHandle);
		assert.equal(Buffer.from(consumed.secretBytes).toString("utf8"), "secret-alpha-1111");
		// One-time handle cannot be reused
		assert.throws(() => staging.peek(alice, s1.tokenHandle), /expired/);
		assert.equal(staging.drop(alice, s2.tokenHandle), true);
	} finally {
		staging.close();
	}
});

it("enforces readOnly and allowDestructive workflow guardrails, batch retries, and guest-agent Base64 decoding", async () => {
	const authHeader = "PVEAPIToken=root@pam!piroam=ULTRA_SECRET_TOKEN_4321";
	installMockPveTransport(authHeader);

	const baseAuth = {
		baseUrl: "https://pve.lan:8006/api2/json",
		tokenId: "root@pam!piroam",
		secret: "ULTRA_SECRET_TOKEN_4321",
		allowInsecureTls: false,
		readOnly: false,
	};

	// Guest-agent exec decodes Base64 stdout and auto-resolves node `pve1`
	const execRes = await runProxmoxWorkflow(baseAuth, {
		workflow: "vm.agent.exec",
		vmid: 117,
		command: "uname",
		command_args: ["-sr"],
		poll_ms: 50,
	});
	assert.equal(execRes.node, "pve1");
	assert.deepEqual(execRes.result, {
		pid: 4242,
		exitcode: 0,
		out_data: "Linux k3s-worker 6.8\n",
		err_data: "",
	});

	// LXC IP resolution filters loopback addresses
	const ipRes = await runProxmoxWorkflow(baseAuth, { workflow: "lxc.ip", vmid: 201 });
	assert.deepEqual(ipRes.result, {
		source: "lxc-interfaces",
		addresses: ["192.168.10.53", "fd00::53"],
	});

	// Metric filtering keeps only requested series keys
	const metricsRes = await runProxmoxWorkflow(baseAuth, {
		workflow: "metrics.vm",
		vmid: 117,
		timeframe: "day",
		metric: "cpu",
	});
	const rrd = metricsRes.result as { metrics: string[]; points: Array<Record<string, unknown>> };
	assert.deepEqual(rrd.metrics, ["cpu"]);
	assert.equal(rrd.points.length, 2);
	assert.equal("netin" in rrd.points[0]!, false);

	// Read-only mode blocks mutating workflows & POST requests while allowing read workflows
	await assert.rejects(
		() =>
			runProxmoxWorkflow(
				{ ...baseAuth, readOnly: true },
				{ workflow: "vm.snapshot.create", vmid: 117, snapshot_name: "snap1" },
			),
		/read-only mode/,
	);
	await assert.rejects(
		() =>
			executeProxmoxRequestCall(
				{ ...baseAuth, readOnly: true },
				{ method: "POST", path: "/nodes/pve1/qemu/117/status/start" },
			),
		/read-only mode/,
	);

	// allowDestructive: false permits non-destructive mutations (`vm.snapshot.create`) but blocks `vm.snapshot.delete` & `node.reboot`
	const snapCreated = await runProxmoxWorkflow(
		{ ...baseAuth, readOnly: false, allowDestructive: false },
		{ workflow: "vm.snapshot.create", vmid: 117, snapshot_name: "safe-snap", poll_ms: 50 },
	);
	assert.equal(snapCreated.node, "pve1");
	await assert.rejects(
		() =>
			runProxmoxWorkflow(
				{ ...baseAuth, readOnly: false, allowDestructive: false },
				{ workflow: "vm.snapshot.delete", vmid: 117, snapshot_name: "safe-snap" },
			),
		/destructive workflows disabled/,
	);

	// Sequential batch retries transient HTTP 503 once and succeeds
	let flakyCount = 0;
	const batchOutcome = await executeProxmoxRequestCall(
		baseAuth,
		{
			requests: [
				{ label: "ver", method: "GET", path: "/version" },
				{ label: "flaky", method: "GET", path: "/cluster/status" },
			],
			retries: 2,
			retry_delay_ms: 10,
			throttle_ms: 0,
		},
		{
			transport: async (req) => {
				if (req.url.endsWith("/cluster/status") && flakyCount === 0) {
					flakyCount += 1;
					return { status: 503, bodyText: "service unavailable" };
				}
				return { status: 200, bodyText: JSON.stringify({ data: { ok: true } }) };
			},
		},
	);
	assert.equal(batchOutcome.mode, "batch");
	assert.equal(batchOutcome.ok, true);
	assert.equal(batchOutcome.successCount, 2);
	assert.equal(batchOutcome.results[1]?.attemptCount, 2);
});

const testAuth = {
	baseUrl: "https://pve.lan:8006/proxy/api2/json",
	tokenId: "root@pam!piroam",
	secret: "fake-proxmox-token-4321",
	allowInsecureTls: false,
};

it("preflights all raw writes and retries only GET, even when raw writes are explicitly enabled", async () => {
	const methods: string[] = [];
	const transport = async (req: ProxmoxLowLevelRequest) => {
		methods.push(req.method);
		if (req.method === "PUT") throw new Error("connection reset after sending the request");
		if (req.method !== "GET") return { status: 503, bodyText: "temporary error after mutation" };
		return { status: 200, bodyText: '{"data":true}' };
	};
	const requests = [
		{ path: "/version" },
		{ method: "POST", path: "/nodes/pve1/qemu/117/snapshot" },
		{ method: "PUT", path: "/nodes/pve1/qemu/117/config" },
		{ method: "DELETE", path: "/nodes/pve1/qemu/117/snapshot/old" },
	] as const;
	const batch = { requests: [...requests], fail_fast: false, retries: 5, retry_delay_ms: 0, throttle_ms: 0 };
	for (const [auth, deniedBy] of [
		[testAuth, /read-only mode/],
		[{ ...testAuth, readOnly: true, allowDestructive: true }, /read-only mode/],
		[{ ...testAuth, readOnly: false }, /require allowDestructive/],
		[{ ...testAuth, readOnly: false, allowDestructive: false }, /require allowDestructive/],
	] as const) {
		await assert.rejects(() => executeProxmoxRequestCall(auth, batch, { transport }), deniedBy);
		for (const request of requests.slice(1)) {
			await assert.rejects(() => executeProxmoxRequestCall(auth, request, { transport }), deniedBy);
		}
	}
	assert.deepEqual(methods, []);

	const enabled = { ...testAuth, readOnly: false, allowDestructive: true };
	const outcome = await executeProxmoxRequestCall(enabled, batch, { transport });
	assert.deepEqual(methods, ["GET", "POST", "PUT", "DELETE"]);
	assert.equal(outcome.mode, "batch");
	assert.equal(outcome.successCount, 1);
	assert.deepEqual(
		outcome.results.map((item) => item.attemptCount),
		[1, 1, 1, 1],
	);
	assert.deepEqual(
		outcome.results.slice(1).map((item) => item.error?.retriable),
		[false, false, false],
	);
	assert.equal(outcome.results[1]?.error?.status, 503);
	assert.equal(outcome.results[2]?.error?.status, undefined);
});

it("confines authenticated requests to the configured API prefix", async () => {
	const seen: string[] = [];
	const transport = async (req: ProxmoxLowLevelRequest) => {
		seen.push(req.url);
		return { status: 200, bodyText: '{"data":true}' };
	};
	for (const path of [
		"//other.invalid/version",
		"ftp://other.invalid/version",
		"/api2/json//outside",
		"/a/./b",
		"/%2e%2E/%2E%2e/outside",
		"/%252e%252e/outside",
		"/a%2fb",
		"/a%5cb",
		"/a\\b",
		"/..;/outside",
		"/a%0Ab",
		"/a%ZZb",
		"/version?arg=value",
		"/version#fragment",
	]) {
		await assert.rejects(() => executeProxmoxRequestCall(testAuth, { path }, { transport }), /Proxmox API path/);
	}
	await assert.rejects(
		() =>
			executeProxmoxRequestCall(testAuth, { requests: [{ path: "/version" }, { path: "/%2e%2e" }] }, { transport }),
		/traversal/,
	);
	await assert.rejects(
		() => runProxmoxWorkflow(testAuth, { workflow: "node.inspect", node: ".." }, { transport }),
		/traversal/,
	);
	assert.deepEqual(seen, []);

	await executeProxmoxRequestCall(
		testAuth,
		{
			path: "/api2/json/nodes/pve1/tasks/UPID%3Apve1%3A/status",
			query: { filter: "keep?#literal" },
		},
		{ transport },
	);
	assert.deepEqual(seen, [
		"https://pve.lan:8006/proxy/api2/json/nodes/pve1/tasks/UPID%3Apve1%3A/status?filter=keep%3F%23literal",
	]);

	assert.throws(() => normalizeProxmoxBaseUrl("https://user:DO-NOT-ECHO@[]"), { message: "Invalid Proxmox URL." });
});

it("does not return reflected token credentials in payloads, errors, or decoded guest output", async () => {
	const auth = { ...testAuth, secret: 'fake-token-+?="/4321', readOnly: false };
	const encoded = encodeURIComponent(auth.secret);
	const reflected = { useful: "pve1", [auth.secret]: [auth.secret, { echo: encoded }] };
	const transport = async (req: ProxmoxLowLevelRequest) => ({
		status: 200,
		bodyText: JSON.stringify({ data: reflected, echo: req.headers.Authorization }),
	});
	const result = await executeProxmoxRequestCall(auth, { path: "/version" }, { transport });
	assert.equal(result.mode, "single");
	assert.deepEqual(result.response.body, {
		data: { useful: "pve1", "[REDACTED]": ["[REDACTED]", { echo: "[REDACTED]" }] },
		echo: "[REDACTED]",
	});

	const OTHER_CREDENTIAL = "other-secret-from-request-body";
	for (const status of [302, 401]) {
		await assert.rejects(
			() =>
				executeProxmoxRequestCall(
					auth,
					{ path: "/version" },
					{
						transport: async () => ({ status, bodyText: `${encoded} ${OTHER_CREDENTIAL}` }),
					},
				),
			{ message: `Proxmox API GET failed with HTTP ${status}.` },
		);
	}
	const probe = await probeProxmoxConnection(auth, {
		transport: async () => ({ status: 200, bodyText: JSON.stringify({ errors: [encoded, OTHER_CREDENTIAL] }) }),
	});
	assert.equal(probe.result.ok, false);
	assert.equal(probe.result.error, "Proxmox API returned an error payload for /version.");
	assert.equal(probe.health.lastError, probe.result.error);

	const batch = await executeProxmoxRequestCall(
		auth,
		{
			requests: [{ path: "/version", label: auth.secret }, { path: "/cluster/status" }],
			fail_fast: false,
			throttle_ms: 0,
			retries: 0,
		},
		{
			transport: async (req) => {
				if (req.url.endsWith("/version")) return transport(req);
				throw new Error(`unexpected HTTP 503 where a proxy reflected ${encoded} ${OTHER_CREDENTIAL}`);
			},
		},
	);
	assert.equal(batch.mode, "batch");
	assert.equal(batch.results[0]?.label, "[REDACTED]");
	assert.equal(batch.results[1]?.error?.status, undefined);
	assert.equal(batch.results[1]?.error?.message, "Proxmox HTTP request failed before a response was received.");

	const exec = await runProxmoxWorkflow(
		auth,
		{ workflow: "vm.agent.exec", node: "pve1", vmid: 117, command: "uname" },
		{
			transport: async (req) => ({
				status: 200,
				bodyText: JSON.stringify({
					data:
						req.method === "POST"
							? { pid: 123 }
							: {
									exited: 1,
									"out-data": Buffer.from(`diagnostics: ${auth.secret}`).toString("base64"),
								},
				}),
			}),
		},
	);
	assert.deepEqual(exec.result, { pid: 123, exitcode: null, out_data: "diagnostics: [REDACTED]", err_data: "" });
});

it("does not escalate a curated QEMU restart to a hard stop without destructive opt-in", async () => {
	const writes: string[] = [];
	await assert.rejects(
		() =>
			runProxmoxWorkflow(
				{ ...testAuth, readOnly: false, allowDestructive: false },
				{
					workflow: "vm.restart",
					node: "pve1",
					vmid: 117,
				},
				{
					transport: async (req) => {
						const path = new URL(req.url).pathname;
						if (req.method === "POST") writes.push(path);
						const data = path.endsWith("/shutdown")
							? "UPID:pve1:shutdown:"
							: path.endsWith("/current")
								? { status: "running" }
								: { status: "stopped", exitstatus: "ERROR" };
						return { status: 200, bodyText: JSON.stringify({ data }) };
					},
				},
			),
		/Graceful shutdown task failed/,
	);
	assert.deepEqual(writes, ["/proxy/api2/json/nodes/pve1/qemu/117/status/shutdown"]);
});

it("enforces Use vs Edit RBAC ticks, pi.secrets custody, and destination-change protection on ClusterKind", async () => {
	const SECRET = "99998888-7777-6666-5555-444433332211";
	const mockPve = await startLocalMockPveServer(`PVEAPIToken=root@pam!piroam=${SECRET}`);

	const isolated = await mkdtemp(join(tmpdir(), "proxmox-rbac-"));
	await stagePlugin(isolated, "proxmox");

	const server = await testServer({ plugins: [isolated, TEST_PLACES] }, context);
	try {
		const adminPerson = await owner(server, context);
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const viewerPerson = await person(server, { name: "ViewerVic", in: [pi], role: "viewer" }, context);

		// Stage token as AdminAda via ProxmoxDraft
		const staged = await server.host.root(
			async (ctx) => {
				const draft = await ctx.get(ProxmoxDraft, {});
				try {
					const s = await draft.stageToken({ secret: `root@pam!piroam=${SECRET}` }, ctx);
					const probe = await draft.testDraft(
						{
							baseUrl: mockPve.baseUrl,
							allowInsecureTls: false,
							tokenHandle: s.tokenHandle,
						},
						ctx,
					);
					assert.equal(probe.ok, true);
					assert.equal(probe.pveVersion, "8.3.2");
					assert.equal(probe.nodeCount, 1);
					assert.equal(probe.guestCount, 2);
					return s;
				} finally {
					draft.release();
				}
			},
			context,
			{ principal: adminPerson },
		);

		// Create cluster Thing at root workspace (`pi`) using only the one-time `tokenHandle`
		const clusterId = await server.host.root(
			async (ctx) => {
				const ws = await ctx.get(Workspace, { workspace: pi });
				try {
					const made = await ws.makeThing!(
						{
							kind: ClusterKind.name,
							name: "Homelab PVE",
							input: {
								baseUrl: mockPve.baseUrl,
								tokenId: staged.tokenId,
								tokenHandle: staged.tokenHandle,
							},
						},
						ctx,
					);
					return made.thing as ClusterId;
				} finally {
					ws.release();
				}
			},
			context,
			{ principal: adminPerson },
		);

		// Viewer holds `Use` only: can read redacted `summary` and call `overview`, CANNOT read `config` or mutate credentials
		await server.host.root(
			async (ctx) => {
				const ref = await ctx.get(ClusterKind.contract, { workspace: pi, thing: clusterId });
				try {
					assert.equal(ref.config, undefined);
					assert.equal(ref.setConnection, undefined);
					assert.equal(ref.setToken, undefined);
					assert.equal(ref.clearToken, undefined);
					assert.equal(ref.testConnection, undefined);
					assert.equal(ref.setSafety, undefined);

					const summary = await until(ref.summary!, (s) => s.tokenConfigured, within("summary", ctx));
					assert.equal(summary.baseUrlHost, mockPve.hostLabel);
					assert.equal(summary.allowInsecureTls, false);
					assert.equal(summary.readOnly, true);
					assert.equal(summary.allowDestructive, false);
					assert.equal(summary.tokenHint, "root@pam!piroam · ••••2211");
					assert.equal(JSON.stringify(summary).includes(SECRET), false);

					const overview = await ref.overview!({ refresh: true }, ctx);
					assert.equal(overview.nodes.length, 1);
					assert.equal(overview.guests.length, 2);
					assert.equal(overview.storages.length, 1);
					await assert.rejects(() => ref.request!({ method: "POST", path: "/version" }, ctx), /read-only mode/);
				} finally {
					ref.release();
				}
			},
			context,
			{ principal: viewerPerson },
		);

		// Owner/Editor holds `Edit`: destination change without a new token is REFUSED so saved secrets never leak to another host
		await server.host.root(
			async (ctx) => {
				const ref = await ctx.get(ClusterKind.contract, { workspace: pi, thing: clusterId });
				try {
					assert.ok(ref.config !== undefined);
					await assert.rejects(
						() => ref.setConnection!({ baseUrl: "https://attacker.example:8006/api2/json" }, ctx),
						/destination/,
					);

					await assert.rejects(
						() => ref.setConnection!({ baseUrl: `${new URL(mockPve.baseUrl).origin}/other/api2/json` }, ctx),
						/destination/,
					);
					// Changing just the TLS policy succeeds without re-entering the token.
					const updatedCfg = await ref.setConnection!({ allowInsecureTls: true }, ctx);
					assert.equal(updatedCfg.allowInsecureTls, true);
					assert.equal(updatedCfg.tokenConfigured, true);

					// Clearing the token purges `pi.secrets` and marks `tokenConfigured: false`
					const clearedCfg = await ref.clearToken!({}, ctx);
					assert.equal(clearedCfg.tokenConfigured, false);
					assert.equal(clearedCfg.tokenHint, null);
				} finally {
					ref.release();
				}
			},
			context,
			{ principal: adminPerson },
		);
	} finally {
		await server.close(context);
		await mockPve.close();
		await rm(isolated, { recursive: true, force: true });
	}
});

it("executes progressive discovery, workflows, and raw requests end-to-end in Code Mode without exposing secrets to workers", async () => {
	const SECRET = "deadbeef-cafe-babe-1234-56789abcdef0";
	const mockPve = await startLocalMockPveServer(`PVEAPIToken=root@pam!piroam=${SECRET}`);

	const isolated = await mkdtemp(join(tmpdir(), "proxmox-isolated-"));
	await stagePlugin(isolated, "proxmox");

	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const user = await owner(server, context);
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		await testModelProvider(
			server,
			{
				workspace: pi,
				by: user,
				script: ["Cluster check complete."],
			},
			context,
		);

		// Owner stages token and creates a workspace-inheritable Proxmox cluster at `This Pi`
		const clusterId = await server.host.root(
			async (ctx) => {
				const draft = await ctx.get(ProxmoxDraft, {});
				const ws = await ctx.get(Workspace, { workspace: pi });
				try {
					const staged = await draft.stageToken({ tokenId: "root@pam!piroam", secret: SECRET }, ctx);
					const made = await ws.makeThing!(
						{
							kind: ClusterKind.name,
							name: "Lab Cluster",
							input: {
								baseUrl: mockPve.baseUrl,
								tokenId: staged.tokenId,
								readOnly: false,
								tokenHandle: staged.tokenHandle,
							},
						},
						ctx,
					);
					return made.thing as ClusterId;
				} finally {
					draft.release();
					ws.release();
				}
			},
			context,
			{ principal: user },
		);

		const harness = await testHarness(server, { plugins: [isolated, TEST_PLACES] }, context);
		try {
			let codeModeOutput = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const disc = await tools.rcarmo__proxmox__cluster__discover({});
								const caps = await tools.rcarmo__proxmox__cluster__capabilities({ category: "vm" });
								const rec = await tools.rcarmo__proxmox__cluster__recommend({ intent: "create VM snapshot" });
								const help = await tools.rcarmo__proxmox__cluster__workflow_help({
									workflow: "vm.snapshot.create",
									include_examples: true
								});
								const reqHelp = await tools.rcarmo__proxmox__cluster__request_help({});
								const ov = await tools.rcarmo__proxmox__cluster__overview({});
								const snap = await tools.rcarmo__proxmox__cluster__workflow({
									workflow: "vm.snapshot.create",
									vmid: 117,
									snapshot_name: "pre-maint",
									poll_ms: 50
								});
								const raw = await tools.rcarmo__proxmox__cluster__request({
									path: "/nodes/pve1/lxc/201/rrddata",
									query: { timeframe: "day", cf: "AVERAGE" }
								});
								await tools.rcarmo__proxmox__cluster__open_pane({});
								await tools.rcarmo__proxmox__cluster__close_pane({});
								return {
									defaultCluster: disc.defaultCluster,
									from: disc.clusters[0]?.from,
									vmWorkflowCount: caps.matchingWorkflowCount,
									topRecommendation: rec.recommendations[0]?.workflow,
									helpMutating: help.mutating,
									defaultMethod: reqHelp.defaults.method,
									guestCount: ov.guests.length,
									snapNode: snap.node,
									rawMode: raw.mode,
									rawStatus: raw.mode === "single" ? raw.response.status : 0
								};
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					codeModeOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Cluster snapshot created and RRD metrics verified.");
				},
			]);

			const turn = await harness.host.root(async (ctx) => {
				const close = await ctx.get(ProxmoxPaneClose, { session: harness.session });
				const received = Promise.withResolvers<number>();
				const requested = close.requested;
				assert.ok(requested);
				const watched = await requested.on(({ value }) => received.resolve(value.id), ctx);
				try {
					const turn = await harness.ask("Inspect the Proxmox cluster and snapshot VM 117", context);
					let timeout: ReturnType<typeof setTimeout> | undefined;
					try {
						const eventId = await Promise.race([
							received.promise,
							new Promise<never>((_, reject) => {
								timeout = setTimeout(() => reject(new Error("No live Proxmox close event")), 2_000);
							}),
						]);
						assert.ok(eventId > 0);
					} finally {
						clearTimeout(timeout);
					}
					return turn;
				} finally {
					await watched.stop();
					close.release();
				}
			}, context);
			assert.equal(turn.status, "done");
			assert.match(codeModeOutput, new RegExp(clusterId));
			assert.match(codeModeOutput, /\\"from\\":\\"above\\"/);
			assert.match(codeModeOutput, /\\"guestCount\\":2/);
			assert.match(codeModeOutput, /\\"snapNode\\":\\"pve1\\"/);
			assert.match(codeModeOutput, /\\"rawStatus\\":200/);
			// Secret never enters worker tool output or transcript
			assert.equal(codeModeOutput.includes(SECRET), false);
			assert.ok(mockPve.seenUrls.length >= 5, "server executed authenticated Proxmox HTTP requests");
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await mockPve.close();
		await rm(isolated, { recursive: true, force: true });
	}
});

it("verifies allowInsecureTls policy against a real self-signed HTTPS Proxmox endpoint", async () => {
	const tlsDir = await mkdtemp(join(tmpdir(), "proxmox-tls-"));
	try {
		const keyPath = join(tlsDir, "key.pem");
		const certPath = join(tlsDir, "cert.pem");
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-days",
				"1",
				"-subj",
				"/CN=127.0.0.1",
				"-addext",
				"subjectAltName=IP:127.0.0.1",
				"-keyout",
				keyPath,
				"-out",
				certPath,
			],
			{ stdio: "ignore" },
		);
		const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
		const SECRET = "tls-secret-token-7788";
		const expectedHeader = `PVEAPIToken=root@pam!tls=${SECRET}`;

		const tlsServer = https.createServer({ key, cert }, (req, res) => {
			req.resume();
			const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
			const out = handleMockPveRequest(req.method ?? "GET", req.url ?? "/", auth, expectedHeader);
			res.statusCode = out.status;
			res.setHeader("Content-Type", "application/json");
			res.end(out.bodyText);
		});
		await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", () => resolve()));
		const port = (tlsServer.address() as AddressInfo).port;
		const httpsBaseUrl = `https://127.0.0.1:${port}/api2/json`;

		try {
			// Strict TLS rejects the self-signed certificate
			const strictProbe = await probeProxmoxConnection({
				baseUrl: httpsBaseUrl,
				tokenId: "root@pam!tls",
				secret: SECRET,
				allowInsecureTls: false,
			});
			assert.equal(strictProbe.result.ok, false);
			assert.equal(strictProbe.health.state, "error");

			// Lab self-signed TLS succeeds when `allowInsecureTls: true`
			const labProbe = await probeProxmoxConnection({
				baseUrl: httpsBaseUrl,
				tokenId: "root@pam!tls",
				secret: SECRET,
				allowInsecureTls: true,
			});
			assert.equal(labProbe.result.ok, true);
			assert.equal(labProbe.result.pveVersion, "8.3.2");
			assert.equal(labProbe.health.state, "connected");
		} finally {
			await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
		}
	} finally {
		await rm(tlsDir, { recursive: true, force: true });
	}
});

it(
	"inspects chart buckets on a staged cluster page using mouse, keyboard and touch",
	{ skip: BROWSER_SKIP },
	async (test) => {
		const root = await mkdtemp(join(tmpdir(), "proxmox-charts-"));
		test.after(() => rm(root, { recursive: true, force: true }));
		await stagePlugin(root, "proxmox");
		const secret = "fake-chart-fixture-token";
		const mock = await startLocalMockPveServer(`PVEAPIToken=root@pam!piroam=${secret}`);
		test.after(mock.close);
		const page = await openPage({ plugins: [root, TEST_PLACES], as: owner, viewport: DESKTOP }, context);
		try {
			const { server, browser, as } = page;
			const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
			const thing = await server.host.root(
				async (ctx) => {
					const draft = await ctx.get(ProxmoxDraft, {});
					const workspace = await ctx.get(Workspace, { workspace: pi });
					try {
						const { tokenHandle, tokenId } = await draft.stageToken({ tokenId: "root@pam!piroam", secret }, ctx);
						const made = await workspace.makeThing!(
							{
								kind: ClusterKind.name,
								name: "Proxmox chart fixture",
								input: { baseUrl: mock.baseUrl, tokenHandle, tokenId },
							},
							ctx,
						);
						return made.thing;
					} finally {
						draft.release();
						workspace.release();
					}
				},
				context,
				{ principal: as },
			);
			await page.open(
				targetPath([pi], { kind: "thing", workspace: pi, thing }, { kind: "view", view: ClusterView }),
			);
			const slider = '[data-proxmox-node="pve1"] [data-proxmox-series="cpu"] input[type="range"]';
			const guide = '[data-proxmox-node="pve1"] [data-proxmox-series="cpu"] [data-proxmox-crosshair]';
			const tip = '[role="tooltip"]:not([data-ending-style])';
			const query = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
			const show = (part: string) => browser.wait(`${query(tip)}?.textContent?.includes(${JSON.stringify(part)})`);
			const key = async (value: string, code: number) => {
				for (const type of ["keyDown", "keyUp"])
					await browser.call("Input.dispatchKeyEvent", {
						type,
						key: value,
						code: value,
						windowsVirtualKeyCode: code,
					});
			};
			await browser.wait(`${query(slider)}?.value === '3'`);
			const tones = await browser.evaluate(
				`Object.fromEntries([...document.querySelectorAll('[data-proxmox-node="pve1"] [data-proxmox-series]')].flatMap(row => { const tone = row.querySelector('svg')?.dataset.meterTone; return tone ? [[row.dataset.proxmoxSeries, tone]] : []; }))`,
			);
			assert.deepEqual(tones, { cpu: "cpu", ram: "ram", rootDisk: "storage", ioWait: "io", netIn: "neutral" });
			// Check actual paint, not just data attributes or theme token names.
			const paint = `(() => {
				const node=document.querySelector('[data-proxmox-node="pve1"]');
				const canvas=document.createElement('canvas').getContext('2d',{colorSpace:'srgb'});
				const rgb=(color)=>{
					canvas.clearRect(0,0,1,1); canvas.fillStyle='transparent'; canvas.fillStyle=color; canvas.fillRect(0,0,1,1);
					return Array.from(canvas.getImageData(0,0,1,1).data).slice(0,3);
				};
				const luminance=(rgb)=>{
					const [r,g,b]=rgb.map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4});
					return 0.2126*r+0.7152*g+0.0722*b;
				};
				const b=luminance(rgb(getComputedStyle(node).backgroundColor));
				return Object.fromEntries([...node.querySelectorAll('[data-proxmox-series]')].flatMap(row=>{
					const path=row.querySelector('svg path'); if(!path) return [];
					const style=getComputedStyle(path), color=rgb(style.stroke), a=luminance(color);
					const swatch=row.querySelector('span[data-meter-tone]');
					return [[row.dataset.proxmoxSeries, {
						stroke: color.join(','), swatch: swatch ? rgb(getComputedStyle(swatch).backgroundColor).join(',') : null,
						width: style.strokeWidth, contrast:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05),
					}]];
				}));
			})()`;
			type SeriesPaint = Record<string, { stroke: string; swatch: string | null; width: string; contrast: number }>;
			const assertPalette = (scheme: string, colors: SeriesPaint) => {
				assert.equal(new Set(Object.values(colors).map((tone) => tone.stroke)).size, 5, `${scheme} chart palette`);
				for (const [label, tone] of Object.entries(colors)) {
					assert.equal(tone.stroke, tone.swatch, `${scheme} ${label} key matches stroke`);
					assert.equal(tone.width, "2px", `${scheme} ${label} trace weight`);
					assert.ok(tone.contrast >= 3, `${scheme} ${label} contrast: ${tone.contrast}`);
				}
			};
			const light = await browser.evaluate<SeriesPaint>(paint);
			assertPalette("light", light);
			await browser.colorScheme("dark");
			await browser.wait(`(${paint}).cpu.stroke !== ${JSON.stringify(light.cpu?.stroke)}`);
			const dark = await browser.evaluate<SeriesPaint>(paint);
			assertPalette("dark", dark);

			const box = await browser.box(slider);
			await browser.call("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				x: box.x + box.width / 3,
				y: box.y + box.height / 2,
			});
			await browser.wait(`${query(guide)}?.querySelector('[data-proxmox-chart-point]') != null`);
			assert.equal(await browser.evaluate(`getComputedStyle(${query(slider)}).cursor`), "crosshair");
			assert.equal(await browser.evaluate(`${query(guide)}.getBoundingClientRect().width`), 2);
			await show("CPU · 0%");
			await key("Tab", 9);
			await browser.evaluate(`${query(slider)}.focus()`);
			await key("ArrowRight", 39);
			await show("CPU · No sample");
			assert.ok(await browser.evaluate(`${query(guide)}?.querySelector('[data-proxmox-chart-point]') == null`));
			assert.match(await browser.evaluate<string>(`${query(slider)}.getAttribute('aria-valuetext')`), /No sample$/);
			assert.equal(await browser.evaluate(`${query(slider)}.matches(':focus-visible')`), true);
			await browser.escape();
			await browser.wait(`!${query(tip)}`);
			await browser.size({ width: 390, height: 850, phone: true });
			const node = '[data-proxmox-node="pve1"]';
			await browser.evaluate(
				`${query(`${node} details`)}.open=true;${query(node)}.scrollIntoView({block:'center'})`,
			);
			assert.ok(
				await browser.evaluate(
					`[...${query(node)}.querySelectorAll('[data-proxmox-series]')].every(row=>row.scrollWidth<=row.clientWidth+1)`,
				),
			);
			if (process.env.PROXMOX_PREVIEW_DIR) {
				for (const scheme of ["light", "dark"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(`matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`);
					await browser.screenshot(join(process.env.PROXMOX_PREVIEW_DIR, `palette-${scheme}.png`));
				}
			}

			const mobile = await browser.box(slider);
			await browser.call("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: mobile.x + mobile.width - 3, y: mobile.y + mobile.height / 2 }],
			});
			await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await show("CPU · 42%");
			assert.deepEqual(browser.errors, []);
		} finally {
			await page.close(context);
		}
	},
);
