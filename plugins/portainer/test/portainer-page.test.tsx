// roam-test: server shared/test/scheme.node.ts
// Portainer dashboard and settings in Chromium, with no Portainer API or worker.
// catalogue-test: preferences

import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid, QUERY_MAX } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import {
	type MakeState,
	PageView,
	ThingPart,
	useHeld,
	useHostedRoute,
	usePageView,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { detachedSharing, resourceSharing } from "../../../shared/resource-dashboard/test/reference.ts";
import { fixturePage, standIn, standInValue } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	EMPTY_PORTAINER_HEALTH_STATUS,
	EndpointKind,
	EndpointView,
	PortainerDashboardPreference,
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
	// The real view scrolls inside the shell's sized flex column.
	return (
		<main style={{ display: "flex", flexDirection: "column", height: "100dvh", minHeight: 0 }}>
			<PageView current page={usePageView()} />
		</main>
	);
}

function StandalonePortainerPane() {
	const route = useHostedRoute(portainerPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ display: "flex", flexDirection: "column", width: "min(100%, 460px)", height: "640px" }}>
			<PortainerSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Root = useRegistry(PageRoot);
	const minutes = useHeld(MyPreferences, { key: PortainerRefreshMinutesPreference.name }, ["current"]);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.portainer.pane");
	return (
		<>
			<span data-portainer-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span
				data-saved-refresh-minutes={minutes.kind === "ready" ? String(minutes.held.data.current.value) : undefined}
				hidden
			/>
			<span data-portainer-icon-probe="">
				<PortainerIcon size={16} />
			</span>
			{Root === undefined ? null : <Root />}
		</>
	);
}

it("scopes host cards, independent filters and one container stats panel to the selected Docker environment", async (t) => {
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
	const detached = detachedSharing(pi, "portainer");
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{ thing: endpointA, kind: EndpointKind.name, name: "Lab Portainer", ticks: ["use"] },
					{ thing: endpointB, kind: EndpointKind.name, name: longEndpoint, ticks: ["use"] },
				],
				children: [
					{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" },
					...detached.children,
				],
			},
			preferences: [
				[PortainerPanePreference, true],
				[PortainerDefaultFilterPreference, "all"],
			],
			serve: [
				sharing.worker,
				...detached.serve,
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
					connectionStamp: () => constant(null),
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
									networks: { eth0: { rx_bytes: 256, tx_bytes: 2 * 1024 ** 3 } },
									blkio_stats: {
										io_service_bytes_recursive: [
											{ op: "Read", value: 4096 },
											{ op: "Write", value: 3 * 1024 ** 2 },
										],
									},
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
	t.after(() => page.close(context));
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
	assert.ok(screen.getByText("34.36 GB RAM"));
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
	const expand = await screen.findByRole("button", { name: "Expand Compose stacks" });
	await user.mouse.move({ x: 0, y: 0 });
	await user.hover(expand);
	assert.equal((await screen.findByRole("tooltip")).textContent, "Expand Compose stacks");
	await user.click(expand);
	assert.equal((await screen.findByRole<HTMLInputElement>("searchbox", { name: "Filter stacks…" })).value, "missing");
	await user.click(screen.getByRole("button", { name: "Clear stack search" }));
	await user.type(disk, "volumes");
	assert.equal(document.querySelectorAll("[data-portainer-disk-category]").length, 1);
	assert.ok(screen.getByText("6 GiB"));
	assert.equal(hosts.value, "staging online");
	await user.click(screen.getByRole("button", { name: "Clear host search" }));

	await user.click(screen.getByRole("button", { name: "Show details for restic-prune" }));
	assert.ok(screen.getByText("Stats are available for running containers."));
	assert.equal(statsRequests.length, 0);
	const open = screen.getByRole("button", { name: "Show details for uptime-kuma" });
	open.focus();
	await user.keyboard("{Enter}");
	await screen.findByText("268.44 MB");
	const liveStats = within(document.querySelector("[data-portainer-stats]") as HTMLElement);
	for (const value of ["Limit 1.07 GB", "256 B", "2 GiB", "4 KiB", "3 MiB", "Cumulative since container start"])
		assert.ok(liveStats.getByText(value));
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
	await screen.findByText("268.44 MB");
	const previousStatsRequests = statsRequests.length;
	const refresh = screen.getByRole("button", { name: "Refresh" });
	refuseOverview = true;
	await user.click(refresh);
	await screen.findByText("Refresh failed");
	assert.equal(search.value, "kuma");
	assert.ok(screen.getByText("268.44 MB"));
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
		assert.ok(!screen.queryByText("268.44 MB"));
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

	await detached.check(
		page,
		'[data-portainer-env="1"]',
		"Portainer",
		`Portainer endpoint: ${endpointA}`,
		"Docker host #1: local",
	);

	environments = [];
	await user.click(refresh);
	await screen.findByText("No Docker environments reported by Portainer.");
	assert.ok(!screen.queryByRole("heading", { name: /Disk usage/ }));
	assert.ok(!screen.queryByRole("combobox", { name: envName }));
	environments = [local, nas];

	page.behavior.setTicks(endpointA, ["use", "edit"]);
	await checkPaneChrome(page, refresh.closest("header")!, [
		refresh,
		await screen.findByRole("button", { name: "Open Portainer settings" }),
	]);

	// Switch inherited endpoints without losing focus when the dashboard remounts.
	page.render(<StandalonePortainerPane />);
	const endpointName = "Portainer endpoint";
	const endpointTrigger = await page.screen.findByRole("combobox", { name: endpointName });
	await page.user.click(endpointTrigger);
	await page.user.click(await page.screen.findByRole("option", { name: "Lab Portainer" }));
	await page.screen.findByText("portainer.lan:9443");
	const paneRefresh = screen.getByRole("button", { name: "Refresh" });
	await checkPaneChrome(page, paneRefresh.closest("header")!, [
		screen.getByRole("button", { name: "Send to Agent" }),
		paneRefresh,
		screen.getByRole("button", { name: "Open Portainer settings" }),
	]);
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
	assert.ok(!document.querySelector("[data-portainer-pane=empty] header")?.textContent?.trim());
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent/ }));
	assert.deepEqual(page.errors, []);
});

it("renders editable EndpointSettings with Edit tick, surfaces refusals, and falls back to read-only with Use alone", async (t) => {
	const summaryCell = standInValue(SAMPLE_SUMMARY);
	const configCell = standInValue({ ...SAMPLE_CONFIG, connectionStamp: null as string | null });
	let stagedKeys = 0;
	let lastConnectionKeyHandle: string | undefined;

	const page = await fixturePage(
		{
			as: { person: ids.person("connection-editor"), name: "Fixture editor", owner: true },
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
					connectionStamp: () => constant(null),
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
						environmentCount: 0,
						onlineEnvironmentCount: 0,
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
	t.after(() => page.close(context));

	page.render(
		<div>
			<ThingPart part="Status" thing={endpointA} workspace={page.pi} />
			<ThingPart part="Settings" thing={endpointA} workspace={page.pi} />
		</div>,
	);

	await waitFor(() => {
		assert.equal(document.querySelector('[data-portainer-settings="editable"]') !== null, true);
		assert.equal(document.querySelector("[data-portainer-key-hint]")?.textContent, "ptr_••••9988");
	});

	assert.equal(page.screen.queryByRole("button", { name: "Test connection" }), null);
	assert.equal(page.screen.queryByRole("checkbox", { name: /certificate|self-signed/i }), null);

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
	urlField.focus();
	await user.keyboard("{Enter}");
	await screen.findByText("Connection settings saved.");
	assert.equal(configCell.value.allowInsecureTls, SAMPLE_CONFIG.allowInsecureTls);
	assert.equal(
		"allowInsecureTls" in (page.log.calls.findLast(({ method }) => method === "setConnection")?.args as object),
		false,
	);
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
		assert.equal(screen.queryByRole("button", { name: "Connection preferences" }), null);
	});
	page.behavior.setTicks(endpointA, ["use", "edit"]);
	const connection = await screen.findByRole<HTMLButtonElement>("button", { name: "Connection preferences" });
	await waitFor(() => assert.equal(connection.disabled, false));
	await user.click(connection);
	await waitFor(() => assert.ok(location.search.includes("/connection/")));
	page.render(<PreferencesProbe />);
	const check = await screen.findByRole("checkbox", { name: "Skip certificate verification" });
	assert.ok(screen.getByText("Use only on trusted local networks."));
	assert.equal(screen.getAllByText("Changes apply to everyone using this saved connection.").length, 1);
	assert.ok(screen.getByText(SAMPLE_CONFIG.baseUrl));
	assert.equal(page.log.calls.filter(({ method }) => method === "testConnection").length, 0);
	check.focus();
	await page.behavior.setViewport(DESKTOP, "dark");
	assert.equal(document.activeElement === check, true);
	await user.keyboard(" ");
	await waitFor(() => assert.equal(check.getAttribute("aria-checked"), String(!SAMPLE_CONFIG.allowInsecureTls)));
	const testSaved = async () => user.click(await screen.findByRole("button", { name: "Test connection" }));
	await testSaved();
	await screen.findByText(/Portainer 2\.27\.6/);
	assert.ok(screen.getByText(/key works, but Portainer returned no Docker environments/));
	configCell.set({
		...configCell.value,
		baseUrl: "http://saved.lan/api",
		connectionStamp: "11111111-2222-4333-8444-555555555555",
	});
	await screen.findByText("HTTP sends credentials without encryption.");
	assert.equal(screen.queryByRole("checkbox", { name: "Skip certificate verification" }), null);
	assert.equal(screen.queryByText(/Portainer 2\.27\.6/), null);
	await testSaved();
	await screen.findByText(/Portainer 2\.27\.6/);
	const tested = page.log.calls.filter(({ method }) => method === "testConnection");
	assert.deepEqual(
		tested.map((call) => call.args),
		[
			{ match: { scope: page.pi, stamp: null } },
			{ match: { scope: page.pi, stamp: "11111111-2222-4333-8444-555555555555" } },
		],
	);
	assert.deepEqual(page.errors, []);
});

it(
	"binds inherited Connections to their home and discards a late probe on target switch",
	{ timeout: 35_000 },
	async (t) => {
		const late = Promise.withResolvers<void>();
		const stamp = "aaaaaaaa-1111-4111-8111-111111111111";
		const noChange = async () => assert.fail("Browsing preferences must not write");
		const page = await fixturePage(
			{
				as: { person: ids.person("owner"), name: "Fixture owner", owner: true },
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Fixture root",
					things: [
						{ thing: endpointA, kind: EndpointKind.name, name: "Inherited endpoint", ticks: ["use", "edit"] },
					],
					children: [
						{
							workspace: testSession,
							kind: ids.kind("pi.sessions.session"),
							name: "Fixture session",
							things: [
								{ thing: endpointB, kind: EndpointKind.name, name: "Local endpoint", ticks: ["use", "edit"] },
							],
						},
					],
				},
				serve: [
					standIn(EndpointKind, ({ thing }) => ({
						connectionStamp: () => constant(stamp),
						summary: () => constant(SAMPLE_SUMMARY),
						config: () =>
							constant({
								...SAMPLE_CONFIG,
								baseUrl: thing === endpointA ? "https://inherited.example.test/api" : "http://saved.lan/api",
								connectionStamp: stamp,
							}),
						overview: noChange,
						workflow: noChange,
						request: noChange,
						setConnection: noChange,
						setApiKey: noChange,
						clearApiKey: noChange,
						setSafety: noChange,
						testConnection: async ({ match }) => {
							assert.deepEqual(match, { scope: testSession, stamp });
							if (thing === endpointA) await late.promise;
							return {
								ok: false,
								checkedAt: Date.now(),
								latencyMs: 1,
								portainerVersion: null,
								environmentCount: 0,
								onlineEnvironmentCount: 0,
								stackCount: 0,
								containerCount: 0,
								error: thing === endpointA ? "Late inherited reply" : "Local endpoint refused the fixture key",
							};
						},
					})),
				],
				builtIns: [...BUILT_INS],
				facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
				address: `/w/${pi}/${testSession}?modal=pi.chrome.me/portainer`,
			},
			context,
		);
		t.after(async () => {
			late.resolve();
			await page.close(context);
		});
		page.render(<PreferencesProbe />);
		const { screen, user } = page;
		const picker = await screen.findByRole("combobox", { name: "Connections" });
		const pick = async (label: RegExp) => {
			await user.click(picker);
			await user.click(await screen.findByRole("option", { name: label }));
		};
		const calls = () => page.log.calls.filter(({ method }) => method === "testConnection");
		assert.equal(screen.queryByRole("button", { name: "Test connection" }), null);
		await pick(/^Inherited endpoint · Fixture root$/);
		await screen.findByText("https://inherited.example.test/api");
		assert.equal(screen.getAllByText("Changes apply to everyone using this saved connection.").length, 1);
		assert.deepEqual(calls(), []);
		const probe = async () => user.click(await screen.findByRole("button", { name: "Test connection" }));
		await probe();
		await waitFor(() => assert.equal(calls().length, 1));
		assert.deepEqual(calls()[0]?.params, { workspace: pi, thing: endpointA });
		await pick(/Local endpoint/);
		await screen.findByText("HTTP sends credentials without encryption.");
		late.resolve();
		assert.equal(calls().length, 1, "switching did not probe the other target");
		await probe();
		await screen.findByText(/Local endpoint refused the fixture key/);
		assert.deepEqual(calls()[1]?.params, { workspace: testSession, thing: endpointB });
		assert.equal(screen.queryByText(/Late inherited reply/), null);
		page.behavior.setTicks(endpointB, []);
		await screen.findByText(/This saved connection is unavailable here/);
		assert.equal(screen.queryByRole("button", { name: "Test connection" }), null);
		assert.equal(screen.queryByText("https://inherited.example.test/api"), null);
		await pick(/^Inherited endpoint · Fixture root$/);
		await screen.findByRole("checkbox", { name: "Skip certificate verification" });
		page.behavior.setTicks(endpointA, ["use"]);
		await screen.findByText(/Edit access in the connection’s home workspace is required/);
		assert.equal(screen.queryByRole("button", { name: "Test connection" }), null);
		assert.equal(calls().length, 2);
		assert.deepEqual(page.errors, []);
	},
);

it("validates Endpoint Make fields, stages the key without a probe, and wires Your preferences -> Portainer", async (t) => {
	let latestMakeState: MakeState<PortainerEndpointInput> | undefined;
	const firstStage = Promise.withResolvers<void>();
	let stages = 0;
	let drops = 0;

	const page = await fixturePage(
		{
			as: { person: ids.person("owner"), name: "Owner", owner: true },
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
								stageKey: async () => {
									stages++;
									await firstStage.promise;
									return { keyHandle: "abcdef0123456789abcdef0123456789", keyHint: "ptr_••••1234" };
								},
								dropKey: async () => {
									drops++;
									return { dropped: true };
								},
								testDraft: async () => assert.fail("New must not probe"),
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
	t.after(async () => {
		firstStage.resolve();
		await page.close(context);
	});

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
	const test = screen.getByRole<HTMLButtonElement>("button", { name: "Stage API key" });
	const missingLine = () => (latestMakeState?.kind === "missing" ? latestMakeState.line : undefined);
	const fixtureKey = "ptr_fixture_make_1234";
	assert.equal(urlField.autocomplete, "off");
	assert.equal(secretField.autocomplete, "off");
	assert.equal(secretField.type, "password");
	assert.equal(secretField.value, "");

	fireEvent.change(urlField, { target: { value: "portainer.lan" } });
	assert.ok(screen.getByText(SAMPLE_CONFIG.baseUrl));
	await waitFor(() => assert.equal(missingLine(), "Enter the Portainer API key, then stage it."));
	assert.equal(test.disabled, true);

	fireEvent.change(secretField, { target: { value: fixtureKey } });
	fireEvent.change(urlField, { target: { value: "https://[" } });
	await waitFor(() => assert.equal(missingLine(), "Enter a Portainer host or API URL."));
	assert.equal(test.disabled, true);
	assert.ok(!screen.queryByText(SAMPLE_CONFIG.baseUrl));
	assert.equal(stages, 0);
	assert.equal(screen.queryByRole("button", { name: "Test connection" }), null);
	assert.equal(screen.queryByRole("checkbox", { name: /certificate|self-signed/i }), null);

	fireEvent.change(urlField, { target: { value: "portainer.lan" } });
	try {
		await user.click(test);
		await waitFor(() => assert.equal(latestMakeState?.kind, "waiting"));
		assert.equal(urlField.disabled, true);
		assert.equal(secretField.disabled, true);
	} finally {
		firstStage.resolve();
	}
	const assertStaged = async (baseUrl: string) => {
		await waitFor(() => assert.equal(latestMakeState?.kind, "ready"));
		if (latestMakeState?.kind !== "ready") assert.fail();
		const { input } = latestMakeState;
		assert.equal(input.baseUrl, baseUrl);
		assert.equal(input.keyHandle, "abcdef0123456789abcdef0123456789");
		assert.equal("allowInsecureTls" in input, false);
		assert.equal(input.readOnly, true);
		assert.equal(input.allowDestructive, false);
		assert.equal(JSON.stringify(input).includes(fixtureKey), false);
		assert.equal(secretField.value, "");
	};
	await assertStaged(SAMPLE_CONFIG.baseUrl);
	fireEvent.change(urlField, { target: { value: "http://portainer.lan:9000/api" } });
	await waitFor(() => assert.equal(drops, 1));
	assert.equal(latestMakeState?.kind, "missing");
	fireEvent.change(secretField, { target: { value: fixtureKey } });
	await user.click(test);
	await assertStaged("http://portainer.lan:9000/api");
	assert.equal(stages, 2);
	assert.equal(page.log.calls.filter(({ method }) => method === "testDraft").length, 0);

	page.render(<PreferencesProbe />);
	await waitFor(() => assert.equal(drops, 2));
	await waitFor(() => {
		assert.equal(document.querySelector("[data-portainer-preferences]") !== null, true);
		assert.equal(document.querySelector("[data-portainer-opens]")?.getAttribute("data-portainer-opens"), "menu");
		assert.match(document.querySelector("[data-portainer-global-endpoints]")?.textContent ?? "", /Homelab Portainer/);
		// The input renders the default before the preference connection can accept writes.
		assert.equal(
			document.querySelector("[data-saved-refresh-minutes]")?.getAttribute("data-saved-refresh-minutes"),
			"5",
		);
	});

	const minutes = await screen.findByRole<HTMLInputElement>("spinbutton", {
		name: "Refresh minutes per hour of scale",
	});
	assert.equal(minutes.value, "5");
	assert.equal(minutes.step, "1");
	await user.clear(minutes);
	await user.keyboard("0{Tab}");
	await screen.findByText("Enter a whole number from 1 to 60.");
	assert.equal((await page.readPreference(PortainerRefreshMinutesPreference)).value, 5);
	minutes.focus();
	assert.ok(document.activeElement === minutes);
	await user.keyboard("{Control>}a{/Control}7");
	assert.equal(minutes.value, "7");
	// Loading the page is not a barrier for preference writes. Observe both sides of the save.
	page.frames.gate('"value":7');
	try {
		await user.keyboard("{Enter}");
		await waitFor(
			() => {
				// The gate holds all subsequent calls, not just the preference write.
				assert.equal(page.frames.held()[0]?.kind, "call", "refresh write sent");
				assert.equal(minutes.readOnly, true, "refresh write pending");
			},
			{ timeout: 5000 },
		);
		assert.equal((await page.readPreference(PortainerRefreshMinutesPreference)).value, 5);
	} finally {
		page.frames.release();
	}
	await waitFor(async () => assert.equal((await page.readPreference(PortainerRefreshMinutesPreference)).value, 7));
	await waitFor(() => {
		assert.equal(minutes.value, "7");
		assert.equal(minutes.readOnly, false);
	});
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

it("stores personal Portainer pins and disclosures per endpoint and Docker environment", async (t) => {
	const summary = { ...SAMPLE_SUMMARY, readOnly: true, baseUrlHost: "redacted.example" };
	const environments = Array.from({ length: 8 }, (_, i) => ({
		...makeOverview().environments[0]!,
		id: i + 1,
		name: `docker-${i + 1}`,
	}));
	const shortId = "a123456789ab";
	const containers = Array.from({ length: 14 }, (_, i) => ({
		...makeOverview().containers[0]!,
		id: `${shortId}${i.toString(16).padStart(52, "0")}`,
		shortId,
		name: `service-${i + 1}`,
		state: i === 12 ? "exited" : "running",
	}));
	const unexpected = async () => {
		throw invalid("args", "Unexpected dashboard action");
	};
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{ thing: endpointB, kind: EndpointKind.name, name: "Peer endpoint", ticks: ["use"] },
					{ thing: endpointA, kind: EndpointKind.name, name: "Primary endpoint", ticks: ["use"] },
				],
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" }],
			},
			serve: [
				standIn(EndpointKind, () => ({
					connectionStamp: () => constant(null),
					summary: () => constant(summary),
					config: () => constant(SAMPLE_CONFIG),
					workflow: unexpected,
					request: unexpected,
					setConnection: unexpected,
					setSafety: unexpected,
					testConnection: unexpected,
					setApiKey: unexpected,
					clearApiKey: unexpected,

					overview: async ({ environmentId = 1 }) => ({
						...makeOverview(environmentId),
						summary,
						environments,
						containers,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
		},
		context,
	);
	t.after(() => page.close(context));
	const { screen, user } = page;
	const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
	const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
	const choose = async (selector: string, name: string) => {
		const combo = within(document.querySelector<HTMLElement>(selector)!).getByRole("combobox");
		if (combo.textContent !== name) {
			await user.click(combo);
			await user.click(await screen.findByRole("option", { name }));
		}
	};
	const endpoint = (name: string) => choose("[data-portainer-endpoint-switcher]", name);
	const env = (id: number) => choose("[data-portainer-env-picker]", `docker-${id} (#${id})`);
	const order = (kind: "env" | "container") =>
		[...document.querySelectorAll(`[data-portainer-${kind}]`)].map((card) =>
			card.getAttribute(`data-portainer-${kind}`),
		);
	const ready = (name: string) => waitFor(() => assert.notEqual(button(name).getAttribute("aria-disabled"), "true"));
	const saved = () => page.readPreference(PortainerDashboardPreference);
	const isActive = (name: string) => waitFor(() => assert.equal(document.activeElement === button(name), true));
	page.render(<StandalonePortainerPane />);
	await screen.findByText("Read-only");
	await endpoint("Primary endpoint");
	await ready("Collapse Docker hosts");
	await press("Next page: Docker hosts");
	assert.deepEqual(order("env"), ["7", "8"]);
	button("Pin docker-7 #7").focus();
	await user.keyboard("{Enter}");
	await isActive("Unpin docker-7 #7");
	assert.deepEqual(order("env"), ["7", "1", "2", "3", "4", "5"]);
	assert.equal(button("View host docker-1").getAttribute("aria-pressed"), "true");
	assert.equal(button("View host docker-7").getAttribute("aria-pressed"), "false");
	await user.type(screen.getByRole("searchbox", { name: "Filter hosts…" }), "docker-4");
	assert.deepEqual(order("env"), ["4"]);

	await press("Next page: Containers");
	button(`Pin service-13 #${shortId}`).focus();
	await user.keyboard("{Enter}");
	await isActive(`Unpin service-13 #${shortId}`);
	assert.deepEqual(order("container").slice(0, 3), ["service-13", "service-1", "service-2"]);
	const filter = (choice: string) =>
		user.click(document.querySelector<HTMLElement>(`[data-portainer-filter="${choice}"]`)!);
	const latePin = page.calls.holdAnswer(MyPreferences, "set");
	const hostSearch = screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter hosts…" });
	try {
		button(`Pin service-2 #${shortId}`).focus();
		await user.keyboard("{Enter}");
		await latePin.answered;
		await filter("running");
		await waitFor(() => assert.equal(order("container").includes("service-13"), false));
		await press("Next page: Containers");
		assert.deepEqual(order("container"), ["service-14"]);
		hostSearch.focus();
	} finally {
		latePin.release();
	}
	await ready(`Pin service-14 #${shortId}`);
	assert.deepEqual(order("container"), ["service-14"], "the newer filter and page survive the pin reply");
	assert.equal(document.activeElement === hostSearch, true);
	assert.equal(hostSearch.value, "docker-4");
	await press("Previous page: Containers");
	await ready(`Unpin service-2 #${shortId}`);
	assert.ok(button(`Pin service-1 #${shortId}`));
	assert.deepEqual(order("container").slice(0, 2), ["service-2", "service-1"]);
	assert.equal(order("container").includes("service-13"), false);
	await filter("all");
	await ready(`Unpin service-13 #${shortId}`);
	button(`Unpin service-13 #${shortId}`).focus();
	await user.keyboard("{Enter}");
	await isActive("Collapse Containers");
	assert.equal(order("container").includes("service-13"), false);

	await ready("Collapse Compose stacks");
	const delayed = page.calls.hold(MyPreferences, "set");
	try {
		await press("Collapse Compose stacks");
		await delayed.made;
		await waitFor(() => assert.equal(button("Collapse Disk usage").getAttribute("aria-disabled"), "true"));
		page.render(null);
		await waitFor(() => assert.equal(screen.queryAllByRole("button", { name: "Collapse Disk usage" }).length, 0));
		page.render(<StandalonePortainerPane />);
		await screen.findByText("Read-only");
		await endpoint("Primary endpoint");
		assert.equal(
			(await screen.findByRole("button", { name: "Collapse Disk usage" })).getAttribute("aria-disabled"),
			"true",
		);
		button("Collapse Disk usage").click();
	} finally {
		delayed.release();
	}
	await ready("Expand Compose stacks");
	page.calls.refuse(MyPreferences, "set", invalid("args", "Personal save refused"));
	const beforeRefusal = await saved();
	await press("Collapse Disk usage");
	await screen.findByText("Personal save refused");
	assert.deepEqual(await saved(), beforeRefusal);
	assert.equal(button("Collapse Disk usage").getAttribute("aria-expanded"), "true");
	for (const section of ["Docker hosts", "Containers", "Disk usage"]) {
		await ready(`Collapse ${section}`);
		await press(`Collapse ${section}`);
		await ready(`Expand ${section}`);
	}
	await env(2);
	await ready("Collapse Containers");
	assert.ok(button("Collapse Compose stacks"));
	assert.ok(button("Collapse Disk usage"));
	assert.equal(order("container")[0], "service-1");
	assert.ok(button(`Pin service-2 #${shortId}`));
	assert.ok(button("Expand Docker hosts"));
	await env(1);
	await ready("Expand Containers");
	assert.ok(button("Expand Compose stacks"));
	assert.ok(button("Expand Disk usage"));
	await endpoint("Peer endpoint");
	await ready("Pin docker-1 #1");
	assert.ok(button("Collapse Containers"));
	assert.equal(order("container")[0], "service-1");
	await endpoint("Primary endpoint");
	await ready("Expand Containers");
	assert.deepEqual(await saved(), {
		version: 1,
		value: [
			{ thing: endpointA, environment: 1, section: "disk", collapsed: true, pins: [] },
			{ thing: endpointA, environment: 1, section: "containers", collapsed: true, pins: [containers[1]!.id] },
			{ thing: endpointA, environment: null, section: "hosts", collapsed: true, pins: ["7"] },
			{ thing: endpointA, environment: 1, section: "stacks", collapsed: true, pins: [] },
		],
	});
	await press("Expand Docker hosts");
	await ready("Unpin docker-7 #7");
	const pin = button("Unpin docker-7 #7");
	pin.focus();
	for (const viewport of [PHONE, DESKTOP]) {
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === pin, true);
			const pane = document.querySelector<HTMLElement>("[data-portainer-dashboard]")!;
			assert.ok(pane.scrollWidth <= pane.clientWidth + 1);
		}
	}
	const writeCount = () =>
		page.log.calls.filter(
			({ contract, method, params }) =>
				contract === MyPreferences.name && method === "set" && params.key === PortainerDashboardPreference.name,
		).length;
	const writes = writeCount();
	const beforeRevoke = await saved();
	page.behavior.setTicks(endpointB, []);
	page.behavior.setTicks(endpointA, []);
	await waitFor(() => assert.equal(document.querySelectorAll("[data-portainer-dashboard]").length, 0));
	assert.equal(
		screen.queryAllByRole("button", {
			name: /^(Pin|Unpin|Collapse|Expand) (docker|Docker hosts|Containers|Compose stacks|Disk usage)/,
		}).length,
		0,
	);
	pin.click();
	assert.equal(writeCount(), writes);
	assert.deepEqual(await saved(), beforeRevoke);
	page.behavior.setTicks(endpointA, ["use"]);
	await ready("Unpin docker-7 #7");
	assert.equal(order("env")[0], "7");
	assert.ok(button("Expand Containers"));
	assert.equal(writeCount(), writes);
	assert.deepEqual(
		page.log.calls.filter(({ contract, method }) => contract === EndpointKind.contract.name && method !== "overview"),
		[],
	);
	assert.deepEqual(page.errors, []);
});

it("reloads dashboard inventory for each connection change and clears stale data on failure", async (t) => {
	const current = standInValue<PortainerEndpointSummary>(SAMPLE_SUMMARY);
	const stamp = standInValue<string | null>(null);
	let reply = Promise.withResolvers<boolean>();
	let requests = 0;
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [{ thing: endpointA, kind: EndpointKind.name, name: "Lab Portainer", ticks: ["use"] }],
			},
			serve: [
				standIn(EndpointKind, ({ self }) => ({
					connectionStamp: () => stamp.watch(self),
					summary: () => current.watch(self),
					config: () => constant(SAMPLE_CONFIG),
					overview: async () => {
						const summary = current.value;
						requests++;
						if (!(await reply.promise)) throw invalid("args", "Fixture inventory unavailable");
						return { ...makeOverview(), summary };
					},
					workflow: async () => assert.fail("dashboard unexpectedly runs a workflow"),
					request: async () => assert.fail("dashboard unexpectedly runs a raw request"),
					setConnection: async () => assert.fail("dashboard unexpectedly edits a connection"),
					setApiKey: async () => assert.fail("dashboard unexpectedly sets a key"),
					clearApiKey: async () => assert.fail("dashboard unexpectedly clears a key"),
					setSafety: async () => assert.fail("dashboard unexpectedly edits safety"),
					testConnection: async () => assert.fail("dashboard unexpectedly tests a connection"),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.portainer", facet: portainerWeb }],
			address: `/w/${pi}/t/${endpointA}?view=${EndpointView}`,
		},
		context,
	);
	t.after(async () => {
		reply.resolve(false);
		await page.close(context);
	});
	page.render(<Page />);
	const { screen, user } = page;
	const hasSample = () => Boolean(screen.queryByText("gitea-web", { selector: "[data-portainer-container] strong" }));
	const status = () =>
		document.querySelector("[data-portainer-dashboard-summary] [data-state]")?.getAttribute("data-state");
	await waitFor(() => assert.equal(requests, 1));
	assert.equal(hasSample(), false, "a connected saved summary is not a fresh read");
	assert.notEqual(status(), "connected");
	reply.resolve(false);
	await screen.findByText("Refresh failed");
	assert.equal(hasSample(), false);
	assert.equal(status(), "error", "a failed fresh mount must not show connected");
	reply = Promise.withResolvers<boolean>();
	await user.click(screen.getByRole("button", { name: "Refresh" }));
	await waitFor(() => assert.equal(requests, 2));
	reply.resolve(true);
	await waitFor(() => assert.equal(hasSample(), true));
	current.set({ ...current.value, status: { ...current.value.status, state: "error" } });
	await waitFor(() => assert.equal(status(), "error"));
	assert.equal(hasSample(), true, "same-connection health errors mark but retain the previous sample");
	assert.equal(requests, 2, "a health change alone does not reload the dashboard");
	current.set({ ...current.value, status: SAMPLE_SUMMARY.status });
	await waitFor(() => assert.equal(status(), "connected"));
	const changes: ReadonlyArray<Partial<PortainerEndpointSummary> & { stamp?: string }> = [
		{ keyHint: "ptr_••••1234" },
		{ allowInsecureTls: true },
		{ baseUrlHost: "other-portainer.example" },
		{ stamp: "4cf9c336-33fd-4507-be88-d7ad9cc5ffe0" },
	];
	for (const [index, change] of changes.entries()) {
		reply = Promise.withResolvers<boolean>();
		const { stamp: nextStamp, ...summary } = change;
		if (nextStamp !== undefined) stamp.set(nextStamp);
		else current.set({ ...current.value, ...summary });
		await waitFor(() => assert.equal(requests, index + 3));
		assert.equal(hasSample(), false, `connection change clears cards before the read: ${JSON.stringify(change)}`);
		assert.notEqual(status(), "connected");
		reply.resolve(index !== changes.length - 1);
		if (index !== changes.length - 1) await waitFor(() => assert.equal(hasSample(), true));
	}
	await screen.findByText("Refresh failed");
	assert.equal(hasSample(), false);
	assert.equal(status(), "error");
	assert.deepEqual(page.errors, []);
});
