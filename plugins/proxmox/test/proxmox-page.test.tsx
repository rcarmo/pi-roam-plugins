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
	ClusterKind,
	ClusterView,
	EMPTY_PROXMOX_HEALTH_STATUS,
	extractProxmoxOrigin,
	type ProxmoxClusterConfig,
	type ProxmoxClusterInput,
	type ProxmoxClusterOverview,
	type ProxmoxClusterSummary,
	ProxmoxDefaultTimeframePreference,
	ProxmoxDraft,
	ProxmoxPanePreference,
	type ProxmoxWorkflowCall,
	type ProxmoxWorkflowResult,
	tryNormalizeProxmoxBaseUrl,
} from "../contract.ts";
import { proxmoxPaneRoute } from "../contract.web.ts";
import proxmoxWeb, { ProxmoxClusterMake, ProxmoxIcon, ProxmoxSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("proxmox-session");
const cluster = ids.thing("pve-main", ClusterKind);
const secondCluster = ids.thing("pve-lab", ClusterKind);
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

const SAMPLE_SUMMARY: ProxmoxClusterSummary = {
	baseUrlHost: "pve.lan:8006",
	tokenId: "root@pam!piroam",
	tokenConfigured: true,
	tokenHint: "root@pam!piroam · ••••9988",
	allowInsecureTls: true,
	readOnly: false,
	allowDestructive: true,
	status: {
		state: "connected",
		checkedAt: Date.now() - 3 * 60 * 60_000,
		pveVersion: "8.3.2",
		release: "8.3",
		clusterName: "homelab",
		quorum: true,
		nodeCount: 2,
		onlineNodeCount: 2,
		vmCount: 1,
		runningVmCount: 1,
		lxcCount: 1,
		runningLxcCount: 1,
		storageCount: 1,
		lastError: null,
	},
};

const SAMPLE_CONFIG: ProxmoxClusterConfig = {
	baseUrl: "https://pve.lan:8006/api2/json",
	origin: "https://pve.lan:8006",
	tokenId: "root@pam!piroam",
	tokenConfigured: true,
	tokenHint: "root@pam!piroam · ••••9988",
	allowInsecureTls: true,
	readOnly: false,
	allowDestructive: true,
};

const SAMPLE_OVERVIEW: ProxmoxClusterOverview = {
	summary: SAMPLE_SUMMARY,
	nodes: [
		{
			node: "pve1",
			status: "online",
			cpuRatio: 0.18,
			maxCpu: 16,
			memBytes: 12 * 1024 ** 3,
			maxMemBytes: 64 * 1024 ** 3,
			diskBytes: 40 * 1024 ** 3,
			maxDiskBytes: 512 * 1024 ** 3,
			uptimeSeconds: 172_800,
		},
		{
			node: "pve2",
			status: "online",
			cpuRatio: 0.02,
			maxCpu: 8,
			memBytes: 4 * 1024 ** 3,
			maxMemBytes: 16 * 1024 ** 3,
			diskBytes: 25 * 1024 ** 3,
			maxDiskBytes: 256 * 1024 ** 3,
			uptimeSeconds: 86_400,
		},
	],
	guests: [
		{
			vmid: 117,
			type: "qemu",
			name: "k3s-worker",
			node: "pve1",
			status: "running",
			template: false,
			tags: "prod;k3s",
			cpuRatio: 0.25,
			maxCpu: 4,
			memBytes: 2 * 1024 ** 3,
			maxMemBytes: 8 * 1024 ** 3,
			diskBytes: 16 * 1024 ** 3,
			maxDiskBytes: 64 * 1024 ** 3,
			uptimeSeconds: 86_400,
		},
		{
			vmid: 201,
			type: "lxc",
			name: "dns-cache",
			node: "pve1",
			status: "running",
			template: false,
			tags: "infra",
			cpuRatio: 0.03,
			maxCpu: 2,
			memBytes: 256 * 1024 ** 2,
			maxMemBytes: 1024 ** 3,
			diskBytes: 2 * 1024 ** 3,
			maxDiskBytes: 8 * 1024 ** 3,
			uptimeSeconds: 345_600,
		},
	],
	storages: [
		{
			id: "storage/pve1/local-zfs",
			storage: "local-zfs",
			node: "pve1",
			plugintype: "zfspool",
			status: "available",
			shared: false,
			content: "images,rootdir",
			diskBytes: 120 * 1024 ** 3,
			maxDiskBytes: 1024 ** 4,
		},
	],
};

function Page() {
	return <PageView current page={usePageView()} />;
}

function StandaloneProxmoxPane() {
	const route = useHostedRoute(proxmoxPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "460px", height: "640px" }}>
			<ProxmoxSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesProbe() {
	const Root = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.proxmox.pane");
	return (
		<>
			<span data-proxmox-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span data-proxmox-icon-probe="">
				<ProxmoxIcon size={16} />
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

it("filters resource cards independently, charts nodes and one guest, and switches inherited clusters", async () => {
	const summaryCell = standInValue<ProxmoxClusterSummary>({
		...SAMPLE_SUMMARY,
		status: { ...EMPTY_PROXMOX_HEALTH_STATUS, state: "unknown" },
	});
	const longHost = `${"a".repeat(63)}.${"b".repeat(63)}.test:8006`;
	const longClusterName = `lab-${"remote".repeat(17)}`;
	const secondSummary: ProxmoxClusterSummary = {
		...SAMPLE_SUMMARY,
		baseUrlHost: longHost,
		readOnly: true,
		allowDestructive: false,
		status: {
			...EMPTY_PROXMOX_HEALTH_STATUS,
			state: "connected",
			checkedAt: SAMPLE_SUMMARY.status.checkedAt,
			clusterName: longClusterName,
		},
	};
	const secondSummaryCell = standInValue(secondSummary);
	const configCell = standInValue(SAMPLE_CONFIG);
	const overviewReading = Promise.withResolvers<void>();
	const weekReading = Promise.withResolvers<void>();
	const metricCalls: ProxmoxWorkflowCall[] = [];
	let refuseHistory = false;
	let refuseOverview = false;
	const containerCalls: string[] = [];
	const longNode = `pve-${"remote-site-".repeat(10)}production`;
	const longCluster = `Lab PVE ${"remote site ".repeat(10)}production`;
	const [primary, remote] = SAMPLE_OVERVIEW.nodes;
	assert.ok(primary && remote);
	let nodes = [primary, { ...remote, node: longNode }, { ...remote, node: "pve-staging" }];
	const history = () => document.querySelector('[data-proxmox-node="pve1"]')?.textContent ?? "";
	const chart = (kind: string, metric: string) =>
		document.querySelector(`[data-proxmox-${kind}] [data-proxmox-series="${metric}"] svg path`);

	const sharing = resourceSharing(testSession, ROOT_CONVERSATION);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{ thing: cluster, kind: ClusterKind.name, name: "Homelab PVE", ticks: ["use"] },
					{ thing: secondCluster, kind: ClusterKind.name, name: longCluster, ticks: ["use"] },
				],
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" }],
			},
			preferences: [
				[ProxmoxPanePreference, true],
				[ProxmoxDefaultTimeframePreference, "day"],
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
				standIn(ClusterKind, ({ self, thing }) => ({
					summary: () => (thing === cluster ? summaryCell : secondSummaryCell).watch(self),
					config: () => configCell.watch(self),
					overview: async () => {
						await overviewReading.promise;
						if (refuseOverview) throw invalid("args", "Cluster unreachable");
						return thing === cluster
							? { ...SAMPLE_OVERVIEW, nodes }
							: { summary: secondSummary, nodes: [], guests: [], storages: [] };
					},
					workflow: async (call): Promise<ProxmoxWorkflowResult> => {
						assert.equal(thing, cluster);
						metricCalls.push(call);
						if (refuseHistory) throw invalid("args", "No RRD access");
						if (call.timeframe === "week") await weekReading.promise;
						return {
							workflow: call.workflow,
							node: call.node,
							summary: "ok",
							result: {
								source: "rrddata",
								scope: "node",
								timeframe: call.timeframe ?? "day",
								cf: "AVERAGE",
								metrics: ["cpu"],
								points:
									call.timeframe === "week"
										? [
												{ time: 1_700_000_000, cpu: 0.6 },
												{ time: 1_700_001_800, cpu: 0.8 },
											]
										: call.timeframe === "hour" || call.node === longNode
											? [{ time: 1_700_000_000, cpu: null }]
											: [
													{
														time: 1_700_000_000,
														cpu: 0.15,
														memused: 3,
														memtotal: 4,
														rootused: 2,
														roottotal: 5,
														iowait: 0.01,
														netin: 4096,
														netout: 256,
														mem: 4,
														maxmem: 8,
														diskread: 10,
														diskwrite: 12,
													},
													{ time: 1_700_001_800, cpu: null },
													{ time: 1_700_003_600, cpu: 0 },
													{ time: 1_700_005_400, cpu: 0.45 },
												],
							},
						};
					},
					request: async (call) => {
						assert.equal(call.method, "GET");
						containerCalls.push(call.path ?? "");
						return {
							mode: "single" as const,
							ok: true as const,
							response: {
								status: 200,
								method: "GET" as const,
								path: call.path!,
								body: { data: [{ time: 1_700_000_000, cpu: 0.03, mem: 1, maxmem: 4, diskread: 2048 }] },
							},
						};
					},
					setConnection: async () => configCell.value,
					setToken: async () => configCell.value,
					clearToken: async () => configCell.value,
					setSafety: async () => configCell.value,
					testConnection: async () => ({
						ok: true,
						checkedAt: Date.now(),
						latencyMs: 18,
						pveVersion: "8.3.2",
						release: "8.3",
						clusterName: "homelab",
						quorum: true,
						nodeCount: 1,
						guestCount: 2,
						error: null,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: `/w/${pi}/t/${cluster}?view=${ClusterView}`,
		},
		context,
	);
	page.render(<Page />);
	const { screen, user } = page;
	const metrics = () => {
		const grid = document.querySelector<HTMLElement>("[data-proxmox-kpis]");
		assert.ok(grid);
		return within(grid);
	};
	try {
		await screen.findByRole("heading", { name: /^Guests\s*…$/ });
		await screen.findAllByText("Loading Proxmox cluster…");
		assert.ok(!screen.queryByText("No matching QEMU VMs or LXC containers."));
		assert.equal(metrics().getByText("Nodes", { selector: "dt" }).nextElementSibling?.textContent, "Loading…");
		assert.ok(!metrics().queryByText("0/0"));
	} finally {
		overviewReading.resolve();
	}

	await waitFor(() => {
		assert.ok(document.querySelector("[data-proxmox-icon]") !== null, "renders ProxmoxIcon");
		assert.match(document.querySelector("[data-proxmox-nodes]")?.textContent ?? "", /pve1/);
		assert.match(document.querySelector("[data-proxmox-guests]")?.textContent ?? "", /k3s-worker/);
		assert.match(document.querySelector("[data-proxmox-guests]")?.textContent ?? "", /dns-cache/);
		assert.match(document.querySelector("[data-proxmox-storages]")?.textContent ?? "", /local-zfs/);
		assert.match(history(), /CPU20%45%/);
	});
	await waitFor(() => assert.deepEqual(metricCalls.map((c) => c.node).sort(), nodes.map((n) => n.node).sort()));
	assert.ok(
		metricCalls.every(
			(c) =>
				c.workflow === "metrics.node" &&
				c.timeframe === "day" &&
				c.cf === "AVERAGE" &&
				c.metrics?.includes("rootused"),
		),
	);
	for (const series of ["cpu", "ram", "rootDisk", "ioWait", "netIn", "netOut"])
		assert.ok(chart('node="pve1"', series));
	assert.match(history(), /Last sample/);
	assert.ok(screen.getByText(/Stale · updated/));
	const inspector = within(document.querySelector('[data-proxmox-node="pve1"]') as HTMLElement).getByRole("slider", {
		name: "Inspect CPU history",
	});
	assert.equal(inspector.getAttribute("aria-description"), "CPU: mean 20%, peak 45%");
	assert.match(inspector.getAttribute("aria-valuetext") ?? "", /45%$/);
	fireEvent.change(inspector, { target: { value: "1" } });
	assert.match((await screen.findByRole("tooltip")).textContent ?? "", /UTC.*CPU · No sample/);
	fireEvent.change(inspector, { target: { value: "2" } });
	assert.match(inspector.getAttribute("aria-valuetext") ?? "", /0%$/);
	await user.keyboard("{Escape}");
	assert.equal(
		document.querySelector("[data-proxmox-dashboard-summary] time")?.getAttribute("datetime"),
		new Date(SAMPLE_SUMMARY.status.checkedAt!).toISOString(),
	);
	assert.equal(containerCalls.length, 0);
	const vm = screen.getByRole("button", { name: "Show details for k3s-worker #117" });
	vm.focus();
	await user.keyboard("{Enter}");
	await waitFor(() => assert.ok(chart('guest="117"', "diskWrite")));
	assert.equal(metricCalls.at(-1)?.workflow, "metrics.vm");
	assert.equal(metricCalls.at(-1)?.vmid, 117);
	assert.equal(vm.getAttribute("aria-expanded"), "true");
	await user.click(screen.getByRole("button", { name: "Show details for dns-cache #201" }));
	await waitFor(() => assert.ok(chart('guest="201"', "diskRead")));
	assert.deepEqual(containerCalls, ["/nodes/pve1/lxc/201/rrddata"]);
	assert.equal(vm.getAttribute("aria-expanded"), "false");
	assert.ok(!chart('guest="117"', "cpu"));
	await user.click(screen.getByRole("button", { name: "Hide details for dns-cache #201" }));
	const cards = metrics();
	assert.deepEqual(
		cards.getAllByRole("term").map(({ textContent }) => textContent),
		["Cluster", "Nodes", "QEMU VMs", "LXC"],
	);
	assert.ok(cards.getByText("homelab"));
	assert.ok(cards.getByText("v8.3.2 · quorate"));
	assert.equal(cards.getByText("Nodes", { selector: "dt" }).nextElementSibling?.firstElementChild?.textContent, "2/2");
	assert.ok(!cards.queryByRole("button"));
	assert.ok(screen.getByText("online", { selector: '[data-proxmox-node="pve1"] span' }));
	assert.ok(screen.getByText("available", { selector: "[data-proxmox-storage] span" }));

	// Filter to LXC only
	const lxcBtn = document.querySelector<HTMLButtonElement>('[data-proxmox-guest-filter="lxc"]');
	assert.ok(lxcBtn !== null);
	await page.user.click(lxcBtn);
	await waitFor(() => {
		const guestText = document.querySelector("[data-proxmox-guests]")?.textContent ?? "";
		assert.equal(guestText.includes("k3s-worker"), false);
		assert.equal(guestText.includes("dns-cache"), true);
	});

	const searchName = "Filter guests…";
	const search = screen.getByRole<HTMLInputElement>("searchbox", { name: searchName });
	assert.ok(search.hasAttribute("data-proxmox-guest-search"));
	assert.equal(search.maxLength, QUERY_MAX);

	// Searching for a VM in LXC mode yields no matches. Clearing keeps LXC selected.
	await user.type(search, "k3s");
	assert.ok(screen.getByRole("heading", { name: /^Guests\s*0 of 2$/ }));
	assert.ok(screen.getByText("No matching QEMU VMs or LXC containers."));
	await user.click(screen.getByRole("button", { name: "Clear guest search" }));
	assert.equal(search.value, "");
	assert.ok(document.activeElement === search, "the clear button returns focus to search");
	assert.ok(screen.getByRole("heading", { name: /^Guests\s*1 of 2$/ }));
	assert.ok(screen.getByText("dns-cache"));
	assert.ok(!screen.queryByText("k3s-worker"), "clearing does not reset LXC");

	await user.click(document.querySelector<HTMLButtonElement>('[data-proxmox-guest-filter="all"]')!);
	await user.type(search, "k3s");
	assert.ok(screen.getByRole("heading", { name: /^Guests\s*1 of 2$/ }));
	assert.ok(screen.getByText("k3s-worker"));
	assert.ok(!screen.queryByText("dns-cache"));
	fireEvent.keyDown(search, { key: "Escape", isComposing: true });
	assert.equal(search.value, "k3s", "composing Escape leaves the query alone");
	await user.keyboard("{Escape}");
	assert.equal(search.value, "");
	assert.ok(document.activeElement === search);
	assert.ok(screen.getByRole("heading", { name: /^Guests\s*2$/ }));

	// Each query is independent; guest selection and the timeframe survive a refresh.
	await user.type(search, "117");
	const nodeSearch = screen.getByRole<HTMLInputElement>("searchbox", { name: /Filter nodes/ });
	const storageSearch = screen.getByRole<HTMLInputElement>("searchbox", { name: /Filter storage/ });
	await user.type(nodeSearch, "STAGING online");
	assert.equal(document.querySelectorAll("[data-proxmox-node]").length, 1);
	assert.ok(document.querySelector('[data-proxmox-node="pve-staging"]'));
	await user.click(screen.getByRole("button", { name: "Collapse Nodes" }));
	assert.ok(!document.querySelector("[data-proxmox-nodes]"));
	await user.click(screen.getByRole("button", { name: "Expand Nodes" }));
	assert.equal(screen.getByRole<HTMLInputElement>("searchbox", { name: /Filter nodes/ }).value, "STAGING online");
	await user.type(storageSearch, "nfs");
	assert.ok(screen.getByText("No matching storage pools."));
	assert.equal(search.value, "117");
	await user.keyboard("{Escape}");
	assert.equal(storageSearch.value, "");
	await user.type(storageSearch, "rootdir pve1");
	assert.ok(screen.getByText("local-zfs"));
	await user.click(screen.getByRole("button", { name: "Clear node search" }));
	assert.ok(document.activeElement === screen.getByRole("searchbox", { name: /Filter nodes/ }));
	nodes = [primary, ...Array.from({ length: 6 }, (_, i) => ({ ...remote, node: `pve-${i}`, status: "offline" }))];
	const refresh = screen.getByRole("button", { name: "Refresh" });
	await user.click(refresh);
	const next = await screen.findByRole("button", { name: "Next page: Nodes" });
	assert.ok(screen.getByRole<HTMLButtonElement>("button", { name: "Previous page: Nodes" }).disabled);
	await user.hover(next);
	assert.equal((await screen.findByRole("tooltip")).textContent, "Next page: Nodes");
	await user.click(next);
	assert.ok(document.querySelector('[data-proxmox-node="pve-5"]'));
	assert.ok(!document.querySelector('[data-proxmox-node="pve1"]'));
	nodes = [primary, { ...remote, status: "offline" }];
	await user.click(refresh);
	await waitFor(() => assert.ok(chart('node="pve1"', "cpu")));
	assert.ok(!metricCalls.some((c) => c.node === "pve2"));
	refuseOverview = true;
	await user.click(refresh);
	await screen.findByText("Refresh failed");
	assert.ok(chart('node="pve1"', "cpu"));
	assert.equal(storageSearch.value, "rootdir pve1");
	assert.equal(
		document.querySelector("[data-proxmox-dashboard-summary] time")?.getAttribute("datetime"),
		new Date(SAMPLE_SUMMARY.status.checkedAt!).toISOString(),
	);
	refuseOverview = false;
	// Week requests a new window, clearing the Day result while the request is in flight.
	try {
		await page.user.click(document.querySelector<HTMLButtonElement>('[data-proxmox-tf="week"]')!);
		await waitFor(() => {
			assert.equal(metricCalls.at(-1)?.timeframe, "week");
			assert.match(history(), /Loading resource history/);
			assert.ok(!chart('node="pve1"', "cpu"));
		});
	} finally {
		weekReading.resolve();
	}
	await waitFor(() => assert.match(history(), /CPU70%80%/));
	assert.equal(document.querySelector('[data-proxmox-tf="week"]')?.getAttribute("aria-pressed"), "true");
	assert.equal(search.value, "117");
	assert.ok(screen.getByRole("heading", { name: /^Guests\s*1 of 2$/ }));
	assert.ok(screen.getByText("k3s-worker"));

	// Missing samples and failed retries are distinct from an idle node (0%).
	await page.user.click(document.querySelector<HTMLButtonElement>('[data-proxmox-tf="hour"]')!);
	await waitFor(() => assert.match(history(), /No resource samples in this window/));
	assert.equal(metricCalls.at(-1)?.timeframe, "hour");
	refuseHistory = true;
	await page.user.click(refresh);
	await waitFor(() => assert.match(history(), /Could not load resource history:.*No RRD access/));
	assert.match(document.querySelector("[data-proxmox-nodes]")?.textContent ?? "", /pve1/);

	// Switch inherited clusters via the dropdown, then reload the saved timeframe in a fresh dashboard.
	refuseHistory = false;
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent/ }), "detached dashboard does not share");
	page.render(<StandaloneProxmoxPane />);
	const clusterName = "Proxmox cluster";
	const switcher = await screen.findByRole("combobox", { name: clusterName });
	await page.user.click(switcher);
	await page.user.click(await screen.findByRole("option", { name: "Homelab PVE" }));
	await waitFor(() => assert.match(history(), /No resource samples in this window/));
	assert.equal(metricCalls.at(-1)?.timeframe, "hour");
	const readPreview = async () => {
		const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent" });
		await waitFor(() => assert.equal(send().disabled, false));
		await user.click(send());
		const dialog = await screen.findByRole("dialog", { name: "Send to Agent" });
		const text = dialog.querySelector("[data-pane-send-preview]")?.textContent;
		await user.keyboard("{Escape}");
		return text;
	};
	assert.equal(
		await readPreview(),
		"Selected cluster: 2/2 nodes online, 1/1 QEMU VMs running, 1/1 LXC containers running.\nQuorate.",
	);

	const scope = `Proxmox cluster: ${cluster}`;
	await sharing.check(page, '[data-proxmox-node="pve1"]', "Proxmox", scope, "Node: pve1", true);
	await sharing.check(
		page,
		'[data-proxmox-guest="117"]',
		"Proxmox",
		scope,
		"QEMU #117: k3s-worker · Node: pve1",
		true,
	);
	await sharing.check(page, '[data-proxmox-guest="201"]', "Proxmox", scope, "LXC #201: dns-cache · Node: pve1");
	await sharing.check(
		page,
		'[data-proxmox-storage="storage/pve1/local-zfs"]',
		"Proxmox",
		scope,
		"Storage: local-zfs · Node: pve1",
	);

	await page.user.click(switcher);
	await screen.findByRole("option", { name: "Homelab PVE", selected: true });
	await page.user.click(await screen.findByRole("option", { name: longCluster }));
	await screen.findByText("No cluster nodes reported.");
	assert.equal(switcher.textContent, longCluster);
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent —/ }));
	const dashboard = within(screen.getByRole("region", { name: "Cluster" }));
	assert.ok(dashboard.getByText(longHost));
	assert.ok(dashboard.getByText("Read-only"));
	assert.ok(dashboard.getByText("Connected"));
	assert.ok(!dashboard.queryByRole("button", { name: "Open Proxmox settings" }));
	assert.ok(metrics().getByText(longClusterName));
	assert.ok(metrics().getByText("Version unknown"));
	assert.ok(!metrics().queryByText(/quorum|quorate/));
	assert.equal(
		metrics().getByText("QEMU VMs", { selector: "dt" }).nextElementSibling?.firstElementChild?.textContent,
		"0/0",
	);
	assert.equal(document.querySelectorAll("[data-proxmox-history]").length, 0);
	assert.equal((await screen.findByRole<HTMLInputElement>("searchbox", { name: searchName })).value, "");
	await waitFor(() => assert.ok(document.activeElement === switcher, "new search does not take picker focus"));

	assert.equal(
		await readPreview(),
		"Selected cluster: 0/0 nodes online, 0/0 QEMU VMs running, 0/0 LXC containers running.",
	);

	page.behavior.setTicks(secondCluster, []);
	await screen.findByText("pve.lan:8006");
	assert.ok(!screen.queryByRole("combobox", { name: clusterName }));
	const cardSend = await screen.findByRole<HTMLButtonElement>("button", { name: "Send to Agent — Node: pve1" });
	await waitFor(() => assert.ok(!cardSend.disabled));
	await user.click(cardSend);
	await screen.findByRole("dialog", { name: "Send to Agent" });
	page.behavior.setTicks(cluster, []);
	await screen.findByText("No Proxmox cluster applies to this session.");
	assert.ok(!screen.queryByRole("dialog", { name: "Send to Agent" }), "losing Use dismisses the card preview");
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent/ }));
	assert.deepEqual(page.errors, []);
});

it("renders editable ClusterSettings with Edit tick, surfaces refusals, and falls back to read-only with Use alone", async () => {
	const summaryCell = standInValue(SAMPLE_SUMMARY);
	const configCell = standInValue(SAMPLE_CONFIG);
	let stagedTokens = 0;
	let lastConnectionTokenHandle: string | undefined;

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: cluster, kind: ClusterKind.name, name: "Homelab PVE", ticks: ["use", "edit"] }],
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
							ProxmoxDraft,
							() => ({
								stageToken: async ({ tokenId }) => {
									stagedTokens += 1;
									return {
										tokenHandle: "0123456789abcdef0123456789abcdef",
										tokenId: tokenId || SAMPLE_CONFIG.tokenId,
										tokenHint: `${tokenId || SAMPLE_CONFIG.tokenId} · ••••5555`,
									};
								},
								dropToken: async () => ({ dropped: true }),
								testDraft: async () => ({
									ok: true,
									checkedAt: Date.now(),
									latencyMs: 12,
									pveVersion: "8.3.2",
									release: "8.3",
									clusterName: "homelab",
									quorum: true,
									nodeCount: 1,
									guestCount: 2,
									error: null,
								}),
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
				standIn(ClusterKind, ({ self }) => ({
					summary: () => summaryCell.watch(self),
					config: () => configCell.watch(self),
					overview: async () => SAMPLE_OVERVIEW,
					workflow: async () => ({ workflow: "cluster.status" as const, summary: "ok", result: [] }),
					request: async () => ({
						mode: "single" as const,
						ok: true as const,
						response: { status: 200, method: "GET" as const, path: "/version", body: {} },
					}),
					setConnection: async ({ baseUrl, tokenId, allowInsecureTls, tokenHandle }) => {
						lastConnectionTokenHandle = tokenHandle;
						const normalized = tryNormalizeProxmoxBaseUrl(baseUrl ?? configCell.value.baseUrl);
						if (!normalized) throw invalid("args", "Invalid Proxmox URL.");
						if (extractProxmoxOrigin(normalized) !== configCell.value.origin && !tokenHandle) {
							throw invalid("args", "Changing the Proxmox host requires entering the API token secret again.");
						}
						const next = {
							...configCell.value,
							baseUrl: normalized,
							...(tokenId ? { tokenId } : {}),
							...(allowInsecureTls !== undefined ? { allowInsecureTls } : {}),
						};
						configCell.set(next);
						return next;
					},
					setToken: async ({ tokenId }) => {
						const next = {
							...configCell.value,
							tokenId: tokenId ?? configCell.value.tokenId,
							tokenConfigured: true,
							tokenHint: `${tokenId ?? configCell.value.tokenId} · ••••5555`,
						};
						configCell.set(next);
						return next;
					},
					clearToken: async () => {
						const next = { ...configCell.value, tokenConfigured: false, tokenHint: null };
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
						latencyMs: 14,
						pveVersion: "8.3.2",
						release: "8.3",
						clusterName: "homelab",
						quorum: true,
						nodeCount: 1,
						guestCount: 2,
						error: null,
					}),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: "/",
		},
		context,
	);

	page.render(
		<div>
			<ThingPart part="Status" thing={cluster} workspace={pi} />
			<ThingPart part="Settings" thing={cluster} workspace={pi} />
		</div>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-proxmox-settings="editable"]') !== null);
		assert.equal(document.querySelector("[data-proxmox-token-hint]")?.textContent, "root@pam!piroam · ••••9988");
	});

	// Test connection shows latency & PVE version notice
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-proxmox-test-connection] button")!);
	await waitFor(() => {
		assert.match(document.querySelector('[data-proxmox-settings-notice="ok"]')?.textContent ?? "", /PVE 8\.3\.2/);
	});

	const { screen, user } = page;
	const urlField = screen.getByRole<HTMLInputElement>("textbox", { name: "Host or API URL" });
	const tokenField = screen.getByRole<HTMLInputElement>("textbox", { name: "Token ID" });
	const secretField = screen.getByLabelText<HTMLInputElement>("Token secret");
	const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save connection" });
	const replace = screen.getByRole<HTMLButtonElement>("button", { name: "Replace token" });
	assert.equal(urlField.autocomplete, "off");
	assert.equal(tokenField.autocomplete, "off");
	assert.equal(secretField.autocomplete, "off");
	assert.equal(secretField.type, "password");
	assert.equal(secretField.value, "");
	assert.equal(replace.disabled, true);

	fireEvent.change(tokenField, { target: { value: "" } });
	assert.equal(save.disabled, true);
	fireEvent.change(tokenField, { target: { value: SAMPLE_CONFIG.tokenId } });
	fireEvent.change(urlField, { target: { value: "https://[" } });
	assert.ok(!screen.queryByText(SAMPLE_CONFIG.baseUrl));
	await user.click(save);
	await waitFor(() => assert.match(screen.getByRole("alert").textContent ?? "", /Invalid Proxmox URL/));
	assert.equal(urlField.value, "https://[");
	assert.equal(configCell.value.baseUrl, SAMPLE_CONFIG.baseUrl);

	fireEvent.change(urlField, { target: { value: "pve.lan" } });
	assert.ok(screen.getByText(SAMPLE_CONFIG.baseUrl));
	await user.click(screen.getByRole("checkbox", { name: "Allow self-signed TLS" }));
	tokenField.focus();
	await user.keyboard("{Enter}");
	await screen.findByText("Connection settings saved.");
	assert.equal(configCell.value.allowInsecureTls, false);
	assert.equal(configCell.value.tokenHint, SAMPLE_CONFIG.tokenHint);
	assert.equal(lastConnectionTokenHandle, undefined);
	assert.equal(stagedTokens, 0);

	const rotatedTokenId = "fixture@pam!replacement";
	fireEvent.change(tokenField, { target: { value: rotatedTokenId } });
	await user.click(screen.getByText("Token secret", { selector: "label" }));
	assert.ok(document.activeElement === secretField);
	await user.keyboard("fixture-new-5555");
	await user.click(replace);
	await screen.findByText("API token sealed in pi.secrets.");
	assert.equal(secretField.value, "");
	assert.equal(document.querySelector("[data-proxmox-token-hint]")?.textContent, `${rotatedTokenId} · ••••5555`);
	assert.equal(configCell.value.tokenId, rotatedTokenId);
	assert.equal(stagedTokens, 1);

	fireEvent.change(urlField, { target: { value: "https://other.example:8006/api2/json" } });
	await screen.findByText(/so saved credentials are never sent to another destination/);
	await user.click(save);
	await waitFor(() => {
		assert.match(screen.getByRole("alert").textContent ?? "", /requires entering the API token secret again/);
	});
	assert.equal(urlField.value, "https://other.example:8006/api2/json");
	assert.equal(configCell.value.baseUrl, SAMPLE_CONFIG.baseUrl);
	assert.equal(lastConnectionTokenHandle, undefined);
	assert.equal(stagedTokens, 1);

	// Downgrading ticks to `Use` only hides all secret inputs and edit actions
	page.behavior.setTicks(cluster, ["use"]);
	await waitFor(() => {
		assert.ok(document.querySelector('[data-proxmox-settings="readonly"]') !== null);
		assert.equal(document.querySelector('[data-proxmox-input="settings-secret"]') === null, true);
		assert.equal(document.querySelector("[data-proxmox-test-connection]") === null, true);
	});
	assert.deepEqual(page.errors, []);
});

it("validates Cluster Make fields, tests the staged token, and wires Your preferences -> Proxmox", async () => {
	let latestMakeState: MakeState<ProxmoxClusterInput> | undefined;
	const firstProbe = Promise.withResolvers<void>();
	const testTlsChoices: boolean[] = [];

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: cluster, kind: ClusterKind.name, name: "Homelab PVE", ticks: ["use", "edit"] }],
			},
			preferences: [
				[ProxmoxPanePreference, true],
				[ProxmoxDefaultTimeframePreference, "day"],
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
							ProxmoxDraft,
							() => ({
								stageToken: async ({ tokenId }) => {
									if (!tokenId) throw invalid("args", "Expected a token ID for the fixture.");
									return {
										tokenHandle: "abcdef0123456789abcdef0123456789",
										tokenId,
										tokenHint: `${tokenId} · ••••1234`,
									};
								},
								dropToken: async () => ({ dropped: true }),
								testDraft: async ({ allowInsecureTls }) => {
									const ok = testTlsChoices.length > 0;
									testTlsChoices.push(allowInsecureTls ?? false);
									if (!ok) await firstProbe.promise;
									return {
										ok,
										checkedAt: Date.now(),
										latencyMs: 8,
										pveVersion: ok ? "8.3.2" : null,
										release: ok ? "8.3" : null,
										clusterName: ok ? "homelab" : null,
										quorum: ok ? true : null,
										nodeCount: ok ? 1 : 0,
										guestCount: ok ? 2 : 0,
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
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: "/?modal=pi.chrome.me/proxmox",
		},
		context,
	);

	// 1. Verify ProxmoxClusterMake stages token secret and never places plaintext secret into MakeState input
	page.render(
		<ProxmoxClusterMake
			blocked={false}
			onState={(st) => {
				latestMakeState = st;
			}}
			workspace={pi}
		/>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-proxmox-make]") !== null);
		assert.equal(latestMakeState?.kind, "missing");
	});

	const { screen, user } = page;
	const urlField = screen.getByRole<HTMLInputElement>("textbox", { name: "Host or API URL" });
	const tokenField = screen.getByRole<HTMLInputElement>("textbox", { name: "Token ID" });
	const secretField = screen.getByLabelText<HTMLInputElement>("Token secret");
	const test = screen.getByRole<HTMLButtonElement>("button", { name: "Test connection" });
	const missingLine = () => (latestMakeState?.kind === "missing" ? latestMakeState.line : undefined);
	const fixtureSecret = "fixture-make-1234";
	assert.equal(urlField.autocomplete, "off");
	assert.equal(tokenField.autocomplete, "off");
	assert.equal(secretField.autocomplete, "off");
	assert.equal(secretField.type, "password");
	assert.equal(secretField.value, "");

	fireEvent.change(urlField, { target: { value: "pve.lan" } });
	assert.ok(screen.getByText(SAMPLE_CONFIG.baseUrl));
	await waitFor(() => assert.match(missingLine() ?? "", /Enter a Proxmox API token ID/));
	assert.equal(test.disabled, true);

	fireEvent.change(tokenField, { target: { value: SAMPLE_CONFIG.tokenId } });
	await waitFor(() => assert.equal(missingLine(), "Enter the Proxmox API token secret, then test the connection."));
	assert.equal(test.disabled, true);

	fireEvent.change(tokenField, { target: { value: "" } });
	fireEvent.change(secretField, { target: { value: `PVEAPIToken=${SAMPLE_CONFIG.tokenId}=${fixtureSecret}` } });
	fireEvent.change(urlField, { target: { value: "https://[" } });
	await waitFor(() => assert.equal(missingLine(), "Enter a Proxmox host or API URL."));
	assert.equal(test.disabled, true);
	assert.ok(!screen.queryByText(SAMPLE_CONFIG.baseUrl));
	assert.deepEqual(testTlsChoices, []);

	fireEvent.change(urlField, { target: { value: "pve.lan" } });
	try {
		await user.click(test);
		await screen.findByRole("button", { name: "Testing…" });
		assert.equal(urlField.disabled, true);
		assert.equal(tokenField.disabled, true);
		assert.equal(secretField.disabled, true);
		await waitFor(() => assert.equal(latestMakeState?.kind, "waiting"));
	} finally {
		firstProbe.resolve();
	}
	// Failed connection test holds Make until "Save anyway" is chosen.
	await screen.findByText(/Connection test failed — ECONNREFUSED/);
	assert.equal(tokenField.value, SAMPLE_CONFIG.tokenId);
	await waitFor(() => assert.equal(latestMakeState?.kind, "missing"));
	await user.click(screen.getByRole("button", { name: "Save anyway" }));
	await waitFor(() => {
		assert.equal(latestMakeState?.kind, "ready");
		if (latestMakeState?.kind === "ready") {
			const { input } = latestMakeState;
			assert.equal(input.baseUrl, "https://pve.lan:8006/api2/json");
			assert.equal(input.tokenId, "root@pam!piroam");
			assert.equal(input.tokenHandle, "abcdef0123456789abcdef0123456789");
			assert.equal(input.allowInsecureTls, false);
			assert.equal(input.readOnly, true);
			assert.equal(input.allowDestructive, false);
			assert.equal(JSON.stringify(input).includes(fixtureSecret), false);
		}
	});

	// Changing TLS policy invalidates the accepted draft; retesting makes it ready again.
	await user.click(screen.getByRole("checkbox", { name: "Allow self-signed TLS" }));
	await waitFor(() => assert.equal(latestMakeState?.kind, "missing"));
	assert.ok(!screen.queryByText(/Connection test failed/));
	await user.click(test);
	await screen.findByText(/Connected .*PVE 8\.3\.2/);
	await waitFor(() => assert.ok(latestMakeState?.kind === "ready" && latestMakeState.input.allowInsecureTls === true));
	assert.deepEqual(testTlsChoices, [false, true]);

	// 2. Verify `Your preferences -> Proxmox` toggles `ProxmoxPanePreference` and lists Global clusters
	page.render(<PreferencesProbe />);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-proxmox-preferences]") !== null);
		assert.equal(document.querySelector("[data-proxmox-opens]")?.getAttribute("data-proxmox-opens"), "menu");
		assert.match(document.querySelector("[data-proxmox-global-clusters]")?.textContent ?? "", /Homelab PVE/);
	});

	await page.user.click(document.querySelector<HTMLButtonElement>('[data-proxmox-pref-tf="week"]')!);
	await waitFor(() => {
		assert.ok(document.querySelector('[data-proxmox-timeframe-pick="week"]'));
		assert.equal(document.querySelector('[data-proxmox-pref-tf="week"]')?.getAttribute("aria-pressed"), "true");
	});

	const paneToggle = document.querySelector<HTMLElement>("[data-proxmox-pane-checkbox]")!;
	await page.user.click(paneToggle);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-proxmox-opens]")?.getAttribute("data-proxmox-opens"), "open");
	});
	assert.deepEqual(page.errors, []);
});
