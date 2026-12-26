import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid, QUERY_MAX } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import {
	type MakeState,
	PageView,
	ThingPart,
	useHostedRoute,
	usePageView,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { resourceSharing } from "../../../shared/resource-dashboard/test/reference.ts";
import {
	EMPTY_PORTAINER_HEALTH_STATUS,
	EndpointKind,
	EndpointView,
	PortainerDefaultFilterPreference,
	PortainerDraft,
	type PortainerEndpointConfig,
	type PortainerEndpointInput,
	type PortainerEndpointSummary,
	type PortainerOverview,
	PortainerPanePreference,
	PortainerRefreshMinutesPreference,
	PortainerRefreshScalePreference,
	tryNormalizePortainerBaseUrl,
} from "../contract.ts";
import { portainerPaneRoute } from "../contract.web.ts";
import portainerWeb, { PortainerEndpointMake, PortainerIcon, PortainerSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("portainer-session");
const endpointA = ids.thing("portainer-main", EndpointKind);
const endpointB = ids.thing("portainer-edge", EndpointKind);
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

const BUILT_INS = [
	"things",
	"chrome",
	"commands",
	"preferences",
	"providers",
	"sessions",
	"transcript",
	"mentions",
	"layout",
	"coding",
] as const;

const SAMPLE_SUMMARY: PortainerEndpointSummary = {
	baseUrlHost: "portainer.lan:9443",
	keyConfigured: true,
	keyHint: "ptr_••••9988",
	allowInsecureTls: false,
	readOnly: true,
	allowDestructive: false,
	status: {
		state: "connected",
		checkedAt: Date.now() - 600_000,
		portainerVersion: "2.27.6",
		environmentCount: 2,
		onlineEnvironmentCount: 2,
		stackCount: 1,
		activeStackCount: 1,
		containerCount: 3,
		runningContainerCount: 2,
		imageCount: 5,
		volumeCount: 3,
		lastError: null,
	},
};

const SAMPLE_CONFIG: PortainerEndpointConfig = {
	baseUrl: "https://portainer.lan:9443/api",
	origin: "https://portainer.lan:9443",
	keyConfigured: true,
	keyHint: "ptr_••••9988",
	allowInsecureTls: false,
	readOnly: true,
	allowDestructive: false,
};

function makeOverview(environmentId = 1): PortainerOverview {
	return {
		summary: SAMPLE_SUMMARY,
		selectedEnvironmentId: environmentId,
		environments: [
			{
				id: 1,
				name: "local",
				status: "online",
				url: "unix:///var/run/docker.sock",
				dockerVersion: "27.4.1",
				totalCpu: 8,
				totalMemBytes: 32 * 1024 ** 3,
				runningContainerCount: 2,
				stoppedContainerCount: 1,
				healthyContainerCount: 2,
				unhealthyContainerCount: 0,
				stackCount: 1,
				imageCount: 5,
				volumeCount: 3,
			},
			{
				id: 2,
				name: "nas-docker",
				status: "online",
				url: "tcp://10.0.0.20:2375",
				dockerVersion: "26.1.4",
				totalCpu: 4,
				totalMemBytes: 16 * 1024 ** 3,
				runningContainerCount: 1,
				stoppedContainerCount: 0,
				healthyContainerCount: 1,
				unhealthyContainerCount: 0,
				stackCount: 0,
				imageCount: 2,
				volumeCount: 1,
			},
		],
		stacks:
			environmentId === 1
				? [
						{
							id: 7,
							name: "gitea",
							endpointId: 1,
							status: "active",
							kind: "compose",
						},
					]
				: [],
		containers:
			environmentId === 1
				? [
						{
							id: "e90e346568061111222233334444555566667777888899990000aaaabbbbcccc",
							shortId: "e90e34656806",
							name: "gitea-web",
							image: "gitea/gitea:1.22",
							state: "running",
							status: "Up 2 days (healthy)",
							ports: "3000->3000/tcp",
							stack: "gitea",
						},
						{
							id: "a1b2c3d4e5f61111222233334444555566667777888899990000ccccddddeeee",
							shortId: "a1b2c3d4e5f6",
							name: "uptime-kuma",
							image: "louislam/uptime-kuma:1",
							state: "running",
							status: "Up 5 days",
							ports: "3001->3001/tcp",
							stack: null,
						},
						{
							id: "f00dbabe12341111222233334444555566667777888899990000eeeeffff0000",
							shortId: "f00dbabe1234",
							name: "restic-prune",
							image: "restic/restic:latest",
							state: "exited",
							status: "Exited (0) 3 hours ago",
							ports: "",
							stack: null,
						},
					]
				: [
						{
							id: "9988776655441111222233334444555566667777888899990000111122223333",
							shortId: "998877665544",
							name: "jellyfin",
							image: "jellyfin/jellyfin:latest",
							state: "running",
							status: "Up 9 days",
							ports: "8096->8096/tcp",
							stack: null,
						},
					],
		warnings: [],
		diskUsage: {
			imagesCount: 5,
			imagesSizeBytes: 2 * 1024 ** 3,
			containersSizeBytes: 64 * 1024 ** 2,
			volumesCount: 3,
			volumesSizeBytes: 6 * 1024 ** 3,
			buildCacheSizeBytes: 0,
		},
	};
}

function Page() {
	return <PageView current page={usePageView()} />;
}

function StandalonePortainerPane() {
	const route = useHostedRoute(portainerPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "460px", height: "640px" }}>
			<PortainerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Root = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.portainer.pane");
	return (
		<>
			<span data-portainer-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span data-portainer-icon-probe="">
				<PortainerIcon size={16} />
			</span>
			{Root === undefined ? null : <Root />}
		</>
	);
}

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("scopes host cards, independent filters and one container stats panel to the selected Docker environment", async () => {
	const summaryCell = standInValue<PortainerEndpointSummary>({
		...SAMPLE_SUMMARY,
		status: { ...EMPTY_PORTAINER_HEALTH_STATUS, state: "unknown" },
	});
	const configCell = standInValue(SAMPLE_CONFIG);
	const longHost = `${"a".repeat(63)}.${"b".repeat(63)}.test:9443`;
	const longVersion = `2.27.6+${"build".repeat(16)}`;
	const edgeSummary: PortainerEndpointSummary = {
		...SAMPLE_SUMMARY,
		baseUrlHost: longHost,
		status: {
			...EMPTY_PORTAINER_HEALTH_STATUS,
			state: "connected",
			checkedAt: SAMPLE_SUMMARY.status.checkedAt,
			portainerVersion: longVersion,
			environmentCount: 1,
			onlineEnvironmentCount: 1,
		},
	};
	const edgeSummaryCell = standInValue(edgeSummary);
	const longEnvironment = `nas-docker-${"remote-site-".repeat(10)}production`;
	const longEndpoint = `Edge Portainer ${"remote site ".repeat(10)}production`;
	const [local, nas] = makeOverview().environments;
	assert.ok(local && nas);
	let environments = [local, { ...nas, name: longEnvironment }, { ...nas, id: 3, name: "Staging" }];
	const refreshRequests: (number | undefined)[] = [];
	const statsRequests: string[] = [];
	let refuseOverview = false;
	let partial = false;
	const initialReading = Promise.withResolvers<void>();
	const environmentReading = Promise.withResolvers<void>();

	const sharing = resourceSharing(testSession, ROOT_CONVERSATION);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{ thing: endpointA, kind: EndpointKind.name, name: "Lab Portainer", ticks: ["use"] },
					{ thing: endpointB, kind: EndpointKind.name, name: longEndpoint, ticks: ["use"] },
				],
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" }],
			},
			preferences: [
				[PortainerPanePreference, true],
				[PortainerDefaultFilterPreference, "all"],
			],
			serve: [
				sharing.worker,
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
				standIn(EndpointKind, ({ self, thing }) => ({
					summary: () => (thing === endpointA ? summaryCell : edgeSummaryCell).watch(self),
					config: () => configCell.watch(self),
					overview: async ({ environmentId, refresh }) => {
						await initialReading.promise;
						if (refresh) {
							refreshRequests.push(environmentId);
							if (refuseOverview) throw invalid("args", "Inventory refused");
						}
						if (environmentId === 2) await environmentReading.promise;
						if (thing === endpointB) {
							return {
								...makeOverview(),
								summary: edgeSummary,
								environments: [
									{
										...local,
										runningContainerCount: 0,
										stoppedContainerCount: 0,
										healthyContainerCount: 0,
										stackCount: 0,
										imageCount: 0,
										volumeCount: 0,
									},
								],
								stacks: [],
								containers: [],
								diskUsage: {
									imagesCount: 0,
									imagesSizeBytes: 0,
									containersSizeBytes: 0,
									volumesCount: 0,
									volumesSizeBytes: 0,
									buildCacheSizeBytes: 0,
								},
							};
						}
						const selected = environments.find((env) => env.id === environmentId) ?? environments[0];
						return {
							...makeOverview(selected?.id),
							environments,
							selectedEnvironmentId: selected?.id ?? null,
							...(selected ? {} : { stacks: [], containers: [], diskUsage: null }),
							...(partial
								? {
										availability: { stacks: false, containers: false },
										stacks: [],
										containers: [],
										diskUsage: null,
									}
								: {}),
						};
					},
					workflow: async () => ({ workflow: "endpoint.list" as const, summary: "ok", result: [] }),
					request: async (call) => {
						assert.equal(call.method, "GET");
						assert.deepEqual(call.query, { stream: false });
						assert.equal(call.timeout_ms, 5000);
						statsRequests.push(call.path ?? "");
						return {
							mode: "single" as const,
							ok: true as const,
							response: {
								status: 200,
								method: "GET" as const,
								path: call.path ?? "",
								body: {
									read: "2026-12-25T18:00:00Z",
									memory_stats: { usage: 256 * 1024 ** 2, limit: 1024 ** 3 },
								},
							},
						};
					},
					setConnection: async () => configCell.value,
					setApiKey: async () => configCell.value,
					clearApiKey: async () => configCell.value,
					setSafety: async () => configCell.value,
					testConnection: async () => ({
						ok: true,
						checkedAt: Date.now(),
						latencyMs: 14,
						portainerVersion: "2.27.6",
						environmentCount: 2,
						onlineEnvironmentCount: 2,
						stackCount: 1,
						containerCount: 3,
						error: null,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: `/w/${pi}/t/${endpointA}?view=${EndpointView}`,
		},
		context,
	);
	page.render(<Page />);
	const { screen, user } = page;
	const metrics = () => {
		const grid = document.querySelector<HTMLElement>("[data-portainer-kpis]");
		assert.ok(grid);
		return within(grid);
	};
	try {
		await screen.findAllByText("Loading Portainer endpoint…");
		const containers = metrics().getByText("Docker hosts", { selector: "dt" });
		assert.equal(containers.nextElementSibling?.textContent, "Loading…");
		assert.ok(!metrics().queryByText("0/0"));
	} finally {
		initialReading.resolve();
	}

	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-icon]") !== null, true);
		assert.match(document.querySelector("[data-portainer-environments]")?.textContent ?? "", /local/);
		assert.match(document.querySelector("[data-portainer-stacks]")?.textContent ?? "", /gitea/);
		assert.match(document.querySelector("[data-portainer-containers]")?.textContent ?? "", /gitea-web/);
		assert.match(document.querySelector("[data-portainer-containers]")?.textContent ?? "", /uptime-kuma/);
		assert.match(document.querySelector("[data-portainer-containers]")?.textContent ?? "", /restic-prune/);
	});

	const cards = metrics();
	assert.deepEqual(
		cards.getAllByRole("term").map(({ textContent }) => textContent),
		["Instance", "Docker hosts"],
	);
	assert.ok(cards.getByText("3/3"));
	const dashboard = within(screen.getByRole("region", { name: "Containers & stacks" }));
	assert.ok(dashboard.getByText("Read-only"));
	assert.ok(dashboard.getByText("Connected"));
	assert.ok(dashboard.getByText(/Stale · updated/));
	assert.ok(!dashboard.queryByRole("button", { name: "Open Portainer settings" }));
	assert.ok(screen.getByText("active", { selector: "[data-portainer-stack] span" }));
	assert.equal(statsRequests.length, 0);

	const hosts = screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter hosts…" });
	const stacks = screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter stacks…" });
	const disk = screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter disk usage…" });
	await user.type(hosts, "staging online");
	assert.equal(document.querySelectorAll("[data-portainer-env]").length, 1);
	assert.ok(screen.getByRole("region", { name: "Host: local" }));
	await user.type(stacks, "missing");
	assert.ok(screen.getByText("No matching stacks."));
	await user.click(screen.getByRole("button", { name: "Collapse Compose stacks" }));
	const expand = screen.getByRole("button", { name: "Expand Compose stacks" });
	await user.unhover(expand);
	await user.hover(expand);
	assert.equal((await screen.findByRole("tooltip")).textContent, "Expand Compose stacks");
	await user.click(expand);
	assert.equal(screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter stacks…" }).value, "missing");
	await user.click(screen.getByRole("button", { name: "Clear stack search" }));
	await user.type(disk, "volumes");
	assert.equal(document.querySelectorAll("[data-portainer-disk-category]").length, 1);
	assert.ok(screen.getByText("6.0 GiB"));
	assert.equal(hosts.value, "staging online");
	await user.click(screen.getByRole("button", { name: "Clear host search" }));

	await user.click(screen.getByRole("button", { name: "Show details for restic-prune" }));
	assert.ok(screen.getByText("Stats are available for running containers."));
	assert.equal(statsRequests.length, 0);
	const open = screen.getByRole("button", { name: "Show details for uptime-kuma" });
	open.focus();
	await user.keyboard("{Enter}");
	await screen.findByText("256 MiB");
	assert.equal(open.getAttribute("aria-expanded"), "true");
	assert.ok(!screen.queryByText("Stats are available for running containers."));
	assert.match(statsRequests[0] ?? "", /^\/api\/endpoints\/1\/docker\/containers\/a1b2.*\/stats$/);
	assert.equal(
		document.querySelector("[data-portainer-stats] time")?.getAttribute("datetime"),
		"2026-12-25T18:00:00.000Z",
	);

	// Filter to Standalone only via Elanor SegmentedControl
	const standaloneTab = document.querySelector<HTMLElement>('[data-portainer-filter="standalone"]')!;
	await page.user.click(standaloneTab);
	await waitFor(() => {
		const text = document.querySelector("[data-portainer-containers]")?.textContent ?? "";
		assert.equal(text.includes("gitea-web"), false);
		assert.equal(text.includes("uptime-kuma"), true);
		assert.equal(text.includes("restic-prune"), true);
	});

	// Filter to Running only
	await page.user.click(document.querySelector<HTMLElement>('[data-portainer-filter="running"]')!);
	await waitFor(() => {
		const text = document.querySelector("[data-portainer-containers]")?.textContent ?? "";
		assert.equal(text.includes("restic-prune"), false);
		assert.equal(text.includes("gitea-web"), true);
		assert.equal(text.includes("uptime-kuma"), true);
	});

	const searchName = "Filter containers…";
	const search = screen.getByRole<HTMLInputElement>("searchbox", { name: searchName });
	assert.ok(search.hasAttribute("data-portainer-container-search"));
	assert.equal(search.maxLength, QUERY_MAX);

	// Match a port and clear by button without resetting the Running filter.
	await user.type(search, "3001");
	assert.ok(screen.getByRole("heading", { name: /^Containers\s*1 of 3$/ }));
	assert.ok(screen.getByText("uptime-kuma"));
	assert.ok(!screen.queryByText("gitea-web"));
	await user.click(screen.getByRole("button", { name: "Clear container search" }));
	assert.equal(search.value, "");
	assert.ok(document.activeElement === search, "the clear button returns focus to search");
	assert.ok(screen.getByRole("heading", { name: /^Containers\s*2 of 3$/ }));
	assert.ok(screen.getByText("gitea-web"));
	assert.ok(!screen.queryByText("restic-prune"), "clearing does not reset Running");

	// A query matching a stopped container gives no results in Running mode.
	await user.type(search, "restic");
	assert.ok(screen.getByRole("heading", { name: /^Containers\s*0 of 3$/ }));
	assert.ok(screen.getByText("No matching containers."));
	fireEvent.keyDown(search, { key: "Escape", isComposing: true });
	assert.equal(search.value, "restic", "composing Escape leaves the query alone");
	await user.keyboard("{Escape}");
	assert.equal(search.value, "");
	assert.ok(document.activeElement === search);
	assert.ok(screen.getByRole("heading", { name: /^Containers\s*2 of 3$/ }));

	// Refresh in place. A refusal preserves the old sample and filter; a success reloads only the expanded container.
	await user.type(search, "kuma");
	await screen.findByText("256 MiB");
	const previousStatsRequests = statsRequests.length;
	const refresh = screen.getByRole("button", { name: "Refresh" });
	refuseOverview = true;
	await user.click(refresh);
	await screen.findByText("Refresh failed");
	assert.equal(search.value, "kuma");
	assert.ok(screen.getByText("256 MiB"));
	assert.equal(statsRequests.length, previousStatsRequests);
	refuseOverview = false;
	await user.click(refresh);
	await waitFor(() => assert.equal(statsRequests.length, previousStatsRequests + 1));
	assert.equal(open.getAttribute("aria-expanded"), "true");
	assert.equal(search.value, "kuma");

	// Selecting the other host hides the previous host's resources, even while the read is pending.
	const envName = "Docker environment";
	const envTrigger = screen.getByRole("combobox", { name: envName });
	try {
		envTrigger.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("option", { name: "local (#1)", selected: true });
		await screen.findByRole("option", { name: `${longEnvironment} (#2)` });
		await user.keyboard("{ArrowDown}{Enter}");
		await screen.findByRole("region", { name: `Host: ${longEnvironment}` });
		assert.ok(!screen.queryByText("uptime-kuma"));
		assert.ok(!screen.queryByText("256 MiB"));
	} finally {
		environmentReading.resolve();
	}
	await screen.findByText("jellyfin", { selector: "[data-portainer-container] strong" });
	assert.equal(envTrigger.textContent, `${longEnvironment} (#2)`);
	assert.equal(statsRequests.length, previousStatsRequests + 1);
	assert.equal(screen.getByRole<HTMLInputElement>("searchbox", { name: searchName }).value, "");

	// A partial refusal is different from an empty result, and the other host remains selectable.
	partial = true;
	await user.click(refresh);
	await screen.findByText("Stack inventory is unavailable.");
	assert.ok(screen.getByText("Container inventory is unavailable for this host."));
	assert.ok(screen.getByText("Disk usage is unavailable for this host."));
	assert.ok(!screen.queryByText("No matching containers."));
	partial = false;

	environments = environments.filter((env) => env.id !== 2);
	await user.click(refresh);
	await waitFor(() => assert.equal(envTrigger.textContent, "local (#1)"));
	assert.deepEqual(refreshRequests, [1, 1, 2, 2]);
	assert.ok(screen.getByRole("combobox", { name: envName }) === envTrigger, "refresh keeps the same trigger");
	await user.click(envTrigger);
	await screen.findByRole("option", { name: "local (#1)", selected: true });
	assert.ok(!screen.queryByRole("option", { name: `${longEnvironment} (#2)` }));
	await user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === envTrigger, "focus returns to the picker trigger"));

	environments = [];
	await user.click(refresh);
	await screen.findByText("No Docker environments reported by Portainer.");
	assert.ok(!screen.queryByRole("heading", { name: /Disk usage/ }));
	assert.ok(!screen.queryByRole("combobox", { name: envName }));
	environments = [local, nas];

	// Switch inherited endpoints without losing focus when the dashboard remounts.
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent/ }), "detached dashboard does not share");
	page.render(<StandalonePortainerPane />);
	const endpointName = "Portainer endpoint";
	const endpointTrigger = await page.screen.findByRole("combobox", { name: endpointName });
	await page.user.click(endpointTrigger);
	await page.user.click(await page.screen.findByRole("option", { name: "Lab Portainer" }));
	await page.screen.findByText("portainer.lan:9443");
	const readPreview = async () => {
		const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" });
		await waitFor(() => assert.equal(send().disabled, false));
		await user.click(send());
		const dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
		const text = dialog.querySelector("[data-pane-send-preview]")?.textContent;
		await user.keyboard("{Escape}");
		return text;
	};
	assert.equal(await readPreview(), "Selected Docker host #1: online.\n2 running, 1 stopped");
	const scope = `Portainer endpoint: ${endpointA}`;
	await sharing.check(page, '[data-portainer-env="2"]', "Portainer", scope, "Docker host #2: nas-docker");
	await sharing.check(page, '[data-portainer-stack="7"]', "Portainer", scope, "Stack #7: gitea · Docker host #1");
	await sharing.check(
		page,
		'[data-portainer-container="gitea-web"]',
		"Portainer",
		scope,
		"Container: gitea-web (e90e34656806) · Docker host #1",
		true,
	);
	await sharing.check(
		page,
		'[data-portainer-disk-category="images"]',
		"Portainer",
		scope,
		"Disk usage: Images · Docker host #1",
	);

	await user.click(screen.getByRole("button", { name: `View host ${nas.name}` }));
	assert.equal(await readPreview(), "Selected Docker host #2: online.\n1 running, 0 stopped");

	assert.ok(!screen.queryByRole("button", { name: /Send to Agent .*gitea/ }));
	await sharing.check(
		page,
		'[data-portainer-container="jellyfin"]',
		"Portainer",
		scope,
		"Container: jellyfin (998877665544) · Docker host #2",
		true,
	);

	await page.user.click(endpointTrigger);
	await page.screen.findByRole("option", { name: "Lab Portainer", selected: true });
	await page.user.click(await page.screen.findByRole("option", { name: longEndpoint }));
	await page.screen.findByText(longHost);
	await page.screen.findByText("No containers reported for this host.");
	assert.ok(metrics().getByText(`v${longVersion}`));
	assert.equal(
		metrics().getByText("Docker hosts", { selector: "dt" }).nextElementSibling?.firstElementChild?.textContent,
		"1/1",
	);
	assert.equal(endpointTrigger.textContent, longEndpoint);
	assert.equal((await screen.findByRole<HTMLInputElement>("searchbox", { name: searchName })).value, "");
	await page.screen.findByText("local", { selector: "[data-portainer-env] strong" });
	await waitFor(() => assert.ok(document.activeElement === endpointTrigger, "new search does not take picker focus"));
	assert.ok(!page.screen.queryByRole("combobox", { name: envName }), "one environment needs no picker");
	await sharing.check(
		page,
		'[data-portainer-env="1"]',
		"Portainer",
		`Portainer endpoint: ${endpointB}`,
		"Docker host #1: local",
		true,
	);

	page.behavior.setTicks(endpointB, []);
	await page.screen.findByText("portainer.lan:9443");
	assert.ok(!page.screen.queryByRole("combobox", { name: endpointName }));
	const cardSend = await screen.findByRole<HTMLButtonElement>("button", {
		name: "Send to Agent — Docker host #1: local",
	});
	await waitFor(() => assert.ok(!cardSend.disabled));
	await user.click(cardSend);
	await screen.findByRole("dialog", { name: "Send to Agent" });
	page.behavior.setTicks(endpointA, []);
	await page.screen.findByText("No Portainer endpoint applies to this session.");
	assert.ok(!screen.queryByRole("dialog", { name: "Send to Agent" }), "losing Use dismisses the card preview");
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent/ }));
	assert.deepEqual(page.errors, []);
});

it("renders editable EndpointSettings with Edit tick, surfaces refusals, and falls back to read-only with Use alone", async () => {
	const summaryCell = standInValue(SAMPLE_SUMMARY);
	const configCell = standInValue(SAMPLE_CONFIG);
	let stagedKeys = 0;
	let lastConnectionKeyHandle: string | undefined;

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: endpointA, kind: EndpointKind.name, name: "Homelab Portainer", ticks: ["use", "edit"] }],
			},
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
				{
					serve: (host) => {
						host.serve(
							PortainerDraft,
							() => ({
								stageKey: async () => {
									stagedKeys += 1;
									return { keyHandle: "0123456789abcdef0123456789abcdef", keyHint: "ptr_••••5555" };
								},
								dropKey: async () => ({ dropped: true }),
								testDraft: async () => ({
									ok: true,
									checkedAt: Date.now(),
									latencyMs: 11,
									portainerVersion: "2.27.6",
									environmentCount: 2,
									onlineEnvironmentCount: 2,
									stackCount: 1,
									containerCount: 3,
									error: null,
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
				standIn(EndpointKind, ({ self }) => ({
					summary: () => summaryCell.watch(self),
					config: () => configCell.watch(self),
					overview: async () => makeOverview(1),
					workflow: async () => ({ workflow: "endpoint.list" as const, summary: "ok", result: [] }),
					request: async () => ({
						mode: "single" as const,
						ok: true as const,
						response: { status: 200, method: "GET" as const, path: "/api/status", body: {} },
					}),
					setConnection: async ({ baseUrl, allowInsecureTls, keyHandle }) => {
						lastConnectionKeyHandle = keyHandle;
						const normalized = tryNormalizePortainerBaseUrl(baseUrl ?? configCell.value.baseUrl);
						if (!normalized) throw invalid("args", "Invalid Portainer URL.");
						if (normalized !== configCell.value.baseUrl && !keyHandle) {
							throw invalid("args", "Changing the Portainer API URL requires entering the API key again.");
						}
						const next = {
							...configCell.value,
							baseUrl: normalized,
							...(allowInsecureTls !== undefined ? { allowInsecureTls } : {}),
						};
						configCell.set(next);
						return next;
					},
					setApiKey: async () => {
						const next = {
							...configCell.value,
							keyConfigured: true,
							keyHint: "ptr_••••5555",
						};
						configCell.set(next);
						return next;
					},
					clearApiKey: async () => {
						const next = { ...configCell.value, keyConfigured: false, keyHint: null };
						configCell.set(next);
						return next;
					},
					setSafety: async ({ readOnly, allowDestructive }) => {
						const next = {
							...configCell.value,
							...(readOnly !== undefined ? { readOnly } : {}),
							...(allowDestructive !== undefined ? { allowDestructive } : {}),
						};
						configCell.set(next);
						return next;
					},
					testConnection: async () => ({
						ok: true,
						checkedAt: Date.now(),
						latencyMs: 13,
						portainerVersion: "2.27.6",
						environmentCount: 2,
						onlineEnvironmentCount: 2,
						stackCount: 1,
						containerCount: 3,
						error: null,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: "/",
		},
		context,
	);

	page.render(
		<div>
			<ThingPart part="Status" thing={endpointA} workspace={pi} />
			<ThingPart part="Settings" thing={endpointA} workspace={pi} />
		</div>,
	);

	await waitFor(() => {
		assert.equal(document.querySelector('[data-portainer-settings="editable"]') !== null, true);
		assert.equal(document.querySelector("[data-portainer-key-hint]")?.textContent, "ptr_••••9988");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-portainer-test-connection] button")!);
	await waitFor(() => {
		assert.match(
			document.querySelector('[data-portainer-settings-notice="ok"]')?.textContent ?? "",
			/Portainer 2\.27\.6/,
		);
	});

	const { screen, user } = page;
	const urlField = screen.getByRole<HTMLInputElement>("textbox", { name: "Host or API URL" });
	const secretField = screen.getByLabelText<HTMLInputElement>("API key");
	const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save connection" });
	const replace = screen.getByRole<HTMLButtonElement>("button", { name: "Replace API key" });
	assert.equal(urlField.autocomplete, "off");
	assert.equal(secretField.autocomplete, "off");
	assert.equal(secretField.type, "password");
	assert.equal(secretField.value, "");
	assert.equal(replace.disabled, true);

	// The text field permits host shorthand and leaves malformed URLs to the existing settings error path.
	fireEvent.change(urlField, { target: { value: "https://[" } });
	assert.ok(!screen.queryByText(SAMPLE_CONFIG.baseUrl));
	await user.click(save);
	await waitFor(() => assert.match(screen.getByRole("alert").textContent ?? "", /Invalid Portainer URL/));
	assert.equal(urlField.value, "https://[");
	assert.equal(configCell.value.baseUrl, SAMPLE_CONFIG.baseUrl);

	fireEvent.change(urlField, { target: { value: "portainer.lan" } });
	assert.ok(screen.getByText(SAMPLE_CONFIG.baseUrl));
	await user.click(screen.getByRole("checkbox", { name: "Allow self-signed TLS" }));
	urlField.focus();
	await user.keyboard("{Enter}");
	await screen.findByText("Connection settings saved.");
	assert.equal(configCell.value.allowInsecureTls, true);
	assert.equal(configCell.value.keyHint, SAMPLE_CONFIG.keyHint);
	assert.equal(lastConnectionKeyHandle, undefined);
	assert.equal(stagedKeys, 0);

	await user.click(screen.getByText("API key", { selector: "label" }));
	assert.ok(document.activeElement === secretField);
	await user.keyboard("ptr_fixture_new_5555");
	await user.click(replace);
	await screen.findByText("API key sealed in pi.secrets.");
	assert.equal(secretField.value, "");
	assert.equal(document.querySelector("[data-portainer-key-hint]")?.textContent, "ptr_••••5555");
	assert.equal(stagedKeys, 1);

	fireEvent.change(urlField, { target: { value: "https://other.example:9443/api" } });
	await screen.findByText(/so saved credentials are never sent to another destination/);
	await user.click(save);
	await waitFor(() => {
		assert.match(screen.getByRole("alert").textContent ?? "", /requires entering the API key again/);
	});
	assert.equal(urlField.value, "https://other.example:9443/api");
	assert.equal(configCell.value.baseUrl, SAMPLE_CONFIG.baseUrl);
	assert.equal(lastConnectionKeyHandle, undefined);
	assert.equal(stagedKeys, 1);

	page.behavior.setTicks(endpointA, ["use"]);
	await waitFor(() => {
		assert.equal(document.querySelector('[data-portainer-settings="readonly"]') !== null, true);
		assert.equal(document.querySelector('[data-portainer-input="settings-secret"]') === null, true);
		assert.equal(document.querySelector("[data-portainer-test-connection]") === null, true);
	});
	assert.deepEqual(page.errors, []);
});

it("validates Endpoint Make fields, tests the staged key, and wires Your preferences -> Portainer", async () => {
	let latestMakeState: MakeState<PortainerEndpointInput> | undefined;
	const firstProbe = Promise.withResolvers<void>();
	const testTlsChoices: boolean[] = [];

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: endpointA, kind: EndpointKind.name, name: "Homelab Portainer", ticks: ["use", "edit"] }],
			},
			preferences: [
				[PortainerPanePreference, true],
				[PortainerDefaultFilterPreference, "all"],
				[PortainerRefreshMinutesPreference, 5],
				[PortainerRefreshScalePreference, "hour"],
			],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
					},
				},
				{
					serve: (host) => {
						host.serve(
							PortainerDraft,
							() => ({
								stageKey: async () => ({
									keyHandle: "abcdef0123456789abcdef0123456789",
									keyHint: "ptr_••••1234",
								}),
								dropKey: async () => ({ dropped: true }),
								testDraft: async ({ allowInsecureTls }) => {
									const ok = testTlsChoices.length > 0;
									testTlsChoices.push(allowInsecureTls ?? false);
									if (!ok) await firstProbe.promise;
									return {
										ok,
										checkedAt: Date.now(),
										latencyMs: 7,
										portainerVersion: ok ? "2.27.6" : null,
										environmentCount: 0,
										onlineEnvironmentCount: 0,
										stackCount: ok ? 1 : 0,
										containerCount: ok ? 3 : 0,
										error: ok ? null : "ECONNREFUSED",
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: "/?modal=pi.chrome.me/portainer",
		},
		context,
	);

	page.render(
		<PortainerEndpointMake
			blocked={false}
			onState={(st) => {
				latestMakeState = st;
			}}
			workspace={pi}
		/>,
	);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-make]") !== null, true);
		assert.equal(latestMakeState?.kind, "missing");
	});

	const { screen, user } = page;
	const urlField = screen.getByRole<HTMLInputElement>("textbox", { name: "Host or API URL" });
	const secretField = screen.getByLabelText<HTMLInputElement>("API key");
	const test = screen.getByRole<HTMLButtonElement>("button", { name: "Test connection" });
	const missingLine = () => (latestMakeState?.kind === "missing" ? latestMakeState.line : undefined);
	const fixtureKey = "ptr_fixture_make_1234";
	assert.equal(urlField.autocomplete, "off");
	assert.equal(secretField.autocomplete, "off");
	assert.equal(secretField.type, "password");
	assert.equal(secretField.value, "");

	fireEvent.change(urlField, { target: { value: "portainer.lan" } });
	assert.ok(screen.getByText(SAMPLE_CONFIG.baseUrl));
	await waitFor(() => assert.equal(missingLine(), "Enter the Portainer API key, then test the connection."));
	assert.equal(test.disabled, true);

	fireEvent.change(secretField, { target: { value: fixtureKey } });
	fireEvent.change(urlField, { target: { value: "https://[" } });
	await waitFor(() => assert.equal(missingLine(), "Enter a Portainer host or API URL."));
	assert.equal(test.disabled, true);
	assert.ok(!screen.queryByText(SAMPLE_CONFIG.baseUrl));
	assert.deepEqual(testTlsChoices, []);

	fireEvent.change(urlField, { target: { value: "portainer.lan" } });
	try {
		await user.click(test);
		await screen.findByRole("button", { name: "Testing…" });
		assert.equal(urlField.disabled, true);
		assert.equal(secretField.disabled, true);
		await waitFor(() => assert.equal(latestMakeState?.kind, "waiting"));
	} finally {
		firstProbe.resolve();
	}
	await screen.findByText(/Connection test failed — ECONNREFUSED/);
	await waitFor(() => assert.equal(latestMakeState?.kind, "missing"));
	await user.click(screen.getByRole("button", { name: "Save anyway" }));
	await waitFor(() => {
		assert.equal(latestMakeState?.kind, "ready");
		if (latestMakeState?.kind === "ready") {
			const { input } = latestMakeState;
			assert.equal(input.baseUrl, "https://portainer.lan:9443/api");
			assert.equal(input.allowInsecureTls, false);
			assert.equal(input.readOnly, true);
			assert.equal(input.allowDestructive, false);
			assert.equal(input.keyHandle, "abcdef0123456789abcdef0123456789");
			assert.equal(JSON.stringify(input).includes(fixtureKey), false);
		}
	});

	// Changing TLS policy invalidates the accepted draft; retesting makes it ready again.
	await user.click(screen.getByRole("checkbox", { name: "Allow self-signed TLS" }));
	await waitFor(() => assert.equal(latestMakeState?.kind, "missing"));
	assert.ok(!screen.queryByText(/Connection test failed/));
	await user.click(test);
	await screen.findByText(/Connected .*Portainer 2\.27\.6/);
	assert.ok(screen.getByText(/key works, but Portainer returned no Docker environments/));
	await waitFor(() => assert.ok(latestMakeState?.kind === "ready" && latestMakeState.input.allowInsecureTls === true));
	assert.deepEqual(testTlsChoices, [false, true]);

	page.render(<PreferencesProbe />);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-preferences]") !== null, true);
		assert.equal(document.querySelector("[data-portainer-opens]")?.getAttribute("data-portainer-opens"), "menu");
		assert.match(document.querySelector("[data-portainer-global-endpoints]")?.textContent ?? "", /Homelab Portainer/);
	});

	const minutes = await screen.findByRole<HTMLInputElement>("spinbutton", {
		name: "Refresh minutes per hour of scale",
	});
	assert.equal(minutes.value, "5");
	assert.equal(minutes.step, "1");
	fireEvent.change(minutes, { target: { value: "0" } });
	fireEvent.blur(minutes);
	assert.ok(screen.getByText("Enter a whole number from 1 to 60."));
	fireEvent.change(minutes, { target: { value: "7" } });
	minutes.focus();
	await user.keyboard("{Enter}");
	await waitFor(() => assert.equal(minutes.value, "7"));
	assert.equal(minutes.hasAttribute("readonly"), false);
	assert.ok(screen.getByRole("combobox", { name: /Refresh scale/ }));
	await page.user.click(document.querySelector<HTMLElement>('[data-portainer-pref-filter="standalone"]')!);
	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-portainer-filter-pick]")?.getAttribute("data-portainer-filter-pick"),
			"standalone",
		);
	});

	await page.user.click(document.querySelector<HTMLElement>("[data-portainer-pane-checkbox]")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-opens]")?.getAttribute("data-portainer-opens"), "open");
	});
	assert.deepEqual(page.errors, []);
});
