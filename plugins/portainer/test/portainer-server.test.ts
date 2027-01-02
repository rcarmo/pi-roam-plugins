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
import { checkLayoutAdmission } from "../../../shared/resource-dashboard/test/layout-server.ts";
import { checkCardPreview } from "../../../shared/resource-dashboard/test/reference-browser.ts";
import { heldResponseFixture } from "../../../shared/saved-connection/test/hold-response.ts";
import {
	decodeDockerMultiplexedBytes,
	executePortainerRequestCall,
	type PortainerLowLevelRequest,
	type PortainerLowLevelResponse,
	probePortainerConnection,
	runPortainerWorkflow,
	setPortainerTransportForTests,
} from "../client.ts";
import {
	buildPortainerCapabilitiesPayload,
	buildPortainerRecommendations,
	type EndpointId,
	EndpointKind,
	EndpointView,
	extractPortainerOrigin,
	getPortainerWorkflowHelp,
	maskPortainerKeyHint,
	normalizePortainerApiPath,
	normalizePortainerBaseUrl,
	PortainerDashboardPreference,
	PortainerDraft,
	PortainerPaneClose,
	parsePortainerApiKeyInput,
} from "../contract.ts";
import { PortainerSecretStaging } from "../staging.ts";
import { RUNNING, upgradeFixture } from "./fixtures/container-upgrade.ts";

afterEach(() => {
	setPortainerTransportForTests(null);
});

function buildDockerMuxFrame(streamType: 1 | 2, payload: string): Uint8Array {
	const textBytes = Buffer.from(payload, "utf8");
	const header = Buffer.alloc(8);
	header[0] = streamType;
	header.writeUInt32BE(textBytes.byteLength, 4);
	return new Uint8Array(Buffer.concat([header, textBytes]));
}

const FIXTURE_STACK_ENV = [
	{ name: "TZ", value: "UTC" },
	{ name: "APP_NOTE", value: "fixture-stack-env-value" },
];
const FIXTURE_CONTAINER_ENV = ["TZ=UTC", "APP_NOTE=fixture-container-env-value=with-separator"];
const FIXTURE_COMPOSE = `services:
  gitea:
    container_name: gitea-web
    image: gitea/gitea:1.22
    environment:
      APP_NOTE: fixture-authored-env-value
`;
const PUBLIC_ENV = { names: ["TZ", "APP_NOTE"], environmentValuesWithheld: true };
const FIXTURE_ENV_VALUES = ["fixture-stack-env-value", "fixture-container-env-value", "fixture-authored-env-value"];

function handleMockPortainerRequest(
	method: string,
	rawUrl: string,
	apiKeyHeader: string | undefined,
	expectedKey: string,
): PortainerLowLevelResponse {
	if (apiKeyHeader !== expectedKey) {
		return { status: 401, bodyText: JSON.stringify({ message: "Invalid JWT token or API key" }) };
	}
	const url = new URL(rawUrl, "http://127.0.0.1");
	const subPath = url.pathname.replace(/^(?:\/proxy)?\/api/, "") || "/";

	if (method === "GET" && subPath === "/status") {
		return {
			status: 200,
			bodyText: JSON.stringify({ Version: "2.27.6", InstanceID: "portainer-lab-01" }),
		};
	}

	if (method === "GET" && subPath === "/endpoints") {
		return {
			status: 200,
			bodyText: JSON.stringify([
				{
					Id: 1,
					Name: "local",
					Status: 1,
					URL: "unix:///var/run/docker.sock",
					Snapshots: [
						{
							DockerVersion: "27.4.1",
							TotalCPU: 8,
							TotalMemory: 32 * 1024 ** 3,
							RunningContainerCount: 2,
							StoppedContainerCount: 1,
							HealthyContainerCount: 2,
							UnhealthyContainerCount: 0,
							StackCount: 1,
							ImageCount: 5,
							VolumeCount: 3,
						},
					],
				},
			]),
		};
	}

	if (method === "GET" && subPath === "/stacks") {
		return {
			status: 200,
			bodyText: JSON.stringify([
				{
					Id: 7,
					Name: "gitea",
					EndpointId: 1,
					Status: 1,
					Type: 2,
					Env: FIXTURE_STACK_ENV,
				},
			]),
		};
	}

	if (method === "GET" && subPath === "/stacks/7/file") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				StackFileContent: FIXTURE_COMPOSE,
			}),
		};
	}

	if (method === "PUT" && subPath === "/stacks/7") {
		return {
			status: 200,
			bodyText: JSON.stringify({ Id: 7, Name: "gitea", EndpointId: 1, Status: 1, Env: FIXTURE_STACK_ENV }),
		};
	}

	if (method === "GET" && subPath === "/endpoints/1/docker/_ping") {
		return { status: 200, bodyText: "OK" };
	}

	if (method === "GET" && subPath === "/endpoints/1/docker/system/df") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				Images: [{ Size: 512 * 1024 ** 2 }],
				Containers: [{ SizeRw: 16 * 1024 ** 2 }],
				Volumes: [{ UsageData: { Size: 2 * 1024 ** 3 } }],
				BuildCache: [],
			}),
		};
	}

	if (
		method === "GET" &&
		/^\/endpoints\/1\/docker\/containers\/[a-f0-9]+\/stats$/.test(subPath) &&
		url.searchParams.get("stream") === "false"
	) {
		return {
			status: 200,
			bodyText: JSON.stringify({
				read: new Date().toISOString(),
				cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 400, online_cpus: 2 },
				precpu_stats: { cpu_usage: { total_usage: 160 }, system_cpu_usage: 200 },
				memory_stats: { usage: 256 * 1024 ** 2, limit: 1024 ** 3 },
				networks: { eth0: { rx_bytes: 4096, tx_bytes: 0 } },
			}),
		};
	}

	if (method === "GET" && subPath === "/endpoints/1/docker/containers/json") {
		return {
			status: 200,
			bodyText: JSON.stringify([
				{
					Id: "e90e346568061111222233334444555566667777888899990000aaaabbbbcccc",
					Names: ["/gitea-web"],
					Image: "gitea/gitea:1.22",
					State: "running",
					Status: "Up 2 days (healthy)",
					Labels: { "com.docker.compose.project": "gitea" },
					Ports: [{ PublicPort: 3000, PrivatePort: 3000, Type: "tcp" }],
				},
				{
					Id: "a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee",
					Names: ["/uptime-kuma"],
					Image: "louislam/uptime-kuma:1",
					State: "running",
					Status: "Up 5 days",
					Labels: {},
					Ports: [{ PublicPort: 3001, PrivatePort: 3001, Type: "tcp" }],
				},
			]),
		};
	}

	if (
		method === "GET" &&
		subPath === "/endpoints/1/docker/containers/a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee/json"
	) {
		return {
			status: 200,
			bodyText: JSON.stringify({
				Id: "a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee",
				Name: "/uptime-kuma",
				State: RUNNING,
				Config: {
					Hostname: "kuma-host",
					Image: "louislam/uptime-kuma:1",
					Env: FIXTURE_CONTAINER_ENV,
				},
				HostConfig: {
					AutoRemove: false,
					RestartPolicy: { Name: "unless-stopped" },
					Binds: ["/srv/kuma:/app/data"],
					PortBindings: { "3001/tcp": [{ HostIp: "0.0.0.0", HostPort: "3001" }] },
				},
				Mounts: [
					{
						Type: "bind",
						Source: "/srv/kuma",
						Destination: "/app/data",
						RW: true,
					},
				],
				NetworkSettings: {
					Networks: {
						bridge: { Aliases: ["kuma"] },
					},
				},
			}),
		};
	}

	if (
		method === "GET" &&
		subPath === "/endpoints/1/docker/containers/a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee/logs"
	) {
		const stdoutFrame = buildDockerMuxFrame(1, "2026-12-24T12:00:00Z Server listening on 3001\n");
		return {
			status: 200,
			bodyText: new TextDecoder().decode(stdoutFrame),
			bodyBytes: stdoutFrame,
		};
	}

	if (
		method === "POST" &&
		subPath === "/endpoints/1/docker/containers/a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee/exec"
	) {
		return {
			status: 201,
			bodyText: JSON.stringify({ Id: "exec-9988" }),
		};
	}

	if (method === "POST" && subPath === "/endpoints/1/docker/exec/exec-9988/start") {
		const out = buildDockerMuxFrame(1, "Linux kuma-host 6.8\n");
		return {
			status: 200,
			bodyText: new TextDecoder().decode(out),
			bodyBytes: out,
		};
	}

	if (method === "GET" && subPath === "/endpoints/1/docker/exec/exec-9988/json") {
		return {
			status: 200,
			bodyText: JSON.stringify({ ID: "exec-9988", Running: false, ExitCode: 0 }),
		};
	}

	if (method === "GET" && subPath === "/endpoints/1/docker/images/gitea%2Fgitea%3A1.22/json") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				Id: "sha256:local111",
				RepoDigests: ["gitea/gitea@sha256:aaaabbbbcccc"],
			}),
		};
	}

	if (method === "GET" && subPath === "/endpoints/1/docker/distribution/gitea%2Fgitea%3A1.22/json") {
		return {
			status: 200,
			bodyText: JSON.stringify({
				Descriptor: { digest: "sha256:ddddeeeeffff" },
			}),
		};
	}

	return { status: 404, bodyText: JSON.stringify({ message: `not mocked: ${method} ${subPath}` }) };
}

async function startLocalMockPortainerServer(expectedKey: string, extraHost = false) {
	const seenUrls: string[] = [];
	const heldEndpoints = heldResponseFixture();
	const srv = http.createServer((req, res) => {
		req.resume();
		const reqUrl = req.url ?? "/";
		seenUrls.push(`${req.method ?? "GET"} ${reqUrl}`);
		if (reqUrl === "/api/endpoints" && heldEndpoints.hold(res)) return;
		const keyHeader = typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined;
		const out = handleMockPortainerRequest(req.method ?? "GET", reqUrl, keyHeader, expectedKey);
		res.statusCode = out.status;
		if (out.bodyBytes) {
			res.end(Buffer.from(out.bodyBytes));
		} else {
			res.setHeader("Content-Type", "application/json");
			if (extraHost && out.status === 200 && reqUrl === "/api/endpoints") {
				const environments = JSON.parse(out.bodyText ?? "[]");
				environments.push({
					Id: 2,
					Name: "backup-docker",
					Status: 2,
					Snapshots: [
						{
							DockerVersion: "27.4.1",
							TotalCPU: 4,
							TotalMemory: 16 * 1024 ** 3,
							Time: Math.floor(Date.now() / 1000) - 300,
						},
					],
				});
				res.end(JSON.stringify(environments));
			} else res.end(out.bodyText);
		}
	});
	await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
	const port = (srv.address() as AddressInfo).port;
	return {
		baseUrl: `http://127.0.0.1:${port}/api`,
		seenUrls,
		holdNextRead: heldEndpoints.holdNext,
		close: () =>
			new Promise<void>((resolve) => {
				srv.close(() => resolve());
				srv.closeAllConnections();
			}),
	};
}

it("normalizes Portainer URLs, API paths, API keys, progressive discovery, and per-person secret staging", () => {
	assert.equal(normalizePortainerBaseUrl("portainer.lan"), "https://portainer.lan:9443/api");
	assert.equal(normalizePortainerBaseUrl("192.168.1.20:9000"), "https://192.168.1.20:9000/api");
	assert.equal(normalizePortainerBaseUrl("fd00::20"), "https://[fd00::20]:9443/api");
	assert.equal(
		normalizePortainerBaseUrl("https://ops.example.com/portainer/"),
		"https://ops.example.com/portainer/api",
	);
	assert.equal(extractPortainerOrigin("https://Portainer.LAN:9443/api"), "https://portainer.lan:9443");
	assert.throws(() => normalizePortainerBaseUrl("https://user:pass@portainer.lan:9443"), /embed credentials/);

	assert.equal(normalizePortainerApiPath("/api/endpoints"), "/endpoints");
	assert.equal(normalizePortainerApiPath("endpoints/1/docker/containers/json"), "/endpoints/1/docker/containers/json");

	assert.deepEqual(parsePortainerApiKeyInput("ptr_abcdef123456"), { apiKey: "ptr_abcdef123456" });
	assert.deepEqual(parsePortainerApiKeyInput("X-API-Key: ptr_9988776655"), { apiKey: "ptr_9988776655" });
	assert.deepEqual(
		parsePortainerApiKeyInput(JSON.stringify({ secret: "ptr_json_key_4321", username: "https://old:9443" })),
		{ apiKey: "ptr_json_key_4321" },
	);
	assert.equal(maskPortainerKeyHint("ptr_abcdef123456"), "ptr_••••3456");
	assert.equal(maskPortainerKeyHint("short"), "••••");

	const caps = buildPortainerCapabilitiesPayload();
	assert.equal(caps.workflowCount, 42);
	assert.equal(caps.includeWorkflows, false);

	const containerCaps = buildPortainerCapabilitiesPayload({ category: "container" });
	assert.equal(containerCaps.matchingWorkflowCount, 13);

	const rec = buildPortainerRecommendations("upgrade standalone container");
	assert.ok(rec.recommendations.some((r) => r.workflow === "container.upgrade"));

	const help = getPortainerWorkflowHelp("container.upgrade", { includeExamples: true });
	assert.equal(help.mutating, true);
	assert.equal(help.destructive, false);
	assert.ok((help.examples?.length ?? 0) >= 1);

	const staging = new PortainerSecretStaging();
	const alice = "person_alice" as import("@earendil-works/pi-roam/v1").PersonId;
	const bob = "person_bob" as import("@earendil-works/pi-roam/v1").PersonId;
	const staged = staging.stage(alice, { secret: "ptr_super_secret_9876" });
	assert.equal(staged.keyHint, "ptr_••••9876");
	assert.throws(() => staging.peek(bob, staged.keyHandle), /expired or belongs to another person/);
	const consumed = staging.take(alice, staged.keyHandle);
	assert.equal(new TextDecoder().decode(consumed.secretBytes), "ptr_super_secret_9876");
	assert.throws(() => staging.take(alice, staged.keyHandle), /expired/);
	staging.close();
});

it("enforces readOnly and allowDestructive guardrails, and decodes Docker mux frames", async () => {
	const KEY = "ptr_ULTRA_SECRET_KEY_4321";
	const baseAuth = {
		baseUrl: "https://portainer.lan:9443/api",
		apiKey: KEY,
		allowInsecureTls: false,
	};

	setPortainerTransportForTests(async (req) =>
		handleMockPortainerRequest(req.method, req.url, req.headers["X-API-Key"], KEY),
	);

	// Docker multiplexed stream decoding on logs & container.exec
	const logsRes = await runPortainerWorkflow(
		{ ...baseAuth, readOnly: true, allowDestructive: false },
		{ workflow: "container.logs", endpoint_id: 1, name: "uptime-kuma", tail: 50 },
	);
	assert.deepEqual(logsRes.result, {
		id: "a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee",
		logs: "2026-12-24T12:00:00Z Server listening on 3001\n",
	});

	const composeRes = await runPortainerWorkflow(
		{ ...baseAuth, readOnly: true, allowDestructive: false },
		{ workflow: "container.compose", endpoint_id: 1, name: "uptime-kuma" },
	);
	assert.match((composeRes.result as { compose: string }).compose, /image: louislam\/uptime-kuma:1/);

	const driftRes = await runPortainerWorkflow(
		{ ...baseAuth, readOnly: true, allowDestructive: false },
		{ workflow: "image.update_check", endpoint_id: 1, image: "gitea/gitea:1.22" },
	);
	assert.equal((driftRes.result as { up_to_date: boolean }).up_to_date, false);

	// Read-only mode blocks mutating workflows (`container.exec`, `stack.pull_and_update`)
	await assert.rejects(
		() =>
			runPortainerWorkflow(
				{ ...baseAuth, readOnly: true, allowDestructive: false },
				{
					workflow: "container.exec",
					endpoint_id: 1,
					name: "uptime-kuma",
					command: "uname",
					command_args: ["-sr"],
				},
			),
		/read-only mode/,
	);

	// container.exec is destructive-tier: writable-but-non-destructive is refused
	await assert.rejects(
		() =>
			runPortainerWorkflow(
				{ ...baseAuth, readOnly: false, allowDestructive: false },
				{ workflow: "container.exec", endpoint_id: 1, name: "uptime-kuma", command: "uname" },
			),
		/destructive workflows disabled/,
	);
	const execRes = await runPortainerWorkflow(
		{ ...baseAuth, readOnly: false, allowDestructive: true },
		{ workflow: "container.exec", endpoint_id: 1, name: "uptime-kuma", command: "uname", command_args: ["-sr"] },
	);
	assert.equal((execRes.result as { output: string }).output, "Linux kuma-host 6.8\n");

	await assert.rejects(
		() =>
			runPortainerWorkflow(
				{ ...baseAuth, readOnly: false, allowDestructive: false },
				{ workflow: "stack.delete", endpoint_id: 1, stack_id: 7 },
			),
		/destructive workflows disabled/,
	);
	await assert.rejects(
		() =>
			runPortainerWorkflow(
				{ ...baseAuth, readOnly: false, allowDestructive: false },
				{ workflow: "container.upgrade", endpoint_id: 1, name: "uptime-kuma", force: true },
			),
		/requires allowDestructive/,
	);

	// Stack-managed containers refuse `container.upgrade` and direct callers to `stack.pull_and_update`
	await assert.rejects(
		() =>
			runPortainerWorkflow(
				{ ...baseAuth, readOnly: false, allowDestructive: false },
				{ workflow: "container.upgrade", endpoint_id: 1, name: "gitea-web" },
			),
		/belongs to a Compose stack/,
	);
});

it("preflights raw writes, retries only GET requests, confines API paths, and scrubs reflected API keys", async () => {
	const SECRET = 'ptr_reflect-+?="/9988';
	const encoded = encodeURIComponent(SECRET);
	const baseAuth = {
		baseUrl: "https://portainer.lan:9443/proxy/api",
		apiKey: SECRET,
		allowInsecureTls: false,
	};

	// Raw non-GET requires BOTH readOnly: false AND allowDestructive: true, preflighting the whole batch before dispatch
	let dispatched = 0;
	await assert.rejects(
		() =>
			executePortainerRequestCall(
				{ ...baseAuth, readOnly: false, allowDestructive: false },
				{
					requests: [
						{ method: "GET", path: "/api/status" },
						{ method: "POST", path: "/api/endpoints/1/docker/images/prune" },
					],
					fail_fast: false,
				},
				{
					transport: async () => {
						dispatched += 1;
						return { status: 200, bodyText: "{}" };
					},
				},
			),
		/require allowDestructive/,
	);
	assert.equal(dispatched, 0, "batch preflight blocks before sending GET item 0");

	// Retries apply only to GET, never POST
	let postAttempts = 0;
	let getAttempts = 0;
	const batchRes = await executePortainerRequestCall(
		{ ...baseAuth, readOnly: false, allowDestructive: true },
		{
			requests: [
				{ label: "flaky-get", method: "GET", path: "/api/status" },
				{ label: "flaky-post", method: "POST", path: "/api/endpoints/1/docker/containers/abc/restart" },
			],
			retries: 2,
			retry_delay_ms: 5,
			throttle_ms: 0,
			fail_fast: false,
		},
		{
			transport: async (req) => {
				if (req.method === "GET") {
					getAttempts += 1;
					if (getAttempts === 1) return { status: 503, bodyText: "unavailable" };
					return { status: 200, bodyText: '{"Version":"2.27.6"}' };
				}
				postAttempts += 1;
				return { status: 503, bodyText: "unavailable" };
			},
		},
	);
	assert.equal(batchRes.mode, "batch");
	assert.equal(getAttempts, 2, "GET retried once and succeeded");
	assert.equal(postAttempts, 1, "POST never retried");

	// Path confinement rejects traversal, double encoding, schemes, query/fragments in path
	const seenUrls: string[] = [];
	const recordTransport = async (req: PortainerLowLevelRequest) => {
		seenUrls.push(req.url);
		return { status: 200, bodyText: "{}" };
	};
	for (const badPath of [
		"//evil.invalid/api/status",
		"https://evil.invalid/api/status",
		"/api//outside",
		"/a/./b",
		"/%2e%2e/outside",
		"/%252e%252e/outside",
		"/images/repo%2f..%2fsecret/json",
		"/a\\b",
		"/a%5cb",
		"/..;/outside",
		"/a%0Ab",
		"/a%ZZb",
		"/api/status?x=1",
		"/api/status#frag",
	]) {
		await assert.rejects(
			() =>
				executePortainerRequestCall(
					{ ...baseAuth, readOnly: true },
					{ path: badPath },
					{ transport: recordTransport },
				),
			/Portainer API path/,
		);
	}
	assert.deepEqual(seenUrls, []);

	// Encoded slashes inside valid Docker image names (`gitea%2Fgitea%3A1.22`) stay confined under `/proxy/api/`
	await executePortainerRequestCall(
		{ ...baseAuth, readOnly: true },
		{ path: "/api/endpoints/1/docker/images/gitea%2Fgitea%3A1.22/json" },
		{ transport: recordTransport },
	);
	assert.deepEqual(seenUrls, [
		"https://portainer.lan:9443/proxy/api/endpoints/1/docker/images/gitea%2Fgitea%3A1.22/json",
	]);

	// Reflected secrets in JSON bodies, labels, or Docker mux streams are scrubbed; redirects and error bodies are never echoed
	const scrubbed = await executePortainerRequestCall(
		{ ...baseAuth, readOnly: true },
		{ path: "/api/status" },
		{
			transport: async (req) => ({
				status: 200,
				bodyText: JSON.stringify({
					ok: true,
					[SECRET]: [SECRET, encoded, `X-API-Key: ${req.headers["X-API-Key"]}`],
				}),
			}),
		},
	);
	assert.equal(scrubbed.mode, "single");
	assert.deepEqual(scrubbed.response.body, {
		ok: true,
		"[REDACTED]": ["[REDACTED]", "[REDACTED]", "[REDACTED]"],
	});

	const muxBytes = buildDockerMuxFrame(1, `leaked=${SECRET}`);
	assert.equal(decodeDockerMultiplexedBytes(muxBytes), `leaked=${SECRET}`);
	for (const status of [302, 401]) {
		await assert.rejects(
			() =>
				executePortainerRequestCall(
					{ ...baseAuth, readOnly: true },
					{ path: "/api/status" },
					{ transport: async () => ({ status, bodyText: SECRET }) },
				),
			{ message: `Portainer API GET failed with HTTP ${status}.` },
		);
	}
});

it("enforces Use vs Edit RBAC ticks, pi.secrets custody, and destination-change protection on EndpointKind", async () => {
	const KEY = "ptr_RBAC_VAULT_SECRET_3344";
	const mockPortainer = await startLocalMockPortainerServer(KEY);

	const isolated = await mkdtemp(join(tmpdir(), "portainer-rbac-"));
	await stagePlugin(isolated, "portainer");

	const server = await testServer({ plugins: [isolated, TEST_PLACES] }, context);
	try {
		const adminPerson = await owner(server, context);
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const viewerPerson = await person(server, { name: "ViewerVic", in: [pi], role: "viewer" }, context);

		const staged = await server.host.root(
			async (ctx) => {
				const draft = await ctx.get(PortainerDraft, {});
				try {
					const s = await draft.stageKey({ secret: KEY }, ctx);
					// An ordinary LAN draft is refused without consuming the one-time handle.
					// Save anyway can use that handle; testing the saved Thing is a separate decision.
					const args = { baseUrl: "portainer.lan", allowInsecureTls: false, keyHandle: s.keyHandle };
					const refused = await draft.testDraft(args, ctx);
					assert.equal(refused.ok, false);
					assert.match(refused.error ?? "", /only test public hosts.*Save anyway.*Test connection in Settings/);
					assert.equal(JSON.stringify(refused).includes("portainer.lan"), false);

					await assert.rejects(() => draft.testDraft({ ...args, baseUrl: "https://[" }, ctx));
					const dropped = await draft.stageKey({ secret: KEY }, ctx);
					await draft.dropKey({ keyHandle: dropped.keyHandle }, ctx);
					await assert.rejects(() => draft.testDraft({ ...args, keyHandle: dropped.keyHandle }, ctx));
					return s;
				} finally {
					draft.release();
				}
			},
			context,
			{ principal: adminPerson },
		);

		const endpointId = await server.host.root(
			async (ctx) => {
				const ws = await ctx.get(Workspace, { workspace: pi });
				try {
					const made = await ws.makeThing!(
						{
							kind: EndpointKind.name,
							name: "Homelab Portainer",
							input: {
								baseUrl: mockPortainer.baseUrl,
								keyHandle: staged.keyHandle,
							},
						},
						ctx,
					);
					return made.thing as EndpointId;
				} finally {
					ws.release();
				}
			},
			context,
			{ principal: adminPerson },
		);

		await checkLayoutAdmission(server, PortainerDashboardPreference, viewerPerson, adminPerson, {
			thing: endpointId,
			environment: null,
			section: "hosts",
			collapsed: true,
			pins: ["2"],
		});

		// Viewer holds `Use` (`summary`, `overview`, read `workflow`), NOT `Edit` (`config`, `setConnection`, `setApiKey`)
		await server.host.root(
			async (ctx) => {
				const ref = await ctx.get(EndpointKind.contract, { workspace: pi, thing: endpointId });
				try {
					assert.ok(ref.summary !== undefined, "Viewer has summary");
					assert.ok(ref.overview !== undefined, "Viewer has overview");
					assert.equal(ref.config, undefined, "Viewer cannot read config");
					assert.equal(ref.setConnection, undefined, "Viewer cannot mutate connection");
					assert.equal(ref.setApiKey, undefined, "Viewer cannot replace API key");

					const overview = await ref.overview!({}, ctx);
					assert.equal(overview.environments.length, 1);
					assert.equal(overview.containers.length, 2);
					assert.equal(overview.summary.readOnly, true, "defaults to read-only mode");
					assert.equal(overview.summary.allowInsecureTls, false, "defaults to verified TLS");
					assert.equal(JSON.stringify(overview).includes(KEY), false);
				} finally {
					ref.release();
				}
			},
			context,
			{ principal: viewerPerson },
		);

		// Owner holds `Edit`, and changing the destination URL without re-supplying the API key is refused
		await server.host.root(
			async (ctx) => {
				const ref = await ctx.get(EndpointKind.contract, { workspace: pi, thing: endpointId });
				try {
					await until(ref.config!, (c) => c.keyConfigured, within("config", ctx));
					await assert.rejects(
						() => ref.setConnection!({ baseUrl: "https://replacement-portainer.example:9443/api" }, ctx),
						/new destination requires API key re-entry|Changing the Portainer API URL/,
					);
					const updated = await ref.setSafety!({ readOnly: false }, ctx);
					assert.equal(updated.readOnly, false);
					assert.equal(updated.allowDestructive, false);

					const beforeProbe = await until(
						ref.config!,
						(c) => c.keyConfigured && c.connectionStamp !== undefined,
						within("connection stamp", ctx),
					);
					const match = { scope: pi, stamp: beforeProbe.connectionStamp! };
					assert.equal(beforeProbe.baseUrl.startsWith("http://"), true);
					const tested = await ref.testConnection!({ match }, ctx);
					assert.equal(tested.ok, true, "ordinary saved HTTP still works");
					await assert.rejects(
						ref.testConnection!({ match: { ...match, scope: "missing-workspace" as typeof pi } }, ctx),
						/no longer available/,
					);
					await assert.rejects(ref.setConnection!({ match, allowInsecureTls: true }, ctx), /changed/);

					// Revoking the key aborts an in-flight overview instead of
					// letting the snapshot credential run to completion.
					const held = mockPortainer.holdNextRead();
					const inFlight = ref.overview!({ refresh: true }, ctx);
					const rejected = assert.rejects(inFlight, /changed|aborted/i);
					await Promise.race([
						held.started(),
						rejected.then(() => {
							throw new Error("Revocation fixture never reached the transport");
						}),
					]);
					const cleared = await ref.clearApiKey!({}, ctx);
					await rejected;
					assert.equal(await held.closedWithoutReply(), true);
					assert.equal(cleared.keyConfigured, false);
					assert.equal(cleared.keyHint, null);

					const switched = await ref.setConnection!(
						{ baseUrl: "https://fixture.invalid:9443/api", allowInsecureTls: true },
						ctx,
					);
					assert.equal(
						switched.allowInsecureTls,
						false,
						"old requests cannot carry the exception to a new destination",
					);
					await assert.rejects(ref.setConnection!({ match, allowInsecureTls: true }, ctx), /changed/);
					const saved = await until(
						ref.config!,
						(c) => c.baseUrl === switched.baseUrl && c.connectionStamp !== undefined,
						within("saved HTTPS", ctx),
					);
					const httpsMatch = { scope: pi, stamp: saved.connectionStamp! };
					assert.equal(
						(await ref.setConnection!({ match: httpsMatch, allowInsecureTls: true }, ctx)).allowInsecureTls,
						true,
					);
					const draft = await ctx.get(PortainerDraft, {});
					try {
						const replacement = await draft.stageKey({ secret: KEY }, ctx);
						assert.equal(
							(await ref.setApiKey!({ keyHandle: replacement.keyHandle }, ctx)).allowInsecureTls,
							true,
						);
						assert.equal(
							(await ref.setConnection!({ baseUrl: "https://fixture.invalid:9443/api/" }, ctx)).allowInsecureTls,
							true,
						);
						await assert.rejects(
							ref.testConnection!({ match: httpsMatch }, ctx),
							/changed/,
							"stale probes refuse before transport",
						);
						const fresh = await draft.stageKey({ secret: KEY }, ctx);
						const changedPath = await ref.setConnection!(
							{
								baseUrl: "https://fixture.invalid:9443/different/api",
								keyHandle: fresh.keyHandle,
								allowInsecureTls: true,
							},
							ctx,
						);
						assert.equal(changedPath.allowInsecureTls, false, "same-origin API paths are distinct destinations");
					} finally {
						draft.release();
					}
				} finally {
					ref.release();
				}
			},
			context,
			{ principal: adminPerson },
		);
	} finally {
		await server.close(context);
		await mockPortainer.close();
		await rm(isolated, { recursive: true, force: true });
	}
});

it("rechecks endpoint Use during an upgrade before taking any action on a held health reply", async (t) => {
	const held = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const fixture = upgradeFixture({
		health: [{ State: { ...RUNNING, Health: { Status: "unhealthy", Log: [{ Output: "private health output" }] } } }],
		async afterReply(_req, response, transition) {
			if (transition === "GET /containers/new-web/json" && fixture.replacementStarted()) {
				held.resolve();
				await release.promise;
			}
			return response;
		},
	});
	const mock = http.createServer(async (req, res) => {
		try {
			const body = [];
			for await (const chunk of req) body.push(chunk as Buffer);
			const response = await fixture.transport({
				url: `http://127.0.0.1${req.url}`,
				method: req.method as PortainerLowLevelRequest["method"],
				headers: {},
				timeoutMs: 30_000,
				allowInsecureTls: false,
				...(body.length ? { body: Buffer.concat(body).toString() } : {}),
			});
			res.writeHead(response.status, { "Content-Type": "application/json" });
			res.end(response.bodyText);
		} catch {
			res.writeHead(500).end();
		}
	});
	await new Promise<void>((resolve) => mock.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		release.resolve();
		mock.closeAllConnections();
		return new Promise<void>((resolve) => mock.close(() => resolve()));
	});
	const baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/api`;
	const isolated = await mkdtemp(join(tmpdir(), "portainer-upgrade-rbac-"));
	t.after(() => rm(isolated, { recursive: true, force: true }));
	await stagePlugin(isolated, "portainer");
	const server = await testServer({ plugins: [isolated, TEST_PLACES] }, context);
	try {
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const admin = await server.client(await owner(server, context), context);
		const personWithUse = await person(server, { name: "Upgrade operator", in: [pi], role: "viewer" }, context);
		const viewer = await server.client(personWithUse, context);
		const thing = await admin.root(async (ctx) => {
			const ws = await ctx.get(Workspace, { workspace: pi });
			const draft = await ctx.get(PortainerDraft, {});
			const { keyHandle } = await draft.stageKey({ secret: "ptr_revoke_upgrade_fixture" }, ctx);
			const { thing } = await ws.makeThing!(
				{ kind: EndpointKind.name, name: "Upgrade fixture", input: { baseUrl, keyHandle } },
				ctx,
			);
			await (await ctx.get(EndpointKind.contract, { workspace: pi, thing: thing as EndpointId })).setSafety!(
				{ readOnly: false },
				ctx,
			);
			return thing as EndpointId;
		}, context);
		const request = viewer.root(
			async (ctx) =>
				(await ctx.get(EndpointKind.contract, { workspace: pi, thing })).workflow!(
					{
						workflow: "container.upgrade",
						endpoint_id: 1,
						name: "web",
						image: "web:2",
					},
					ctx,
				),
			context,
		);
		const refused = assert.rejects(request);
		await Promise.race([
			held.promise,
			refused.then(() => {
				throw new Error("upgrade refused before the health read");
			}),
		]);
		await admin.root(async (ctx) => {
			await (await ctx.get(Workspace, { workspace: pi })).unsetRole!(
				{ party: { kind: "person", person: personWithUse.person } },
				ctx,
			);
		}, context);
		release.resolve();
		await refused;
		assert.equal(fixture.writes.at(-1), "POST /containers/new-web/start");
		assert.ok(!fixture.writes.some((write) => write.startsWith("DELETE")));
	} finally {
		release.resolve();
		await server.close(context);
	}
});

it("executes progressive discovery, workflows, raw requests, and close_pane end-to-end in Code Mode without exposing secrets", async () => {
	const KEY = "ptr_CODEMODE_SECRET_55667788";
	const mockPortainer = await startLocalMockPortainerServer(KEY);

	const isolated = await mkdtemp(join(tmpdir(), "portainer-codemode-"));
	await stagePlugin(isolated, "portainer");

	const server = await testServer({ plugins: [isolated, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const user = await owner(server, context);
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		await testModelProvider(
			server,
			{
				workspace: pi,
				by: user,
				script: ["Portainer stack redeployed and pane closed."],
			},
			context,
		);

		const endpointId = await server.host.root(
			async (ctx) => {
				const draft = await ctx.get(PortainerDraft, {});
				const ws = await ctx.get(Workspace, { workspace: pi });
				try {
					const staged = await draft.stageKey({ secret: KEY }, ctx);
					const made = await ws.makeThing!(
						{
							kind: EndpointKind.name,
							name: "Lab Portainer",
							input: {
								baseUrl: mockPortainer.baseUrl,
								readOnly: false,
								allowDestructive: false,
								keyHandle: staged.keyHandle,
							},
						},
						ctx,
					);
					return made.thing as EndpointId;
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
								await tools.rcarmo__portainer__endpoint__open_pane({});
								await tools.rcarmo__portainer__endpoint__close_pane({});
								const disc = await tools.rcarmo__portainer__endpoint__discover({});
								const caps = await tools.rcarmo__portainer__endpoint__capabilities({ category: "stack" });
								const rec = await tools.rcarmo__portainer__endpoint__recommend({ intent: "redeploy compose stack" });
								const help = await tools.rcarmo__portainer__endpoint__workflow_help({
									workflow: "stack.pull_and_update",
									include_examples: true
								});
								const reqHelp = await tools.rcarmo__portainer__endpoint__request_help({});
								const ov = await tools.rcarmo__portainer__endpoint__overview({});
								const updated = await tools.rcarmo__portainer__endpoint__workflow({
									workflow: "stack.pull_and_update",
									stack_name: "gitea"
								});
								const raw = await tools.rcarmo__portainer__endpoint__request({
									path: "/api/endpoints/1/docker/_ping"
								});
								const stacks = await tools.rcarmo__portainer__endpoint__workflow({workflow: "stack.list"});
								const resolved = await tools.rcarmo__portainer__endpoint__workflow({workflow: "stack.resolve", stack_name: "gitea"});
								const file = await tools.rcarmo__portainer__endpoint__workflow({workflow: "stack.file", stack_id: 7});
								const inspect = await tools.rcarmo__portainer__endpoint__workflow({workflow: "container.inspect", endpoint_id: 1, name: "uptime-kuma"});
								const compose = await tools.rcarmo__portainer__endpoint__workflow({workflow: "container.compose", endpoint_id: 1, name: "uptime-kuma"});
								const rawStack = await tools.rcarmo__portainer__endpoint__request({path: "api/stacks"});
								const batch = await tools.rcarmo__portainer__endpoint__request({requests: [
									{path: "/stacks/7/file"},
									{path: "/endpoints/1/docker/containers/a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee/json"},
									{path: "/endpoints/1/docker/_ping"},
								]});
								return {
									defaultEndpoint: disc.defaultEndpoint,
									from: disc.endpoints[0]?.from,
									stackWorkflowCount: caps.matchingWorkflowCount,
									topRecommendation: rec.recommendations[0]?.workflow,
									helpMutating: help.mutating,
									defaultMethod: reqHelp.defaults.method,
									containerCount: ov.containers.length,
									updatedEndpointId: updated.endpointId,
									rawMode: raw.mode,
									rawStatus: raw.mode === "single" ? raw.response.status : 0,
									readings: [stacks.result, resolved.result, file.result, inspect.result, compose.result, rawStack, batch]
								};
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					codeModeOutput = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Portainer stack redeployed and pane closed.");
				},
			]);

			const turn = await harness.host.root(async (ctx) => {
				const close = await ctx.get(PortainerPaneClose, { session: harness.session });
				const received = Promise.withResolvers<number>();
				const requested = close.requested;
				assert.ok(requested);
				const watched = await requested.on(({ value }) => received.resolve(value.id), ctx);
				try {
					let timer: ReturnType<typeof setTimeout> | undefined;
					try {
						const [turn, closeEventId] = await Promise.all([
							harness.ask("Inspect Portainer and redeploy gitea", context),
							Promise.race([
								received.promise,
								new Promise<never>((_, reject) => {
									timer = setTimeout(() => reject(new Error("No live Portainer close_pane event")), 10_000);
								}),
							]),
						]);
						assert.ok(closeEventId > 0);
						return turn;
					} finally {
						clearTimeout(timer);
					}
				} finally {
					await watched.stop();
					close.release();
				}
			}, context);

			assert.equal(turn.status, "done");
			assert.match(codeModeOutput, new RegExp(endpointId));
			assert.match(codeModeOutput, /\\"from\\":\\"above\\"/);
			assert.match(codeModeOutput, /\\"containerCount\\":2/);
			assert.match(codeModeOutput, /\\"updatedEndpointId\\":1/);
			assert.match(codeModeOutput, /\\"rawStatus\\":200/);
			assert.equal(codeModeOutput.includes(KEY), false);
			for (const value of FIXTURE_ENV_VALUES) assert.equal(codeModeOutput.includes(value), false);
			assert.match(codeModeOutput, /environmentValuesWithheld/);
			assert.match(codeModeOutput, /APP_NOTE/);
			assert.match(codeModeOutput, /Authored Compose content is not returned/);
			assert.match(codeModeOutput, /louislam\/uptime-kuma:1/);
			assert.match(codeModeOutput, /Portainer diagnostic preview/);
			assert.ok(mockPortainer.seenUrls.length >= 5);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await mockPortainer.close();
		await rm(isolated, { recursive: true, force: true });
	}
});

it("verifies allowInsecureTls policy against a real self-signed HTTPS Portainer endpoint", async () => {
	const tlsDir = await mkdtemp(join(tmpdir(), "portainer-tls-"));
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
		const KEY = "ptr_tls_secret_7788";

		const tlsServer = https.createServer({ key, cert }, (req, res) => {
			req.resume();
			const apiKey = typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined;
			const out = handleMockPortainerRequest(req.method ?? "GET", req.url ?? "/", apiKey, KEY);
			res.statusCode = out.status;
			res.setHeader("Content-Type", "application/json");
			res.end(out.bodyText);
		});
		await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", () => resolve()));
		const port = (tlsServer.address() as AddressInfo).port;
		const httpsBaseUrl = `https://127.0.0.1:${port}/api`;

		try {
			const strictProbe = await probePortainerConnection({
				baseUrl: httpsBaseUrl,
				apiKey: KEY,
				allowInsecureTls: false,
			});
			assert.equal(strictProbe.result.ok, false);
			assert.equal(strictProbe.health.state, "error");

			const labProbe = await probePortainerConnection({
				baseUrl: httpsBaseUrl,
				apiKey: KEY,
				allowInsecureTls: true,
			});
			assert.equal(labProbe.result.ok, true);
			assert.equal(labProbe.result.portainerVersion, "2.27.6");
			assert.equal(labProbe.health.state, "connected");
		} finally {
			await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
		}
	} finally {
		await rm(tlsDir, { recursive: true, force: true });
	}
});

it("retains stack variables on redeploy and refuses a failed image pull before stopping the original", async () => {
	const auth = {
		baseUrl: "https://portainer.lan:9443/api",
		apiKey: "ptr_fixture_upgrade_1299",
		allowInsecureTls: false,
		readOnly: false,
		allowDestructive: false,
	};
	const storedStackEnv = [...FIXTURE_STACK_ENV, { name: "FIXTURE_MARKER", value: `test:${auth.apiKey}` }];
	const storedCompose = `${FIXTURE_COMPOSE}      FIXTURE_MARKER: ${auth.apiKey}\n`;
	const writes: PortainerLowLevelRequest[] = [];
	const transport = async (req: PortainerLowLevelRequest): Promise<PortainerLowLevelResponse> => {
		if (req.method !== "GET") writes.push(req);
		if (new URL(req.url).pathname.endsWith("/images/create")) {
			return { status: 200, bodyText: '{"status":"Pulling image"}\n{"error":"registry denied the pull"}\n' };
		}
		const response = handleMockPortainerRequest(req.method, req.url, req.headers["X-API-Key"], auth.apiKey);
		const path = new URL(req.url).pathname;
		if (req.method === "GET" && path.endsWith("/stacks")) {
			const [stack] = JSON.parse(response.bodyText);
			return { ...response, bodyText: JSON.stringify([{ ...stack, Env: storedStackEnv }]) };
		}
		if (req.method === "GET" && path.endsWith("/stacks/7/file")) {
			return { ...response, bodyText: JSON.stringify({ StackFileContent: storedCompose }) };
		}
		if (req.method === "PUT" && path.endsWith("/stacks/7")) {
			return { ...response, bodyText: JSON.stringify({ ...JSON.parse(response.bodyText), Env: storedStackEnv }) };
		}
		if (req.method === "POST" && path.endsWith("/stacks/create/standalone/string")) {
			return { status: 201, bodyText: JSON.stringify({ Id: 8, Env: [] }) };
		}
		return response;
	};
	const pulled = await runPortainerWorkflow(auth, { workflow: "stack.pull_and_update", stack_id: 7 }, { transport });
	assert.equal(JSON.stringify(pulled).includes(auth.apiKey), false);
	assert.equal(writes.length, 1);
	const update = writes.shift()!;
	assert.equal(update.method, "PUT");
	assert.equal(new URL(update.url).searchParams.get("endpointId"), "1");
	const payload = JSON.parse(update.body!);
	assert.deepEqual(payload, { env: storedStackEnv, stackFileContent: storedCompose, pullImage: true });

	const revised =
		"\nservices:\n  gitea:\n    image: gitea/gitea:1.23\n    environment:\n      APP_NOTE: |+\n        fixture block  \n\n";
	await runPortainerWorkflow(
		auth,
		{ workflow: "stack.create_standalone", endpoint_id: 1, stack_name: "fixture", stack_file_content: revised },
		{ transport },
	);
	assert.deepEqual(JSON.parse(writes.shift()!.body!), { Name: "fixture", StackFileContent: revised, Env: [] });
	const saved = await runPortainerWorkflow(
		auth,
		{ workflow: "stack.update", endpoint_id: 1, stack_id: 7, stack_file_content: revised },
		{ transport },
	);
	assert.deepEqual(JSON.parse(writes.shift()!.body!), { env: storedStackEnv, stackFileContent: revised });
	assert.deepEqual((saved.result as { Env: unknown }).Env, {
		...PUBLIC_ENV,
		names: [...PUBLIC_ENV.names, "FIXTURE_MARKER"],
	});
	assert.equal(JSON.stringify(saved).includes(FIXTURE_ENV_VALUES[0]!), false);

	await assert.rejects(
		() =>
			runPortainerWorkflow(
				auth,
				{ workflow: "container.upgrade", endpoint_id: 1, name: "uptime-kuma" },
				{ transport },
			),
		/image pull failure/,
	);
	assert.deepEqual(
		writes.map((req) => new URL(req.url).pathname),
		["/api/endpoints/1/docker/images/create"],
	);
});

it(
	"refreshes a staged dashboard in place and fits light and dark narrow panes",
	{ skip: BROWSER_SKIP },
	async (test) => {
		const root = await mkdtemp(join(tmpdir(), "portainer-host-cards-"));
		test.after(() => rm(root, { recursive: true, force: true }));
		await stagePlugin(root, "portainer");
		const key = "ptr_chart_fixture_only";
		const mock = await startLocalMockPortainerServer(key, true);
		test.after(mock.close);
		const page = await openPage(
			{ plugins: [root, TEST_PLACES, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP },
			context,
		);
		try {
			const { server, browser, as } = page;
			const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
			const thing = await server.host.root(
				async (ctx) => {
					const draft = await ctx.get(PortainerDraft, {});
					const workspace = await ctx.get(Workspace, { workspace: pi });
					try {
						const { keyHandle } = await draft.stageKey({ secret: key }, ctx);
						const made = await workspace.makeThing!(
							{
								kind: EndpointKind.name,
								name: "Docker host fixture",
								input: { baseUrl: mock.baseUrl, keyHandle },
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
			// Advance only the dashboard's five-minute timer. Other browser and network timers stay real.
			await browser.call("Page.addScriptToEvaluateOnNewDocument", {
				source: `(() => {
			const interval=300000, set=window.setTimeout.bind(window), clear=window.clearTimeout.bind(window);
			const timers=new Map(); let seq=0;
			window.setTimeout=(fn,ms,...args)=>{if(ms!==interval)return set(fn,ms,...args); const id=--seq;timers.set(id,()=>fn(...args));return id;};
			window.clearTimeout=(id)=>{if(id<0)timers.delete(id);else clear(id);};
			window.testRefreshTimers=()=>timers.size;
			window.testAdvanceRefresh=()=>{const due=[...timers.values()];timers.clear();due.forEach(fn=>fn());};
		})()`,
			});
			await page.open(
				targetPath([pi], { kind: "thing", workspace: pi, thing }, { kind: "view", view: EndpointView }),
			);
			const card = '[data-portainer-container="gitea-web"]';
			const search = "[data-portainer-container-search]";
			const stats = `${card} [data-portainer-stats]`;
			const details = `${card} button[aria-controls][aria-expanded]`;
			const countStats = () => mock.seenUrls.filter((request) => request.includes("/stats?stream=false")).length;
			await browser.wait(`document.querySelector('${card}') && window.testRefreshTimers() === 1`);
			assert.equal(countStats(), 0);
			await browser.type(search, "gitea");
			await browser.click(details);
			await browser.wait(`document.querySelector('${stats} time')`);
			assert.equal(countStats(), 1);
			assert.match(await browser.text(stats), /268\.44 MB/);
			await browser.evaluate(
				`Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});window.testAdvanceRefresh()`,
			);
			assert.equal(countStats(), 1);
			assert.equal(
				await browser.evaluate(`document.querySelector('[data-portainer-refresh] button')?.disabled`),
				false,
			);
			await browser.evaluate(
				`Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'))`,
			);
			await browser.wait(
				`window.testRefreshTimers() === 1 && document.querySelector('${stats}')?.getAttribute('aria-busy') === 'false'`,
			);
			assert.equal(countStats(), 2);
			assert.equal(await browser.evaluate(`document.querySelector('${search}')?.value`), "gitea");
			assert.equal(
				await browser.evaluate(`document.querySelector('${details}')?.getAttribute('aria-expanded')`),
				"true",
			);

			const stamp = `document.querySelector('${stats} time')`;
			const tip = `document.querySelector('[role="tooltip"]:not([data-ending-style])')`;
			assert.equal(await browser.evaluate(`${stamp}.hasAttribute('title')`), false);
			// Enter keyboard modality before focusing the exact timestamp in the expanded card.
			for (const type of ["keyDown", "keyUp"])
				await browser.call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
			await browser.evaluate(`${stamp}.focus()`);
			await browser.wait(`${tip}?.textContent === new Date(${stamp}.dateTime).toLocaleString()`);
			await browser.escape();
			await browser.wait(`!${tip}`);
			assert.equal(await browser.evaluate(`document.activeElement === ${stamp}`), true);

			for (const width of [320, 390, 760, 1280]) {
				await browser.size({ width, height: 900, phone: width <= 390 });
				for (const scheme of ["light", "dark"] as const) {
					await browser.colorScheme(scheme);
					await browser.wait(
						`innerWidth === ${width} && matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`,
					);
					const overflowing = await browser.evaluate(`(() => {
					const view=document.querySelector('[data-portainer-dashboard]');
					const nodes=[view,...view.querySelectorAll('li,[data-portainer-stats], [data-portainer-kpis]')];
					return nodes.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.tagName+':'+e.className);
				})()`);
					assert.deepEqual(overflowing, [], `${width}px ${scheme}`);
					if (width === 390 && process.env.PORTAINER_PREVIEW_DIR) {
						await browser.evaluate(
							`document.querySelector('[data-portainer-dashboard]').querySelector('[data-portainer-kpis]').scrollIntoView({block:'start'})`,
						);
						await browser.screenshot(
							join(process.env.PORTAINER_PREVIEW_DIR, `portainer-hosts-${scheme}-${width}.png`),
						);
						await browser.evaluate(`document.querySelector('${card}').scrollIntoView({block:'center'})`);
						await browser.screenshot(join(process.env.PORTAINER_PREVIEW_DIR, `portainer-${scheme}-${width}.png`));
					}
				}
			}
			await browser.click('[data-portainer-env="2"] button[aria-label^="View host"]');
			await browser.wait(
				`document.querySelector('[aria-label="Host: backup-docker"]')?.innerText.includes('This Docker host is offline')`,
			);
			assert.ok(!(await browser.evaluate(`Boolean(document.querySelector('${card}'))`)));
			assert.equal(countStats(), 2);
			await browser.click('[data-portainer-env="1"] button[aria-label^="View host"]');
			const pin = `${card} button[aria-label^="Pin gitea-web #"]`;
			const unpin = `${card} button[aria-label^="Unpin gitea-web #"]`;
			const collapseDisk = 'button[aria-label="Collapse Disk usage"]';
			const expandDisk = 'button[aria-label="Expand Disk usage"]';
			const query = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
			await browser.wait(`${query(pin)}?.getAttribute('aria-disabled') !== 'true' && Boolean(${query(pin)})`);
			await browser.click(pin);
			await browser.wait(`Boolean(${query(unpin)}) && ${query(unpin)}.getAttribute('aria-disabled') !== 'true'`);
			await browser.click(collapseDisk);
			await browser.wait(`Boolean(${query(expandDisk)})`);
			await browser.reload();
			await browser.wait(`Boolean(${query(unpin)}) && Boolean(${query(expandDisk)})`);
			await checkCardPreview(
				page,
				pi,
				"rcarmo.portainer.pane",
				'[data-portainer-container="gitea-web"]',
				"Container: gitea-web",
			);
			assert.deepEqual(browser.errors, []);
		} finally {
			await page.close(context);
		}
	},
);
