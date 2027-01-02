// roam-test: server shared/test/scheme.node.ts
// Proxmox dashboard and settings in Chromium, with no Proxmox API or worker.
// catalogue-test: preferences

import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid, QUERY_MAX } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import {
	type MakeState,
	PageView,
	ThingPart,
	useHostedRoute,
	usePageView,
	useRegistry,
	ViewHostProvider,
} from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { detachedSharing, resourceSharing } from "../../../shared/resource-dashboard/test/reference.ts";
import { fixturePage, standIn, standInValue } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	ClusterKind,
	ClusterView,
	EMPTY_PROXMOX_HEALTH_STATUS,
	extractProxmoxOrigin,
	messages,
	ProxmoxAutoRefreshPreference,
	type ProxmoxClusterConfig,
	type ProxmoxClusterInput,
	type ProxmoxClusterOverview,
	type ProxmoxClusterSummary,
	ProxmoxDashboardPreference,
	ProxmoxDefaultTimeframePreference,
	ProxmoxDraft,
	ProxmoxPanePreference,
	ProxmoxRefreshMinutesPreference,
	type ProxmoxWorkflowCall,
	type ProxmoxWorkflowResult,
	tryNormalizeProxmoxBaseUrl,
} from "../contract.ts";
import { proxmoxPaneRoute } from "../contract.web.ts";
import { ProxmoxGuestMachineMake } from "../guest-machine.web.tsx";
import { GuestMachine, GuestMachineDraft, type GuestMachineId } from "../guest-machine-contract.ts";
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

const NO_GUEST_CONSOLE = {
	openGuestConsole: async () => {
		throw invalid("args", "No guest console fixture");
	},
	readGuestConsole: async () => ({ closed: true, output: "" }),
	inputGuestConsole: async () => null,
	resizeGuestConsole: async () => null,
	closeGuestConsole: async () => null,
};

const NO_MACHINE_LINK = {
	...NO_GUEST_CONSOLE,
	guestReadinessSource: () => constant(null),
	reviewGuestReadiness: async () => {
		throw invalid("args", "No guest readiness fixture");
	},
	machineLinkRevision: async () => null,
	reviewMachineLink: async () => {
		throw invalid("args", "No association fixture");
	},
	saveMachineLink: async () => {
		throw invalid("args", "No association fixture");
	},
	openMachineLink: async () => {
		throw invalid("args", "No association fixture");
	},
	forgetMachineLink: async () => null,
};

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
			memBytes: 312_000_000,
			maxMemBytes: 8_000_000_000,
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
	// The real view scrolls inside the shell's sized flex column.
	return (
		<main style={{ display: "flex", flexDirection: "column", height: "100dvh", minHeight: 0 }}>
			<PageView current page={usePageView()} />
		</main>
	);
}

function StandaloneProxmoxPane() {
	const route = useHostedRoute(proxmoxPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ display: "flex", flexDirection: "column", width: "min(100%, 460px)", height: "640px" }}>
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

it("filters resource cards independently, charts nodes and one guest, and switches inherited clusters", async (t) => {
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
	const detached = detachedSharing(pi, "proxmox");
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{ thing: cluster, kind: ClusterKind.name, name: "Homelab PVE", ticks: ["use"] },
					{ thing: secondCluster, kind: ClusterKind.name, name: longCluster, ticks: ["use"] },
				],
				children: [
					{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" },
					...detached.children,
				],
			},
			preferences: [
				[ProxmoxPanePreference, true],
				[ProxmoxDefaultTimeframePreference, "day"],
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
				standIn(ClusterKind, ({ self, thing }) => ({
					...NO_MACHINE_LINK,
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
														memused: 3_000_000_000,
														memtotal: 4_000_000_000,
														memavailable: 1_000_000_000,
														rootused: 2 * 1024 ** 3,
														roottotal: 5 * 1024 ** 3,
														iowait: 0.01,
														netin: 4096,
														netout: 256,
														mem: 250_000_000,
														maxmem: 1_000_000_000,
														freemem: 250_000_000,
														diskread: 10,
														diskwrite: 12,
													},
													{ time: 1_700_001_800, cpu: null },
													{
														time: 1_700_003_600,
														cpu: 0,
														memused: 312_000_000,
														memtotal: 4_000_000_000,
														rootused: 512 * 1024 ** 2,
														roottotal: 5 * 1024 ** 3,
													},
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
								body: {
									data: [
										{
											time: 1_700_000_000,
											cpu: 0.03,
											mem: 1_000_000_000,
											maxmem: 4_000_000_000,
											diskread: 2048,
										},
									],
								},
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
	t.after(() => page.close(context));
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
	const nodeCard = within(document.querySelector('[data-proxmox-node="pve1"]') as HTMLElement);
	const ramInspector = nodeCard.getByRole("slider", { name: "Inspect RAM history" });
	assert.equal(ramInspector.getAttribute("aria-description"), "RAM: mean 1.66 GB, peak 3 GB");
	assert.match(ramInspector.getAttribute("aria-valuetext") ?? "", /312 MB$/);
	assert.ok(nodeCard.getByText("RAM · 0–4 GB"));
	const rootInspector = nodeCard.getByRole("slider", { name: "Inspect Root history" });
	assert.equal(rootInspector.getAttribute("aria-description"), "Root: mean 1.25 GiB, peak 2 GiB");
	assert.match(rootInspector.getAttribute("aria-valuetext") ?? "", /512 MiB$/);
	assert.ok(nodeCard.getByText("Root · 0–5 GiB"));
	const networkDetails = nodeCard.getByText("I/O and network");
	await user.click(networkDetails);
	const netOut = nodeCard.getByRole("slider", { name: "Inspect Net out history" });
	assert.equal(netOut.getAttribute("aria-description"), "Net out: mean 256 B/s, peak 256 B/s");
	assert.ok(nodeCard.getByText("Network · 0–4 KiB/s"));
	await user.click(networkDetails);
	const inspector = nodeCard.getByRole("slider", { name: "Inspect CPU history" });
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
	assert.ok(screen.getByText("RAM 312 MB / 8 GB"));
	const vm = screen.getByRole("button", { name: "Show details for k3s-worker #117" });
	vm.focus();
	await user.keyboard("{Enter}");
	await waitFor(() => assert.ok(chart('guest="117"', "diskWrite")));
	assert.equal(metricCalls.at(-1)?.workflow, "metrics.vm");
	assert.equal(metricCalls.at(-1)?.vmid, 117);
	assert.equal(vm.getAttribute("aria-expanded"), "true");
	const guestRam = (vmid: string) =>
		within(document.querySelector(`[data-proxmox-guest="${vmid}"]`) as HTMLElement).getByRole("slider", {
			name: "Inspect RAM history",
		});
	assert.match(guestRam("117").getAttribute("aria-valuetext") ?? "", /250 MB$/);
	await user.click(screen.getByRole("button", { name: "Show details for dns-cache #201" }));
	await waitFor(() => assert.ok(chart('guest="201"', "diskRead")));
	assert.deepEqual(containerCalls, ["/nodes/pve1/lxc/201/rrddata"]);
	assert.match(guestRam("201").getAttribute("aria-valuetext") ?? "", /1 GB$/);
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
	await user.type(nodeSearch, "STAGING online");
	assert.equal(document.querySelectorAll("[data-proxmox-node]").length, 1);
	assert.ok(document.querySelector('[data-proxmox-node="pve-staging"]'));
	await user.click(screen.getByRole("button", { name: "Collapse Nodes" }));
	await user.click(await screen.findByRole("button", { name: "Expand Nodes" }));
	assert.equal(
		(await screen.findByRole<HTMLInputElement>("searchbox", { name: /Filter nodes/ })).value,
		"STAGING online",
	);
	const storageSearch = await screen.findByRole<HTMLInputElement>("searchbox", { name: /Filter storage/ });
	assert.equal(storageSearch.value, "");
	// This field moves as the dashboard relays out; type without a coordinate click.
	storageSearch.focus();
	assert.equal(document.activeElement === storageSearch, true);
	await user.keyboard("nfs");
	assert.ok(screen.getByText("No matching storage pools."));
	assert.equal(search.value, "117");
	await user.keyboard("{Escape}");
	assert.equal(storageSearch.value, "");
	assert.equal(document.activeElement === storageSearch, true, "Escape keeps storage search focused");
	await user.keyboard("rootdir pve1");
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
	assert.equal(
		(await screen.findByRole<HTMLInputElement>("searchbox", { name: /Filter storage/ })).value,
		"rootdir pve1",
	);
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
	const ramWithoutSamples = within(
		document.querySelector('[data-proxmox-node="pve1"] [data-proxmox-series="ram"]') as HTMLElement,
	);
	assert.ok(ramWithoutSamples.getByRole("img", { name: "RAM: no samples" }));
	assert.ok(!ramWithoutSamples.queryByText(/^RAM ·/));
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

	refuseHistory = false;
	await user.click(refresh);
	await waitFor(() =>
		assert.equal(
			screen.getByRole<HTMLButtonElement>("button", { name: "Send to Agent — Node: pve1" }).disabled,
			false,
		),
	);
	await detached.check(page, '[data-proxmox-node="pve1"]', "Proxmox", `Proxmox cluster: ${cluster}`, "Node: pve1");

	page.behavior.setTicks(cluster, ["use", "edit"]);
	await checkPaneChrome(page, refresh.closest("header")!, [
		refresh,
		await screen.findByRole("button", { name: "Open Proxmox settings" }),
	]);

	// Switch inherited clusters via the dropdown, then reload the saved timeframe in a fresh dashboard.
	refuseHistory = false;
	page.render(<StandaloneProxmoxPane />);
	const clusterName = "Proxmox cluster";
	const switcher = await screen.findByRole("combobox", { name: clusterName });
	await page.user.click(switcher);
	await page.user.click(await screen.findByRole("option", { name: "Homelab PVE" }));
	await waitFor(() => assert.match(history(), /No resource samples in this window/));
	assert.equal(metricCalls.at(-1)?.timeframe, "hour");
	const paneRefresh = screen.getByRole("button", { name: "Refresh" });
	await checkPaneChrome(page, paneRefresh.closest("header")!, [
		screen.getByRole("button", { name: "Send to Agent" }),
		paneRefresh,
		screen.getByRole("button", { name: "Open Proxmox settings" }),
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
	assert.ok(!document.querySelector("[data-proxmox-pane=empty] header")?.textContent?.trim());
	assert.ok(!screen.queryByRole("button", { name: /^Send to Agent/ }));
	assert.deepEqual(page.errors, []);
});

it("renders editable ClusterSettings with Edit tick, surfaces refusals, and falls back to read-only with Use alone", async (t) => {
	const summaryCell = standInValue(SAMPLE_SUMMARY);
	const configCell = standInValue({ ...SAMPLE_CONFIG, connectionStamp: null as string | null });
	let stagedTokens = 0;
	let lastConnectionTokenHandle: string | undefined;

	const page = await fixturePage(
		{
			as: { person: ids.person("connection-editor"), name: "Fixture editor", owner: true },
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
					...NO_MACHINE_LINK,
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
	t.after(() => page.close(context));

	page.render(
		<div>
			<ThingPart part="Status" thing={cluster} workspace={page.pi} />
			<ThingPart part="Settings" thing={cluster} workspace={page.pi} />
		</div>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-proxmox-settings="editable"]') !== null);
		assert.equal(document.querySelector("[data-proxmox-token-hint]")?.textContent, "root@pam!piroam · ••••9988");
	});

	assert.equal(page.screen.queryByRole("button", { name: "Test connection" }), null);
	assert.equal(page.screen.queryByRole("checkbox", { name: /certificate|self-signed/i }), null);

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
	tokenField.focus();
	await user.keyboard("{Enter}");
	await screen.findByText("Connection settings saved.");
	assert.equal(configCell.value.allowInsecureTls, SAMPLE_CONFIG.allowInsecureTls);
	assert.equal(
		"allowInsecureTls" in (page.log.calls.findLast(({ method }) => method === "setConnection")?.args as object),
		false,
	);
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
		assert.equal(screen.queryByRole("button", { name: "Connection preferences" }), null);
	});
	page.behavior.setTicks(cluster, ["use", "edit"]);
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
	await screen.findByText(/PVE 8\.3\.2/);
	configCell.set({
		...configCell.value,
		baseUrl: "http://saved.lan/api",
		connectionStamp: "11111111-2222-4333-8444-555555555555",
	});
	await screen.findByText("HTTP sends credentials without encryption.");
	assert.equal(screen.queryByRole("checkbox", { name: "Skip certificate verification" }), null);
	assert.equal(screen.queryByText(/PVE 8\.3\.2/), null);
	await testSaved();
	await screen.findByText(/PVE 8\.3\.2/);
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

it("validates Cluster Make fields, stages the token without a probe, and wires Your preferences -> Proxmox", async (t) => {
	let latestMakeState: MakeState<ProxmoxClusterInput> | undefined;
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
									stages++;
									await firstStage.promise;
									return {
										tokenHandle: "abcdef0123456789abcdef0123456789",
										tokenId: tokenId!,
										tokenHint: `${tokenId} · ••••1234`,
									};
								},
								dropToken: async () => {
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
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: "/?modal=pi.chrome.me/proxmox",
		},
		context,
	);
	t.after(async () => {
		firstStage.resolve();
		await page.close(context);
	});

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
	const test = screen.getByRole<HTMLButtonElement>("button", { name: "Stage API token" });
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
	await waitFor(() => assert.equal(missingLine(), "Enter the Proxmox API token secret, then stage it."));
	assert.equal(test.disabled, true);

	fireEvent.change(tokenField, { target: { value: "" } });
	fireEvent.change(secretField, { target: { value: `PVEAPIToken=${SAMPLE_CONFIG.tokenId}=${fixtureSecret}` } });
	fireEvent.change(urlField, { target: { value: "https://[" } });
	await waitFor(() => assert.equal(missingLine(), "Enter a Proxmox host or API URL."));
	assert.equal(test.disabled, true);
	assert.ok(!screen.queryByText(SAMPLE_CONFIG.baseUrl));
	assert.equal(stages, 0);
	assert.equal(screen.queryByRole("button", { name: "Test connection" }), null);
	assert.equal(screen.queryByRole("checkbox", { name: /certificate|self-signed/i }), null);

	fireEvent.change(urlField, { target: { value: "pve.lan" } });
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
		assert.equal(input.tokenId, SAMPLE_CONFIG.tokenId);
		assert.equal(input.tokenHandle, "abcdef0123456789abcdef0123456789");
		assert.equal("allowInsecureTls" in input, false);
		assert.equal(input.readOnly, true);
		assert.equal(input.allowDestructive, false);
		assert.equal(JSON.stringify(input).includes(fixtureSecret), false);
		assert.equal(secretField.value, "");
	};
	await assertStaged(SAMPLE_CONFIG.baseUrl);
	fireEvent.change(urlField, { target: { value: "http://pve.lan:8006/api2/json" } });
	await waitFor(() => assert.equal(drops, 1));
	assert.equal(latestMakeState?.kind, "missing");
	fireEvent.change(secretField, { target: { value: fixtureSecret } });
	await user.click(test);
	await assertStaged("http://pve.lan:8006/api2/json");
	assert.equal(stages, 2);
	assert.equal(page.log.calls.filter(({ method }) => method === "testDraft").length, 0);

	page.render(<PreferencesProbe />);
	await waitFor(() => assert.equal(drops, 2));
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

it("checks guest readiness only when the Machine icon opens the association panel", async (t) => {
	const refused = () =>
		invalid("args", "Guest readiness refused", { message: messages.message("guestReadinessMissing") });
	const opened: unknown[] = [];
	let attempts = 0;
	const source = standInValue<string>("source-a");
	const first = { ...SAMPLE_OVERVIEW, summary: { ...SAMPLE_SUMMARY, baseUrlHost: "fixture-a.invalid:8006" } };
	const second = { ...SAMPLE_OVERVIEW, summary: { ...SAMPLE_SUMMARY, baseUrlHost: "fixture-b.invalid:8006" } };
	const summary = standInValue(first.summary);
	const oldInventory = Promise.withResolvers<void>();
	const oldReview = Promise.withResolvers<void>();
	const sourceReview = Promise.withResolvers<void>();
	const newInventory = Promise.withResolvers<void>();
	const timedInventory = Promise.withResolvers<void>();
	let timedStarted = false;
	let delayOld = false;
	let oldStarted = false;
	let oldFinished = false;
	let oldReviewFinished = false;
	let oldReviewAborted = false;
	let sourceReviewAborted = false;
	let newStarted = false;
	const page = await fixturePage(
		{
			as: { person: ids.person("guest-readiness-owner"), name: "Fixture owner", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [{ thing: cluster, kind: ClusterKind.name, name: "Lab", ticks: ["use", "edit"] }],
			},
			preferences: [
				[ProxmoxAutoRefreshPreference, true],
				[ProxmoxDefaultTimeframePreference, "hour"],
				[ProxmoxRefreshMinutesPreference, 1],
			],
			serve: [
				standIn(ClusterKind, ({ self }) => ({
					...NO_MACHINE_LINK,
					summary: () => summary.watch(self),
					config: () => constant(SAMPLE_CONFIG),
					overview: async ({ refresh }) => {
						if (source.value === "source-a") {
							if (delayOld) {
								oldStarted = true;
								await oldInventory.promise;
								oldFinished = true;
							}
							return first;
						}
						newStarted = true;
						await newInventory.promise;
						if (refresh) {
							timedStarted = true;
							await timedInventory.promise;
						}
						return second;
					},
					workflow: async () => ({ workflow: "metrics.vm", summary: "", result: [] }),
					request: NO_MACHINE_LINK.openMachineLink,
					setConnection: NO_MACHINE_LINK.openMachineLink,
					setToken: NO_MACHINE_LINK.openMachineLink,
					clearToken: NO_MACHINE_LINK.openMachineLink,
					setSafety: NO_MACHINE_LINK.openMachineLink,
					testConnection: NO_MACHINE_LINK.openMachineLink,
					guestReadinessSource: () => source.watch(self),
					reviewGuestReadiness: async ({ guest, sourceRevision }, ctx) => {
						assert.deepEqual(guest, { type: "qemu", vmid: 117, name: "k3s-worker", node: "pve1" });
						assert.equal(sourceRevision, source.value);
						if (++attempts === 4) throw refused();
						if (attempts === 5) {
							ctx.abortSignal?.addEventListener(
								"abort",
								() => {
									sourceReviewAborted = true;
								},
								{ once: true },
							);
							await sourceReview.promise;
						}
						if (attempts === 2) {
							ctx.abortSignal?.addEventListener(
								"abort",
								() => {
									oldReviewAborted = true;
								},
								{ once: true },
							);
							await oldReview.promise;
							oldReviewFinished = true;
						}
						return {
							cluster,
							clusterName: "Lab",
							guest,
							uid: sourceRevision === "source-a" ? "abcdefghijklmnopqrst" : "bcdefghijklmnopqrstu",
							registration: 1_800_000_000_123,
							route: "unavailable" as const,
						};
					},
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: `/w/${pi}/t/${cluster}?view=${ClusterView}`,
		},
		context,
	);
	t.after(() => page.close(context));
	// Advance only the dashboard's one-minute timer; leave browser and RPC timing alone.
	const clock: Window = window;
	const { setTimeout, clearTimeout } = clock;
	const refreshTimers = new Map<number, () => void>();
	let timerId = 0;
	clock.setTimeout = (handler, delay, ...args) => {
		if (delay !== 60_000 || typeof handler !== "function") return setTimeout(handler, delay, ...args);
		refreshTimers.set(--timerId, () => handler(...args));
		return timerId;
	};
	clock.clearTimeout = (id) => {
		if (id !== undefined && id < 0) refreshTimers.delete(id);
		else clearTimeout(id);
	};
	t.after(() => {
		clock.setTimeout = setTimeout;
		clock.clearTimeout = clearTimeout;
	});
	page.render(
		<ViewHostProvider value={{ open: (target, to) => opened.push({ target, to }) }}>
			<Page />
		</ViewHostProvider>,
	);
	const { screen, user } = page;
	const press = async (control: HTMLElement) => {
		control.focus();
		await user.keyboard("{Enter}");
	};
	await page.loaded();
	const associationName = "SSH Machine association for k3s-worker #117";
	const associationButton = () =>
		screen.findByRole<HTMLButtonElement>("button", { name: associationName }, { timeout: 5000 });
	const button = await associationButton();
	const readiness = () => document.querySelector<HTMLElement>("[data-proxmox-guest-readiness]");
	const panel = () => within(readiness()!);
	assert.equal(button.getAttribute("aria-expanded"), "false");
	assert.equal(readiness() !== null, false);
	assert.equal(attempts, 0);
	await press(await screen.findByRole("button", { name: "Show details for k3s-worker #117" }));
	assert.equal(readiness() !== null, false, "expanding Details never mounts readiness");
	assert.equal(attempts, 0);
	button.focus();
	assert.equal((await screen.findByRole("tooltip", { name: associationName })).textContent, associationName);
	await user.keyboard("{Enter}");
	await screen.findByText("Guest registration verified");
	await waitFor(() => assert.equal(document.activeElement === button, true));
	assert.equal(button.getAttribute("aria-expanded"), "true");
	assert.ok(
		screen.getByRole("button", { name: "Open workspace settings" }),
		"independent SSH actions remain available",
	);
	for (const viewport of [DESKTOP, PHONE]) {
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === button, true);
			assert.equal(attempts, 1, "theme and viewport changes do not re-check registration");
			assert.ok(panel().getByText("abcdefghijklmnopqrst"));
			assert.ok(panel().getByText("1800000000123"));
			assert.ok(!panel().queryByRole("textbox"));
			assert.equal(panel().queryAllByRole("button").length, 0);
			assert.ok(panel().getByText("abcdefghijklmnopqrst").getBoundingClientRect().right <= window.innerWidth);
		}
	}
	await press(button);
	assert.equal(readiness() !== null, false);
	assert.equal(document.activeElement === button, true);
	assert.equal(screen.queryByRole("button", { name: "Open workspace settings" }) !== null, false);
	const refresh = screen.getByRole("button", { name: "Refresh" });
	const header = () => document.querySelector("[data-proxmox-dashboard-summary]")?.textContent ?? "";
	assert.ok(header().includes(first.summary.baseUrlHost));
	delayOld = true;
	try {
		await press(button);
		await waitFor(() => assert.equal(attempts, 2));
		await press(refresh);
		await waitFor(() => assert.equal(oldStarted && oldReviewAborted, true));
		source.set("source-b");
		summary.set(second.summary);
		await waitFor(() => assert.equal(newStarted, true, "reload the new source without waiting for the old one"), {
			timeout: 5000,
		});
		assert.ok(!screen.queryByRole("button", { name: associationName }));
		assert.ok(!screen.queryByRole("button", { name: /details for k3s-worker #117/ }));
		assert.ok(!header().includes(first.summary.baseUrlHost));
		assert.equal(attempts, 2);
		newInventory.resolve();
		const secondReview = await associationButton();
		await waitFor(() => assert.notEqual(secondReview.getAttribute("aria-disabled"), "true"));
		assert.ok(header().includes(second.summary.baseUrlHost));
		assert.equal(secondReview.getAttribute("aria-expanded"), "false");
		assert.equal(readiness() !== null, false);
		assert.equal(attempts, 2, "the new source waits for another explicit opening");
		await press(secondReview);
		await screen.findByText("bcdefghijklmnopqrstu");
		oldInventory.resolve();
		oldReview.resolve();
		await waitFor(() => assert.equal(oldFinished && oldReviewFinished, true));
		assert.ok((await associationButton()) === secondReview);
		assert.ok(panel().getByText("bcdefghijklmnopqrstu"));
		assert.ok(!panel().queryByText("abcdefghijklmnopqrst"));
		assert.ok(header().includes(second.summary.baseUrlHost));
	} finally {
		oldInventory.resolve();
		oldReview.resolve();
		newInventory.resolve();
	}
	const trigger = await associationButton();
	trigger.focus();
	await waitFor(() => assert.equal(refreshTimers.size, 1));
	const [due] = refreshTimers.values();
	assert.ok(due);
	refreshTimers.clear();
	try {
		due();
		await waitFor(() => assert.equal(timedStarted, true));
		await waitFor(() => assert.equal(readiness() !== null, false));
		assert.equal(document.activeElement === trigger, true, "timed refresh keeps focus on the Machine action");
		assert.equal(trigger.getAttribute("aria-disabled"), "true");
		await user.keyboard("{Enter}");
		assert.equal(attempts, 3, "keyboard activation cannot review while inventory is refreshing");
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
	} finally {
		timedInventory.resolve();
	}
	await waitFor(() => assert.notEqual(trigger.getAttribute("aria-disabled"), "true"));
	assert.equal(document.activeElement === trigger, true);
	assert.equal(attempts, 3, "inventory refresh does not re-open readiness");
	await user.keyboard("{Enter}");
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	await user.keyboard("{Enter}");
	await screen.findByText(/could not verify a unique guest registration/);
	assert.ok(!panel().queryByText("bcdefghijklmnopqrstu"));

	try {
		await press(trigger);
		await press(trigger);
		await waitFor(() => assert.equal(attempts, 5));
		source.set("source-c");
		await waitFor(() => assert.equal(sourceReviewAborted, true, "changing source alone aborts the pending review"));
		const replacement = await associationButton();
		assert.equal(replacement.getAttribute("aria-expanded"), "false");
		assert.equal(readiness() !== null, false);
	} finally {
		sourceReview.resolve();
	}
	assert.deepEqual(opened, []);
	assert.equal(page.log.calls.filter(({ method }) => method === "reviewGuestReadiness").length, 5);
	assert.equal(
		page.log.calls.some(({ method }) => /^(?:open|save)MachineLink$/.test(method)),
		false,
	);
	page.behavior.setTicks(cluster, ["use"]);
	await waitFor(() => assert.ok(!screen.queryByRole("button", { name: associationName })));
});

it("opens and disconnects a human guest console with the saved self-signed TLS opt-in", async (t) => {
	const opens: { type: "qemu" | "lxc"; consent: boolean }[] = [];
	const closes: string[] = [];
	const inputs: string[] = [];
	const handle = "07090789-0583-4f25-849d-fa88496c36db";
	const source = standInValue<string>("source-a");
	const summary = SAMPLE_SUMMARY;
	const page = await fixturePage(
		{
			as: { person: ids.person("guest-console-owner"), name: "Fixture owner", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [{ thing: cluster, kind: ClusterKind.name, name: "Lab", ticks: ["use", "edit"] }],
			},
			serve: [
				standIn(ClusterKind, ({ self }) => ({
					...NO_MACHINE_LINK,
					summary: () => constant(summary),
					config: () => constant(SAMPLE_CONFIG),
					overview: async () => ({ ...SAMPLE_OVERVIEW, summary }),
					workflow: async () => ({ workflow: "metrics.vm", summary: "", result: [] }),
					request: NO_MACHINE_LINK.openMachineLink,
					setConnection: NO_MACHINE_LINK.openMachineLink,
					setToken: NO_MACHINE_LINK.openMachineLink,
					clearToken: NO_MACHINE_LINK.openMachineLink,
					setSafety: NO_MACHINE_LINK.openMachineLink,
					testConnection: NO_MACHINE_LINK.openMachineLink,
					guestReadinessSource: () => source.watch(self),
					openGuestConsole: async (args) => {
						assert.equal(args.sourceRevision, source.value);
						assert.equal(args.serial, "serial0");
						opens.push({ type: args.guest.type, consent: args.acceptLxcRoot });
						return handle;
					},
					readGuestConsole: async () => ({ closed: false, output: "" }),
					inputGuestConsole: async ({ input }) => {
						inputs.push(atob(input));
						return null;
					},
					closeGuestConsole: async ({ console }) => {
						closes.push(console);
						return null;
					},
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: `/w/${pi}/t/${cluster}?view=${ClusterView}`,
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(<Page />);
	await page.loaded();
	const { screen, user } = page;
	const press = async (control: HTMLElement) => {
		control.focus();
		await user.keyboard("{Enter}");
	};
	await press(await screen.findByRole("button", { name: "Show details for k3s-worker #117" }));
	const launch = await screen.findByRole("button", { name: "Open serial console" });
	assert.equal(opens.length, 0);
	await press(launch);
	const terminal = await screen.findByRole("textbox", { name: "Guest console terminal" });
	await waitFor(() => assert.equal(document.activeElement === terminal, true));
	assert.deepEqual(inputs, [], "no automatic login or boot input");
	await user.keyboard("x");
	await waitFor(() => assert.deepEqual(inputs, ["x"]));
	for (const viewport of [DESKTOP, PHONE]) {
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === terminal, true);
			assert.ok(
				screen.getByRole("region", { name: "Guest console terminal" }).getBoundingClientRect().right <=
					window.innerWidth,
			);
		}
	}
	await press(screen.getByRole("button", { name: "Disconnect console" }));
	await waitFor(() => assert.deepEqual(closes, [handle]));
	await waitFor(() =>
		assert.equal(document.activeElement === screen.queryByRole("button", { name: "Open serial console" }), true),
	);
	await press(await screen.findByRole("button", { name: "Show details for dns-cache #201" }));
	assert.ok(screen.getByText(/LXC console can open a root shell/));
	await press(await screen.findByRole("button", { name: "Open LXC console" }));
	await screen.findByRole("textbox", { name: "Guest console terminal" });
	source.set("source-b");
	await waitFor(() => assert.equal(screen.queryByRole("textbox", { name: "Guest console terminal" }), null));
	await waitFor(() => assert.deepEqual(closes, [handle, handle]));
	assert.deepEqual(opens, [
		{ type: "qemu", consent: false },
		{ type: "lxc", consent: true },
	]);
	assert.equal(
		page.log.calls.some(({ method }) => /^(reviewGuestReadiness|openMachineLink|saveMachineLink)$/.test(method)),
		false,
	);
});

it("requires owner consent and a reviewed Linux account before native Guest Machine Make", async (t) => {
	const states: MakeState<{ review: string }>[] = [];
	let reviews = 0;
	const handle = "07090789-0583-4f25-849d-fa88496c36db";
	const page = await fixturePage(
		{
			as: { person: ids.person("guest-machine-owner"), name: "Fixture owner", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [{ thing: cluster, kind: ClusterKind.name, name: "Lab", ticks: ["use", "edit"] }],
			},
			serve: [
				{
					serve: (host) =>
						host.serve(
							GuestMachineDraft,
							() => ({
								review: async ({ source, guest, account, standingDelegation }) => {
									assert.equal(source, cluster);
									assert.deepEqual(guest, { type: "qemu", node: "pve1", vmid: 117, name: "Fixture VM" });
									assert.equal(standingDelegation, true);
									assert.equal(account, "fixture");
									reviews++;
									return {
										review: handle,
										guest,
										account,
										uid: 1001,
										gid: 1002,
										home: "/home/fixture",
										registration: null,
									};
								},
							}),
							{ admit: () => constant(allow({})) },
						),
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(
		<ProxmoxGuestMachineMake
			workspace={pi}
			blocked={false}
			onState={(state) => {
				states.push(state);
			}}
		/>,
	);
	await page.loaded();
	const { screen, user } = page;
	const press = async (control: HTMLElement) => {
		control.focus();
		await user.keyboard("{Enter}");
	};
	await press(await screen.findByRole("combobox", { name: "Cluster" }));
	await user.click(await screen.findByRole("option", { name: "Lab" }));
	const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
	await user.type(field("Node"), "pve1");
	await user.type(field("VMID"), "117");
	await user.type(field("Guest"), "Fixture VM");
	await user.type(field("Linux guest account"), "fixture");
	const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review guest Machine" });
	await press(review);
	assert.equal(reviews, 0);
	await user.click(screen.getByRole("checkbox", { name: /Delegate Files and Work/ }));
	await press(review);
	await screen.findByText("fixture (1001:1002)");
	assert.ok(screen.getByText(/Current running instance only/));
	await waitFor(() =>
		assert.deepEqual(states.at(-1), { kind: "ready", name: "Fixture VM", input: { review: handle } }),
	);
	await user.type(field("Linux guest account"), "-changed");
	await waitFor(() => assert.equal(states.at(-1)?.kind, "missing"));
	assert.equal(reviews, 1);
});

it("uses the native SSH Thing picker, discards late or revoked reviews and opens only the native route", async (t) => {
	const ssh = ids.thing("approved-ssh", SshHost);
	const readOnlySsh = ids.thing("readable-ssh", SshHost);
	const revision = "70b3c998-3a4b-4228-9bf0-dfe18476d301";
	const review = "70b3c998-3a4b-4228-9bf0-dfe18476d302";
	const summary = standInValue(SAMPLE_SUMMARY);
	const config = standInValue(SAMPLE_CONFIG);
	let delayed: Promise<void> | undefined;
	let openDelayed: Promise<void> | undefined;
	let saveDelayed: Promise<void> | undefined;
	let saveAborted = false;
	let saved: string | null = null;
	const opens: unknown[] = [];
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [
					{ thing: cluster, kind: ClusterKind.name, name: "Lab", ticks: ["use", "edit"] },
					{ thing: ssh, kind: SshHost.name, name: "Approved SSH", ticks: ["read", "use"] },
					{ thing: readOnlySsh, kind: SshHost.name, name: "Read-only machine", ticks: ["read", "edit"] },
				],
			},
			serve: [
				standIn(ClusterKind, ({ self }) => ({
					summary: () => summary.watch(self),
					config: () => config.watch(self),
					overview: async () => SAMPLE_OVERVIEW,
					workflow: async () => ({ workflow: "metrics.vm", summary: "", result: [] }),
					request: async () => ({
						mode: "single",
						ok: true,
						response: { status: 200, method: "GET", path: "/version", body: {} },
					}),
					setConnection: async () => config.value,
					setToken: async () => config.value,
					clearToken: async () => config.value,
					setSafety: async () => config.value,
					testConnection: NO_MACHINE_LINK.openMachineLink,
					...NO_GUEST_CONSOLE,
					guestReadinessSource: NO_MACHINE_LINK.guestReadinessSource,
					reviewGuestReadiness: NO_MACHINE_LINK.reviewGuestReadiness,
					machineLinkRevision: async () => saved,
					reviewMachineLink: async (args) => {
						assert.deepEqual(args, {
							guest: { type: "qemu", vmid: 117, name: "k3s-worker", node: "pve1" },
							machine: ssh,
							revision: saved,
						});
						await delayed;
						return { review, registration: 1_800_000_000_123, uidSuffix: "opqrst", name: "Approved SSH" };
					},
					saveMachineLink: async (args, ctx) => {
						assert.deepEqual(args, { review });
						ctx.abortSignal?.addEventListener(
							"abort",
							() => {
								saveAborted = true;
							},
							{ once: true },
						);
						await saveDelayed;
						ctx.abortSignal?.throwIfAborted();
						saved = revision;
						return revision;
					},
					openMachineLink: async () => {
						await openDelayed;
						return ssh;
					},
					forgetMachineLink: async (args) => {
						assert.equal(args.revision, saved);
						saved = null;
						return null;
					},
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: `/w/${pi}/t/${cluster}?view=${ClusterView}`,
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(
		<ViewHostProvider value={{ open: (target, to) => opens.push({ target, to }) }}>
			<Page />
		</ViewHostProvider>,
	);
	const { screen, user } = page;
	const runCount = (method: string) => page.log.calls.filter((call) => call.method === method).length;
	const panel = () => within(document.querySelector<HTMLElement>("[data-proxmox-machine-link]")!);
	await page.loaded();
	const disclosure = await screen.findByRole("button", { name: "SSH Machine association for k3s-worker #117" });
	assert.equal(runCount("reviewGuestReadiness"), 0, "non-owner editor");
	assert.equal(runCount("machineLinkRevision"), 0);
	await user.click(disclosure);
	const pick = await screen.findByRole("combobox", { name: "Choose an SSH Machine" });
	assert.equal(runCount("reviewGuestReadiness"), 0, "the association stays independent for a non-owner editor");
	assert.equal(screen.queryByRole("button", { name: "Add SSH host" }), null, "native Make is not available here");
	await user.click(pick);
	await screen.findByRole("option", { name: "Approved SSH" });
	assert.equal(screen.queryByRole("option", { name: "Read-only machine" }), null);
	await user.keyboard("{Escape}");
	await waitFor(() => assert.equal(document.activeElement === pick, true));
	await user.click(pick);
	await user.click(await screen.findByRole("option", { name: "Approved SSH" }));
	assert.equal(runCount("reviewMachineLink"), 0);
	assert.equal(runCount("saveMachineLink"), 0);

	const held = Promise.withResolvers<void>();
	delayed = held.promise;
	try {
		fireEvent.click(panel().getByRole("button", { name: "Review association" }));
		await waitFor(() => assert.equal(runCount("reviewMachineLink"), 1));
		page.behavior.setTicks(ssh, ["read", "edit"]);
		await screen.findByText(/No SSH Machines with Use/);
		page.behavior.setTicks(ssh, ["read", "use"]);
		await screen.findByRole("combobox", { name: "Choose an SSH Machine" });
	} finally {
		held.resolve();
	}
	await page.loaded();
	assert.equal(screen.queryByRole("button", { name: "Save association" }), null);
	assert.equal(screen.queryByText(/UID ends in/), null);

	await user.click(panel().getByRole("button", { name: "Review association" }));
	await screen.findByText(/UID ends in opqrst/);
	page.behavior.setTicks(ssh, ["read"]);
	await screen.findByText(/No SSH Machines with Use/);
	assert.equal(screen.queryByText(/UID ends in/), null);
	page.behavior.setTicks(ssh, ["read", "use"]);
	await screen.findByRole("combobox", { name: "Choose an SSH Machine" });
	assert.equal(screen.queryByRole("button", { name: "Save association" }), null);
	await user.click(panel().getByRole("button", { name: "Review association" }));
	const use = await screen.findByRole("button", { name: "Save association" });
	use.focus();
	for (const viewport of [PHONE, DESKTOP]) {
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === use, true);
			assert.match(panel().getByRole("status").textContent ?? "", /k3s-worker.*Approved SSH/);
		}
	}
	const pausedSave = Promise.withResolvers<void>();
	saveDelayed = pausedSave.promise;
	try {
		fireEvent.click(use);
		await waitFor(() => assert.equal(runCount("saveMachineLink"), 1));
		await user.click(disclosure);
		await waitFor(() => assert.equal(saveAborted, true));
	} finally {
		pausedSave.resolve();
	}
	await page.loaded();
	assert.equal(saved, null, "closing the panel cancels a save that has not committed");
	assert.deepEqual(opens, []);
	await user.click(disclosure);
	assert.ok(await screen.findByText(/link an existing SSH Machine/));
	await user.click(await screen.findByRole("combobox", { name: "Choose an SSH Machine" }));
	await user.click(await screen.findByRole("option", { name: "Approved SSH" }));
	await user.click(await screen.findByRole("button", { name: "Review association" }));
	(await screen.findByRole("button", { name: "Save association" })).focus();
	await user.keyboard("{Enter}");
	const open = await screen.findByRole("button", { name: "Open associated Machine" });
	assert.equal(runCount("saveMachineLink"), 2);
	assert.deepEqual(opens, []);
	await user.click(open);
	await waitFor(() => assert.equal(opens.length, 1));
	assert.deepEqual(opens, [{ target: { kind: "thing", thing: ssh, workspace: pi }, to: { kind: "settings" } }]);

	const late = Promise.withResolvers<void>();
	openDelayed = late.promise;
	try {
		fireEvent.click(open);
		await waitFor(() => assert.equal(runCount("openMachineLink"), 2));
		await user.click(disclosure);
		await waitFor(() => assert.equal(document.querySelector("[data-proxmox-machine-link]") === null, true));
	} finally {
		late.resolve();
	}
	await page.loaded();
	assert.equal(opens.length, 1, "a late reply cannot open a route after closing the association");
	page.behavior.setTicks(cluster, ["use"]);
	await waitFor(() =>
		assert.equal(
			screen.queryByRole("button", { name: "SSH Machine association for k3s-worker #117" }) !== null,
			false,
		),
	);
	assert.equal(screen.queryByText("Approved SSH"), null);
});

it("offers native SSH setup independently after Proxmox refuses an unpinned guest", async (t) => {
	const ssh = ids.thing("independent-ssh", SshHost);
	const summary = { ...SAMPLE_SUMMARY, status: { ...SAMPLE_SUMMARY.status, pveVersion: "9.2.21", release: "9.2" } };
	const staleRevision = "70b3c998-3a4b-4228-9bf0-dfe18476d303";
	const heldOpen = Promise.withResolvers<void>();
	let savedRevision: string | null = null;
	const missingIdentity = () =>
		invalid("args", "Proxmox: machineLinkIdentityMissing", {
			message: messages.message("machineLinkIdentityMissing"),
		});
	const opens: unknown[] = [];
	const page = await fixturePage(
		{
			as: { person: ids.person("ssh-setup-owner"), name: "Fixture owner", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [
					{ thing: cluster, kind: ClusterKind.name, name: "Lab", ticks: ["use", "edit"] },
					{ thing: ssh, kind: SshHost.name, name: "Approved SSH", ticks: ["read", "use"] },
				],
			},
			serve: [
				standIn(ClusterKind, () => ({
					...NO_MACHINE_LINK,
					summary: () => constant(summary),
					config: () => constant(SAMPLE_CONFIG),
					overview: async () => ({ ...SAMPLE_OVERVIEW, summary }),
					workflow: async () => ({ workflow: "metrics.vm", summary: "", result: [] }),
					request: NO_MACHINE_LINK.openMachineLink,
					setConnection: NO_MACHINE_LINK.openMachineLink,
					setToken: NO_MACHINE_LINK.openMachineLink,
					clearToken: NO_MACHINE_LINK.openMachineLink,
					setSafety: NO_MACHINE_LINK.openMachineLink,
					testConnection: NO_MACHINE_LINK.openMachineLink,
					machineLinkRevision: async () => savedRevision,
					reviewMachineLink: async (args) => {
						assert.equal(args.machine, ssh);
						assert.equal(args.revision, null);
						throw missingIdentity();
					},
					openMachineLink: async ({ revision }) => {
						assert.equal(revision, staleRevision);
						await heldOpen.promise;
						throw missingIdentity();
					},
				})),
			],
			builtIns: [...BUILT_INS, "environments", "secrets", "ssh"],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			address: `/w/${pi}/t/${cluster}?view=${ClusterView}`,
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(
		<ViewHostProvider value={{ open: (target, to) => opens.push({ target, to }) }}>
			<Page />
		</ViewHostProvider>,
	);
	await page.loaded();
	const { screen, user } = page;
	const disclosure = await screen.findByRole("button", { name: "SSH Machine association for k3s-worker #117" });
	await user.click(disclosure);
	assert.ok(await screen.findByText(/Add SSH host opens separate setup/));
	await user.click(await screen.findByRole("combobox", { name: "Choose an SSH Machine" }));
	await user.click(await screen.findByRole("option", { name: "Approved SSH" }));
	await user.click(screen.getByRole("button", { name: "Review association" }));
	await screen.findByText(/won’t save or open an association/);
	assert.equal(screen.queryByRole("button", { name: "Save association" }), null);
	assert.equal(screen.queryByRole("button", { name: "Open associated Machine" }), null);
	assert.deepEqual(opens, []);

	// A saved link can still be present after a downgrade, but its Open cannot race native navigation.
	await user.click(disclosure);
	savedRevision = staleRevision;
	await user.click(disclosure);
	const open = await screen.findByRole<HTMLButtonElement>("button", { name: "Open associated Machine" });
	const addAfterReview = screen.getByRole<HTMLButtonElement>("button", { name: "Add SSH host" });
	const workspaceSettings = screen.getByRole<HTMLButtonElement>("button", { name: "Open workspace settings" });
	let blockedWhileOpening = false;
	try {
		open.focus();
		await user.keyboard("{Enter}");
		await waitFor(() => assert.equal(open.disabled, true));
		blockedWhileOpening = addAfterReview.disabled && workspaceSettings.disabled;
		disclosure.focus();
		await user.keyboard("{Tab}");
		blockedWhileOpening &&= document.activeElement !== addAfterReview && document.activeElement !== workspaceSettings;
	} finally {
		heldOpen.resolve();
	}
	await screen.findByText(/won’t save or open an association/);
	assert.equal(blockedWhileOpening, true, "both native actions must be disabled and skipped by Tab during Open");
	assert.equal(page.log.calls.filter(({ method }) => method === "openMachineLink").length, 1);
	assert.equal(screen.queryByRole("dialog"), null);
	assert.deepEqual(opens, []);
	await waitFor(() => assert.equal(addAfterReview.disabled || workspaceSettings.disabled, false));

	for (const viewport of [DESKTOP, PHONE]) {
		await page.behavior.setViewport(viewport, "dark");
		const add = await screen.findByRole("button", { name: "Add SSH host" });
		add.focus();
		await page.behavior.setViewport(viewport, "light");
		assert.equal(document.activeElement === add, true);
		await user.keyboard("{Enter}");
		const sheet = await screen.findByRole("dialog");
		const host = await within(sheet).findByRole<HTMLInputElement>("textbox", { name: "Host" });
		const account = within(sheet).getByRole<HTMLInputElement>("textbox", { name: "User" });
		assert.equal(host.value, "", "the guest name and cluster address must not prefill SSH");
		assert.equal(account.value, "", "native sign-in must not default to a Proxmox account");
		within(sheet).getByRole("button", { name: "Close" });
		account.focus();
		await user.keyboard("fixture-operator");
		await page.behavior.setViewport(viewport, "dark");
		assert.equal(account.value, "fixture-operator");
		assert.equal(document.activeElement === account, true);
		assert.deepEqual(opens, []);
		await user.keyboard("{Escape}");
		await waitFor(() => assert.equal(screen.queryByRole("dialog") === null, true));
		await waitFor(() => assert.equal(document.activeElement === add, true));
	}
	await user.click(screen.getByRole("button", { name: "Open workspace settings" }));
	assert.deepEqual(opens, [{ target: { kind: "workspace", workspace: pi }, to: { kind: "settings" } }]);
	assert.deepEqual(
		page.log.calls.filter(({ method }) => /^(?:makeThing|saveMachineLink|test|configure)$/.test(method)),
		[],
	);
	assert.deepEqual(page.errors, []);
});

it("stores personal Proxmox disclosures and typed pins across source changes and pane remounts", async (t) => {
	const summary = { ...SAMPLE_SUMMARY, readOnly: true, baseUrlHost: "redacted.example" };
	const nodes = Array.from({ length: 8 }, (_, i) => ({
		...SAMPLE_OVERVIEW.nodes[0]!,
		node: `node-${i + 1}`,
		status: "offline",
	}));
	const guests = [
		SAMPLE_OVERVIEW.guests[0]!,
		{ ...SAMPLE_OVERVIEW.guests[1]!, vmid: 117 },
		...Array.from({ length: 12 }, (_, i) => ({
			...SAMPLE_OVERVIEW.guests[0]!,
			vmid: 301 + i,
			name: `guest-${i + 1}`,
		})),
	];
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
					{ thing: secondCluster, kind: ClusterKind.name, name: "Peer cluster", ticks: ["use"] },
					{ thing: cluster, kind: ClusterKind.name, name: "Primary cluster", ticks: ["use"] },
				],
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Ops session" }],
			},
			serve: [
				standIn(ClusterKind, () => ({
					summary: () => constant(summary),
					config: () => constant(SAMPLE_CONFIG),
					workflow: unexpected,
					request: unexpected,
					setConnection: unexpected,
					setSafety: unexpected,
					testConnection: unexpected,
					setToken: unexpected,
					clearToken: unexpected,
					...NO_MACHINE_LINK,

					overview: async () => ({ ...SAMPLE_OVERVIEW, summary, nodes, guests }),
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
		},
		context,
	);
	t.after(() => page.close(context));
	const { screen, user } = page;
	const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
	const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
	const select = async (name: string) => {
		const picker = document.querySelector<HTMLElement>("[data-proxmox-cluster-switcher]")!;
		const combo = within(picker).getByRole("combobox");
		if (combo.textContent !== name) {
			await user.click(combo);
			await user.click(await screen.findByRole("option", { name }));
		}
	};
	const order = () =>
		[...document.querySelectorAll<HTMLElement>("[data-proxmox-node]")].map((n) => n.dataset.proxmoxNode);
	const ready = (name: string) => waitFor(() => assert.notEqual(button(name).getAttribute("aria-disabled"), "true"));
	const activate = async (name: string) => {
		await ready(name);
		button(name).focus();
		await user.keyboard("{Enter}");
	};
	const saved = () => page.readPreference(ProxmoxDashboardPreference);
	const isActive = (name: string) => waitFor(() => assert.equal(document.activeElement === button(name), true));
	page.calls.refuseHolds(MyPreferences, "Preferences unavailable");
	page.render(<StandaloneProxmoxPane key="without-preferences" />);
	await screen.findByText(/preferences (?:are )?unavailable/i);
	await activate("Collapse Nodes");
	assert.equal(button("Expand Nodes").getAttribute("aria-expanded"), "false");
	assert.equal(screen.queryAllByRole("button", { name: /^(Pin|Unpin) / }).length, 0);
	assert.deepEqual(await saved(), { version: 1, value: [] });
	page.calls.refuseHolds(MyPreferences, null);
	page.render(<StandaloneProxmoxPane />);
	await screen.findByText("Read-only");
	await select("Primary cluster");
	assert.equal(screen.queryAllByRole("button", { name: "Open Proxmox settings" }).length, 0);
	await ready("Collapse Nodes");
	await press("Next page: Nodes");
	assert.deepEqual(order(), ["node-7", "node-8"]);

	const delayed = page.calls.holdAnswer(MyPreferences, "set");
	try {
		button("Pin node-7").focus();
		await user.keyboard("{Enter}");
		await delayed.made;
		await delayed.answered;
		await waitFor(() => assert.equal(button("Collapse Storage").getAttribute("aria-disabled"), "true"));
		// Dispatch another click without moving keyboard focus away.
		button("Collapse Storage").click();
		button("Collapse Nodes").click();
		assert.equal(button("Collapse Storage").getAttribute("aria-expanded"), "true");
	} finally {
		delayed.release();
	}
	await ready("Unpin node-7");
	await isActive("Unpin node-7");
	assert.deepEqual(order(), ["node-7", "node-1", "node-2", "node-3", "node-4", "node-5"]);
	const idlePin = page.calls.holdAnswer(MyPreferences, "set");
	try {
		await activate("Pin node-2");
		await idlePin.answered;
		await waitFor(() => assert.equal(order()[0], "node-2"));
		await user.click(screen.getByRole("heading", { name: /^Nodes/ }));
		assert.equal(document.activeElement === document.body, true);
	} finally {
		idlePin.release();
	}
	await ready("Unpin node-2");
	assert.equal(document.activeElement === document.body, true, "clicking non-focusable space gives up focus");
	await activate("Unpin node-2");
	await ready("Pin node-2");
	const latePin = page.calls.holdAnswer(MyPreferences, "set");
	try {
		await activate("Pin node-3");
		await latePin.answered;
		await press("Next page: Nodes");
		await waitFor(() => assert.deepEqual(order(), ["node-6", "node-8"]));
		button("Pin node-8").focus();
	} finally {
		latePin.release();
	}
	await ready("Pin node-8");
	await isActive("Pin node-8");
	assert.deepEqual(order(), ["node-6", "node-8"], "the newer page survives the pin reply");
	await press("Previous page: Nodes");
	await ready("Unpin node-3");
	assert.deepEqual(order(), ["node-3", "node-7", "node-1", "node-2", "node-4", "node-5"]);
	button("Unpin node-7").focus();
	await user.keyboard("{Enter}");
	await isActive("Collapse Nodes");
	assert.deepEqual(order(), ["node-3", "node-1", "node-2", "node-4", "node-5", "node-6"]);
	const nodeSearch = screen.getByRole<HTMLInputElement>("searchbox", { name: /Filter nodes/ });
	await user.type(nodeSearch, "node-4");
	assert.deepEqual(order(), ["node-4"]);

	await press("Next page: Guests");
	button("Pin guest-12 #312").focus();
	await user.keyboard("{Enter}");
	await isActive("Unpin guest-12 #312");
	assert.equal(document.querySelector("[data-proxmox-guest]")?.getAttribute("data-proxmox-guest"), "312");
	await press("Pin dns-cache #117");
	await ready("Unpin dns-cache #117");
	await user.click(document.querySelector<HTMLElement>('[data-proxmox-guest-filter="qemu"]')!);
	assert.equal(screen.queryAllByRole("button", { name: "Unpin dns-cache #117" }).length, 0);
	assert.ok(button("Pin k3s-worker #117"));
	assert.ok(button("Unpin guest-12 #312"));

	page.calls.refuse(MyPreferences, "set", invalid("args", "Personal save refused"));
	const beforeRefusal = await saved();
	await press("Collapse Storage");
	await screen.findByText("Personal save refused");
	assert.deepEqual(await saved(), beforeRefusal);
	assert.equal(button("Collapse Storage").getAttribute("aria-expanded"), "true");
	for (const section of ["Nodes", "Guests", "Storage"]) {
		await ready(`Collapse ${section}`);
		await press(`Collapse ${section}`);
		await ready(`Expand ${section}`);
	}
	const expandNodes = button("Expand Nodes");
	expandNodes.focus();
	for (const viewport of [PHONE, DESKTOP]) {
		for (const scheme of ["dark", "light"] as const) {
			await page.behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === expandNodes, true);
			const pane = document.querySelector<HTMLElement>("[data-proxmox-dashboard]")!;
			assert.ok(pane.scrollWidth <= pane.clientWidth + 1);
		}
	}
	await select("Peer cluster");
	await ready("Pin node-3");
	assert.deepEqual(order(), ["node-1", "node-2", "node-3", "node-4", "node-5", "node-6"]);
	assert.ok(button("Collapse Guests"));
	assert.ok(button("Collapse Storage"));
	await select("Primary cluster");
	await ready("Expand Nodes");
	page.render(null);
	await waitFor(() => assert.equal(screen.queryAllByRole("button", { name: "Expand Nodes" }).length, 0));
	page.render(<StandaloneProxmoxPane />);
	await screen.findByText("Read-only");
	await select("Primary cluster");
	await ready("Expand Nodes");
	assert.ok(button("Expand Guests"));
	assert.ok(button("Expand Storage"));
	assert.deepEqual(await saved(), {
		version: 1,
		value: [
			{ thing: cluster, environment: null, section: "storage", collapsed: true, pins: [] },
			{ thing: cluster, environment: null, section: "guests", collapsed: true, pins: ["lxc-117", "qemu-312"] },
			{ thing: cluster, environment: null, section: "nodes", collapsed: true, pins: ["node-3"] },
		],
	});
	await activate("Expand Nodes");
	await ready("Unpin node-3");
	assert.equal(screen.getByRole<HTMLInputElement>("searchbox", { name: /Filter nodes/ }).value, "");
	const writeCount = () =>
		page.log.calls.filter(
			({ contract, method, params }) =>
				contract === MyPreferences.name && method === "set" && params.key === ProxmoxDashboardPreference.name,
		).length;
	const writes = writeCount();
	const beforeRevoke = await saved();
	const detachedPin = button("Unpin node-3");
	page.behavior.setTicks(secondCluster, []);
	page.behavior.setTicks(cluster, []);
	await waitFor(() => assert.equal(document.querySelectorAll("[data-proxmox-dashboard]").length, 0));
	assert.equal(
		screen.queryAllByRole("button", { name: /^(Pin|Unpin|Collapse|Expand) (node|Nodes|Guests|Storage)/ }).length,
		0,
	);
	detachedPin.click();
	assert.equal(writeCount(), writes);
	assert.deepEqual(await saved(), beforeRevoke);
	page.behavior.setTicks(cluster, ["use"]);
	await ready("Unpin node-3");
	assert.equal(order()[0], "node-3");
	assert.ok(button("Expand Guests"));
	assert.equal(writeCount(), writes);
	assert.deepEqual(
		page.log.calls.filter(({ contract, method }) => contract === ClusterKind.contract.name && method !== "overview"),
		[],
	);
	assert.deepEqual(page.errors, []);
});

it("disconnects and requires explicit confirmation to revoke a guest Machine delegation", async (t) => {
	const machine = ids.thing("guest-work-files") as GuestMachineId;
	const revoked = standInValue<boolean>(false);
	const requests: string[] = [];
	const page = await fixturePage(
		{
			as: { person: ids.person("guest-machine-owner"), name: "Fixture owner", owner: true },
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Fixture",
				things: [{ thing: machine, kind: GuestMachine.name, name: "Fixture VM", ticks: ["read", "use", "manage"] }],
			},
			serve: [
				standIn(GuestMachine, ({ self }) => ({
					status: constant("ready" as const),
					revoked: () => revoked.watch(self),
					disconnect: async ({ mode }) => {
						requests.push(mode);
						if (mode === "revoke") revoked.set(true);
						return true;
					},
				})),
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.proxmox", facet: proxmoxWeb }],
			viewport: DESKTOP,
		},
		context,
	);
	t.after(() => page.close(context));
	page.render(<ThingPart part="Settings" thing={machine} workspace={pi} />);
	await page.loaded();
	const { screen, user } = page;
	await page.behavior.setViewport(DESKTOP, "light");
	const disconnect = await screen.findByRole("button", { name: /^Disconnect$/ });
	disconnect.focus();
	await user.keyboard("{Enter}");
	await waitFor(() => assert.deepEqual(requests, ["disconnect"]));
	const revoke = await screen.findByRole("button", { name: "Revoke delegation" });
	await user.click(revoke);
	await screen.findByRole("dialog");
	await page.behavior.setViewport(PHONE, "dark");
	const focusedInside = screen.getByRole("dialog").contains(document.activeElement);
	assert.equal(focusedInside, true);
	assert.deepEqual(requests, ["disconnect"]);
	await user.keyboard("{Escape}");
	await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
	assert.equal(document.activeElement === revoke, true);
	await user.keyboard("{Enter}");
	await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Revoke delegation" }));
	await screen.findByText("Guest Machine delegation was revoked.");
	assert.deepEqual(requests, ["disconnect", "revoke"]);
});
